import { ValidationError } from "./errors.js";
import type { CurrencyCode, RateLimitPolicy, RetryPolicy, TenantTier } from "./types.js";

export interface CurrencySpec {
  code: CurrencyCode;
  exponent: number;
  symbol: string;
  minorUnitName: string;
}

export const CURRENCY_SPECS: Record<CurrencyCode, CurrencySpec> = {
  USD: { code: "USD", exponent: 2, symbol: "$", minorUnitName: "cent" },
  EUR: { code: "EUR", exponent: 2, symbol: "€", minorUnitName: "cent" },
  GBP: { code: "GBP", exponent: 2, symbol: "£", minorUnitName: "penny" },
  JPY: { code: "JPY", exponent: 0, symbol: "¥", minorUnitName: "yen" },
  IDR: { code: "IDR", exponent: 2, symbol: "Rp", minorUnitName: "sen" },
  KWD: { code: "KWD", exponent: 3, symbol: "KD", minorUnitName: "fils" },
};

export const DEFAULT_TIER_RATE_LIMITS: Record<TenantTier, RateLimitPolicy> = {
  free: { limit: 60, windowMs: 60_000, burst: 10 },
  pro: { limit: 300, windowMs: 60_000, burst: 50 },
  enterprise: { limit: 1500, windowMs: 60_000, burst: 250 },
  internal: { limit: 10_000, windowMs: 60_000, burst: 2000 },
};

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 5,
  baseDelayMs: 1_000,
  maxDelayMs: 60_000,
  jitterRatio: 0.2,
};

export const DEFAULT_WEBHOOK_REPLAY_TOLERANCE_MS = 300_000; // 5 minutes
export const DEFAULT_STALE_PENDING_THRESHOLD_MS = 86_400_000; // 24 hours

export function resolveRateLimitPolicy(
  tier: TenantTier,
  override?: Partial<RateLimitPolicy>,
): RateLimitPolicy {
  const base = DEFAULT_TIER_RATE_LIMITS[tier];
  const merged: RateLimitPolicy = {
    limit: override?.limit ?? base.limit,
    windowMs: override?.windowMs ?? base.windowMs,
    burst: override?.burst ?? base.burst,
  };
  validateRateLimitPolicy(merged);
  return merged;
}

export function validateRateLimitPolicy(policy: RateLimitPolicy): void {
  if (!Number.isInteger(policy.limit) || policy.limit <= 0) {
    throw new ValidationError("RateLimitPolicy.limit must be a positive integer", { policy });
  }
  if (!Number.isInteger(policy.windowMs) || policy.windowMs <= 0) {
    throw new ValidationError("RateLimitPolicy.windowMs must be a positive integer", { policy });
  }
  if (!Number.isInteger(policy.burst) || policy.burst < 0) {
    throw new ValidationError("RateLimitPolicy.burst must be a non-negative integer", { policy });
  }
}

export function validateRetryPolicy(policy: RetryPolicy): void {
  if (!Number.isInteger(policy.maxAttempts) || policy.maxAttempts < 1 || policy.maxAttempts > 20) {
    throw new ValidationError("RetryPolicy.maxAttempts must be an integer in [1, 20]", { policy });
  }
  if (!Number.isInteger(policy.baseDelayMs) || policy.baseDelayMs <= 0) {
    throw new ValidationError("RetryPolicy.baseDelayMs must be a positive integer", { policy });
  }
  if (!Number.isInteger(policy.maxDelayMs) || policy.maxDelayMs < policy.baseDelayMs) {
    throw new ValidationError("RetryPolicy.maxDelayMs must be >= baseDelayMs", { policy });
  }
  if (!Number.isFinite(policy.jitterRatio) || policy.jitterRatio < 0 || policy.jitterRatio > 0.5) {
    throw new ValidationError("RetryPolicy.jitterRatio must be in [0, 0.5]", { policy });
  }
}

export function formatMoneyMinor(amountMinor: number, currency: CurrencyCode): string {
  const spec = CURRENCY_SPECS[currency];
  if (!Number.isInteger(amountMinor)) {
    throw new ValidationError(`amountMinor must be an integer, got ${amountMinor}`);
  }
  const sign = amountMinor < 0 ? "-" : "";
  const abs = Math.abs(amountMinor);
  if (spec.exponent === 0) {
    return `${sign}${spec.symbol}${abs}`;
  }
  const factor = 10 ** spec.exponent;
  const whole = Math.floor(abs / factor);
  const frac = String(abs % factor).padStart(spec.exponent, "0");
  return `${sign}${spec.symbol}${whole}.${frac}`;
}
