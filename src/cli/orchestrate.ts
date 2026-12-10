#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDoctor } from "../core/env.js";
import { MurderOrchestrator } from "../core/orchestrator.js";
import {
  DEFAULT_MURDER_PROFILE,
  MURDER_PROFILE_PRESETS,
  type MurderManifest,
  type MurderRunState,
  type SessionState,
} from "../core/types.js";

function printHelp(): void {
  console.log(`
Crow[d]-Control CLI — Master -> Scout -> Fork -> Murder (Crows) over agy acp

Usage:
  orchestrate doctor [--agy <path>] [--json]
  orchestrate run <manifest.json> [--profile "Hydrogen;High"] [--json]
  orchestrate list [--limit 20] [--data-dir <dir>] [--json]
  orchestrate inspect <run-id> [--data-dir <dir>] [--json]

Profiles:
  Hydrogen;High    (Default — Recommended)
  Hydrogen;Medium  (Low Profile)
  Hydrogen;xHigh   (Extra)
`);
}

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx >= 0 && idx + 1 < args.length) {
    const next = args[idx + 1];
    if (next !== undefined && !next.startsWith("--")) return next;
  }
  return undefined;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

export function parsePositiveIntFlag(
  raw: string | undefined,
  fallback: number,
  max = 500,
): { value: number; warning?: string } {
  if (raw === undefined) return { value: fallback };
  const trimmed = raw.trim();
  const parsed = Number(trimmed);
  if (!trimmed || !Number.isFinite(parsed) || parsed < 1) {
    return {
      value: fallback,
      warning: `Invalid --limit value "${raw}"; using default ${fallback}.`,
    };
  }
  return { value: Math.min(max, Math.floor(parsed)) };
}

function formatCliDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const sec = ms / 1000;
  if (sec >= 60) {
    const mins = Math.floor(sec / 60);
    const rem = String(Math.floor(sec % 60)).padStart(2, "0");
    return `${mins}m${rem}s`;
  }
  return `${sec.toFixed(1)}s`;
}

export function formatSessionKvLabel(session: SessionState): string {
  if (session.telemetry.turn1CacheHitPct !== null) {
    return `turn1_kv=${session.telemetry.turn1CacheHitPct.toFixed(1)}%`;
  }
  if (session.telemetry.overallCacheHitPct !== null) {
    return `agg_kv=${session.telemetry.overallCacheHitPct.toFixed(1)}%`;
  }
  return "kv=N/A";
}

export function formatInspectReport(run: MurderRunState): string {
  const lines: string[] = [];
  const mode = run.executionMode ?? "scout-fork";
  const resolved = `${run.resolvedModelId ?? "pending"}/${run.resolvedThinkingLevel ?? "default"}`;

  lines.push(`Crowd-Control Run: ${run.runId} [${run.status}]`);
  lines.push(`  Mode / Tier : ${mode} | ${run.profile} (${resolved})`);
  lines.push(`  Workspace   : ${run.workspaceDir}`);
  lines.push(`  Created     : ${run.createdAt}`);
  lines.push(`  Updated     : ${run.updatedAt}`);
  lines.push(`  Dashboard   : ${run.dashboardPath}`);
  if (run.error) {
    lines.push(`  Error       : ${run.error}`);
  }

  if (run.scout.status !== "SKIPPED") {
    const st = run.scout.telemetry;
    lines.push("");
    lines.push(
      `Scout: ${run.scout.status} | time=${formatCliDuration(run.scout.durationMs)} | tools=${run.scout.toolCalls.length} | in=${st.totalInputTokens} cache=${st.totalCacheReadTokens} out=${st.totalOutputTokens}`,
    );
    if (run.scout.error) {
      lines.push(`  Error       : ${run.scout.error}`);
    } else if (run.scout.lastActivity) {
      lines.push(`  Activity    : ${run.scout.lastActivity}`);
    }
  }

  const doneCount = run.crows.filter((c) => c.status === "COMPLETED").length;
  lines.push("");
  lines.push(`Crows (${doneCount}/${run.crows.length} completed):`);
  if (run.crows.length === 0) {
    lines.push("  (No Crows dispatched yet)");
  } else {
    for (const c of run.crows) {
      const ct = c.telemetry;
      lines.push(
        `  - ${c.taskId} [${c.status}] ${formatSessionKvLabel(c)} | time=${formatCliDuration(c.durationMs)} | tools=${c.toolCalls.length} | in=${ct.totalInputTokens} cache=${ct.totalCacheReadTokens} out=${ct.totalOutputTokens}`,
      );
      const summary = c.report?.result ?? c.error ?? c.lastActivity;
      if (summary) lines.push(`      Result     : ${summary}`);
      if (c.report?.verification && c.report.verification !== "NOT_RUN") {
        lines.push(`      Verify     : ${c.report.verification}`);
      }
      if (c.report && c.report.provenance.length > 0) {
        lines.push(`      Provenance : ${c.report.provenance.join(" | ")}`);
      }
      if (c.report && c.report.artifacts.length > 0) {
        lines.push(`      Artifacts  : ${c.report.artifacts.join(", ")}`);
      }
    }
  }

  if (run.hygieneChecks.length > 0) {
    const passed = run.hygieneChecks.filter((h) => h.passed).length;
    lines.push("");
    lines.push(`Hygiene: ${passed}/${run.hygieneChecks.length} PASS`);
    for (const h of run.hygieneChecks) {
      if (!h.passed) {
        lines.push(`  - [${h.severity.toUpperCase()}] Law #${h.law} ${h.name}: ${h.detail}`);
      }
    }
  }

  if (run.quota?.before || run.quota?.after) {
    const fmtQ = (label: string, q?: MurderRunState["quota"] extends infer Q ? Q extends { before?: infer S } ? S : never : never) => {
      if (!q) return null;
      const parts = [
        q.fiveHour ? `5h=${q.fiveHour.remainingPct.toFixed(0)}%` : null,
        q.weekly ? `Wk=${q.weekly.remainingPct.toFixed(0)}%` : null,
      ].filter(Boolean);
      return parts.length > 0 ? `${label}(${parts.join(", ")})` : null;
    };
    const qParts = [fmtQ("before", run.quota.before), fmtQ("after", run.quota.after)].filter(Boolean);
    if (qParts.length > 0) {
      lines.push("");
      lines.push(`Quota: ${qParts.join(" -> ")}`);
    }
  }

  return lines.join("\n");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === "-h" || cmd === "--help") {
    printHelp();
    return;
  }

  const jsonMode = hasFlag(args, "--json");

  if (cmd === "doctor") {
    const report = runDoctor(getFlag(args, "--agy"));
    if (jsonMode) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`Crowd-Control Doctor: ${report.ok ? "READY" : "ACTION REQUIRED"}`);
      console.log(`  Platform     : ${report.platform}`);
      console.log(`  agy CLI      : ${report.agyFound ? `${report.agyPath} (${report.agyVersion ?? "unknown"})` : "NOT FOUND"}`);
      console.log(`  ACP Support  : ${report.acpSupported ? "YES" : "NO"}`);
      console.log(`  Node / Bun   : ${report.nodeVersion} / ${report.bunVersion ?? "not found"}`);
      if (!report.ok) {
        console.log(`\n  Install agy  : ${report.installCommand}`);
        console.log(`  Authenticate : ${report.authHint}`);
        for (const issue of report.issues) {
          console.log(`  - ${issue}`);
        }
      }
      console.log("\n  Profiles:");
      for (const preset of Object.values(MURDER_PROFILE_PRESETS)) {
        console.log(`    - ${preset.id.padEnd(16)} [${preset.tierLabel}] ${preset.description}`);
      }
    }
    process.exitCode = report.ok ? 0 : 1;
    return;
  }

  const orchestrator = new MurderOrchestrator(getFlag(args, "--data-dir"));

  if (cmd === "list") {
    const { value: limit, warning } = parsePositiveIntFlag(getFlag(args, "--limit"), 20);
    if (warning) {
      console.error(`[Crowd-Control] ${warning}`);
    }
    const runs = orchestrator.listRuns(limit);
    if (jsonMode) {
      console.log(JSON.stringify(runs, null, 2));
      return;
    }
    if (runs.length === 0) {
      console.log("No Crowd-Control runs recorded yet.");
      return;
    }
    for (const r of runs) {
      const hitLabel =
        r.avgTurn1CacheHitPct !== null
          ? `turn1_kv=${r.avgTurn1CacheHitPct}%`
          : r.avgOverallCacheHitPct !== null && r.avgOverallCacheHitPct !== undefined
            ? `agg_kv=${r.avgOverallCacheHitPct}%`
            : "kv=—";
      console.log(
        `${r.runId}  ${r.status.padEnd(14)}  ${r.profile.padEnd(15)}  crows=${r.crowCount}  ${hitLabel}`,
      );
    }
    return;
  }

  if (cmd === "inspect") {
    const runId = args[1];
    if (!runId || runId.startsWith("--")) {
      console.error("Usage: orchestrate inspect <run-id> [--data-dir <dir>] [--json]");
      process.exit(1);
    }
    const run = orchestrator.getRunState(runId);
    if (!run) {
      console.error(`Run not found: ${runId}`);
      process.exit(1);
    }
    if (jsonMode) {
      console.log(JSON.stringify(run, null, 2));
    } else {
      console.log(formatInspectReport(run));
    }
    return;
  }

  if (cmd === "run") {
    const manifestPath = args[1];
    if (!manifestPath || manifestPath.startsWith("--")) {
      console.error("Usage: orchestrate run <manifest.json> [--profile \"Hydrogen;High\"] [--json]");
      process.exit(1);
    }
    const resolvedPath = path.resolve(manifestPath);
    if (!existsSync(resolvedPath)) {
      console.error(`Manifest file not found: ${resolvedPath}`);
      process.exit(1);
    }

    const manifest = JSON.parse(readFileSync(resolvedPath, "utf8")) as MurderManifest;
    const profileOverride = getFlag(args, "--profile");
    if (profileOverride) manifest.profile = profileOverride;
    if (!manifest.profile) manifest.profile = DEFAULT_MURDER_PROFILE;

    const agyOverride = getFlag(args, "--agy");
    if (agyOverride) {
      manifest.options = { ...(manifest.options ?? {}), agyCommand: agyOverride };
    }

    if (jsonMode) {
      const finalState = await orchestrator.runManifest(manifest);
      console.log(JSON.stringify(finalState, null, 2));
      process.exitCode = finalState.status === "COMPLETED" ? 0 : 1;
      return;
    }

    console.log(
      `[Crowd-Control] Launching Scout (${manifest.profile}) in ${manifest.scout.workspaceDir}...`,
    );
    const scoutState = await orchestrator.startScout(
      manifest.scout,
      {
        profile: manifest.profile,
        rawModelId: manifest.rawModelId,
        rawThinkingLevel: manifest.rawThinkingLevel,
      },
      manifest.options,
    );
    console.log(
      `[Crowd-Control] Scout READY (${scoutState.runId}) — ${scoutState.resolvedModelId ?? "pending"}/${scoutState.resolvedThinkingLevel ?? "default"} | in=${scoutState.scout.telemetry.totalInputTokens} cache=${scoutState.scout.telemetry.totalCacheReadTokens} | ${formatCliDuration(scoutState.scout.durationMs)}`,
    );

    let finalState: MurderRunState = scoutState;
    try {
      console.log(`[Crowd-Control] Forking ${manifest.murder.length} Crows in parallel...`);
      await orchestrator.forkMurder(scoutState.runId, manifest.murder, {
        wait: false,
        allowFileOverlap: manifest.options?.allowFileOverlap,
        crowTimeoutMs: manifest.options?.crowTimeoutMs,
      });

      const seenStatuses = new Map<string, string>();
      while (true) {
        const res = await orchestrator.waitMurder(scoutState.runId, 2_000);
        finalState = res.state;
        for (const c of res.state.crows) {
          const prev = seenStatuses.get(c.taskId);
          if (prev !== c.status) {
            seenStatuses.set(c.taskId, c.status);
            const detail =
              c.durationMs !== undefined
                ? `${formatCliDuration(c.durationMs)}, ${formatSessionKvLabel(c)}, tools=${c.toolCalls.length}`
                : c.lastActivity ?? "";
            console.log(
              `[Crowd-Control]   ${c.taskId} -> ${c.status}${detail ? ` (${detail})` : ""}`,
            );
          }
        }
        if (res.done) break;
      }
    } finally {
      await orchestrator.closeRun(scoutState.runId);
    }

    console.log("");
    console.log(formatInspectReport(finalState));
    process.exitCode = finalState.status === "COMPLETED" ? 0 : 1;
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}

function isDirectCliEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const a = path.resolve(entry);
    const b = path.resolve(fileURLToPath(import.meta.url));
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

if (isDirectCliEntry()) {
  main().catch((err) => {
    console.error(`[Crowd-Control] Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
