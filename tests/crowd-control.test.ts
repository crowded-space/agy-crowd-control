import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { isVersionAtLeast } from "../src/core/env.js";
import {
  buildScoutPrompt,
  checkDisjointFileOwnership,
  checkModelParity,
  checkScoutPrefixHygiene,
  parseCanonicalCrowReport,
  parseProfileSpec,
} from "../src/core/hygiene.js";
import { MurderOrchestrator } from "../src/core/orchestrator.js";
import { createCrowdControlMcpServer, MONITOR_URI } from "../src/mcp/server.js";
import { renderProbeMarkdown, runForkCacheProbe } from "../benchmarks/probe-fork-cache.js";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const MOCK_ACP_SCRIPT = path.join(REPO_ROOT, "tests", "mock-acp-server.ts");

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("Fork Hygiene & Core Primitives", () => {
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

      // Verify Scout transcript proves CROWD_CONTROL_CHILD=1 and Scout edit block worked
      const scoutTranscript = orchestrator.getTranscript(state.runId, "scout");
      expect(scoutTranscript).toContain("child_guard=true");
      expect(scoutTranscript).toContain("scout_edit_blocked=true");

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

      const appOnlyTool = tools.find((t) => t.name === "crowd_control_app_get_transcript");
      expect(appOnlyTool).toBeDefined();
      expect(((appOnlyTool?._meta as Record<string, unknown>)?.ui as Record<string, unknown>)?.visibility).toEqual(["app"]);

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

      // 5. App-only transcript peek returns full text without inflating Master calls
      const transcriptRes = await client.callTool({
        name: "crowd_control_app_get_transcript",
        arguments: { runId, sessionId: "CROW-MCP-1" },
      });
      const transcriptData = transcriptRes.structuredContent as { transcript: string };
      expect(transcriptData.transcript).toContain("STATUS: COMPLETED");
      expect(transcriptData.transcript).toContain("TASK_ID: CROW-MCP-1");

      await orchestrator.closeAll();
      await client.close();
      await server.close();
    } finally {
      rmSync(tmpData, { recursive: true, force: true });
      rmSync(tmpWork, { recursive: true, force: true });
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

    const rulesMd = readFileSync(path.join(REPO_ROOT, "rules", "AGENTS.md"), "utf8");
    expect(Buffer.byteLength(rulesMd, "utf8")).toBeLessThan(24_000);
    expect(rulesMd).toContain("Hydrogen;High");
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
});
