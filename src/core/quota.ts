import { execFile } from "node:child_process";
import { findAgyBinary } from "./env.js";
import type { QuotaBucket, QuotaSnapshot } from "./types.js";

interface RawUsageBucket {
  id?: string;
  name?: string;
  description?: string;
  window?: string;
  remaining_fraction?: number;
  reset_time?: string;
}

interface RawUsagePayload {
  command?: {
    data?: {
      groups?: Array<{
        name?: string;
        buckets?: RawUsageBucket[];
      }>;
    };
  };
}

function toBucket(raw: RawUsageBucket | undefined, fallbackId: string): QuotaBucket | null {
  if (!raw || typeof raw.remaining_fraction !== "number" || !Number.isFinite(raw.remaining_fraction)) {
    return null;
  }
  const clamped = Math.max(0, Math.min(1, raw.remaining_fraction));
  const resetAt =
    raw.reset_time && !raw.reset_time.startsWith("1970-01-01") ? raw.reset_time : undefined;
  return {
    id: raw.id || fallbackId,
    remainingPct: Number((clamped * 100).toFixed(1)),
    resetAt,
    description: raw.description,
  };
}

/**
 * Pure parser for `agy -p /usage --output-format json`.
 * Extracts Gemini Models 5-hour and weekly quota buckets cleanly.
 */
export function parseAgyUsageOutput(raw: string, capturedAt = new Date().toISOString()): QuotaSnapshot | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const start = trimmed.indexOf("{");
  if (start < 0) return null;

  try {
    const parsed = JSON.parse(trimmed.slice(start)) as RawUsagePayload;
    const groups = parsed.command?.data?.groups ?? [];
    if (groups.length === 0) return null;

    const gemini =
      groups.find((g) => (g.name ?? "").toLowerCase().includes("gemini")) ?? groups[0];
    const buckets = gemini?.buckets ?? [];

    const fiveHour = toBucket(
      buckets.find((b) => b.id === "gemini-5h" || b.window === "5h"),
      "gemini-5h",
    );
    const weekly = toBucket(
      buckets.find((b) => b.id === "gemini-weekly" || b.window === "weekly"),
      "gemini-weekly",
    );

    if (!fiveHour && !weekly) return null;
    return {
      capturedAt,
      fiveHour,
      weekly,
    };
  } catch {
    return null;
  }
}

/**
 * Runs `agy -p /usage --output-format json` asynchronously without consuming model tokens
 * or spawning recursive MCP servers (`CROWD_CONTROL_CHILD=1`).
 */
export async function fetchLiveQuota(options?: {
  agyCommand?: string;
  timeoutMs?: number;
}): Promise<QuotaSnapshot | null> {
  const agyBin = options?.agyCommand ?? findAgyBinary();
  if (!agyBin) return null;

  const useShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(agyBin);
  const timeoutMs = options?.timeoutMs ?? 15_000;

  return new Promise((resolve) => {
    execFile(
      agyBin,
      ["-p", "/usage", "--output-format", "json"],
      {
        encoding: "utf8",
        timeout: timeoutMs,
        shell: useShell,
        windowsHide: true,
        env: {
          ...process.env,
          CROWD_CONTROL_CHILD: "1",
        },
      },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(null);
          return;
        }
        resolve(parseAgyUsageOutput(stdout));
      },
    );
  });
}

export class LiveQuotaCache {
  private cached: QuotaSnapshot | null = null;
  private cachedAtMs = 0;
  private inFlight: Promise<QuotaSnapshot | null> | null = null;
  private readonly ttlMs: number;
  private readonly agyCommand?: string;

  constructor(options?: { ttlMs?: number; agyCommand?: string }) {
    this.ttlMs = options?.ttlMs ?? 30_000;
    this.agyCommand = options?.agyCommand;
  }

  peek(): QuotaSnapshot | null {
    return this.cached;
  }

  async get(force = false): Promise<QuotaSnapshot | null> {
    const now = Date.now();
    if (!force && this.cached && now - this.cachedAtMs < this.ttlMs) {
      return this.cached;
    }
    if (this.inFlight) {
      return this.inFlight;
    }
    this.inFlight = fetchLiveQuota({ agyCommand: this.agyCommand })
      .then((snap) => {
        if (snap) {
          this.cached = snap;
          this.cachedAtMs = Date.now();
        }
        return this.cached;
      })
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }
}
