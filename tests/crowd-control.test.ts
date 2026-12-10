import { describe, expect, setDefaultTimeout, test } from "bun:test";
setDefaultTimeout(15_000);
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeLocationPath } from "../src/core/acp-client.js";
import { isVersionAtLeast, isWindowsShellShim, resolveCommandOnPath } from "../src/core/env.js";
import {
  buildScoutPrompt,
  checkDisjointFileOwnership,
  checkModelParity,
  checkScoutPrefixHygiene,
  parseCanonicalCrowReport,
  parseProfileSpec,
  parseScoutReadiness,
} from "../src/core/hygiene.js";
import { MurderOrchestrator } from "../src/core/orchestrator.js";
import { RunStore } from "../src/core/run-store.js";
import { createEmptyTelemetry } from "../src/core/types.js";
import { parseAgyUsageOutput } from "../src/core/quota.js";
import { formatInspectReport, parsePositiveIntFlag } from "../src/cli/orchestrate.js";
import { createCrowdControlMcpServer, MONITOR_URI } from "../src/mcp/server.js";
import {
  computeInlineNeonBreakevenShare,
  emulateArmCostUsd,
  GEMINI_4_API_RATES,
  projectArm2StarCostUsd,
} from "../benchmarks/pricing.js";
import { renderProbeMarkdown, runForkCacheProbe } from "../benchmarks/probe-fork-cache.js";
import { gradeFixtureWorkspace } from "../benchmarks/rubric/grade-fixture.js";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const MOCK_ACP_SCRIPT = path.join(REPO_ROOT, "tests", "mock-acp-server.ts");

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("Fork Hygiene & Core Primitives", () => {
  test("parses agy /usage JSON into 5-hour and weekly quota buckets", () => {
    const sample = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-weekly",
                  window: "weekly",
                  remaining_fraction: 0.65596,
                  reset_time: "2026-12-13T05:56:31Z",
                  description: "Weekly limit",
                },
                {
                  id: "gemini-5h",
                  window: "5h",
                  remaining_fraction: 0.57094,
                  reset_time: "2026-12-06T17:47:23Z",
                  description: "Five hour limit",
                },
              ],
            },
          ],
        },
      },
    });
    const parsed = parseAgyUsageOutput(sample, "2026-12-06T15:55:00Z");
    expect(parsed).not.toBeNull();
    expect(parsed?.fiveHour?.remainingPct).toBe(57.1);
    expect(parsed?.fiveHour?.resetAt).toBe("2026-12-06T17:47:23Z");
    expect(parsed?.weekly?.remainingPct).toBe(65.6);
    expect(parsed?.weekly?.resetAt).toBe("2026-12-13T05:56:31Z");
    expect(parseAgyUsageOutput("not json")).toBeNull();
  });

  test("parses exact Murder profiles (Hydrogen;High, Hydrogen;Medium, Hydrogen;xHigh)", () => {
    const def = parseProfileSpec("Hydrogen;High");
    expect(def.modelQuery).toBe("hydrogen");
    expect(def.thinkingAliases).toContain("high");

    const low = parseProfileSpec("Hydrogen;Medium");
    expect(low.modelQuery).toBe("hydrogen");
    expect(low.thinkingAliases).toContain("medium");

    const extra = parseProfileSpec("Hydrogen;xHigh");
    expect(extra.modelQuery).toBe("hydrogen");
    expect(extra.thinkingAliases).toContain("xhigh");
    expect(extra.thinkingAliases).toContain("extra");
  });

  test("semver check enforces agy v1.5.23+ floor", () => {
    expect(isVersionAtLeast("agy 1.5.23", "1.5.23")).toBe(true);
    expect(isVersionAtLeast("agy 1.6.0", "1.5.23")).toBe(true);
    expect(isVersionAtLeast("agy 1.5.22", "1.5.23")).toBe(false);
    expect(isVersionAtLeast("agy 1.4.99", "1.5.23")).toBe(false);
  });

  test("Law #3 detects timestamps, UUIDs, and worker IDs in Scout prompts", () => {
    const cleanPrompt = buildScoutPrompt({
      workspaceDir: "/repo",
      scopeSummary: "Warm auth files",
      targetFiles: ["src/auth.ts"],
    });
    expect(cleanPrompt).toContain("parallel read batches");
    expect(checkScoutPrefixHygiene(cleanPrompt, false).passed).toBe(true);

    const dirtyPrompt = `${cleanPrompt}\nGenerated at 2026-12-05T23:00:00Z for TASK_ID: CROW-01`;
    const check = checkScoutPrefixHygiene(dirtyPrompt, false);
    expect(check.passed).toBe(false);
    expect(check.detail).toContain("ISO timestamp");
    expect(check.detail).toContain("worker-specific ID");
  });

  test("Disjoint File Ownership validator blocks overlapping parallel Crow edits", () => {
    const res = checkDisjointFileOwnership([
      {
        taskId: "CROW-01",
        roleTitle: "A",
        goal: "Edit shared",
        ownedFiles: ["src/shared.ts"],
        instructions: ["Edit"],
        successCriteria: ["Done"],
      },
      {
        taskId: "CROW-02",
        roleTitle: "B",
        goal: "Also edit shared",
        ownedFiles: ["src/shared.ts"],
        instructions: ["Edit"],
        successCriteria: ["Done"],
      },
    ]);
    expect(res.passed).toBe(false);
    expect(res.severity).toBe("error");
  });

  test("Law #1 Model Parity validator catches model or thinking mismatch", () => {
    expect(
      checkModelParity("gemini-4-hydrogen", "high", "gemini-4-hydrogen", "high", "CROW-01").passed,
    ).toBe(true);
    expect(
      checkModelParity("gemini-4-hydrogen", "high", "gemini-4-hydrogen", "medium", "CROW-01").passed,
    ).toBe(false);
  });

  test("parses Canonical Crow Output Contract cleanly", () => {
    const raw = `
Done refactoring.

\`\`\`text
STATUS: COMPLETED
TASK_ID: CROW-02
RESULT: Added rate limiter to src/api.ts.
ARTIFACTS: src/api.ts, tests/api.test.ts
KEY_FINDINGS:
- Found missing 429 retry header
- Preserved backward-compatible middleware signature
ASSUMPTIONS:
- NONE
RISKS_OR_GAPS:
- Redis cluster mode not tested locally
VERIFICATION: PASSED
PROVENANCE: bun test tests/api.test.ts (12/12 passed)
NEXT_ACTION: NONE
\`\`\`
`;
    const parsed = parseCanonicalCrowReport(raw, "FALLBACK");
    expect(parsed.parsedCleanly).toBe(true);
    expect(parsed.status).toBe("COMPLETED");
    expect(parsed.taskId).toBe("CROW-02");
    expect(parsed.artifacts).toEqual(["src/api.ts", "tests/api.test.ts"]);
    expect(parsed.keyFindings).toHaveLength(2);
    expect(parsed.assumptions).toEqual([]);
    expect(parsed.risksOrGaps).toEqual(["Redis cluster mode not tested locally"]);
    expect(parsed.verification).toBe("PASSED");
  });

  test("hardens Crow & Scout parsers against empty output, quota banners, bold keys, EXIT_STATUS substrings, and comma prose", () => {
    // Empty output must NEVER default to COMPLETED
    const empty = parseCanonicalCrowReport("", "CROW-EMPTY");
    expect(empty.status).toBe("FAILED");
    expect(empty.parsedCleanly).toBe(false);

    // Unstructured prose without STATUS: defaults to PARTIAL (not COMPLETED)
    const prose = parseCanonicalCrowReport("I looked at a few files and stopped.", "CROW-PROSE");
    expect(prose.status).toBe("PARTIAL");
    expect(prose.parsedCleanly).toBe(false);

    // Quota exhaustion banner maps to BLOCKED
    const quota = parseCanonicalCrowReport(
      "Working...\n⚠ Individual quota reached for Gemini models. Resets in 2h46m.",
      "CROW-Q",
    );
    expect(quota.status).toBe("BLOCKED");
    expect(quota.parsedCleanly).toBe(false);
    expect(quota.result).toContain("Quota exhausted");

    // Bold keys, * / 1. bullets, EXIT_STATUS: later in text, and comma-containing provenance prose
    const tricky = [
      "**STATUS:** COMPLETED",
      "**TASK_ID:** CROW-TRICKY",
      "**RESULT:** Refactored auth middleware cleanly.",
      "**ARTIFACTS:** src/auth.ts, tests/auth.test.ts",
      "**KEY_FINDINGS:**",
      "* Preserved token expiry check",
      "1. Added retry header",
      "**VERIFICATION:** PASSED",
      "**PROVENANCE:** bun test (12 pass, 0 fail); EXIT_STATUS: 0",
      "**NEXT_ACTION:** NONE",
    ].join("\n");
    const parsed = parseCanonicalCrowReport(tricky, "FALLBACK");
    expect(parsed.parsedCleanly).toBe(true);
    expect(parsed.status).toBe("COMPLETED");
    expect(parsed.taskId).toBe("CROW-TRICKY");
    expect(parsed.keyFindings).toEqual(["Preserved token expiry check", "Added retry header"]);
    expect(parsed.provenance).toEqual(["bun test (12 pass, 0 fail); EXIT_STATUS: 0"]);

    expect(parseScoutReadiness("SCOUT_STATUS: BLOCKED\nRISKS_OR_GAPS:\n- Missing plan.md").status).toBe("BLOCKED");
    expect(parseScoutReadiness("⚠ Individual quota reached.").status).toBe("BLOCKED");
    expect(parseScoutReadiness("SCOUT_STATUS: READY").status).toBe("READY");
  });

  test("normalizes Windows paths and hardens disjoint ownership against self-duplicates, abs/rel aliases, and directory prefixes", () => {
    expect(normalizeLocationPath("c:\\Users\\Asus\\repo\\src\\a.ts")).toBe("C:/Users/Asus/repo/src/a.ts");
    expect(normalizeLocationPath("/C:/Users/Asus/repo/src/a.ts")).toBe("C:/Users/Asus/repo/src/a.ts");
    expect(normalizeLocationPath("file:///c:/Users/Asus/repo/src/a.ts")).toBe("C:/Users/Asus/repo/src/a.ts");
    expect(normalizeLocationPath("src\\core\\index.ts")).toBe("src/core/index.ts");

    // Self-duplicate inside one Crow must NOT false-positive
    const selfDup = checkDisjointFileOwnership([
      {
        taskId: "CROW-01",
        roleTitle: "A",
        goal: "Edit",
        ownedFiles: ["src/a.ts", "./src/a.ts"],
        instructions: ["Edit"],
        successCriteria: ["Done"],
      },
    ]);
    expect(selfDup.passed).toBe(true);

    // Relative vs absolute path overlap must be caught when workspaceDir is provided
    const ws = path.resolve(os.tmpdir(), "cc-ws-check");
    const relAbs = checkDisjointFileOwnership(
      [
        {
          taskId: "CROW-01",
          roleTitle: "A",
          goal: "Edit",
          ownedFiles: ["src/shared.ts"],
          instructions: ["Edit"],
          successCriteria: ["Done"],
        },
        {
          taskId: "CROW-02",
          roleTitle: "B",
          goal: "Edit",
          ownedFiles: [path.join(ws, "src", "shared.ts")],
          instructions: ["Edit"],
          successCriteria: ["Done"],
        },
      ],
      false,
      ws,
    );
    expect(relAbs.passed).toBe(false);

    // Directory vs child-file overlap must be caught
    const dirOverlap = checkDisjointFileOwnership(
      [
        {
          taskId: "CROW-01",
          roleTitle: "A",
          goal: "Edit dir",
          ownedFiles: ["src/auth"],
          instructions: ["Edit"],
          successCriteria: ["Done"],
        },
        {
          taskId: "CROW-02",
          roleTitle: "B",
          goal: "Edit child",
          ownedFiles: ["src/auth/jwt.ts"],
          instructions: ["Edit"],
          successCriteria: ["Done"],
        },
      ],
      false,
      ws,
    );
    expect(dirOverlap.passed).toBe(false);
  });
});

describe("E2E Scout -> Fork -> Murder Orchestrator (Mock ACP)", () => {
  test("warms Scout once, enforces child guard + Scout read-only guard, and achieves ~94.8% Turn-1 KV cache hit across 3 parallel Crows", async () => {
    const tmpData = makeTempDir("cc-data-");
    const tmpWork = makeTempDir("cc-work-");

    try {
      const orchestrator = new MurderOrchestrator(tmpData);
      const state = await orchestrator.runManifest({
        profile: "Hydrogen;High",
        scout: {
          workspaceDir: tmpWork,
          scopeSummary: "Warm shared modules for parallel 3-Crow refactor",
          targetFiles: ["plan.md", "src/shared.ts"],
        },
        murder: [
          {
            taskId: "CROW-01",
            roleTitle: "Auth Module",
            goal: "Update src/auth.ts",
            ownedFiles: ["src/auth.ts"],
            instructions: ["Update auth validator"],
            successCriteria: ["Auth tests pass"],
          },
          {
            taskId: "CROW-02",
            roleTitle: "Router Module",
            goal: "Update src/router.ts",
            ownedFiles: ["src/router.ts"],
            instructions: ["Update router guard"],
            successCriteria: ["Router tests pass"],
          },
          {
            taskId: "CROW-03",
            roleTitle: "Metrics Module",
            goal: "Update src/metrics.ts",
            ownedFiles: ["src/metrics.ts"],
            instructions: ["Add KV cache metrics"],
            successCriteria: ["Metrics tests pass"],
          },
        ],
        options: {
          agyCommand: process.execPath,
          agyArgs: ["run", MOCK_ACP_SCRIPT],
          mirrorToWorkspace: true,
        },
      });

      expect(state.status).toBe("COMPLETED");
      expect(state.resolvedModelId).toBe("gemini-4-hydrogen");
      expect(state.resolvedThinkingLevel).toBe("high");
      expect(state.scout.status).toBe("COMPLETED");
      expect(state.scout.telemetry.totalInputTokens).toBe(42_000);

      // Verify Scout transcript proves CROWD_CONTROL_CHILD=1 and Scout edit+execute blocks worked
      const scoutTranscript = orchestrator.getTranscript(state.runId, "scout");
      expect(scoutTranscript).toContain("child_guard=true");
      expect(scoutTranscript).toContain("scout_edit_blocked=true");
      expect(scoutTranscript).toContain("scout_exec_blocked=true");

      // Verify all 3 Crows hit ~94.8% KV cache on Turn 1 and parsed Canonical Output Contracts
      expect(state.crows).toHaveLength(3);
      for (const crow of state.crows) {
        expect(crow.status).toBe("COMPLETED");
        expect(crow.telemetry.turn1CacheHitPct).toBeGreaterThanOrEqual(94);
        expect(crow.report?.parsedCleanly).toBe(true);
        expect(crow.report?.verification).toBe("PASSED");
        expect(crow.transcriptPath && existsSync(crow.transcriptPath)).toBe(true);
      }

      expect(existsSync(state.dashboardPath)).toBe(true);
    } finally {
      rmSync(tmpData, { recursive: true, force: true });
      rmSync(tmpWork, { recursive: true, force: true });
    }
  });

  test("resolves Low Profile (Hydrogen;Medium) and Extra (Hydrogen;xHigh) accurately", async () => {
    const tmpData = makeTempDir("cc-prof-");
    const tmpWork = makeTempDir("cc-prof-w-");
    try {
      const orch = new MurderOrchestrator(tmpData);
      const mediumRun = await orch.runManifest({
        profile: "Hydrogen;Medium",
        scout: { workspaceDir: tmpWork, scopeSummary: "Medium test", targetFiles: ["a.ts"] },
        murder: [
          {
            taskId: "CROW-M1",
            roleTitle: "Medium Crow",
            goal: "Test medium",
            ownedFiles: ["a.ts"],
            instructions: ["Do a"],
            successCriteria: ["Done"],
          },
        ],
        options: { agyCommand: process.execPath, agyArgs: ["run", MOCK_ACP_SCRIPT] },
      });
      expect(mediumRun.resolvedThinkingLevel).toBe("medium");

      const xhighRun = await orch.runManifest({
        profile: "Hydrogen;xHigh",
        scout: { workspaceDir: tmpWork, scopeSummary: "xHigh test", targetFiles: ["b.ts"] },
        murder: [
          {
            taskId: "CROW-X1",
            roleTitle: "Extra Crow",
            goal: "Test xhigh",
            ownedFiles: ["b.ts"],
            instructions: ["Do b"],
            successCriteria: ["Done"],
          },
        ],
        options: { agyCommand: process.execPath, agyArgs: ["run", MOCK_ACP_SCRIPT] },
      });
      expect(xhighRun.resolvedThinkingLevel).toBe("xhigh");
    } finally {
      rmSync(tmpData, { recursive: true, force: true });
      rmSync(tmpWork, { recursive: true, force: true });
    }
  });

  test("resolves combined-slug ACP models accurately, warns cleanly on xHigh->High fallback, and fails fast on unknown models", async () => {
    const tmpData = makeTempDir("cc-comb-");
    const tmpWork = makeTempDir("cc-comb-w-");
    try {
      const orch = new MurderOrchestrator(tmpData);

      // Hydrogen;High must pick gemini-4-hydrogen-high even though medium is listed first
      const highRun = await orch.runManifest({
        profile: "Hydrogen;High",
        scout: { workspaceDir: tmpWork, scopeSummary: "Combined slug high", targetFiles: ["a.ts"] },
        murder: [
          {
            taskId: "CROW-CH1",
            roleTitle: "High Crow",
            goal: "Test combined high",
            ownedFiles: ["a.ts"],
            instructions: ["Do a"],
            successCriteria: ["Done"],
          },
        ],
        options: { agyCommand: process.execPath, agyArgs: ["run", MOCK_ACP_SCRIPT, "--combined-models"] },
      });
      expect(highRun.resolvedModelId).toBe("gemini-4-hydrogen-high");
      expect(highRun.status).toBe("COMPLETED");

      // Hydrogen;xHigh without -xhigh slug must fall back to -high with a Law #1 warning (NEVER -medium!)
      const xhighRun = await orch.runManifest({
        profile: "Hydrogen;xHigh",
        scout: { workspaceDir: tmpWork, scopeSummary: "Combined slug xhigh", targetFiles: ["b.ts"] },
        murder: [
          {
            taskId: "CROW-CX1",
            roleTitle: "xHigh Crow",
            goal: "Test combined xhigh fallback",
            ownedFiles: ["b.ts"],
            instructions: ["Do b"],
            successCriteria: ["Done"],
          },
        ],
        options: { agyCommand: process.execPath, agyArgs: ["run", MOCK_ACP_SCRIPT, "--combined-models"] },
      });
      expect(xhighRun.resolvedModelId).toBe("gemini-4-hydrogen-high");
      expect(xhighRun.hygieneChecks.some((h) => h.law === 1 && h.severity === "warn" && h.detail.includes("gemini-4-hydrogen-high"))).toBe(true);

      // Unknown model must throw instead of silently falling back to default (Neon)
      await expect(
        orch.startScout(
          { workspaceDir: tmpWork, scopeSummary: "Unknown model", targetFiles: ["c.ts"] },
          { profile: "NonexistentModel;High" },
          { agyCommand: process.execPath, agyArgs: ["run", MOCK_ACP_SCRIPT, "--combined-models"] },
        ),
      ).rejects.toThrow(/did not match any advertised ACP model/i);
    } finally {
      rmSync(tmpData, { recursive: true, force: true });
      rmSync(tmpWork, { recursive: true, force: true });
    }
  });

  test("pure-Node PATH resolver finds running executable without spawning shell and detects Windows shims", () => {
    expect(resolveCommandOnPath(process.execPath)).toBe(process.execPath);
    expect(resolveCommandOnPath("definitely-not-a-real-binary-xyz-999")).toBeNull();
    if (process.platform === "win32") {
      expect(isWindowsShellShim("C:\\tools\\agy.cmd")).toBe(true);
      expect(isWindowsShellShim("C:\\tools\\agy.bat")).toBe(true);
      expect(isWindowsShellShim("C:\\tools\\agy.exe")).toBe(false);
    } else {
      expect(isWindowsShellShim("/usr/bin/agy.cmd")).toBe(false);
    }
  });
});

describe("MCP-to-ACP Server, Murder Monitor MCP App & Recursion Guard", () => {
  test("CROWD_CONTROL_CHILD=1 exposes zero tools and zero resources (recursion-safe)", async () => {
    const tmpData = makeTempDir("cc-mcp-child-");
    try {
      const { server } = createCrowdControlMcpServer({
        dataDir: tmpData,
        isChildProcess: true,
      });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "test-child-client", version: "1.0.0" });

      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      const tools = await client.listTools();
      const resources = await client.listResources();
      expect(tools.tools).toEqual([]);
      expect(resources.resources).toEqual([]);

      await client.close();
      await server.close();
    } finally {
      rmSync(tmpData, { recursive: true, force: true });
    }
  });

  test("normal mode exposes Murder Monitor MCP App, app-only peeking tools, and runs full Scout -> Fork -> Peek flow", async () => {
    const tmpData = makeTempDir("cc-mcp-norm-");
    const tmpWork = makeTempDir("cc-mcp-work-");

    try {
      const { server, orchestrator } = createCrowdControlMcpServer({
        dataDir: tmpData,
        agyCommand: process.execPath,
        agyArgs: ["run", MOCK_ACP_SCRIPT],
        isChildProcess: false,
      });

      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "test-agy-app", version: "1.0.0" });

      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      // 1. Check tool metadata & entrypoints
      const { tools } = await client.listTools();
      const monitorTool = tools.find((t) => t.name === "crowd_control_monitor");
      expect(monitorTool).toBeDefined();
      const monitorMeta = monitorTool?._meta as Record<string, unknown>;
      expect((monitorMeta?.ui as Record<string, unknown>)?.resourceUri).toBe(MONITOR_URI);
      expect(monitorMeta?.["com.google.antigravity/ui"]).toEqual({
        entrypoints: [
          { type: "aux_pane", title: "Murder Monitor" },
          { type: "global", title: "Crowd-Control" },
        ],
      });

      // Only `crowd_control_monitor` (which accepts `{}`) should register Antigravity UI entrypoints
      const entrypointTools = tools.filter((t) => {
        const meta = t._meta as Record<string, unknown> | undefined;
        const agyUi = meta?.["com.google.antigravity/ui"] as Record<string, unknown> | undefined;
        return Array.isArray(agyUi?.entrypoints) && agyUi.entrypoints.length > 0;
      });
      expect(entrypointTools.map((t) => t.name)).toEqual(["crowd_control_monitor"]);

      const appOnlyTool = tools.find((t) => t.name === "crowd_control_app_get_transcript");
      expect(appOnlyTool).toBeDefined();
      expect(((appOnlyTool?._meta as Record<string, unknown>)?.ui as Record<string, unknown>)?.visibility).toEqual(["app"]);

      const quotaAppTool = tools.find((t) => t.name === "crowd_control_app_get_quota");
      expect(quotaAppTool).toBeDefined();
      expect(((quotaAppTool?._meta as Record<string, unknown>)?.ui as Record<string, unknown>)?.visibility).toEqual(["app"]);

      const quotaCall = await client.callTool({ name: "crowd_control_app_get_quota", arguments: {} });
      expect(quotaCall.isError).toBeFalsy();

      // 2. Check UI resource MIME & HTML payload
      const resRead = await client.readResource({ uri: MONITOR_URI });
      expect(resRead.contents[0]?.mimeType).toBe("text/html;profile=mcp-app");
      expect((resRead.contents[0] as { text?: string })?.text).toContain("Murder Monitor");

      // 3. Call monitor with empty `{}` (required for Antigravity entrypoint launches)
      const emptyMon = await client.callTool({ name: "crowd_control_monitor", arguments: {} });
      expect(emptyMon.isError).toBeFalsy();

      // 4. Full Scout -> Fork -> App Peek cycle
      const scoutRes = await client.callTool({
        name: "crowd_control_scout",
        arguments: {
          workspaceDir: tmpWork,
          profile: "Hydrogen;High",
          scopeSummary: "Warm shared context for MCP test",
          targetFiles: ["plan.md", "src/shared.ts"],
        },
      });
      expect(scoutRes.isError).toBeFalsy();
      const scoutStructured = scoutRes.structuredContent as { run: { runId: string } };
      const runId = scoutStructured.run.runId;
      expect(runId).toMatch(/^murder-/);

      const forkRes = await client.callTool({
        name: "crowd_control_fork_murder",
        arguments: {
          runId,
          wait: true,
          crows: [
            {
              taskId: "CROW-MCP-1",
              roleTitle: "MCP Crow 1",
              goal: "Update src/mcp-a.ts",
              ownedFiles: ["src/mcp-a.ts"],
              instructions: ["Apply change A"],
              successCriteria: ["Change A complete"],
            },
            {
              taskId: "CROW-MCP-2",
              roleTitle: "MCP Crow 2",
              goal: "Update src/mcp-b.ts",
              ownedFiles: ["src/mcp-b.ts"],
              instructions: ["Apply change B"],
              successCriteria: ["Change B complete"],
            },
          ],
        },
      });
      expect(forkRes.isError).toBeFalsy();
      const forkStructured = forkRes.structuredContent as {
        done: boolean;
        run: { status: string; crows: Array<{ telemetry: { turn1CacheHitPct: number } }> };
      };
      expect(forkStructured.done).toBe(true);
      expect(forkStructured.run.status).toBe("COMPLETED");
      expect(forkStructured.run.crows[0].telemetry.turn1CacheHitPct).toBeGreaterThanOrEqual(94);
      // Verify Master summary surfaces Crow PROVENANCE and KEY_FINDINGS (no forced extra peek round-trip)
      const forkText = ((forkRes.content as Array<{ text?: string }>)[0]?.text ?? "");
      expect(forkText).toContain("PROVENANCE: edited src/mcp-a.ts");
      expect(forkText).toContain("KEY_FINDINGS:");

      // 5. App-only transcript peek returns full text without inflating Master calls
      const transcriptRes = await client.callTool({
        name: "crowd_control_app_get_transcript",
        arguments: { runId, sessionId: "CROW-MCP-1" },
      });
      const transcriptData = transcriptRes.structuredContent as { transcript: string };
      expect(transcriptData.transcript).toContain("STATUS: COMPLETED");
      expect(transcriptData.transcript).toContain("TASK_ID: CROW-MCP-1");

      // 6. Original Concept direct cold dispatch (no Scout, no session/fork) on Hydrogen;low
      const coldRes = await client.callTool({
        name: "crowd_control_dispatch_cold",
        arguments: {
          workspaceDir: tmpWork,
          profile: "Hydrogen;low",
          sharedFiles: ["docs/SPEC.md"],
          wait: true,
          closeWhenDone: true,
          crows: [
            {
              taskId: "CROW-COLD-1",
              roleTitle: "Cold Crow 1",
              goal: "Implement module 1",
              ownedFiles: ["src/mod-1.ts"],
              instructions: ["Implement mod 1"],
              successCriteria: ["Mod 1 passes"],
            },
            {
              taskId: "CROW-COLD-2",
              roleTitle: "Cold Crow 2",
              goal: "Implement module 2",
              ownedFiles: ["src/mod-2.ts"],
              instructions: ["Implement mod 2"],
              successCriteria: ["Mod 2 passes"],
            },
          ],
        },
      });
      expect(coldRes.isError).toBeFalsy();
      const coldStructured = coldRes.structuredContent as {
        done: boolean;
        run: {
          executionMode: string;
          resolvedThinkingLevel: string;
          scout: { status: string };
          crows: Array<{ telemetry: { turn1CacheHitPct: number } }>;
        };
      };
      expect(coldStructured.done).toBe(true);
      expect(coldStructured.run.executionMode).toBe("direct-cold");
      expect(coldStructured.run.resolvedThinkingLevel).toBe("low");
      expect(coldStructured.run.scout.status).toBe("SKIPPED");
      expect(coldStructured.run.crows).toHaveLength(2);
      expect(coldStructured.run.crows[0].telemetry.turn1CacheHitPct).toBe(0);

      // 7. `crowd_control_wait_murder` accepts maxWaitMs: 0 for non-blocking schedule wakeups
      const waitZeroRes = await client.callTool({
        name: "crowd_control_wait_murder",
        arguments: { runId, maxWaitMs: 0 },
      });
      expect(waitZeroRes.isError).toBeFalsy();
      expect((waitZeroRes.structuredContent as { done: boolean }).done).toBe(true);

      // Duplicate taskId rejection on same run
      await expect(
        orchestrator.forkMurder(runId, [
          {
            taskId: "CROW-MCP-1",
            roleTitle: "Dup Crow",
            goal: "Duplicate",
            ownedFiles: ["src/other.ts"],
            instructions: ["Do"],
            successCriteria: ["Done"],
          },
        ]),
      ).rejects.toThrow(/Duplicate Crow taskId/i);

      // Scout BLOCKED status throws cleanly instead of proceeding to SCOUT_READY
      await expect(
        orchestrator.startScout(
          {
            workspaceDir: tmpWork,
            scopeSummary: "BLOCKED_SCOUT_TEST: missing critical files",
            targetFiles: ["missing.md"],
          },
          { profile: "Hydrogen;High" },
          { agyCommand: process.execPath, agyArgs: ["run", MOCK_ACP_SCRIPT] },
        ),
      ).rejects.toThrow(/Critical spec file missing/i);

      // 8. Clean Phase F teardown via `crowd_control_close` preserves COMPLETED and marks isLive=false
      expect(orchestrator.getRunState(runId)?.isLive).toBe(true);
      const closeRes = await client.callTool({
        name: "crowd_control_close",
        arguments: { runId },
      });
      expect(closeRes.isError).toBeFalsy();
      const closeData = closeRes.structuredContent as { closed: boolean; run: { status: string; isLive: boolean } };
      expect(closeData.closed).toBe(true);
      expect(closeData.run.status).toBe("COMPLETED");
      expect(closeData.run.isLive).toBe(false);
      expect(orchestrator.getRunState(runId)?.isLive).toBe(false);

      // Idempotent teardown via `crowd_control_cancel` on an already-closed COMPLETED run preserves COMPLETED
      const cancelAfterClose = await client.callTool({
        name: "crowd_control_cancel",
        arguments: { runId },
      });
      expect(cancelAfterClose.isError).toBeFalsy();
      expect((cancelAfterClose.structuredContent as { run: { status: string } }).run.status).toBe("COMPLETED");

      await orchestrator.closeAll();
      await client.close();
      await server.close();
    } finally {
      rmSync(tmpData, { recursive: true, force: true });
      rmSync(tmpWork, { recursive: true, force: true });
    }
  });

  test("reconciles orphaned non-terminal runs from disk and hardens RunStore against path traversal & transcript reload drift", async () => {
    const tmpData = makeTempDir("cc-orphan-");
    try {
      const store = new RunStore(tmpData);
      const runId = "murder-20261211-020000-dead";
      const { runDir, dashboardPath, acpLogPath } = store.initRunDirectory(runId, tmpData, false);
      const orphanState = {
        runId,
        executionMode: "direct-cold" as const,
        workspaceDir: tmpData,
        profile: "Hydrogen;High",
        createdAt: "2026-12-11T02:00:00Z",
        updatedAt: "2026-12-11T02:01:00Z",
        status: "MURDER_RUNNING" as const,
        hygieneChecks: [],
        scout: {
          id: "scout",
          role: "scout" as const,
          taskId: "SCOUT",
          title: "Scout",
          status: "SKIPPED" as const,
          ownedFiles: [],
          touchedFiles: [],
          toolCalls: [],
          telemetry: createEmptyTelemetry(),
        },
        crows: [
          {
            id: "CROW-01",
            role: "crow" as const,
            taskId: "CROW-01",
            title: "Pipe | Title\nLine2",
            status: "RUNNING" as const,
            ownedFiles: ["src/a.ts"],
            touchedFiles: [],
            toolCalls: [],
            telemetry: createEmptyTelemetry(),
            lastActivity: "Step 1\nStep | 2",
          },
        ],
        runDir,
        dashboardPath,
        acpLogPath,
      };
      store.saveRunState(orphanState, { immediate: true });
      store.appendTranscript(runId, orphanState.crows[0], "First chunk\n", { immediate: true });

      // Dashboard table cells must escape pipes & newlines
      const dashMd = readFileSync(dashboardPath, "utf8");
      expect(dashMd).toContain("Pipe / Title Line2");
      expect(dashMd).toContain("Step 1 Step / 2");

      // Path traversal must be rejected
      expect(store.loadRunState("../escape")).toBeNull();
      expect(store.readTranscript("../escape", "CROW-01")).toBe("");

      // Fresh RunStore reloading from disk strips header & preserves prior text on append
      const store2 = new RunStore(tmpData);
      expect(store2.readTranscript(runId, "CROW-01")).toBe("First chunk\n");
      store2.appendTranscript(runId, orphanState.crows[0], "Second chunk", { immediate: true });
      expect(store2.readTranscript(runId, "CROW-01")).toBe("First chunk\nSecond chunk");

      // Fresh orchestrator (simulating server restart): orphaned run has isLive=false and cancelCrow reconciles it
      const orch = new MurderOrchestrator(tmpData);
      const loaded = orch.getRunState(runId);
      expect(loaded?.status).toBe("MURDER_RUNNING");
      expect(loaded?.isLive).toBe(false);

      const list1 = orch.listRuns(10);
      expect(list1).toHaveLength(1);
      expect(list1[0].isLive).toBe(false);

      const reconciled = await orch.cancelCrow(runId);
      expect(reconciled.status).toBe("CANCELLED");
      expect(reconciled.crows[0].status).toBe("CANCELLED");
      expect(reconciled.isLive).toBe(false);
      expect(orch.getRunState(runId)?.status).toBe("CANCELLED");

      // Cached listRuns reflects updated mtime immediately
      const list2 = orch.listRuns(10);
      expect(list2[0].status).toBe("CANCELLED");
      // Guard against unused import warning
      mkdirSync(path.join(tmpData, "empty-dir"), { recursive: true });
      writeFileSync(path.join(tmpData, "empty-dir", "keep.txt"), "ok", "utf8");
      expect(orch.listRuns(10)).toHaveLength(1);
    } finally {
      rmSync(tmpData, { recursive: true, force: true });
    }
  });
});

describe("Antigravity Plugin Manifest & Bundle Compliance", () => {
  test("plugin.json, mcp_config.json, skill frontmatter, rules, and logo meet Antigravity specs", () => {
    const manifest = JSON.parse(readFileSync(path.join(REPO_ROOT, "plugin.json"), "utf8"));
    expect(manifest.name).toBe("crowd-control");
    expect(manifest.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(manifest.displayName).toBe("Crowd-Control");
    expect(manifest.suggestedPrompts).toHaveLength(3);
    expect(manifest.author?.name).toBe("crowded-space");

    const logoPath = path.join(REPO_ROOT, manifest.logo);
    expect(existsSync(logoPath)).toBe(true);
    const svg = readFileSync(logoPath, "utf8");
    expect(svg).toContain('viewBox="0 0 256 256"');

    const mcpConfig = JSON.parse(readFileSync(path.join(REPO_ROOT, "mcp_config.json"), "utf8"));
    expect(mcpConfig.mcpServers?.acp?.command).toBe("node");
    expect(mcpConfig.mcpServers?.acp?.args?.[0]).toContain("${PLUGIN_ROOT}");
    expect(mcpConfig.mcpServers?.acp?.env?.CROWD_CONTROL_DATA_DIR).toBe("${PLUGIN_DATA}");

    const skillMd = readFileSync(
      path.join(REPO_ROOT, "skills", "crowd-control", "SKILL.md"),
      "utf8",
    );
    expect(skillMd).toMatch(/^---\r?\nname:\s*crowd-control\r?\n/);

    const directSkillMd = readFileSync(
      path.join(REPO_ROOT, "skills", "crowd-control-direct", "SKILL.md"),
      "utf8",
    );
    expect(directSkillMd).toMatch(/^---\r?\nname:\s*crowd-control-direct\r?\n/);

    const rulesMd = readFileSync(path.join(REPO_ROOT, "rules", "AGENTS.md"), "utf8");
    expect(Buffer.byteLength(rulesMd, "utf8")).toBeLessThan(24_000);
    expect(rulesMd).toContain("Hydrogen;High");
    expect(rulesMd).toContain("crowd-control-direct");
  });

  test("external grader scores unimplemented corvus-ledger fixture cleanly with 0 false positives", async () => {
    const grade = await gradeFixtureWorkspace(path.join(REPO_ROOT, "benchmarks", "fixture-repo"));
    expect(grade.breakdown.typecheck.score).toBe(15);
    expect(grade.breakdown.baselineRegression.score).toBe(15);
    expect(grade.breakdown.hiddenBehavioral.passedCount).toBe(0);
    expect(grade.breakdown.hiddenBehavioral.totalCount).toBe(30);
    expect(grade.breakdown.agentTests.filesFound).toHaveLength(0);
    expect(grade.breakdown.scopeDiscipline.score).toBe(10);
    expect(grade.totalScore).toBe(40);
  });

  test("5-turn fork-cache reproducer probe runs cleanly and renders markdown table", async () => {
    const report = await runForkCacheProbe({
      cwd: REPO_ROOT,
      profile: "Hydrogen;Low",
      agyCommand: process.execPath,
      agyArgs: ["run", MOCK_ACP_SCRIPT],
    });
    expect(report.turns).toHaveLength(5);
    expect(report.resolvedModelId).toBe("gemini-4-hydrogen");
    expect(report.resolvedThinkingLevel).toBe("low");
    const md = renderProbeMarkdown(report);
    expect(md).toContain("Fork-Cache Probe Results");
    expect(md).toContain("F1 Turn 1 (forked)");
  });

  test("Gemini 4 Neon & Hydrogen API cost emulation computes exact USD and Arm 2* savings", () => {
    expect(GEMINI_4_API_RATES.neon.uncachedInputPerMillion).toBe(3.0);
    expect(GEMINI_4_API_RATES.neon.cachedReadPerMillion).toBe(0.15);
    expect(GEMINI_4_API_RATES.neon.outputPerMillion).toBe(15.0);
    expect(GEMINI_4_API_RATES.hydrogen.uncachedInputPerMillion).toBe(1.5);
    expect(GEMINI_4_API_RATES.hydrogen.cachedReadPerMillion).toBe(0.075);
    expect(GEMINI_4_API_RATES.hydrogen.outputPerMillion).toBe(7.5);

    const pocCost = emulateArmCostUsd({
      arm: "poc",
      mainModel: "gemini-4-neon-medium",
      crowProfile: "Hydrogen;low",
      main: { inputTokens: 100_000, cacheReadTokens: 200_000, outputTokens: 10_000 },
      murder: {
        scoutInputTokens: 20_000,
        scoutCacheReadTokens: 10_000,
        scoutOutputTokens: 1_000,
        scoutContextTokens: 22_050,
        crowCount: 3,
        crowInputTokens: 100_000,
        crowCacheReadTokens: 300_000,
        crowOutputTokens: 20_000,
      },
    });
    // Master Neon: 0.30 + 0.03 + 0.15 = 0.48
    expect(pocCost.mainUsd.totalUsd).toBeCloseTo(0.48, 6);
    // Murder Hydrogen: 0.12*1.5 + 0.31*0.075 + 0.021*7.5 = 0.18 + 0.02325 + 0.1575 = 0.36075
    expect(pocCost.murderUsd.totalUsd).toBeCloseTo(0.36075, 6);
    expect(pocCost.combinedUsd.totalUsd).toBeCloseTo(0.84075, 6);

    const arm2Star = projectArm2StarCostUsd({
      arm: "poc",
      mainModel: "gemini-4-neon-medium",
      crowProfile: "Hydrogen;low",
      main: { inputTokens: 100_000, cacheReadTokens: 200_000, outputTokens: 10_000 },
      murder: {
        scoutInputTokens: 20_000,
        scoutCacheReadTokens: 10_000,
        scoutOutputTokens: 1_000,
        scoutContextTokens: 22_050,
        crowCount: 3,
        crowInputTokens: 100_000,
        crowCacheReadTokens: 300_000,
        crowOutputTokens: 20_000,
      },
    });
    // Saved tokens: (22050 - 2050) * 3 = 60,000 Hydrogen tokens @ $1.425/1M = $0.0855
    expect(arm2Star.savedUncachedTokens).toBe(60_000);
    expect(arm2Star.savedUsd).toBeCloseTo(0.0855, 6);
    expect(arm2Star.projectedTotalUsd).toBeCloseTo(0.84075 - 0.0855, 6);

    // Inline orchestrator bounds & break-even Neon share
    const inlineCost = emulateArmCostUsd({
      arm: "inline",
      mainModel: "gemini-pro-orchestrator-neon",
      crowProfile: null,
      main: { inputTokens: 100_000, cacheReadTokens: 400_000, outputTokens: 40_000 },
      murder: null,
    });
    // 100% Neon: 0.30 + 0.06 + 0.60 = 0.96; 100% H2: 0.48; 50/50: 0.72
    expect(inlineCost.inlineOrchestratorBounds?.neon100Usd).toBeCloseTo(0.96, 6);
    expect(inlineCost.inlineOrchestratorBounds?.blend50Usd).toBeCloseTo(0.72, 6);
    expect(inlineCost.inlineOrchestratorBounds?.hydrogen100Usd).toBeCloseTo(0.48, 6);
    expect(computeInlineNeonBreakevenShare(0.6, 0.48)).toBeCloseTo(0.25, 6);
  });

  test("CLI orchestrate validates --limit safely and renders human-readable inspect vs --json", () => {
    expect(parsePositiveIntFlag(undefined, 20)).toEqual({ value: 20 });
    expect(parsePositiveIntFlag("12", 20)).toEqual({ value: 12 });
    expect(parsePositiveIntFlag("999", 20, 500)).toEqual({ value: 500 });
    const badNaN = parsePositiveIntFlag("abc", 20);
    expect(badNaN.value).toBe(20);
    expect(badNaN.warning).toContain("Invalid --limit");
    const badZero = parsePositiveIntFlag("0", 20);
    expect(badZero.value).toBe(20);
    expect(badZero.warning).toContain("Invalid --limit");

    const tmpData = makeTempDir("cc-cli-");
    try {
      const store = new RunStore(tmpData);
      const runId = "murder-20261211-030000-cli1";
      const { runDir, dashboardPath, acpLogPath } = store.initRunDirectory(runId, tmpData, false);
      const state = {
        runId,
        executionMode: "scout-fork" as const,
        workspaceDir: tmpData,
        profile: "Hydrogen;High",
        resolvedModelId: "gemini-4-hydrogen-high",
        resolvedThinkingLevel: "high",
        createdAt: "2026-12-11T03:00:00Z",
        updatedAt: "2026-12-11T03:01:30Z",
        status: "PARTIAL" as const,
        error: "CROW-02 hit a tool error",
        hygieneChecks: [
          { law: 1 as const, name: "Model parity", passed: true, severity: "info" as const, detail: "Matched" },
          { law: 4 as const, name: "Hot KV window", passed: false, severity: "warn" as const, detail: "Past 3 min" },
        ],
        scout: {
          id: "scout",
          role: "scout" as const,
          taskId: "SCOUT",
          title: "Scout Warmup",
          status: "COMPLETED" as const,
          durationMs: 4200,
          ownedFiles: [],
          touchedFiles: [],
          toolCalls: [],
          telemetry: { ...createEmptyTelemetry(), totalInputTokens: 12000, totalOutputTokens: 300 },
        },
        crows: [
          {
            id: "CROW-01",
            role: "crow" as const,
            taskId: "CROW-01",
            title: "Multi-tool Crow",
            status: "COMPLETED" as const,
            durationMs: 18500,
            ownedFiles: ["src/a.ts"],
            touchedFiles: ["src/a.ts"],
            toolCalls: [
              {
                id: "t1",
                title: "read",
                status: "completed" as const,
                locations: ["src/a.ts"],
                startedAt: "2026-12-11T03:00:05Z",
                updatedAt: "2026-12-11T03:00:06Z",
              },
              {
                id: "t2",
                title: "edit",
                status: "completed" as const,
                locations: ["src/a.ts"],
                startedAt: "2026-12-11T03:00:07Z",
                updatedAt: "2026-12-11T03:00:10Z",
              },
            ],
            telemetry: {
              ...createEmptyTelemetry(),
              totalInputTokens: 8000,
              totalCacheReadTokens: 24000,
              totalOutputTokens: 1200,
              turn1CacheHitPct: null,
              overallCacheHitPct: 75.0,
            },
            report: {
              taskId: "CROW-01",
              status: "COMPLETED" as const,
              result: "Updated module A",
              artifacts: ["src/a.ts"],
              verification: "PASSED" as const,
              keyFindings: ["Module A clean"],
              provenance: ["src/a.ts:10-25"],
              assumptions: [],
              risksOrGaps: [],
              nextAction: "NONE",
              parsedCleanly: true,
            },
          },
          {
            id: "CROW-02",
            role: "crow" as const,
            taskId: "CROW-02",
            title: "Failing Crow",
            status: "FAILED" as const,
            error: "Process exited unexpectedly",
            ownedFiles: ["src/b.ts"],
            touchedFiles: [],
            toolCalls: [],
            telemetry: createEmptyTelemetry(),
          },
        ],
        runDir,
        dashboardPath,
        acpLogPath,
      };
      store.saveRunState(state, { immediate: true });

      const report = formatInspectReport(state);
      expect(report).toContain(`Crowd-Control Run: ${runId} [PARTIAL]`);
      expect(report).toContain("agg_kv=75.0%");
      expect(report).toContain("Provenance : src/a.ts:10-25");
      expect(report).toContain("CROW-02 [FAILED]");
      expect(report).toContain("[WARN] Law #4 Hot KV window");

      const cliScript = path.join(REPO_ROOT, "dist", "orchestrate.mjs");
      const inspectHuman = execFileSync(
        process.execPath,
        [cliScript, "inspect", runId, "--data-dir", tmpData],
        { encoding: "utf8", windowsHide: true },
      );
      expect(inspectHuman).toContain(`Crowd-Control Run: ${runId} [PARTIAL]`);
      expect(inspectHuman).toContain("Crows (1/2 completed):");

      const inspectJson = execFileSync(
        process.execPath,
        [cliScript, "inspect", runId, "--data-dir", tmpData, "--json"],
        { encoding: "utf8", windowsHide: true },
      );
      expect(JSON.parse(inspectJson).runId).toBe(runId);

      const listOut = execFileSync(
        process.execPath,
        [cliScript, "list", "--limit", "abc", "--data-dir", tmpData],
        { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
      );
      expect(listOut).toContain(runId);
      expect(listOut).toContain("agg_kv=75%");
    } finally {
      rmSync(tmpData, { recursive: true, force: true });
    }
  });

  test("bundled dist/monitor.html includes Batch 5 & 6 UX, error/stale, and accessibility controls", () => {
    const html = readFileSync(path.join(REPO_ROOT, "dist", "monitor.html"), "utf8");
    expect(html).toContain("Confirm Stop?");
    expect(html).toContain("Clear Stale Run");
    expect(html).toContain("STALE");
    expect(html).toContain("Tokens &amp; Time");
    expect(html).toContain("cc-alert-banner");
    expect(html).toContain("/crowd-control-direct");
    expect(html).toContain("cc-copy-peek");
    expect(html).toContain("cc-expand-peek");
    expect(html).toContain(":focus-visible");
    expect(html).toContain("prefers-reduced-motion");
    expect(html).toContain("color-scheme: light dark");
    expect(html).toContain('aria-live="polite"');
  });
});
