import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { isWindowsShellShim } from "./env.js";
import { parseProfileSpec } from "./hygiene.js";
import type { ProfileSpec } from "./types.js";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface AcpConfigOptionValue {
  value: string;
  name?: string;
  description?: string;
}

export interface AcpConfigOption {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: AcpConfigOptionValue[];
}

export interface AcpModelEntry {
  modelId: string;
  name?: string;
  description?: string;
}

export interface AcpSessionInfo {
  sessionId: string;
  configOptions?: AcpConfigOption[];
  models?: {
    currentModelId?: string;
    availableModels?: AcpModelEntry[];
  };
  modes?: {
    currentModeId?: string;
    availableModes?: Array<{ id: string; name?: string }>;
  };
}

export interface AcpUsageSnapshot {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  thoughtTokens?: number;
}

export interface AcpContextWindowSnapshot {
  used: number;
  size: number;
}

export interface AcpSessionUpdateEvent {
  sessionId: string;
  updateType: string;
  raw: Record<string, unknown>;
  textDelta?: string;
  thoughtDelta?: string;
  toolCall?: {
    id: string;
    title?: string;
    kind?: string;
    status?: string;
    locations?: string[];
    summary?: string;
  };
  usage?: AcpUsageSnapshot;
  contextWindow?: AcpContextWindowSnapshot;
}

export interface AcpClientOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  /** Controls how `session/request_permission` requests from ACP are answered */
  permissionPolicy?: "auto_allow" | "deny_all" | ((params: Record<string, unknown>) => "allow" | "deny");
  onSessionUpdate?: (event: AcpSessionUpdateEvent) => void;
  onStderr?: (line: string) => void;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  method: string;
  timer?: ReturnType<typeof setTimeout>;
}

function extractUsage(obj: unknown): AcpUsageSnapshot | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  const record = obj as Record<string, unknown>;

  const candidates: Array<Record<string, unknown>> = [record];
  if (record.usage && typeof record.usage === "object") {
    candidates.unshift(record.usage as Record<string, unknown>);
  }
  if (record._meta && typeof record._meta === "object") {
    const meta = record._meta as Record<string, unknown>;
    if (meta.usage && typeof meta.usage === "object") {
      candidates.unshift(meta.usage as Record<string, unknown>);
    }
    candidates.push(meta);
  }

  for (const c of candidates) {
    const input =
      num(c.inputTokens) ??
      num(c.input_tokens) ??
      num(c.promptTokens) ??
      num(c.prompt_tokens);
    const cacheRead =
      num(c.cachedReadTokens) ??
      num(c.cacheReadTokens) ??
      num(c.cache_read_tokens) ??
      num(c.cachedInputTokens) ??
      num(c.cached_content_token_count) ??
      0;
    const cacheWrite =
      num(c.cachedWriteTokens) ??
      num(c.cacheWriteTokens) ??
      num(c.cache_write_tokens) ??
      0;
    const output =
      num(c.outputTokens) ??
      num(c.output_tokens) ??
      num(c.completionTokens) ??
      num(c.completion_tokens) ??
      0;
    const thought =
      num(c.thoughtTokens) ??
      num(c.thought_tokens) ??
      num(c.thinkingTokens) ??
      num(c.thinking_tokens);

    if (input !== undefined || cacheRead > 0 || output > 0) {
      return {
        inputTokens: input ?? 0,
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        outputTokens: output,
        thoughtTokens: thought,
      };
    }
  }

  return undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export function normalizeLocationPath(raw: string): string {
  // Real agy acp on Windows can emit "/C:/Users/...", "file:///c:/Users/...", or "c:\\Users\\..." across tool updates
  const withoutScheme = raw.trim().replace(/^file:\/\/\/?/i, "/");
  const stripped = withoutScheme.replace(/^\/([a-zA-Z]:[\\/])/, "$1");
  const slashed = stripped.replace(/\\/g, "/");
  return slashed.replace(/^([a-z]):\//, (_m, drive: string) => `${drive.toUpperCase()}:/`);
}

function extractLocations(rawLocations: unknown): string[] {
  if (!Array.isArray(rawLocations)) return [];
  const out: string[] = [];
  for (const loc of rawLocations) {
    if (typeof loc === "string") {
      out.push(normalizeLocationPath(loc));
    } else if (loc && typeof loc === "object") {
      const p = (loc as Record<string, unknown>).path ?? (loc as Record<string, unknown>).uri;
      if (typeof p === "string") out.push(normalizeLocationPath(p));
    }
  }
  return Array.from(new Set(out));
}

export class AcpClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number | string, PendingRpc>();
  private stderrLines: string[] = [];
  private closed = false;
  public agentCapabilities: Record<string, unknown> = {};
  public agentInfo: Record<string, unknown> = {};

  constructor(private readonly options: AcpClientOptions) {}

  async start(): Promise<void> {
    if (this.child) return;

    // Crucial recursion & cache-parity guard: mark every spawned agy acp process as a child
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...this.options.env,
      CROWD_CONTROL_CHILD: "1",
    };

    const child = spawn(this.options.command, this.options.args, {
      cwd: this.options.cwd,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
      shell: isWindowsShellShim(this.options.command),
      windowsHide: true,
    });
    this.child = child;

    // Prevent unhandled EPIPE error events if child terminates mid-write
    child.stdin.on("error", () => {
      // Handled via exit/error lifecycle listeners
    });

    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      this.handleStdoutLine(trimmed);
    });

    const errRl = createInterface({ input: child.stderr, crlfDelay: Infinity });
    errRl.on("line", (line) => {
      this.stderrLines.push(line);
      if (this.stderrLines.length > 200) this.stderrLines.shift();
      this.options.onStderr?.(line);
    });

    child.on("error", (err) => {
      this.rejectAllPending(new Error(`ACP process error: ${err.message}`));
    });

    child.on("exit", (code, signal) => {
      this.closed = true;
      const tail = this.stderrLines.slice(-6).join(" | ");
      this.rejectAllPending(
        new Error(
          `ACP process exited unexpectedly (code=${code}, signal=${signal})${tail ? `: ${tail}` : ""}`,
        ),
      );
    });

    const initResult = (await this.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: {
          name: "crowd-control",
          version: "0.1.0",
        },
      },
      25_000,
    )) as Record<string, unknown>;

    this.agentCapabilities =
      (initResult?.agentCapabilities as Record<string, unknown>) ?? {};
    this.agentInfo = (initResult?.agentInfo as Record<string, unknown>) ?? {};
  }

  async newSession(cwd: string): Promise<AcpSessionInfo> {
    const res = (await this.request(
      "session/new",
      {
        cwd,
        mcpServers: [],
      },
      30_000,
    )) as AcpSessionInfo;
    return res;
  }

  async forkSession(sessionId: string, cwd: string): Promise<AcpSessionInfo> {
    const res = (await this.request(
      "session/fork",
      {
        sessionId,
        cwd,
        mcpServers: [],
      },
      30_000,
    )) as AcpSessionInfo;
    return res;
  }

  /**
   * Resolves a user profile like "Hydrogen;High" / "Hydrogen;Medium" / "Hydrogen;xHigh"
   * against the live ACP session's advertised configOptions / models, and locks it in.
   * Supports both combined model+effort slugs (e.g. `gemini-4-hydrogen-high`) and split
   * model + thinking_level configs. Fails fast instead of silently falling back to an
   * unrelated default model.
   */
  async applyProfile(
    session: AcpSessionInfo,
    profileSpec: ProfileSpec,
  ): Promise<{ resolvedModelId?: string; resolvedThinkingLevel?: string; warning?: string }> {
    const parsed = parseProfileSpec(profileSpec.profile);
    let resolvedModelId = session.models?.currentModelId;
    let resolvedThinkingLevel: string | undefined;
    let warning: string | undefined;

    let configOptions = session.configOptions ?? [];

    // 1. Resolve Model via configOptions (ACP v1 preferred) or legacy models.availableModels
    const modelConfig = configOptions.find(
      (opt) =>
        opt.category === "model" ||
        opt.id.toLowerCase() === "model" ||
        (opt.name ?? "").toLowerCase() === "model",
    );

    const isXHighRequest = parsed.thinkingAliases.some((a) =>
      ["xhigh", "extra", "extra_high"].includes(a.toLowerCase()),
    );

    const buildCombinedQueries = (aliases: string[]): string[] =>
      aliases.flatMap((alias) => {
        const a = alias.toLowerCase();
        return [
          `gemini-4-${parsed.modelQuery}-${a}`,
          `${parsed.modelQuery}-${a}`,
          `${parsed.modelQuery} (${a})`,
        ];
      });

    const combinedModelQueries = buildCombinedQueries(parsed.thinkingAliases);
    const effortSuffixRe = /(?:^|[-_\s(])(low|medium|high|xhigh|extra|extra_high)(?:\)|$)/i;

    const pickModelOption = <T extends { value: string; name?: string }>(
      options: T[],
      matchFn: (opts: T[], queries: string[]) => T | undefined,
    ): T | undefined => {
      if (profileSpec.rawModelId) {
        return matchFn(options, [profileSpec.rawModelId]);
      }

      // (a) Try exact/combined model+effort slug first (e.g. `gemini-4-hydrogen-high`)
      const combined = matchFn(options, combinedModelQueries);
      if (combined) return combined;

      // (b) Prefer a bare/split model option (no effort suffix) so thinking_level handles effort
      const bareCandidates = options.filter((o) => !effortSuffixRe.test(o.value));
      const bareMatch = matchFn(bareCandidates, [parsed.modelQuery]);
      if (bareMatch) return bareMatch;

      // (c) On combined-slug servers where xHigh is not advertised, downgrade cleanly to High
      //     (never silently match the first medium option!) and emit a Law #1 warning.
      if (isXHighRequest) {
        const highFallback = matchFn(options, buildCombinedQueries(["high"]));
        if (highFallback) {
          warning = `Requested profile \`${profileSpec.profile}\` has no xHigh slug advertised; resolved to \`${highFallback.value}\`.`;
          return highFallback;
        }
      }

      // (d) Only match bare substring if NO effort suffix was explicitly requested
      if (!profileSpec.profile.includes(";")) {
        return matchFn(options, [parsed.modelQuery]);
      }

      return undefined;
    };

    if (modelConfig && modelConfig.options && modelConfig.options.length > 0) {
      const target = pickModelOption(modelConfig.options, (opts, qs) => this.matchOption(opts, qs));
      if (!target) {
        const advertised = modelConfig.options.map((o) => o.value).join(", ");
        throw new Error(
          `Requested profile \`${profileSpec.profile}\`${profileSpec.rawModelId ? ` (rawModelId=${profileSpec.rawModelId})` : ""} did not match any advertised ACP model. Available: ${advertised}`,
        );
      }
      if (modelConfig.currentValue !== target.value) {
        const setRes = (await this.request(
          "session/set_config_option",
          {
            sessionId: session.sessionId,
            configId: modelConfig.id,
            value: target.value,
          },
          15_000,
        )) as { configOptions?: AcpConfigOption[] } | undefined;
        // Refresh configOptions from server response because switching models can reset thought_level!
        if (Array.isArray(setRes?.configOptions)) {
          configOptions = setRes.configOptions;
        }
      }
      resolvedModelId = target.value;
    } else if (session.models?.availableModels?.length) {
      const adapted = session.models.availableModels.map((m) => ({
        value: m.modelId,
        name: m.name,
        raw: m,
      }));
      const target = pickModelOption(adapted, (opts, qs) => this.matchOption(opts, qs))?.raw;
      if (!target) {
        const advertised = session.models.availableModels.map((m) => m.modelId).join(", ");
        throw new Error(
          `Requested profile \`${profileSpec.profile}\`${profileSpec.rawModelId ? ` (rawModelId=${profileSpec.rawModelId})` : ""} did not match any advertised ACP model. Available: ${advertised}`,
        );
      }
      if (session.models.currentModelId !== target.modelId) {
        await this.request(
          "session/set_model",
          {
            sessionId: session.sessionId,
            modelId: target.modelId,
          },
          15_000,
        );
      }
      resolvedModelId = target.modelId;
    }

    // 2. Resolve Thinking Level / Effort via refreshed configOptions
    const thinkingConfig = configOptions.find(
      (opt) =>
        opt.category === "thought_level" ||
        opt.category === "thinking_level" ||
        /think|thought|effort|reason/i.test(opt.id) ||
        /think|effort/i.test(opt.name ?? ""),
    );

    if (thinkingConfig && thinkingConfig.options && thinkingConfig.options.length > 0) {
      const candidates = profileSpec.rawThinkingLevel
        ? [profileSpec.rawThinkingLevel]
        : parsed.thinkingAliases;
      let target = this.matchOption(thinkingConfig.options, candidates);
      if (!target && !profileSpec.rawThinkingLevel && isXHighRequest) {
        target = this.matchOption(thinkingConfig.options, ["high", "High"]);
        if (target) {
          warning = `Requested profile \`${profileSpec.profile}\` has no xHigh thinking level; resolved to \`${target.value}\`.`;
        }
      }
      if (!target) {
        const advertised = thinkingConfig.options.map((o) => o.value).join(", ");
        throw new Error(
          `Requested thinking level for \`${profileSpec.profile}\` did not match any advertised ACP option. Available: ${advertised}`,
        );
      }
      if (thinkingConfig.currentValue !== target.value) {
        await this.request(
          "session/set_config_option",
          {
            sessionId: session.sessionId,
            configId: thinkingConfig.id,
            value: target.value,
          },
          15_000,
        );
      }
      resolvedThinkingLevel = target.value;
    } else if (profileSpec.rawThinkingLevel) {
      resolvedThinkingLevel = profileSpec.rawThinkingLevel;
    }

    return { resolvedModelId, resolvedThinkingLevel, ...(warning ? { warning } : {}) };
  }

  async prompt(
    sessionId: string,
    text: string,
    timeoutMs = 0,
  ): Promise<{ stopReason?: string; usage?: AcpUsageSnapshot; raw: Record<string, unknown> }> {
    const res = (await this.request(
      "session/prompt",
      {
        sessionId,
        prompt: [{ type: "text", text }],
      },
      timeoutMs,
    )) as Record<string, unknown>;

    return {
      stopReason: typeof res?.stopReason === "string" ? res.stopReason : undefined,
      usage: extractUsage(res),
      raw: res ?? {},
    };
  }

  cancel(sessionId: string): void {
    this.notify("session/cancel", { sessionId });
  }

  async closeSession(sessionId: string): Promise<void> {
    if (this.closed) return;
    try {
      await this.request("session/close", { sessionId }, 5_000);
    } catch {
      // Some ACP versions don't implement session/close; safe to ignore during teardown.
    }
  }

  async close(): Promise<void> {
    if (!this.child) return;
    const child = this.child;
    this.child = null;
    this.closed = true;
    this.rejectAllPending(new Error("ACP client closed"));

    const waitExit =
      child.exitCode !== null || child.signalCode !== null
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 2000);
            child.once("exit", () => {
              clearTimeout(t);
              resolve();
            });
          });

    try {
      child.stdin.end();
    } catch {
      // ignore
    }
    try {
      child.kill();
    } catch {
      // ignore
    }

    if (process.platform === "win32" && child.pid && child.exitCode === null && child.signalCode === null) {
      const killTreeTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null && child.pid) {
          execFile(
            "taskkill",
            ["/PID", String(child.pid), "/T", "/F"],
            { windowsHide: true, timeout: 4000 },
            () => {
              // ignore cleanup errors if already exited
            },
          );
        }
      }, 300);
      killTreeTimer.unref?.();
      child.once("exit", () => clearTimeout(killTreeTimer));
    }

    await waitExit;
  }

  private matchOption<T extends { value: string; name?: string }>(
    options: T[],
    queries: string[],
  ): T | undefined {
    const loweredQueries = queries.map((q) => q.toLowerCase());
    // Exact value or name match first
    for (const q of loweredQueries) {
      const exact = options.find(
        (o) => o.value.toLowerCase() === q || (o.name ?? "").toLowerCase() === q,
      );
      if (exact) return exact;
    }
    // Substring match (e.g. "hydrogen" matches "gemini-4-hydrogen" or "Gemini 4 Hydrogen")
    for (const q of loweredQueries) {
      const partial = options.find(
        (o) =>
          o.value.toLowerCase().includes(q) ||
          (o.name ?? "").toLowerCase().includes(q),
      );
      if (partial) return partial;
    }
    return undefined;
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<unknown> {
    if (!this.child || this.closed) {
      return Promise.reject(new Error(`Cannot call ${method}: ACP client is not running.`));
    }

    const id = this.nextId++;
    const payload: JsonRpcRequest = { jsonrpc: "2.0", id, method, params };

    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs > 0 && Number.isFinite(timeoutMs)
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(new Error(`ACP RPC timed out after ${timeoutMs}ms: ${method}`));
            }, timeoutMs)
          : undefined;

      this.pending.set(id, { resolve, reject, method, timer });
      this.writeLine(payload);
    });
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (!this.child || this.closed) return;
    const payload: JsonRpcNotification = { jsonrpc: "2.0", method, params };
    this.writeLine(payload);
  }

  private writeLine(payload: unknown): void {
    if (!this.child || this.closed || this.child.stdin.destroyed || !this.child.stdin.writable) return;
    try {
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // Child exited mid-write; pending requests will reject via exit handler
    }
  }

  private handleStdoutLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    // Response to our outgoing request
    if ("id" in msg && !("method" in msg)) {
      const id = msg.id as number | string;
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);

      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as { code?: number; message?: string };
        entry.reject(
          new Error(
            `ACP error in ${entry.method} (code=${errObj.code ?? "?"}): ${errObj.message ?? "Unknown error"}`,
          ),
        );
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Incoming server -> client request (e.g. session/request_permission)
    if ("id" in msg && typeof msg.method === "string") {
      this.handleServerRequest(
        msg.id as number | string,
        msg.method,
        (msg.params as Record<string, unknown>) ?? {},
      );
      return;
    }

    // Incoming notification (e.g. session/update)
    if (typeof msg.method === "string") {
      this.handleNotification(msg.method, (msg.params as Record<string, unknown>) ?? {});
    }
  }

  private handleServerRequest(
    id: number | string,
    method: string,
    params: Record<string, unknown>,
  ): void {
    if (method === "session/request_permission") {
      const policy = this.options.permissionPolicy ?? "auto_allow";
      const decision =
        typeof policy === "function"
          ? policy(params)
          : policy === "deny_all"
            ? "deny"
            : "allow";

      const options = Array.isArray(params.options)
        ? (params.options as Array<Record<string, unknown>>)
        : [];

      const picked =
        decision === "allow"
          ? options.find((o) => String(o.kind ?? "").startsWith("allow")) ?? options[0]
          : options.find((o) => String(o.kind ?? "").startsWith("reject")) ??
            options.find((o) => String(o.kind ?? "").includes("deny"));

      const result = picked?.optionId
        ? { outcome: { outcome: "selected", optionId: picked.optionId } }
        : { outcome: { outcome: "cancelled" } };

      this.writeLine({ jsonrpc: "2.0", id, result });
      return;
    }

    this.writeLine({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not implemented by Crowd-Control client: ${method}` },
    });
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    if (method !== "session/update") return;
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const update = (params.update as Record<string, unknown>) ?? params;
    const updateType =
      typeof update.sessionUpdate === "string"
        ? update.sessionUpdate
        : typeof update.type === "string"
          ? update.type
          : "unknown";

    const evt: AcpSessionUpdateEvent = {
      sessionId,
      updateType,
      raw: update,
    };

    const content = update.content as Record<string, unknown> | undefined;
    if (updateType === "agent_message_chunk") {
      if (content && typeof content.text === "string") {
        evt.textDelta = content.text;
      } else if (typeof update.text === "string") {
        evt.textDelta = update.text;
      }
    } else if (updateType === "agent_thought_chunk") {
      if (content && typeof content.text === "string") {
        evt.thoughtDelta = content.text;
      } else if (typeof update.text === "string") {
        evt.thoughtDelta = update.text;
      }
    } else if (updateType === "tool_call" || updateType === "tool_call_update") {
      const tcId = String(update.toolCallId ?? update.id ?? `tc-${Date.now()}`);
      evt.toolCall = {
        id: tcId,
        title: typeof update.title === "string" ? update.title : undefined,
        kind: typeof update.kind === "string" ? update.kind : undefined,
        status: typeof update.status === "string" ? update.status : undefined,
        locations: extractLocations(update.locations),
        summary:
          typeof update.rawOutput === "string"
            ? update.rawOutput.slice(0, 200)
            : undefined,
      };
    }

    const usage = extractUsage(update);
    if (usage) {
      evt.usage = usage;
    }

    if (
      updateType === "usage_update" &&
      typeof update.used === "number" &&
      typeof update.size === "number"
    ) {
      evt.contextWindow = { used: update.used, size: update.size };
    }

    this.options.onSessionUpdate?.(evt);
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }
}
