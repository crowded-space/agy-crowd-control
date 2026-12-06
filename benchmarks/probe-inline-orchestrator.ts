#!/usr/bin/env bun
/**
 * Controlled Ping-Pong Cache Probe (`benchmarks/probe-inline-orchestrator.ts`)
 *
 * Uses official, unmodified `agy -p --output-format stream-json` to compare:
 *   1. Control (`single-neon`):       `gemini-4-neon-medium` (pinned single model — zero inline switches)
 *   2. Treatment (`orchestrator-neon`): `gemini-pro-orchestrator-neon` (native inline Orchestrator)
 *
 * Captures per-step `input_tokens` (uncached), `cache_read_tokens`, `output_tokens`,
 * `thinking_tokens`, `duration_seconds`, inter-step wall gaps, and any `subagent_info`
 * invocations on identical salted workspaces so mid-session KV cache cliffs
 * (`HARD_CLIFF` / `BACKWARD_SNAP`) can be empirically proved or falsified.
 *
 * Usage:
 *   bun run probe:pingpong [--suite ledger|gate|stream] [--control-model gemini-4-neon-medium] [--orchestrator-model gemini-pro-orchestrator-neon] [--timeout 12m]
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { findAgyBinary } from "../src/core/env.js";
import {
  calculateTokenCostUsd,
  fmtUsd,
  GEMINI_4_API_RATES,
  type CostBreakdownUsd,
} from "./pricing.js";
import { BENCHMARK_SUITES, type BenchmarkSuiteId } from "./prompts.js";
import { gradeFixtureWorkspace, type GradeReport } from "./rubric/grade-fixture.js";
import { gradeGateWorkspace } from "./rubric/grade-gate.js";
import { gradeStreamWorkspace } from "./rubric/grade-stream.js";

export type StepCliffClass =
  | "COLD_START"
  | "WARM_HIT"
  | "HARD_CLIFF"
  | "BACKWARD_SNAP"
  | "PARTIAL_CLIFF"
  | "AUX_STEP";

export interface StreamUsage {
  input_tokens?: number;
  output_tokens?: number;
  thinking_tokens?: number;
  cache_read_tokens?: number;
  total_tokens?: number;
}

export interface ProbedStepRecord {
  callIndex: number;
  stepIndex: number;
  stepType: string;
  toolName?: string;
  elapsedSec: number;
  gapSincePrevSec: number;
  durationSeconds: number;
  inputTokens: number;
  cacheReadTokens: number;
  totalPromptTokens: number;
  deltaPromptTokens: number;
  cacheHitPct: number;
  outputTokens: number;
  thinkingTokens: number;
  decodeTokPerSec: number;
  classification: StepCliffClass;
  excessCliffUncachedTokens: number;
  precedingTools: string[];
}

export interface SubagentEventRecord {
  stepIndex: number;
  subagents: unknown;
}

export interface PingPongArmReport {
  armId: "single-neon" | "orchestrator-neon";
  label: string;
  model: string;
  suite: BenchmarkSuiteId;
  salt: string;
  conversationId?: string;
  status: string;
  exitCode: number | null;
  wallClockSec: number;
  durationSeconds: number;
  totalToolsCalled: number;
  subagentEvents: SubagentEventRecord[];
  /** Main conversation LLM calls (`totalPromptTokens >= 4096` and not `checkpoint`) */
  mainSteps: ProbedStepRecord[];
  /** Auxiliary small calls (e.g. `checkpoint` or `<4096`-token calls) */
  auxSteps: ProbedStepRecord[];
  summary: {
    mainCallCount: number;
    hardCliffCount: number;
    backwardSnapCount: number;
    partialCliffCount: number;
    totalCliffEvents: number;
    excessCliffUncachedTokens: number;
    maxGapBetweenMainCallsSec: number;
    totalUncachedInputTokens: number;
    totalCacheReadTokens: number;
    totalOutputTokens: number;
    totalThinkingTokens: number;
    overallCacheHitPct: number;
    meanWarmHitPct: number;
    minPostColdHitPct: number | null;
    neon100CostUsd: CostBreakdownUsd;
    blend50CostUsd: CostBreakdownUsd;
    hydrogen100CostUsd: CostBreakdownUsd;
    /** Exact split attribution when an inline handoff boundary (`exit_plan_mode` / `HARD_CLIFF`) is observed */
    exactSplitAttribution?: {
      handoffCallIndex: number;
      handoffTriggerTools: string[];
      neonPhaseCalls: number;
      hydrogenPhaseCalls: number;
      neonPhaseCostUsd: CostBreakdownUsd;
      hydrogenPhaseCostUsd: CostBreakdownUsd;
      exactTotalUsd: number;
      neonTokenEquivalentSharePct: number;
      cliffRePrefillTokens: number;
      cliffExcessPenaltyUsd: number;
    };
  };
  grade: GradeReport;
  ndjsonPath: string;
  logPath: string;
  error?: string;
}

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const RESULTS_DIR = path.join(REPO_ROOT, "benchmarks", "results");

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

function prepareWorkspace(
  suite: BenchmarkSuiteId,
  armId: string,
): { dir: string; salt: string } {
  const nonce = randomBytes(3).toString("hex");
  const salt = `pingpong-${suite}-${armId}-${nonce}`;
  const dir = path.join(os.tmpdir(), `corvus-${salt}`);
  const fixturePath = path.join(REPO_ROOT, "benchmarks", BENCHMARK_SUITES[suite].fixtureDirName);
  cpSync(fixturePath, dir, { recursive: true });

  const specPath = path.join(dir, "docs", "SPEC.md");
  const spec = readFileSync(specPath, "utf8");
  const salted = spec.replace(
    /^<!-- BENCHMARK_SALT: .*? -->/m,
    `<!-- BENCHMARK_SALT: ${salt} -->`,
  );
  writeFileSync(specPath, salted, "utf8");

  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "PingPong Probe"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "probe@crowded-space.local"], {
    cwd: dir,
    stdio: "ignore",
  });
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", `fixture base (${salt})`], { cwd: dir, stdio: "ignore" });

  return { dir, salt };
}

async function gradeSuite(suite: BenchmarkSuiteId, workspaceDir: string): Promise<GradeReport> {
  if (suite === "gate") return gradeGateWorkspace(workspaceDir);
  if (suite === "stream") return gradeStreamWorkspace(workspaceDir);
  return gradeFixtureWorkspace(workspaceDir);
}

interface RawStreamRunResult {
  conversationId?: string;
  status: string;
  durationSeconds: number;
  exitCode: number | null;
  resultUsage: {
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    thinkingTokens: number;
  };
  mainSteps: ProbedStepRecord[];
  auxSteps: ProbedStepRecord[];
  totalToolsCalled: number;
  subagentEvents: SubagentEventRecord[];
  rawNdjsonLines: string[];
  error?: string;
}

async function runStreamJsonSession(params: {
  agyBin: string;
  cwd: string;
  model: string;
  prompt: string;
  timeoutFlag: string;
  logPath: string;
}): Promise<RawStreamRunResult> {
  return new Promise((resolve) => {
    const args = [
      "-p",
      params.prompt,
      "--model",
      params.model,
      "--output-format",
      "stream-json",
      "--mode",
      "auto",
      "--dangerously-skip-permissions",
      "--print-timeout",
      params.timeoutFlag,
      "--log-file",
      params.logPath,
    ];

    const t0 = Date.now();
    const child = spawn(params.agyBin, args, {
      cwd: params.cwd,
      env: { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdoutBuf = "";
    let stderr = "";
    const rawNdjsonLines: string[] = [];

    let conversationId: string | undefined;
    let status = "UNKNOWN";
    let durationSeconds = 0;
    let resultUsage = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, thinkingTokens: 0 };
    let errorMsg: string | undefined;

    const mainSteps: ProbedStepRecord[] = [];
    const auxSteps: ProbedStepRecord[] = [];
    const subagentEvents: SubagentEventRecord[] = [];
    let totalToolsCalled = 0;
    let pendingTools: string[] = [];
    const seenUsageStepKeys = new Set<string>();

    let prevMainEndMs = t0;
    let prevTotalPrompt = 0;
    let prevCacheRead = 0;

    const processLine = (rawLine: string) => {
      const trimmed = rawLine.trim();
      if (!trimmed) return;
      rawNdjsonLines.push(trimmed);

      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }

      const ev = String(obj.event ?? "");
      const nowMs = Date.now();

      if (ev === "init") {
        if (typeof obj.conversation_id === "string") conversationId = obj.conversation_id;
        return;
      }

      if (ev === "result") {
        const res = (obj.result as Record<string, unknown>) ?? {};
        if (typeof res.conversation_id === "string" && res.conversation_id) {
          conversationId = res.conversation_id;
        }
        if (typeof res.status === "string") status = res.status;
        if (typeof res.duration_seconds === "number") durationSeconds = res.duration_seconds;
        if (typeof res.error === "string" && res.error) errorMsg = res.error;
        const u = (res.usage as StreamUsage) ?? {};
        resultUsage = {
          inputTokens: u.input_tokens ?? 0,
          cacheReadTokens: u.cache_read_tokens ?? 0,
          outputTokens: u.output_tokens ?? 0,
          thinkingTokens: u.thinking_tokens ?? 0,
        };
        return;
      }

      if (ev !== "step_update") return;
      const su = (obj.step_update as Record<string, unknown>) ?? {};
      const state = String(su.state ?? "");
      if (state !== "DONE") return;

      const stepIndex = typeof su.step_index === "number" ? su.step_index : -1;
      const stepType = String(su.step_type ?? "unknown");
      const toolName = typeof su.tool_name === "string" ? su.tool_name : undefined;

      if (stepType === "tool") {
        totalToolsCalled++;
        pendingTools.push(toolName ?? "tool");
      }

      if (su.subagent_info) {
        subagentEvents.push({ stepIndex, subagents: su.subagent_info });
      }

      const u = su.usage as StreamUsage | undefined;
      if (!u) return;

      const inputTokens = u.input_tokens ?? 0;
      const cacheReadTokens = u.cache_read_tokens ?? 0;
      const outputTokens = u.output_tokens ?? 0;
      const thinkingTokens = u.thinking_tokens ?? 0;
      const totalPromptTokens = inputTokens + cacheReadTokens;

      if (totalPromptTokens === 0 && outputTokens === 0) return;

      // Deduplicate in case a step emits DONE twice
      const dedupKey = `${stepIndex}:${stepType}:${inputTokens}:${cacheReadTokens}:${outputTokens}`;
      if (seenUsageStepKeys.has(dedupKey)) return;
      seenUsageStepKeys.add(dedupKey);

      const dur = typeof su.duration_seconds === "number" ? su.duration_seconds : 0;
      const elapsedSec = Number(((nowMs - t0) / 1000).toFixed(2));
      const cacheHitPct =
        totalPromptTokens > 0
          ? Number(((cacheReadTokens / totalPromptTokens) * 100).toFixed(1))
          : 0;
      const decodeTokPerSec = dur > 0 ? Number((outputTokens / dur).toFixed(1)) : 0;

      const isAux = stepType === "checkpoint" || totalPromptTokens < 4_096;
      if (isAux) {
        auxSteps.push({
          callIndex: auxSteps.length + 1,
          stepIndex,
          stepType,
          toolName,
          elapsedSec,
          gapSincePrevSec: 0,
          durationSeconds: Number(dur.toFixed(2)),
          inputTokens,
          cacheReadTokens,
          totalPromptTokens,
          deltaPromptTokens: 0,
          cacheHitPct,
          outputTokens,
          thinkingTokens,
          decodeTokPerSec,
          classification: "AUX_STEP",
          excessCliffUncachedTokens: 0,
          precedingTools: [],
        });
        return;
      }

      const callIndex = mainSteps.length + 1;
      const gapSincePrevSec =
        callIndex === 1 ? 0 : Number(((nowMs - prevMainEndMs) / 1000).toFixed(2));
      const deltaPromptTokens = callIndex === 1 ? totalPromptTokens : totalPromptTokens - prevTotalPrompt;

      let classification: StepCliffClass = "WARM_HIT";
      let excessCliffUncachedTokens = 0;

      if (callIndex === 1) {
        classification = "COLD_START";
      } else {
        const expectedWarmMax = Math.max(2_050, Math.max(0, deltaPromptTokens) + 2_050);
        if (cacheReadTokens === 0) {
          classification = "HARD_CLIFF";
          excessCliffUncachedTokens = Math.max(0, inputTokens - expectedWarmMax);
        } else if (cacheReadTokens < prevCacheRead - 2_500) {
          classification = "BACKWARD_SNAP";
          excessCliffUncachedTokens = Math.max(0, inputTokens - expectedWarmMax);
        } else if (cacheHitPct < 55 && inputTokens > Math.max(8_000, expectedWarmMax + 2_000)) {
          classification = "PARTIAL_CLIFF";
          excessCliffUncachedTokens = Math.max(0, inputTokens - expectedWarmMax);
        }
      }

      const rec: ProbedStepRecord = {
        callIndex,
        stepIndex,
        stepType,
        toolName,
        elapsedSec,
        gapSincePrevSec,
        durationSeconds: Number(dur.toFixed(2)),
        inputTokens,
        cacheReadTokens,
        totalPromptTokens,
        deltaPromptTokens,
        cacheHitPct,
        outputTokens,
        thinkingTokens,
        decodeTokPerSec,
        classification,
        excessCliffUncachedTokens,
        precedingTools: pendingTools,
      };
      mainSteps.push(rec);
      pendingTools = [];
      prevMainEndMs = nowMs;
      prevTotalPrompt = totalPromptTokens;
      prevCacheRead = cacheReadTokens;

      const badge =
        classification === "WARM_HIT" || classification === "COLD_START"
          ? classification
          : `*** ${classification} (excess=${excessCliffUncachedTokens}) ***`;
      console.log(
        `  [call #${String(callIndex).padStart(2, " ")} | step ${String(stepIndex).padStart(2, " ")}] t=${elapsedSec.toFixed(1)}s (gap=${gapSincePrevSec.toFixed(1)}s, dur=${dur.toFixed(1)}s) | in=${inputTokens.toLocaleString("en-US")} cache=${cacheReadTokens.toLocaleString("en-US")} (${cacheHitPct.toFixed(1)}%) | out=${outputTokens} (think=${thinkingTokens}) | ${badge}`,
      );
    };

    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString();
      const parts = stdoutBuf.split(/\r?\n/);
      stdoutBuf = parts.pop() ?? "";
      for (const line of parts) processLine(line);
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("close", (code) => {
      if (stdoutBuf.trim()) processLine(stdoutBuf);
      if (status === "UNKNOWN") status = code === 0 ? "SUCCESS" : "ERROR";
      if (!errorMsg && code !== 0 && stderr.trim()) {
        errorMsg = stderr.trim().slice(-400);
      }
      resolve({
        conversationId,
        status,
        durationSeconds,
        exitCode: code,
        resultUsage,
        mainSteps,
        auxSteps,
        totalToolsCalled,
        subagentEvents,
        rawNdjsonLines,
        error: errorMsg,
      });
    });
  });
}

function summarizeArm(
  armId: "single-neon" | "orchestrator-neon",
  label: string,
  model: string,
  suite: BenchmarkSuiteId,
  salt: string,
  wallClockSec: number,
  raw: RawStreamRunResult,
  grade: GradeReport,
  ndjsonPath: string,
  logPath: string,
): PingPongArmReport {
  const main = raw.mainSteps;
  const hardCliffCount = main.filter((s) => s.classification === "HARD_CLIFF").length;
  const backwardSnapCount = main.filter((s) => s.classification === "BACKWARD_SNAP").length;
  const partialCliffCount = main.filter((s) => s.classification === "PARTIAL_CLIFF").length;
  const totalCliffEvents = hardCliffCount + backwardSnapCount + partialCliffCount;
  const excessCliffUncachedTokens = main.reduce((sum, s) => sum + s.excessCliffUncachedTokens, 0);
  const maxGapBetweenMainCallsSec =
    main.length > 1 ? Math.max(...main.slice(1).map((s) => s.gapSincePrevSec)) : 0;

  // Prefer final resultUsage totals (authoritative cumulative counters); fall back to step sum
  const stepUncachedSum =
    main.reduce((a, b) => a + b.inputTokens, 0) +
    raw.auxSteps.reduce((a, b) => a + b.inputTokens, 0);
  const stepCacheSum =
    main.reduce((a, b) => a + b.cacheReadTokens, 0) +
    raw.auxSteps.reduce((a, b) => a + b.cacheReadTokens, 0);
  const stepOutSum =
    main.reduce((a, b) => a + b.outputTokens, 0) +
    raw.auxSteps.reduce((a, b) => a + b.outputTokens, 0);
  const stepThinkSum =
    main.reduce((a, b) => a + b.thinkingTokens, 0) +
    raw.auxSteps.reduce((a, b) => a + b.thinkingTokens, 0);

  const totalUncachedInputTokens = raw.resultUsage.inputTokens || stepUncachedSum;
  const totalCacheReadTokens = raw.resultUsage.cacheReadTokens || stepCacheSum;
  const totalOutputTokens = raw.resultUsage.outputTokens || stepOutSum;
  const totalThinkingTokens = raw.resultUsage.thinkingTokens || stepThinkSum;

  const totalPrompt = totalUncachedInputTokens + totalCacheReadTokens;
  const overallCacheHitPct =
    totalPrompt > 0 ? Number(((totalCacheReadTokens / totalPrompt) * 100).toFixed(1)) : 0;

  const postCold = main.slice(1);
  const meanWarmHitPct =
    postCold.length > 0
      ? Number((postCold.reduce((a, b) => a + b.cacheHitPct, 0) / postCold.length).toFixed(1))
      : 0;
  const minPostColdHitPct =
    postCold.length > 0 ? Math.min(...postCold.map((s) => s.cacheHitPct)) : null;

  const usageTuple = {
    uncachedInputTokens: totalUncachedInputTokens,
    cacheReadTokens: totalCacheReadTokens,
    outputTokens: totalOutputTokens,
  };
  const neon100CostUsd = calculateTokenCostUsd(usageTuple, GEMINI_4_API_RATES.neon);
  const hydrogen100CostUsd = calculateTokenCostUsd(usageTuple, GEMINI_4_API_RATES.hydrogen);
  const blend50CostUsd: CostBreakdownUsd = {
    uncachedInputUsd: (neon100CostUsd.uncachedInputUsd + hydrogen100CostUsd.uncachedInputUsd) / 2,
    cacheReadUsd: (neon100CostUsd.cacheReadUsd + hydrogen100CostUsd.cacheReadUsd) / 2,
    outputUsd: (neon100CostUsd.outputUsd + hydrogen100CostUsd.outputUsd) / 2,
    totalUsd: (neon100CostUsd.totalUsd + hydrogen100CostUsd.totalUsd) / 2,
  };

  let exactSplitAttribution: PingPongArmReport["summary"]["exactSplitAttribution"];
  if (armId === "orchestrator-neon") {
    // Prefer the explicit `exit_plan_mode` handoff boundary (separates Neon Planner from Hydrogen Executor);
    // fall back to the first mid-session `HARD_CLIFF` only when no `exit_plan_mode` tool call occurred.
    const exitPlanIdx = main.findIndex(
      (s, idx) => idx > 0 && s.precedingTools.includes("exit_plan_mode"),
    );
    const handoffIdx =
      exitPlanIdx > 0
        ? exitPlanIdx
        : main.findIndex((s, idx) => idx > 0 && s.classification === "HARD_CLIFF");
    if (handoffIdx > 0) {
      const neonSteps = main.slice(0, handoffIdx);
      const h2Steps = main.slice(handoffIdx);
      const sumField = (arr: ProbedStepRecord[], key: "inputTokens" | "cacheReadTokens" | "outputTokens") =>
        arr.reduce((acc, item) => acc + item[key], 0);
      const neonPhaseCostUsd = calculateTokenCostUsd(
        {
          uncachedInputTokens: sumField(neonSteps, "inputTokens"),
          cacheReadTokens: sumField(neonSteps, "cacheReadTokens"),
          outputTokens: sumField(neonSteps, "outputTokens"),
        },
        GEMINI_4_API_RATES.neon,
      );
      const hydrogenPhaseCostUsd = calculateTokenCostUsd(
        {
          uncachedInputTokens: sumField(h2Steps, "inputTokens"),
          cacheReadTokens: sumField(h2Steps, "cacheReadTokens"),
          outputTokens: sumField(h2Steps, "outputTokens"),
        },
        GEMINI_4_API_RATES.hydrogen,
      );
      const exactTotalUsd = neonPhaseCostUsd.totalUsd + hydrogenPhaseCostUsd.totalUsd;
      const neonEqDenom = neonPhaseCostUsd.totalUsd / 2 + hydrogenPhaseCostUsd.totalUsd;
      const neonTokenEquivalentSharePct =
        neonEqDenom > 0 ? Number((((neonPhaseCostUsd.totalUsd / 2) / neonEqDenom) * 100).toFixed(1)) : 0;
      const handoffStep = main[handoffIdx];
      exactSplitAttribution = {
        handoffCallIndex: handoffStep.callIndex,
        handoffTriggerTools: handoffStep.precedingTools,
        neonPhaseCalls: neonSteps.length,
        hydrogenPhaseCalls: h2Steps.length,
        neonPhaseCostUsd,
        hydrogenPhaseCostUsd,
        exactTotalUsd,
        neonTokenEquivalentSharePct,
        cliffRePrefillTokens: handoffStep.inputTokens,
        cliffExcessPenaltyUsd: (handoffStep.excessCliffUncachedTokens / 1_000_000) * 1.425,
      };
    }
  }

  return {
    armId,
    label,
    model,
    suite,
    salt,
    conversationId: raw.conversationId,
    status: raw.status,
    exitCode: raw.exitCode,
    wallClockSec,
    durationSeconds: raw.durationSeconds,
    totalToolsCalled: raw.totalToolsCalled,
    subagentEvents: raw.subagentEvents,
    mainSteps: main,
    auxSteps: raw.auxSteps,
    summary: {
      mainCallCount: main.length,
      hardCliffCount,
      backwardSnapCount,
      partialCliffCount,
      totalCliffEvents,
      excessCliffUncachedTokens,
      maxGapBetweenMainCallsSec,
      totalUncachedInputTokens,
      totalCacheReadTokens,
      totalOutputTokens,
      totalThinkingTokens,
      overallCacheHitPct,
      meanWarmHitPct,
      minPostColdHitPct,
      neon100CostUsd,
      blend50CostUsd,
      hydrogen100CostUsd,
      exactSplitAttribution,
    },
    grade,
    ndjsonPath,
    logPath,
    error: raw.error,
  };
}

function renderReportMarkdown(
  reports: PingPongArmReport[],
  agyVersion: string,
  suite: BenchmarkSuiteId,
): string {
  const ctrl = reports.find((r) => r.armId === "single-neon");
  const orch = reports.find((r) => r.armId === "orchestrator-neon");

  const lines: string[] = [
    `# Inline Orchestrator Ping-Pong Cache Probe (\`${suite}\`)`,
    "",
    `- **Antigravity CLI:** \`${agyVersion}\``,
    `- **Suite:** \`${suite}\` — ${BENCHMARK_SUITES[suite].displayName}`,
    `- **Telemetry Source:** Official unmodified \`agy -p --output-format stream-json\` (per-step \`usage\` on every \`DONE\` step)`,
    `- **Models Compared:** Single-model control \`${ctrl?.model ?? "N/A"}\` vs. Native Inline Orchestrator \`${orch?.model ?? "N/A"}\` *(note: \`agy\` CLI does not support \`--effort\` on \`gemini-pro-orchestrator-neon\`)*`,
    `- **Timestamp:** ${new Date().toISOString()}`,
    "",
    "## Side-by-Side Summary",
    "",
    "| Metric | Control — Single Model (`gemini-4-neon-medium`) | Treatment — Native Orchestrator (`gemini-pro-orchestrator-neon`) |",
    "| :--- | :---: | :---: |",
  ];

  if (ctrl && orch) {
    const cs = ctrl.summary;
    const os = orch.summary;
    lines.push(
      `| **Rubric Score (Hidden)** | **${ctrl.grade.totalScore}/100** (${ctrl.grade.breakdown.hiddenBehavioral.passedCount}/${ctrl.grade.breakdown.hiddenBehavioral.totalCount}) | **${orch.grade.totalScore}/100** (${orch.grade.breakdown.hiddenBehavioral.passedCount}/${orch.grade.breakdown.hiddenBehavioral.totalCount}) |`,
      `| **Wall-Clock Time** | ${ctrl.wallClockSec.toFixed(1)} s | ${orch.wallClockSec.toFixed(1)} s |`,
      `| **Main LLM Calls / Tool Calls** | ${cs.mainCallCount} calls / ${ctrl.totalToolsCalled} tools | ${os.mainCallCount} calls / ${orch.totalToolsCalled} tools |`,
      `| **Subagents Spawned (\`subagent_info\`)** | ${ctrl.subagentEvents.length} | ${orch.subagentEvents.length} |`,
      `| **Max Inter-Step Gap** *(rules out 5m TTL)* | ${cs.maxGapBetweenMainCallsSec.toFixed(1)} s | ${os.maxGapBetweenMainCallsSec.toFixed(1)} s |`,
      `| **Total Uncached Input Tokens** | **${cs.totalUncachedInputTokens.toLocaleString("en-US")}** | **${os.totalUncachedInputTokens.toLocaleString("en-US")}** |`,
      `| **Total Cache Read Tokens** | ${cs.totalCacheReadTokens.toLocaleString("en-US")} | ${os.totalCacheReadTokens.toLocaleString("en-US")} |`,
      `| **Overall Cache Hit %** | **${cs.overallCacheHitPct.toFixed(1)}%** | **${os.overallCacheHitPct.toFixed(1)}%** |`,
      `| **Post-Cold Mean / Min Cache Hit %** | ${cs.meanWarmHitPct.toFixed(1)}% / **${cs.minPostColdHitPct?.toFixed(1) ?? "N/A"}%** | ${os.meanWarmHitPct.toFixed(1)}% / **${os.minPostColdHitPct?.toFixed(1) ?? "N/A"}%** |`,
      `| **Mid-Session Cache Cliffs (Hard / Snap / Partial)** | **${cs.totalCliffEvents}** (${cs.hardCliffCount} / ${cs.backwardSnapCount} / ${cs.partialCliffCount}) | **${os.totalCliffEvents}** (${os.hardCliffCount} / ${os.backwardSnapCount} / ${os.partialCliffCount}) |`,
      `| **Excess Cliff Uncached Prefill Tokens** | **${cs.excessCliffUncachedTokens.toLocaleString("en-US")}** | **${os.excessCliffUncachedTokens.toLocaleString("en-US")}** |`,
      `| **Total Output Tokens (Thinking)** | ${cs.totalOutputTokens.toLocaleString("en-US")} (${cs.totalThinkingTokens.toLocaleString("en-US")}) | ${os.totalOutputTokens.toLocaleString("en-US")} (${os.totalThinkingTokens.toLocaleString("en-US")}) |`,
      `| **Emulated API Cost (USD)** | **${fmtUsd(cs.neon100CostUsd.totalUsd)}** *(exact 100% Neon)* | ${os.exactSplitAttribution ? `**${fmtUsd(os.exactSplitAttribution.exactTotalUsd)}** *(exact split: Calls 1–${os.exactSplitAttribution.neonPhaseCalls} Neon ${fmtUsd(os.exactSplitAttribution.neonPhaseCostUsd.totalUsd)} + Calls ${os.exactSplitAttribution.handoffCallIndex}–${os.mainCallCount} H2 ${fmtUsd(os.exactSplitAttribution.hydrogenPhaseCostUsd.totalUsd)}; ${os.exactSplitAttribution.neonTokenEquivalentSharePct}% Neon share)*` : `${fmtUsd(os.neon100CostUsd.totalUsd)} *(100% Neon)* · ${fmtUsd(os.blend50CostUsd.totalUsd)} *(50/50)* · ${fmtUsd(os.hydrogen100CostUsd.totalUsd)} *(100% H2)*`} |`,
    );
  }

  for (const r of reports) {
    lines.push(
      "",
      `## Per-Step Telemetry — ${r.label} (\`${r.model}\`)`,
      "",
      "| Call # | Step | Elapsed (s) | Gap (s) | Dur (s) | Uncached In | Cache Read | Total Prompt | Δ Prompt | Hit % | Output (Think) | Tok/s | Tools Before | Classification | Excess Cliff In |",
      "| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- | :---: | :---: |",
    );
    for (const s of r.mainSteps) {
      const toolsStr =
        s.precedingTools.length > 0
          ? s.precedingTools.slice(0, 4).join(", ") +
            (s.precedingTools.length > 4 ? ` (+${s.precedingTools.length - 4})` : "")
          : "—";
      const clsStr =
        s.classification === "WARM_HIT" || s.classification === "COLD_START"
          ? s.classification
          : `**${s.classification}**`;
      lines.push(
        `| ${s.callIndex} | ${s.stepIndex} | ${s.elapsedSec.toFixed(1)} | ${s.gapSincePrevSec.toFixed(1)} | ${s.durationSeconds.toFixed(1)} | ${s.inputTokens.toLocaleString("en-US")} | ${s.cacheReadTokens.toLocaleString("en-US")} | ${s.totalPromptTokens.toLocaleString("en-US")} | ${s.deltaPromptTokens >= 0 ? "+" : ""}${s.deltaPromptTokens.toLocaleString("en-US")} | **${s.cacheHitPct.toFixed(1)}%** | ${s.outputTokens.toLocaleString("en-US")} (${s.thinkingTokens.toLocaleString("en-US")}) | ${s.decodeTokPerSec.toFixed(1)} | ${toolsStr} | ${clsStr} | ${s.excessCliffUncachedTokens.toLocaleString("en-US")} |`,
      );
    }
    if (r.auxSteps.length > 0) {
      lines.push(
        "",
        `*(Auxiliary small steps excluded from cliff analysis: ${r.auxSteps.length} calls, e.g. \`${r.auxSteps.map((a) => `${a.stepType}:${a.totalPromptTokens}tok`).slice(0, 5).join(", ")}\`)*`,
      );
    }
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
  const controlModel = getFlag(args, "--control-model") ?? "gemini-4-neon-medium";
  const orchestratorModel = getFlag(args, "--orchestrator-model") ?? "gemini-pro-orchestrator-neon";
  const timeoutFlag = getFlag(args, "--timeout") ?? "12m";
  const keepWorkspaces = args.includes("--keep-workspaces");

  mkdirSync(RESULTS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const prompt = BENCHMARK_SUITES[suiteRaw].coreTaskPrompt;

  const arms: Array<{ armId: "single-neon" | "orchestrator-neon"; label: string; model: string }> = [
    { armId: "single-neon", label: "Control — Single Model Neon Medium", model: controlModel },
    { armId: "orchestrator-neon", label: "Treatment — Native Inline Orchestrator", model: orchestratorModel },
  ];

  const reports: PingPongArmReport[] = [];

  for (const arm of arms) {
    const { dir, salt } = prepareWorkspace(suiteRaw, arm.armId);
    const logPath = path.join(RESULTS_DIR, `pingpong-${suiteRaw}-${stamp}-${arm.armId}.agy.log`);
    const ndjsonPath = path.join(RESULTS_DIR, `pingpong-${suiteRaw}-${stamp}-${arm.armId}.ndjson`);

    console.log(
      `\n============================================================\n[PingPong Probe] Suite=${suiteRaw.toUpperCase()} | ${arm.label} | model=${arm.model} | salt=${salt}\n============================================================`,
    );

    const t0 = Date.now();
    const raw = await runStreamJsonSession({
      agyBin,
      cwd: dir,
      model: arm.model,
      prompt,
      timeoutFlag,
      logPath,
    });
    const wallClockSec = Number(((Date.now() - t0) / 1000).toFixed(2));
    writeFileSync(ndjsonPath, raw.rawNdjsonLines.join("\n") + "\n", "utf8");

    const grade = await gradeSuite(suiteRaw, dir);
    const report = summarizeArm(
      arm.armId,
      arm.label,
      arm.model,
      suiteRaw,
      salt,
      wallClockSec,
      raw,
      grade,
      ndjsonPath,
      logPath,
    );
    reports.push(report);

    console.log(
      `[Done] ${arm.armId} | score=${grade.totalScore}/100 | time=${wallClockSec}s | calls=${report.summary.mainCallCount} | cliffs=${report.summary.totalCliffEvents} (hard=${report.summary.hardCliffCount}, snap=${report.summary.backwardSnapCount}, partial=${report.summary.partialCliffCount}) | excessIn=${report.summary.excessCliffUncachedTokens} | uncached=${report.summary.totalUncachedInputTokens} | cached=${report.summary.totalCacheReadTokens} (${report.summary.overallCacheHitPct}%) | out=${report.summary.totalOutputTokens}`,
    );

    if (!keepWorkspaces) {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const md = renderReportMarkdown(reports, agyVersion, suiteRaw);
  const jsonFile = path.join(RESULTS_DIR, `pingpong-${suiteRaw}-${stamp}.local.json`);
  const mdFile = path.join(RESULTS_DIR, `pingpong-${suiteRaw}-${stamp}.md`);
  writeFileSync(
    jsonFile,
    JSON.stringify({ suite: suiteRaw, agyVersion, timestamp: new Date().toISOString(), reports }, null, 2),
    "utf8",
  );
  writeFileSync(mdFile, md, "utf8");

  console.log(`\nSaved JSON: ${jsonFile}`);
  console.log(`Saved Markdown: ${mdFile}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
