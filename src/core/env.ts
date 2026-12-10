import { execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DoctorReport } from "./types.js";

export const MIN_AGY_VERSION = "1.5.23";

let cachedAgyKey: string | null = null;
let cachedAgyPath: string | null = null;

export function isWindowsShellShim(bin: string): boolean {
  return process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
}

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

function isRunnableFile(filePath: string): boolean {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    if (process.platform !== "win32") {
      accessSync(filePath, constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Pure-Node PATH lookup (never spawns `where.exe` / `which`, eliminating
 * visible console-window flickers on Windows during background polling).
 */
export function resolveCommandOnPath(cmd: string): string | null {
  const trimmed = cmd.trim();
  if (!trimmed) return null;

  if (path.isAbsolute(trimmed) || trimmed.includes("/") || trimmed.includes("\\")) {
    return isRunnableFile(trimmed) ? trimmed : null;
  }

  const rawPath = process.env.PATH ?? process.env.Path ?? "";
  const dirs = rawPath
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);

  if (process.platform === "win32") {
    const hasExt = Boolean(path.extname(trimmed));
    const pathextRaw = (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM")
      .split(";")
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.startsWith("."));
    const prioritizedExts = Array.from(
      new Set([".exe", ".cmd", ".bat", ".com", ...pathextRaw]),
    );

    let shimFallback: string | null = null;
    for (const dir of dirs) {
      if (hasExt) {
        const direct = path.join(dir, trimmed);
        if (isRunnableFile(direct)) return direct;
        continue;
      }
      for (const ext of prioritizedExts) {
        const candidate = path.join(dir, `${trimmed}${ext}`);
        if (!isRunnableFile(candidate)) continue;
        if (ext === ".exe" || ext === ".com") {
          return candidate;
        }
        if (!shimFallback) {
          shimFallback = candidate;
        }
      }
    }
    return shimFallback;
  }

  for (const dir of dirs) {
    const candidate = path.join(dir, trimmed);
    if (isRunnableFile(candidate)) return candidate;
  }
  return null;
}

export function findAgyBinary(explicitPath?: string): string | null {
  if (explicitPath) {
    if (existsSync(explicitPath)) return explicitPath;
    const resolved = resolveCommandOnPath(explicitPath);
    if (resolved) return resolved;
    return explicitPath;
  }

  const envKey = `${process.env.CROWD_CONTROL_AGY_BIN ?? ""}|${process.env.AGY_BIN ?? ""}|${process.env.PATH ?? process.env.Path ?? ""}`;
  if (cachedAgyKey === envKey && cachedAgyPath && existsSync(cachedAgyPath)) {
    return cachedAgyPath;
  }

  const fromEnv = process.env.CROWD_CONTROL_AGY_BIN || process.env.AGY_BIN;
  if (fromEnv && existsSync(fromEnv)) {
    cachedAgyKey = envKey;
    cachedAgyPath = fromEnv;
    return fromEnv;
  }

  const onPath = resolveCommandOnPath("agy");
  if (onPath) {
    cachedAgyKey = envKey;
    cachedAgyPath = onPath;
    return onPath;
  }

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
    if (existsSync(candidate)) {
      cachedAgyKey = envKey;
      cachedAgyPath = candidate;
      return candidate;
    }
  }

  cachedAgyKey = null;
  cachedAgyPath = null;
  return null;
}

function safeRunVersion(bin: string, args: string[]): { ok: boolean; stdout: string } {
  try {
    const useShell = isWindowsShellShim(bin);
    const stdout = execFileSync(bin, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 8000,
      shell: useShell,
      windowsHide: true,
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

  const bunPath = resolveCommandOnPath("bun");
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
