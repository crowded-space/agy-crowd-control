#!/usr/bin/env bun
/**
 * Reproducible 5-Turn Fork-Cache Probe (`benchmarks/probe-fork-cache.ts`)
 *
 * Uses official, unmodified `agy acp` JSON-RPC methods only:
 *   1. S1 Turn 1 (cold `session/new`)
 *   2. S1 Turn 2 (same session — establishes intra-session KV hit baseline)
 *   3. F1 Turn 1 (`session/fork` from S1 — measures cross-fork Turn-1 KV hit)
 *   4. F1 Turn 2 (same forked session — proves F1 caches once its own sessionId warms)
 *   5. S1 Turn 3 (original session — proves S1 stayed warm independently)
 *
 * Usage:
 *   bun run probe:fork-cache [--profile "Hydrogen;Low"] [--json]
 *   bun run benchmarks/probe-fork-cache.ts --agy <path> --agy-args "run tests/mock-acp-server.ts"
 */
import { AcpClient } from "../src/core/acp-client.js";
import { findAgyBinary, getInstallCommand } from "../src/core/env.js";

export interface ProbeTurnResult {
  step: number;
  label: string;
  sessionRole: "S1" | "F1";
  inputTokens: number;
  cachedReadTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  cacheHitPct: number;
}

export interface ForkCacheProbeReport {
  timestamp: string;
  profile: string;
  resolvedModelId?: string;
  resolvedThinkingLevel?: string;
  agentInfo: Record<string, unknown>;
  turns: ProbeTurnResult[];
  diagnosis: {
    sameSessionHitPct: number;
    forkTurn1HitPct: number;
    forkTurn2HitPct: number;
    origSessionStillWarmPct: number;
    crossForkCacheWorking: boolean;
  };
}

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

function calcHitPct(inputTokens: number, cachedReadTokens: number): number {
  const total = inputTokens + cachedReadTokens;
  if (total <= 0) return 0;
  return Number(((cachedReadTokens / total) * 100).toFixed(1));
}

export async function runForkCacheProbe(opts: {
  cwd?: string;
  profile?: string;
  agyCommand?: string;
  agyArgs?: string[];
} = {}): Promise<ForkCacheProbeReport> {
  const cwd = opts.cwd ?? process.cwd();
  const profile = opts.profile ?? "Hydrogen;Low";
  const agyCommand = opts.agyCommand ?? findAgyBinary();

  if (!agyCommand) {
    throw new Error(
      `Antigravity CLI (\`agy\` v1.5.23+) was not found. Install with:\n  ${getInstallCommand()}`,
    );
  }

  const agyArgs = opts.agyArgs ?? ["acp"];
  const client = new AcpClient({
    command: agyCommand,
    args: agyArgs,
    cwd,
    permissionPolicy: "auto_allow",
  });

  await client.start();
  const turns: ProbeTurnResult[] = [];
  let sid1: string | undefined;
  let fid1: string | undefined;

  try {
    const s1 = await client.newSession(cwd);
    sid1 = s1.sessionId;
    const resolved = await client.applyProfile(s1, { profile });

    const runTurn = async (
      step: number,
      label: string,
      sessionRole: "S1" | "F1",
      sessionId: string,
      word: string,
    ): Promise<ProbeTurnResult> => {
      const res = await client.prompt(
        sessionId,
        `Reply with ONLY the word ${word}. Do not call any tools.`,
        60_000,
      );
      const u = res.usage ?? {
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        thoughtTokens: 0,
      };
      const row: ProbeTurnResult = {
        step,
        label,
        sessionRole,
        inputTokens: u.inputTokens,
        cachedReadTokens: u.cacheReadTokens,
        outputTokens: u.outputTokens,
        thoughtTokens: u.thoughtTokens ?? 0,
        cacheHitPct: calcHitPct(u.inputTokens, u.cacheReadTokens),
      };
      turns.push(row);
      return row;
    };

    await runTurn(1, "S1 Turn 1 (cold)", "S1", sid1, "ALPHA");
    const s1t2 = await runTurn(2, "S1 Turn 2 (same sess)", "S1", sid1, "BETA");

    const f1 = await client.forkSession(sid1, cwd);
    fid1 = f1.sessionId;
    await client.applyProfile(f1, {
      profile,
      rawModelId: resolved.resolvedModelId,
      rawThinkingLevel: resolved.resolvedThinkingLevel,
    });

    const f1t1 = await runTurn(3, "F1 Turn 1 (forked)", "F1", fid1, "GAMMA");
    const f1t2 = await runTurn(4, "F1 Turn 2 (same fork)", "F1", fid1, "DELTA");
    const s1t3 = await runTurn(5, "S1 Turn 3 (orig sess)", "S1", sid1, "EPSILON");

    return {
      timestamp: new Date().toISOString(),
      profile,
      resolvedModelId: resolved.resolvedModelId,
      resolvedThinkingLevel: resolved.resolvedThinkingLevel,
      agentInfo: client.agentInfo,
      turns,
      diagnosis: {
        sameSessionHitPct: s1t2.cacheHitPct,
        forkTurn1HitPct: f1t1.cacheHitPct,
        forkTurn2HitPct: f1t2.cacheHitPct,
        origSessionStillWarmPct: s1t3.cacheHitPct,
        crossForkCacheWorking: f1t1.cacheHitPct >= 50,
      },
    };
  } finally {
    if (fid1) await client.closeSession(fid1);
    if (sid1) await client.closeSession(sid1);
    await client.close();
  }
}

export function renderProbeMarkdown(report: ForkCacheProbeReport): string {
  const agentName = String(report.agentInfo?.name ?? "ACP Server");
  const agentVer = String(report.agentInfo?.version ?? "unknown");
  const lines = [
    `### Fork-Cache Probe Results (${agentName} v${agentVer} · \`${report.profile}\` → \`${report.resolvedModelId ?? "?"}/${report.resolvedThinkingLevel ?? "?"}\`)`,
    "",
    "| # | Turn | Session | Uncached `inputTokens` | `cachedReadTokens` | Cache Hit % | `outputTokens` |",
    "| :---: | :--- | :---: | :---: | :---: | :---: | :---: |",
    ...report.turns.map(
      (t) =>
        `| ${t.step} | ${t.label} | \`${t.sessionRole}\` | ${t.inputTokens.toLocaleString("en-US")} | ${t.cachedReadTokens.toLocaleString("en-US")} | **${t.cacheHitPct.toFixed(1)}%** | ${t.outputTokens} |`,
    ),
    "",
    `**Cross-fork Turn-1 KV cache sharing active:** ${report.diagnosis.crossForkCacheWorking ? "YES" : "NO (session-isolated cache miss on F1 Turn 1)"}`,
  ];
  return lines.join("\n");
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const jsonMode = args.includes("--json");
  const profile = getFlag(args, "--profile") ?? "Hydrogen;Low";
  const agyCommand = getFlag(args, "--agy");
  const agyArgsRaw = getFlag(args, "--agy-args");
  const agyArgs = agyArgsRaw ? agyArgsRaw.split(" ").filter(Boolean) : undefined;

  runForkCacheProbe({ profile, agyCommand, agyArgs })
    .then((report) => {
      if (jsonMode) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(renderProbeMarkdown(report));
      }
    })
    .catch((err) => {
      console.error(`[probe-fork-cache] Error: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
}
