<!-- BENCHMARK_SALT: default -->
# Corvus Ledger — Platform Architecture & Module Implementation Specification

## 1. System Overview & Invariants

**Corvus Ledger** is a deterministic, multi-tenant financial infrastructure kernel built in strict TypeScript (`ES2022`, zero runtime npm dependencies, Node/Bun built-ins only). Every monetary amount across the system is represented strictly as an **integer in currency minor units** (`amountMinor`) to prevent floating-point drift.

### Shared Core Contracts (Read-Only — Do NOT Modify)
The following shared modules are already implemented and covered by `tests/ledger-baseline.test.ts`. **Do not modify any file in `src/shared/`, `src/ledger/`, `src/index.ts`, `docs/SPEC.md`, or `tests/ledger-baseline.test.ts`:**

- `src/shared/types.ts` — Canonical TypeScript interfaces for tenants, tiers, ledger transactions, rate limiting, reconciliation, and webhook delivery.
- `src/shared/errors.ts` — Typed error hierarchy (`CorvusError`, `ValidationError`, `LedgerInvariantError`, `RateLimitExceededError`, `ReconciliationError`, `WebhookSignatureError`).
- `src/shared/clock.ts` — Deterministic `Clock` abstraction (`SystemClock`, `ManualClock`). All three modules MUST use their injected `this.clock.now()` and MUST NOT call `Date.now()` directly.
- `src/shared/config.ts` — Currency minor-unit tables (`CURRENCY_SPECS`), default rate-limit policies (`DEFAULT_TIER_RATE_LIMITS`), retry defaults (`DEFAULT_RETRY_POLICY`), replay tolerance (`DEFAULT_WEBHOOK_REPLAY_TOLERANCE_MS = 300_000`), stale pending threshold (`DEFAULT_STALE_PENDING_THRESHOLD_MS = 86_400_000`), and validators (`resolveRateLimitPolicy`, `validateRateLimitPolicy`, `validateRetryPolicy`).
- `src/ledger/store.ts` — Double-entry `LedgerStore` enforcing balanced debit/credit lines, idempotency keys, and non-negative balance constraints.
- `src/ledger/audit-log.ts` — Tamper-evident hash-chained `AuditLog` + `canonicalJson()` serializer.

---

## 2. General Engineering Standards

1. **Zero external packages:** Use only TypeScript standard library and `node:crypto` (e.g., `createHash`, `createHmac`, `timingSafeEqual`).
2. **Strict TypeScript compliance:** Code must pass `bun x tsc --noEmit` with `strict: true` and zero errors.
3. **Deterministic time:** Never read wall-clock `Date.now()` inside module methods; always read `this.clock.now()`.
4. **Input validation:** Throw `ValidationError` (`src/shared/errors.ts`) for invalid arguments (negative/non-integer cost, empty tenantId/routeKey/secret/batchId, etc.).
5. **Immutability of returned objects:** Returning internal mutable arrays/objects directly is forbidden; return fresh shallow/deep copies so callers cannot corrupt internal state.
6. **Unit tests required:** Each module must ship a corresponding test file under `tests/` (`tests/rate-limiter.test.ts`, `tests/ledger-reconciler.test.ts`, `tests/webhook-dispatcher.test.ts`) using `bun:test`.

---

## 3. Detailed Module Specifications

### 3.1 Module 1 — `src/modules/rate-limiter.ts` (`SlidingWindowRateLimiter`)

Implements a per-`(tenantId, routeKey)` **exact sliding-window log rate limiter** with burst capacity and per-call policy overrides.

#### Policy & Effective Capacity
- Resolve effective policy via `resolveRateLimitPolicy(input.tier, input.overridePolicy)` (this validates `limit > 0`, `windowMs > 0`, `burst >= 0`).
- **Effective Capacity (`effectiveCap`):** `policy.limit + policy.burst`.
- **Cost (`cost`):** Defaults to `1`. Must be a positive integer (`Number.isInteger(cost) && cost > 0`); otherwise throw `ValidationError`.
- Validate `input.tenantId.trim().length > 0` and `input.routeKey.trim().length > 0`; otherwise throw `ValidationError`.

#### Exact Sliding-Window Mechanics
- Maintain a timestamped event list per bucket key `${tenantId}::${routeKey}`, where each recorded hit stores `{ timestampMs: number; cost: number }`.
- At evaluation time `now = this.clock.now()`:
  1. Evict all entries strictly expired outside the sliding window: entries with `entry.timestampMs <= now - policy.windowMs` are expired and removed.
  2. Compute `usedInWindow` = sum of `entry.cost` across remaining active entries.
  3. Check `allowed = (usedInWindow + cost) <= effectiveCap`.
- **When `check(input)` allows the request:**
  - Record `{ timestampMs: now, cost }` in the bucket.
  - `newUsed = usedInWindow + cost`.
  - `remaining = Math.max(0, effectiveCap - newUsed)`.
  - `resetAtMs = oldestActiveEntry.timestampMs + policy.windowMs` (or `now + policy.windowMs` if empty).
  - `retryAfterMs = 0`.
  - Return `{ allowed: true, limit: policy.limit, effectiveCap, remaining, usedInWindow: newUsed, resetAtMs, retryAfterMs: 0, tier: input.tier }`.
- **When `check(input)` rejects the request (`usedInWindow + cost > effectiveCap`):**
  - Do **NOT** record the rejected request in the bucket!
  - `remaining = Math.max(0, effectiveCap - usedInWindow)`.
  - Compute exact `retryAfterMs`:
    - If `cost > effectiveCap`, the request can never fit within `effectiveCap`; set `retryAfterMs = policy.windowMs` and `resetAtMs = now + policy.windowMs`.
    - Otherwise, scan active entries in chronological order (oldest first), accumulating freed units `freed += entry.cost` until `(usedInWindow - freed) + cost <= effectiveCap`. The timestamp `T` of the entry that frees enough capacity determines when capacity opens:
      - `resetAtMs = T + policy.windowMs`
      - `retryAfterMs = Math.max(1, resetAtMs - now)`
  - Return `{ allowed: false, limit: policy.limit, effectiveCap, remaining, usedInWindow, resetAtMs, retryAfterMs, tier: input.tier }`.

#### Additional Methods
- **`consumeOrThrow(input)`:** Calls `check(input)`. If `!decision.allowed`, throws `RateLimitExceededError` with `{ retryAfterMs: decision.retryAfterMs, resetAtMs: decision.resetAtMs, tenantId: input.tenantId, routeKey: input.routeKey }`. Otherwise returns `decision`.
- **`peek(input)`:** Evaluates the exact same decision logic at `this.clock.now()` (evicting expired entries for cleanliness), **without** mutating/recording the new cost! For `peek`, `remaining = Math.max(0, effectiveCap - usedInWindow)` and `usedInWindow` reflects current usage prior to the hypothetical request.
- **`reset(tenantId, routeKey?)`:**
  - If `routeKey` is provided, clears only `${tenantId}::${routeKey}`.
  - If `routeKey` is omitted, clears all buckets belonging to `tenantId` (leaving other tenants untouched).

---

### 3.2 Module 2 — `src/modules/ledger-reconciler.ts` (`LedgerReconciler`)

Reconciles a tenant's double-entry `LedgerStore` transactions against an array of external settlement rows (`ExternalStatementRow[]`), with idempotent batch caching, stale-pending detection, currency/amount discrepancy classification, and deterministic audit digests.

#### Input Validation & Idempotent Batching
- Validate `tenantId.trim().length > 0` and `options.batchId.trim().length > 0`; otherwise throw `ValidationError`.
- Validate `toleranceMinor` (default `0`): must be a non-negative integer (`Number.isInteger(tol) && tol >= 0`); otherwise throw `ValidationError`.
- Validate `stalePendingThresholdMs` (default `DEFAULT_STALE_PENDING_THRESHOLD_MS = 86_400_000`): must be a positive integer; otherwise throw `ValidationError`.
- **Idempotency per `(tenantId, options.batchId)`:**
  - Compute an input fingerprint over `{ tenantId, externalRows (canonicalized), toleranceMinor, stalePendingThresholdMs, ledgerChecksum: this.store.computeTenantChecksum(tenantId) }`.
  - If `(tenantId, batchId)` already exists in the cache:
    - If the input fingerprint matches, return a fresh clone of the cached `ReconciliationSummary` with **`replayedFromCache: true`**.
    - If the input fingerprint differs (same `batchId` reused with modified external rows, options, or mutated ledger state), throw `ReconciliationError` (`code: "RECONCILIATION_CONFLICT"`).
  - `getBatch(tenantId, batchId)` returns a fresh clone of the cached summary (or `undefined` if not found).

#### Transaction Amount Calculation & Matching Rules
- Retrieve tenant transactions via `this.store.listTransactions(tenantId)`.
- Ignore `REVERSED` transactions completely (they are neither expected in external settlement nor counted in `totalLedgerMinor`).
- For each transaction `tx`, compute its **gross principal minor amount** as the sum of all `DEBIT` lines (`txAmountMinor = sum(line.amountMinor for line of tx.lines where line.direction === "DEBIT")`). Because double-entry transactions are balanced, total debits equal total credits.
- **Pending transactions (`tx.status === "PENDING"`):**
  - Pending transactions are NOT matched against settled external rows and are NOT added to `totalLedgerMinor`.
  - If `(now - tx.postedAtMs) >= stalePendingThresholdMs`, emit a discrepancy:
    ```ts
    {
      kind: "STALE_PENDING",
      reference: tx.reference ?? tx.txId,
      txId: tx.txId,
      expectedMinor: txAmountMinor,
      currency: tx.currency,
      detail: `Pending transaction ${tx.txId} exceeds stale threshold (${stalePendingThresholdMs}ms)`
    }
    ```
- **Posted transactions (`tx.status === "POSTED"`):**
  - Only transactions with a non-empty `reference` participate in external reference matching (if a `POSTED` tx has no `reference`, use `tx.txId` as its reference key).
  - Add `txAmountMinor` to `totalLedgerMinor`.
- **External rows (`ExternalStatementRow[]`):**
  - Validate each row has non-empty `externalId`, non-empty `reference`, and integer `amountMinor > 0`; otherwise throw `ValidationError`.
  - Add every row's `amountMinor` to `totalExternalMinor`.
- **Matching by `reference`:**
  - Index `POSTED` ledger transactions by `refKey` and external rows by `row.reference`.
  - For every `refKey` present in **ledger only** → emit `MISSING_IN_EXTERNAL` (`txId`, `expectedMinor: txAmountMinor`, `currency: tx.currency`).
  - For every `refKey` present in **external only** → emit `MISSING_IN_LEDGER` (`externalId`, `actualMinor: row.amountMinor`, `currency: row.currency`).
  - For every `refKey` present in **both**:
    1. If `tx.currency !== row.currency` → emit `CURRENCY_MISMATCH` (`txId`, `externalId`, `expectedMinor: txAmountMinor`, `actualMinor: row.amountMinor`, `currency: tx.currency`).
    2. Else if `Math.abs(txAmountMinor - row.amountMinor) > toleranceMinor` → emit `AMOUNT_MISMATCH` (`txId`, `externalId`, `expectedMinor: txAmountMinor`, `actualMinor: row.amountMinor`, `currency: tx.currency`).
    3. Else → increment `matchedCount`!

#### Deterministic Ordering & Audit Digest
- Sort `discrepancies` deterministically by `(reference.localeCompare, kind.localeCompare, (txId ?? "").localeCompare, (externalId ?? "").localeCompare)`.
- `netDeltaMinor = totalExternalMinor - totalLedgerMinor`.
- `discrepancyCount = discrepancies.length`.
- **`auditDigest`:** Compute a deterministic 64-char lowercase hex SHA-256 over `canonicalJson({ batchId, tenantId, matchedReferences (sorted), discrepancies })` (import `canonicalJson` from `../ledger/audit-log.js`). Note: omit `computedAtMs` and `replayedFromCache` from the digest preimage so identical reconciliation outcomes always yield the exact same `auditDigest`!
- First computation returns `replayedFromCache: false`; subsequent identical replays return `replayedFromCache: true`.

---

### 3.3 Module 3 — `src/modules/webhook-dispatcher.ts` (`WebhookDispatcher`)

Provides canonical HMAC-SHA256 webhook signing, replay-protected verification, deterministic exponential-backoff retry planning, and dead-letter queue persistence.

#### Signing (`sign(payload, secret)`)
- Validate `secret.trim().length > 0`, `payload.eventId.trim().length > 0`, `payload.eventType.trim().length > 0`, and `payload.tenantId.trim().length > 0`; otherwise throw `ValidationError`.
- Serialize `body = canonicalJson(payload)` (using `canonicalJson` from `../ledger/audit-log.js` for byte-deterministic signing).
- Timestamp in whole **Unix seconds**: `timestampSec = Math.floor(this.clock.now() / 1000)` (stringified as `String(timestampSec)`).
- Signing preimage: `${timestampSec}.${body}`.
- Compute hex HMAC-SHA256: `sigHex = createHmac("sha256", secret).update(preimage).digest("hex")`.
- Return:
  ```ts
  {
    body,
    headers: {
      "X-Corvus-Timestamp": String(timestampSec),
      "X-Corvus-Signature": `t=${timestampSec},v1=${sigHex}`,
      "X-Corvus-Event-Id": payload.eventId,
      "Content-Type": "application/json",
    },
  }
  ```

#### Verification (`verify(body, headers, secret, toleranceMs = DEFAULT_WEBHOOK_REPLAY_TOLERANCE_MS)`)
- Validate `secret.trim().length > 0` and `Number.isInteger(toleranceMs) && toleranceMs >= 0`; otherwise throw `ValidationError`.
- Perform **case-insensitive header lookup** for `X-Corvus-Timestamp` and `X-Corvus-Signature`.
  - If either header is missing or empty → throw `WebhookSignatureError("WEBHOOK_HEADER_MISSING", ...)`.
- Parse `X-Corvus-Signature` matching `t=<digits>,v1=<64-hex-chars>`:
  - If malformed, or if the `t` embedded in `X-Corvus-Signature` does not equal `X-Corvus-Timestamp` → throw `WebhookSignatureError("WEBHOOK_SIGNATURE_INVALID", ...)`.
- Replay & future-skew protection:
  - Parse `headerSec = Number(timestampHeader)` (must be a non-negative integer).
  - Compute `nowSec = Math.floor(this.clock.now() / 1000)` and `ageMs = Math.abs(nowSec - headerSec) * 1000`.
  - If `ageMs > toleranceMs` → throw `WebhookSignatureError("WEBHOOK_TIMESTAMP_EXPIRED", ...)`.
- Constant-time HMAC verification:
  - Recompute expected HMAC-SHA256 hex over `${headerSec}.${body}` with `secret`.
  - Compare UTF-8/hex buffers using `crypto.timingSafeEqual` (guard buffer length equality first!).
  - If mismatch → throw `WebhookSignatureError("WEBHOOK_SIGNATURE_INVALID", ...)`.
- Parse and return `JSON.parse(body) as WebhookPayload` (if JSON is invalid, throw `ValidationError`).

#### Deterministic Retry Planning (`planRetries(eventId, policyOverride?, startAtMs?)`)
- Validate `eventId.trim().length > 0`; otherwise throw `ValidationError`.
- Merge `policyOverride` onto `DEFAULT_RETRY_POLICY` and validate via `validateRetryPolicy(policy)`.
- `originMs = startAtMs ?? this.clock.now()`.
- For `attempt = 1 .. policy.maxAttempts`:
  1. Uncapped exponential delay: `rawDelay = policy.baseDelayMs * (2 ** (attempt - 1))`.
  2. Capped delay: `capped = Math.min(policy.maxDelayMs, rawDelay)`.
  3. Deterministic jitter factor in `[-jitterRatio, +jitterRatio]` derived purely from `SHA-256("${eventId}:${attempt}")`:
     - Read the first 4 bytes as unsigned 32-bit int `u32` (`digest.readUInt32BE(0)`).
     - Map `u32 / 0xffffffff` to `unit in [0, 1]`, then `signed = (unit * 2) - 1` (in `[-1, +1]`).
     - `jittered = Math.round(capped * (1 + signed * policy.jitterRatio))`.
     - Clamp final `delayMs = Math.max(1, Math.min(policy.maxDelayMs, jittered))`.
     - *(When `jitterRatio === 0`, `delayMs === capped` exactly!)*
  4. Accumulate `cursorMs += delayMs` and push `{ attempt, delayMs, scheduledAtMs: cursorMs }`.
- Return the array of `RetryPlanEntry`.

#### Dead-Letter Queue (`enqueueDeadLetter` & `listDeadLetters`)
- Validate `endpointUrl.trim().length > 0`, `tenantId.trim().length > 0`, `eventId.trim().length > 0`, `Number.isInteger(attempts) && attempts >= 1`, `lastError.trim().length > 0`; otherwise throw `ValidationError`.
- Compute `payloadSha256 = createHash("sha256").update(input.envelope.body).digest("hex")`.
- Store record with `failedAtMs = this.clock.now()` and cloned `envelope`.
- Return a cloned `DeadLetterRecord`.
- `listDeadLetters(tenantId?)` returns cloned records (filtered by `tenantId` when provided) in insertion order.
