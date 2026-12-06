import type { Clock } from "../shared/clock.js";
import { SystemClock } from "../shared/clock.js";
import { GateError } from "../shared/errors.js";
import type { BucketConfig, BucketSnapshot, ReservationHandle } from "../shared/types.js";

/**
 * Continuous-Refill Reservable Token Bucket with TTL expiration and rollback.
 * See `docs/SPEC.md` Section 3.2.
 */
export class ReservableTokenBucket {
  protected readonly clock: Clock;

  constructor(clock: Clock = new SystemClock()) {
    this.clock = clock;
  }

  configureTenant(_tenantId: string, _config: BucketConfig): void {
    throw new GateError("NOT_IMPLEMENTED", "ReservableTokenBucket.configureTenant not implemented");
  }

  consume(_tenantId: string, _amount: number): BucketSnapshot {
    throw new GateError("NOT_IMPLEMENTED", "ReservableTokenBucket.consume not implemented");
  }

  reserve(_tenantId: string, _amount: number): ReservationHandle {
    throw new GateError("NOT_IMPLEMENTED", "ReservableTokenBucket.reserve not implemented");
  }

  commit(_reservationId: string): ReservationHandle {
    throw new GateError("NOT_IMPLEMENTED", "ReservableTokenBucket.commit not implemented");
  }

  release(_reservationId: string): ReservationHandle {
    throw new GateError("NOT_IMPLEMENTED", "ReservableTokenBucket.release not implemented");
  }

  getSnapshot(_tenantId: string): BucketSnapshot {
    throw new GateError("NOT_IMPLEMENTED", "ReservableTokenBucket.getSnapshot not implemented");
  }
}
