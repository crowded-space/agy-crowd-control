<!-- BENCHMARK_SALT: default -->
# Corvus Gate — Resilience, Quota Reservation & DAG Scheduling Specification

## 1. Overview & Read-Only Core

**Corvus Gate** is a zero-dependency TypeScript control-plane resilience kernel (`ES2022`, strict mode). All timing MUST read from the injected `this.clock.now()` (`src/shared/clock.ts`)—never call `Date.now()` directly.

### Read-Only Files (Do NOT Modify)
`src/env.d.ts`, `src/shared/types.ts`, `src/shared/errors.ts`, `src/shared/clock.ts`, `src/shared/telemetry.ts`, `src/index.ts`, `docs/SPEC.md`, `tests/gate-baseline.test.ts`.

---

## 2. General Engineering Standards
1. Strict TypeScript (`bun x tsc --noEmit` exits `0`).
2. Throw `ValidationError` for empty IDs or invalid numeric parameters.
3. Return cloned snapshots/records so external mutations cannot corrupt internal state.
4. Provide unit tests under `tests/circuit-breaker.test.ts`, `tests/token-bucket.test.ts`, and `tests/job-scheduler.test.ts`.

---

## 3. Module Specifications

### 3.1 Module 1 — `src/modules/circuit-breaker.ts` (`CircuitBreakerRegistry`)

Manages per-`serviceKey` 3-state circuit breakers (`CLOSED`, `OPEN`, `HALF_OPEN`).

#### Registration & Validation
- `register(serviceKey, config)`:
  - Validate `serviceKey.trim().length > 0`.
  - Validate `failureThreshold >= 1` (int), `failureWindowMs >= 1` (int), `openCooldownMs >= 1` (int), `halfOpenSuccessThreshold >= 1` (int), and `halfOpenMaxProbes` (default `1`, int `>= 1`). Throw `ValidationError` otherwise.
  - Initialize state `CLOSED`, empty failure timestamps list, `halfOpenSuccesses = 0`, `halfOpenInFlight = 0`, `openedAtMs = null`, `totalAllowed = 0`, `totalRejected = 0`.
- Operations on an unregistered `serviceKey` MUST throw `ValidationError`.

#### State Transitions (Evaluated at `now = this.clock.now()`)
1. **`CLOSED`:**
   - Evict failure timestamps with `ts <= now - config.failureWindowMs`.
   - `execute()` allows the call (`totalAllowed++`). If `fn()` resolves, call `recordSuccess()` and return the value; if `fn()` throws/rejects, call `recordFailure()` and rethrow the original error.
   - `recordFailure()` appends `now`, evicts expired timestamps, and if `failures.length >= config.failureThreshold`, transitions to `OPEN` with `openedAtMs = now`, `halfOpenSuccesses = 0`, `halfOpenInFlight = 0`.
2. **`OPEN`:**
   - Check cooldown: `nextProbeAtMs = openedAtMs + config.openCooldownMs`.
   - If `now < nextProbeAtMs`: `execute()` increments `totalRejected++` and throws `CircuitOpenError("Circuit is open", nextProbeAtMs - now, { serviceKey })` WITHOUT invoking `fn()`.
   - If `now >= nextProbeAtMs`: automatically transition to `HALF_OPEN` (`halfOpenSuccesses = 0`, `halfOpenInFlight = 0`)!
3. **`HALF_OPEN`:**
   - Allow up to `halfOpenMaxProbes` concurrent in-flight probes inside `execute()`. If `halfOpenInFlight >= halfOpenMaxProbes`, increment `totalRejected++` and throw `CircuitOpenError("Half-open probe limit reached", config.openCooldownMs, { serviceKey })`.
   - When executing a probe: increment `halfOpenInFlight++` and `totalAllowed++`, decrement `halfOpenInFlight--` in `finally`.
   - `recordSuccess()` in `HALF_OPEN`: increments `halfOpenSuccesses++`. If `halfOpenSuccesses >= config.halfOpenSuccessThreshold`, transition to `CLOSED` (clear failure timestamps, `openedAtMs = null`, `halfOpenSuccesses = 0`).
   - `recordFailure()` in `HALF_OPEN`: immediately re-trip to `OPEN` with `openedAtMs = now`, `halfOpenSuccesses = 0`, `halfOpenInFlight = 0`!
4. **`getSnapshot(serviceKey)`:**
   - Applies automatic `OPEN -> HALF_OPEN` check at `now` and evicts expired failure timestamps.
   - `nextProbeAtMs` is `openedAtMs + config.openCooldownMs` when `state === "OPEN"`, else `null`.
5. **`reset(serviceKey)`:** Resets breaker back to clean `CLOSED` state (`failures = []`, `openedAtMs = null`, `halfOpenSuccesses = 0`, `halfOpenInFlight = 0`, `totalAllowed = 0`, `totalRejected = 0`).

---

### 3.2 Module 2 — `src/modules/token-bucket.ts` (`ReservableTokenBucket`)

Implements a continuous-refill token bucket per `tenantId` supporting two-phase `reserve → commit / release` with automatic TTL expiration.

#### Configuration & Validation
- `configureTenant(tenantId, config)`:
  - Validate `tenantId.trim().length > 0`, `capacity > 0` (finite), `refillPerSecond > 0` (finite), and `reservationTtlMs` (default `30_000`, positive integer). Throw `ValidationError` otherwise.
  - Initializes bucket full: `availableTokens = config.capacity`, `lastRefillAtMs = this.clock.now()`.
- Calling any operation on an unconfigured `tenantId` throws `ValidationError`.
- `amount` for `consume` / `reserve` must be finite and `> 0`; otherwise throw `ValidationError`.

#### Refill & Expiration Math (Always applied before reading/mutating state at `now = this.clock.now()`)
1. **Expire overdue reservations first:** Any `ACTIVE` reservation with `now >= res.expiresAtMs` transitions to `status = "EXPIRED"`, and its `res.amount` is returned to `availableTokens` (capped at `capacity`).
2. **Continuous refill:** `elapsedSec = Math.max(0, (now - lastRefillAtMs) / 1000)`.
   - Compute `reservedSum` = sum of `amount` across remaining `ACTIVE` reservations.
   - `maxAvailable = Math.max(0, config.capacity - reservedSum)` (total `available + reserved` can NEVER exceed `capacity`).
   - `availableTokens = Math.min(maxAvailable, availableTokens + elapsedSec * config.refillPerSecond)`.
   - `lastRefillAtMs = now`.

#### Operations
- **`consume(tenantId, amount)`:** Refills & expires first. If `availableTokens < amount`, throw `QuotaError("QUOTA_EXHAUSTED", ...)`. Otherwise subtract `amount` from `availableTokens` and return `getSnapshot(tenantId)`.
- **`reserve(tenantId, amount)`:** Refills & expires first. If `availableTokens < amount`, throw `QuotaError("QUOTA_EXHAUSTED", ...)`. Otherwise subtract `amount` from `availableTokens`, create unique `reservationId`, store `ACTIVE` reservation with `createdAtMs = now`, `expiresAtMs = now + ttlMs`, and return a cloned `ReservationHandle`.
- **`commit(reservationId)`:** Look up reservation (throw `QuotaError("RESERVATION_NOT_FOUND", ...)` if unknown). Apply tenant refill/expiration first. If reservation is now `EXPIRED`, throw `QuotaError("RESERVATION_EXPIRED", ...)`. If not `ACTIVE` (already committed/released), throw `ValidationError`. Mark `status = "COMMITTED"` (tokens remain permanently consumed; they are no longer counted in `reservedTokens`). Return cloned handle.
- **`release(reservationId)`:** Look up reservation (throw `QuotaError("RESERVATION_NOT_FOUND", ...)` if unknown). Apply tenant refill/expiration first. If `EXPIRED`, throw `QuotaError("RESERVATION_EXPIRED", ...)`. If not `ACTIVE`, throw `ValidationError`. Mark `status = "RELEASED"` and restore `amount` to `availableTokens` (capped at `capacity - remainingReservedSum`). Return cloned handle.
- **`getSnapshot(tenantId)`:** Refills & expires first, then returns `{ tenantId, availableTokens, reservedTokens, capacity, refillPerSecond }` (round `availableTokens` to 6 decimal places only if floating-point noise exists, or keep exact float).

---

### 3.3 Module 3 — `src/modules/job-scheduler.ts` (`DagJobScheduler`)

Priority-ordered DAG job scheduler with lease-based worker claims, automatic expired-lease reclamation, and bounded retries.

#### Enqueue & DAG Validation
- `enqueue(spec)`:
  - Validate `spec.jobId.trim().length > 0`, `Number.isFinite(spec.priority)`, and `maxRetries` (default `0`, integer `>= 0`). Throw `ValidationError` otherwise.
  - If `jobId` already exists → throw `SchedulerError("DUPLICATE_JOB", ...)`.
  - If any `depId` in `spec.dependsOn` is not already enqueued → throw `SchedulerError("UNKNOWN_DEPENDENCY", ...)`. (And self-dependency `spec.dependsOn.includes(spec.jobId)` → throw `SchedulerError("CYCLE_DETECTED", ...)`!)
  - Deduplicate `dependsOn`, store job with `status: "PENDING"`, `attempts: 0`, `leaseOwner: null`, `leaseExpiresAtMs: null`, and return cloned `JobRecord`.

#### Claiming, Leases, Completion & Retries
- **`reclaimExpiredLeases()`:** At `now = this.clock.now()`, find every `RUNNING` job with `leaseExpiresAtMs !== null && now >= leaseExpiresAtMs`. Transition it back to `PENDING` (`leaseOwner = null`, `leaseExpiresAtMs = null`) and collect its `jobId`. Return sorted array of reclaimed `jobId`s.
- **`claimNext(workerId, leaseDurationMs)`:**
  - Validate `workerId.trim().length > 0` and integer `leaseDurationMs > 0`; otherwise throw `ValidationError`.
  - Automatically call `reclaimExpiredLeases()` first.
  - Find all **ready** jobs: `status === "PENDING"` AND every `depId` in `job.dependsOn` has `status === "COMPLETED"`.
  - If none ready, return `null`.
  - Sort ready jobs by **highest `priority` descending**, breaking ties by **`jobId.localeCompare` ascending**!
  - Pick the top job: set `status = "RUNNING"`, `attempts += 1`, `leaseOwner = workerId`, `leaseExpiresAtMs = now + leaseDurationMs`. Return cloned `JobRecord`.
- **`complete(jobId, workerId, result?)`:**
  - Automatically call `reclaimExpiredLeases()` first.
  - Validate job exists, `status === "RUNNING"`, and `leaseOwner === workerId`; otherwise throw `SchedulerError("LEASE_INVALID", ...)`.
  - Set `status = "COMPLETED"`, `leaseOwner = null`, `leaseExpiresAtMs = null`, `result`. Return cloned `JobRecord`.
- **`fail(jobId, workerId, errorMessage)`:**
  - Automatically call `reclaimExpiredLeases()` first.
  - Validate job exists, `status === "RUNNING"`, and `leaseOwner === workerId`; otherwise throw `SchedulerError("LEASE_INVALID", ...)`.
  - Record `lastError = errorMessage`, clear `leaseOwner = null`, `leaseExpiresAtMs = null`.
  - If `attempts <= maxRetries` (i.e. retries remain; e.g. `maxRetries: 1` allows 1 initial attempt + 1 retry = 2 total attempts): transition back to `status = "PENDING"` so it can be claimed again!
  - Else (`attempts > maxRetries`): transition to terminal `status = "FAILED"`.
  - Return cloned `JobRecord`.
- **`getJob(jobId)`:** Returns cloned `JobRecord` or `undefined`.
- **`getTopologicalOrder()`:** Returns a deterministic topological ordering of all enqueued `jobId`s using Kahn's algorithm where ready nodes are ordered by **highest `priority` descending, then `jobId.localeCompare` ascending**! If a cycle exists, throw `SchedulerError("CYCLE_DETECTED", ...)`.
