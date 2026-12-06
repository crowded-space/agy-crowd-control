import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DoctorReport } from "./types.js";

export const MIN_AGY_VERSION = "1.5.23";

export function parseSemver(raw: string): [number, number, number] | null {
  const match = raw.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function isVersionAtLeast(actual: string, minimum: string): boolean {
  const a = parseSemver(actual);
  const b = parseSemver(minimum);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return true;
}

export function getInstallCommand(platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    return "irm https://antigravity.google/cli/install.ps1 | iex";
  }
  return "curl -fsSL https://antigravity.google/cli/install.sh | bash";
}

function tryWhich(cmd: string): string | null {
  try {
    const tool = process.platform === "win32" ? "where" : "which";
    const out = execFileSync(tool, [cmd], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 4000,
    }).trim();
    const lines = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (process.platform === "win32" && lines.length > 1) {
      const exe = lines.find((l) => /\.exe$/i.test(l));
      if (exe) return exe;
      const cmdShim = lines.find((l) => /\.(cmd|bat)$/i.test(l));
      if (cmdShim) return cmdShim;
    }
    return lines[0] ?? null;
  } catch {
    return null;
  }
}

export function findAgyBinary(explicitPath?: string): string | null {
  if (explicitPath) {
    if (existsSync(explicitPath)) return explicitPath;
    const resolved = tryWhich(explicitPath);
    if (resolved) return resolved;
    return explicitPath;
  }

  const fromEnv = process.env.CROWD_CONTROL_AGY_BIN || process.env.AGY_BIN;
  if (fromEnv && existsSync(fromEnv)) {
    return fromEnv;
  }

  const onPath = tryWhich("agy");
  if (onPath) return onPath;

  const home = os.homedir();
  const candidates =
    process.platform === "win32"
      ? [
          path.join(process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "agy", "bin", "agy.exe"),
          path.join(home, ".local", "bin", "agy.exe"),
          path.join(home, ".gemini", "bin", "agy.exe"),
        ]
      : [
          path.join(home, ".local", "bin", "agy"),
          "/usr/local/bin/agy",
          "/opt/homebrew/bin/agy",
        ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }

  return null;
}

function safeRunVersion(bin: string, args: string[]): { ok: boolean; stdout: string } {
  try {
    const useShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
    const stdout = execFileSync(bin, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 8000,
      shell: useShell,
    });
    return { ok: true, stdout: stdout.trim() };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string };
    return { ok: false, stdout: `${e.stdout ?? ""}\n${e.stderr ?? ""}`.trim() };
  }
}

export function runDoctor(explicitAgyPath?: string): DoctorReport {
  const platform = process.platform;
  const installCommand = getInstallCommand(platform);
  const issues: string[] = [];

  const bunPath = tryWhich("bun");
  const bunVersion = bunPath ? safeRunVersion(bunPath, ["--version"]).stdout : undefined;

  const agyPath = findAgyBinary(explicitAgyPath);
  let agyVersion: string | undefined;
  let versionOk = false;
  let acpSupported = false;

  if (!agyPath) {
    issues.push(
      `Antigravity CLI (\`agy\`) was not found on PATH or standard install directories. Install it with: ${installCommand}`,
    );
  } else {
    const verRes = safeRunVersion(agyPath, ["--version"]);
    if (verRes.ok && verRes.stdout) {
      agyVersion = verRes.stdout.split(/\r?\n/)[0]?.trim();
      versionOk = isVersionAtLeast(agyVersion, MIN_AGY_VERSION);
      if (!versionOk) {
        issues.push(
          `Found agy ${agyVersion}, but v${MIN_AGY_VERSION}+ is required for ACP session/fork.`,
        );
      }
    } else {
      issues.push(`Found agy at ${agyPath}, but \`agy --version\` failed.`);
    }

    const acpRes = safeRunVersion(agyPath, ["acp", "--help"]);
    acpSupported = acpRes.ok;
    if (!acpSupported) {
      issues.push(`\`agy acp --help\` did not succeed at ${agyPath}.`);
    }
  }

  return {
    ok: Boolean(agyPath && versionOk && acpSupported),
    platform,
    agyFound: Boolean(agyPath),
    agyPath: agyPath ?? undefined,
    agyVersion,
    agyMinVersion: MIN_AGY_VERSION,
    versionOk,
    acpSupported,
    nodeVersion: process.version,
    bunVersion,
    installCommand,
    authHint: "Sign in once with `agy` or `agy acp --login` (reuses your Antigravity keyring credentials).",
    issues,
  };
}

export function getDefaultDataDir(override?: string): string {
  if (override) return path.resolve(override);
  if (process.env.CROWD_CONTROL_DATA_DIR) {
    return path.resolve(process.env.CROWD_CONTROL_DATA_DIR);
  }
  if (process.env.PLUGIN_DATA) {
    return path.resolve(process.env.PLUGIN_DATA);
  }
  return path.join(os.homedir(), ".gemini", "crowd-control");
}
