import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { z } from "zod";
import type { MurderRunState, QuotaSnapshot, SessionState } from "../core/types.js";
import type { RunSummaryItem } from "../core/run-store.js";

interface ToastNotice {
  message: string;
  tone: "ok" | "warn" | "err";
}

interface MonitorState {
  connected: boolean;
  bootError: string | null;
  refreshing: boolean;
  runs: RunSummaryItem[];
  activeRun: MurderRunState | null;
  quota: QuotaSnapshot | null;
  quotaLoading: boolean;
  selectedSessionId: string | null;
  transcriptText: string;
  transcriptLoading: boolean;
  peekExpanded: boolean;
  confirmingCancelKey: string | null;
  lastError: string | null;
  toast: ToastNotice | null;
  canUpdateContext: boolean;
  canSendMessage: boolean;
}

const state: MonitorState = {
  connected: false,
  bootError: null,
  refreshing: false,
  runs: [],
  activeRun: null,
  quota: null,
  quotaLoading: false,
  selectedSessionId: null,
  transcriptText: "",
  transcriptLoading: false,
  peekExpanded: false,
  confirmingCancelKey: null,
  lastError: null,
  toast: null,
  canUpdateContext: false,
  canSendMessage: false,
};

let pollTimer: ReturnType<typeof setInterval> | null = null;
let idlePollTimer: ReturnType<typeof setInterval> | null = null;
let quotaPollTimer: ReturnType<typeof setInterval> | null = null;
let quotaPollIntervalMs = 0;
let countdownTimer: ReturnType<typeof setInterval> | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let confirmCancelTimer: ReturnType<typeof setTimeout> | null = null;
let inFlightPoll = false;
let inFlightQuota = false;
let lastMainFingerprint = "";
let lastRunsOptionFingerprint = "";
let lastWasActive = false;
let focusListenersBound = false;
let shellMounted = false;
let selectDropdownOpen = false;
let pendingScrollToPeek = false;
let userPinnedRunId: string | null = null;
const knownRunIds = new Set<string>();
const expandedFileCards = new Set<string>();

const QUOTA_ACTIVE_POLL_MS = 30_000;
const QUOTA_IDLE_POLL_MS = 60_000;
const QUOTA_FOCUS_STALE_MS = 25_000;
const CANCEL_CONFIRM_MS = 4_000;

const app = new App({ name: "Crowd-Control Murder Monitor", version: "0.1.1" }, {});

function isActiveStatus(status?: MurderRunState["status"]): boolean {
  return (
    status === "INITIALIZING" ||
    status === "SCOUTING" ||
    status === "SCOUT_READY" ||
    status === "FORKING" ||
    status === "MURDER_RUNNING"
  );
}

function isLiveActiveRun(run: Pick<MurderRunState, "status" | "isLive"> | null | undefined): boolean {
  return Boolean(run && isActiveStatus(run.status) && run.isLive !== false);
}

function isStaleRun(run: Pick<MurderRunState, "status" | "isLive"> | null | undefined): boolean {
  return Boolean(run && isActiveStatus(run.status) && run.isLive === false);
}

function isRunningSessionStatus(status: string): boolean {
  return status === "WARMING" || status === "FORKED" || status === "RUNNING";
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function pillClass(status: string, live = false): string {
  switch (status) {
    case "COMPLETED":
    case "SCOUT_READY":
      return "cc-pill cc-pill-ok";
    case "WARMING":
    case "FORKED":
    case "RUNNING":
    case "SCOUTING":
    case "FORKING":
    case "MURDER_RUNNING":
      return live ? "cc-pill cc-pill-running cc-pill-running-live" : "cc-pill cc-pill-running";
    case "BLOCKED":
    case "PARTIAL":
      return "cc-pill cc-pill-warn";
    case "FAILED":
    case "CANCELLED":
      return "cc-pill cc-pill-err";
    default:
      return "cc-pill cc-pill-muted";
  }
}

function shortRunStatus(status: string): string {
  switch (status) {
    case "MURDER_RUNNING":
      return "RUNNING";
    case "INITIALIZING":
      return "INIT";
    case "SCOUT_READY":
      return "READY";
    case "COMPLETED":
      return "DONE";
    default:
      return status;
  }
}

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function workspaceBasename(workspaceDir?: string): string {
  if (!workspaceDir) return "";
  const cleaned = workspaceDir.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  const base = parts[parts.length - 1] ?? "";
  return base.length > 18 ? `${base.slice(0, 16)}…` : base;
}

function formatRunOptionLabel(r: RunSummaryItem): string {
  const statusTag = isStaleRun(r) ? "STALE" : shortRunStatus(r.status);
  const ws = workspaceBasename(r.workspaceDir);
  const d = r.createdAt ? new Date(r.createdAt) : null;
  if (d && !Number.isNaN(d.getTime())) {
    const mon = SHORT_MONTHS[d.getMonth()] ?? "";
    const day = d.getDate();
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const parts = [`${mon} ${day} ${hh}:${mm}`, ws || undefined, statusTag].filter(Boolean);
    return parts.join(" · ");
  }
  const m = r.runId.match(/^murder-\d{8}-(\d{2})(\d{2})\d{2}-([a-z0-9]+)$/i);
  if (m) {
    return [ `${m[1]}:${m[2]}`, ws || m[3], statusTag ].filter(Boolean).join(" · ");
  }
  const compactId = r.runId.length > 20 ? `${r.runId.slice(0, 17)}…` : r.runId;
  return `${compactId} · ${statusTag}`;
}

function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const totalSec = ms / 1000;
  if (totalSec >= 60) {
    const mins = Math.floor(totalSec / 60);
    const secs = String(Math.floor(totalSec % 60)).padStart(2, "0");
    return `${mins}m${secs}s`;
  }
  return `${totalSec.toFixed(1)}s`;
}

function getLiveElapsedMs(session: SessionState, runIsLive: boolean): number | undefined {
  if (session.durationMs !== undefined) return session.durationMs;
  if (isRunningSessionStatus(session.status) && runIsLive && session.startedAt) {
    const startMs = Date.parse(session.startedAt);
    if (Number.isFinite(startMs)) {
      return Math.max(0, Date.now() - startMs);
    }
  }
  return undefined;
}

function getRunElapsedMs(run: MurderRunState): number | undefined {
  const startMs = Date.parse(run.createdAt);
  if (!Number.isFinite(startMs)) return undefined;
  const endMs = isLiveActiveRun(run)
    ? Date.now()
    : Date.parse(run.updatedAt || run.createdAt);
  if (!Number.isFinite(endMs)) return undefined;
  return Math.max(0, endMs - startMs);
}

function formatNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatChipPath(workspaceDir: string, rawFilePath: string): string {
  const normFile = rawFilePath.replace(/^\/([a-zA-Z]:[\\/])/, "$1").replace(/\\/g, "/");
  const normWs = workspaceDir
    .replace(/^\/([a-zA-Z]:[\\/])/, "$1")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");

  let rel = normFile;
  if (normWs) {
    const lowerFile = normFile.toLowerCase();
    const lowerWs = `${normWs.toLowerCase()}/`;
    if (lowerFile.startsWith(lowerWs)) {
      rel = normFile.slice(normWs.length + 1);
    }
  }
  rel = rel.replace(/^\.\//, "");

  if (rel.length <= 36) return rel;
  const parts = rel.split("/").filter(Boolean);
  if (parts.length >= 2) {
    const tail = `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
    if (tail.length <= 34) return `…/${tail}`;
  }
  return `…/${parts[parts.length - 1] ?? rel.slice(-30)}`;
}

/** Gemini 4 Standard Paid API cost simulation for Murder (Scout + Crows) */
function estimateMurderCostUsd(run: MurderRunState): {
  usd: number;
  tierLabel: string;
  inTok: number;
  cacheTok: number;
  outTok: number;
} {
  const modelKey = `${run.resolvedModelId ?? ""} ${run.profile}`.toLowerCase();
  const rates = modelKey.includes("carbon")
    ? { inM: 4.0, cacheM: 0.2, outM: 20.0, label: "Carbon" }
    : modelKey.includes("neon")
      ? { inM: 3.0, cacheM: 0.15, outM: 15.0, label: "Neon" }
      : { inM: 1.5, cacheM: 0.075, outM: 7.5, label: "Hydrogen" };

  const sessions = run.scout.status === "SKIPPED" ? run.crows : [run.scout, ...run.crows];
  let inTok = 0;
  let cacheTok = 0;
  let outTok = 0;
  for (const s of sessions) {
    inTok += s.telemetry.totalInputTokens;
    cacheTok += s.telemetry.totalCacheReadTokens;
    outTok += s.telemetry.totalOutputTokens;
  }
  const usd =
    (inTok / 1_000_000) * rates.inM +
    (cacheTok / 1_000_000) * rates.cacheM +
    (outTok / 1_000_000) * rates.outM;
  return { usd, tierLabel: rates.label, inTok, cacheTok, outTok };
}

function quotaTone(remainingPct: number): "ok" | "warn" | "danger" {
  if (remainingPct >= 40) return "ok";
  if (remainingPct >= 15) return "warn";
  return "danger";
}

function quotaToneColor(remainingPct: number): string {
  const tone = quotaTone(remainingPct);
  if (tone === "ok") return "var(--cc-success)";
  if (tone === "warn") return "var(--cc-warning)";
  return "var(--cc-danger)";
}

function formatResetCountdown(resetAt?: string): string {
  if (!resetAt) return "";
  const ms = Date.parse(resetAt) - Date.now();
  if (!Number.isFinite(ms)) return "";
  if (ms <= 0) return "refreshing";
  const totalMin = Math.floor(ms / 60_000);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `resets ${days}d ${hours}h`;
  if (hours > 0) return `resets ${hours}h ${mins}m`;
  return `resets ${Math.max(1, mins)}m`;
}

function resolveDisplayQuota(run: MurderRunState | null): QuotaSnapshot | null {
  return state.quota ?? run?.quota?.after ?? run?.quota?.before ?? null;
}

function computeRunQuotaDelta(
  run: MurderRunState | null,
  liveQuota: QuotaSnapshot | null,
): { fiveHourUsedPct: number | null; weeklyUsedPct: number | null } {
  const before = run?.quota?.before;
  if (!before) return { fiveHourUsedPct: null, weeklyUsedPct: null };
  const after = run?.quota?.after ?? (run && isLiveActiveRun(run) ? liveQuota : null);
  if (!after) return { fiveHourUsedPct: null, weeklyUsedPct: null };

  const diff = (a?: { remainingPct: number } | null, b?: { remainingPct: number } | null) => {
    if (!a || !b) return null;
    const d = Number((a.remainingPct - b.remainingPct).toFixed(1));
    return d >= 0 ? d : null; // Ignore negative jumps when a 5h/weekly window resets mid-run
  };
  return {
    fiveHourUsedPct: diff(before.fiveHour, after.fiveHour),
    weeklyUsedPct: diff(before.weekly, after.weekly),
  };
}

function toFileUri(workspaceDir: string, filePath: string): string {
  const normalized = filePath.replace(/^\/([a-zA-Z]:[\\/])/, "$1").replace(/\\/g, "/");
  const isAbs = /^[a-zA-Z]:\//.test(normalized) || normalized.startsWith("/");
  const abs = isAbs
    ? normalized
    : `${workspaceDir.replace(/\\/g, "/").replace(/\/$/, "")}/${normalized.replace(/^\.\//, "")}`;
  return abs.startsWith("/") ? `file://${abs}` : `file:///${abs}`;
}

function showToast(message: string, tone: ToastNotice["tone"] = "ok"): void {
  state.toast = { message, tone };
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    state.toast = null;
    toastTimer = null;
    renderToastSlot();
  }, 3500);
  renderToastSlot();
}

function clearCancelConfirm(rerender = false): void {
  if (confirmCancelTimer) {
    clearTimeout(confirmCancelTimer);
    confirmCancelTimer = null;
  }
  if (state.confirmingCancelKey !== null) {
    state.confirmingCancelKey = null;
    if (rerender) render(true);
  }
}

function requestCancelWithConfirm(key: string, runId: string, taskId?: string): void {
  if (state.confirmingCancelKey === key) {
    clearCancelConfirm(false);
    void cancelCrowAction(runId, taskId);
    return;
  }
  clearCancelConfirm(false);
  state.confirmingCancelKey = key;
  confirmCancelTimer = setTimeout(() => {
    state.confirmingCancelKey = null;
    confirmCancelTimer = null;
    render(true);
  }, CANCEL_CONFIRM_MS);
  render(true);
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to textarea fallback
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

async function callAppTool<T>(name: string, args: Record<string, unknown> = {}): Promise<T | null> {
  try {
    const res = await app.callServerTool({ name, arguments: args });
    if (res.isError) {
      const txt = res.content?.find((c) => c.type === "text")?.text ?? `Tool error: ${name}`;
      state.lastError = txt;
      return null;
    }
    state.lastError = null;
    if (res.structuredContent && typeof res.structuredContent === "object") {
      return res.structuredContent as T;
    }
    const textBlock = res.content?.find((c) => c.type === "text");
    if (textBlock && "text" in textBlock && typeof textBlock.text === "string") {
      try {
        return JSON.parse(textBlock.text) as T;
      } catch {
        return { text: textBlock.text } as unknown as T;
      }
    }
    return null;
  } catch (err) {
    state.lastError = err instanceof Error ? err.message : String(err);
    return null;
  }
}

async function refreshQuota(force = false, silent = false): Promise<void> {
  if (inFlightQuota) return;
  inFlightQuota = true;
  if (!silent && (!state.quota || force)) {
    state.quotaLoading = true;
    render(true);
  }
  try {
    const res = await callAppTool<{ quota: QuotaSnapshot | null }>("crowd_control_app_get_quota", {
      force,
    });
    if (res && "quota" in res && res.quota) {
      state.quota = res.quota;
    }
  } finally {
    inFlightQuota = false;
    state.quotaLoading = false;
    render(!silent);
  }
}

function maybeRefreshStaleQuotaOnFocus(): void {
  if (!state.connected || document.hidden) return;
  const capturedMs = state.quota?.capturedAt ? Date.parse(state.quota.capturedAt) : 0;
  const ageMs = Number.isFinite(capturedMs) && capturedMs > 0 ? Date.now() - capturedMs : Infinity;
  if (ageMs >= QUOTA_FOCUS_STALE_MS) {
    void refreshQuota(true, true);
  }
}

async function refreshRunsAndActive(preferredRunId?: string, manual = false): Promise<void> {
  if (inFlightPoll) return;
  inFlightPoll = true;
  if (manual) {
    state.refreshing = true;
    renderHeaderControls();
  }
  try {
    const listRes = await callAppTool<{ runs: RunSummaryItem[] }>("crowd_control_app_list_runs", {
      limit: 25,
    });
    let freshActiveRunId: string | undefined;
    if (listRes?.runs) {
      const freshActive = listRes.runs.find(
        (r) => isLiveActiveRun(r) && (!state.activeRun || !knownRunIds.has(r.runId)),
      );
      if (freshActive) {
        freshActiveRunId = freshActive.runId;
        userPinnedRunId = null;
      }
      for (const r of listRes.runs) {
        knownRunIds.add(r.runId);
      }
      state.runs = listRes.runs;
    }

    const latestActiveId = !userPinnedRunId
      ? state.runs.find((r) => isLiveActiveRun(r))?.runId
      : undefined;

    const targetId =
      preferredRunId ??
      freshActiveRunId ??
      latestActiveId ??
      (userPinnedRunId && state.runs.some((r) => r.runId === userPinnedRunId) ? userPinnedRunId : undefined) ??
      state.activeRun?.runId ??
      state.runs[0]?.runId;

    if (targetId) {
      const runRes = await callAppTool<{ run: MurderRunState | null }>("crowd_control_app_get_run", {
        runId: targetId,
      });
      if (runRes && "run" in runRes) {
        state.activeRun = runRes.run;
      }
      if (state.selectedSessionId && state.activeRun) {
        await loadTranscript(state.activeRun.runId, state.selectedSessionId, true);
      }
    } else {
      state.activeRun = null;
      state.selectedSessionId = null;
      state.transcriptText = "";
    }
  } finally {
    inFlightPoll = false;
    state.refreshing = false;
    const nowActive = isLiveActiveRun(state.activeRun);
    if (lastWasActive && !nowActive) {
      void refreshQuota(true, true);
    }
    lastWasActive = nowActive;
    syncTimers();
    render(manual);
  }
}

async function loadTranscript(
  runId: string,
  sessionId: string,
  silent = false,
  scrollIntoView = false,
): Promise<void> {
  state.selectedSessionId = sessionId;
  if (scrollIntoView) {
    pendingScrollToPeek = true;
  }
  if (!silent) {
    state.transcriptLoading = true;
    render(true);
  }
  const res = await callAppTool<{ transcript: string }>("crowd_control_app_get_transcript", {
    runId,
    sessionId,
  });
  state.transcriptLoading = false;
  if (res && typeof res.transcript === "string") {
    state.transcriptText = res.transcript;
  }
  render(!silent);
}

async function cancelCrowAction(runId: string, taskId?: string): Promise<void> {
  const res = await callAppTool("crowd_control_app_cancel_crow", {
    runId,
    ...(taskId ? { taskId } : {}),
  });
  if (res) {
    showToast(taskId ? `Cancelled ${taskId}` : `Stopped Murder run ${runId}`, "warn");
  } else {
    showToast(state.lastError ?? "Cancel failed", "err");
  }
  await refreshRunsAndActive(runId, true);
}

async function openFileInAuxPane(workspaceDir: string, filePath: string): Promise<void> {
  try {
    const uri = toFileUri(workspaceDir, filePath);
    const req = {
      method: "com.google.antigravity/toggle-aux-pane",
      params: { tabType: "fileView", uri },
    } as unknown as Parameters<typeof app.request>[0];
    const res = await app.request(req, z.object({ isError: z.boolean().optional() }).passthrough());
    if (res?.isError) {
      showToast(`File preview unavailable in this view (${formatChipPath(workspaceDir, filePath)})`, "warn");
    } else {
      showToast(`Opened ${formatChipPath(workspaceDir, filePath)}`, "ok");
    }
  } catch {
    showToast(`Host does not support file preview (${formatChipPath(workspaceDir, filePath)})`, "warn");
  }
}

async function attachCrowToPrompt(session: SessionState): Promise<void> {
  if (!state.canUpdateContext || !state.activeRun) return;
  const summaryLines = [
    `[Crowd-Control Peek — ${session.taskId} (${session.status})]`,
    `Run: ${state.activeRun.runId} | Profile: ${state.activeRun.profile}`,
    `KV Cache Hit: ${session.telemetry.overallCacheHitPct !== null ? `${session.telemetry.overallCacheHitPct}%` : "N/A"}`,
    `Tokens: input=${session.telemetry.totalInputTokens}, cache_read=${session.telemetry.totalCacheReadTokens}, output=${session.telemetry.totalOutputTokens}`,
    ...(session.report
      ? [
          `Result: ${session.report.result}`,
          `Verification: ${session.report.verification}`,
          `Artifacts: ${session.report.artifacts.join(", ") || "NONE"}`,
          ...(session.report.provenance.length > 0
            ? [`Provenance: ${session.report.provenance.join(" | ")}`]
            : []),
        ]
      : [`Last Activity: ${session.lastActivity ?? "N/A"}`]),
  ];

  try {
    await app.updateModelContext({
      content: [{ type: "text", text: summaryLines.join("\n") }],
    });
    showToast(`Attached ${session.taskId} summary to next prompt`, "ok");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "Failed to attach context", "err");
  }
}

function syncTimers(): void {
  const active = isLiveActiveRun(state.activeRun);
  if (active && !pollTimer) {
    pollTimer = setInterval(() => {
      void refreshRunsAndActive(state.activeRun?.runId);
    }, 1500);
  } else if (!active && pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  // When idle (no active run yet, or viewing a finished run), keep a lightweight 3s discovery
  // poll running so an auto-opened Murder Monitor snaps live the moment Scout/Murder starts.
  if (!active && state.connected && !idlePollTimer) {
    idlePollTimer = setInterval(() => {
      void refreshRunsAndActive(undefined, false);
    }, 3000);
  } else if ((active || !state.connected) && idlePollTimer) {
    clearInterval(idlePollTimer);
    idlePollTimer = null;
  }

  // Periodically refresh live 5h & Weekly Google AI Plan limits silently (zero console flicker)
  const desiredQuotaMs = active ? QUOTA_ACTIVE_POLL_MS : QUOTA_IDLE_POLL_MS;
  if (state.connected && (!quotaPollTimer || quotaPollIntervalMs !== desiredQuotaMs)) {
    if (quotaPollTimer) clearInterval(quotaPollTimer);
    quotaPollIntervalMs = desiredQuotaMs;
    quotaPollTimer = setInterval(() => {
      if (!document.hidden) {
        void refreshQuota(true, true);
      }
    }, desiredQuotaMs);
  } else if (!state.connected && quotaPollTimer) {
    clearInterval(quotaPollTimer);
    quotaPollTimer = null;
    quotaPollIntervalMs = 0;
  }

  if (active && !countdownTimer) {
    countdownTimer = setInterval(() => renderLiveClocksOnly(), 1000);
  } else if (!active && countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

function computeHotWindow(run: MurderRunState): {
  label: string;
  pct: number;
  tone: "ok" | "warn" | "danger";
} {
  if (!run.scoutCompletedAt) {
    return { label: "Waiting for Scout warmup...", pct: 0, tone: "ok" };
  }
  const endRef = isLiveActiveRun(run)
    ? Date.now()
    : Date.parse(run.updatedAt || new Date().toISOString());
  const elapsedSec = Math.max(0, Math.floor((endRef - Date.parse(run.scoutCompletedAt)) / 1000));
  const pct = Math.min(100, Math.round((elapsedSec / 300) * 100));
  const mins = Math.floor(elapsedSec / 60);
  const secs = String(elapsedSec % 60).padStart(2, "0");

  if (elapsedSec <= 180) {
    return {
      label: `Elapsed ${mins}:${secs} / 3:00 target (~5:00 hot KV cliff)`,
      pct,
      tone: "ok",
    };
  }
  if (elapsedSec <= 300) {
    return {
      label: `Elapsed ${mins}:${secs} — past 3:00 target, approaching ~5:00 KV cliff`,
      pct,
      tone: "warn",
    };
  }
  return {
    label: `Elapsed ${mins}:${secs} — beyond ~5:00 hot KV eviction cliff`,
    pct: 100,
    tone: "danger",
  };
}

function renderLiveClocksOnly(): void {
  const run = state.activeRun;
  if (!run) return;
  const labelEl = document.getElementById("cc-hot-label");
  const fillEl = document.getElementById("cc-hot-fill");
  if (labelEl && fillEl) {
    const hw = computeHotWindow(run);
    labelEl.textContent = hw.label;
    fillEl.style.width = `${hw.pct}%`;
    fillEl.className = `cc-progress-fill ${hw.tone}`;
  }

  const runLive = isLiveActiveRun(run);
  const runElapsedEl = document.querySelector<HTMLElement>(
    `[data-run-elapsed="${CSS.escape(run.runId)}"]`,
  );
  if (runElapsedEl) {
    runElapsedEl.textContent = formatDuration(getRunElapsedMs(run));
  }

  const allSessions: SessionState[] = [run.scout, ...run.crows];
  for (const s of allSessions) {
    const el = document.querySelector<HTMLElement>(`[data-live-elapsed="${CSS.escape(s.id)}"]`);
    if (el) {
      el.textContent = `time: ${formatDuration(getLiveElapsedMs(s, runLive))}`;
    }
  }
}

function computeMainFingerprint(): string {
  return JSON.stringify({
    connected: state.connected,
    bootError: state.bootError,
    lastError: state.lastError,
    selectedSessionId: state.selectedSessionId,
    peekExpanded: state.peekExpanded,
    confirmingCancelKey: state.confirmingCancelKey,
    expandedFileCards: Array.from(expandedFileCards).sort(),
    quotaLoading: state.quotaLoading,
    quota: state.quota
      ? `${state.quota.capturedAt}:${state.quota.fiveHour?.remainingPct ?? "n"}:${state.quota.weekly?.remainingPct ?? "n"}`
      : null,
    transcriptLoading: state.transcriptLoading,
    transcriptLen: state.transcriptText.length,
    transcriptTail: state.transcriptText.slice(-80),
    activeRun: state.activeRun
      ? {
          runId: state.activeRun.runId,
          status: state.activeRun.status,
          isLive: state.activeRun.isLive,
          updatedAt: state.activeRun.updatedAt,
          error: state.activeRun.error ?? "",
          scout: `${state.activeRun.scout.status}:${state.activeRun.scout.error ?? ""}:${state.activeRun.scout.telemetry.totalInputTokens}:${state.activeRun.scout.telemetry.contextUsedTokens ?? 0}:${state.activeRun.scout.toolCalls.length}:${state.activeRun.scout.lastActivity ?? ""}`,
          crows: state.activeRun.crows.map(
            (c) =>
              `${c.id}:${c.status}:${c.error ?? ""}:${c.telemetry.totalInputTokens}:${c.telemetry.totalCacheReadTokens}:${c.telemetry.totalOutputTokens}:${c.telemetry.contextUsedTokens ?? 0}:${c.toolCalls.length}:${c.touchedFiles.length}:${c.lastActivity ?? ""}`,
          ),
          hygiene: state.activeRun.hygieneChecks.length,
        }
      : null,
  });
}

function shouldDeferMainRender(): boolean {
  const sel = window.getSelection?.();
  if (sel && !sel.isCollapsed) {
    const mainEl = document.getElementById("cc-main");
    if (mainEl && sel.anchorNode && mainEl.contains(sel.anchorNode)) {
      return true;
    }
  }
  return false;
}

function renderSessionCard(run: MurderRunState, s: SessionState): string {
  const selected = state.selectedSessionId === s.id ? " selected" : "";
  const hitVal = s.telemetry.overallCacheHitPct ?? s.telemetry.turn1CacheHitPct;
  const isMultiTurn = s.telemetry.turns.length > 1 || s.toolCalls.length > 1;
  const hitLabel = isMultiTurn ? "KV Cache Hit (Agg.)" : "Turn-1 KV Cache";
  const hitText =
    hitVal !== null && hitVal !== undefined
      ? `${hitVal.toFixed(1)}% HIT`
      : s.role === "scout"
        ? "PREFILL"
        : "—";

  const hitPct = hitVal ?? 0;
  const hitTone = hitPct >= 80 ? "ok" : hitPct >= 40 ? "warn" : "";

  const allFiles = Array.from(new Set([...s.touchedFiles, ...s.ownedFiles]));
  const fileCardKey = `${run.runId}:${s.id}`;
  const filesExpanded = expandedFileCards.has(fileCardKey);
  const visibleFiles = filesExpanded ? allFiles : allFiles.slice(0, 6);
  const hiddenFileCount = Math.max(0, allFiles.length - visibleFiles.length);

  const runLive = isLiveActiveRun(run);
  const staleSession = isStaleRun(run) && isRunningSessionStatus(s.status);
  const running = runLive && isRunningSessionStatus(s.status);
  const elapsedMs = getLiveElapsedMs(s, runLive);
  const ctxUsed = s.telemetry.contextUsedTokens;
  const ctxWin = s.telemetry.contextWindowTokens;
  const cancelConfirming = state.confirmingCancelKey === s.taskId;
  const cardActivity =
    (s.status === "FAILED" || s.status === "BLOCKED") && s.error
      ? s.error
      : s.lastActivity ?? s.report?.result ?? s.error ?? "Idle";

  return `
    <div class="cc-card cc-card-clickable${selected}" data-card-peek="${escapeHtml(s.id)}" tabindex="0" aria-label="Peek ${escapeHtml(s.taskId)} transcript">
      <div class="cc-card-top">
        <div>
          <div class="cc-card-id">${escapeHtml(s.taskId)}</div>
          <div class="cc-card-title">${escapeHtml(s.title)}</div>
        </div>
        ${
          staleSession
            ? `<span class="cc-pill cc-pill-warn" title="Orphaned session (no live ACP process)">STALE</span>`
            : `<span class="${pillClass(s.status, running)}">${escapeHtml(s.status)}</span>`
        }
      </div>

      ${
        s.role !== "scout"
          ? `
        <div>
          <div class="cc-hot-bar-header">
            <span>${hitLabel}</span>
            <strong>${escapeHtml(hitText)}</strong>
          </div>
          <div class="cc-progress-track">
            <div class="cc-progress-fill ${hitTone}" style="width: ${Math.min(100, Math.round(hitPct))}%"></div>
          </div>
        </div>
      `
          : ""
      }

      <div class="cc-meta-row">
        <span>in: ${formatNum(s.telemetry.totalInputTokens)}</span>
        <span>cache: ${formatNum(s.telemetry.totalCacheReadTokens)}</span>
        <span>out: ${formatNum(s.telemetry.totalOutputTokens)}</span>
        ${ctxUsed ? `<span>ctx: ${formatNum(ctxUsed)}${ctxWin ? `/${formatNum(ctxWin)}` : ""}</span>` : ""}
        <span data-live-elapsed="${escapeHtml(s.id)}">time: ${formatDuration(elapsedMs)}</span>
        <span>tools: ${s.toolCalls.length}</span>
      </div>

      <div class="cc-activity" title="${escapeHtml(cardActivity)}">
        ${escapeHtml(cardActivity)}
      </div>

      ${
        allFiles.length > 0
          ? `<div class="cc-chips">${visibleFiles
              .map(
                (f) =>
                  `<button type="button" class="cc-file-chip" data-open-file="${escapeHtml(f)}" title="${escapeHtml(f)}">${escapeHtml(formatChipPath(run.workspaceDir, f))}</button>`,
              )
              .join("")}${
              hiddenFileCount > 0
                ? `<button type="button" class="cc-file-chip cc-file-chip-more" data-toggle-files="${escapeHtml(s.id)}">+${hiddenFileCount} more</button>`
                : filesExpanded && allFiles.length > 6
                  ? `<button type="button" class="cc-file-chip cc-file-chip-more" data-toggle-files="${escapeHtml(s.id)}">Show less</button>`
                  : ""
            }</div>`
          : ""
      }

      <div class="cc-actions">
        <button type="button" class="cc-btn cc-btn-accent" data-peek="${escapeHtml(s.id)}">
          ${state.selectedSessionId === s.id ? "Refresh Peek" : "Peek Live"}
        </button>
        ${
          state.canUpdateContext
            ? `<button type="button" class="cc-btn" data-attach="${escapeHtml(s.id)}">Attach to Prompt</button>`
            : ""
        }
        ${
          running && s.role !== "scout"
            ? `<button type="button" class="cc-btn cc-btn-danger${cancelConfirming ? " cc-btn-confirming" : ""}" data-cancel="${escapeHtml(s.taskId)}">${cancelConfirming ? "Confirm Cancel?" : "Cancel"}</button>`
            : ""
        }
      </div>
    </div>
  `;
}

function renderRunAlertBanners(run: MurderRunState): string {
  const banners: string[] = [];

  if (isStaleRun(run)) {
    banners.push(`
      <section class="cc-alert-banner cc-alert-warn" role="status">
        <div class="cc-alert-title">Stale Historical Run · No Live ACP Process</div>
        <div class="cc-alert-list">
          <div class="cc-alert-item">This run was left non-terminal on disk after an earlier exit. Click <strong>Clear Stale Run</strong> in the header to reconcile it.</div>
        </div>
      </section>
    `);
  }

  const errorItems: Array<{ label: string; message: string }> = [];
  const seenMessages = new Set<string>();
  const pushErr = (label: string, raw?: string) => {
    const msg = raw?.trim();
    if (!msg) return;
    const dedupeKey = `${label}:${msg}`;
    if (seenMessages.has(dedupeKey)) return;
    seenMessages.add(dedupeKey);
    errorItems.push({ label, message: msg });
  };

  if (run.error) pushErr("RUN", run.error);
  if (run.scout.error) pushErr("SCOUT", run.scout.error);
  for (const c of run.crows) {
    if (c.error) {
      pushErr(c.taskId, c.error);
    } else if (c.status === "FAILED" || c.status === "BLOCKED") {
      pushErr(c.taskId, c.report?.result ?? c.lastActivity ?? `Exited with ${c.status}`);
    }
  }

  if (errorItems.length > 0) {
    const title = errorItems.length === 1 ? "Run Error Detected" : `${errorItems.length} Errors / Blockers Detected`;
    banners.push(`
      <section class="cc-alert-banner" role="alert">
        <div class="cc-alert-title">${escapeHtml(title)}</div>
        <div class="cc-alert-list">
          ${errorItems
            .map(
              (item) =>
                `<div class="cc-alert-item"><strong>${escapeHtml(item.label)}:</strong> ${escapeHtml(item.message)}</div>`,
            )
            .join("")}
        </div>
      </section>
    `);
  }

  return banners.join("");
}

function renderUsageStrip(run: MurderRunState | null): string {
  const quota = resolveDisplayQuota(run);
  const costEst = run ? estimateMurderCostUsd(run) : null;
  const delta = computeRunQuotaDelta(run, state.quota);

  const renderBucket = (label: string, bucket: QuotaSnapshot["fiveHour"], burnPct: number | null) => {
    if (!bucket) {
      return `
        <div class="cc-usage-bucket">
          <div class="cc-hot-bar-header">
            <span>${label}</span>
            <span class="cc-usage-meta">${state.quotaLoading ? "Checking..." : "Unavailable"}</span>
          </div>
          <div class="cc-progress-track">
            <div class="cc-progress-fill" style="width: 0%"></div>
          </div>
        </div>
      `;
    }
    const pct = Math.max(0, Math.min(100, bucket.remainingPct));
    const tone = quotaTone(pct);
    const reset = formatResetCountdown(bucket.resetAt);
    const burnBadge =
      burnPct !== null && burnPct > 0
        ? ` <span class="cc-usage-burn">(-${burnPct.toFixed(1)}%)</span>`
        : "";
    return `
      <div class="cc-usage-bucket" title="${escapeHtml(bucket.description ?? `${label}: ${pct.toFixed(1)}% remaining`)}">
        <div class="cc-hot-bar-header">
          <span><strong>${label}</strong>${burnBadge}</span>
          <span class="cc-usage-meta">
            <strong style="color: ${quotaToneColor(pct)}">${pct.toFixed(0)}% left</strong>${reset ? ` · ${escapeHtml(reset)}` : ""}
          </span>
        </div>
        <div class="cc-progress-track">
          <div class="cc-progress-fill ${tone}" style="width: ${Math.round(pct)}%"></div>
        </div>
      </div>
    `;
  };

  const simPill = costEst
    ? `API sim ~$${costEst.usd.toFixed(4)} (${costEst.tierLabel})`
    : state.quotaLoading
      ? "Syncing /usage..."
      : "Google AI Plan";

  const footParts: string[] = [];
  if (costEst) {
    footParts.push(
      `API Cost Sim: ~$${costEst.usd.toFixed(4)} (${costEst.tierLabel} · in ${formatNum(costEst.inTok)} · cache ${formatNum(costEst.cacheTok)} · out ${formatNum(costEst.outTok)})`,
    );
  }
  if (delta.fiveHourUsedPct !== null || delta.weeklyUsedPct !== null) {
    const pieces = [
      delta.fiveHourUsedPct !== null ? `-${delta.fiveHourUsedPct.toFixed(1)}% 5h` : null,
      delta.weeklyUsedPct !== null ? `-${delta.weeklyUsedPct.toFixed(1)}% Wk` : null,
    ].filter(Boolean);
    if (pieces.length > 0) footParts.push(`Run burn: ${pieces.join(" · ")}`);
  }
  if (quota?.capturedAt) {
    const d = new Date(quota.capturedAt);
    if (!Number.isNaN(d.getTime())) {
      const hh = String(d.getHours()).padStart(2, "0");
      const mm = String(d.getMinutes()).padStart(2, "0");
      const ss = String(d.getSeconds()).padStart(2, "0");
      const cadence = isLiveActiveRun(run) ? "30s" : "60s";
      footParts.push(`Synced ${hh}:${mm}:${ss} (auto ${cadence})`);
    }
  } else if (!state.quotaLoading) {
    footParts.push("Live 5h/Weekly limits unavailable (run `agy /usage` or click Refresh)");
  }

  return `
    <section class="cc-usage-wrap">
      <div class="cc-hot-bar-header">
        <strong>Usage · Google AI Plan Limits</strong>
        <span class="cc-usage-meta">${escapeHtml(simPill)}</span>
      </div>
      <div class="cc-usage-grid">
        ${renderBucket("5-Hour Limit", quota?.fiveHour ?? null, delta.fiveHourUsedPct)}
        ${renderBucket("Weekly Limit", quota?.weekly ?? null, delta.weeklyUsedPct)}
      </div>
      ${footParts.length > 0 ? `<div class="cc-usage-foot">${escapeHtml(footParts.join(" · "))}</div>` : ""}
    </section>
  `;
}

function ensureShellMounted(): void {
  if (shellMounted) return;
  const root = document.getElementById("root");
  if (!root) return;

  root.innerHTML = `
    <header class="cc-header">
      <div class="cc-brand">
        <svg class="cc-logo-mark" viewBox="0 0 256 256" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="Crowd Control">
          <defs>
            <linearGradient id="ccObsidianBg" x1="20" y1="20" x2="236" y2="236" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#10101A"/>
              <stop offset="100%" stop-color="#000000"/>
            </linearGradient>
            <linearGradient id="ccRimStroke" x1="20" y1="20" x2="236" y2="236" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#635BFF" stop-opacity="0.65"/>
              <stop offset="100%" stop-color="#222234"/>
            </linearGradient>
          </defs>
          <rect x="16" y="16" width="224" height="224" rx="50" fill="url(#ccObsidianBg)" stroke="url(#ccRimStroke)" stroke-width="5"/>
          <g transform="translate(31.98, 12.03) scale(0.22386)"><path fill="#FFFFFF" fill-rule="evenodd" d="M 398,228 C 424,202 470,194 514,201 C 536,185 574,183 614,193 C 656,204 686,238 698,286 C 706,322 707,364 702,398 C 709,426 708,468 692,512 C 672,562 630,600 576,626 C 572,652 570,676 565,698 L 632,775 C 654,783 684,784 703,790 C 711,793 715,799 715,805 C 703,800 688,801 668,804 C 642,806 614,807 585,805 C 580,804 579,802 584,798 C 594,792 605,787 611,779 L 541,704 C 538,686 536,668 532,652 C 516,663 502,672 490,680 L 491,705 L 545,777 C 558,784 570,790 577,798 C 579,802 577,805 570,805 C 550,806 522,806 497,804 C 492,803 492,800 497,796 C 507,790 518,785 524,778 L 465,711 L 453,701 C 410,733 362,766 312,796 C 322,775 332,755 340,735 C 286,778 230,822 174,853 C 154,862 138,861 129,855 C 125,850 128,841 136,828 C 172,770 214,708 265,646 C 250,650 238,652 226,653 C 258,612 296,568 342,516 C 354,502 365,490 374,478 C 414,424 466,368 525,332 C 526,312 520,292 508,274 C 492,250 458,236 426,231 C 414,230 404,229 398,228 Z M 410,227 Q 462,224 514,227 L 514,221 Q 462,218 410,227 Z M 515,204 Q 512,210 515,217 L 519,217 Q 516,210 518,204 Z M 517,218 L 520,221 C 519,229 524,235 533,235 C 542,235 548,229 548,222 Q 558,221 569,222 Q 542,214 517,218 Z M 528,220.5 C 529.6,220.5 530.8,221.7 530.8,223.2 C 530.8,224.7 529.6,225.8 528,225.8 C 526.4,225.8 525.2,224.7 525.2,223.2 C 525.2,221.7 526.4,220.5 528,220.5 Z M 527,321 Q 544,320 560,318 Q 544,316 527,318 Z M 529,329 Q 548,328 566,326 Q 548,323 529,325 Z M 528,335 Q 544,334 559,332 Q 544,330 528,332 Z M 632,266 C 665,308 686,356 688,406 C 690,454 667,510 616,562 C 674,513 697,456 695,405 C 693,354 671,305 632,266 Z M 674,376 Q 680,386 683,397 Q 684,386 677,376 Z M 670,402 Q 678,421 681,440 Q 683,420 674,402 Z M 645,394 Q 648,405 650,416 Q 652,405 648,394 Z M 494,378 C 546,358 594,362 614,394 C 629,419 621,463 590,510 C 547,574 464,644 366,718 C 472,652 556,581 599,515 C 631,466 639,417 623,389 C 599,353 546,349 494,378 Z M 382,482 C 422,471 458,451 488,424 C 454,444 418,463 382,482 Z M 292,590 C 378,552 468,499 548,434 C 464,491 374,544 292,590 Z M 504,458 Q 531,438 550,412 Q 526,433 504,458 Z M 308,593 Q 339,580 366,562 Q 336,574 308,593 Z M 262,646 C 344,607 436,553 524,484 C 432,545 340,599 262,646 Z M 538,494 Q 571,469 594,432 Q 564,463 538,494 Z M 254,718 C 350,665 464,597 568,512 C 459,589 346,657 254,718 Z M 374,734 Q 418,712 454,682 Q 413,706 374,734 Z M 146,840 C 183,807 215,773 242,738 C 210,768 178,801 146,840 Z M 168,844 C 205,816 241,783 272,748 C 236,777 200,809 168,844 Z M 196,834 Q 238,807 272,772 Q 233,801 196,834 Z M 554,624 Q 542,635 538,648 Q 548,638 554,624 Z M 666,794 Q 684,797 702,800 Q 685,793 666,791 Z"/></g>
        </svg>
        <div>
          <div class="cc-wordmark">
            <svg class="cc-wordmark-svg" viewBox="0 0 924 96" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Crowd Control">
              <g stroke="currentColor" stroke-width="10.5" stroke-linecap="butt" stroke-linejoin="round" transform="translate(8, -4)">
                <path transform="translate(0,0)" d="M 68,18 H 18 Q 0,18 0,36 V 68 Q 0,86 18,86 H 68"/>
                <path transform="translate(90,0)" d="M 0,86 V 53 Q 0,38 15,38 H 42"/>
                <path transform="translate(148,0)" d="M 15,38 H 43 Q 58,38 58,53 V 71 Q 58,86 43,86 H 15 Q 0,86 0,71 V 53 Q 0,38 15,38 Z"/>
                <path transform="translate(228,0)" d="M 2,38 L 18,86 H 24 L 39,42 L 54,86 H 60 L 76,38"/>
                <path transform="translate(326,0)" stroke="var(--cc-accent-text)" d="M 58,18 V 71 Q 58,86 43,86 H 15 Q 0,86 0,71 V 53 Q 0,38 15,38 H 58"/>
                <path transform="translate(440,0)" d="M 68,18 H 18 Q 0,18 0,36 V 68 Q 0,86 18,86 H 68"/>
                <path transform="translate(530,0)" d="M 15,38 H 43 Q 58,38 58,53 V 71 Q 58,86 43,86 H 15 Q 0,86 0,71 V 53 Q 0,38 15,38 Z"/>
                <path transform="translate(610,0)" d="M 0,86 V 38 H 41 Q 56,38 56,53 V 86"/>
                <path transform="translate(688,0)" d="M 12,18 V 73 Q 12,86 25,86 H 40 M 0,38 H 38"/>
                <path transform="translate(746,0)" d="M 0,86 V 53 Q 0,38 15,38 H 42"/>
                <path transform="translate(804,0)" d="M 15,38 H 43 Q 58,38 58,53 V 71 Q 58,86 43,86 H 15 Q 0,86 0,71 V 53 Q 0,38 15,38 Z"/>
                <path transform="translate(884,0)" d="M 4,18 V 73 Q 4,86 17,86 H 24"/>
              </g>
            </svg>
            <span id="cc-header-status"></span>
          </div>
          <div class="cc-subtitle" id="cc-header-subtitle">Master · Scout · Fork · Murder</div>
        </div>
      </div>
      <div class="cc-header-controls">
        <select class="cc-select" id="cc-run-select" aria-label="Select Murder run" style="display:none"></select>
        <button type="button" class="cc-btn" id="cc-refresh-btn">Refresh</button>
        <button type="button" class="cc-btn cc-btn-danger" id="cc-cancel-all-btn" style="display:none">Stop Murder</button>
      </div>
    </header>
    <div id="cc-toast-slot" aria-live="polite"></div>
    <main id="cc-main" class="cc-main"></main>
  `;

  bindDelegatedEvents(root);
  shellMounted = true;
}

function renderToastSlot(): void {
  const slot = document.getElementById("cc-toast-slot");
  if (!slot) return;
  const parts: string[] = [];
  if (state.toast) {
    parts.push(
      `<div class="cc-toast cc-toast-${state.toast.tone}" role="status">${escapeHtml(state.toast.message)}</div>`,
    );
  }
  if (state.lastError) {
    parts.push(`<div class="cc-toast cc-toast-err" role="alert">${escapeHtml(state.lastError)}</div>`);
  }
  slot.innerHTML = parts.join("");
}

function renderHeaderControls(): void {
  const run = state.activeRun;
  const statusSlot = document.getElementById("cc-header-status");
  if (statusSlot) {
    if (!run) {
      statusSlot.innerHTML = "";
    } else if (isStaleRun(run)) {
      statusSlot.innerHTML = `<span class="cc-pill cc-pill-muted">${escapeHtml(run.status)}</span> <span class="cc-pill cc-pill-warn" title="Orphaned run on disk (no live ACP process)">STALE</span>`;
    } else {
      statusSlot.innerHTML = `<span class="${pillClass(run.status, isLiveActiveRun(run))}">${escapeHtml(run.status)}</span>`;
    }
  }

  const subtitleEl = document.getElementById("cc-header-subtitle");
  if (subtitleEl) {
    subtitleEl.textContent =
      run?.executionMode === "direct-cold"
        ? "Master · Direct Cold Murder"
        : "Master · Scout · Fork · Murder";
  }

  const refreshBtn = document.getElementById("cc-refresh-btn") as HTMLButtonElement | null;
  if (refreshBtn) {
    refreshBtn.disabled = state.refreshing;
    refreshBtn.textContent = state.refreshing ? "Refreshing..." : "Refresh";
  }

  const cancelAllBtn = document.getElementById("cc-cancel-all-btn") as HTMLButtonElement | null;
  if (cancelAllBtn) {
    const canStop = Boolean(run && isActiveStatus(run.status));
    cancelAllBtn.style.display = canStop ? "" : "none";
    const confirming = state.confirmingCancelKey === "ALL";
    cancelAllBtn.textContent = confirming
      ? "Confirm Stop?"
      : isStaleRun(run)
        ? "Clear Stale Run"
        : "Stop Murder";
    cancelAllBtn.classList.toggle("cc-btn-confirming", confirming);
  }

  const selectEl = document.getElementById("cc-run-select") as HTMLSelectElement | null;
  if (selectEl) {
    if (state.runs.length === 0) {
      selectEl.style.display = "none";
    } else {
      selectEl.style.display = "";
      selectEl.title = run?.runId ?? "Select Murder run";
      const fp = `${run?.runId ?? ""}|${state.runs.map((r) => `${r.runId}:${r.status}:${r.isLive ? 1 : 0}`).join(",")}`;
      if (!selectDropdownOpen && fp !== lastRunsOptionFingerprint) {
        lastRunsOptionFingerprint = fp;
        selectEl.innerHTML = state.runs
          .map(
            (r) =>
              `<option value="${escapeHtml(r.runId)}" ${r.runId === run?.runId ? "selected" : ""}>${escapeHtml(formatRunOptionLabel(r))}</option>`,
          )
          .join("");
        if (run?.runId) {
          selectEl.value = run.runId;
        }
      }
    }
  }
}

function render(force = false): void {
  ensureShellMounted();
  renderHeaderControls();
  renderToastSlot();

  const mainEl = document.getElementById("cc-main");
  if (!mainEl) return;

  if (!force && shouldDeferMainRender()) {
    renderLiveClocksOnly();
    return;
  }

  const nextFp = computeMainFingerprint();
  if (!force && nextFp === lastMainFingerprint) {
    renderLiveClocksOnly();
    return;
  }
  lastMainFingerprint = nextFp;

  // Preserve transcript scroll position (and sticky-bottom if user was already at bottom)
  const prevTranscript = mainEl.querySelector(".cc-transcript") as HTMLPreElement | null;
  const prevScrollTop = prevTranscript ? prevTranscript.scrollTop : null;
  const wasAtBottom = prevTranscript
    ? prevTranscript.scrollHeight - prevTranscript.scrollTop - prevTranscript.clientHeight < 24
    : false;

  const run = state.activeRun;

  if (state.bootError) {
    mainEl.innerHTML = `
      <div class="cc-empty" style="border-color: var(--cc-danger-border)">
        <h3>Failed to Connect to Antigravity Bridge</h3>
        <p>${escapeHtml(state.bootError)}</p>
        <div style="margin-top: 12px">
          <button type="button" class="cc-btn cc-btn-accent" id="cc-retry-boot-btn">Retry Connection</button>
        </div>
      </div>
    `;
    return;
  }

  if (!run) {
    mainEl.innerHTML = `
      ${renderUsageStrip(null)}
      <div class="cc-empty">
        <h3>No Active Murder Run Yet</h3>
        <p>Invoke <code>/crowd-control</code> (Scout + Fork) or <code>/crowd-control-direct</code> (Direct Cold) in chat to launch a parallel Murder of Crows over <code>agy acp</code>.</p>
        <div class="cc-armed-hint"><span class="cc-pulse-dot"></span>Armed &amp; listening for live Scout / Murder runs</div>
      </div>
    `;
    return;
  }

  const hits = run.crows
    .map((c) => c.telemetry.overallCacheHitPct ?? c.telemetry.turn1CacheHitPct)
    .filter((v): v is number => typeof v === "number");
  const avgHit =
    hits.length > 0 ? `${(hits.reduce((a, b) => a + b, 0) / hits.length).toFixed(1)}%` : "—";
  const doneCount = run.crows.filter((c) => c.status === "COMPLETED").length;
  const partialCount = run.crows.filter((c) => c.status === "PARTIAL").length;
  const failedCount = run.crows.filter(
    (c) => c.status === "FAILED" || c.status === "BLOCKED" || c.status === "CANCELLED",
  ).length;
  const activeCrowCount = run.crows.filter((c) => isRunningSessionStatus(c.status)).length;

  const progressSub =
    failedCount > 0 || partialCount > 0
      ? [
          doneCount > 0 ? `${doneCount} ok` : null,
          partialCount > 0 ? `${partialCount} partial` : null,
          failedCount > 0 ? `${failedCount} fail` : null,
          isLiveActiveRun(run) && activeCrowCount > 0 ? `${activeCrowCount} active` : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : isLiveActiveRun(run) && activeCrowCount > 0
        ? `${activeCrowCount} active · ${run.executionMode === "direct-cold" ? "Cold Crows" : "Forked Crows"}`
        : run.executionMode === "direct-cold"
          ? "Parallel cold Crows"
          : "Parallel forked Crows";

  const progressValueColor =
    failedCount > 0
      ? doneCount === 0 && !isLiveActiveRun(run)
        ? "var(--cc-danger)"
        : "var(--cc-warning)"
      : "";

  const hw = computeHotWindow(run);
  const costEst = estimateMurderCostUsd(run);
  const totalTok = costEst.inTok + costEst.cacheTok + costEst.outTok;
  const runElapsedMs = getRunElapsedMs(run);
  const tokensSub = `in ${formatNum(costEst.inTok)} · cache ${formatNum(costEst.cacheTok)} · out ${formatNum(costEst.outTok)}`;
  const tokensTooltip = `Total ${totalTok.toLocaleString()} tokens (${tokensSub}) · Elapsed ${formatDuration(runElapsedMs)}`;

  const selectedSession =
    state.selectedSessionId === "scout"
      ? run.scout
      : run.crows.find((c) => c.id === state.selectedSessionId) ?? null;

  const peekDrawerHtml = selectedSession
    ? `
      <section class="cc-drawer" id="cc-peek-drawer">
        <div class="cc-card-top">
          <div>
            <div class="cc-card-id">LIVE PEEK · ${escapeHtml(selectedSession.taskId)}</div>
            <div class="cc-card-title">${escapeHtml(selectedSession.title)}</div>
          </div>
          <div class="cc-drawer-actions">
            <button type="button" class="cc-btn" id="cc-copy-peek">Copy</button>
            <button type="button" class="cc-btn" id="cc-expand-peek">${state.peekExpanded ? "Compact" : "Expand"}</button>
            <button type="button" class="cc-btn" id="cc-close-peek">Close</button>
          </div>
        </div>
        ${
          selectedSession.toolCalls.length > 0
            ? `<div class="cc-chips">${selectedSession.toolCalls
                .slice(-8)
                .map(
                  (tc) =>
                    `<span class="cc-pill cc-tool-pill ${tc.status === "completed" ? "cc-pill-ok" : tc.status === "failed" ? "cc-pill-err" : "cc-pill-running"}" title="${escapeHtml(tc.title)}">${escapeHtml(tc.title)}</span>`,
                )
                .join("")}</div>`
            : ""
        }
        <pre class="cc-transcript${state.peekExpanded ? " expanded" : ""}">${
          state.transcriptLoading
            ? "Loading live transcript..."
            : escapeHtml(state.transcriptText || "(No transcript output yet)")
        }</pre>
      </section>
    `
    : "";

  const hygieneHtml =
    run.hygieneChecks.length > 0
      ? `
        <section class="cc-card">
          <div class="cc-section-title"><span>Fork Hygiene & Guardrails</span><span>${run.hygieneChecks.filter((h) => h.passed).length}/${run.hygieneChecks.length} PASS</span></div>
          <div class="cc-hygiene-list">
            ${run.hygieneChecks
              .map(
                (h) => `
                  <div class="cc-hygiene-item">
                    <span class="${h.passed ? "cc-pill cc-pill-ok" : h.severity === "error" ? "cc-pill cc-pill-err" : "cc-pill cc-pill-warn"}">
                      L${h.law} ${h.passed ? "PASS" : h.severity.toUpperCase()}
                    </span>
                    <span><strong>${escapeHtml(h.name)}:</strong> ${escapeHtml(h.detail)}</span>
                  </div>
                `,
              )
              .join("")}
          </div>
        </section>
      `
      : "";

  const modeLabel =
    run.executionMode === "direct-cold" ? "DIRECT COLD" : "SCOUT + FORK";

  mainEl.innerHTML = `
    ${renderRunAlertBanners(run)}

    <section class="cc-kpi-grid">
      <div class="cc-kpi">
        <div class="cc-kpi-label">Murder Profile</div>
        <div class="cc-kpi-value">${escapeHtml(run.profile)}</div>
        <div class="cc-kpi-sub" title="${escapeHtml(modeLabel)} · ${escapeHtml(run.resolvedModelId ?? "pending")}/${escapeHtml(run.resolvedThinkingLevel ?? "default")}">${escapeHtml(modeLabel)} · ${escapeHtml(run.resolvedModelId ?? "pending")}/${escapeHtml(run.resolvedThinkingLevel ?? "default")}</div>
      </div>
      <div class="cc-kpi">
        <div class="cc-kpi-label">Avg Crow KV Hit</div>
        <div class="cc-kpi-value" style="color: var(--cc-success)">${escapeHtml(avgHit)}</div>
        <div class="cc-kpi-sub">${run.executionMode === "direct-cold" ? "Cold session/new baseline" : "Intra-Crow + Fork KV"}</div>
      </div>
      <div class="cc-kpi" title="${escapeHtml(tokensTooltip)}">
        <div class="cc-kpi-label">Tokens &amp; Time</div>
        <div class="cc-kpi-value">${formatNum(totalTok)}<span class="cc-kpi-sep">·</span><span data-run-elapsed="${escapeHtml(run.runId)}">${formatDuration(runElapsedMs)}</span></div>
        <div class="cc-kpi-sub" title="${escapeHtml(tokensSub)}">${escapeHtml(tokensSub)}</div>
      </div>
      <div class="cc-kpi">
        <div class="cc-kpi-label">Murder Progress</div>
        <div class="cc-kpi-value"${progressValueColor ? ` style="color: ${progressValueColor}"` : ""}>${doneCount} / ${run.crows.length}</div>
        <div class="cc-kpi-sub" title="${escapeHtml(progressSub)}">${escapeHtml(progressSub)}</div>
      </div>
    </section>

    ${renderUsageStrip(run)}

    ${
      run.executionMode === "direct-cold"
        ? ""
        : `
    <section class="cc-hot-bar-wrap">
      <div class="cc-hot-bar-header">
        <strong>Hot KV Cache Window (Law #4)</strong>
        <span id="cc-hot-label">${escapeHtml(hw.label)}</span>
      </div>
      <div class="cc-progress-track">
        <div id="cc-hot-fill" class="cc-progress-fill ${hw.tone}" style="width: ${hw.pct}%"></div>
      </div>
    </section>

    <section>
      <div class="cc-section-title"><span>Scout (Shared KV Warmup)</span><span>${escapeHtml(run.scout.acpSessionId ?? "")}</span></div>
      ${renderSessionCard(run, run.scout)}
    </section>
    `
    }

    <section>
      <div class="cc-section-title"><span>Murder (${run.crows.length} Crows)</span><span>Click any Crow to peek live</span></div>
      ${
        run.crows.length > 0
          ? `<div class="cc-murder-grid">${run.crows.map((c) => renderSessionCard(run, c)).join("")}</div>`
          : `<div class="cc-empty"><p>Scout warming or ready. Awaiting <code>session/fork</code> dispatch.</p></div>`
      }
    </section>

    ${peekDrawerHtml}
    ${hygieneHtml}
  `;

  // Restore scroll position on live transcript drawer
  const nextTranscript = mainEl.querySelector(".cc-transcript") as HTMLPreElement | null;
  if (nextTranscript && prevScrollTop !== null) {
    nextTranscript.scrollTop = wasAtBottom ? nextTranscript.scrollHeight : prevScrollTop;
  }

  if (pendingScrollToPeek) {
    pendingScrollToPeek = false;
    const drawer = document.getElementById("cc-peek-drawer");
    drawer?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function bindDelegatedEvents(root: HTMLElement): void {
  const selectEl = document.getElementById("cc-run-select") as HTMLSelectElement | null;
  if (selectEl) {
    selectEl.addEventListener("mousedown", () => {
      selectDropdownOpen = true;
    });
    selectEl.addEventListener("keydown", (ev) => {
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp" || ev.key === " " || ev.key === "Enter") {
        selectDropdownOpen = true;
      }
    });
    selectEl.addEventListener("blur", () => {
      selectDropdownOpen = false;
      renderHeaderControls();
    });
    selectEl.addEventListener("change", () => {
      selectDropdownOpen = false;
      clearCancelConfirm(false);
      state.selectedSessionId = null;
      state.transcriptText = "";
      const chosen = state.runs.find((r) => r.runId === selectEl.value);
      userPinnedRunId = chosen && isLiveActiveRun(chosen) ? null : selectEl.value;
      void refreshRunsAndActive(selectEl.value, true);
    });
  }

  root.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    const btn = target.closest<HTMLElement>("button");
    if (btn) {
      if (btn.id === "cc-retry-boot-btn") {
        void boot();
        return;
      }
      if (btn.id === "cc-refresh-btn") {
        clearCancelConfirm(false);
        void refreshRunsAndActive(state.activeRun?.runId, true);
        void refreshQuota(true, false);
        return;
      }
      if (btn.id === "cc-cancel-all-btn") {
        if (state.activeRun) {
          requestCancelWithConfirm("ALL", state.activeRun.runId);
        }
        return;
      }
      if (btn.id === "cc-close-peek") {
        state.selectedSessionId = null;
        state.transcriptText = "";
        render(true);
        return;
      }
      if (btn.id === "cc-expand-peek") {
        state.peekExpanded = !state.peekExpanded;
        render(true);
        return;
      }
      if (btn.id === "cc-copy-peek") {
        void copyTextToClipboard(state.transcriptText || "").then((ok) => {
          showToast(ok ? "Copied transcript to clipboard" : "Clipboard copy unavailable", ok ? "ok" : "warn");
        });
        return;
      }

      const peekId = btn.getAttribute("data-peek");
      if (peekId && state.activeRun) {
        const isNew = state.selectedSessionId !== peekId;
        void loadTranscript(state.activeRun.runId, peekId, false, isNew);
        return;
      }

      const cancelTid = btn.getAttribute("data-cancel");
      if (cancelTid && state.activeRun) {
        requestCancelWithConfirm(cancelTid, state.activeRun.runId, cancelTid);
        return;
      }

      const openFile = btn.getAttribute("data-open-file");
      if (openFile && state.activeRun) {
        void openFileInAuxPane(state.activeRun.workspaceDir, openFile);
        return;
      }

      const toggleFilesId = btn.getAttribute("data-toggle-files");
      if (toggleFilesId && state.activeRun) {
        const key = `${state.activeRun.runId}:${toggleFilesId}`;
        if (expandedFileCards.has(key)) {
          expandedFileCards.delete(key);
        } else {
          expandedFileCards.add(key);
        }
        render(true);
        return;
      }

      const attachId = btn.getAttribute("data-attach");
      if (attachId && state.activeRun) {
        const targetSession =
          attachId === "scout"
            ? state.activeRun.scout
            : state.activeRun.crows.find((c) => c.id === attachId);
        if (targetSession) void attachCrowToPrompt(targetSession);
        return;
      }
      return;
    }

    // Clicking anywhere on a session card (outside inner buttons/chips) opens live peek
    const card = target.closest<HTMLElement>("[data-card-peek]");
    if (card && state.activeRun) {
      const sel = window.getSelection?.();
      if (sel && !sel.isCollapsed) return;
      const sid = card.getAttribute("data-card-peek");
      if (sid) {
        const isNew = state.selectedSessionId !== sid;
        void loadTranscript(state.activeRun.runId, sid, false, isNew);
      }
      return;
    }

    if (state.confirmingCancelKey !== null) {
      clearCancelConfirm(true);
    }
  });

  root.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    const target = ev.target as HTMLElement | null;
    if (!target || !target.hasAttribute("data-card-peek") || !state.activeRun) return;
    ev.preventDefault();
    const sid = target.getAttribute("data-card-peek");
    if (sid) {
      const isNew = state.selectedSessionId !== sid;
      void loadTranscript(state.activeRun.runId, sid, false, isNew);
    }
  });
}

// Register handlers BEFORE connect() per MCP Apps lifecycle rules
app.ontoolinput = () => {
  render(true);
};

app.ontoolresult = (result) => {
  const sc = result?.structuredContent as Record<string, unknown> | undefined;
  if (sc) {
    if ("run" in sc) {
      state.activeRun = sc.run && typeof sc.run === "object" ? (sc.run as MurderRunState) : null;
      if (state.activeRun) {
        userPinnedRunId = null;
        knownRunIds.add(state.activeRun.runId);
      }
    }
    if (Array.isArray(sc.runs)) {
      state.runs = sc.runs as RunSummaryItem[];
      for (const r of state.runs) knownRunIds.add(r.runId);
    }
    if (sc.quota && typeof sc.quota === "object") {
      state.quota = sc.quota as QuotaSnapshot;
    }
  }
  syncTimers();
  render(true);
  void refreshRunsAndActive(state.activeRun?.runId);
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function boot(): Promise<void> {
  state.bootError = null;
  try {
    if (!state.connected) {
      await app.connect();
      state.connected = true;
    }
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

    const caps = app.getHostCapabilities() as Record<string, unknown> | undefined;
    state.canUpdateContext = Boolean(caps?.updateModelContext);
    state.canSendMessage = Boolean(caps?.message);

    if (!focusListenersBound) {
      focusListenersBound = true;
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) maybeRefreshStaleQuotaOnFocus();
      });
      window.addEventListener("focus", () => {
        maybeRefreshStaleQuotaOnFocus();
      });
    }

    await refreshRunsAndActive(undefined, true);
    void refreshQuota(false, false);
  } catch (err) {
    state.bootError = err instanceof Error ? err.message : String(err);
    render(true);
  }
}

void boot();
