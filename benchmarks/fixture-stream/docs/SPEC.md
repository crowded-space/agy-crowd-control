<!-- BENCHMARK_SALT: default -->
# Corvus Stream — Security Redaction, Telemetry Aggregation & Policy Engine Specification

## 1. Overview & Read-Only Core

**Corvus Stream** is a zero-dependency TypeScript security & observability kernel (`ES2022`, strict mode). Always use injected `this.clock.now()` instead of `Date.now()`.

### Read-Only Files (Do NOT Modify)
`src/env.d.ts`, `src/shared/types.ts`, `src/shared/errors.ts`, `src/shared/clock.ts`, `src/shared/helpers.ts`, `src/index.ts`, `docs/SPEC.md`, `tests/stream-baseline.test.ts`.

---

## 2. General Engineering Standards
1. Strict TypeScript (`bun x tsc --noEmit` exits `0`).
2. Throw `ValidationError` for invalid inputs.
3. Never mutate caller objects in place; always return cloned/redacted copies.
4. Provide unit tests in `tests/log-redactor.test.ts`, `tests/metric-aggregator.test.ts`, and `tests/policy-evaluator.test.ts`.

---

## 3. Module Specifications

### 3.1 Module 1 — `src/modules/log-redactor.ts` (`LogRedactor`)

Deterministic PII & secret redactor supporting text strings and deeply nested JSON-like objects/arrays without mutating the original input.

#### Configuration
- Default `sensitiveKeys`: `["password", "secret", "apikey", "api_key", "token", "authorization"]` (merged with any user-supplied `options.sensitiveKeys`, matched **case-insensitively**).
- Built-in regex rules (enabled by default unless `options.includeBuiltins === false`):
  1. `builtin:bearer` — matches `Bearer\s+[A-Za-z0-9\-._~+/]+=*` (case-insensitive) → replaces with `Bearer [REDACTED_TOKEN]`.
  2. `builtin:email` — matches `[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}` → replaces with `[REDACTED_EMAIL]`.
  3. `builtin:card` — matches `\b(?:\d{4}[-\s]?){3}\d{4}\b` → replaces with `[REDACTED_CARD]`.
- `options.customRules`: validated (`ruleId.trim().length > 0`, `pattern instanceof RegExp`), applied **after** built-in rules in declaration order. Always evaluate regexes cleanly (clone with `g` flag so stateful `lastIndex` never leaks between calls!).

#### Behavior
- **`redactText(text)`:**
  - Applies active regex rules in order. Counts every individual match replaced under `byRule[ruleId]` and increments `totalRedactions`.
  - If any redaction occurred, `redactedPaths = ["$"]`, else `[]`.
- **`redactObject<T>(input)`:**
  - Deeply traverses objects and arrays without mutating `input`. Track JSON-like paths starting from `"$"` (e.g. `"$.user.email"`, `"$.items[0].token"`).
  - If an object property's key matches any `sensitiveKeys` entry (case-insensitive) and its value is a non-null primitive (`string | number | boolean`), replace the entire value with `"[REDACTED_KEY]"`, increment `byRule["sensitive_key"]` and `totalRedactions` by 1, and record its path in `redactedPaths`.
  - Otherwise, if a value is a `string`, apply all regex rules; if any match occurs, record its path once in `redactedPaths` and add match counts to `byRule` & `totalRedactions`.
  - Recurse into nested plain objects and arrays; preserve `null`, `undefined`, numbers, and booleans on non-sensitive keys unchanged.
  - Sort `redactedPaths` lexicographically (deduplicated).

---

### 3.2 Module 2 — `src/modules/metric-aggregator.ts` (`MetricAggregator`)

Fixed-width time-bucketed streaming metric & nearest-rank percentile aggregator with bounded ring retention.

#### Validation
- Constructor validates `config.bucketWidthMs` (positive integer `>= 1`) and `config.maxBuckets` (positive integer `>= 1`); otherwise throw `ValidationError`.
- `record(sample)`:
  - Validate `sample.metric.trim().length > 0` and `Number.isFinite(sample.value)`; otherwise throw `ValidationError`.
  - Timestamp defaults to `sample.timestampMs ?? this.clock.now()`. Validate `Number.isFinite(ts) && ts >= 0`.
  - Bucket start: `bucketStartMs = Math.floor(ts / bucketWidthMs) * bucketWidthMs`.
  - Insert `sample.value` into that metric's bucket `bucketStartMs`.
  - **Retention:** If a metric has more than `maxBuckets` distinct buckets, evict the **oldest** bucket(s) (smallest `bucketStartMs`) until `buckets.size <= maxBuckets`. (If an incoming sample's `bucketStartMs` is strictly older than all retained buckets when already full, evicting oldest immediately drops it—or keep only the `maxBuckets` newest buckets.)

#### Percentile & Summary Math
- For a non-empty array of values `vals`:
  - Sort ascending: `sorted = [...vals].sort((a, b) => a - b)`.
  - `count = sorted.length`, `sum = sorted.reduce((a, b) => a + b, 0)`, `min = sorted[0]`, `max = sorted[count - 1]`, `avg = sum / count`.
  - **Nearest-rank percentile** for `p` in `(0, 100]`:
    `idx = Math.min(count - 1, Math.max(0, Math.ceil((p / 100) * count) - 1))`, return `sorted[idx]`.
  - Compute `p50`, `p95`, `p99` using this exact nearest-rank formula.

#### Queries
- **`queryBuckets(metric, fromMs?, toMs?)`:**
  - Returns `BucketSummary[]` for `metric` sorted by `bucketStartMs` ascending.
  - Filters to buckets where `(fromMs === undefined || bucketStartMs >= fromMs)` AND `(toMs === undefined || bucketStartMs <= toMs)`.
  - Returns `[]` if `metric` has no recorded samples.
- **`getOverallSummary(metric)`:**
  - Combines all samples across all currently retained buckets for `metric`. Returns `null` if none; otherwise returns a `BucketSummary` whose `bucketStartMs` is the earliest retained bucket's `bucketStartMs`.
- **`listMetrics()`:** Returns sorted array of distinct recorded metric names.

---

### 3.3 Module 3 — `src/modules/policy-evaluator.ts` (`PolicyEvaluator`)

Deny-overrides RBAC + ABAC policy engine using `matchGlob` (`src/shared/helpers.ts`).

#### Rule Management
- `addRule(rule)`:
  - Validate `rule.ruleId.trim().length > 0`, `rule.effect === "ALLOW" || rule.effect === "DENY"`, `rule.roles.length > 0`, `rule.actions.length > 0`, `rule.resources.length > 0`; otherwise throw `ValidationError`.
  - If a rule with the same `ruleId` already exists, throw `ValidationError`.
  - Store a cloned copy of `rule`.
- `removeRule(ruleId)`: removes rule and returns `true` if existed, `false` otherwise.
- `listRules()`: returns cloned array of all rules in insertion order.

#### Evaluation Semantics (`evaluate(request)`)
- Validate `request.subjectId.trim().length > 0`, `request.action.trim().length > 0`, `request.resource.trim().length > 0`; otherwise throw `ValidationError`.
- A rule **matches** `request` iff ALL four checks pass:
  1. **Role match:** `rule.roles.includes("*")` OR at least one role in `request.roles` is in `rule.roles`.
  2. **Action match:** at least one pattern in `rule.actions` matches `request.action` via `matchGlob(pattern, request.action)`.
  3. **Resource match:** at least one pattern in `rule.resources` matches `request.resource` via `matchGlob(pattern, request.resource)`.
  4. **Conditions match (ABAC — all conditions must hold):** for each `cond` in `rule.conditions ?? []`:
     - Look up `actual = request.attributes?.[cond.attribute]`. If `actual === undefined`, condition fails!
     - `eq`: `typeof cond.value === "string" && actual === cond.value`
     - `neq`: `typeof cond.value === "string" && actual !== cond.value`
     - `in`: `Array.isArray(cond.value) && cond.value.includes(actual)`
     - `prefix`: `typeof cond.value === "string" && actual.startsWith(cond.value)`
- **Precedence (Explicit Deny-Overrides, Default Deny):**
  - Collect all matching rules (`matchedRules`) in insertion order; `matchedRuleIds = matchedRules.map(r => r.ruleId)`.
  - If **any** matched rule has `effect === "DENY"`:
    - Return `{ allowed: false, effect: "DENY", matchedRuleIds, decidingRuleId: firstDeny.ruleId, reason: ... }`.
  - Else if **any** matched rule has `effect === "ALLOW"`:
    - Return `{ allowed: true, effect: "ALLOW", matchedRuleIds, decidingRuleId: firstAllow.ruleId, reason: ... }`.
  - Else (zero matching rules → default deny):
    - Return `{ allowed: false, effect: "DENY", matchedRuleIds: [], decidingRuleId: null, reason: "Default deny: no matching policy rule" }`.
