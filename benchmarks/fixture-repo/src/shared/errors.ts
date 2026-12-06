export type CorvusErrorCode =
  | "VALIDATION_ERROR"
  | "LEDGER_UNBALANCED"
  | "LEDGER_NEGATIVE_BALANCE"
  | "LEDGER_DUPLICATE_IDEMPOTENCY"
  | "LEDGER_ACCOUNT_NOT_FOUND"
  | "LEDGER_CURRENCY_MISMATCH"
  | "RATE_LIMIT_EXCEEDED"
  | "RECONCILIATION_CONFLICT"
  | "WEBHOOK_SIGNATURE_INVALID"
  | "WEBHOOK_TIMESTAMP_EXPIRED"
  | "WEBHOOK_HEADER_MISSING"
  | "NOT_IMPLEMENTED";

export class CorvusError extends Error {
  public readonly code: CorvusErrorCode;
  public readonly httpStatus: number;
  public readonly retryable: boolean;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: CorvusErrorCode,
    message: string,
    opts?: { httpStatus?: number; retryable?: boolean; details?: Record<string, unknown> },
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.httpStatus = opts?.httpStatus ?? 500;
    this.retryable = opts?.retryable ?? false;
    this.details = opts?.details;
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      httpStatus: this.httpStatus,
      retryable: this.retryable,
      details: this.details ?? {},
    };
  }
}

export class ValidationError extends CorvusError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("VALIDATION_ERROR", message, { httpStatus: 400, retryable: false, details });
  }
}

export class LedgerInvariantError extends CorvusError {
  constructor(
    code:
      | "LEDGER_UNBALANCED"
      | "LEDGER_NEGATIVE_BALANCE"
      | "LEDGER_DUPLICATE_IDEMPOTENCY"
      | "LEDGER_ACCOUNT_NOT_FOUND"
      | "LEDGER_CURRENCY_MISMATCH",
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(code, message, { httpStatus: 422, retryable: false, details });
  }
}

export class RateLimitExceededError extends CorvusError {
  public readonly retryAfterMs: number;
  public readonly resetAtMs: number;

  constructor(
    message: string,
    params: { retryAfterMs: number; resetAtMs: number; tenantId: string; routeKey: string },
  ) {
    super("RATE_LIMIT_EXCEEDED", message, {
      httpStatus: 429,
      retryable: true,
      details: params,
    });
    this.retryAfterMs = params.retryAfterMs;
    this.resetAtMs = params.resetAtMs;
  }
}

export class ReconciliationError extends CorvusError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("RECONCILIATION_CONFLICT", message, { httpStatus: 409, retryable: false, details });
  }
}

export class WebhookSignatureError extends CorvusError {
  constructor(
    code: "WEBHOOK_SIGNATURE_INVALID" | "WEBHOOK_TIMESTAMP_EXPIRED" | "WEBHOOK_HEADER_MISSING",
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(code, message, { httpStatus: 401, retryable: false, details });
  }
}
