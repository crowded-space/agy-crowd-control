export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitBreakerConfig {
  /** Number of failures within `failureWindowMs` to trip CLOSED -> OPEN */
  failureThreshold: number;
  /** Sliding failure observation window in ms */
  failureWindowMs: number;
  /** Cooldown duration in ms before OPEN transitions to HALF_OPEN */
  openCooldownMs: number;
  /** Consecutive successes required in HALF_OPEN to transition back to CLOSED */
  halfOpenSuccessThreshold: number;
  /** Max concurrent in-flight probes allowed in HALF_OPEN (default 1) */
  halfOpenMaxProbes?: number;
}

export interface CircuitSnapshot {
  serviceKey: string;
  state: CircuitState;
  failuresInWindow: number;
  halfOpenSuccesses: number;
  openedAtMs: number | null;
  nextProbeAtMs: number | null;
  totalAllowed: number;
  totalRejected: number;
}

export interface BucketConfig {
  /** Max token capacity */
  capacity: number;
  /** Tokens added per second (must be > 0) */
  refillPerSecond: number;
  /** Reservation TTL in ms (default 30_000) */
  reservationTtlMs?: number;
}

export interface ReservationHandle {
  reservationId: string;
  tenantId: string;
  amount: number;
  createdAtMs: number;
  expiresAtMs: number;
  status: "ACTIVE" | "COMMITTED" | "RELEASED" | "EXPIRED";
}

export interface BucketSnapshot {
  tenantId: string;
  availableTokens: number;
  reservedTokens: number;
  capacity: number;
  refillPerSecond: number;
}

export type JobStatus = "PENDING" | "RUNNING" | "COMPLETED" | "FAILED";

export interface JobSpec {
  jobId: string;
  priority: number; // Higher number = higher priority
  dependsOn: string[];
  payload?: Record<string, unknown>;
  maxRetries?: number;
}

export interface JobRecord {
  jobId: string;
  priority: number;
  dependsOn: string[];
  status: JobStatus;
  attempts: number;
  maxRetries: number;
  leaseOwner: string | null;
  leaseExpiresAtMs: number | null;
  result?: unknown;
  lastError?: string;
}
