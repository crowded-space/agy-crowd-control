#!/usr/bin/env bun
import { execFileSync, execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AcpClient } from "../src/core/acp-client.js";
import { findAgyBinary } from "../src/core/env.js";
import { buildCrowPrompt, buildScoutPrompt } from "../src/core/hygiene.js";
import { MurderOrchestrator } from "../src/core/orchestrator.js";
import {
  DEFAULT_MURDER_PROFILE,
  type CrowContract,
  type ScoutSpec,
} from "../src/core/types.js";

interface BenchmarkConfig {
  name: string;
  repoDir: string;
  baseCommit?: string;
  resetBeforeArm?: boolean;
  profile: string;
  rawModelId?: string;
  rawThinkingLevel?: string;
  agent?: string;
  sandbox?: boolean;
  dangerouslySkipPermissions?: boolean;
  runsPerArm?: number;
  verifyCommand: string;
  armAOrchestratorModel?: string;
  scout: Omit<ScoutSpec, "workspaceDir" | "benchmarkSalt">;
  murder: CrowContract[];
}

interface QuotaSnapshot {
  geminiWeekly: number | null;
  gemini5h: number | null;
}

interface ArmRunMetrics {
  arm: "A" | "B" | "C";
  runIndex: number;
  salt: string;
  turn1CacheHitPct: number | null;
  totalUncachedInputTokens: number;
  totalCacheReadTokens: number;
  totalOutputTokens: number;
  remainingFractionBefore: number | null;
  remainingFractionAfter: number | null;
  remainingFractionDelta: number | null;
  gemini5hDelta: number | null;
  wallClockSec: number;
  testPass: boolean;
  notes?: string;
}

function captureQuotaSnapshot(agyBin: string): QuotaSnapshot {
  try {
    const out = execFileSync(agyBin, ["-p", "/usage", "--output-format", "json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 15_000,
    });
    const parsed = JSON.parse(out) as {
      command?: {
        data?: {
          groups?: Array<{
            name?: string;
            buckets?: Array<{ id?: string; window?: string; remaining_fraction?: number }>;
          }>;
        };
      };
    };
    const groups = parsed.command?.data?.groups ?? [];
    const geminiGroup = groups.find((g) => (g.name ?? "").toLowerCase().includes("gemini")) ?? groups[0];
    const buckets = geminiGroup?.buckets ?? [];
    const weekly = buckets.find((b) => b.id === "gemini-weekly" || b.window === "weekly")?.remaining_fraction ?? null;
    const fiveH = buckets.find((b) => b.id === "gemini-5h" || b.window === "5h")?.remaining_fraction ?? null;
    return {
      geminiWeekly: typeof weekly === "number" ? weekly : null,
      gemini5h: typeof fiveH === "number" ? fiveH : null,
    };
  } catch {
    return { geminiWeekly: null, gemini5h: null };
  }
}

function resetGitRepo(repoDir: string, baseCommit?: string): void {
  if (baseCommit) {
    execFileSync("git", ["reset", "--hard", baseCommit], { cwd: repoDir, stdio: "inherit" });
  } else {
    execFileSync("git", ["reset", "--hard", "HEAD"], { cwd: repoDir, stdio: "inherit" });
  }
  execFileSync("git", ["clean", "-fd"], { cwd: repoDir, stdio: "inherit" });
}

function runVerify(repoDir: string, cmd: string): boolean {
  try {
    execSync(cmd, { cwd: repoDir, stdio: "pipe", timeout: 120_000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Arm B (Control — Cold Crows): N independent unforked `session/new` Crows on the exact same model/profile.
 */
async function runArmB(
  cfg: BenchmarkConfig,
  agyBin: string,
  runIndex: number,
): Promise<ArmRunMetrics> {
  const salt = `arm-b-${String(runIndex).padStart(2, "0")}-${Date.now()}`;
  if (cfg.resetBeforeArm) resetGitRepo(cfg.repoDir, cfg.baseCommit);

  const beforeQuota = captureQuotaSnapshot(agyBin);
  const t0 = Date.now();

  const acpArgs = ["acp"];
  if (cfg.sandbox) acpArgs.push("--sandbox");
  if (cfg.dangerouslySkipPermissions) acpArgs.push("--dangerously-skip-permissions");
  if (cfg.agent) acpArgs.push("--agent", cfg.agent);

  const perCrowTurn1Hits: number[] = [];
  let totalInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;

  const client = new AcpClient({
    command: agyBin,
    args: acpArgs,
    cwd: cfg.repoDir,
    permissionPolicy: "auto_allow",
  });

  await client.start();
  try {
    const sharedScoutContext = buildScoutPrompt({
      ...cfg.scout,
      workspaceDir: cfg.repoDir,
      benchmarkSalt: salt,
    });

    await Promise.all(
      cfg.murder.map(async (contract) => {
        const session = await client.newSession(cfg.repoDir);
        await client.applyProfile(session, {
          profile: cfg.profile,
          rawModelId: cfg.rawModelId,
          rawThinkingLevel: cfg.rawThinkingLevel,
        });
        const coldPrompt = `${sharedScoutContext}\n\n---\n\n${buildCrowPrompt(contract)}`;
        const res = await client.prompt(session.sessionId, coldPrompt, 240_000);
        if (res.usage) {
          totalInput += res.usage.inputTokens;
          totalCacheRead += res.usage.cacheReadTokens;
          totalOutput += res.usage.outputTokens;
          const denom = res.usage.inputTokens + res.usage.cacheReadTokens;
          if (denom > 0) {
            perCrowTurn1Hits.push((res.usage.cacheReadTokens / denom) * 100);
          }
        }
      }),
    );
  } finally {
    await client.close();
  }

  const testPass = runVerify(cfg.repoDir, cfg.verifyCommand);
  const wallClockSec = Number(((Date.now() - t0) / 1000).toFixed(2));
  const afterQuota = captureQuotaSnapshot(agyBin);

  return {
    arm: "B",
    runIndex,
    salt,
    turn1CacheHitPct:
      perCrowTurn1Hits.length > 0
        ? Number((perCrowTurn1Hits.reduce((a, b) => a + b, 0) / perCrowTurn1Hits.length).toFixed(1))
        : null,
    totalUncachedInputTokens: totalInput,
    totalCacheReadTokens: totalCacheRead,
    totalOutputTokens: totalOutput,
    remainingFractionBefore: beforeQuota.geminiWeekly,
    remainingFractionAfter: afterQuota.geminiWeekly,
    remainingFractionDelta:
      beforeQuota.geminiWeekly !== null && afterQuota.geminiWeekly !== null
        ? Number((beforeQuota.geminiWeekly - afterQuota.geminiWeekly).toFixed(6))
        : null,
    gemini5hDelta:
      beforeQuota.gemini5h !== null && afterQuota.gemini5h !== null
        ? Number((beforeQuota.gemini5h - afterQuota.gemini5h).toFixed(6))
        : null,
    wallClockSec,
    testPass,
  };
}

/**
 * Arm C (Treatment — Crowd-Control Murder): Scout (`session/new`) -> N x `session/fork` -> parallel Crows.
 */
async function runArmC(
  cfg: BenchmarkConfig,
  agyBin: string,
  runIndex: number,
): Promise<ArmRunMetrics> {
  const salt = `arm-c-${String(runIndex).padStart(2, "0")}-${Date.now()}`;
  if (cfg.resetBeforeArm) resetGitRepo(cfg.repoDir, cfg.baseCommit);

  const beforeQuota = captureQuotaSnapshot(agyBin);
  const t0 = Date.now();

  const orchestrator = new MurderOrchestrator();
  const state = await orchestrator.runManifest({
    profile: cfg.profile || DEFAULT_MURDER_PROFILE,
    rawModelId: cfg.rawModelId,
    rawThinkingLevel: cfg.rawThinkingLevel,
    scout: {
      ...cfg.scout,
      workspaceDir: cfg.repoDir,
      benchmarkSalt: salt,
    },
    murder: cfg.murder,
    options: {
      agyCommand: agyBin,
      sandbox: cfg.sandbox,
      dangerouslySkipPermissions: cfg.dangerouslySkipPermissions,
      agent: cfg.agent,
      mirrorToWorkspace: false,
    },
  });

  const testPass = runVerify(cfg.repoDir, cfg.verifyCommand);
  const wallClockSec = Number(((Date.now() - t0) / 1000).toFixed(2));
  const afterQuota = captureQuotaSnapshot(agyBin);

  const hits = state.crows
    .map((c) => c.telemetry.turn1CacheHitPct)
    .filter((v): v is number => typeof v === "number");

  const totalInput =
    state.scout.telemetry.totalInputTokens +
    state.crows.reduce((sum, c) => sum + c.telemetry.totalInputTokens, 0);
  const totalCacheRead =
    state.scout.telemetry.totalCacheReadTokens +
    state.crows.reduce((sum, c) => sum + c.telemetry.totalCacheReadTokens, 0);
  const totalOutput =
    state.scout.telemetry.totalOutputTokens +
    state.crows.reduce((sum, c) => sum + c.telemetry.totalOutputTokens, 0);

  return {
    arm: "C",
    runIndex,
    salt,
    turn1CacheHitPct:
      hits.length > 0 ? Number((hits.reduce((a, b) => a + b, 0) / hits.length).toFixed(1)) : null,
    totalUncachedInputTokens: totalInput,
    totalCacheReadTokens: totalCacheRead,
    totalOutputTokens: totalOutput,
    remainingFractionBefore: beforeQuota.geminiWeekly,
    remainingFractionAfter: afterQuota.geminiWeekly,
    remainingFractionDelta:
      beforeQuota.geminiWeekly !== null && afterQuota.geminiWeekly !== null
        ? Number((beforeQuota.geminiWeekly - afterQuota.geminiWeekly).toFixed(6))
        : null,
    gemini5hDelta:
      beforeQuota.gemini5h !== null && afterQuota.gemini5h !== null
        ? Number((beforeQuota.gemini5h - afterQuota.gemini5h).toFixed(6))
        : null,
    wallClockSec,
    testPass,
  };
}

function renderMarkdownSummary(results: ArmRunMetrics[]): string {
  const byArm = (arm: "A" | "B" | "C") => results.filter((r) => r.arm === arm);
  const avg = (nums: Array<number | null>): string => {
    const valid = nums.filter((n): n is number => typeof n === "number");
    if (valid.length === 0) return "*TBD*";
    return (valid.reduce((a, b) => a + b, 0) / valid.length).toFixed(2);
  };

  const b = byArm("B");
  const c = byArm("C");

  return [
    "| Metric | Arm A (Native Orchestrator) | Arm B (Cold Crows) | Arm C (Crow`d`-Control Murder) |",
    "| :--- | :--- | :--- | :--- |",
    `| **Turn-1 Crow Cache Hit %** | *Manual / Headless* | ${avg(b.map((r) => r.turn1CacheHitPct))}% | **${avg(c.map((r) => r.turn1CacheHitPct))}%** |`,
    `| **Total Uncached Input Tokens** | *TBD* | ${avg(b.map((r) => r.totalUncachedInputTokens))} | ${avg(c.map((r) => r.totalUncachedInputTokens))} |`,
    `| **Exact \`remaining_fraction\` Delta** | *TBD* | ${avg(b.map((r) => r.remainingFractionDelta))} | ${avg(c.map((r) => r.remainingFractionDelta))} |`,
    `| **Wall-Clock Time (s)** | *TBD* | ${avg(b.map((r) => r.wallClockSec))}s | ${avg(c.map((r) => r.wallClockSec))}s |`,
    `| **Test Suite Pass** | *TBD* | ${b.filter((r) => r.testPass).length}/${b.length} | ${c.filter((r) => r.testPass).length}/${c.length} |`,
  ].join("\n");
}

async function main(): Promise<void> {
  const configPath = process.argv[2];
  if (!configPath) {
    console.log("Usage: bun run benchmarks/run-benchmark.ts <benchmark-config.json>");
    process.exit(1);
  }

  const resolved = path.resolve(configPath);
  if (!existsSync(resolved)) {
    console.error(`Config not found: ${resolved}`);
    process.exit(1);
  }

  const cfg = JSON.parse(readFileSync(resolved, "utf8")) as BenchmarkConfig;
  const agyBin = findAgyBinary();
  if (!agyBin) {
    console.error("Antigravity CLI (`agy` v1.5.23+) is required to execute live benchmarks.");
    process.exit(1);
  }

  const runsPerArm = cfg.runsPerArm ?? 3;
  const results: ArmRunMetrics[] = [];

  for (let i = 1; i <= runsPerArm; i++) {
    console.log(`\n=== Run ${i}/${runsPerArm} — Arm B (Cold Crows) ===`);
    results.push(await runArmB(cfg, agyBin, i));

    console.log(`\n=== Run ${i}/${runsPerArm} — Arm C (Crowd-Control Murder) ===`);
    results.push(await runArmC(cfg, agyBin, i));
  }

  const outDir = path.join(path.dirname(resolved), "results");
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const jsonOut = path.join(outDir, `${cfg.name}-${stamp}.local.json`);
  writeFileSync(jsonOut, JSON.stringify({ config: cfg.name, results }, null, 2), "utf8");

  console.log("\n=== Benchmark Summary ===\n");
  console.log(renderMarkdownSummary(results));
  console.log(`\nSaved raw metrics to ${jsonOut}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
