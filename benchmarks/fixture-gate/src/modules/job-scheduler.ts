import type { Clock } from "../shared/clock.js";
import { SystemClock } from "../shared/clock.js";
import { GateError } from "../shared/errors.js";
import type { JobRecord, JobSpec } from "../shared/types.js";

/**
 * Priority DAG Job Scheduler with cycle detection, lease management, and retry re-queuing.
 * See `docs/SPEC.md` Section 3.3.
 */
export class DagJobScheduler {
  protected readonly clock: Clock;

  constructor(clock: Clock = new SystemClock()) {
    this.clock = clock;
  }

  enqueue(_spec: JobSpec): JobRecord {
    throw new GateError("NOT_IMPLEMENTED", "DagJobScheduler.enqueue not implemented");
  }

  claimNext(_workerId: string, _leaseDurationMs: number): JobRecord | null {
    throw new GateError("NOT_IMPLEMENTED", "DagJobScheduler.claimNext not implemented");
  }

  complete(_jobId: string, _workerId: string, _result?: unknown): JobRecord {
    throw new GateError("NOT_IMPLEMENTED", "DagJobScheduler.complete not implemented");
  }

  fail(_jobId: string, _workerId: string, _errorMessage: string): JobRecord {
    throw new GateError("NOT_IMPLEMENTED", "DagJobScheduler.fail not implemented");
  }

  reclaimExpiredLeases(): string[] {
    throw new GateError("NOT_IMPLEMENTED", "DagJobScheduler.reclaimExpiredLeases not implemented");
  }

  getJob(_jobId: string): JobRecord | undefined {
    throw new GateError("NOT_IMPLEMENTED", "DagJobScheduler.getJob not implemented");
  }

  getTopologicalOrder(): string[] {
    throw new GateError("NOT_IMPLEMENTED", "DagJobScheduler.getTopologicalOrder not implemented");
  }
}
