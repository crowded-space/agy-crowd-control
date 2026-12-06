/**
 * Gemini 4 Standard Paid-Tier API Cost Emulation (`benchmarks/pricing.ts`)
 *
 * Replaces noisy rolling-window `/usage` quota deltas with exact, deterministic
 * USD cost emulation derived directly from synchronous per-session wire telemetry
 * (`inputTokens`, `cacheReadTokens`, `outputTokens`) at official Gemini 4 API rates:
 *
 *   - Gemini 4 Neon (`gemini-4-neon`):
 *       Uncached Input: $3.00 / 1M  |  Cached Read (95% off): $0.15  / 1M  |  Output (incl. thinking): $15.00 / 1M
 *   - Gemini 4 Hydrogen (`gemini-4-hydrogen`):
 *       Uncached Input: $1.50 / 1M  |  Cached Read (95% off): $0.075 / 1M  |  Output (incl. thinking): $7.50  / 1M
 *   - Gemini 4 Carbon (`gemini-4-carbon`):
 *       Uncached Input: $4.00 / 1M  |  Cached Read (95% off): $0.20  / 1M  |  Output (incl. thinking): $20.00 / 1M
 */

export interface ModelApiRates {
  tier: "neon" | "hydrogen" | "carbon";
  label: string;
  uncachedInputPerMillion: number;
  cachedReadPerMillion: number;
  outputPerMillion: number;
}

export const GEMINI_4_API_RATES: Record<"neon" | "hydrogen" | "carbon", ModelApiRates> = {
  neon: {
    tier: "neon",
    label: "Gemini 4 Neon",
    uncachedInputPerMillion: 3.0,
    cachedReadPerMillion: 0.15,
    outputPerMillion: 15.0,
  },
  hydrogen: {
    tier: "hydrogen",
    label: "Gemini 4 Hydrogen",
    uncachedInputPerMillion: 1.5,
    cachedReadPerMillion: 0.075,
    outputPerMillion: 7.5,
  },
  carbon: {
    tier: "carbon",
    label: "Gemini 4 Carbon",
    uncachedInputPerMillion: 4.0,
    cachedReadPerMillion: 0.2,
    outputPerMillion: 20.0,
  },
};

export interface TokenUsageTuple {
  uncachedInputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}

export interface CostBreakdownUsd {
  uncachedInputUsd: number;
  cacheReadUsd: number;
  outputUsd: number;
  totalUsd: number;
}

export interface ArmEmulatedCostUsd {
  /** Exact attributed Master (main session) cost; for inline orchestrator this is the 100% Neon upper bound */
  mainUsd: CostBreakdownUsd;
  /** Exact attributed Murder (Scout + Crows) cost at Hydrogen (or configured Crow tier) rates */
  murderUsd: CostBreakdownUsd;
  /** Combined breakdown (uncached input, cached read, output, total) */
  combinedUsd: CostBreakdownUsd;
  /**
   * For Arm 1 (`gemini-pro-orchestrator-neon`), `agy -p` returns a single aggregate usage tuple
   * without splitting internal Neon planner vs. Hydrogen executor turns. We therefore emit exact
   * bounds plus the 50/50 reference blend alongside the 100% Neon upper bound (`combinedUsd`).
   */
  inlineOrchestratorBounds?: {
    neon100Usd: number;
    blend50Usd: number;
    hydrogen100Usd: number;
  };
}

export interface ProjectedArm2StarCostUsd {
  savedUncachedTokens: number;
  /** Net USD saved by shifting `savedUncachedTokens` from Hydrogen uncached ($1.50/1M) to cached ($0.075/1M) */
  savedUsd: number;
  projectedBreakdownUsd: CostBreakdownUsd;
  projectedTotalUsd: number;
}

export function resolveModelRates(modelOrProfile: string | null | undefined): ModelApiRates {
  const s = (modelOrProfile ?? "").toLowerCase();
  if (s.includes("hydrogen")) return GEMINI_4_API_RATES.hydrogen;
  if (s.includes("carbon")) return GEMINI_4_API_RATES.carbon;
  return GEMINI_4_API_RATES.neon;
}

export function calculateTokenCostUsd(
  usage: TokenUsageTuple,
  rates: ModelApiRates,
): CostBreakdownUsd {
  const uncachedInputUsd = (usage.uncachedInputTokens / 1_000_000) * rates.uncachedInputPerMillion;
  const cacheReadUsd = (usage.cacheReadTokens / 1_000_000) * rates.cachedReadPerMillion;
  const outputUsd = (usage.outputTokens / 1_000_000) * rates.outputPerMillion;
  return {
    uncachedInputUsd,
    cacheReadUsd,
    outputUsd,
    totalUsd: uncachedInputUsd + cacheReadUsd + outputUsd,
  };
}

export function addCostBreakdowns(a: CostBreakdownUsd, b: CostBreakdownUsd): CostBreakdownUsd {
  return {
    uncachedInputUsd: a.uncachedInputUsd + b.uncachedInputUsd,
    cacheReadUsd: a.cacheReadUsd + b.cacheReadUsd,
    outputUsd: a.outputUsd + b.outputUsd,
    totalUsd: a.totalUsd + b.totalUsd,
  };
}

export function zeroCostBreakdown(): CostBreakdownUsd {
  return { uncachedInputUsd: 0, cacheReadUsd: 0, outputUsd: 0, totalUsd: 0 };
}

export interface CostEmulationInputRecord {
  arm: "inline" | "poc" | "oc";
  mainModel: string;
  crowProfile: string | null;
  main: {
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
  };
  murder: {
    scoutInputTokens: number;
    scoutCacheReadTokens: number;
    scoutOutputTokens: number;
    scoutContextTokens: number;
    crowCount: number;
    crowInputTokens: number;
    crowCacheReadTokens: number;
    crowOutputTokens: number;
  } | null;
}

export function emulateArmCostUsd(record: CostEmulationInputRecord): ArmEmulatedCostUsd {
  const mainRates = resolveModelRates(record.mainModel);
  const mainUsage: TokenUsageTuple = {
    uncachedInputTokens: record.main.inputTokens,
    cacheReadTokens: record.main.cacheReadTokens,
    outputTokens: record.main.outputTokens,
  };
  const mainUsd = calculateTokenCostUsd(mainUsage, mainRates);

  const murderRates = resolveModelRates(record.crowProfile ?? "Hydrogen");
  const murderUsd = record.murder
    ? calculateTokenCostUsd(
        {
          uncachedInputTokens: record.murder.scoutInputTokens + record.murder.crowInputTokens,
          cacheReadTokens: record.murder.scoutCacheReadTokens + record.murder.crowCacheReadTokens,
          outputTokens: record.murder.scoutOutputTokens + record.murder.crowOutputTokens,
        },
        murderRates,
      )
    : zeroCostBreakdown();

  const combinedUsd = addCostBreakdowns(mainUsd, murderUsd);

  if (record.arm === "inline" && record.mainModel.toLowerCase().includes("orchestrator")) {
    const neon100Usd = calculateTokenCostUsd(mainUsage, GEMINI_4_API_RATES.neon).totalUsd;
    const hydrogen100Usd = calculateTokenCostUsd(mainUsage, GEMINI_4_API_RATES.hydrogen).totalUsd;
    const blend50Usd = (neon100Usd + hydrogen100Usd) / 2;
    return {
      mainUsd,
      murderUsd,
      combinedUsd,
      inlineOrchestratorBounds: {
        neon100Usd,
        blend50Usd,
        hydrogen100Usd,
      },
    };
  }

  return {
    mainUsd,
    murderUsd,
    combinedUsd,
  };
}

/**
 * Compute Arm 2* projected USD cost assuming upstream cross-fork Turn-1 KV cache sharing
 * (`max(0, scoutContextTokens - 2050) * crowCount` tokens move from Hydrogen uncached to cached).
 */
export function projectArm2StarCostUsd(
  record: CostEmulationInputRecord,
  trailingRecomputeTokens = 2_050,
): ProjectedArm2StarCostUsd {
  const actual = emulateArmCostUsd(record);
  if (!record.murder || record.murder.crowCount <= 0) {
    return {
      savedUncachedTokens: 0,
      savedUsd: 0,
      projectedBreakdownUsd: actual.combinedUsd,
      projectedTotalUsd: actual.combinedUsd.totalUsd,
    };
  }

  const scoutCtx = record.murder.scoutContextTokens || record.murder.scoutInputTokens;
  const savedUncachedTokens = Math.max(0, scoutCtx - trailingRecomputeTokens) * record.murder.crowCount;
  const crowRates = resolveModelRates(record.crowProfile ?? "Hydrogen");

  const uncachedSavingsUsd = (savedUncachedTokens / 1_000_000) * crowRates.uncachedInputPerMillion;
  const extraCacheReadUsd = (savedUncachedTokens / 1_000_000) * crowRates.cachedReadPerMillion;
  const netSavedUsd = uncachedSavingsUsd - extraCacheReadUsd;

  const projectedBreakdownUsd: CostBreakdownUsd = {
    uncachedInputUsd: Math.max(0, actual.combinedUsd.uncachedInputUsd - uncachedSavingsUsd),
    cacheReadUsd: actual.combinedUsd.cacheReadUsd + extraCacheReadUsd,
    outputUsd: actual.combinedUsd.outputUsd,
    totalUsd: Math.max(0, actual.combinedUsd.totalUsd - netSavedUsd),
  };

  return {
    savedUncachedTokens,
    savedUsd: netSavedUsd,
    projectedBreakdownUsd,
    projectedTotalUsd: projectedBreakdownUsd.totalUsd,
  };
}

/**
 * Given Arm 1's 100%-Hydrogen lower-bound cost (`C_H2`) and another arm's exact cost (`C_arm`),
 * return the break-even Neon token share `p*` in Arm 1 above which `C_arm < Cost(Arm 1, p)`.
 * Because Gemini 4 Neon is exactly 2.0x Hydrogen across uncached input, cached read, and output:
 *   Cost(Arm 1, p) = C_H2 * (1 + p)  =>  p* = (C_arm - C_H2) / C_H2.
 */
export function computeInlineNeonBreakevenShare(
  armCostUsd: number,
  inlineHydrogen100Usd: number,
): number {
  if (inlineHydrogen100Usd <= 0) return 0;
  return (armCostUsd - inlineHydrogen100Usd) / inlineHydrogen100Usd;
}

export function fmtUsd(usd: number, decimals = 4): string {
  return `$${usd.toFixed(decimals)}`;
}
