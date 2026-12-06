# Inline Orchestrator Ping-Pong Cache Probe — N = 3 Multi-Domain Summary

- **Antigravity CLI:** `1.5.25`
- **Telemetry Source:** Official unmodified `agy -p --output-format stream-json` (per-step `usage`, `duration_seconds`, `tool_name`, `subagent_info` on every `DONE` step)
- **Models Compared:**
  - **Control (Single Model):** `gemini-4-neon-medium` *(zero inline model switching possible)*
  - **Treatment (Native Inline Orchestrator):** `gemini-pro-orchestrator-neon` *(Antigravity's native inline Neon ↔ Hydrogen Orchestrator; note `agy` CLI rejects `--effort` on this slug)*
- **Suites Tested (N = 3 distinct domains, fresh salted Git temp workspace per run, 180/180 hidden behavioral assertions passed across all 6 runs):**
  1. `corvus-ledger` (~12.0k repo tokens) — [pingpong-ledger-2026-12-06T12-47-38-698Z.md](./pingpong-ledger-2026-12-06T12-47-38-698Z.md)
  2. `corvus-gate` (~5.7k repo tokens) — [pingpong-gate-2026-12-06T13-15-19-750Z.md](./pingpong-gate-2026-12-06T13-15-19-750Z.md)
  3. `corvus-stream` (~4.1k repo tokens) — [pingpong-stream-2026-12-06T13-08-50-279Z.md](./pingpong-stream-2026-12-06T13-08-50-279Z.md)

---

## 1. Executive Verdict: Hard Inline Cache Cliff Replicated 3/3 Suites

Across all 3 domains, **single-model `gemini-4-neon-medium` had `0` mid-session cache cliffs across 31 total LLM calls** (strictly monotonic `cache_read_tokens`, min post-cold hit `69.2%`, peak `96.4%`).

By contrast, **native inline `gemini-pro-orchestrator-neon` suffered `4` Hard KV Cache Cliffs (`cache_read_tokens === 0` mid-session) across 3 runs (`100%` reproduction, `1.33` cliffs/run, `101,032` total excess uncached prefill tokens)** with **`0` subagents spawned** (`subagent_info = []`):

1. **Deterministic `exit_plan_mode` Hard Cliff (3/3 suites, Call #6 every time):** After a heavy Neon planning call (`12.4k–19.6k` output, `8.1k–13.5k` thinking, `128.6–136.3 tok/s`), `exit_plan_mode` + `system_message` triggers an inline server-side handoff to Hydrogen. Just `11.0–13.7s` later (ruling out 5-minute TTL eviction), **`cache_read_tokens` crashes from `90–94%` straight to `0.0%`**, forcing a 100% uncached re-prefill (`32.3k–48.3k` tokens) while decode speed immediately jumps to **`196–273 tok/s`** (~1.8–2× Neon).
2. **Double Hard Cliff Observed on `corvus-gate`:** On `gate`, Call #5 (`step 20`, entering the heavy Neon planning turn, only `1.9s` after the preceding tool call) *also* hit a `0.0%` Hard Cliff (`25,134` uncached re-prefill) immediately before Call #6's `exit_plan_mode` Hard Cliff (`39,400` uncached re-prefill) — `45,926` excess uncached cliff tokens in a single run.
3. **Orchestrator Lost to Single-Model `gemini-4-neon-medium` on 3/3 Suites on Both Speed and Exact Split Cost:** Even after cold-normalizing `gate` Control's Call #1 residual system-prompt cache hit (`+12,218` tokens / `+$0.0348`), Orchestrator averaged **`+29.4%` slower** (`266.3s` vs `205.8s`), **`+87.6%` more uncached input** (`104,449` vs `55,673`), **`+69.4%` more output** (`37,591` vs `22,190`), and **`+22.7%` higher exact split-attributed API cost** (`$0.6718` vs `$0.5476`; `+19.7%` even under the most conservative Hydrogen-reader attribution on `gate`).

---

## 2. N = 3 Controlled Comparison Matrix (`Control` vs. `Orchestrator`)

| Metric (N = 3 Mean across `ledger`, `gate`, `stream`) | Control — Single Model (`gemini-4-neon-medium`) | Treatment — Inline Orchestrator (`gemini-pro-orchestrator-neon`) | Delta (Orch vs. Control) |
| :--- | :---: | :---: | :---: |
| **Hidden Behavioral Accuracy** | **90/90 (100%)** | **90/90 (100%)** | Tied |
| **Mean Wall-Clock Time** | **205.8 s** | 266.3 s | **+29.4% slower** |
| **Mean Main LLM Calls / Subagents** | 10.3 calls / 0 subagents | 13.0 calls / **0 subagents** | +2.7 calls (100% inline) |
| **Total Mid-Session Hard Cliffs (`0%` hit)** | **0** *(0 / 31 calls)* | **4** *(1.33/run; 3/3 suites)* | **+4 Hard Cliffs** |
| **Mean Excess Cliff Uncached Prefill** | **0 tokens** | **33,677 tokens/run** *(101,032 total)* | **+33.7k wasted prefill/run** |
| **Mean Total Uncached Input** | **55,673** *(cold-norm; 51,600 raw)* | 104,449 | **+87.6%** *(+102.4% raw)* |
| **Mean Total Output Tokens** | **22,190** | 37,591 | **+69.4%** |
| **Mean Exact Emulated API Cost (USD)** | **`$0.5476`** *(cold-norm; `$0.5360` raw)* | **`$0.6718`** *(exact split; `$0.6554` alt\*)* | **+22.7%** *(+19.7% alt\*)* |
| **Measured Orchestrator Neon Share** | 100.0% | **42.9%** *(37.3% / 49.6% / 41.9%)* | Validated N = 3 break-even |

*(\*`alt` credits `gate` Calls 1–4 before Hard Cliff #1 at Hydrogen rates instead of Neon, reducing `gate` Orchestrator from `$0.7030` to `$0.6536` and N = 3 mean to `$0.6554` — still `+19.7%` more expensive than cold-normalized Single-Model Neon.)*

---

## 3. Per-Suite Raw Breakdown (`probe:pingpong`)

| Suite (Repo Size) | Arm | Hidden | Time (s) | Calls | Hard Cliffs (`0%`) | Excess Cliff In | Uncached In | Cache Read | Output (Think) | Neon $ | H2 $ | **Exact Total USD** |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `ledger` (~12.0k) | `single-neon` | 30/30 | **252.4s** | 12 | **0** | 0 | **69,826** | 453,075 (86.6%) | 27,070 (5,898) | $0.6835 | — | **$0.6835** |
| `ledger` (~12.0k) | `orch-neon` | 30/30 | 321.1s | 15 | **1** *(Call #6)* | 33,854 | 122,021 | 675,625 (84.7%) | 48,021 (17,506) | $0.4425 | $0.3726 | **$0.8151** *(+19.3%)* |
| `gate` (~5.7k) | `single-neon` | 30/30 | **209.4s** | 11 | **0** | 0 | **55,668\*** *(43,450 raw)* | 331,106\* | 23,343 (7,264) | $0.5668\* | — | **$0.5668\*** *($0.5320 raw)* |
| `gate` (~5.7k) | `orch-neon` | 30/30 | 260.9s | 12 | **2** *(Calls #5, #6)* | 45,926 | 110,210 | 336,241 (75.3%) | 37,234 (13,122) | $0.4664 | $0.2366 | **$0.7030** *(+24.0%; $0.6536 alt)* |
| `stream` (~4.1k) | `single-neon` | 30/30 | **155.5s** | 8 | **0** | 0 | **41,524** | 170,462 (80.4%) | 16,156 (4,329) | $0.3925 | — | **$0.3925** |
| `stream` (~4.1k) | `orch-neon` | 30/30 | 217.0s | 12 | **1** *(Call #6)* | 21,252 | 81,117 | 301,664 (78.8%) | 27,517 (9,929) | $0.2936 | $0.2039 | **$0.4975** *(+26.8%)* |

*(\*`gate` Control Call #1 hit `12,218` residual cached tokens on Antigravity's static system prompt from the `stream` run 3.5 minutes earlier; `cold-norm` adds back `+12,218` uncached tokens / `+$0.0348` to remove any warm-start bias.)*

---

## 4. Unified 5-Architecture Comparison & Context-Scaling Crossover (N = 3)

Combining `probe:pingpong` with [N3-SUMMARY.md](./N3-SUMMARY.md) across the exact same 3 suites (`ledger`, `gate`, `stream`):

| Architecture (N = 3 Mean) | Mean Wall Time | Mean Uncached In | Mid-Session / Fork Cliffs | `stream` (~4.1k) | `gate` (~5.7k) | `ledger` (~12.0k) | **N = 3 Mean USD** |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Native Inline Orchestrator** (`probe:pingpong`) | 266.3 s | 104,449 | **1.33 Hard Cliffs/run** | $0.4975 | $0.7030 | $0.8151 | **$0.6718** *(exact split)* |
| **Direct Cold 3 Crows (`OC`)** (`Neon;med + H2;low`) | 191.2 s *(1.39×)* | 147,806 | *(3 cold Crows)* | $0.5948 | $0.6328 | $0.7158 | **$0.6478** *(-3.6% vs Orch)* |
| **Crow`d`-Control PoC Today** *(0% fork T1)* | **171.3 s** *(1.55×)* | 173,854 | *(3× fork T1 misses)* | $0.5580 | $0.6312 | $0.7237 | **$0.6376** *(-5.1% vs Orch)* |
| **Single-Model Neon Medium** (`probe:pingpong`) | 205.8 s | **55,673** *(norm)* | **0** | **$0.3925** | $0.5668\* | $0.6835 | **$0.5476** *(cold-norm)* |
| **Crow`d`-Control Arm 2\* (w/ Upstream Fork KV Fix)** | **≤ 171.3 s** *(**1.55× vs Orch**, **1.20× vs Neon**)* | 114,177 *(-59.7k saved)* | **0** | $0.4892 | **$0.5558** | **$0.6127** | **$0.5526** *(**-17.7% vs Orch**, **-14.7% vs OC**)* |

### Scaling Crossover Insight
- On tiny ~4k-token repos (`stream`), single-session Neon (`$0.3925`) stays cheaper than 5 sessions, though **Arm 2\*** (`$0.4892`) still beats Inline Orchestrator (`$0.4975`).
- At **~5.7k+ repo tokens (`gate`)**, **Arm 2\*** (`$0.5558`, `176.7s`) already beats **both** Single-Model Neon (`$0.5668`, `209.4s`) and Inline Orchestrator (`$0.7030`, `260.9s`).
- At **~12.0k repo tokens (`ledger`)**, **Arm 2\*** (`$0.6127`, `182.2s`) beats Single-Model Neon by **-10.4%** (`1.39×` faster) and Inline Orchestrator by **-24.8%** (`1.76×` faster) — and the advantage compounds linearly with repo size and worker count (`N`) once upstream cross-fork KV sharing is enabled.
