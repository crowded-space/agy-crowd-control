import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { MurderRunState, SessionState } from "./types.js";

export interface RunSummaryItem {
  runId: string;
  workspaceDir: string;
  profile: string;
  status: MurderRunState["status"];
  createdAt: string;
  updatedAt: string;
  crowCount: number;
  avgTurn1CacheHitPct: number | null;
  dashboardPath: string;
}

export class RunStore {
  private transcripts = new Map<string, string>();
  private workspaceMirrorDirs = new Map<string, string>();

  constructor(private readonly dataDir: string) {
    mkdirSync(this.runsRoot(), { recursive: true });
  }

  runsRoot(): string {
    return path.join(this.dataDir, "runs");
  }

  initRunDirectory(
    runId: string,
    workspaceDir: string,
    mirrorToWorkspace = true,
  ): { runDir: string; dashboardPath: string; acpLogPath: string } {
    const runDir = path.join(this.runsRoot(), runId);
    mkdirSync(runDir, { recursive: true });

    let primaryDashboard = path.join(runDir, "dashboard.md");
    if (mirrorToWorkspace) {
      const mirrorDir = path.join(workspaceDir, ".crowd-control", "runs", runId);
      try {
        mkdirSync(mirrorDir, { recursive: true });
        this.workspaceMirrorDirs.set(runId, mirrorDir);
        primaryDashboard = path.join(mirrorDir, "dashboard.md");
      } catch {
        // Non-fatal if workspace is read-only; keep dataDir copy
      }
    }

    return {
      runDir,
      dashboardPath: primaryDashboard,
      acpLogPath: path.join(runDir, "acp.log"),
    };
  }

  getTranscriptPath(runId: string, sessionKey: string): string {
    const mirrorDir = this.workspaceMirrorDirs.get(runId);
    const filename = `${safeFilename(sessionKey)}.md`;
    return path.join(mirrorDir ?? path.join(this.runsRoot(), runId), filename);
  }

  appendTranscript(runId: string, session: SessionState, chunk: string): void {
    const cacheKey = `${runId}:${session.id}`;
    const existing = this.transcripts.get(cacheKey) ?? "";
    const next = existing + chunk;
    this.transcripts.set(cacheKey, next);

    const filename = `${safeFilename(session.id)}.md`;
    const body = this.renderTranscriptMarkdown(session, next);

    const dataPath = path.join(this.runsRoot(), runId, filename);
    writeFileSync(dataPath, body, "utf8");

    const mirrorDir = this.workspaceMirrorDirs.get(runId);
    if (mirrorDir) {
      try {
        writeFileSync(path.join(mirrorDir, filename), body, "utf8");
      } catch {
        // ignore mirror write failures
      }
    }
  }

  readTranscript(runId: string, sessionId: string): string {
    const cacheKey = `${runId}:${sessionId}`;
    const mem = this.transcripts.get(cacheKey);
    if (mem !== undefined) return mem;

    const dataPath = path.join(this.runsRoot(), runId, `${safeFilename(sessionId)}.md`);
    if (existsSync(dataPath)) {
      return readFileSync(dataPath, "utf8");
    }
    return "";
  }

  appendEvent(runId: string, event: Record<string, unknown>): void {
    const line = `${JSON.stringify({ ts: new Date().toISOString(), ...event })}\n`;
    const eventPath = path.join(this.runsRoot(), runId, "events.jsonl");
    try {
      appendFileSync(eventPath, line, "utf8");
    } catch {
      // ignore
    }
  }

  saveRunState(state: MurderRunState): void {
    state.updatedAt = new Date().toISOString();
    const statePath = path.join(state.runDir, "state.json");
    const json = JSON.stringify(state, null, 2);
    writeFileSync(statePath, json, "utf8");

    const dashboardMd = this.renderDashboardMarkdown(state);
    writeFileSync(path.join(state.runDir, "dashboard.md"), dashboardMd, "utf8");

    const mirrorDir = this.workspaceMirrorDirs.get(state.runId);
    if (mirrorDir) {
      try {
        writeFileSync(path.join(mirrorDir, "dashboard.md"), dashboardMd, "utf8");
        writeFileSync(path.join(mirrorDir, "state.json"), json, "utf8");
      } catch {
        // ignore
      }
    }
  }

  loadRunState(runId: string): MurderRunState | null {
    const statePath = path.join(this.runsRoot(), runId, "state.json");
    if (!existsSync(statePath)) return null;
    try {
      return JSON.parse(readFileSync(statePath, "utf8")) as MurderRunState;
    } catch {
      return null;
    }
  }

  listRuns(limit = 25): RunSummaryItem[] {
    const root = this.runsRoot();
    if (!existsSync(root)) return [];

    const dirs = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);

    const summaries: RunSummaryItem[] = [];
    for (const dir of dirs) {
      const state = this.loadRunState(dir);
      if (!state) continue;

      const hits = state.crows
        .map((c) => c.telemetry.turn1CacheHitPct)
        .filter((v): v is number => typeof v === "number");
      const avgHit =
        hits.length > 0
          ? Number((hits.reduce((a, b) => a + b, 0) / hits.length).toFixed(1))
          : null;

      summaries.push({
        runId: state.runId,
        workspaceDir: state.workspaceDir,
        profile: state.profile,
        status: state.status,
        createdAt: state.createdAt,
        updatedAt: state.updatedAt,
        crowCount: state.crows.length,
        avgTurn1CacheHitPct: avgHit,
        dashboardPath: state.dashboardPath,
      });
    }

    return summaries
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  private renderTranscriptMarkdown(session: SessionState, body: string): string {
    const header = [
      `# ${session.role.toUpperCase()} — ${session.title} (\`${session.taskId}\`)`,
      "",
      `- **Status:** \`${session.status}\``,
      `- **ACP Session:** \`${session.acpSessionId ?? "pending"}\``,
      `- **Turn-1 KV Cache Hit:** ${session.telemetry.turn1CacheHitPct !== null ? `${session.telemetry.turn1CacheHitPct.toFixed(1)}%` : "pending"}`,
      `- **Tokens:** input=${session.telemetry.totalInputTokens}, cache_read=${session.telemetry.totalCacheReadTokens}, output=${session.telemetry.totalOutputTokens}`,
      `- **Touched Files:** ${session.touchedFiles.length > 0 ? session.touchedFiles.map((f) => `\`${f}\``).join(", ") : "none"}`,
      "",
      "---",
      "",
    ].join("\n");

    return `${header}${body}`;
  }

  private renderDashboardMarkdown(state: MurderRunState): string {
    const lines: string[] = [
      `# Crowd-Control Murder Monitor — \`${state.runId}\``,
      "",
      `| Field | Value |`,
      `| :--- | :--- |`,
      `| **Status** | \`${state.status}\` |`,
      `| **Profile** | \`${state.profile}\` (resolved: \`${state.resolvedModelId ?? "pending"}\` / \`${state.resolvedThinkingLevel ?? "default"}\`) |`,
      `| **Workspace** | \`${state.workspaceDir}\` |`,
      `| **Created** | ${state.createdAt} |`,
      `| **3-Min Return Target** | ${state.targetReturnDeadlineAt ?? "pending scout"} |`,
      `| **~5-Min KV Cliff** | ${state.hotCacheCliffAt ?? "pending scout"} |`,
      "",
      "## Scout (Cache Warmup)",
      `- **Status:** \`${state.scout.status}\` | **Input Tokens:** ${state.scout.telemetry.totalInputTokens} | **Cache Read:** ${state.scout.telemetry.totalCacheReadTokens} | **Duration:** ${formatDuration(state.scout.durationMs)}`,
      `- **Transcript:** ${state.scout.transcriptPath ?? "N/A"}`,
      "",
      "## Murder (Forked Crows)",
      "",
      "| Task ID | Role | Status | Turn-1 Cache Hit | Input / CacheRead / Out | Duration | Last Activity |",
      "| :--- | :--- | :--- | :---: | :---: | :---: | :--- |",
    ];

    if (state.crows.length === 0) {
      lines.push("| *(awaiting fork)* | — | — | — | — | — | — |");
    } else {
      for (const crow of state.crows) {
        const hit =
          crow.telemetry.turn1CacheHitPct !== null
            ? `${crow.telemetry.turn1CacheHitPct.toFixed(1)}%`
            : "—";
        const tok = `${crow.telemetry.totalInputTokens} / ${crow.telemetry.totalCacheReadTokens} / ${crow.telemetry.totalOutputTokens}`;
        lines.push(
          `| \`${crow.taskId}\` | ${crow.title} | \`${crow.status}\` | **${hit}** | ${tok} | ${formatDuration(crow.durationMs)} | ${(crow.lastActivity ?? "—").replace(/\|/g, "/")} |`,
        );
      }
    }

    lines.push("", "## Fork Hygiene Checks");
    for (const h of state.hygieneChecks) {
      const icon = h.passed ? "PASS" : h.severity === "error" ? "FAIL" : "WARN";
      lines.push(`- **[${icon}] Law #${h.law} — ${h.name}:** ${h.detail}`);
    }

    return lines.join("\n");
  }
}

function safeFilename(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

function formatDuration(ms?: number): string {
  if (ms === undefined) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}
