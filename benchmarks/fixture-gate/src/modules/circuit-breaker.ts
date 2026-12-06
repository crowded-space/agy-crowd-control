import type { Clock } from "../shared/clock.js";
import { SystemClock } from "../shared/clock.js";
import { GateError } from "../shared/errors.js";
import type { CircuitBreakerConfig, CircuitSnapshot } from "../shared/types.js";

/**
 * 3-State Resilience Circuit Breaker (`CLOSED` / `OPEN` / `HALF_OPEN`).
 * See `docs/SPEC.md` Section 3.1.
 */
export class CircuitBreakerRegistry {
  protected readonly clock: Clock;

  constructor(clock: Clock = new SystemClock()) {
    this.clock = clock;
  }

  register(_serviceKey: string, _config: CircuitBreakerConfig): void {
    throw new GateError("NOT_IMPLEMENTED", "CircuitBreakerRegistry.register not implemented");
  }

  async execute<T>(_serviceKey: string, _fn: () => Promise<T> | T): Promise<T> {
    throw new GateError("NOT_IMPLEMENTED", "CircuitBreakerRegistry.execute not implemented");
  }

  recordSuccess(_serviceKey: string): CircuitSnapshot {
    throw new GateError("NOT_IMPLEMENTED", "CircuitBreakerRegistry.recordSuccess not implemented");
  }

  recordFailure(_serviceKey: string): CircuitSnapshot {
    throw new GateError("NOT_IMPLEMENTED", "CircuitBreakerRegistry.recordFailure not implemented");
  }

  getSnapshot(_serviceKey: string): CircuitSnapshot {
    throw new GateError("NOT_IMPLEMENTED", "CircuitBreakerRegistry.getSnapshot not implemented");
  }

  reset(_serviceKey: string): void {
    throw new GateError("NOT_IMPLEMENTED", "CircuitBreakerRegistry.reset not implemented");
  }
}
