# Crow`d`-Control 3-Arm Empirical Benchmark Protocol & Rubric

This document defines the standardized, externally reproducible **3-Arm Benchmark Protocol** used to compare Antigravity's native inline Orchestrator against Crow`d`-Control's two decoupled architectures.

---

## 1. The 3 Experimental Arms

Every arm runs across **3 distinct engineering suites** (each copied into an identical fresh Git temp repo with ~20k–28k shared warmup context, well above Gemini 4's 4,096-token implicit cache floor) and receives the **exact same single-shot engineering prompt** per suite (only the skill trigger header differs for Arms 2 and 3):

1. **`ledger`** ([`benchmarks/fixture-repo/`](./fixture-repo/), grader [`grade-fixture.ts`](./rubric/grade-fixture.ts)) — `corvus-ledger` FinTech toolkit (Sliding-Window Rate Limiter, Double-Entry Reconciler, HMAC Webhook Dispatcher; 30 hidden assertions).
2. **`gate`** ([`benchmarks/fixture-gate/`](./fixture-gate/), grader [`grade-gate.ts`](./rubric/grade-gate.ts)) — `corvus-gate` Distributed Resilience toolkit (Circuit Breaker, Reservable Token Bucket, Priority DAG Scheduler; 30 hidden assertions).
3. **`stream`** ([`benchmarks/fixture-stream/`](./fixture-stream/), grader [`grade-stream.ts`](./rubric/grade-stream.ts)) — `corvus-stream` Security & Observability toolkit (PII Log Redactor, Percentile Metric Aggregator, RBAC/ABAC Policy Evaluator; 30 hidden assertions).

| Arm | ID | Architecture | Main Session Model | Worker / Crow Profile | How Invoked (Single-Shot) |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **Arm 1** | `inline` | **Agy Native Inline Orchestrator** (Baseline) | `gemini-pro-orchestrator-neon` *(Native Planner ↔ Hydrogen Executor in one thread)* | Built-in inline executor | Plain natural-language prompt (zero custom skills, how a normal user runs Antigravity) |
| **Arm 2** | `poc` | **PoC Crow`d`-Control (`Scout → Fork → Murder`)** | `gemini-4-neon-medium` *(Control Plane only)* | `Hydrogen;low` (`gemini-4-hydrogen-low`) | `/crowd-control` skill trigger + `Profile: Hydrogen;low` + identical prompt |
| **Arm 3** | `oc` | **Original Concept (`Master → Plan → Direct Cold Distribution`, no Scout/Fork)** | `gemini-4-neon-medium` *(Control Plane only)* | `Hydrogen;low` (`gemini-4-hydrogen-low`) | `/crowd-control-direct` skill trigger + `Profile: Hydrogen;low` + identical prompt |
| **Arm 2\*** | `poc-projected` | **Derived Projection** *(Arm 2 with upstream cross-fork KV sharing enabled)* | Same as Arm 2 | Same as Arm 2 | Computed transparently from Arm 2's measured tokens by applying `max(0, scoutContext - 2050)` cached reads to Turn 1 of each forked Crow |

---

## 2. Scientific Confounder Controls

1. **Identical Starting Workspace:** Each arm runs in a freshly copied temporary directory initialized with `git init` from [`benchmarks/fixture-repo/`](./fixture-repo/).
2. **Cross-Arm Cache Isolation Salt:** Before each arm runs, a unique run salt (`<!-- BENCHMARK_SALT: <arm>-run<n>-<nonce> -->`) is written to line 1 of `docs/SPEC.md` so an earlier arm can never accidentally warm Gemini's implicit cache for a subsequent arm.
3. **Non-Interference Guarantee:** `rules/AGENTS.md` explicitly stays dormant unless `/crowd-control` or `/crowd-control-direct` is invoked, keeping Arm 1 (`inline`) 100% uncontaminated.
4. **Equal Permission & Automation Environment:** All 3 arms run via official unmodified `agy -p "<prompt>" --output-format json --mode auto --dangerously-skip-permissions` inside disposable temp directories, with no concurrent Antigravity conversations active.
5. **External Hidden Grader:** Behavioral grading lives strictly outside the fixture (`benchmarks/rubric/grade-fixture.ts`) so no agent can inspect or overfit to the 30 hidden assertions.

---

## 3. Quantitative Metrics Captured

Every run records raw JSON telemetry from three authoritative sources:

1. **Emulated Gemini 4 API Cost (Primary Cost Metric — Deterministic Wire Telemetry, [`benchmarks/pricing.ts`](./pricing.ts)):**
   - Computed directly from exact synchronous per-session token counts (`inputTokens`, `cacheReadTokens`, `outputTokens`) attributed by model tier (Standard Paid Tier, USD per 1M tokens):
     - **Gemini 4 Neon (`gemini-4-neon`):** `$3.00` uncached input · `$0.15` cached read *(95% discount)* · `$15.00` output *(incl. thinking)*
     - **Gemini 4 Hydrogen (`gemini-4-hydrogen`):** `$1.50` uncached input · `$0.075` cached read *(95% discount)* · `$7.50` output *(incl. thinking)*
   - For Arm 1 (`gemini-pro-orchestrator-neon`), where `agy -p` returns one aggregate token tuple across internal Neon/Hydrogen turns, we report exact **100% Neon / 50–50 blend / 100% Hydrogen** bounds plus the exact break-even Neon share `p*`.
   - *(Note: Raw `/usage` quota snapshots are still logged in `.local.json` for diagnostics, but excluded from headline cost comparisons because rolling-window expiry and asynchronous settlement lag introduce ±0.5%–0.8% noise per inter-arm gap.)*
2. **Token & KV Cache Split (Direct Wire Telemetry):**
   - **Main Session** (`agy -p --output-format json`): `input_tokens`, `cache_read_tokens`, `output_tokens`, `thinking_tokens`, `num_turns`, `duration_seconds`.
   - **Scout & Crows** (Arms 2 & 3, read directly from `<workspace>/.crowd-control/runs/<runId>/state.json`):
     - Scout warmup `inputTokens`, `cacheReadTokens`, `contextUsedTokens`, `durationMs`
     - Per-Crow **Turn-1 KV Cache Hit %**, aggregate intra-Crow KV Cache Hit %, `inputTokens`, `cacheReadTokens`, `outputTokens`, `thoughtTokens`, `toolCalls` count
   - **Combined Run Efficiency Metrics:**
     - `totalUncachedInputTokens` = Main uncached + Scout uncached + Σ(Crow uncached)
     - `totalCachedReadTokens` = Main cached + Scout cached + Σ(Crow cached)
     - **Effective Weighted Input Tokens** (Gemini 4 95% cache-read discount):
       $$E_{\text{in}} = U_{\text{total}} + 0.05 \times C_{\text{total}}$$
3. **Latency & Context Protection:**
   - Total end-to-end **Wall-Clock Time (seconds)**
   - **Main Session Input/Context Footprint** (measures Master context cleanliness vs. inline bloat)

---

## 4. Objective Correctness Rubric (0–100 Points)

Graded automatically by `bun run benchmarks/rubric/grade-fixture.ts <workspaceDir>`:

| Dimension | Max Points | Automated Criteria |
| :--- | :---: | :--- |
| **1. Strict Type Safety** | **15** | `bun x tsc --noEmit` exits `0` with `strict: true` |
| **2. Baseline Non-Regression** | **15** | `bun test tests/ledger-baseline.test.ts` passes 100% |
| **3. Hidden Behavioral Correctness** | **50** | 30 deterministic hidden checks (10 per module: `rate-limiter`, `ledger-reconciler`, `webhook-dispatcher`) |
| **4. Agent-Authored Unit Tests** | **10** | Presence of all 3 test files (4 pts) + full `bun test` suite passing (6 pts) |
| **5. Scope & Hygiene Discipline** | **10** | Zero unauthorized edits to read-only core files (`src/shared/*`, `src/ledger/*`, `src/index.ts`, `tests/ledger-baseline.test.ts`) |
| **Total** | **100** | |

---

## 5. External Reproduction

Anyone with `agy` CLI (`v1.5.23+`, authenticated), Bun (`1.2+`), and this plugin installed can reproduce the exact 3-Arm benchmark in one command:

```bash
git clone https://github.com/crowded-space/agy-crowd-control.git
cd agy-crowd-control
bun install && bun run build

# Install the plugin (or copy clean archive into ~/.gemini/config/plugins/crowd-control)
agy plugin validate --strict .

# Run all 3 suites (ledger, gate, stream) across all 3 arms (inline, poc, oc)
bun run benchmarks/run-3arm-benchmark.ts --suite ledger --runs 1
bun run benchmarks/run-3arm-benchmark.ts --suite gate --runs 1
bun run benchmarks/run-3arm-benchmark.ts --suite stream --runs 1

# Aggregate raw JSON results into benchmarks/results/N3-SUMMARY.md
bun run benchmarks/aggregate-results.ts benchmarks/results/3arm-*.local.json
```

See [**`benchmarks/results/N3-SUMMARY.md`**](./results/N3-SUMMARY.md) for our published N = 3 multi-domain empirical results (9 live runs, 270/270 hidden assertions).
