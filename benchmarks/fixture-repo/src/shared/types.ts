export type TenantTier = "free" | "pro" | "enterprise" | "internal";

export type CurrencyCode = "USD" | "EUR" | "GBP" | "JPY" | "IDR" | "KWD";

export type AccountType = "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE";

export type EntryDirection = "DEBIT" | "CREDIT";

export interface MoneyMinor {
  /** Integer amount in smallest currency unit (e.g. cents for USD, yen for JPY, fils for KWD) */
  amountMinor: number;
  currency: CurrencyCode;
}

export interface TenantProfile {
  tenantId: string;
  tier: TenantTier;
  active: boolean;
  customRateLimit?: Partial<RateLimitPolicy>;
  webhookSecret?: string;
}

export interface LedgerAccount {
  accountId: string;
  tenantId: string;
  name: string;
  type: AccountType;
  currency: CurrencyCode;
  allowNegative: boolean;
  createdAtMs: number;
}

export interface LedgerLine {
  accountId: string;
  direction: EntryDirection;
  amountMinor: number;
  memo?: string;
}

export interface LedgerTransaction {
  txId: string;
  tenantId: string;
  idempotencyKey: string;
  currency: CurrencyCode;
  postedAtMs: number;
  status: "POSTED" | "PENDING" | "REVERSED";
  reference?: string;
  lines: LedgerLine[];
  metadata?: Record<string, string>;
}

export interface AuditRecord {
  seq: number;
  timestampMs: number;
  tenantId: string;
  actor: string;
  action: string;
  entityId: string;
  payloadHash: string;
  prevHash: string;
  hash: string;
}

export interface RateLimitPolicy {
  /** Maximum sustained requests permitted in `windowMs` */
  limit: number;
  /** Sliding window length in milliseconds */
  windowMs: number;
  /** Extra burst capacity allowed above `limit` when burstTokens are available */
  burst: number;
}

export interface RateLimitCheckInput {
  tenantId: string;
  tier: TenantTier;
  routeKey: string;
  cost?: number;
  overridePolicy?: Partial<RateLimitPolicy>;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  effectiveCap: number;
  remaining: number;
  usedInWindow: number;
  resetAtMs: number;
  retryAfterMs: number;
  tier: TenantTier;
}

export interface ExternalStatementRow {
  externalId: string;
  reference: string;
  currency: CurrencyCode;
  amountMinor: number;
  settledAtMs: number;
  direction: EntryDirection;
}

export type DiscrepancyKind =
  | "MISSING_IN_LEDGER"
  | "MISSING_IN_EXTERNAL"
  | "AMOUNT_MISMATCH"
  | "CURRENCY_MISMATCH"
  | "STALE_PENDING";

export interface ReconciliationDiscrepancy {
  kind: DiscrepancyKind;
  reference: string;
  txId?: string;
  externalId?: string;
  expectedMinor?: number;
  actualMinor?: number;
  currency?: CurrencyCode;
  detail: string;
}

export interface ReconciliationOptions {
  /** Pending ledger transactions older than this threshold (ms) are flagged STALE_PENDING (default 86_400_000 = 24h) */
  stalePendingThresholdMs?: number;
  /** Maximum allowed minor-unit rounding tolerance before flagging AMOUNT_MISMATCH (default 0) */
  toleranceMinor?: number;
  /** Batch identifier for idempotent reconciliation caching */
  batchId: string;
}

export interface ReconciliationSummary {
  batchId: string;
  tenantId: string;
  computedAtMs: number;
  matchedCount: number;
  discrepancyCount: number;
  totalLedgerMinor: number;
  totalExternalMinor: number;
  netDeltaMinor: number;
  discrepancies: ReconciliationDiscrepancy[];
  /** Deterministic SHA-256 hex digest over sorted matched refs + discrepancies */
  auditDigest: string;
  replayedFromCache: boolean;
}

export interface WebhookPayload {
  eventId: string;
  eventType: string;
  tenantId: string;
  createdAtMs: number;
  data: Record<string, unknown>;
}

export interface SignedWebhookEnvelope {
  body: string;
  headers: {
    "X-Corvus-Timestamp": string;
    "X-Corvus-Signature": string;
    "X-Corvus-Event-Id": string;
    "Content-Type": "application/json";
  };
}

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** Deterministic jitter ratio in [0, 0.5]; 0 disables jitter */
  jitterRatio: number;
}

export interface RetryPlanEntry {
  attempt: number;
  delayMs: number;
  scheduledAtMs: number;
}

export interface DeadLetterRecord {
  eventId: string;
  tenantId: string;
  endpointUrl: string;
  attempts: number;
  lastError: string;
  failedAtMs: number;
  payloadSha256: string;
  envelope: SignedWebhookEnvelope;
}
