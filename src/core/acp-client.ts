import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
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

function normalizeLocationPath(raw: string): string {
  // Real agy acp on Windows can emit "/C:/Users/..." in tool_call_update vs "C:\\Users\\..." in tool_call
  const stripped = raw.replace(/^\/([a-zA-Z]:[\\/])/, "$1");
  return stripped.replace(/\\/g, "/");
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
      windowsHide: true,
    });
    this.child = child;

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

  supportsFork(): boolean {
    const sc = this.agentCapabilities.sessionCapabilities as Record<string, unknown> | undefined;
    if (sc && "fork" in sc && sc.fork !== false && sc.fork !== null) return true;
    if (this.agentCapabilities.fork === true) return true;
    // Many ACP servers advertise fork inside nested capabilities or support it when version >= 1.5.23
    return true;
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
   */
  async applyProfile(
    session: AcpSessionInfo,
    profileSpec: ProfileSpec,
  ): Promise<{ resolvedModelId?: string; resolvedThinkingLevel?: string }> {
    const parsed = parseProfileSpec(profileSpec.profile);
    let resolvedModelId = session.models?.currentModelId;
    let resolvedThinkingLevel: string | undefined;

    let configOptions = session.configOptions ?? [];

    // 1. Resolve Model via configOptions (ACP v1 preferred) or legacy models.availableModels
    const modelConfig = configOptions.find(
      (opt) =>
        opt.category === "model" ||
        opt.id.toLowerCase() === "model" ||
        (opt.name ?? "").toLowerCase() === "model",
    );

    if (modelConfig && modelConfig.options && modelConfig.options.length > 0) {
      const target = this.matchOption(
        modelConfig.options,
        profileSpec.rawModelId ? [profileSpec.rawModelId] : [parsed.modelQuery],
      );
      if (target) {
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
      } else {
        resolvedModelId = modelConfig.currentValue;
      }
    } else if (session.models?.availableModels?.length) {
      const target = this.matchModel(
        session.models.availableModels,
        profileSpec.rawModelId ?? parsed.modelQuery,
      );
      if (target) {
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
      const target = this.matchOption(thinkingConfig.options, candidates);
      if (target) {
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
      } else {
        resolvedThinkingLevel = thinkingConfig.currentValue;
      }
    } else if (profileSpec.rawThinkingLevel) {
      resolvedThinkingLevel = profileSpec.rawThinkingLevel;
    }

    return { resolvedModelId, resolvedThinkingLevel };
  }

  async prompt(
    sessionId: string,
    text: string,
    timeoutMs = 240_000,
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
    await waitExit;
  }

  private matchOption(
    options: AcpConfigOptionValue[],
    queries: string[],
  ): AcpConfigOptionValue | undefined {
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

  private matchModel(models: AcpModelEntry[], query: string): AcpModelEntry | undefined {
    const q = query.toLowerCase();
    return (
      models.find((m) => m.modelId.toLowerCase() === q || (m.name ?? "").toLowerCase() === q) ??
      models.find((m) => m.modelId.toLowerCase().includes(q) || (m.name ?? "").toLowerCase().includes(q))
    );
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
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ACP RPC timed out after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);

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
    if (!this.child || this.closed) return;
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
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
