export type StreamErrorCode =
  | "VALIDATION_ERROR"
  | "POLICY_CONFLICT"
  | "NOT_IMPLEMENTED";

export class StreamError extends Error {
  public readonly code: StreamErrorCode;
  public readonly details?: Record<string, unknown>;
  constructor(code: StreamErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends StreamError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("VALIDATION_ERROR", message, details);
  }
}
