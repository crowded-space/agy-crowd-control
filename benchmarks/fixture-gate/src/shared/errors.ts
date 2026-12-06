export type GateErrorCode =
  | "VALIDATION_ERROR"
  | "CIRCUIT_OPEN"
  | "QUOTA_EXHAUSTED"
  | "RESERVATION_NOT_FOUND"
  | "RESERVATION_EXPIRED"
  | "CYCLE_DETECTED"
  | "UNKNOWN_DEPENDENCY"
  | "DUPLICATE_JOB"
  | "LEASE_INVALID"
  | "NOT_IMPLEMENTED";

export class GateError extends Error {
  public readonly code: GateErrorCode;
  public readonly retryable: boolean;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: GateErrorCode,
    message: string,
    opts?: { retryable?: boolean; details?: Record<string, unknown> },
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.retryable = opts?.retryable ?? false;
    this.details = opts?.details;
  }
}

export class ValidationError extends GateError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("VALIDATION_ERROR", message, { retryable: false, details });
  }
}

export class CircuitOpenError extends GateError {
  public readonly retryAfterMs: number;
  constructor(message: string, retryAfterMs: number, details?: Record<string, unknown>) {
    super("CIRCUIT_OPEN", message, { retryable: true, details: { retryAfterMs, ...details } });
    this.retryAfterMs = retryAfterMs;
  }
}

export class QuotaError extends GateError {
  constructor(
    code: "QUOTA_EXHAUSTED" | "RESERVATION_NOT_FOUND" | "RESERVATION_EXPIRED",
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(code, message, { retryable: code === "QUOTA_EXHAUSTED", details });
  }
}

export class SchedulerError extends GateError {
  constructor(
    code: "CYCLE_DETECTED" | "UNKNOWN_DEPENDENCY" | "DUPLICATE_JOB" | "LEASE_INVALID",
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(code, message, { retryable: false, details });
  }
}
