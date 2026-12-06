# Crow`d`-Control — N = 3 Multi-Domain 3-Arm Empirical Benchmark Summary

- **Antigravity CLI:** `1.5.25`
- **Models:** Arm 1 `gemini-pro-orchestrator-neon` vs. Arms 2 & 3 `gemini-4-neon-medium` Master + `Hydrogen;low` (`gemini-4-hydrogen-low`) Crows
- **Gemini 4 API Pricing Emulation (Standard Paid Tier, USD / 1M tokens):**
  - **Gemini 4 Neon (`gemini-4-neon`):** `$3.00` uncached in · `$0.15` cached read *(95% discount)* · `$15.00` output *(incl. thinking)*
  - **Gemini 4 Hydrogen (`gemini-4-hydrogen`):** `$1.50` uncached in · `$0.075` cached read *(95% discount)* · `$7.50` output *(incl. thinking)*
- **Suites Tested (N = 3 distinct prompts / domains):**
  1. `corvus-ledger` — FinTech Rate Limiter, Double-Entry Reconciler, HMAC Webhooks
  2. `corvus-gate` — Distributed Resilience Circuit Breaker, Reservable Token Bucket, Priority DAG Scheduler
  3. `corvus-stream` — Security & Observability PII Log Redactor, Percentile Metric Aggregator, RBAC/ABAC Policy Evaluator
- **Total Hidden Behavioral Assertions:** **90/90** (Inline), **90/90** (PoC), **90/90** (Original Concept) — **270/270 (100.0%) across all 9 live runs!**

## N = 3 Mean Comparison Matrix

| Metric (Mean across 3 Distinct Prompts) | Arm 1 — Native Inline Orchestrator | Arm 2 — PoC `Scout → Fork → 3 Crows` (Today) | Arm 3 — Original Concept `Direct Cold 3 Crows` | **Arm 2\* — Projected w/ Upstream Fork KV Fix** |
| :--- | :---: | :---: | :---: | :---: |
| **Hidden Behavioral Accuracy** | **90/90 (100%)** | **90/90 (100%)** | **90/90 (100%)** | 90/90 (100%) |
| **Mean Wall-Clock Time (min–max)** | **280.5 s** (190–376s) | **171.3 s** (155–182s, **1.64× faster**) | **191.2 s** (161–227s, **1.47× faster**) | **≤ 171.3 s** |
| **Mean Main Session Uncached In** | 100,140 | **39,569 (2.53× leaner)** | 42,130 (2.38× leaner) | **39,569** |
| **Mean Main Session Output Tokens** | 38,184 | **7,419 (5.1× leaner)** | 8,486 (4.5× leaner) | **7,419** |
| **Mean Crow Tool Calls (3 Crows)** | *(inline)* | **17.3 (2.02× fewer)** | 35.0 | **17.3** |
| **Mean Total Uncached Input** | 100,140 | 173,854 *(fork T1 miss)* | 147,806 | **114,177 (-59,677 saved)** |
| **Mean Effective Weighted In (`U+0.05C`)** | 122,022 | 200,131 | 174,811 | **143,438 (-28.3% vs Arm 2, -17.9% vs OC)** |
| **Mean Total Output Tokens (All Agents)** | 38,184 | **28,059 (-26.5%)** | 33,008 | **28,059** |
| **Emulated Cost — Uncached Input** | $0.3004 *(50/50: $0.2253)* | $0.3201 | $0.2849 | **$0.2306** |
| **Emulated Cost — Cached Read** | $0.0656 *(50/50: $0.0492)* | $0.0514 | $0.0517 | $0.0559 |
| **Emulated Cost — Output** | $0.5728 *(50/50: $0.4296)* | **$0.2661** | $0.3112 | **$0.2661** |
| **Emulated Total API Cost (USD / Run)** | **$0.9388** *(100% Neon)*<br>**$0.7041** *(50/50 blend)*<br>$0.4694 *(100% H2 floor)* | **$0.6376**<br>*(-1.6% vs OC · -9.4% vs 50/50 · -32.1% vs Neon)* | **$0.6478**<br>*(-8.0% vs 50/50 · -31.0% vs Neon)* | **$0.5526**<br>*(**-$0.0850 / -13.3% vs Arm 2** · **-14.7% vs OC** · **-21.5% vs 50/50** · **-41.1% vs Neon**)* |

## Emulated API Cost Breakdown by Model Tier & Token Type (N = 3 Mean)

| Arm | Master Cost (`Neon`) | Murder Cost (`Hydrogen`) | Uncached In ($) | Cached Read ($) | Output ($) | **Total USD / Run** | Break-Even Arm 1 Neon Share |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Arm 1 — Inline Orchestrator** *(100% Neon upper)* | $0.9388 | — | $0.3004 | $0.0656 | $0.5728 | **$0.9388** | 100.0% |
| **Arm 1 — Inline Orchestrator** *(50/50 Neon/H2 ref)* | — | — | $0.2253 | $0.0492 | $0.4296 | **$0.7041** | 50.0% |
| **Arm 1 — Inline Orchestrator** *(100% H2 lower)* | — | $0.4694 | $0.1502 | $0.0328 | $0.2864 | $0.4694 | 0.0% |
| **Arm 2 — PoC `Scout → Fork` (Today)** | $0.2540 | $0.3836 | $0.3201 | $0.0514 | $0.2661 | **$0.6376** | **>35.8% Neon** |
| **Arm 3 — Original Concept (Direct Cold)** | $0.2761 | $0.3717 | $0.2849 | $0.0517 | $0.3112 | **$0.6478** | >38.0% Neon |
| **Arm 2\* — PoC w/ Upstream Fork KV Fix** | $0.2540 | **$0.2986** | **$0.2306** | $0.0559 | **$0.2661** | **$0.5526** | **>17.7% Neon** |

## Per-Suite Raw Results & Emulated API Cost Breakdown

| Suite | Arm | Score | Hidden | Time (s) | Total Uncached | Cache Read | Output | Crow Tools | Master $ (`Neon`) | Murder $ (`H2`) | **Total API Cost ($)** | **Arm 2\* Projected ($)** |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `ledger` | inline | 100/100 | 30/30 | 376.4s | 132,130 | 636,391 | 53,110 | — | *(mixed)* | *(mixed)* | $1.2885 *(50/50: $0.9664)* | — |
| `ledger` | poc | 85/100 | 30/30 | 182.2s | 201,232 | 601,199 | 32,939 | 15 | $0.2594 | $0.4643 | **$0.7237** | **$0.6127** *(-$0.1109)* |
| `ledger` | oc | 85/100 | 30/30 | 185.5s | 167,229 | 652,718 | 37,675 | 38 | $0.2670 | $0.4489 | **$0.7158** | — |
| `gate` | inline | 100/100 | 30/30 | 275.6s | 86,007 | 350,172 | 37,198 | — | *(mixed)* | *(mixed)* | $0.8685 *(50/50: $0.6514)* | — |
| `gate` | poc | 100/100 | 30/30 | 176.7s | 171,060 | 590,048 | 27,144 | 21 | $0.2535 | $0.3777 | **$0.6312** | **$0.5558** *(-$0.0754)* |
| `gate` | oc | 100/100 | 30/30 | 226.8s | 134,329 | 608,679 | 34,628 | 39 | $0.2518 | $0.3809 | **$0.6328** | — |
| `stream` | inline | 100/100 | 30/30 | 189.6s | 82,283 | 326,344 | 24,245 | — | *(mixed)* | *(mixed)* | $0.6595 *(50/50: $0.4946)* | — |
| `stream` | poc | 100/100 | 30/30 | 155.1s | 149,269 | 385,386 | 24,093 | 16 | $0.2491 | $0.3090 | **$0.5580** | **$0.4892** *(-$0.0688)* |
| `stream` | oc | 100/100 | 30/30 | 161.4s | 141,859 | 358,943 | 26,721 | 28 | $0.3094 | $0.2854 | **$0.5948** | — |

## Methodological Notes

1. **Run 1 (`corvus-ledger`) Typecheck Note:** Arms 2 & 3 passed **30/30** hidden behavioral assertions and **15/15** baseline tests on Run 1, losing only the 15-point `tsc` check because the isolated temp workspace lacked an ambient `src/env.d.ts` declaration for `node:crypto` (whereas Arm 1 inlined its own declarations). Adding `src/env.d.ts` to all three fixtures fixed this cleanly; Runs 2 & 3 scored **100/100** across all 6 runs.
2. **Why Raw-Token API Cost Emulation Replaces `/usage` Quota Deltas:** All token counters (`inputTokens`, `cacheReadTokens`, `outputTokens`) are exact, synchronous per-session wire telemetry from `agy acp` / `agy -p --output-format json`. By contrast, Antigravity's `/usage` quota buckets (`gemini-5h` and `gemini-weekly`) are rolling-window, asynchronously settled account counters whose 20–40s inter-arm settlement lag and window-expiry drift (±0.5%–0.8%) rival per-run deltas (e.g., on `stream` PoC, a `0.644%` weekly debit settled 20s after `quotaAfter` was recorded). Emulating USD cost directly from exact per-model token telemetry eliminates settlement noise and accurately reflects Gemini 4's **2× Neon-vs-Hydrogen tier ratio** and **5× output-vs-input weight** (`$15/$7.50` vs `$3/$1.50` per 1M tokens).
3. **Arm 1 (`gemini-pro-orchestrator-neon`) Attribution Bounds & Break-Even Share:** Because `agy -p --output-format json` reports one aggregate usage tuple for Arm 1 without splitting internal Neon planner vs. Hydrogen executor turns, we report exact bounds (**100% Neon** `$0.9388` ceiling, **50/50 blend** `$0.7041` reference, **100% Hydrogen** `$0.4694` floor). Since Gemini 4 Neon is exactly 2.0× Hydrogen across every token category, Arm 1's cost is `C_H2 × (1 + p)` where `p` is Arm 1's Neon token share: **Arm 2 (today) is strictly cheaper than Inline whenever Arm 1 runs >35.8% Neon**, and **Arm 2\* (with the fork KV fix) is strictly cheaper whenever Arm 1 runs >17.7% Neon**.
4. **Output Token Accounting & Arm 2\* Projection Formula:** In `agy -p`, `outputTokens` strictly includes `thinkingTokens` (`inputTokens + outputTokens === totalTokens` across all 9 runs) and is billed at Gemini 4's unified output rate (which includes reasoning/thinking tokens). Even under a worst-case sensitivity check where `agy acp` `crowThoughtTokens` were billed additively (`+$0.0350/run` on PoC, `+$0.0470/run` on OC), every relative ranking holds (Arm 2\* remains lowest at `$0.5876`, beating OC's `$0.6948` by `-15.4%`). Arm 2\* shifts `max(0, scoutContextTokens - 2,050) × 3` tokens (`59,677` mean Hydrogen tokens across 27,995 / 19,681 / 18,151 Scout contexts) from uncached input (`$1.50/1M`) to cached read (`$0.075/1M`), saving `$1.425/1M` (`-$0.0850/run`).