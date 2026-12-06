# Crow`d`-Control: Caching Mechanics, Methodology & Benchmark Protocol

This document details the underlying prompt-caching mechanics of **Gemini 4** and **Google Antigravity (`agy`)**, why inline orchestration incurs a measurable "Cache Tax," and how **Crow`d`-Control** uses `agy acp` `session/fork` to achieve high cache hit rates across a parallel **Murder** of **Crows**.

---

## 1. Gemini 4 & Antigravity Caching Mechanics

On Gemini 4 models (Carbon, Neon, Hydrogen), prompt caching is **implicit-only**—there are no manual cache-creation calls and no storage fees. Matching prefixes receive a **95% input token discount**.

### Fixed 4-Part Request Serialization
Implicit caching matches tokenized requests strictly from **Token 0 onward**. A single differing token invalidates everything after it. Gemini 4 serializes requests in this exact top-to-bottom order:

1. **Model Configuration & Built-in Server Tools:** `thinking_level` serializes first, followed by generic JSON-mode instructions and server tools.
2. **Tools & Function Declarations:** Built-in tools, deferred tools (sorted alphabetically), non-deferred custom functions (in array order), and non-deferred MCP tools.
3. **Developer `system_instruction`:** Lands *after* all tool declarations (including always-on plugin `rules/AGENTS.md`).
4. **Conversation History & User Input:** Oldest turns first, with dynamic grounding context and JSON schemas injected right before the latest user turn.

### Core Cache Constraints
* **4,096-Token Floor:** Implicit caching does not activate until the shared prefix exceeds **4,096 tokens**.
* **2,050-Token Trailing Window:** Every request recomputes the trailing **2,050 tokens** at the standard uncached input rate. If a new turn adds fewer than 2,050 tokens, the cache lookup snaps back into the previous turn.
* **Weight-Locked KV Caches:** The cache stores model-specific Key-Value attention tensors, not raw text. Switching models mid-session (e.g., Neon → Hydrogen) guarantees a **0% cache hit** on the first turn after the switch.
* **Eviction & The ~5-Minute Hot Cliff:** While Google supports Durable Implicit Caching (spilling evicted RAM prefixes to encrypted SSD), real-world Antigravity telemetry shows a sharp **~5-minute hot in-memory eviction cliff**. Idle gaps beyond 5 minutes frequently trigger full misses.

### Silent Cache-Busters
* Toggling `thinking_level` mid-session (invalidates 100% of the prefix).
* Adding, removing, or reordering non-deferred tool declarations.
* Injecting dynamic values (timestamps, turn counters, Crow UUIDs) into `system_instruction` or pre-fork Scout prompts.

---

## 2. Why Native Inline Orchestration Loses Efficiency

Antigravity's native **Orchestrator** trades cache efficiency for single-thread convenience:
* **Strengths:** 27–35% faster turn latency via Hydrogen execution and automatic escalation back to the heavy planner when verification fails.
* **Weakness (The Ping-Pong Trap):** Every handoff between heavy and light models pays a full cache-rebuild penalty. Unless the light model runs a long, uninterrupted streak (10+ turns) to amortize that rebuild, the uncached handoff tokens wipe out Hydrogen's per-token price advantage.

---

## 3. The Crow`d`-Control Methodology (`Master → Scout → Fork → Murder`)

Crow`d`-Control separates **Control Plane reasoning** from **Data Plane execution** while exploiting prefix sharing across identical light-model branches.

### Pipeline Flow
1. **Master (Heavy Model — Antigravity 2.0):** Confirms the Murder profile (`Hydrogen;High` default, `Hydrogen;Medium` Low Profile, or `Hydrogen;xHigh` Extra), produces `plan.md`, and defines the targeted research scope + disjoint file ownership. Remains clean and append-only by never ingesting raw tool logs.
2. **Scout (Light Model):** Opens a fresh `agy acp` session (`session/new`), locks the chosen profile, loads `plan.md` and the target files, and warms the KV cache once.
3. **Immediate Fan-Out (`session/fork`):** Within seconds of the Scout completing (well inside the ~5-minute hot window), the adapter forks the Scout's session *N* times.
4. **Parallel Murder (Crows — Same Light Model):** Each forked Crow receives its unique 9-section Delegation Contract as the **final appended post-fork user message**, hitting the Scout's hot KV cache immediately and returning a compact Canonical Crow Output Contract.

### The 4 Laws of Fork Hygiene
1. **Model & Thinking-Level Parity:** Scout and every Crow in the Murder must run on the exact same resolved model and `thinking_level`.
2. **Tool Schema Parity:** Never give the Scout read-only tools and add write tools for Crows—mutating the tool array busts 100% of the cache. Give the Scout the full Crow toolset in the schema and enforce read-only behavior via prompt instructions + permission guard.
3. **Zero Pre-Fork Dynamics:** Keep everything above the fork line byte-for-byte identical. Crow `TASK_ID`s and specific task assignments belong strictly in the post-fork user message.
4. **Time-Boxed Crows (< 3 Minutes):** Prefer 2–4 parallel short Crows over one 10-minute Crow so reports return before Master's hot cache evicts.

---

## 4. Plugin & Adapter Architecture

Crow`d`-Control wraps the official `agy acp` stdio server behind one shared TypeScript core (`src/core/`) with two entrypoints:

* **Path B — Antigravity 2.0 MCP-to-ACP Bridge + Murder Monitor MCP App (`src/mcp/`, `src/ui/`):** Primary interactive experience. Exposes `crowd_control_scout`, `crowd_control_fork_murder`, `crowd_control_wait_murder`, `crowd_control_monitor`, `crowd_control_peek`, and `crowd_control_cancel`, plus an interactive `ui://crowd-control/monitor.html` side panel (`aux_pane`) and sidebar view (`global`). Prevents MCP tool-schema recursion via the `CROWD_CONTROL_CHILD=1` env sentinel (child instances expose `tools: []` and `resources: []`).
* **Path A — Standalone CLI (`src/cli/orchestrate.ts` / `dist/orchestrate.mjs`):** Zero-daemon runner (`node dist/orchestrate.mjs run manifest.json`) for headless runs, CI, and reproducible 3-Arm benchmarks.
* **Debugging:** Always inspect per-run ACP JSON-RPC logs (`<dataDir>/runs/<runId>/acp.log`) and `~/.gemini/antigravity-cli/log/acp-*.log`.

---

## 5. Benchmark Protocol (`benchmarks/run-benchmark.ts`)

To verify Crow`d`-Control rigorously without falling for Antigravity's coarse UI quota rounding, all benchmarks use a **3-Arm Test Matrix** on a real repository reset to an identical commit (`git reset --hard`) before each arm.

### Test Task Requirements
* Shared codebase context: **30,000–60,000 tokens** (comfortably above the 4,096-token floor).
* Deliverable: **3 independent file edits** verified by an automated test suite.

### The 3 Arms
* **Arm A (Baseline — Inline Orchestrator):** Full task executed in a single native Antigravity Orchestrator session.
* **Arm B (Control — Cold Crows):** Master spawns 3 independent, unforked `session/new` light-model Crows. Establishes the `0%` Turn-1 cache baseline.
* **Arm C (Treatment — Crow`d`-Control Murder):** Master → Scout (`session/new`) → 3× `session/fork` → parallel `session/prompt`.

### Metrics Captured
1. **Per-Turn Token Split:** `input_tokens` (uncached), `cache_read_tokens`, and `output_tokens` from ACP JSON telemetry—specifically isolating **Turn-1 Crow Cache Hit %**.
2. **Exact Quota Delta (`remaining_fraction`):** Captured before and after each batch (3–5 runs per arm) using `agy -p /usage --output-format json` (zero quota cost).
3. **Wall-Clock Latency:** Total seconds from dispatch to passing tests.
4. **Correctness:** Automated test suite pass/fail.

### Confounder Controls
* **Cross-Arm Cache Isolation:** Inject a unique salt string (`// bench-run-id: arm-b-01`) into the top of the prompt for each arm so earlier arms cannot accidentally warm later arms.
* **Environment Lock:** Pause concurrent account activity during runs. Keep `--agent` flags identical across Arms B and C to avoid custom-agent quota multiplier skew.

---

## 6. Results Log *(Live Empirical Results — `agy` v1.5.25)*

### Live N = 3 Multi-Domain 3-Arm End-to-End Benchmark (`benchmarks/run-3arm-benchmark.ts`)

Executed single-shot across **3 distinct engineering domains** (9 live end-to-end runs, freshly salted temp workspaces per run, `Neon;medium` Master + `Hydrogen;low` Crows):
1. [`benchmarks/fixture-repo/`](./benchmarks/fixture-repo/) (`corvus-ledger` — FinTech Rate Limiter, Double-Entry Reconciler, HMAC Webhooks; 30 hidden assertions)
2. [`benchmarks/fixture-gate/`](./benchmarks/fixture-gate/) (`corvus-gate` — Resilience Circuit Breaker, Reservable Token Bucket, Priority DAG Scheduler; 30 hidden assertions)
3. [`benchmarks/fixture-stream/`](./benchmarks/fixture-stream/) (`corvus-stream` — Security PII Log Redactor, Percentile Metric Aggregator, RBAC/ABAC Policy Evaluator; 30 hidden assertions)

#### N = 3 Mean Comparison Matrix *(Full raw breakdown: [`benchmarks/results/N3-SUMMARY.md`](./benchmarks/results/N3-SUMMARY.md))*

| Metric (Mean across 3 Distinct Prompts) | Arm 1 — Native Inline Orchestrator (`gemini-pro-orchestrator-neon`) | Arm 2 — PoC Crow`d`-Control (`Scout → Fork → 3 Crows`, today) | Arm 3 — Original Concept (`Direct Cold 3 Crows`, no Scout/Fork) | **Arm 2\* — Projected w/ Upstream Cross-Fork KV Sharing** |
| :--- | :---: | :---: | :---: | :---: |
| **Hidden Behavioral Accuracy** | **90 / 90 (100%)** | **90 / 90 (100%)** | **90 / 90 (100%)** | 90 / 90 (100%) |
| **Mean Wall-Clock Time (min–max)** | 280.5 s *(190–376s)* | **171.3 s** *(155–182s, **1.64× faster**)* | 191.2 s *(161–227s, 1.47× faster)* | **≤ 171.3 s** |
| **Mean Main Session Uncached Input** | 100,140 | **39,569 (2.53× leaner)** | 42,130 *(2.38× leaner)* | **39,569** |
| **Mean Main Session Output Tokens** | 38,184 | **7,419 (5.1× leaner)** | 8,486 *(4.5× leaner)* | **7,419** |
| **Mean Crow Tool Calls (3 Crows)** | *(inline)* | **17.3 (2.02× fewer)** | 35.0 | **17.3** |
| **Mean Total Uncached Input Tokens** | 100,140 | 173,854 *(fork T1 miss)* | 147,806 | **114,177** *(**-59,677** saved; -34.3% vs Arm 2)* |
| **Mean Effective Weighted In (`U + 0.05·C`)** | 122,022 | 200,131 | 174,811 | **143,438** *(-28.3% vs Arm 2, -17.9% vs OC)* |
| **Mean Total Output Tokens (All Agents)** | 38,184 | **28,059 (-26.5%)** | 33,008 | **28,059** |
| **Emulated Cost — Uncached Input** | $0.3004 *(50/50: $0.2253)* | $0.3201 | $0.2849 | **$0.2306** |
| **Emulated Cost — Cached Read** | $0.0656 *(50/50: $0.0492)* | $0.0514 | $0.0517 | $0.0559 |
| **Emulated Cost — Output** | $0.5728 *(50/50: $0.4296)* | **$0.2661** | $0.3112 | **$0.2661** |
| **Emulated Total API Cost (USD / Run)** | **$0.9388** *(100% Neon)* / **$0.7041** *(50/50)* / $0.4694 *(H2 floor)* | **$0.6376** *(-1.6% vs OC, -9.4% vs 50/50, -32.1% vs Neon)* | **$0.6478** *(-8.0% vs 50/50, -31.0% vs Neon)* | **$0.5526** *(**-$0.0850 / -13.3% vs Arm 2**, **-14.7% vs OC**, **-21.5% vs 50/50**, **-41.1% vs Neon**)* |

#### Per-Suite Breakdown (`ledger`, `gate`, `stream`)

| Suite | Arm | Score | Hidden | Wall Time | Main Uncached | Total Uncached | Eff. Weighted In | Total Output | Crow Tools | Emulated API Cost (`Inline 50/50` / `PoC` / `OC` → `Arm 2*`) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `ledger` | inline / poc / oc | 100 / 85\* / 85\* | 30 / 30 / 30 | 376.4s / **182.2s** / 185.5s | 132k / **41k** / 42k | 132k / 201k / 167k | 164k / 231k / 200k | 53.1k / **32.9k** / 37.7k | — / **15** / 38 | $0.9664 / $0.7237 / $0.7158 → **$0.6127** |
| `gate` | inline / poc / oc | 100 / 100 / 100 | 30 / 30 / 30 | 275.6s / **176.7s** / 226.8s | 86k / 41k / **26k** | 86k / 171k / 134k | 104k / 201k / 165k | 37.2k / **27.1k** / 34.6k | — / **21** / 39 | $0.6514 / $0.6312 / $0.6328 → **$0.5558** |
| `stream` | inline / poc / oc | 100 / 100 / 100 | 30 / 30 / 30 | 189.6s / **155.1s** / 161.4s | 82k / **37k** / 59k | 82k / 149k / 142k | 99k / 169k / 160k | 24.2k / **24.1k** / 26.7k | — / **16** / 28 | $0.4946 / $0.5580 / $0.5948 → **$0.4892** |

> **Key Takeaway:** Across **3 distinct domains (270/270 hidden assertions)**, Arm 2 (`poc`) was **fastest on every single suite** (**1.64×** mean speedup vs Inline, faster than OC on all 3), kept Master **2.53× leaner**, generated **26.5% fewer total output tokens**, cut Crow tool calls in half (**17.3** vs **35.0**), and **already beat cold OC on exact Gemini 4 API cost emulation** (`$0.6376` vs `$0.6478`, beating Inline whenever Orchestrator runs **>35.8%** Neon). Yet Google's backend still absorbed **+73.6% higher uncached prefill** (`173.9k` vs `100.1k` Inline, and `+26.0k` worse than cold OC) **solely** due to the upstream Turn-1 `session/fork` cache miss (`-59,677` avoidable Hydrogen prefill tokens/run on a 21.9k mean Scout context). Fixing that single upstream behavior cuts Arm 2's uncached prefill by **-34.3%**, effective weighted input by **-28.3%**, and total emulated API cost to **`$0.5526/run`** (**-13.3%** vs Arm 2 today, **-14.7%** vs OC, **-21.5%** vs 50/50 Inline, and cheaper than Inline whenever Orchestrator runs **>17.7%** Neon) while remaining **1.64× faster** than Inline.

*(\*On Run 1 `corvus-ledger`, Arms 2 & 3 passed 30/30 hidden checks and 15/15 baseline tests, losing only the 15-pt `tsc` check due to missing ambient `src/env.d.ts` for `node:crypto` in isolated temp copies; `src/env.d.ts` was added to all 3 fixtures before Runs 2 & 3, where all 6 runs scored 100/100. Emulated API costs use standard paid-tier Gemini 4 rates: Neon `$3.00 / $0.15 / $15.00` and Hydrogen `$1.50 / $0.075 / $7.50` per 1M uncached / cached / output tokens; see [`N3-SUMMARY.md`](./benchmarks/results/N3-SUMMARY.md) for full tier breakdowns and why API cost emulation replaces rolling-window `/usage` quota deltas.)*

### Live Empirical Validation (`agy` v1.5.25 — 2026-12-06)

We validated the unmodified `agy` / `agy acp` v1.5.25 server with three strictly ToS-compliant, black-box experiments.

#### Experiment 0: N = 3 Controlled Inline Ping-Pong Cache Probe (`bun run probe:pingpong`)
Using official `agy -p --output-format stream-json` across all 3 suites (`ledger`, `gate`, `stream`; **180/180 hidden assertions**; full per-step breakdown in [`benchmarks/results/PINGPONG-N3-SUMMARY.md`](./benchmarks/results/PINGPONG-N3-SUMMARY.md)), comparing pinned single-model `gemini-4-neon-medium` vs. native inline `gemini-pro-orchestrator-neon`:

| Suite | Model | Time (s) | Calls | Hard Cliffs (`0%` hit) | Excess Cliff In | Uncached In | Output (Think) | Exact Emulated API Cost |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `ledger` | `single-neon` / `orch-neon` | **252.4s** / 321.1s | 12 / 15 | **0** / **1** *(Call #6)* | 0 / 33,854 | **69,826** / 122,021 | **27,070** / 48,021 | **`$0.6835`** / `$0.8151` *(+19.3%)* |
| `gate` | `single-neon` / `orch-neon` | **209.4s** / 260.9s | 11 / 12 | **0** / **2** *(Calls #5, #6)* | 0 / 45,926 | **55,668†** / 110,210 | **23,343** / 37,234 | **`$0.5668†`** / `$0.7030` *(+24.0%)* |
| `stream` | `single-neon` / `orch-neon` | **155.5s** / 217.0s | 8 / 12 | **0** / **1** *(Call #6)* | 0 / 21,252 | **41,524** / 81,117 | **16,156** / 27,517 | **`$0.3925`** / `$0.4975` *(+26.8%)* |
| **N = 3 Mean** | **`single-neon` / `orch-neon`** | **205.8s** / 266.3s *(+29.4%)* | 10.3 / 13.0 | **0** / **4 total (1.33/run)** | **0** / **33,677/run** | **55,673†** / 104,449 *(+87.6%)* | **22,190** / 37,591 *(+69.4%)* | **`$0.5476†`** / **`$0.6718`** *(**+22.7%**)* |

*(†Cold-normalized for `gate` Control Call #1's `12,218` residual system-prompt cache hit. On all 3 suites, Orchestrator spawned `0` subagents and crashed to `0.0%` cache hit `11–14s` after `exit_plan_mode` as decode speed jumped from `129–136 tok/s` Neon to `196–273 tok/s` Hydrogen. On `gate` and `ledger`, decoupled Arm 2\* (`$0.5558` and `$0.6127`) beats **both** Single-Model Neon and Inline Orchestrator while running `1.20×–1.76×` faster.)*

#### Experiment 1: 5-Turn Controlled Fork-Cache Probe (`bun run probe:fork-cache`)
Five zero-tool turns executed back-to-back within ~15 seconds on identical `gemini-4-hydrogen` (`low`) inside a single `agy acp` process:

| # | Turn | Session | Uncached `inputTokens` | `cachedReadTokens` | Cache Hit % | `outputTokens` |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| 1 | `S1` Turn 1 (cold `session/new`) | `S1` | 13,760 | 0 | **0.0%** | 2 |
| 2 | `S1` Turn 2 (same session) | `S1` | 2,135 | 11,711 | **84.6%** | 2 |
| 3 | `F1` Turn 1 (`session/fork` from `S1`) | `F1` | 13,932 | **0** | **0.0%** | 3 |
| 4 | `F1` Turn 2 (same forked session) | `F1` | 2,136 | 11,883 | **84.8%** | 3 |
| 5 | `S1` Turn 3 (back to original `S1`) | `S1` | 2,136 | 11,797 | **84.7%** | 3 |

*(Note how the `2,135`–`2,136` uncached tokens on cached turns match Gemini 4's documented ~2,050-token trailing recompute window plus the short prompt.)*

#### Experiment 2: 44.3k-Token Live `Scout → Fork → 2-Crow Murder` (`murder-20261205-171654-8318`)
A full read-only E2E run on `Hydrogen;Medium` (`gemini-4-hydrogen` / `medium`, 6 repository files, 44,313 warmed context tokens → 2 parallel forked Crows):

* **Functional parity:** Both Crows forked in <200 ms, inherited `gemini-4-hydrogen-medium` cleanly, answered accurately with line-level provenance using **zero redundant `read_file` calls**, and returned valid Canonical Crow Output Contracts (`5/5` Fork Hygiene checks passed).
* **Telemetry:**
  * Scout (`18c8a495`): `inputTokens: 43,724`, `cachedReadTokens: 13,618` (23.7% across its internal read loop; Call 2 matched Call 1's 13.6k prefix at 100%).
  * Crow 1 (`01833f17`, forked <200 ms later): `inputTokens: 45,532`, **`cachedReadTokens: 0` (`0.0%`)**.
  * Crow 2 (`5e059894`, forked <200 ms later): `inputTokens: 45,555`, **`cachedReadTokens: 0` (`0.0%`)**.

#### Proven Root Cause
Because Layer 1 (model config) + Layer 2 (function/tool declarations) serialize *before* Layer 3 (`system_instruction`) and exceed **~8,000+ identical tokens** (well above the 4,096-token floor), getting **`cachedReadTokens = 0`** (rather than a partial Layer 1–2 hit) on every forked Turn 1—while `F1` immediately jumps to **84.8%** on Turn 2 and `S1` stays at **84.7%** on Turn 3—proves:

1. **Primary Cause (Session-Scoped KV Keying / Shard Affinity):** `agy acp`'s `session/fork` mints a new `cascade_id` / `sessionId`, and the upstream `cloudcode-pa` serving layer partitions implicit KV-cache lookup and/or shard affinity strictly by `sessionId`.
2. **Secondary Factor (Layer 3 Session Metadata):** Antigravity embeds session-specific metadata (`Conversation ID`, `Artifact Directory Path`) inside Layer 3 (`system_instruction`), which also diverges at the fork boundary under strict Token-0 prefix matching.

---

## 7. Quantified Potential: Why Upstream Cross-Fork KV Sharing Is a Win-Win

Re-prefilling identical forked history hurts **both** sides: users exhaust weekly quota faster, and **Google's serving fleet wastes massive redundant prefill compute** on identical `session/fork` and `/swarm` worker contexts.

Assuming a realistic **45,000-token** warmed Scout context (`~2,500` uncached trailing + per-Crow prompt tokens on Turn 1 if cross-fork KV sharing is enabled):

| Parallel Forked Crows (*N*) | Uncached Prefill Today (`agy` v1.5.25, 0% Fork T1) | Uncached Prefill With Cross-Fork KV Sharing (~94% Fork T1) | Redundant Prefill Eliminated (Compute & Input Quota) |
| :---: | :---: | :---: | :---: |
| **2 Crows** | `135,000` tokens | `~50,000` tokens | **~63.0% saved** |
| **3 Crows** | `180,000` tokens | `~52,500` tokens | **~70.8% saved** |
| **5 Crows** | `270,000` tokens | `~57,500` tokens | **~78.7% saved** |
| **8 Crows (`/swarm` scale)** | `405,000` tokens | `~65,000` tokens | **~84.0% saved** |

For the ready-to-submit upstream feature request and exact reproduction instructions, see [**`docs/UPSTREAM_PROPOSAL.md`**](./docs/UPSTREAM_PROPOSAL.md).
