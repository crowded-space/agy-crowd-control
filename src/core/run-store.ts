import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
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
  avgOverallCacheHitPct?: number | null;
  dashboardPath: string;
  isLive?: boolean;
}

const STREAM_FLUSH_DEBOUNCE_MS = 350;
const TRANSCRIPT_HEADER_RE =
  /^# [A-Z]+ — [^\r\n]+\r?\n\r?\n(?:- \*\*[^\r\n]+\r?\n)+\r?\n---\r?\n(?:\r?\n)?/;

function writeFileAtomic(filePath: string, content: string): void {
  const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    writeFileSync(tmpPath, content, "utf8");
    renameSync(tmpPath, filePath);
  } catch {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
    writeFileSync(filePath, content, "utf8");
  }
}

function escapeMdCell(raw: string): string {
  return raw.replace(/\r?\n/g, " ").replace(/\|/g, "/").trim();
}

export class RunStore {
  private transcripts = new Map<string, string>();
  private workspaceMirrorDirs = new Map<string, string>();
  private summaryCache = new Map<string, { mtimeMs: number; item: RunSummaryItem }>();
  private pendingStateSaves = new Map<
    string,
    { state: MurderRunState; timer: ReturnType<typeof setTimeout> }
  >();
  private pendingTranscriptFlushes = new Map<
    string,
    { runId: string; session: SessionState; timer: ReturnType<typeof setTimeout> }
  >();

  constructor(private readonly dataDir: string) {
    mkdirSync(this.runsRoot(), { recursive: true });
  }

  runsRoot(): string {
    return path.join(this.dataDir, "runs");
  }

  private resolveSafeRunDir(runId: string): string | null {
    const trimmed = runId.trim();
    if (!trimmed || trimmed === "." || trimmed === ".." || /[\\/]/.test(trimmed)) {
      return null;
    }
    const root = path.resolve(this.runsRoot());
    const resolved = path.resolve(root, trimmed);
    if (resolved === root || !resolved.startsWith(`${root}${path.sep}`)) {
      return null;
    }
    return resolved;
  }

  initRunDirectory(
    runId: string,
    workspaceDir: string,
    mirrorToWorkspace = true,
  ): { runDir: string; dashboardPath: string; acpLogPath: string } {
    const runDir = this.resolveSafeRunDir(runId);
    if (!runDir) {
      throw new Error(`Invalid runId: ${runId}`);
    }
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
    const fallbackDir = this.resolveSafeRunDir(runId) ?? path.join(this.runsRoot(), safeFilename(runId));
    return path.join(mirrorDir ?? fallbackDir, filename);
  }

  appendTranscript(
    runId: string,
    session: SessionState,
    chunk: string,
    opts?: { immediate?: boolean },
  ): void {
    const cacheKey = `${runId}:${session.id}`;
    let existing = this.transcripts.get(cacheKey);
    if (existing === undefined) {
      existing = this.readTranscript(runId, session.id);
    }
    const next = existing + chunk;
    this.transcripts.set(cacheKey, next);

    if (opts?.immediate === false) {
      const pending = this.pendingTranscriptFlushes.get(cacheKey);
      if (pending) {
        pending.session = session;
        return;
      }
      const timer = setTimeout(() => {
        this.pendingTranscriptFlushes.delete(cacheKey);
        this.writeTranscriptToDisk(runId, session);
      }, STREAM_FLUSH_DEBOUNCE_MS);
      timer.unref?.();
      this.pendingTranscriptFlushes.set(cacheKey, { runId, session, timer });
      return;
    }

    const pending = this.pendingTranscriptFlushes.get(cacheKey);
    if (pending) {
      clearTimeout(pending.timer);
      this.pendingTranscriptFlushes.delete(cacheKey);
    }
    this.writeTranscriptToDisk(runId, session);
  }

  private writeTranscriptToDisk(runId: string, session: SessionState): void {
    const runDir = this.resolveSafeRunDir(runId);
    if (!runDir) return;
    const cacheKey = `${runId}:${session.id}`;
    const bodyText = this.transcripts.get(cacheKey) ?? "";
    const filename = `${safeFilename(session.id)}.md`;
    const rendered = this.renderTranscriptMarkdown(session, bodyText);

    try {
      writeFileSync(path.join(runDir, filename), rendered, "utf8");
    } catch {
      // ignore if run dir was removed during cleanup
    }

    const mirrorDir = this.workspaceMirrorDirs.get(runId);
    if (mirrorDir) {
      try {
        writeFileSync(path.join(mirrorDir, filename), rendered, "utf8");
      } catch {
        // ignore mirror write failures
      }
    }
  }

  readTranscript(runId: string, sessionId: string): string {
    const cacheKey = `${runId}:${sessionId}`;
    const mem = this.transcripts.get(cacheKey);
    if (mem !== undefined) return mem;

    const runDir = this.resolveSafeRunDir(runId);
    if (!runDir) return "";
    const dataPath = path.join(runDir, `${safeFilename(sessionId)}.md`);
    if (existsSync(dataPath)) {
      const raw = readFileSync(dataPath, "utf8");
      return raw.replace(TRANSCRIPT_HEADER_RE, "");
    }
    return "";
  }

  appendEvent(runId: string, event: Record<string, unknown>): void {
    const runDir = this.resolveSafeRunDir(runId);
    if (!runDir) return;
    const line = `${JSON.stringify({ ts: new Date().toISOString(), ...event })}\n`;
    const eventPath = path.join(runDir, "events.jsonl");
    try {
      appendFileSync(eventPath, line, "utf8");
    } catch {
      // ignore
    }
  }

  saveRunState(state: MurderRunState, opts?: { immediate?: boolean }): void {
    state.updatedAt = new Date().toISOString();

    if (opts?.immediate === false) {
      const existing = this.pendingStateSaves.get(state.runId);
      if (existing) {
        existing.state = state;
        return;
      }
      const timer = setTimeout(() => {
        const entry = this.pendingStateSaves.get(state.runId);
        this.pendingStateSaves.delete(state.runId);
        if (entry) {
          this.writeRunStateToDisk(entry.state);
        }
      }, STREAM_FLUSH_DEBOUNCE_MS);
      timer.unref?.();
      this.pendingStateSaves.set(state.runId, { state, timer });
      return;
    }

    const existing = this.pendingStateSaves.get(state.runId);
    if (existing) {
      clearTimeout(existing.timer);
      this.pendingStateSaves.delete(state.runId);
    }
    this.writeRunStateToDisk(state);
  }

  private writeRunStateToDisk(state: MurderRunState): void {
    const statePath = path.join(state.runDir, "state.json");
    // Persist without transient `isLive` runtime flag
    const { isLive: _ignored, ...persisted } = state;
    const json = JSON.stringify(persisted, null, 2);
    writeFileAtomic(statePath, json);

    try {
      const st = statSync(statePath);
      this.summaryCache.set(state.runId, {
        mtimeMs: st.mtimeMs,
        item: buildRunSummaryItem(state),
      });
    } catch {
      // ignore stat failure
    }

    const dashboardMd = this.renderDashboardMarkdown(state);
    writeFileAtomic(path.join(state.runDir, "dashboard.md"), dashboardMd);

    const mirrorDir = this.workspaceMirrorDirs.get(state.runId);
    if (mirrorDir) {
      try {
        writeFileAtomic(path.join(mirrorDir, "dashboard.md"), dashboardMd);
        writeFileAtomic(path.join(mirrorDir, "state.json"), json);
      } catch {
        // ignore
      }
    }
  }

  flushRun(runId: string): void {
    for (const [key, entry] of Array.from(this.pendingTranscriptFlushes.entries())) {
      if (entry.runId === runId) {
        clearTimeout(entry.timer);
        this.pendingTranscriptFlushes.delete(key);
        this.writeTranscriptToDisk(entry.runId, entry.session);
      }
    }

    const pendingState = this.pendingStateSaves.get(runId);
    if (pendingState) {
      clearTimeout(pendingState.timer);
      this.pendingStateSaves.delete(runId);
      this.writeRunStateToDisk(pendingState.state);
    }
  }

  evictRunMemory(runId: string): void {
    this.flushRun(runId);
    const prefix = `${runId}:`;
    for (const key of Array.from(this.transcripts.keys())) {
      if (key.startsWith(prefix)) {
        this.transcripts.delete(key);
      }
    }
  }

  loadRunState(runId: string): MurderRunState | null {
    const runDir = this.resolveSafeRunDir(runId);
    if (!runDir) return null;
    const statePath = path.join(runDir, "state.json");
    if (!existsSync(statePath)) return null;
    try {
      return JSON.parse(readFileSync(statePath, "utf8")) as MurderRunState;
    } catch {
      return null;
    }
  }

  listRuns(limit = 25, activeRunIds?: ReadonlySet<string>): RunSummaryItem[] {
    const root = this.runsRoot();
    if (!existsSync(root)) return [];

    const dirs = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);

    const presentDirs = new Set(dirs);
    for (const cachedKey of Array.from(this.summaryCache.keys())) {
      if (!presentDirs.has(cachedKey)) {
        this.summaryCache.delete(cachedKey);
      }
    }

    const summaries: RunSummaryItem[] = [];
    for (const dir of dirs) {
      const statePath = path.join(root, dir, "state.json");
      let mtimeMs: number;
      try {
        mtimeMs = statSync(statePath).mtimeMs;
      } catch {
        continue;
      }

      const cached = this.summaryCache.get(dir);
      let item: RunSummaryItem | null = null;
      if (cached && cached.mtimeMs === mtimeMs) {
        item = cached.item;
      } else {
        const state = this.loadRunState(dir);
        if (!state) continue;
        item = buildRunSummaryItem(state);
        this.summaryCache.set(dir, { mtimeMs, item });
      }

      summaries.push({
        ...item,
        isLive: Boolean(activeRunIds?.has(item.runId)),
      });
    }

    return summaries
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  private renderTranscriptMarkdown(session: SessionState, body: string): string {
    const safeTitle = session.title.replace(/\r?\n/g, " ").trim();
    const header = [
      `# ${session.role.toUpperCase()} — ${safeTitle} (\`${session.taskId}\`)`,
      "",
      `- **Status:** \`${session.status}\``,
      `- **ACP Session:** \`${session.acpSessionId ?? "pending"}\``,
      `- **KV Cache Hit:** ${session.telemetry.turn1CacheHitPct !== null ? `${session.telemetry.turn1CacheHitPct.toFixed(1)}% (Turn 1)` : session.telemetry.overallCacheHitPct !== null ? `${session.telemetry.overallCacheHitPct.toFixed(1)}% (Agg.)` : "pending"}`,
      `- **Tokens:** input=${session.telemetry.totalInputTokens}, cache_read=${session.telemetry.totalCacheReadTokens}, output=${session.telemetry.totalOutputTokens}`,
      `- **Touched Files:** ${session.touchedFiles.length > 0 ? session.touchedFiles.map((f) => `\`${f}\``).join(", ") : "none"}`,
      "",
      "---",
      "",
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
      "| Task ID | Role | Status | KV Cache Hit | Input / CacheRead / Out | Duration | Last Activity |",
      "| :--- | :--- | :--- | :---: | :---: | :---: | :--- |",
    ];

    if (state.crows.length === 0) {
      lines.push("| *(awaiting fork)* | — | — | — | — | — | — |");
    } else {
      for (const crow of state.crows) {
        const hit =
          crow.telemetry.turn1CacheHitPct !== null
            ? `${crow.telemetry.turn1CacheHitPct.toFixed(1)}%`
            : crow.telemetry.overallCacheHitPct !== null
              ? `${crow.telemetry.overallCacheHitPct.toFixed(1)}% agg`
              : "—";
        const tok = `${crow.telemetry.totalInputTokens} / ${crow.telemetry.totalCacheReadTokens} / ${crow.telemetry.totalOutputTokens}`;
        lines.push(
          `| \`${escapeMdCell(crow.taskId)}\` | ${escapeMdCell(crow.title)} | \`${crow.status}\` | **${hit}** | ${tok} | ${formatDuration(crow.durationMs)} | ${escapeMdCell(crow.lastActivity ?? "—")} |`,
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

function buildRunSummaryItem(state: MurderRunState): RunSummaryItem {
  const hits = state.crows
    .map((c) => c.telemetry.turn1CacheHitPct)
    .filter((v): v is number => typeof v === "number");
  const avgHit =
    hits.length > 0
      ? Number((hits.reduce((a, b) => a + b, 0) / hits.length).toFixed(1))
      : null;

  const overallHits = state.crows
    .map((c) => c.telemetry.overallCacheHitPct)
    .filter((v): v is number => typeof v === "number");
  const avgOverallHit =
    overallHits.length > 0
      ? Number((overallHits.reduce((a, b) => a + b, 0) / overallHits.length).toFixed(1))
      : null;

  return {
    runId: state.runId,
    workspaceDir: state.workspaceDir,
    profile: state.profile,
    status: state.status,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    crowCount: state.crows.length,
    avgTurn1CacheHitPct: avgHit,
    avgOverallCacheHitPct: avgOverallHit,
    dashboardPath: state.dashboardPath,
  };
}

function safeFilename(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

function formatDuration(ms?: number): string {
  if (ms === undefined) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}
