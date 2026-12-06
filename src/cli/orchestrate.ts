#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { runDoctor } from "../core/env.js";
import { MurderOrchestrator } from "../core/orchestrator.js";
import {
  DEFAULT_MURDER_PROFILE,
  MURDER_PROFILE_PRESETS,
  type MurderManifest,
} from "../core/types.js";

function printHelp(): void {
  console.log(`
Crow[d]-Control CLI — Master -> Scout -> Fork -> Murder (Crows) over agy acp

Usage:
  orchestrate doctor [--agy <path>] [--json]
  orchestrate run <manifest.json> [--profile "Hydrogen;High"] [--json]
  orchestrate list [--limit 20] [--json]
  orchestrate inspect <run-id> [--json]

Profiles:
  Hydrogen;High    (Default — Recommended)
  Hydrogen;Medium  (Low Profile)
  Hydrogen;xHigh   (Extra)
`);
}

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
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
    const limit = Number(getFlag(args, "--limit") ?? 20);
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
      const hit = r.avgTurn1CacheHitPct !== null ? `${r.avgTurn1CacheHitPct}%` : "—";
      console.log(
        `${r.runId}  ${r.status.padEnd(14)}  ${r.profile.padEnd(15)}  crows=${r.crowCount}  turn1_hit=${hit}`,
      );
    }
    return;
  }

  if (cmd === "inspect") {
    const runId = args[1];
    if (!runId) {
      console.error("Usage: orchestrate inspect <run-id>");
      process.exit(1);
    }
    const run = orchestrator.getRunState(runId);
    if (!run) {
      console.error(`Run not found: ${runId}`);
      process.exit(1);
    }
    console.log(JSON.stringify(run, null, 2));
    return;
  }

  if (cmd === "run") {
    const manifestPath = args[1];
    if (!manifestPath) {
      console.error("Usage: orchestrate run <manifest.json> [--profile \"Hydrogen;High\"]");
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

    if (!jsonMode) {
      console.log(`[Crowd-Control] Launching Scout + Murder (${manifest.profile})...`);
    }

    const finalState = await orchestrator.runManifest(manifest);

    if (jsonMode) {
      console.log(JSON.stringify(finalState, null, 2));
    } else {
      console.log(`\nRun: ${finalState.runId} | Status: ${finalState.status}`);
      console.log(`Dashboard: ${finalState.dashboardPath}`);
      console.log(
        `Scout: ${finalState.scout.status} (in=${finalState.scout.telemetry.totalInputTokens}, cache=${finalState.scout.telemetry.totalCacheReadTokens})`,
      );
      for (const c of finalState.crows) {
        const hit =
          c.telemetry.turn1CacheHitPct !== null
            ? `${c.telemetry.turn1CacheHitPct.toFixed(1)}%`
            : "N/A";
        console.log(
          `  - ${c.taskId} [${c.status}] Turn-1 KV Hit=${hit} | ${c.report?.result ?? c.error ?? c.lastActivity ?? ""}`,
        );
      }
    }

    process.exitCode = finalState.status === "COMPLETED" ? 0 : 1;
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}

main().catch((err) => {
  console.error(`[Crowd-Control] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
