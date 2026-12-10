#!/usr/bin/env bun
/**
 * Spec-faithful mock `agy acp` JSON-RPC 2.0 stdio server for automated testing.
 * Simulates initialize, session/new, session/set_config_option, session/fork,
 * session/prompt, session/update (thoughts, tool calls, chunks, usage),
 * session/request_permission, and session/cancel.
 */
import { createInterface } from "node:readline";

interface MockSession {
  id: string;
  cwd: string;
  model: string;
  thinkingLevel: string;
  warmedTokens: number;
  forkedFrom?: string;
  parentModel?: string;
  parentThinkingLevel?: string;
  cancelled: boolean;
}

const sessions = new Map<string, MockSession>();
let seq = 1;
let serverReqId = 10_000;
const pendingPermissionResolvers = new Map<number, (result: unknown) => void>();

function send(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendNotification(method: string, params: Record<string, unknown>): void {
  send({ jsonrpc: "2.0", method, params });
}

function requestPermission(params: Record<string, unknown>): Promise<unknown> {
  const id = serverReqId++;
  return new Promise((resolve) => {
    pendingPermissionResolvers.set(id, resolve);
    send({ jsonrpc: "2.0", id, method: "session/request_permission", params });
  });
}

const COMBINED_MODELS = process.argv.includes("--combined-models");

function buildConfigOptions(session: MockSession) {
  if (COMBINED_MODELS) {
    // Mirrors live `agy models` ordering where medium appears BEFORE high
    return [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: session.model,
        options: [
          { value: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)" },
          { value: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
          { value: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)" },
          { value: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
          { value: "gemini-4-hydrogen-low", name: "Gemini 4 Hydrogen (Low)" },
        ],
      },
    ];
  }

  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: session.model,
      options: [
        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
        { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
        { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
      ],
    },
    {
      id: "thinking_level",
      name: "Thinking level",
      category: "thought_level",
      type: "select",
      currentValue: session.thinkingLevel,
      options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
        { value: "xhigh", name: "Extra" },
      ],
    },
  ];
}

async function handlePrompt(id: number | string, params: Record<string, unknown>): Promise<void> {
  const sessionId = String(params.sessionId ?? "");
  const session = sessions.get(sessionId);
  if (!session) {
    send({ jsonrpc: "2.0", id, error: { code: -32001, message: `Unknown session: ${sessionId}` } });
    return;
  }

  const promptArr = Array.isArray(params.prompt) ? (params.prompt as Array<Record<string, unknown>>) : [];
  const promptText = promptArr.map((p) => String(p.text ?? "")).join("\n");
  const isScout = promptText.includes("# Crowd-Control Scout Briefing");
  const taskMatch = promptText.match(/Task ID:\s*`([^`]+)`/);
  const taskId = taskMatch?.[1] ?? (isScout ? "SCOUT" : "CROW");

  // Confirm CROWD_CONTROL_CHILD=1 was injected into child env
  const childGuardActive = process.env.CROWD_CONTROL_CHILD === "1";

  sendNotification("session/update", {
    sessionId,
    update: {
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: `Processing ${taskId} (child_guard=${childGuardActive})...` },
    },
  });

  if (isScout) {
    // Emit read tool call
    sendNotification("session/update", {
      sessionId,
      update: {
        sessionUpdate: "tool_call",
        toolCallId: `tc-${sessionId}-read`,
        title: "Read shared target files",
        kind: "read",
        status: "completed",
        locations: [{ path: "plan.md" }, { path: "src/shared.ts" }],
      },
    });

    // Test the adapter's Scout mutation permission guard: attempt a mock edit permission check
    const permRes = (await requestPermission({
      sessionId,
      toolCall: { toolCallId: `tc-${sessionId}-edit-probe`, title: "Probe edit", kind: "edit" },
      options: [
        { optionId: "allow_once", name: "Allow", kind: "allow_once" },
        { optionId: "reject_once", name: "Reject", kind: "reject_once" },
      ],
    })) as { outcome?: { optionId?: string } };

    const scoutEditBlocked = permRes?.outcome?.optionId === "reject_once";

    // Also probe Scout's shell-execute guard: must deny `kind: "execute"`
    const execPermRes = (await requestPermission({
      sessionId,
      toolCall: { toolCallId: `tc-${sessionId}-exec-probe`, title: "Probe shell exec", kind: "execute" },
      options: [
        { optionId: "allow_once", name: "Allow", kind: "allow_once" },
        { optionId: "reject_once", name: "Reject", kind: "reject_once" },
      ],
    })) as { outcome?: { optionId?: string } };

    const scoutExecBlocked = execPermRes?.outcome?.optionId === "reject_once";

    session.warmedTokens = 42_000;
    const usage = {
      inputTokens: 42_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 320,
    };

    const scoutReply = promptText.includes("BLOCKED_SCOUT_TEST")
      ? [
          "SCOUT_STATUS: BLOCKED",
          "FILES_LOADED:",
          "- NONE",
          "KEY_SYMBOLS_AND_CONVENTIONS:",
          "- NONE",
          "RISKS_OR_GAPS:",
          "- Critical spec file missing in workspace",
        ].join("\n")
      : [
          "SCOUT_STATUS: READY",
          "FILES_LOADED:",
          "- plan.md",
          "- src/shared.ts",
          "KEY_SYMBOLS_AND_CONVENTIONS:",
          `- child_guard=${childGuardActive}, scout_edit_blocked=${scoutEditBlocked}, scout_exec_blocked=${scoutExecBlocked}`,
          "RISKS_OR_GAPS:",
          "- NONE",
        ].join("\n");

    sendNotification("session/update", {
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: scoutReply },
      },
    });

    sendNotification("session/update", {
      sessionId,
      update: { sessionUpdate: "usage_update", usage },
    });

    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn", usage } });
    return;
  }

  // Forked Crow execution
  const ownedMatch = promptText.match(/Owned files \(exclusive write scope\):\s*`([^`]+)`/);
  const targetFile = ownedMatch?.[1] ?? `src/${taskId.toLowerCase()}.ts`;

  sendNotification("session/update", {
    sessionId,
    update: {
      sessionUpdate: "tool_call",
      toolCallId: `tc-${sessionId}-edit`,
      title: `Edit ${targetFile}`,
      kind: "edit",
      status: "in_progress",
      locations: [{ path: targetFile }],
    },
  });

  await new Promise((r) => setTimeout(r, 35));

  if (session.cancelled) {
    send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
    return;
  }

  sendNotification("session/update", {
    sessionId,
    update: {
      sessionUpdate: "tool_call_update",
      toolCallId: `tc-${sessionId}-edit`,
      title: `Edit ${targetFile}`,
      kind: "edit",
      status: "completed",
      locations: [{ path: targetFile }],
    },
  });

  // Simulate realistic Gemini 4 KV cache behavior:
  // If forked AND model+thinking match parent, hit 40,000 cached tokens + 2,200 uncached trailing window (~94.8%)
  const parityOk =
    Boolean(session.forkedFrom) &&
    session.model === session.parentModel &&
    session.thinkingLevel === session.parentThinkingLevel;

  const usage = parityOk
    ? {
        inputTokens: 2_200,
        cacheReadTokens: 40_000,
        cacheWriteTokens: 0,
        outputTokens: 410,
      }
    : {
        inputTokens: 42_200,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 410,
      };

  const crowReply = [
    `Completed ${taskId} on ${session.model} (${session.thinkingLevel}).`,
    "",
    "```text",
    "STATUS: COMPLETED",
    `TASK_ID: ${taskId}`,
    `RESULT: Updated ${targetFile} cleanly on ${session.model}/${session.thinkingLevel}.`,
    `ARTIFACTS: ${targetFile}`,
    "KEY_FINDINGS:",
    `- Reused warm Scout KV prefix (parity=${parityOk}, child_guard=${childGuardActive})`,
    "ASSUMPTIONS:",
    "- NONE",
    "RISKS_OR_GAPS:",
    "- NONE",
    "VERIFICATION: PASSED",
    `PROVENANCE: edited ${targetFile}`,
    "NEXT_ACTION: NONE",
    "```",
  ].join("\n");

  sendNotification("session/update", {
    sessionId,
    update: {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: crowReply },
    },
  });

  sendNotification("session/update", {
    sessionId,
    update: { sessionUpdate: "usage_update", usage },
  });

  send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn", usage } });
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return;
  }

  // Response to our server->client permission request
  if ("id" in msg && !("method" in msg)) {
    const resolver = pendingPermissionResolvers.get(Number(msg.id));
    if (resolver) {
      pendingPermissionResolvers.delete(Number(msg.id));
      resolver(msg.result);
    }
    return;
  }

  const method = String(msg.method ?? "");
  const id = msg.id as number | string | undefined;
  const params = (msg.params as Record<string, unknown>) ?? {};

  if (method === "initialize" && id !== undefined) {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "Mock Antigravity ACP Server", version: "1.5.25" },
        agentCapabilities: {
          sessionCapabilities: { fork: {}, list: {}, resume: {} },
        },
      },
    });
    return;
  }

  if (method === "session/new" && id !== undefined) {
    const sid = `mock-sess-${seq++}`;
    const session: MockSession = {
      id: sid,
      cwd: String(params.cwd ?? process.cwd()),
      model: "gemini-4-neon",
      thinkingLevel: "medium",
      warmedTokens: 0,
      cancelled: false,
    };
    sessions.set(sid, session);
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessionId: sid,
        configOptions: buildConfigOptions(session),
      },
    });
    return;
  }

  if (method === "session/set_config_option" && id !== undefined) {
    const sid = String(params.sessionId ?? "");
    const session = sessions.get(sid);
    if (!session) {
      send({ jsonrpc: "2.0", id, error: { code: -32001, message: "Unknown session" } });
      return;
    }
    const configId = String(params.configId ?? "");
    const value = String(params.value ?? "");
    if (configId === "model") session.model = value;
    if (configId === "thinking_level") session.thinkingLevel = value;
    send({
      jsonrpc: "2.0",
      id,
      result: { configOptions: buildConfigOptions(session) },
    });
    return;
  }

  if (method === "session/fork" && id !== undefined) {
    const parentId = String(params.sessionId ?? "");
    const parent = sessions.get(parentId);
    if (!parent) {
      send({ jsonrpc: "2.0", id, error: { code: -32001, message: "Parent session not found" } });
      return;
    }
    const sid = `mock-fork-${seq++}`;
    const forked: MockSession = {
      id: sid,
      cwd: String(params.cwd ?? parent.cwd),
      model: parent.model,
      thinkingLevel: parent.thinkingLevel,
      warmedTokens: parent.warmedTokens,
      forkedFrom: parent.id,
      parentModel: parent.model,
      parentThinkingLevel: parent.thinkingLevel,
      cancelled: false,
    };
    sessions.set(sid, forked);
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessionId: sid,
        configOptions: buildConfigOptions(forked),
      },
    });
    return;
  }

  if (method === "session/prompt" && id !== undefined) {
    void handlePrompt(id, params);
    return;
  }

  if (method === "session/cancel") {
    const sid = String(params.sessionId ?? "");
    const session = sessions.get(sid);
    if (session) session.cancelled = true;
    return;
  }

  if (method === "session/close" && id !== undefined) {
    sessions.delete(String(params.sessionId ?? ""));
    send({ jsonrpc: "2.0", id, result: {} });
    return;
  }

  if (id !== undefined) {
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown method: ${method}` } });
  }
});
