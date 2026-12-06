import type { Clock } from "../shared/clock.js";
import { SystemClock } from "../shared/clock.js";
import { CorvusError } from "../shared/errors.js";
import type { RateLimitCheckInput, RateLimitDecision } from "../shared/types.js";

/**
 * Sliding-window rate limiter with burst allowance and tenant tier overrides.
 * See `docs/SPEC.md` Section 3.1 for full behavioral requirements.
 */
export class SlidingWindowRateLimiter {
  protected readonly clock: Clock;

  constructor(clock: Clock = new SystemClock()) {
    this.clock = clock;
  }

  /**
   * Evaluates and (if allowed) consumes `cost` (default 1) units for `(tenantId, routeKey)`.
   * Does NOT throw when over limit; returns `{ allowed: false, retryAfterMs, ... }`.
   */
  check(_input: RateLimitCheckInput): RateLimitDecision {
    throw new CorvusError("NOT_IMPLEMENTED", "SlidingWindowRateLimiter.check is not implemented");
  }

  /**
   * Same as `check`, except throws `RateLimitExceededError` when `!decision.allowed`.
   */
  consumeOrThrow(_input: RateLimitCheckInput): RateLimitDecision {
    throw new CorvusError("NOT_IMPLEMENTED", "SlidingWindowRateLimiter.consumeOrThrow is not implemented");
  }

  /**
   * Clears recorded hits for a specific `(tenantId, routeKey)` bucket, or all buckets for `tenantId` if `routeKey` is omitted.
   */
  reset(_tenantId: string, _routeKey?: string): void {
    throw new CorvusError("NOT_IMPLEMENTED", "SlidingWindowRateLimiter.reset is not implemented");
  }

  /**
   * Returns current snapshot without consuming quota.
   */
  peek(_input: RateLimitCheckInput): RateLimitDecision {
    throw new CorvusError("NOT_IMPLEMENTED", "SlidingWindowRateLimiter.peek is not implemented");
  }
}
