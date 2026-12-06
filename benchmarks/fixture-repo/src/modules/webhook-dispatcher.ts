import type { Clock } from "../shared/clock.js";
import { SystemClock } from "../shared/clock.js";
import { CorvusError } from "../shared/errors.js";
import type {
  DeadLetterRecord,
  RetryPlanEntry,
  RetryPolicy,
  SignedWebhookEnvelope,
  WebhookPayload,
} from "../shared/types.js";

/**
 * HMAC-SHA256 webhook signer, verifier, exponential-backoff retry planner, and dead-letter store.
 * See `docs/SPEC.md` Section 3.3 for full behavioral requirements.
 */
export class WebhookDispatcher {
  protected readonly clock: Clock;

  constructor(clock: Clock = new SystemClock()) {
    this.clock = clock;
  }

  /**
   * Produces a canonical JSON body and HMAC-SHA256 signature headers (`t=<sec>,v1=<hex>`).
   */
  sign(_payload: WebhookPayload, _secret: string): SignedWebhookEnvelope {
    throw new CorvusError("NOT_IMPLEMENTED", "WebhookDispatcher.sign is not implemented");
  }

  /**
   * Verifies `X-Corvus-Timestamp` freshness and `X-Corvus-Signature` using timing-safe comparison.
   * Throws `WebhookSignatureError` on missing headers, expired/future timestamp, or invalid signature.
   */
  verify(
    _body: string,
    _headers: Record<string, string | undefined>,
    _secret: string,
    _toleranceMs?: number,
  ): WebhookPayload {
    throw new CorvusError("NOT_IMPLEMENTED", "WebhookDispatcher.verify is not implemented");
  }

  /**
   * Computes a deterministic exponential-backoff retry schedule bounded by `maxDelayMs` and `jitterRatio`.
   */
  planRetries(
    _eventId: string,
    _policy?: Partial<RetryPolicy>,
    _startAtMs?: number,
  ): RetryPlanEntry[] {
    throw new CorvusError("NOT_IMPLEMENTED", "WebhookDispatcher.planRetries is not implemented");
  }

  /**
   * Records a permanently failed delivery into the tenant dead-letter queue and returns an immutable copy.
   */
  enqueueDeadLetter(_input: {
    endpointUrl: string;
    attempts: number;
    lastError: string;
    envelope: SignedWebhookEnvelope;
    tenantId: string;
    eventId: string;
  }): DeadLetterRecord {
    throw new CorvusError("NOT_IMPLEMENTED", "WebhookDispatcher.enqueueDeadLetter is not implemented");
  }

  /**
   * Lists dead-letter records for `tenantId` (or all records if omitted).
   */
  listDeadLetters(_tenantId?: string): DeadLetterRecord[] {
    throw new CorvusError("NOT_IMPLEMENTED", "WebhookDispatcher.listDeadLetters is not implemented");
  }
}
