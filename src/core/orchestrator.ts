import { randomBytes } from "node:crypto";
import path from "node:path";
import {
  AcpClient,
  normalizeLocationPath,
  type AcpSessionUpdateEvent,
  type AcpUsageSnapshot,
} from "./acp-client.js";
import { findAgyBinary, getDefaultDataDir, getInstallCommand } from "./env.js";
import { fetchLiveQuota, type LiveQuotaCache } from "./quota.js";
import {
  buildColdCrowPrompt,
  buildCrowPrompt,
  buildScoutPrompt,
  checkDisjointFileOwnership,
  checkModelParity,
  checkScoutPrefixHygiene,
  HOT_CACHE_CLIFF_MS,
  HOT_CACHE_TARGET_MS,
  parseCanonicalCrowReport,
  parseScoutReadiness,
} from "./hygiene.js";
import { RunStore, type RunSummaryItem } from "./run-store.js";
import {
  createEmptyTelemetry,
  DEFAULT_MURDER_PROFILE,
  type CrowContract,
  type ManifestOptions,
  type MurderManifest,
  type MurderRunState,
  type ProfileSpec,
  type ScoutSpec,
  type SessionState,
} from "./types.js";

interface ActiveRunContext {
  state: MurderRunState;
  client: AcpClient;
  sessionByAcpId: Map<string, SessionState>;
  options: ManifestOptions;
  activeCrowPromises: Map<string, Promise<void>>;
  pendingQuotaBefore?: Promise<void>;
  pendingQuotaAfter?: Promise<void>;
  scoutAcpSessionId?: string;
  idleCloseTimer?: ReturnType<typeof setTimeout>;
}

const IDLE_RUN_CLOSE_TTL_MS = 15 * 60_000; // Auto-close finished idle ACP runs after 15 minutes

function makeRunId(): string {
  const now = new Date();
  const stamp = [
    now.getUTCFullYear(),
    String(now.getUTCMonth() + 1).padStart(2, "0"),
    String(now.getUTCDate()).padStart(2, "0"),
    "-",
    String(now.getUTCHours()).padStart(2, "0"),
    String(now.getUTCMinutes()).padStart(2, "0"),
    String(now.getUTCSeconds()).padStart(2, "0"),
  ].join("");
  return `murder-${stamp}-${randomBytes(2).toString("hex")}`;
}

function recordUsage(session: SessionState, usage: AcpUsageSnapshot): void {
  const totalPromptTokens = usage.inputTokens + usage.cacheReadTokens;
  const hitPct =
    totalPromptTokens > 0
      ? Number(((usage.cacheReadTokens / totalPromptTokens) * 100).toFixed(1))
      : null;

  const turnIndex = session.telemetry.turns.length + 1;
  session.telemetry.turns.push({
    turnIndex,
    inputTokens: usage.inputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    outputTokens: usage.outputTokens,
    thoughtTokens: usage.thoughtTokens,
    cacheHitPct: hitPct,
    timestamp: new Date().toISOString(),
  });

  session.telemetry.totalInputTokens += usage.inputTokens;
  session.telemetry.totalCacheReadTokens += usage.cacheReadTokens;
  session.telemetry.totalCacheWriteTokens += usage.cacheWriteTokens;
  session.telemetry.totalOutputTokens += usage.outputTokens;
  session.telemetry.totalThoughtTokens += usage.thoughtTokens ?? 0;

  // Only treat Turn 1 usage as pure Turn-1 KV hit when the prompt did not span multiple tool-loop turns
  if (turnIndex === 1 && hitPct !== null && session.toolCalls.length <= 1) {
    session.telemetry.turn1CacheHitPct = hitPct;
  }

  const aggPrompt =
    session.telemetry.totalInputTokens + session.telemetry.totalCacheReadTokens;
  session.telemetry.overallCacheHitPct =
    aggPrompt > 0
      ? Number(((session.telemetry.totalCacheReadTokens / aggPrompt) * 100).toFixed(1))
      : null;
}

export class MurderOrchestrator {
  public readonly store: RunStore;
  private activeRuns = new Map<string, ActiveRunContext>();
  private readonly quotaCache?: LiveQuotaCache;

  constructor(dataDir?: string, opts?: { quotaCache?: LiveQuotaCache }) {
    this.store = new RunStore(getDefaultDataDir(dataDir));
    this.quotaCache = opts?.quotaCache;
  }

  listRuns(limit = 25): RunSummaryItem[] {
    return this.store.listRuns(limit, new Set(this.activeRuns.keys()));
  }

  getRunState(runId: string): MurderRunState | null {
    const active = this.activeRuns.get(runId);
    if (active) {
      active.state.isLive = true;
      return active.state;
    }
    const saved = this.store.loadRunState(runId);
    if (saved) saved.isLive = false;
    return saved;
  }

  getLatestRunState(): MurderRunState | null {
    for (const ctx of Array.from(this.activeRuns.values()).reverse()) {
      ctx.state.isLive = true;
      return ctx.state;
    }
    const list = this.listRuns(1);
    return list[0] ? this.getRunState(list[0].runId) : null;
  }

  getTranscript(runId: string, sessionId: string): string {
    return this.store.readTranscript(runId, sessionId);
  }

  /**
   * Phase 1: Spin up `agy acp`, open Scout `session/new`, lock profile (`Hydrogen;High` etc.),
   * and warm the shared KV cache once. Keeps the ACP client alive for immediate `forkMurder`.
   */
  async startScout(
    scoutSpec: ScoutSpec,
    profileSpec: ProfileSpec = { profile: DEFAULT_MURDER_PROFILE },
    options: ManifestOptions = {},
  ): Promise<MurderRunState> {
    const workspaceDir = path.resolve(scoutSpec.workspaceDir);
    const runId = makeRunId();
    const { runDir, dashboardPath, acpLogPath } = this.store.initRunDirectory(
      runId,
      workspaceDir,
      options.mirrorToWorkspace ?? true,
    );

    const agyCommand = options.agyCommand ?? findAgyBinary();
    if (!agyCommand) {
      throw new Error(
        `Antigravity CLI (\`agy\`) was not found. Install v1.5.23+ with:\n  ${getInstallCommand()}\nThen authenticate with \`agy acp --login\`.`,
      );
    }

    const acpArgs = options.agyArgs ? [...options.agyArgs] : ["acp"];
    if (!options.agyArgs) {
      acpArgs.push("--log-file", acpLogPath);
      if (options.sandbox) acpArgs.push("--sandbox");
      if (options.dangerouslySkipPermissions) acpArgs.push("--dangerously-skip-permissions");
      if (options.agent) acpArgs.push("--agent", options.agent);
    }

    const scoutPrompt = buildScoutPrompt(scoutSpec);
    const prefixCheck = checkScoutPrefixHygiene(scoutPrompt, Boolean(scoutSpec.benchmarkSalt));

    const scoutState: SessionState = {
      id: "scout",
      role: "scout",
      taskId: "SCOUT",
      title: "Scout (KV Cache Warmup)",
      status: "WARMING",
      startedAt: new Date().toISOString(),
      ownedFiles: [],
      touchedFiles: [],
      toolCalls: [],
      telemetry: createEmptyTelemetry(),
      transcriptPath: this.store.getTranscriptPath(runId, "scout"),
      lastActivity: "Spawning agy acp...",
    };

    const state: MurderRunState = {
      runId,
      executionMode: "scout-fork",
      workspaceDir,
      profile: profileSpec.profile,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: "SCOUTING",
      hygieneChecks: [
        prefixCheck,
        {
          law: 2,
          name: "Tool Schema Parity",
          passed: true,
          severity: "info",
          detail:
            "Scout uses identical tool schema and empty child MCP set as forked Crows; read-only enforced by prompt + permission guard.",
        },
      ],
      scout: scoutState,
      crows: [],
      runDir,
      dashboardPath,
      acpLogPath,
      isLive: true,
    };

    const sessionByAcpId = new Map<string, SessionState>();
    const ctx: ActiveRunContext = {
      state,
      client: null as unknown as AcpClient,
      sessionByAcpId,
      options,
      activeCrowPromises: new Map(),
    };

    const client = new AcpClient({
      command: agyCommand,
      args: acpArgs,
      cwd: workspaceDir,
      permissionPolicy: (params) => {
        // Extra safety rail: deny file-edit/delete/execute permission requests if targeting the Scout session
        const sid = typeof params.sessionId === "string" ? params.sessionId : "";
        const targetSession = sessionByAcpId.get(sid);
        if (targetSession?.role === "scout") {
          const toolCall = (params.toolCall as Record<string, unknown>) ?? {};
          const kind = String(toolCall.kind ?? "").toLowerCase();
          if (kind === "edit" || kind === "delete" || kind === "write" || kind === "execute") {
            return "deny";
          }
        }
        return "allow";
      },
      onSessionUpdate: (evt) => this.handleSessionUpdate(ctx, evt),
    });

    ctx.client = client;
    this.activeRuns.set(runId, ctx);
    this.store.saveRunState(state);
    this.captureRunQuotaAsync(ctx, "before");

    const startedMs = Date.now();
    try {
      await client.start();
      const sessionInfo = await client.newSession(workspaceDir);
      scoutState.acpSessionId = sessionInfo.sessionId;
      ctx.scoutAcpSessionId = sessionInfo.sessionId;
      sessionByAcpId.set(sessionInfo.sessionId, scoutState);

      const resolved = await client.applyProfile(sessionInfo, profileSpec);
      state.resolvedModelId = resolved.resolvedModelId;
      state.resolvedThinkingLevel = resolved.resolvedThinkingLevel;
      if (resolved.warning) {
        state.hygieneChecks.push({
          law: 1,
          name: "Profile Fallback",
          passed: false,
          severity: "warn",
          detail: resolved.warning,
        });
      }
      scoutState.lastActivity = `Warming KV cache (${profileSpec.profile})...`;
      this.store.saveRunState(state);

      const promptRes = await client.prompt(
        sessionInfo.sessionId,
        scoutPrompt,
        options.scoutTimeoutMs ?? 180_000,
      );

      if (promptRes.usage && scoutState.telemetry.turns.length === 0) {
        recordUsage(scoutState, promptRes.usage);
      }

      this.store.flushRun(runId);
      const scoutTranscript = this.store.readTranscript(runId, "scout");
      const readiness = parseScoutReadiness(scoutTranscript);
      if (readiness.status === "BLOCKED") {
        const msg = readiness.reason ?? "Scout reported BLOCKED during warmup.";
        scoutState.status = "BLOCKED";
        scoutState.error = msg;
        scoutState.completedAt = new Date().toISOString();
        scoutState.durationMs = Date.now() - startedMs;
        scoutState.lastActivity = `Blocked: ${msg.slice(0, 96)}`;
        state.status = "FAILED";
        state.error = msg;
        this.store.saveRunState(state, { immediate: true });
        await this.closeRun(runId);
        throw new Error(msg);
      }

      const nowMs = Date.now();
      scoutState.status = "COMPLETED";
      scoutState.completedAt = new Date(nowMs).toISOString();
      scoutState.durationMs = nowMs - startedMs;
      scoutState.lastActivity = "KV cache warm and ready to fork";

      state.scoutCompletedAt = scoutState.completedAt;
      state.targetReturnDeadlineAt = new Date(nowMs + HOT_CACHE_TARGET_MS).toISOString();
      state.hotCacheCliffAt = new Date(nowMs + HOT_CACHE_CLIFF_MS).toISOString();
      state.status = "SCOUT_READY";
      this.store.flushRun(runId);
      this.store.saveRunState(state);
      return state;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      scoutState.status = "FAILED";
      scoutState.error = msg;
      scoutState.completedAt = new Date().toISOString();
      scoutState.durationMs = Date.now() - startedMs;
      state.status = "FAILED";
      state.error = msg;
      this.store.saveRunState(state);
      await this.closeRun(runId);
      throw err;
    }
  }

  /**
   * Phase 2 & 3: Immediately fork the warm Scout session N times (`session/fork`)
   * and dispatch each Crow's post-fork 9-section Delegation Contract in parallel.
   */
  async forkMurder(
    runId: string,
    contracts: CrowContract[],
    opts: { wait?: boolean; allowFileOverlap?: boolean; crowTimeoutMs?: number } = {},
  ): Promise<MurderRunState> {
    const ctx = this.activeRuns.get(runId);
    if (!ctx) {
      throw new Error(
        `Run \`${runId}\` has no live ACP session. Start a fresh Scout first with startScout.`,
      );
    }
    if (!ctx.scoutAcpSessionId) {
      throw new Error(`Run \`${runId}\` does not have a completed Scout session to fork.`);
    }
    if (contracts.length === 0) {
      throw new Error("Murder requires at least one Crow contract.");
    }
    assertUniqueTaskIds(contracts, ctx.state.crows);
    this.clearIdleCloseTimer(ctx);

    const allowOverlap = opts.allowFileOverlap ?? ctx.options.allowFileOverlap ?? false;
    const overlapCheck = checkDisjointFileOwnership(
      contracts,
      allowOverlap,
      ctx.state.workspaceDir,
    );
    ctx.state.hygieneChecks.push(overlapCheck);
    if (!overlapCheck.passed) {
      this.store.saveRunState(ctx.state);
      throw new Error(overlapCheck.detail);
    }

    // Warn if Scout warmup is approaching the 5-minute KV eviction cliff
    if (ctx.state.scoutCompletedAt) {
      const ageMs = Date.now() - Date.parse(ctx.state.scoutCompletedAt);
      if (ageMs > HOT_CACHE_CLIFF_MS) {
        ctx.state.hygieneChecks.push({
          law: 4,
          name: "Hot KV Window Check",
          passed: false,
          severity: "warn",
          detail: `Fork started ${(ageMs / 1000).toFixed(0)}s after Scout finished (>5m hot KV cliff). Cache hit rate may degrade.`,
        });
      }
    }

    ctx.state.status = "FORKING";
    this.store.saveRunState(ctx.state);

    // Default crowTimeoutMs = 0 (unlimited): never hard-kill Crows mid-test on large repos.
    // Law #4 still emits a 3-minute soft warning in scout-fork mode.
    const crowTimeoutMs = opts.crowTimeoutMs ?? ctx.options.crowTimeoutMs ?? 0;
    const newlyForked: Array<{ crow: SessionState; contract: CrowContract }> = [];

    // 1. Fork all Crows immediately while Scout KV cache is hot
    for (const contract of contracts) {
      const crowId = contract.taskId;
      const crowState: SessionState = {
        id: crowId,
        role: contract.isVerifier ? "verifier" : "crow",
        taskId: contract.taskId,
        title: contract.roleTitle,
        status: "FORKED",
        startedAt: new Date().toISOString(),
        ownedFiles: contract.ownedFiles,
        touchedFiles: [],
        toolCalls: [],
        telemetry: createEmptyTelemetry(),
        transcriptPath: this.store.getTranscriptPath(runId, crowId),
        lastActivity: "Forking from Scout session...",
      };
      ctx.state.crows.push(crowState);

      const forked = await ctx.client.forkSession(
        ctx.scoutAcpSessionId,
        ctx.state.workspaceDir,
      );
      crowState.acpSessionId = forked.sessionId;
      ctx.sessionByAcpId.set(forked.sessionId, crowState);

      // Re-assert exact Model & Thinking-Level parity (Law #1)
      const resolved = await ctx.client.applyProfile(forked, {
        profile: ctx.state.profile,
        rawModelId: ctx.state.resolvedModelId,
        rawThinkingLevel: ctx.state.resolvedThinkingLevel,
      });

      const parity = checkModelParity(
        ctx.state.resolvedModelId,
        ctx.state.resolvedThinkingLevel,
        resolved.resolvedModelId,
        resolved.resolvedThinkingLevel,
        contract.taskId,
      );
      ctx.state.hygieneChecks.push(parity);
      if (!parity.passed) {
        crowState.status = "FAILED";
        crowState.error = parity.detail;
        this.store.saveRunState(ctx.state);
        throw new Error(parity.detail);
      }

      newlyForked.push({ crow: crowState, contract });
    }

    ctx.state.status = "MURDER_RUNNING";
    this.store.saveRunState(ctx.state);

    // 2. Dispatch all forked Crows in parallel!
    for (const { crow, contract } of newlyForked) {
      const p = this.executeCrow(ctx, crow, buildCrowPrompt(contract), crowTimeoutMs);
      ctx.activeCrowPromises.set(crow.taskId, p);
    }

    if (opts.wait !== false) {
      await this.waitMurder(runId, crowTimeoutMs > 0 ? crowTimeoutMs + 10_000 : undefined);
    }

    return ctx.state;
  }

  /**
   * Original Concept (Master-Worker, NO Scout / NO session/fork):
   * Directly spawns N independent cold `session/new` Crows in parallel on the chosen profile.
   */
  async dispatchColdMurder(
    params: {
      workspaceDir: string;
      contracts: CrowContract[];
      profileSpec?: ProfileSpec;
      planPath?: string;
      planText?: string;
      sharedFiles?: string[];
      wait?: boolean;
      maxWaitMs?: number;
      closeWhenDone?: boolean;
    },
    options: ManifestOptions = {},
  ): Promise<{ done: boolean; state: MurderRunState }> {
    const workspaceDir = path.resolve(params.workspaceDir);
    const profileSpec = params.profileSpec ?? { profile: DEFAULT_MURDER_PROFILE };
    const contracts = params.contracts;
    if (contracts.length === 0) {
      throw new Error("Direct Murder requires at least one Crow contract.");
    }
    assertUniqueTaskIds(contracts);

    const allowOverlap = options.allowFileOverlap ?? false;
    const overlapCheck = checkDisjointFileOwnership(contracts, allowOverlap, workspaceDir);
    if (!overlapCheck.passed) {
      throw new Error(overlapCheck.detail);
    }

    const runId = makeRunId();
    const { runDir, dashboardPath, acpLogPath } = this.store.initRunDirectory(
      runId,
      workspaceDir,
      options.mirrorToWorkspace ?? true,
    );

    const agyCommand = options.agyCommand ?? findAgyBinary();
    if (!agyCommand) {
      throw new Error(
        `Antigravity CLI (\`agy\`) was not found. Install v1.5.23+ with:\n  ${getInstallCommand()}\nThen authenticate with \`agy acp --login\`.`,
      );
    }

    const acpArgs = options.agyArgs ? [...options.agyArgs] : ["acp"];
    if (!options.agyArgs) {
      acpArgs.push("--log-file", acpLogPath);
      if (options.sandbox) acpArgs.push("--sandbox");
      if (options.dangerouslySkipPermissions) acpArgs.push("--dangerously-skip-permissions");
      if (options.agent) acpArgs.push("--agent", options.agent);
    }

    const skippedScout: SessionState = {
      id: "scout",
      role: "scout",
      taskId: "SCOUT",
      title: "Scout (Skipped — Direct Cold Mode)",
      status: "SKIPPED",
      ownedFiles: [],
      touchedFiles: [],
      toolCalls: [],
      telemetry: createEmptyTelemetry(),
      lastActivity: "Skipped (Original Concept direct cold distribution)",
    };

    const state: MurderRunState = {
      runId,
      executionMode: "direct-cold",
      workspaceDir,
      profile: profileSpec.profile,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: "INITIALIZING",
      hygieneChecks: [overlapCheck],
      scout: skippedScout,
      crows: [],
      runDir,
      dashboardPath,
      acpLogPath,
      isLive: true,
    };

    const sessionByAcpId = new Map<string, SessionState>();
    const ctx: ActiveRunContext = {
      state,
      client: null as unknown as AcpClient,
      sessionByAcpId,
      options,
      activeCrowPromises: new Map(),
    };

    const client = new AcpClient({
      command: agyCommand,
      args: acpArgs,
      cwd: workspaceDir,
      permissionPolicy: "auto_allow",
      onSessionUpdate: (evt) => this.handleSessionUpdate(ctx, evt),
    });

    ctx.client = client;
    this.activeRuns.set(runId, ctx);
    this.store.saveRunState(state);
    this.captureRunQuotaAsync(ctx, "before");

    const crowTimeoutMs = options.crowTimeoutMs ?? 0;

    try {
      await client.start();

      const coldSessions: Array<{ crow: SessionState; contract: CrowContract }> = [];
      for (const contract of contracts) {
        const crowId = contract.taskId;
        const crowState: SessionState = {
          id: crowId,
          role: contract.isVerifier ? "verifier" : "crow",
          taskId: contract.taskId,
          title: contract.roleTitle,
          status: "PENDING",
          startedAt: new Date().toISOString(),
          ownedFiles: contract.ownedFiles,
          touchedFiles: [],
          toolCalls: [],
          telemetry: createEmptyTelemetry(),
          transcriptPath: this.store.getTranscriptPath(runId, crowId),
          lastActivity: "Opening cold session/new...",
        };
        state.crows.push(crowState);

        const sess = await client.newSession(workspaceDir);
        crowState.acpSessionId = sess.sessionId;
        sessionByAcpId.set(sess.sessionId, crowState);

        const resolved = await client.applyProfile(sess, profileSpec);
        if (!state.resolvedModelId) state.resolvedModelId = resolved.resolvedModelId;
        if (!state.resolvedThinkingLevel) state.resolvedThinkingLevel = resolved.resolvedThinkingLevel;
        if (
          resolved.warning &&
          !state.hygieneChecks.some((h) => h.name === "Profile Fallback" && h.detail === resolved.warning)
        ) {
          state.hygieneChecks.push({
            law: 1,
            name: "Profile Fallback",
            passed: false,
            severity: "warn",
            detail: resolved.warning,
          });
        }

        coldSessions.push({ crow: crowState, contract });
      }

      state.status = "MURDER_RUNNING";
      this.store.saveRunState(state);

      for (const { crow, contract } of coldSessions) {
        const promptText = buildColdCrowPrompt(contract, {
          planPath: params.planPath,
          planText: params.planText,
          sharedFiles: params.sharedFiles,
        });
        const p = this.executeCrow(ctx, crow, promptText, crowTimeoutMs);
        ctx.activeCrowPromises.set(crow.taskId, p);
      }

      let done = false;
      if (params.wait !== false) {
        const awaited = await this.waitMurder(
          runId,
          params.maxWaitMs ?? (crowTimeoutMs > 0 ? crowTimeoutMs + 10_000 : undefined),
        );
        done = awaited.done;
      }

      if (done && params.closeWhenDone) {
        await this.closeRun(runId);
      }

      return { done, state: this.getRunState(runId) ?? state };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      state.status = "FAILED";
      state.error = msg;
      this.store.saveRunState(state);
      await this.closeRun(runId);
      throw err;
    }
  }

  /**
   * Wait for active Crows in a run (with optional maxWaitMs so MCP calls never hang past tool timeouts).
   * - `maxWaitMs === 0`: instant non-blocking progress check (ideal for 4-minute `schedule` wakeups).
   * - `maxWaitMs === undefined`: wait until all active Crows settle without an artificial timer.
   * - `maxWaitMs > 0`: wait up to `maxWaitMs` before returning a live progress checkpoint.
   */
  async waitMurder(runId: string, maxWaitMs?: number): Promise<{ done: boolean; state: MurderRunState }> {
    const ctx = this.activeRuns.get(runId);
    if (!ctx) {
      const saved = this.store.loadRunState(runId);
      if (!saved) throw new Error(`Unknown runId: ${runId}`);
      saved.isLive = false;
      return { done: true, state: saved };
    }

    const pending = Array.from(ctx.activeCrowPromises.values());
    if (pending.length === 0) {
      const allTerminal =
        ctx.state.crows.length > 0 && ctx.state.crows.every((c) => isTerminalStatus(c.status));
      if (allTerminal) {
        this.finalizeRunStatus(ctx.state);
        this.store.saveRunState(ctx.state);
      }
      return { done: true, state: ctx.state };
    }

    if (maxWaitMs !== undefined && maxWaitMs <= 0) {
      const allTerminal = ctx.state.crows.every((c) => isTerminalStatus(c.status));
      if (allTerminal) {
        this.finalizeRunStatus(ctx.state);
        this.store.saveRunState(ctx.state);
      }
      return { done: allTerminal, state: ctx.state };
    }

    let timedOut = false;
    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (maxWaitMs !== undefined && Number.isFinite(maxWaitMs)) {
        await Promise.race([
          Promise.allSettled(pending),
          new Promise<void>((resolve) => {
            waitTimer = setTimeout(() => {
              timedOut = true;
              resolve();
            }, maxWaitMs);
            waitTimer.unref?.();
          }),
        ]);
      } else {
        await Promise.allSettled(pending);
      }
    } finally {
      if (waitTimer) clearTimeout(waitTimer);
    }

    const allTerminal = ctx.state.crows.every((c) => isTerminalStatus(c.status));
    if (allTerminal) {
      this.finalizeRunStatus(ctx.state);
      this.store.saveRunState(ctx.state);
    }

    return { done: !timedOut && allTerminal, state: ctx.state };
  }

  async cancelCrow(runId: string, taskId?: string): Promise<MurderRunState> {
    const ctx = this.activeRuns.get(runId);
    if (!ctx) {
      const saved = this.store.loadRunState(runId);
      if (!saved) {
        throw new Error(`No run found for \`${runId}\`.`);
      }
      saved.isLive = false;

      // Reconcile orphaned non-terminal disk runs (e.g. after an MCP server restart)
      if (taskId) {
        const crow = saved.crows.find((c) => c.taskId === taskId);
        if (!crow) throw new Error(`No Crow with taskId \`${taskId}\` in run \`${runId}\`.`);
        if (!isTerminalStatus(crow.status)) {
          crow.status = "CANCELLED";
          crow.completedAt = new Date().toISOString();
          crow.lastActivity = "Reconciled orphaned Crow (no live ACP session)";
        }
        if (saved.crows.length > 0 && saved.crows.every((c) => isTerminalStatus(c.status))) {
          this.finalizeRunStatus(saved);
        }
        this.store.saveRunState(saved, { immediate: true });
        return saved;
      }

      if (isTerminalRunStatus(saved.status)) {
        return saved;
      }

      const now = new Date().toISOString();
      if (!isTerminalStatus(saved.scout.status) && saved.scout.status !== "PENDING") {
        saved.scout.status = "CANCELLED";
        saved.scout.completedAt = now;
        saved.scout.lastActivity = "Reconciled orphaned session (no live ACP process)";
      }
      for (const crow of saved.crows) {
        if (!isTerminalStatus(crow.status)) {
          crow.status = "CANCELLED";
          crow.completedAt = now;
          crow.lastActivity = "Reconciled orphaned session (no live ACP process)";
        }
      }
      saved.status = "CANCELLED";
      this.store.saveRunState(saved, { immediate: true });
      return saved;
    }

    if (taskId) {
      const crow = ctx.state.crows.find((c) => c.taskId === taskId);
      if (!crow) throw new Error(`No Crow with taskId \`${taskId}\` in run \`${runId}\`.`);
      if (crow.acpSessionId && !isTerminalStatus(crow.status)) {
        ctx.client.cancel(crow.acpSessionId);
        crow.status = "CANCELLED";
        crow.completedAt = new Date().toISOString();
        crow.lastActivity = "Cancelled by user";
      }
      if (ctx.state.crows.length > 0 && ctx.state.crows.every((c) => isTerminalStatus(c.status))) {
        this.finalizeRunStatus(ctx.state);
      }
      this.store.flushRun(runId);
      this.store.saveRunState(ctx.state, { immediate: true });
      return ctx.state;
    }

    let cancelledAny = false;
    if (
      ctx.scoutAcpSessionId &&
      !isTerminalStatus(ctx.state.scout.status) &&
      ctx.state.scout.status !== "PENDING"
    ) {
      ctx.client.cancel(ctx.scoutAcpSessionId);
      ctx.state.scout.status = "CANCELLED";
      ctx.state.scout.completedAt = new Date().toISOString();
      ctx.state.scout.lastActivity = "Cancelled by user";
      cancelledAny = true;
    }
    for (const crow of ctx.state.crows) {
      if (crow.acpSessionId && !isTerminalStatus(crow.status)) {
        ctx.client.cancel(crow.acpSessionId);
        crow.status = "CANCELLED";
        crow.completedAt = new Date().toISOString();
        crow.lastActivity = "Cancelled by user";
        cancelledAny = true;
      }
    }

    // Preserve terminal COMPLETED / PARTIAL / FAILED status when called at Phase F teardown
    if (cancelledAny || !isTerminalRunStatus(ctx.state.status)) {
      ctx.state.status = "CANCELLED";
    }

    this.store.flushRun(runId);
    this.store.saveRunState(ctx.state, { immediate: true });
    await this.closeRun(runId);
    return { ...ctx.state, isLive: false };
  }

  /**
   * Clean Phase F teardown: closes live ACP subprocesses while preserving terminal
   * COMPLETED / PARTIAL / FAILED status. Refuses to kill active sessions unless `force: true`.
   */
  async closeRunSafe(runId: string, force = false): Promise<MurderRunState> {
    const ctx = this.activeRuns.get(runId);
    if (!ctx) {
      const saved = this.store.loadRunState(runId);
      if (!saved) throw new Error(`Unknown runId: ${runId}`);
      saved.isLive = false;
      if (!isTerminalRunStatus(saved.status) && force) {
        return this.cancelCrow(runId);
      }
      return saved;
    }

    const hasRunningWork =
      (!isTerminalStatus(ctx.state.scout.status) && ctx.state.scout.status !== "PENDING") ||
      ctx.state.crows.some((c) => !isTerminalStatus(c.status));

    if (hasRunningWork) {
      if (!force) {
        throw new Error(
          `Run \`${runId}\` still has active sessions. Wait for completion or pass \`force: true\` (or call \`crowd_control_cancel\`).`,
        );
      }
      return this.cancelCrow(runId);
    }

    this.store.flushRun(runId);
    this.store.saveRunState(ctx.state, { immediate: true });
    await this.closeRun(runId);
    return { ...ctx.state, isLive: false };
  }

  async closeRun(runId: string): Promise<void> {
    const ctx = this.activeRuns.get(runId);
    if (!ctx) return;
    this.clearIdleCloseTimer(ctx);

    const hadWork =
      ctx.state.crows.length > 0 || ctx.state.scout.status === "COMPLETED";
    if (!ctx.options.agyArgs && hadWork && !ctx.state.quota?.after) {
      this.captureRunQuotaAsync(ctx, "after");
    }
    const quotaPromises = [ctx.pendingQuotaBefore, ctx.pendingQuotaAfter].filter(
      (p): p is Promise<void> => Boolean(p),
    );
    if (quotaPromises.length > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.allSettled(quotaPromises),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 6_000);
            timer.unref?.();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    ctx.state.isLive = false;
    this.store.evictRunMemory(runId);
    this.activeRuns.delete(runId);
    await ctx.client.close();
  }

  private scheduleIdleClose(runId: string, ctx: ActiveRunContext): void {
    this.clearIdleCloseTimer(ctx);
    ctx.idleCloseTimer = setTimeout(() => {
      const current = this.activeRuns.get(runId);
      if (!current || current.activeCrowPromises.size > 0) return;
      void this.closeRun(runId);
    }, IDLE_RUN_CLOSE_TTL_MS);
    ctx.idleCloseTimer.unref?.();
  }

  private clearIdleCloseTimer(ctx: ActiveRunContext): void {
    if (ctx.idleCloseTimer) {
      clearTimeout(ctx.idleCloseTimer);
      ctx.idleCloseTimer = undefined;
    }
  }

  async closeAll(): Promise<void> {
    for (const runId of Array.from(this.activeRuns.keys())) {
      await this.closeRun(runId);
    }
  }

  /**
   * One-shot manifest runner (Path A CLI & Benchmarks).
   */
  async runManifest(manifest: MurderManifest): Promise<MurderRunState> {
    const state = await this.startScout(
      manifest.scout,
      {
        profile: manifest.profile || DEFAULT_MURDER_PROFILE,
        rawModelId: manifest.rawModelId,
        rawThinkingLevel: manifest.rawThinkingLevel,
      },
      manifest.options,
    );

    try {
      await this.forkMurder(state.runId, manifest.murder, {
        wait: true,
        allowFileOverlap: manifest.options?.allowFileOverlap,
        crowTimeoutMs: manifest.options?.crowTimeoutMs,
      });
      return this.getRunState(state.runId) ?? state;
    } finally {
      await this.closeRun(state.runId);
    }
  }

  private async executeCrow(
    ctx: ActiveRunContext,
    crow: SessionState,
    promptText: string,
    timeoutMs: number,
  ): Promise<void> {
    const startedMs = Date.now();
    crow.status = "RUNNING";
    crow.lastActivity =
      ctx.state.executionMode === "direct-cold"
        ? "Executing direct cold Crow contract..."
        : "Executing post-fork Crow contract...";
    this.store.saveRunState(ctx.state);

    // Law #4 soft warning timer at 3 minutes (only applies to scout-fork hot KV cache mode)
    const softWarnTimer =
      ctx.state.executionMode === "scout-fork"
        ? setTimeout(() => {
            if (!isTerminalStatus(crow.status)) {
              ctx.state.hygieneChecks.push({
                law: 4,
                name: `3-Min Timebox (${crow.taskId})`,
                passed: false,
                severity: "warn",
                detail: `${crow.taskId} exceeded the 3-minute target execution window; Master hot KV cache may risk eviction.`,
              });
              this.store.saveRunState(ctx.state);
            }
          }, HOT_CACHE_TARGET_MS)
        : undefined;
    softWarnTimer?.unref?.();

    try {
      const promptRes = await ctx.client.prompt(crow.acpSessionId!, promptText, timeoutMs);
      if (softWarnTimer) clearTimeout(softWarnTimer);

      if (promptRes.usage && crow.telemetry.turns.length === 0) {
        recordUsage(crow, promptRes.usage);
      }

      const transcript = this.store.readTranscript(ctx.state.runId, crow.id);
      const report = parseCanonicalCrowReport(transcript, crow.taskId);
      crow.report = report;
      crow.status = report.status;
      crow.completedAt = new Date().toISOString();
      crow.durationMs = Date.now() - startedMs;
      crow.lastActivity = `${report.status}: ${report.result.slice(0, 96)}`;
    } catch (err: unknown) {
      if (softWarnTimer) clearTimeout(softWarnTimer);
      if ((crow.status as SessionState["status"]) !== "CANCELLED") {
        // Send ACP session/cancel so a timed-out Crow never continues running as a ghost
        if (crow.acpSessionId) {
          ctx.client.cancel(crow.acpSessionId);
        }
        const msg = err instanceof Error ? err.message : String(err);
        crow.status = "FAILED";
        crow.error = msg;
        crow.completedAt = new Date().toISOString();
        crow.durationMs = Date.now() - startedMs;
        crow.lastActivity = `Failed: ${msg.slice(0, 96)}`;
      }
    } finally {
      ctx.activeCrowPromises.delete(crow.taskId);
      if (ctx.state.crows.every((c) => isTerminalStatus(c.status))) {
        this.finalizeRunStatus(ctx.state);
        this.captureRunQuotaAsync(ctx, "after");
        this.scheduleIdleClose(ctx.state.runId, ctx);
      }
      this.store.flushRun(ctx.state.runId);
      this.store.saveRunState(ctx.state, { immediate: true });
    }
  }

  private handleSessionUpdate(ctx: ActiveRunContext, evt: AcpSessionUpdateEvent): void {
    const session = ctx.sessionByAcpId.get(evt.sessionId);
    if (!session || isTerminalStatus(session.status)) return;

    let dirty = false;
    let needsImmediateSave = false;

    if (evt.textDelta) {
      this.store.appendTranscript(ctx.state.runId, session, evt.textDelta, { immediate: false });
      const latestLine = evt.textDelta
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .pop();
      if (latestLine) {
        session.previewLine = latestLine.slice(0, 120);
        session.lastActivity = session.previewLine;
      }
      dirty = true;
    }

    if (evt.thoughtDelta) {
      const latestThought = evt.thoughtDelta.trim().slice(0, 100);
      if (latestThought) {
        session.lastActivity = `Thinking: ${latestThought}`;
        dirty = true;
      }
    }

    if (evt.toolCall) {
      const tc = evt.toolCall;
      let existing = session.toolCalls.find((t) => t.id === tc.id);
      const now = new Date().toISOString();
      if (!existing) {
        existing = {
          id: tc.id,
          title: tc.title ?? tc.kind ?? "tool",
          kind: tc.kind,
          status: normalizeToolStatus(tc.status),
          locations: tc.locations ?? [],
          startedAt: now,
          updatedAt: now,
          summary: tc.summary,
        };
        session.toolCalls.push(existing);
      } else {
        if (tc.title) existing.title = tc.title;
        if (tc.kind) existing.kind = tc.kind;
        if (tc.status) existing.status = normalizeToolStatus(tc.status);
        if (tc.locations?.length) {
          existing.locations = Array.from(new Set([...existing.locations, ...tc.locations]));
        }
        if (tc.summary) existing.summary = tc.summary;
        existing.updatedAt = now;
      }

      if (tc.locations?.length) {
        const normalizedLocs = tc.locations.map(normalizeLocationPath);
        existing.locations = Array.from(new Set([...existing.locations, ...normalizedLocs]));
        for (const loc of normalizedLocs) {
          if (!session.touchedFiles.includes(loc)) {
            session.touchedFiles.push(loc);
          }
        }
      }

      session.lastActivity = `[${existing.status}] ${existing.title}`;
      this.store.appendEvent(ctx.state.runId, {
        sessionId: session.id,
        type: "tool_call",
        toolCallId: existing.id,
        title: existing.title,
        status: existing.status,
      });
      dirty = true;
    }

    if (evt.usage) {
      recordUsage(session, evt.usage);
      this.store.appendEvent(ctx.state.runId, {
        sessionId: session.id,
        type: "usage",
        usage: evt.usage,
      });
      dirty = true;
      needsImmediateSave = true;
    }

    if (evt.contextWindow) {
      session.telemetry.contextUsedTokens = evt.contextWindow.used;
      session.telemetry.contextWindowTokens = evt.contextWindow.size;
      dirty = true;
    }

    if (dirty) {
      this.store.saveRunState(ctx.state, { immediate: needsImmediateSave });
    }
  }

  private captureRunQuotaAsync(ctx: ActiveRunContext, phase: "before" | "after"): void {
    // Skip real `agy /usage` shelling when running against custom/mock ACP binaries in tests
    if (ctx.options.agyArgs) return;
    if (phase === "before") {
      if (ctx.state.quota?.before || ctx.pendingQuotaBefore) return;
      const cached = this.quotaCache?.peek();
      const cachedAgeMs = cached?.capturedAt ? Date.now() - Date.parse(cached.capturedAt) : Infinity;
      if (cached && Number.isFinite(cachedAgeMs) && cachedAgeMs < 30_000) {
        ctx.state.quota = { ...(ctx.state.quota ?? {}), before: cached };
        this.store.saveRunState(ctx.state);
        return;
      }
      const fetchPromise = this.quotaCache
        ? this.quotaCache.get(false)
        : fetchLiveQuota({ agyCommand: ctx.options.agyCommand });
      ctx.pendingQuotaBefore = fetchPromise
        .then((snap) => {
          if (!snap) return;
          ctx.state.quota = { ...(ctx.state.quota ?? {}), before: snap };
          this.store.saveRunState(ctx.state);
        })
        .finally(() => {
          ctx.pendingQuotaBefore = undefined;
        });
      return;
    }

    if (ctx.state.quota?.after || ctx.pendingQuotaAfter) return;
    const fetchPromise = this.quotaCache
      ? this.quotaCache.get(true)
      : fetchLiveQuota({ agyCommand: ctx.options.agyCommand });
    ctx.pendingQuotaAfter = fetchPromise
      .then((snap) => {
        if (!snap) return;
        ctx.state.quota = { ...(ctx.state.quota ?? {}), after: snap };
        this.store.saveRunState(ctx.state);
      })
      .finally(() => {
        ctx.pendingQuotaAfter = undefined;
      });
  }

  private finalizeRunStatus(state: MurderRunState): void {
    if (state.status === "CANCELLED") return;
    const statuses = state.crows.map((c) => c.status);
    if (statuses.every((s) => s === "COMPLETED")) {
      state.status = "COMPLETED";
    } else if (statuses.every((s) => s === "FAILED" || s === "CANCELLED")) {
      state.status = "FAILED";
    } else {
      state.status = "PARTIAL";
    }
  }
}

function assertUniqueTaskIds(contracts: CrowContract[], existingCrows: SessionState[] = []): void {
  const seen = new Set<string>(existingCrows.map((c) => c.taskId.trim().toLowerCase()));
  const duplicates: string[] = [];

  for (const contract of contracts) {
    const trimmed = contract.taskId.trim();
    if (!trimmed) {
      throw new Error("Every Crow contract must declare a non-empty `taskId`.");
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      duplicates.push(trimmed);
    } else {
      seen.add(key);
    }
  }

  if (duplicates.length > 0) {
    throw new Error(
      `Duplicate Crow taskId(s) detected: ${Array.from(new Set(duplicates)).join(", ")}. Every Crow in a run must have a unique taskId (use e.g. CROW-01-RETRY for retries).`,
    );
  }
}

function isTerminalRunStatus(status: MurderRunState["status"]): boolean {
  return (
    status === "COMPLETED" ||
    status === "PARTIAL" ||
    status === "FAILED" ||
    status === "CANCELLED"
  );
}

function isTerminalStatus(status: SessionState["status"]): boolean {
  return (
    status === "COMPLETED" ||
    status === "SKIPPED" ||
    status === "BLOCKED" ||
    status === "FAILED" ||
    status === "PARTIAL" ||
    status === "CANCELLED"
  );
}

function normalizeToolStatus(raw?: string): "pending" | "in_progress" | "completed" | "failed" {
  const s = (raw ?? "in_progress").toLowerCase();
  if (s === "completed" || s === "done" || s === "success") return "completed";
  if (s === "failed" || s === "error") return "failed";
  if (s === "pending") return "pending";
  return "in_progress";
}
