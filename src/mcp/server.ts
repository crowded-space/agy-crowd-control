import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { runDoctor } from "../core/env.js";
import { MurderOrchestrator } from "../core/orchestrator.js";
import { LiveQuotaCache } from "../core/quota.js";
import {
  DEFAULT_MURDER_PROFILE,
  type CrowContract,
  type MurderRunState,
} from "../core/types.js";

export const MONITOR_URI = "ui://crowd-control/monitor.html";

const PANE_META = {
  ui: { resourceUri: MONITOR_URI },
  "com.google.antigravity/ui": {
    entrypoints: [
      { type: "aux_pane", title: "Murder Monitor" },
      { type: "global", title: "Crowd-Control" },
    ],
  },
};

const INLINE_UI_META = {
  ui: { resourceUri: MONITOR_URI },
};

const APP_ONLY_META = {
  ui: { visibility: ["app"] as ("model" | "app")[] },
};

function resolveMonitorHtmlPath(): string | null {
  if (process.env.CROWD_CONTROL_UI_HTML && existsSync(process.env.CROWD_CONTROL_UI_HTML)) {
    return process.env.CROWD_CONTROL_UI_HTML;
  }

  const pluginRoot = process.env.PLUGIN_ROOT;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    pluginRoot ? path.join(pluginRoot, "dist", "monitor.html") : "",
    path.resolve(here, "monitor.html"),
    path.resolve(here, "../../dist/monitor.html"),
    path.resolve(process.cwd(), "dist/monitor.html"),
  ].filter(Boolean);

  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

function readMonitorHtml(): string {
  const htmlPath = resolveMonitorHtmlPath();
  if (htmlPath) {
    return readFileSync(htmlPath, "utf8");
  }
  return `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:16px;background:#090b12;color:#f1f5f9"><h2>Crowd-Control Murder Monitor</h2><p>UI bundle not built yet. Run <code>bun run build</code> inside the plugin root.</p></body></html>`;
}

function summarizeRunForMaster(run: MurderRunState): string {
  const lines: string[] = [
    `RUN_ID: ${run.runId}`,
    `EXECUTION_MODE: ${run.executionMode ?? "scout-fork"}`,
    `STATUS: ${run.status}`,
    `PROFILE: ${run.profile} (resolved: ${run.resolvedModelId ?? "default"} / ${run.resolvedThinkingLevel ?? "default"})`,
    `SCOUT: ${run.scout.status} | input=${run.scout.telemetry.totalInputTokens} cache_read=${run.scout.telemetry.totalCacheReadTokens} duration=${run.scout.durationMs ?? 0}ms`,
    `DASHBOARD_FILE: ${run.dashboardPath}`,
  ];

  if (run.crows.length > 0) {
    lines.push("", "MURDER_REPORTS:");
    for (const crow of run.crows) {
      const hitLabel =
        crow.telemetry.turn1CacheHitPct !== null
          ? `turn1_kv_hit=${crow.telemetry.turn1CacheHitPct.toFixed(1)}%`
          : crow.telemetry.overallCacheHitPct !== null
            ? `agg_kv_hit=${crow.telemetry.overallCacheHitPct.toFixed(1)}%`
            : "kv_hit=N/A";
      lines.push(
        `- [${crow.taskId}] ${crow.title} | status=${crow.status} | ${hitLabel} | in=${crow.telemetry.totalInputTokens} cache=${crow.telemetry.totalCacheReadTokens} out=${crow.telemetry.totalOutputTokens}`,
      );
      if (crow.report) {
        lines.push(`  RESULT: ${crow.report.result}`);
        lines.push(`  VERIFICATION: ${crow.report.verification}`);
        if (crow.report.artifacts.length > 0) {
          lines.push(`  ARTIFACTS: ${crow.report.artifacts.join(", ")}`);
        }
        if (crow.report.provenance.length > 0) {
          lines.push(`  PROVENANCE: ${crow.report.provenance.join(" | ")}`);
        }
        if (crow.report.keyFindings.length > 0) {
          lines.push(`  KEY_FINDINGS: ${crow.report.keyFindings.slice(0, 4).join("; ")}`);
        }
        if (crow.report.assumptions.length > 0) {
          lines.push(`  ASSUMPTIONS: ${crow.report.assumptions.join("; ")}`);
        }
        if (crow.report.risksOrGaps.length > 0) {
          lines.push(`  RISKS_OR_GAPS: ${crow.report.risksOrGaps.join("; ")}`);
        }
        if (crow.report.nextAction && crow.report.nextAction.toUpperCase() !== "NONE") {
          lines.push(`  NEXT_ACTION: ${crow.report.nextAction}`);
        }
      } else if (crow.error) {
        lines.push(`  ERROR: ${crow.error}`);
      } else if (crow.lastActivity) {
        lines.push(`  LAST_ACTIVITY: ${crow.lastActivity}`);
      }
      if (crow.transcriptPath) {
        lines.push(`  TRANSCRIPT_FILE: ${crow.transcriptPath}`);
      }
    }
  }

  const warnings = run.hygieneChecks.filter((h) => !h.passed);
  if (warnings.length > 0) {
    lines.push("", "HYGIENE_WARNINGS:");
    for (const w of warnings) {
      lines.push(`- Law #${w.law} (${w.name}): ${w.detail}`);
    }
  }

  return lines.join("\n");
}

function compactRunForStructuredContent(run: MurderRunState): Record<string, unknown> {
  // Keep structuredContent lean (far under Antigravity's 1 MiB trajectory cap)
  return {
    ...run,
    scout: { ...run.scout, toolCalls: run.scout.toolCalls.slice(-16) },
    crows: run.crows.map((c) => ({ ...c, toolCalls: c.toolCalls.slice(-16) })),
  };
}

export function createCrowdControlMcpServer(options?: {
  dataDir?: string;
  agyCommand?: string;
  agyArgs?: string[];
  isChildProcess?: boolean;
}): { server: McpServer; orchestrator: MurderOrchestrator } {
  const isChild = options?.isChildProcess ?? process.env.CROWD_CONTROL_CHILD === "1";
  const quotaCache = new LiveQuotaCache({ agyCommand: options?.agyCommand });
  const orchestrator = new MurderOrchestrator(options?.dataDir, { quotaCache });

  const server = new McpServer(
    {
      name: "crowd-control-acp",
      version: "0.1.0",
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    },
  );

  // CRITICAL RECURSION & CACHE-PARITY GUARD:
  // When spawned inside a child `agy acp` Scout or Crow process, register ZERO tools & ZERO resources.
  if (isChild) {
    return { server, orchestrator };
  }

  // Register MCP App UI resource (`ui://crowd-control/monitor.html`)
  registerAppResource(
    server,
    "Crowd-Control Murder Monitor",
    MONITOR_URI,
    {
      description: "Live interactive Murder Monitor side panel and run explorer for Antigravity 2.0.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: MONITOR_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: readMonitorHtml(),
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    }),
  );

  // 1. Doctor / preflight check
  server.registerTool(
    "crowd_control_doctor",
    {
      title: "Crowd-Control Preflight Doctor",
      description:
        "Verify Antigravity CLI (`agy` >= 1.5.23), ACP support, and runtime prerequisites before launching a Scout or Murder.",
      inputSchema: {
        agyPath: z.string().optional().describe("Optional explicit path to the agy binary."),
      },
    },
    async ({ agyPath }) => {
      const report = runDoctor(agyPath ?? options?.agyCommand);
      const lines = [
        `CROWD_CONTROL_DOCTOR: ${report.ok ? "READY" : "MISSING_PREREQUISITES"}`,
        `agy_found: ${report.agyFound}${report.agyPath ? ` (${report.agyPath})` : ""}`,
        `agy_version: ${report.agyVersion ?? "N/A"} (minimum: ${report.agyMinVersion})`,
        `acp_supported: ${report.acpSupported}`,
        `node: ${report.nodeVersion}${report.bunVersion ? ` | bun: ${report.bunVersion}` : ""}`,
      ];
      if (!report.ok) {
        lines.push(`install_command: ${report.installCommand}`);
        lines.push(`auth_hint: ${report.authHint}`);
        for (const issue of report.issues) {
          lines.push(`issue: ${issue}`);
        }
      }
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: report as unknown as Record<string, unknown>,
      };
    },
  );

  // 2. Murder Monitor entrypoint (aux_pane + global sidebar; must accept `{}`)
  registerAppTool(
    server,
    "crowd_control_monitor",
    {
      title: "Murder Monitor",
      description:
        "Auto-open or refresh the interactive Crowd-Control Murder Monitor side panel (`aux_pane`) showing live Google AI Plan 5h/Weekly limits, Scout warmup, parallel Crows, live tool calls, and KV cache hits. Call immediately with `{}` when `/crowd-control` or `/crowd-control-direct` is triggered, and call again with `{ runId }` after launching a run to focus the open pane.",
      inputSchema: {
        runId: z.string().optional().describe("Optional run ID to focus; defaults to latest run."),
      },
      _meta: PANE_META,
    },
    async ({ runId }) => {
      // Pre-warm live Google AI Plan quota in the background so the auto-opened
      // Murder Monitor side panel displays 5h/Weekly limits as fast as possible.
      if (!options?.agyArgs && !quotaCache.peek()) {
        void quotaCache.get(false);
      }
      const run = runId
        ? orchestrator.getRunState(runId)
        : orchestrator.getLatestRunState();
      const runs = orchestrator.listRuns(25);

      return {
        content: [
          {
            type: "text",
            text: run
              ? summarizeRunForMaster(run)
              : "Murder Monitor ready. No runs recorded yet. Call `crowd_control_scout` to warm a Scout session.",
          },
        ],
        structuredContent: {
          run: run ? compactRunForStructuredContent(run) : null,
          runs,
          quota: quotaCache.peek(),
        },
      };
    },
  );

  // 3. Scout warmup (`session/new`) — auto-opens/updates Murder Monitor side pane
  registerAppTool(
    server,
    "crowd_control_scout",
    {
      title: "Run Scout (KV Cache Warmup)",
      description:
        "Start an `agy acp` Scout session on the chosen Murder profile (default `Hydrogen;High`, Low Profile `Hydrogen;Medium`, Extra `Hydrogen;xHigh`), read plan.md and target files once to warm the KV cache, and keep the session live for immediate `session/fork`.",
      inputSchema: {
        workspaceDir: z.string().describe("Absolute path to the target project workspace."),
        profile: z
          .string()
          .default(DEFAULT_MURDER_PROFILE)
          .describe("User-selected Murder profile: `Hydrogen;High` (Default), `Hydrogen;Medium` (Low Profile), or `Hydrogen;xHigh` (Extra)."),
        rawModelId: z.string().optional().describe("Optional exact wire model ID override."),
        rawThinkingLevel: z.string().optional().describe("Optional exact thinking-level override."),
        scopeSummary: z.string().describe("Concise architecture/research scope for the Scout."),
        targetFiles: z
          .array(z.string())
          .describe("Workspace-relative or absolute paths the Scout must read to warm the shared KV cache."),
        planPath: z.string().optional().describe("Optional path to Master's plan.md."),
        planText: z.string().optional().describe("Optional inline plan content (keep free of dynamic timestamps/worker IDs)."),
        extraInstructions: z.string().optional().describe("Optional read-only Scout guidance."),
        sandbox: z.boolean().optional().describe("Run `agy acp` with `--sandbox`."),
        dangerouslySkipPermissions: z
          .boolean()
          .optional()
          .describe("Pass `--dangerously-skip-permissions` to `agy acp` (sandbox/disposable environments only)."),
        agent: z.string().optional().describe("Optional custom agent name (`--agent`)."),
        scoutTimeoutMs: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Scout warmup timeout in ms (default 180000; pass 0 for unlimited on large repos)."),
      },
      _meta: INLINE_UI_META,
    },
    async (args) => {
      const run = await orchestrator.startScout(
        {
          workspaceDir: args.workspaceDir,
          scopeSummary: args.scopeSummary,
          targetFiles: args.targetFiles,
          planPath: args.planPath,
          planText: args.planText,
          extraInstructions: args.extraInstructions,
        },
        {
          profile: args.profile || DEFAULT_MURDER_PROFILE,
          rawModelId: args.rawModelId,
          rawThinkingLevel: args.rawThinkingLevel,
        },
        {
          agyCommand: options?.agyCommand,
          agyArgs: options?.agyArgs,
          sandbox: args.sandbox,
          dangerouslySkipPermissions: args.dangerouslySkipPermissions,
          agent: args.agent,
          scoutTimeoutMs: args.scoutTimeoutMs,
        },
      );

      return {
        content: [
          {
            type: "text",
            text: `${summarizeRunForMaster(run)}\n\nScout is warm. Immediately call \`crowd_control_fork_murder\` with runId="${run.runId}" within the hot KV window.`,
          },
        ],
        structuredContent: {
          run: compactRunForStructuredContent(run),
          runs: orchestrator.listRuns(20),
        },
      };
    },
  );

  // 4. Fork Murder (`session/fork` × N + parallel `session/prompt`)
  const crowContractSchema = z.object({
    taskId: z.string().describe("Stable unique task ID (e.g. CROW-01)."),
    roleTitle: z.string().describe("Short descriptive role (e.g. Auth Middleware Refactor)."),
    goal: z.string().describe("Single clear sentence stating the exact required outcome."),
    minimalContext: z.string().optional().describe("Minimal task-specific context beyond the shared Scout files."),
    inputs: z.array(z.string()).optional().describe("Explicit input files or upstream references."),
    ownedFiles: z
      .array(z.string())
      .describe("Exclusive file paths this Crow may edit (disjoint across parallel Crows)."),
    nonGoals: z.array(z.string()).optional().describe("Explicit scope exclusions."),
    instructions: z.array(z.string()).min(1).describe("Concrete step-by-step execution instructions."),
    constraints: z
      .object({
        must: z.array(z.string()).optional(),
        mustNot: z.array(z.string()).optional(),
        toolsAllowed: z.array(z.string()).optional(),
        toolsForbidden: z.array(z.string()).optional(),
        security: z.array(z.string()).optional(),
      })
      .optional(),
    verificationPlan: z
      .object({
        target: z.string(),
        checks: z.array(z.string()),
        evidenceRequired: z.string(),
        independentReviewerRequired: z.boolean().optional(),
      })
      .optional(),
    successCriteria: z.array(z.string()).min(1).describe("Binary, testable completion checks."),
    blockedProtocol: z.string().optional(),
    isVerifier: z.boolean().optional().describe("Set true for an independent read-only Verifier Crow."),
  });

  registerAppTool(
    server,
    "crowd_control_fork_murder",
    {
      title: "Fork Murder (Parallel Crows)",
      description:
        "Immediately fork a warm Scout session N times via `agy acp` `session/fork` and dispatch each Crow's post-fork 9-section Delegation Contract in parallel.",
      inputSchema: {
        runId: z.string().describe("Run ID returned by `crowd_control_scout`."),
        crows: z.array(crowContractSchema).min(1).describe("Parallel Crow delegation contracts."),
        wait: z
          .boolean()
          .default(true)
          .describe("If true, await completion up to `maxWaitMs`; if false, return immediately so the user can watch live in the Murder Monitor and Master can call `crowd_control_wait_murder`."),
        maxWaitMs: z
          .number()
          .int()
          .min(0)
          .max(150_000)
          .default(120_000)
          .describe("Maximum ms to block when wait=true before returning an interim checkpoint (default 120000, max 150000; Crows keep running uninterrupted with NO hard timeout)."),
        closeWhenDone: z
          .boolean()
          .default(false)
          .describe("Close the underlying ACP process once all Crows finish (keep false if you still plan to fork a Verifier Crow from the same Scout)."),
        allowFileOverlap: z
          .boolean()
          .default(false)
          .describe("Override disjoint file ownership check (keep false unless isolated)."),
      },
      _meta: INLINE_UI_META,
    },
    async ({ runId, crows, wait, maxWaitMs, closeWhenDone, allowFileOverlap }) => {
      await orchestrator.forkMurder(runId, crows as CrowContract[], {
        wait: false,
        allowFileOverlap,
      });

      let done = false;
      let run = orchestrator.getRunState(runId)!;
      if (wait) {
        const awaited = await orchestrator.waitMurder(runId, maxWaitMs);
        done = awaited.done;
        run = awaited.state;
      }
      if (done && closeWhenDone) {
        await orchestrator.closeRun(runId);
        run = orchestrator.getRunState(runId) ?? run;
      }

      const suffix = done
        ? "\nAll Crows reached terminal state. Inspect reports above and verify before integrating."
        : `\nMurder is running live with NO hard Crow timeout. Watch progress in the Murder Monitor side panel, and schedule a 4-minute cache-warm wakeup (\`schedule({ DurationSeconds: 240, Prompt: "Check Murder progress for run ${runId} via crowd_control_wait_murder({ runId: '${runId}', maxWaitMs: 0 })" })\` — always use 240s / 4 minutes, never 120s).`;

      return {
        content: [{ type: "text", text: `${summarizeRunForMaster(run)}${suffix}` }],
        structuredContent: {
          done,
          run: compactRunForStructuredContent(run),
          runs: orchestrator.listRuns(20),
        },
      };
    },
  );

  // 4b. Direct Cold Murder (Original Concept: Plan -> Direct Parallel Cold Crows, NO Scout / NO session/fork)
  registerAppTool(
    server,
    "crowd_control_dispatch_cold",
    {
      title: "Dispatch Direct Cold Murder (No Scout/Fork)",
      description:
        "Original Concept Master-Worker distribution: skips Scout and `session/fork`, opening N independent cold `session/new` Crows directly in parallel on the chosen profile (`Hydrogen;High`, `Hydrogen;Medium`, `Hydrogen;xHigh`, or `Hydrogen;low`).",
      inputSchema: {
        workspaceDir: z.string().describe("Absolute path to the target project workspace."),
        profile: z
          .string()
          .default(DEFAULT_MURDER_PROFILE)
          .describe("User-selected Crow profile (e.g. `Hydrogen;High`, `Hydrogen;Medium`, `Hydrogen;xHigh`, or `Hydrogen;low`)."),
        rawModelId: z.string().optional(),
        rawThinkingLevel: z.string().optional(),
        planPath: z.string().optional().describe("Optional path to Master's plan.md."),
        planText: z.string().optional().describe("Optional inline plan excerpt."),
        sharedFiles: z
          .array(z.string())
          .optional()
          .describe("Shared reference files each cold Crow should inspect as needed."),
        crows: z.array(crowContractSchema).min(1).describe("Parallel Crow delegation contracts."),
        wait: z.boolean().default(true),
        maxWaitMs: z
          .number()
          .int()
          .min(0)
          .max(150_000)
          .default(120_000)
          .describe("Maximum ms to block when wait=true before returning an interim checkpoint (default 120000, max 150000; pass 0 for instant check)."),
        closeWhenDone: z.boolean().default(true),
        allowFileOverlap: z.boolean().default(false),
        sandbox: z.boolean().optional(),
        dangerouslySkipPermissions: z.boolean().optional(),
        agent: z.string().optional(),
      },
      _meta: INLINE_UI_META,
    },
    async (args) => {
      const { done, state: run } = await orchestrator.dispatchColdMurder(
        {
          workspaceDir: args.workspaceDir,
          contracts: args.crows as CrowContract[],
          profileSpec: {
            profile: args.profile || DEFAULT_MURDER_PROFILE,
            rawModelId: args.rawModelId,
            rawThinkingLevel: args.rawThinkingLevel,
          },
          planPath: args.planPath,
          planText: args.planText,
          sharedFiles: args.sharedFiles,
          wait: args.wait,
          maxWaitMs: args.maxWaitMs,
          closeWhenDone: args.closeWhenDone,
        },
        {
          agyCommand: options?.agyCommand,
          agyArgs: options?.agyArgs,
          allowFileOverlap: args.allowFileOverlap,
          sandbox: args.sandbox,
          dangerouslySkipPermissions: args.dangerouslySkipPermissions,
          agent: args.agent,
        },
      );

      const suffix = done
        ? "\nAll direct cold Crows reached terminal state. Inspect reports above and verify before integrating."
        : `\nDirect cold Murder is running live with NO hard Crow timeout. Watch progress in Murder Monitor, and schedule a 4-minute cache-warm wakeup (\`schedule({ DurationSeconds: 240, Prompt: "Check Murder progress for run ${run.runId} via crowd_control_wait_murder({ runId: '${run.runId}', maxWaitMs: 0 })" })\` — always use 240s / 4 minutes, never 120s).`;

      return {
        content: [{ type: "text", text: `${summarizeRunForMaster(run)}${suffix}` }],
        structuredContent: {
          done,
          run: compactRunForStructuredContent(run),
          runs: orchestrator.listRuns(20),
        },
      };
    },
  );

  // 5. Wait for Murder completion
  registerAppTool(
    server,
    "crowd_control_wait_murder",
    {
      title: "Wait for Murder Reports",
      description:
        "Wait for running Crows in a Murder to finish (up to `maxWaitMs`) and return compact Canonical Crow Output Contracts + Turn-1 KV cache telemetry.",
      inputSchema: {
        runId: z.string().describe("Active run ID."),
        maxWaitMs: z
          .number()
          .int()
          .min(0)
          .max(150_000)
          .default(120_000)
          .describe("Wait window in ms (pass `0` for an instant non-blocking progress check on 4-minute `schedule` wakeups; default 120000, max 150000)."),
        closeWhenDone: z
          .boolean()
          .default(false)
          .describe("Close the underlying ACP process once all Crows finish (keep false if you still plan to fork a Verifier Crow from the same Scout)."),
      },
      _meta: INLINE_UI_META,
    },
    async ({ runId, maxWaitMs, closeWhenDone }) => {
      const { done, state: run } = await orchestrator.waitMurder(runId, maxWaitMs);
      if (done && closeWhenDone) {
        await orchestrator.closeRun(runId);
      }

      const waitHint = done
        ? ""
        : `\nNext: Schedule a 4-minute cache-warm wakeup (\`schedule({ DurationSeconds: 240, Prompt: "Check Murder progress for run ${runId} via crowd_control_wait_murder({ runId: '${runId}', maxWaitMs: 0 })" })\` — always 240s / 4 minutes, never 120s) while Crows finish uninterrupted.`;

      return {
        content: [
          {
            type: "text",
            text: `${summarizeRunForMaster(run)}\nDONE: ${done}${waitHint}`,
          },
        ],
        structuredContent: {
          done,
          run: compactRunForStructuredContent(run),
        },
      };
    },
  );

  // 6. Peek snapshot (plain text for Master / non-UI clients)
  server.registerTool(
    "crowd_control_peek",
    {
      title: "Peek Murder Status",
      description:
        "Return a compact status & KV-cache telemetry snapshot for an active or past Murder run (and optionally the tail of one Crow's transcript).",
      inputSchema: {
        runId: z.string().optional().describe("Run ID (defaults to latest run)."),
        sessionId: z
          .string()
          .optional()
          .describe("Optional `scout` or Crow `taskId` to include the last 40 lines of its transcript."),
      },
    },
    async ({ runId, sessionId }) => {
      const run = runId
        ? orchestrator.getRunState(runId)
        : orchestrator.getLatestRunState();
      if (!run) {
        return { content: [{ type: "text", text: "No Crowd-Control runs found." }] };
      }

      let text = summarizeRunForMaster(run);
      if (sessionId) {
        const transcript = orchestrator.getTranscript(run.runId, sessionId);
        const tail = transcript.split(/\r?\n/).slice(-40).join("\n");
        text += `\n\n--- TRANSCRIPT TAIL (${sessionId}) ---\n${tail || "(empty)"}`;
      }

      return {
        content: [{ type: "text", text }],
        structuredContent: { run: compactRunForStructuredContent(run) },
      };
    },
  );

  // 7. Cancel Crow or Murder
  server.registerTool(
    "crowd_control_cancel",
    {
      title: "Cancel Crow or Murder",
      description:
        "Cancel a specific running Crow by `taskId`, or stop active sessions and close the ACP subprocess when `taskId` is omitted (preserves terminal COMPLETED / PARTIAL / FAILED status and reconciles orphaned runs after restart).",
      inputSchema: {
        runId: z.string(),
        taskId: z.string().optional().describe("Omit to stop the entire Murder and close the ACP process."),
      },
    },
    async ({ runId, taskId }) => {
      const run = await orchestrator.cancelCrow(runId, taskId);
      return {
        content: [{ type: "text", text: summarizeRunForMaster(run) }],
        structuredContent: { run: compactRunForStructuredContent(run) },
      };
    },
  );

  // 8. Clean Phase F teardown (close finished ACP subprocess without conflating with cancel)
  server.registerTool(
    "crowd_control_close",
    {
      title: "Close Completed Run",
      description:
        "Cleanly close the underlying `agy acp` subprocess for a completed/finished run while preserving its terminal status. Prefer this over `crowd_control_cancel` at Phase F teardown.",
      inputSchema: {
        runId: z.string().describe("Run ID to close."),
        force: z
          .boolean()
          .optional()
          .default(false)
          .describe("Set true to cancel any still-running sessions before closing."),
      },
    },
    async ({ runId, force }) => {
      const run = await orchestrator.closeRunSafe(runId, force);
      return {
        content: [{ type: "text", text: `${summarizeRunForMaster(run)}\nCLOSED: true` }],
        structuredContent: { closed: true, run: compactRunForStructuredContent(run) },
      };
    },
  );

  // === APP-ONLY TOOLS (`visibility: ["app"]` — hidden from the model, ZERO Master tokens!) ===

  registerAppTool(
    server,
    "crowd_control_app_list_runs",
    {
      title: "List Runs (App)",
      description: "App-only run history for the Murder Monitor UI.",
      inputSchema: { limit: z.number().int().positive().default(25) },
      _meta: APP_ONLY_META,
    },
    async ({ limit }) => {
      const runs = orchestrator.listRuns(limit);
      return {
        content: [{ type: "text", text: JSON.stringify({ runs }) }],
        structuredContent: { runs },
      };
    },
  );

  registerAppTool(
    server,
    "crowd_control_app_get_run",
    {
      title: "Get Run State (App)",
      description: "App-only live polling state for the Murder Monitor UI.",
      inputSchema: { runId: z.string() },
      _meta: APP_ONLY_META,
    },
    async ({ runId }) => {
      const run = orchestrator.getRunState(runId);
      return {
        content: [{ type: "text", text: JSON.stringify({ run }) }],
        structuredContent: { run },
      };
    },
  );

  registerAppTool(
    server,
    "crowd_control_app_get_transcript",
    {
      title: "Get Live Transcript (App)",
      description: "App-only full transcript fetcher for live Crow peeking without inflating model context.",
      inputSchema: {
        runId: z.string(),
        sessionId: z.string(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ runId, sessionId }) => {
      const transcript = orchestrator.getTranscript(runId, sessionId);
      return {
        content: [{ type: "text", text: transcript }],
        structuredContent: { runId, sessionId, transcript },
      };
    },
  );

  registerAppTool(
    server,
    "crowd_control_app_cancel_crow",
    {
      title: "Cancel Crow (App)",
      description: "App-only cancel trigger from the Murder Monitor UI.",
      inputSchema: {
        runId: z.string(),
        taskId: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ runId, taskId }) => {
      const run = await orchestrator.cancelCrow(runId, taskId);
      return {
        content: [{ type: "text", text: JSON.stringify({ run }) }],
        structuredContent: { run },
      };
    },
  );

  registerAppTool(
    server,
    "crowd_control_app_get_quota",
    {
      title: "Get Antigravity Plan Quota (App)",
      description: "App-only live 5-hour and weekly Google AI Plan quota fetcher via agy /usage.",
      inputSchema: {
        force: z.boolean().optional().default(false),
      },
      _meta: APP_ONLY_META,
    },
    async ({ force }) => {
      const quota = options?.agyArgs ? null : await quotaCache.get(force);
      return {
        content: [{ type: "text", text: JSON.stringify({ quota }) }],
        structuredContent: { quota },
      };
    },
  );

  return { server, orchestrator };
}

async function main(): Promise<void> {
  const { server, orchestrator } = createCrowdControlMcpServer();
  const transport = new StdioServerTransport();

  const cleanup = async () => {
    await orchestrator.closeAll();
    await server.close();
  };

  process.on("SIGINT", () => {
    void cleanup().finally(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    void cleanup().finally(() => process.exit(0));
  });

  await server.connect(transport);
}

// Only run stdio transport when executed directly as an entrypoint
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((err) => {
    process.stderr.write(`[crowd-control-mcp] fatal: ${err instanceof Error ? err.stack : String(err)}\n`);
    process.exit(1);
  });
}
