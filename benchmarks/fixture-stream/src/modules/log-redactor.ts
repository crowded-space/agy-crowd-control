import { StreamError } from "../shared/errors.js";
import type { RedactionOptions, RedactionResult } from "../shared/types.js";

/**
 * Deterministic Structural PII & Secret Log Redactor.
 * See `docs/SPEC.md` Section 3.1.
 */
export class LogRedactor {
  constructor(_options?: RedactionOptions) {}

  redactText(_text: string): RedactionResult<string> {
    throw new StreamError("NOT_IMPLEMENTED", "LogRedactor.redactText not implemented");
  }

  redactObject<T>(_input: T): RedactionResult<T> {
    throw new StreamError("NOT_IMPLEMENTED", "LogRedactor.redactObject not implemented");
  }
}
