#!/usr/bin/env bun
/**
 * 3-Arm Single-Shot Empirical Benchmark Runner (`benchmarks/run-3arm-benchmark.ts`)
 *
 * Compares:
 *   Arm 1 (`inline`) : Antigravity Native Inline Orchestrator (normal user prompt)
 *   Arm 2 (`poc`)    : Crowd-Control PoC (`/crowd-control` — Scout -> session/fork -> 3 parallel Crows)
 *   Arm 3 (`oc`)     : Original Concept (`/crowd-control-direct` — Master -> Plan -> 3 cold parallel Crows, NO Scout/Fork)
 *
 * Usage:
 *   bun run benchmark:3arm [--arms inline,poc,oc] [--runs 1] [--inline-model gemini-pro-orchestrator-neon] [--master-model gemini-4-neon-medium] [--crow-profile "Hydrogen;low"] [--keep-workspaces]
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { findAgyBinary } from "../src/core/env.js";
import type { MurderRunState } from "../src/core/types.js";
import {
  emulateArmCostUsd,
  fmtUsd,
  projectArm2StarCostUsd,
  type ArmEmulatedCostUsd,
} from "./pricing.js";
import {
  BENCHMARK_SUITES,
  buildSingleShotPrompt,
  type BenchmarkArmId,
  type BenchmarkSuiteId,
} from "./prompts.js";
import { gradeFixtureWorkspace, type GradeReport } from "./rubric/grade-fixture.js";
import { gradeGateWorkspace } from "./rubric/grade-gate.js";
import { gradeStreamWorkspace } from "./rubric/grade-stream.js";

interface QuotaSnapshot {
  geminiWeekly: number | null;
  gemini5h: number | null;
}

interface MainSessionTelemetry {
  conversationId?: string;
  status: string;
  durationSeconds: number;
  numTurns: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  exitCode: number | null;
  error?: string;
}

interface MurderTelemetrySummary {
  runCount: number;
  executionModes: string[];
  scoutInputTokens: number;
  scoutCacheReadTokens: number;
  scoutOutputTokens: number;
  scoutContextTokens: number;
  scoutDurationMs: number;
  crowCount: number;
  crowInputTokens: number;
  crowCacheReadTokens: number;
  crowOutputTokens: number;
  crowThoughtTokens: number;
  avgCrowTurn1CacheHitPct: number | null;
  crowToolCallsTotal: number;
  crows: Array<{
    taskId: string;
    status: string;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    turn1CacheHitPct: number | null;
    toolCalls: number;
    durationMs?: number;
  }>;
}

export interface ArmBenchmarkRecord {
  suite: BenchmarkSuiteId;
  arm: BenchmarkArmId;
  runIndex: number;
  salt: string;
  mainModel: string;
  crowProfile: string | null;
  wallClockSec: number;
  quotaBefore: QuotaSnapshot;
  quotaAfter: QuotaSnapshot;
  weeklyQuotaDelta: number | null;
  fiveHourQuotaDelta: number | null;
  main: MainSessionTelemetry;
  murder: MurderTelemetrySummary | null;
  totals: {
    totalUncachedInputTokens: number;
    totalCacheReadTokens: number;
    totalOutputTokens: number;
    /** Gemini 4 effective input cost weight: uncached + 0.05 * cached */
    effectiveWeightedInputTokens: number;
    overallCacheHitPct: number;
  };
  emulatedCostUsd: ArmEmulatedCostUsd;
  grade: GradeReport;
  workspaceDir?: string;
}

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const FIXTURE_DIR = path.join(REPO_ROOT, "benchmarks", "fixture-repo");
const RESULTS_DIR = path.join(REPO_ROOT, "benchmarks", "results");

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

function captureQuota(agyBin: string): QuotaSnapshot {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const out = execFileSync(agyBin, ["-p", "/usage", "--output-format", "json"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 30_000,
      });
      const trimmed = out.trim();
      const start = trimmed.indexOf("{");
      const parsed = JSON.parse(start >= 0 ? trimmed.slice(start) : trimmed) as {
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
      const gemini = groups.find((g) => (g.name ?? "").toLowerCase().includes("gemini")) ?? groups[0];
      const buckets = gemini?.buckets ?? [];
      const weekly = buckets.find((b) => b.id === "gemini-weekly" || b.window === "weekly")?.remaining_fraction;
      const fiveH = buckets.find((b) => b.id === "gemini-5h" || b.window === "5h")?.remaining_fraction;
      if (typeof weekly === "number" || typeof fiveH === "number") {
        return {
          geminiWeekly: typeof weekly === "number" ? weekly : null,
          gemini5h: typeof fiveH === "number" ? fiveH : null,
        };
      }
    } catch {
      // Wait briefly before retry (agy CLI may still be flushing state immediately after a turn)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_000);
    }
  }
  return { geminiWeekly: null, gemini5h: null };
}

function prepareWorkspace(
  suite: BenchmarkSuiteId,
  arm: BenchmarkArmId,
  runIndex: number,
): { dir: string; salt: string } {
  const nonce = randomBytes(3).toString("hex");
  const salt = `${suite}-${arm}-r${runIndex}-${nonce}`;
  const dir = path.join(os.tmpdir(), `corvus-bench-${salt}`);
  const fixturePath = path.join(REPO_ROOT, "benchmarks", BENCHMARK_SUITES[suite].fixtureDirName);
  cpSync(fixturePath, dir, { recursive: true });

  // Inject cross-arm cache-isolation salt into docs/SPEC.md header
  const specPath = path.join(dir, "docs", "SPEC.md");
  const spec = readFileSync(specPath, "utf8");
  const salted = spec.replace(
    /^<!-- BENCHMARK_SALT: .*? -->/m,
    `<!-- BENCHMARK_SALT: ${salt} -->`,
  );
  writeFileSync(specPath, salted, "utf8");

  // Initialize clean git repository so agents see a normal git project
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Benchmark Runner"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "bench@crowded-space.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", `fixture base (${salt})`], { cwd: dir, stdio: "ignore" });

  return { dir, salt };
}

async function gradeSuite(suite: BenchmarkSuiteId, workspaceDir: string): Promise<GradeReport> {
  if (suite === "gate") return gradeGateWorkspace(workspaceDir);
  if (suite === "stream") return gradeStreamWorkspace(workspaceDir);
  return gradeFixtureWorkspace(workspaceDir);
}

function collectMurderTelemetry(workspaceDir: string): MurderTelemetrySummary | null {
  const runsDir = path.join(workspaceDir, ".crowd-control", "runs");
  if (!existsSync(runsDir)) return null;

  const subdirs = readdirSync(runsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  const states: MurderRunState[] = [];
  for (const d of subdirs) {
    const sp = path.join(runsDir, d.name, "state.json");
    if (!existsSync(sp)) continue;
    try {
      states.push(JSON.parse(readFileSync(sp, "utf8")) as MurderRunState);
    } catch {
      // ignore corrupt state
    }
  }
  if (states.length === 0) return null;

  let scoutInputTokens = 0;
  let scoutCacheReadTokens = 0;
  let scoutOutputTokens = 0;
  let scoutContextTokens = 0;
  let scoutDurationMs = 0;
  let crowInputTokens = 0;
  let crowCacheReadTokens = 0;
  let crowOutputTokens = 0;
  let crowThoughtTokens = 0;
  let crowToolCallsTotal = 0;
  const turn1Hits: number[] = [];
  const crows: MurderTelemetrySummary["crows"] = [];

  for (const st of states) {
    if (st.scout && st.scout.status !== "SKIPPED") {
      scoutInputTokens += st.scout.telemetry.totalInputTokens ?? 0;
      scoutCacheReadTokens += st.scout.telemetry.totalCacheReadTokens ?? 0;
      scoutOutputTokens += st.scout.telemetry.totalOutputTokens ?? 0;
      scoutContextTokens = Math.max(
        scoutContextTokens,
        st.scout.telemetry.contextUsedTokens ?? st.scout.telemetry.totalInputTokens ?? 0,
      );
      scoutDurationMs += st.scout.durationMs ?? 0;
    }

    for (const c of st.crows) {
      crowInputTokens += c.telemetry.totalInputTokens ?? 0;
      crowCacheReadTokens += c.telemetry.totalCacheReadTokens ?? 0;
      crowOutputTokens += c.telemetry.totalOutputTokens ?? 0;
      crowThoughtTokens += c.telemetry.totalThoughtTokens ?? 0;
      crowToolCallsTotal += c.toolCalls?.length ?? 0;
      if (typeof c.telemetry.turn1CacheHitPct === "number") {
        turn1Hits.push(c.telemetry.turn1CacheHitPct);
      }
      crows.push({
        taskId: c.taskId,
        status: c.status,
        inputTokens: c.telemetry.totalInputTokens ?? 0,
        cacheReadTokens: c.telemetry.totalCacheReadTokens ?? 0,
        outputTokens: c.telemetry.totalOutputTokens ?? 0,
        turn1CacheHitPct: c.telemetry.turn1CacheHitPct ?? null,
        toolCalls: c.toolCalls?.length ?? 0,
        durationMs: c.durationMs,
      });
    }
  }

  return {
    runCount: states.length,
    executionModes: Array.from(new Set(states.map((s) => s.executionMode ?? "scout-fork"))),
    scoutInputTokens,
    scoutCacheReadTokens,
    scoutOutputTokens,
    scoutContextTokens,
    scoutDurationMs,
    crowCount: crows.length,
    crowInputTokens,
    crowCacheReadTokens,
    crowOutputTokens,
    crowThoughtTokens,
    avgCrowTurn1CacheHitPct:
      turn1Hits.length > 0
        ? Number((turn1Hits.reduce((a, b) => a + b, 0) / turn1Hits.length).toFixed(1))
        : null,
    crowToolCallsTotal,
    crows,
  };
}

async function runAgySingleShot(params: {
  agyBin: string;
  cwd: string;
  model: string;
  prompt: string;
  timeoutFlag: string;
  logPath: string;
}): Promise<MainSessionTelemetry> {
  return new Promise((resolve) => {
    const args = [
      "-p",
      params.prompt,
      "--model",
      params.model,
      "--output-format",
      "json",
      "--mode",
      "auto",
      "--dangerously-skip-permissions",
      "--print-timeout",
      params.timeoutFlag,
      "--log-file",
      params.logPath,
    ];

    const child = spawn(params.agyBin, args, {
      cwd: params.cwd,
      env: { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });

    child.on("close", (code) => {
      try {
        // agy -p --output-format json prints one JSON object at the end
        const trimmed = stdout.trim();
        const jsonStart = trimmed.indexOf("{");
        const parsed = JSON.parse(jsonStart >= 0 ? trimmed.slice(jsonStart) : trimmed) as {
          conversation_id?: string;
          status?: string;
          duration_seconds?: number;
          num_turns?: number;
          usage?: {
            input_tokens?: number;
            output_tokens?: number;
            thinking_tokens?: number;
            cache_read_tokens?: number;
            total_tokens?: number;
          };
        };
        resolve({
          conversationId: parsed.conversation_id,
          status: parsed.status ?? (code === 0 ? "SUCCESS" : "ERROR"),
          durationSeconds: parsed.duration_seconds ?? 0,
          numTurns: parsed.num_turns ?? 0,
          inputTokens: parsed.usage?.input_tokens ?? 0,
          cacheReadTokens: parsed.usage?.cache_read_tokens ?? 0,
          outputTokens: parsed.usage?.output_tokens ?? 0,
          thinkingTokens: parsed.usage?.thinking_tokens ?? 0,
          totalTokens: parsed.usage?.total_tokens ?? 0,
          exitCode: code,
        });
      } catch (err) {
        resolve({
          status: "PARSE_ERROR",
          durationSeconds: 0,
          numTurns: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          thinkingTokens: 0,
          totalTokens: 0,
          exitCode: code,
          error: `JSON parse failed (${err instanceof Error ? err.message : String(err)}): ${(stderr || stdout).slice(-400)}`,
        });
      }
    });
  });
}

function renderReportMarkdown(
  records: ArmBenchmarkRecord[],
  agyVersion: string,
  suite: BenchmarkSuiteId,
): string {
  const armTitle: Record<BenchmarkArmId, string> = {
    inline: "Arm 1 — Agy Native Inline Orchestrator",
    poc: "Arm 2 — PoC Crow`d`-Control (Scout + Fork)",
    oc: "Arm 3 — Original Concept (Direct Cold, No Scout/Fork)",
  };
  const suiteSpec = BENCHMARK_SUITES[suite];

  const lines: string[] = [
    `# Crow\`d\`-Control 3-Arm Empirical Benchmark Report`,
    "",
    `- **Antigravity CLI:** \`${agyVersion}\``,
    `- **Suite:** \`${suite}\` — ${suiteSpec.displayName} (\`benchmarks/${suiteSpec.fixtureDirName}\`, 3 disjoint modules + 30 hidden grading assertions)`,
    `- **Timestamp:** ${new Date().toISOString()}`,
    "",
    "## Summary Matrix",
    "",
    "| Arm | Main Model / Crows | Score (0–100) | Wall Time (s) | Master $ (`Neon`) | Murder $ (`H2`) | **Total API Cost ($)** | Main Uncached In | Murder Uncached In | Total Uncached In | Total Cache Read | Output Tokens | Crow Agg. Cache Hit |",
    "| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
  ];

  for (const r of records) {
    const cost = r.emulatedCostUsd ?? emulateArmCostUsd(r);
    const isInline = r.arm === "inline";
    const masterCost = isInline ? "*(mixed)*" : fmtUsd(cost.mainUsd.totalUsd);
    const murderCost = isInline ? "*(mixed)*" : fmtUsd(cost.murderUsd.totalUsd);
    const totalCost =
      isInline && cost.inlineOrchestratorBounds
        ? `${fmtUsd(cost.inlineOrchestratorBounds.neon100Usd)} *(50/50: ${fmtUsd(cost.inlineOrchestratorBounds.blend50Usd)})*`
        : `**${fmtUsd(cost.combinedUsd.totalUsd)}**`;
    const mUncached = r.murder ? r.murder.scoutInputTokens + r.murder.crowInputTokens : 0;
    const t1Hit =
      r.murder?.avgCrowTurn1CacheHitPct !== null && r.murder?.avgCrowTurn1CacheHitPct !== undefined
        ? `${r.murder.avgCrowTurn1CacheHitPct.toFixed(1)}%`
        : "—";
    const modelPair = r.crowProfile ? `${r.mainModel} + ${r.crowProfile}` : r.mainModel;

    lines.push(
      `| **${armTitle[r.arm]}** (r${r.runIndex}) | \`${modelPair}\` | **${r.grade.totalScore}/100** | ${r.wallClockSec.toFixed(1)}s | ${masterCost} | ${murderCost} | ${totalCost} | ${r.main.inputTokens.toLocaleString("en-US")} | ${mUncached.toLocaleString("en-US")} | **${r.totals.totalUncachedInputTokens.toLocaleString("en-US")}** | ${r.totals.totalCacheReadTokens.toLocaleString("en-US")} | ${r.totals.totalOutputTokens.toLocaleString("en-US")} | ${t1Hit} |`,
    );
  }

  // Derived projection for Arm 2* (if cross-fork KV cache sharing worked on Turn 1)
  const pocRec = records.find((r) => r.arm === "poc" && r.murder && r.murder.crowCount > 0);
  if (pocRec && pocRec.murder) {
    const scoutCtx = pocRec.murder.scoutContextTokens || pocRec.murder.scoutInputTokens;
    const arm2Actual = pocRec.emulatedCostUsd ?? emulateArmCostUsd(pocRec);
    const arm2Star = projectArm2StarCostUsd(pocRec);
    const savedUncached = arm2Star.savedUncachedTokens;
    const projUncached = Math.max(0, pocRec.totals.totalUncachedInputTokens - savedUncached);
    const projCached = pocRec.totals.totalCacheReadTokens + savedUncached;
    const projWeighted = Math.round(projUncached + 0.05 * projCached);
    const reductionPct =
      pocRec.totals.effectiveWeightedInputTokens > 0
        ? (
            ((pocRec.totals.effectiveWeightedInputTokens - projWeighted) /
              pocRec.totals.effectiveWeightedInputTokens) *
            100
          ).toFixed(1)
        : "0.0";
    const usdReductionPct =
      arm2Actual.combinedUsd.totalUsd > 0
        ? (((arm2Actual.combinedUsd.totalUsd - arm2Star.projectedTotalUsd) / arm2Actual.combinedUsd.totalUsd) * 100).toFixed(1)
        : "0.0";

    lines.push(
      "",
      "## Derived Projection: Arm 2* (PoC With Upstream Cross-Fork KV Cache Sharing)",
      "",
      `Computed directly from Arm 2's measured Scout context (${scoutCtx.toLocaleString("en-US")} tokens) across ${pocRec.murder.crowCount} forked Crows (assuming Gemini 4's ~2,050-token trailing recompute window and 95% cache-read discount at Hydrogen rates: $1.50 → $0.075 / 1M):`,
      "",
      `- **Measured Arm 2 Total Uncached Input:** ${pocRec.totals.totalUncachedInputTokens.toLocaleString("en-US")} tokens (Effective weighted: ${Math.round(pocRec.totals.effectiveWeightedInputTokens).toLocaleString("en-US")}, Emulated API cost: ${fmtUsd(arm2Actual.combinedUsd.totalUsd)})`,
      `- **Projected Arm 2* Total Uncached Input:** ${projUncached.toLocaleString("en-US")} tokens (**-${savedUncached.toLocaleString("en-US")}** redundant prefill tokens eliminated)`,
      `- **Projected Arm 2* Effective Weighted Input:** ${projWeighted.toLocaleString("en-US")} tokens (**-${reductionPct}%** total effective input cost vs. Arm 2 today)`,
      `- **Projected Arm 2* Emulated API Cost:** **${fmtUsd(arm2Star.projectedTotalUsd)}** (**-${fmtUsd(arm2Star.savedUsd)} / -${usdReductionPct}%** total API spend vs. Arm 2 today)`,
    );
  }

  lines.push("", "## Rubric Score Breakdown", "");
  lines.push("| Arm | Typecheck (15) | Baseline (15) | Hidden Behavioral (50) | Agent Tests (10) | Scope Hygiene (10) | Total |");
  lines.push("| :--- | :---: | :---: | :---: | :---: | :---: | :---: |");
  for (const r of records) {
    const b = r.grade.breakdown;
    lines.push(
      `| ${r.arm} (r${r.runIndex}) | ${b.typecheck.score}/15 | ${b.baselineRegression.score}/15 | ${b.hiddenBehavioral.score}/50 (${b.hiddenBehavioral.passedCount}/${b.hiddenBehavioral.totalCount}) | ${b.agentTests.score}/10 (${b.agentTests.filesFound.length}/3) | ${b.scopeDiscipline.score}/10 | **${r.grade.totalScore}/100** |`,
    );
  }

  return lines.join("\n");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const agyBin = findAgyBinary();
  if (!agyBin) {
    console.error("Antigravity CLI (`agy` v1.5.23+) not found.");
    process.exit(1);
  }

  const agyVersion = execFileSync(agyBin, ["--version"], { encoding: "utf8" }).trim();
  const suiteRaw = (getFlag(args, "--suite") ?? "ledger").trim() as BenchmarkSuiteId;
  if (!(suiteRaw in BENCHMARK_SUITES)) {
    console.error(`Invalid suite "${suiteRaw}". Valid suites: ledger, gate, stream`);
    process.exit(1);
  }
  const suite = suiteRaw;
  const armsRaw = getFlag(args, "--arms") ?? "inline,poc,oc";
  const arms = armsRaw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean) as BenchmarkArmId[];
  for (const arm of arms) {
    if (arm !== "inline" && arm !== "poc" && arm !== "oc") {
      console.error(`Invalid arm "${arm}". Valid arms: inline, poc, oc`);
      process.exit(1);
    }
  }
  const runs = Number(getFlag(args, "--runs") ?? 1);
  const inlineModel = getFlag(args, "--inline-model") ?? "gemini-pro-orchestrator-neon";
  const masterModel = getFlag(args, "--master-model") ?? "gemini-4-neon-medium";
  const crowProfile = getFlag(args, "--crow-profile") ?? "Hydrogen;low";
  const timeoutFlag = getFlag(args, "--timeout") ?? "12m";
  const keepWorkspaces = args.includes("--keep-workspaces");

  mkdirSync(RESULTS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const records: ArmBenchmarkRecord[] = [];

  for (let runIndex = 1; runIndex <= runs; runIndex++) {
    for (const arm of arms) {
      const mainModel = arm === "inline" ? inlineModel : masterModel;
      const { dir, salt } = prepareWorkspace(suite, arm, runIndex);
      const logPath = path.join(RESULTS_DIR, `${stamp}-${salt}.agy.log`);

      console.log(
        `\n============================================================\n[Bench] Suite=${suite.toUpperCase()} | Arm=${arm.toUpperCase()} (run ${runIndex}/${runs}) | model=${mainModel}${arm !== "inline" ? ` + ${crowProfile}` : ""} | salt=${salt}\n============================================================`,
      );

      const quotaBefore = captureQuota(agyBin);
      const t0 = Date.now();
      const prompt = buildSingleShotPrompt(arm, crowProfile, suite);
      const mainRes = await runAgySingleShot({
        agyBin,
        cwd: dir,
        model: mainModel,
        prompt,
        timeoutFlag,
        logPath,
      });
      const wallClockSec = Number(((Date.now() - t0) / 1000).toFixed(2));
      const quotaAfter = captureQuota(agyBin);

      const murder = collectMurderTelemetry(dir);
      const grade = await gradeSuite(suite, dir);

      const totalUncachedInputTokens =
        mainRes.inputTokens +
        (murder ? murder.scoutInputTokens + murder.crowInputTokens : 0);
      const totalCacheReadTokens =
        mainRes.cacheReadTokens +
        (murder ? murder.scoutCacheReadTokens + murder.crowCacheReadTokens : 0);
      const totalOutputTokens =
        mainRes.outputTokens +
        (murder ? murder.scoutOutputTokens + murder.crowOutputTokens : 0);
      const effectiveWeightedInputTokens = Number(
        (totalUncachedInputTokens + 0.05 * totalCacheReadTokens).toFixed(1),
      );
      const totalInputDenom = totalUncachedInputTokens + totalCacheReadTokens;
      const overallCacheHitPct =
        totalInputDenom > 0
          ? Number(((totalCacheReadTokens / totalInputDenom) * 100).toFixed(1))
          : 0;

      const weeklyQuotaDelta =
        quotaBefore.geminiWeekly !== null && quotaAfter.geminiWeekly !== null
          ? Number((quotaBefore.geminiWeekly - quotaAfter.geminiWeekly).toFixed(6))
          : null;
      const fiveHourQuotaDelta =
        quotaBefore.gemini5h !== null && quotaAfter.gemini5h !== null
          ? Number((quotaBefore.gemini5h - quotaAfter.gemini5h).toFixed(6))
          : null;

      const emulatedCostUsd = emulateArmCostUsd({
        arm,
        mainModel,
        crowProfile: arm === "inline" ? null : crowProfile,
        main: mainRes,
        murder,
      });

      const record: ArmBenchmarkRecord = {
        suite,
        arm,
        runIndex,
        salt,
        mainModel,
        crowProfile: arm === "inline" ? null : crowProfile,
        wallClockSec,
        quotaBefore,
        quotaAfter,
        weeklyQuotaDelta,
        fiveHourQuotaDelta,
        main: mainRes,
        murder,
        totals: {
          totalUncachedInputTokens,
          totalCacheReadTokens,
          totalOutputTokens,
          effectiveWeightedInputTokens,
          overallCacheHitPct,
        },
        emulatedCostUsd,
        grade,
        workspaceDir: keepWorkspaces ? dir : undefined,
      };
      records.push(record);

      console.log(
        `[Done] Arm=${arm} | score=${grade.totalScore}/100 | time=${wallClockSec}s | uncachedIn=${totalUncachedInputTokens} | cacheRead=${totalCacheReadTokens} | out=${totalOutputTokens} | apiCost=${fmtUsd(emulatedCostUsd.combinedUsd.totalUsd)} | crows=${murder?.crowCount ?? 0} (agg hit=${murder?.avgCrowTurn1CacheHitPct ?? "N/A"}%)`,
      );

      if (!keepWorkspaces) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }

  const md = renderReportMarkdown(records, agyVersion, suite);
  const jsonFile = path.join(RESULTS_DIR, `3arm-${suite}-${stamp}.local.json`);
  const mdFile = path.join(RESULTS_DIR, `3arm-${suite}-${stamp}.md`);
  writeFileSync(jsonFile, JSON.stringify({ suite, agyVersion, timestamp: new Date().toISOString(), records }, null, 2), "utf8");
  writeFileSync(mdFile, md, "utf8");

  console.log("\n" + md + "\n");
  console.log(`Saved JSON: ${jsonFile}`);
  console.log(`Saved Markdown: ${mdFile}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
