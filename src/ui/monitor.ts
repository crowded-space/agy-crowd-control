import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { z } from "zod";
import type { MurderRunState, SessionState } from "../core/types.js";
import type { RunSummaryItem } from "../core/run-store.js";

interface MonitorState {
  runs: RunSummaryItem[];
  activeRun: MurderRunState | null;
  selectedSessionId: string | null;
  transcriptText: string;
  transcriptLoading: boolean;
  lastError: string | null;
  canUpdateContext: boolean;
  canSendMessage: boolean;
}

const state: MonitorState = {
  runs: [],
  activeRun: null,
  selectedSessionId: null,
  transcriptText: "",
  transcriptLoading: false,
  lastError: null,
  canUpdateContext: false,
  canSendMessage: false,
};

let pollTimer: ReturnType<typeof setInterval> | null = null;
let countdownTimer: ReturnType<typeof setInterval> | null = null;
let inFlightPoll = false;

const app = new App({ name: "Crowd-Control Murder Monitor", version: "0.1.0" }, {});

function isActiveStatus(status?: MurderRunState["status"]): boolean {
  return (
    status === "INITIALIZING" ||
    status === "SCOUTING" ||
    status === "SCOUT_READY" ||
    status === "FORKING" ||
    status === "MURDER_RUNNING"
  );
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function pillClass(status: string): string {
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
      return "cc-pill cc-pill-running";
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

function formatDuration(ms?: number): string {
  if (ms === undefined) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatNum(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function toFileUri(workspaceDir: string, filePath: string): string {
  const normalized = filePath.replace(/^\/([a-zA-Z]:[\\/])/, "$1").replace(/\\/g, "/");
  const isAbs = /^[a-zA-Z]:\//.test(normalized) || normalized.startsWith("/");
  const abs = isAbs
    ? normalized
    : `${workspaceDir.replace(/\\/g, "/").replace(/\/$/, "")}/${normalized.replace(/^\.\//, "")}`;
  return abs.startsWith("/") ? `file://${abs}` : `file:///${abs}`;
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

async function refreshRunsAndActive(preferredRunId?: string): Promise<void> {
  if (inFlightPoll) return;
  inFlightPoll = true;
  try {
    const listRes = await callAppTool<{ runs: RunSummaryItem[] }>("crowd_control_app_list_runs", {
      limit: 25,
    });
    if (listRes?.runs) {
      state.runs = listRes.runs;
    }

    const targetId =
      preferredRunId ??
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
    }
  } finally {
    inFlightPoll = false;
    syncTimers();
    render();
  }
}

async function loadTranscript(runId: string, sessionId: string, silent = false): Promise<void> {
  state.selectedSessionId = sessionId;
  if (!silent) {
    state.transcriptLoading = true;
    render();
  }
  const res = await callAppTool<{ transcript: string }>("crowd_control_app_get_transcript", {
    runId,
    sessionId,
  });
  state.transcriptLoading = false;
  if (res && typeof res.transcript === "string") {
    state.transcriptText = res.transcript;
  }
  render();
}

async function cancelCrowAction(runId: string, taskId?: string): Promise<void> {
  await callAppTool("crowd_control_app_cancel_crow", {
    runId,
    ...(taskId ? { taskId } : {}),
  });
  await refreshRunsAndActive(runId);
}

async function openFileInAuxPane(workspaceDir: string, filePath: string): Promise<void> {
  try {
    const uri = toFileUri(workspaceDir, filePath);
    const req = {
      method: "com.google.antigravity/toggle-aux-pane",
      params: { tabType: "fileView", uri },
    } as unknown as Parameters<typeof app.request>[0];
    await app.request(req, z.object({ isError: z.boolean().optional() }).passthrough());
  } catch {
    // Gracefully ignored on hosts without toggle-aux-pane
  }
}

async function attachCrowToPrompt(session: SessionState): Promise<void> {
  if (!state.canUpdateContext || !state.activeRun) return;
  const summaryLines = [
    `[Crowd-Control Peek — ${session.taskId} (${session.status})]`,
    `Run: ${state.activeRun.runId} | Profile: ${state.activeRun.profile}`,
    `Turn-1 KV Cache Hit: ${session.telemetry.turn1CacheHitPct !== null ? `${session.telemetry.turn1CacheHitPct}%` : "N/A"}`,
    `Tokens: input=${session.telemetry.totalInputTokens}, cache_read=${session.telemetry.totalCacheReadTokens}, output=${session.telemetry.totalOutputTokens}`,
    ...(session.report
      ? [
          `Result: ${session.report.result}`,
          `Verification: ${session.report.verification}`,
          `Artifacts: ${session.report.artifacts.join(", ") || "NONE"}`,
        ]
      : [`Last Activity: ${session.lastActivity ?? "N/A"}`]),
  ];

  await app.updateModelContext({
    content: [{ type: "text", text: summaryLines.join("\n") }],
  });
}

function syncTimers(): void {
  const active = isActiveStatus(state.activeRun?.status);
  if (active && !pollTimer) {
    pollTimer = setInterval(() => {
      void refreshRunsAndActive(state.activeRun?.runId);
    }, 1500);
  } else if (!active && pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  const hasClock = Boolean(state.activeRun?.scoutCompletedAt) && active;
  if (hasClock && !countdownTimer) {
    countdownTimer = setInterval(() => renderHotBarOnly(), 1000);
  } else if (!hasClock && countdownTimer) {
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
  const endRef = isActiveStatus(run.status)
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

function renderHotBarOnly(): void {
  const run = state.activeRun;
  if (!run) return;
  const labelEl = document.getElementById("cc-hot-label");
  const fillEl = document.getElementById("cc-hot-fill");
  if (!labelEl || !fillEl) return;
  const hw = computeHotWindow(run);
  labelEl.textContent = hw.label;
  fillEl.style.width = `${hw.pct}%`;
  fillEl.className = `cc-progress-fill ${hw.tone}`;
}

function renderSessionCard(run: MurderRunState, s: SessionState): string {
  const selected = state.selectedSessionId === s.id ? " selected" : "";
  const hitText =
    s.telemetry.turn1CacheHitPct !== null
      ? `${s.telemetry.turn1CacheHitPct.toFixed(1)}% HIT`
      : s.role === "scout"
        ? "PREFILL"
        : "—";

  const hitPct = s.telemetry.turn1CacheHitPct ?? 0;
  const hitTone = hitPct >= 80 ? "ok" : hitPct >= 40 ? "warn" : "";

  const files = Array.from(new Set([...s.touchedFiles, ...s.ownedFiles])).slice(0, 6);
  const running =
    s.status === "RUNNING" || s.status === "FORKED" || s.status === "WARMING";

  return `
    <div class="cc-card${selected}">
      <div class="cc-card-top">
        <div>
          <div class="cc-card-id">${escapeHtml(s.taskId)}</div>
          <div class="cc-card-title">${escapeHtml(s.title)}</div>
        </div>
        <span class="${pillClass(s.status)}">${escapeHtml(s.status)}</span>
      </div>

      ${
        s.role !== "scout"
          ? `
        <div>
          <div class="cc-hot-bar-header">
            <span>Turn-1 KV Cache</span>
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
        <span>time: ${formatDuration(s.durationMs)}</span>
        <span>tools: ${s.toolCalls.length}</span>
      </div>

      <div class="cc-activity" title="${escapeHtml(s.lastActivity ?? "")}">
        ${escapeHtml(s.lastActivity ?? s.report?.result ?? "Idle")}
      </div>

      ${
        files.length > 0
          ? `<div class="cc-chips">${files
              .map(
                (f) =>
                  `<button class="cc-file-chip" data-open-file="${escapeHtml(f)}" title="Open in Antigravity file viewer">${escapeHtml(f)}</button>`,
              )
              .join("")}</div>`
          : ""
      }

      <div class="cc-actions">
        <button class="cc-btn cc-btn-accent" data-peek="${escapeHtml(s.id)}">
          ${state.selectedSessionId === s.id ? "Refresh Peek" : "Peek Live"}
        </button>
        ${
          state.canUpdateContext
            ? `<button class="cc-btn" data-attach="${escapeHtml(s.id)}">Attach to Prompt</button>`
            : ""
        }
        ${
          running && s.role !== "scout"
            ? `<button class="cc-btn cc-btn-danger" data-cancel="${escapeHtml(s.taskId)}">Cancel</button>`
            : ""
        }
      </div>
    </div>
  `;
}

function render(): void {
  const root = document.getElementById("root");
  if (!root) return;

  const run = state.activeRun;

  const runSelector =
    state.runs.length > 0
      ? `<select class="cc-select" id="cc-run-select">
          ${state.runs
            .map(
              (r) =>
                `<option value="${escapeHtml(r.runId)}" ${r.runId === run?.runId ? "selected" : ""}>${escapeHtml(r.runId)} (${escapeHtml(r.status)})</option>`,
            )
            .join("")}
        </select>`
      : "";

  const headerHtml = `
    <header class="cc-header">
      <div class="cc-brand">
        <svg class="cc-logo-mark" viewBox="0 0 256 256" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="16" y="16" width="224" height="224" rx="48" fill="#0B0D14" stroke="#6366F1" stroke-opacity="0.6" stroke-width="6"/>
          <path d="M126 156 L126 178 M126 178 L86 196 M126 178 L126 200 M126 178 L166 196" stroke="#818CF8" stroke-width="7" stroke-linecap="round"/>
          <path d="M156 78 C146 64, 124 62, 112 74 L94 76 L108 86 C104 98, 108 112, 118 122 L88 152 L106 152 L126 138 L134 156 L148 152 L144 134 C158 126, 168 108, 166 92 Z" fill="#F8FAFC"/>
          <circle cx="122" cy="81" r="5" fill="#6366F1"/>
        </svg>
        <div>
          <div class="cc-wordmark">
            <span>Crow<span class="cc-accent-d">d</span>-Control</span>
            ${run ? `<span class="${pillClass(run.status)}">${escapeHtml(run.status)}</span>` : ""}
          </div>
          <div class="cc-subtitle">Master · Scout · Fork · Murder</div>
        </div>
      </div>
      <div class="cc-header-controls">
        ${runSelector}
        <button class="cc-btn" id="cc-refresh-btn">Refresh</button>
        ${
          run && isActiveStatus(run.status)
            ? `<button class="cc-btn cc-btn-danger" id="cc-cancel-all-btn">Stop Murder</button>`
            : ""
        }
      </div>
    </header>
  `;

  if (!run) {
    root.innerHTML = `
      ${headerHtml}
      ${state.lastError ? `<div class="cc-card" style="border-color: var(--cc-danger)">${escapeHtml(state.lastError)}</div>` : ""}
      <div class="cc-empty">
        <h3>No Active Murder Run Yet</h3>
        <p>Invoke <code>/crowd-control</code> in chat to warm a Scout and fork a parallel Murder of Crows over <code>agy acp</code>.</p>
      </div>
    `;
    bindEvents();
    return;
  }

  const hits = run.crows
    .map((c) => c.telemetry.turn1CacheHitPct)
    .filter((v): v is number => typeof v === "number");
  const avgHit =
    hits.length > 0 ? `${(hits.reduce((a, b) => a + b, 0) / hits.length).toFixed(1)}%` : "—";
  const doneCount = run.crows.filter((c) => c.status === "COMPLETED").length;
  const hw = computeHotWindow(run);

  const selectedSession =
    state.selectedSessionId === "scout"
      ? run.scout
      : run.crows.find((c) => c.id === state.selectedSessionId) ?? null;

  const peekDrawerHtml = selectedSession
    ? `
      <section class="cc-drawer">
        <div class="cc-card-top">
          <div>
            <div class="cc-card-id">LIVE PEEK · ${escapeHtml(selectedSession.taskId)}</div>
            <div class="cc-card-title">${escapeHtml(selectedSession.title)}</div>
          </div>
          <button class="cc-btn" id="cc-close-peek">Close Peek</button>
        </div>
        ${
          selectedSession.toolCalls.length > 0
            ? `<div class="cc-chips">${selectedSession.toolCalls
                .slice(-8)
                .map(
                  (tc) =>
                    `<span class="cc-pill ${tc.status === "completed" ? "cc-pill-ok" : tc.status === "failed" ? "cc-pill-err" : "cc-pill-running"}">${escapeHtml(tc.title)}</span>`,
                )
                .join("")}</div>`
            : ""
        }
        <pre class="cc-transcript">${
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

  root.innerHTML = `
    ${headerHtml}
    ${state.lastError ? `<div class="cc-card" style="border-color: var(--cc-danger)">${escapeHtml(state.lastError)}</div>` : ""}

    <section class="cc-kpi-grid">
      <div class="cc-kpi">
        <div class="cc-kpi-label">Murder Profile</div>
        <div class="cc-kpi-value">${escapeHtml(run.profile)}</div>
        <div class="cc-kpi-sub">${escapeHtml(run.resolvedModelId ?? "pending")} · ${escapeHtml(run.resolvedThinkingLevel ?? "default")}</div>
      </div>
      <div class="cc-kpi">
        <div class="cc-kpi-label">Avg Turn-1 KV Hit</div>
        <div class="cc-kpi-value" style="color: var(--cc-success)">${escapeHtml(avgHit)}</div>
        <div class="cc-kpi-sub">Target: 90–95%</div>
      </div>
      <div class="cc-kpi">
        <div class="cc-kpi-label">Scout Prefill</div>
        <div class="cc-kpi-value">${formatNum(run.scout.telemetry.totalInputTokens)}</div>
        <div class="cc-kpi-sub">Paid once (${formatDuration(run.scout.durationMs)})</div>
      </div>
      <div class="cc-kpi">
        <div class="cc-kpi-label">Murder Progress</div>
        <div class="cc-kpi-value">${doneCount} / ${run.crows.length}</div>
        <div class="cc-kpi-sub">Parallel forked Crows</div>
      </div>
    </section>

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

  bindEvents();
}

function bindEvents(): void {
  const refreshBtn = document.getElementById("cc-refresh-btn");
  refreshBtn?.addEventListener("click", () => {
    void refreshRunsAndActive(state.activeRun?.runId);
  });

  const runSelect = document.getElementById("cc-run-select") as HTMLSelectElement | null;
  runSelect?.addEventListener("change", () => {
    state.selectedSessionId = null;
    state.transcriptText = "";
    void refreshRunsAndActive(runSelect.value);
  });

  const cancelAllBtn = document.getElementById("cc-cancel-all-btn");
  cancelAllBtn?.addEventListener("click", () => {
    if (state.activeRun) void cancelCrowAction(state.activeRun.runId);
  });

  const closePeek = document.getElementById("cc-close-peek");
  closePeek?.addEventListener("click", () => {
    state.selectedSessionId = null;
    state.transcriptText = "";
    render();
  });

  document.querySelectorAll<HTMLButtonElement>("[data-peek]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sid = btn.getAttribute("data-peek");
      if (sid && state.activeRun) {
        void loadTranscript(state.activeRun.runId, sid);
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-cancel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tid = btn.getAttribute("data-cancel");
      if (tid && state.activeRun) {
        void cancelCrowAction(state.activeRun.runId, tid);
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-open-file]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const f = btn.getAttribute("data-open-file");
      if (f && state.activeRun) {
        void openFileInAuxPane(state.activeRun.workspaceDir, f);
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-attach]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sid = btn.getAttribute("data-attach");
      const run = state.activeRun;
      if (!sid || !run) return;
      const target = sid === "scout" ? run.scout : run.crows.find((c) => c.id === sid);
      if (target) void attachCrowToPrompt(target);
    });
  });
}

// Register handlers BEFORE connect() per MCP Apps lifecycle rules
app.ontoolinput = () => {
  render();
};

app.ontoolresult = (result) => {
  const sc = result?.structuredContent as Record<string, unknown> | undefined;
  if (sc) {
    if (sc.run && typeof sc.run === "object") {
      state.activeRun = sc.run as MurderRunState;
    }
    if (Array.isArray(sc.runs)) {
      state.runs = sc.runs as RunSummaryItem[];
    }
  }
  syncTimers();
  render();
  void refreshRunsAndActive(state.activeRun?.runId);
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function boot(): Promise<void> {
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  const caps = app.getHostCapabilities() as Record<string, unknown> | undefined;
  state.canUpdateContext = Boolean(caps?.updateModelContext);
  state.canSendMessage = Boolean(caps?.message);

  await refreshRunsAndActive();
}

void boot();
