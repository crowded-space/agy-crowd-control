# Upstream Feature Request: Enable Cross-Fork Implicit KV Cache Sharing on `session/fork` & `/swarm` Forks

> **Target venues:** Google Antigravity Feedback / [Google AI Developers Forum (`discuss.ai.google.dev`)](https://discuss.ai.google.dev/)
> **PoC & 1-Command Reproducers:** [`github.com/crowded-space/agy-crowd-control`](https://github.com/crowded-space/agy-crowd-control) (`bun run probe:fork-cache`, `bun run probe:pingpong`, `bun run benchmark:3arm`)
> **Tested Environment:** `agy` CLI `v1.5.25` (`Antigravity ACP Server 1.5.25`), `gemini-4-neon-medium`, `gemini-pro-orchestrator-neon`, `gemini-4-hydrogen` (`low` & `medium`), Windows 11, official unmodified `agy` CLI & `agy acp` stdio server.

---

## 1. Executive Summary (Why This Is a Win-Win for Both Google and Users)

Antigravity CLI (`v1.5.23+`) and `/swarm` support conversation forking (`session/fork` in `agy acp` and `fork: "<member>"` in `/swarm`), enabling a decoupled **Control Plane (`Neon`) → Warm Scout (`Hydrogen`) → Parallel Forked Workers (`Hydrogen`)** architecture that avoids the inline model-switching cache cliff we empirically observed in Antigravity's native Orchestrator.

Controlled black-box telemetry on unmodified `agy v1.5.25` across **15 live end-to-end engineering runs** (plus two focused cache probes) establishes two complementary empirical findings:

1. **Inline Orchestrator (`gemini-pro-orchestrator-neon`) suffers a deterministic `0.0%` Hard KV Cache Cliff on model handoff (`3/3` domains, `4` total Hard Cliffs vs. `0` on single-model `gemini-4-neon-medium`):** When `exit_plan_mode` hands off inline from Neon Planner to Hydrogen Executor in the same thread, `cache_read_tokens` crashes from `90–94%` to `0` (`32.3k–48.3k` uncached re-prefill in 11–14s). Combined with heavy upfront planning (`12.4k–19.6k` output), native Orchestrator averaged **+29.4% slower** (`266.3s` vs `205.8s`), **+87.6% more uncached input** (`104.4k` vs `55.7k`), and **+22.7% higher exact split-attributed API cost** (`$0.6718` vs `$0.5476`) than single-model `gemini-4-neon-medium`.
2. **`session/fork` currently ALSO suffers a `0.0%` Turn-1 KV Cache Miss (`cachedReadTokens: 0`), even on the exact same model, thinking level, toolset, and ACP server process:** Forking a warm Scout (`Hydrogen`) into `N` parallel workers (`Hydrogen`) milliseconds later currently forces every forked branch to re-prefill 100% of identical parent context.

This creates a **lose-lose inefficiency** today:
- **For Google's serving infrastructure:** Every parallel `session/fork` branch (and every forked `/swarm` worker) forces TPU/GPU serving replicas to redundantly re-prefill 20k–100k+ identical parent context tokens that are already hot in memory on the parent session's shard.
- **For Antigravity users:** Re-prefilling identical parent history across parallel forks inflates input-token burn and prevents decoupled parallel `session/fork` orchestration from beating single-model Neon on small/medium repos—even though it is already **1.55× faster than Orchestrator** and **1.20× faster than Single-Model Neon**.

Enabling cross-fork implicit KV cache reuse on Turn 1 eliminates **~71%–84% of redundant prefill compute** across 3–8 parallel forked workers on 45k+ repos, and on our N = 3 benchmark flips decoupled `Scout → Fork` (**Arm 2\***) into the **only architecture that beats both Native Inline Orchestrator (-17.7% cost, 1.55× faster) and Single-Model Neon on ≥6k-token repos (-10.4% cost, 1.39× faster on `corvus-ledger`)**.

---

## 2. Empirical Evidence on Unmodified `agy v1.5.25`

### Finding A — Minimal 5-Turn `session/fork` Probe (`bun run probe:fork-cache`)

Strictly ToS-compliant, zero-tool 5-turn reproducer using only official `agy acp` JSON-RPC calls (`initialize`, `session/new`, `session/set_config_option`, `session/fork`, `session/prompt`, `session/close`):

```bash
git clone https://github.com/crowded-space/agy-crowd-control.git
cd agy-crowd-control
bun install
bun run probe:fork-cache --profile "Hydrogen;Low"
```

| # | Turn | Session | Uncached `inputTokens` | `cachedReadTokens` | Cache Hit % | `outputTokens` |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| 1 | `S1` Turn 1 (cold `session/new`) | `S1` | 13,760 | 0 | **0.0%** | 2 |
| 2 | `S1` Turn 2 (same session) | `S1` | 2,135 | 11,711 | **84.6%** | 2 |
| 3 | **`F1` Turn 1 (`session/fork` from `S1`)** | `F1` | **13,932** | **0** | **0.0%** | 3 |
| 4 | `F1` Turn 2 (same forked session) | `F1` | 2,136 | 11,883 | **84.8%** | 3 |
| 5 | `S1` Turn 3 (back to original `S1`) | `S1` | 2,136 | 11,797 | **84.7%** | 3 |

#### Larger Real-World Context Verification (`gemini-4-hydrogen` / `medium`, 6 Repo Files, 44.3k Tokens)

| Agent | ACP Session | Fork Latency | Uncached `inputTokens` | `cachedReadTokens` | Turn-1 Hit % |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Scout** (`session/new`, 6 `read_file` calls) | `18c8a495` | — | 43,724 | 13,618 *(internal Turn 2)* | 23.7% *(agg)* |
| **Forked Crow 1** (`session/fork`) | `01833f17` | <200 ms | 45,532 | **0** | **0.0%** |
| **Forked Crow 2** (`session/fork`) | `5e059894` | <200 ms | 45,555 | **0** | **0.0%** |

Both Crows answered accurately using zero `read_file` tool calls—confirming forked conversation history was intact—yet paid full uncached prefill on all ~45.5k tokens.

---

### Finding B — Why Inline Orchestration Cannot Avoid the Cache Cliff (`bun run probe:pingpong`)

Using official `agy -p --output-format stream-json` per-step telemetry across all 3 engineering domains (`corvus-ledger`, `corvus-gate`, `corvus-stream`; **180/180 hidden assertions passed**; full per-step traces in [`benchmarks/results/PINGPONG-N3-SUMMARY.md`](../benchmarks/results/PINGPONG-N3-SUMMARY.md)):

```bash
bun run probe:pingpong --suite ledger
bun run probe:pingpong --suite gate
bun run probe:pingpong --suite stream
```

| Suite | Model | Time (s) | Calls | Hard Cliffs (`0%` hit) | Excess Cliff Prefill | Total Uncached In | Output (Think) | Exact Emulated API Cost\* |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `ledger` | `gemini-4-neon-medium` *(Control)* | **252.4 s** | 12 | **0** *(min 69.4%)* | 0 | **69,826** | 27,070 (5,898) | **`$0.6835`** *(100% Neon)* |
| `ledger` | `gemini-pro-orchestrator-neon` | 321.1 s | 15 | **1** *(Call #6, `exit_plan_mode`)* | 33,854 *(48.3k @ 0%)* | 122,021 | 48,021 (17,506) | **`$0.8151`** *(Neon `$0.4425` + H2 `$0.3726`)* |
| `gate` | `gemini-4-neon-medium` *(Control)* | **209.4 s** | 11 | **0** *(min 69.2%)* | 0 | **55,668†** | 23,343 (7,264) | **`$0.5668†`** *(100% Neon, cold-norm)* |
| `gate` | `gemini-pro-orchestrator-neon` | 260.9 s | 12 | **2** *(Calls #5 & #6)* | 45,926 *(25.1k + 39.4k)* | 110,210 | 37,234 (13,122) | **`$0.7030`** *(Neon `$0.4664` + H2 `$0.2366`)* |
| `stream` | `gemini-4-neon-medium` *(Control)* | **155.5 s** | 8 | **0** *(min 70.2%)* | 0 | **41,524** | 16,156 (4,329) | **`$0.3925`** *(100% Neon)* |
| `stream` | `gemini-pro-orchestrator-neon` | 217.0 s | 12 | **1** *(Call #6, `exit_plan_mode`)* | 21,252 *(32.3k @ 0%)* | 81,117 | 27,517 (9,929) | **`$0.4975`** *(Neon `$0.2936` + H2 `$0.2039`)* |
| **N = 3 Mean** | **Single-Model Neon Medium** | **205.8 s** | 10.3 | **0 / 31 calls** | **0** | **55,673†** | **22,190** | **`$0.5476†`** |
| **N = 3 Mean** | **Inline Orchestrator (Neon)** | 266.3 s *(+29.4%)* | 13.0 | **4 total (1.33/run)** | **33,677/run** | 104,449 *(+87.6%)* | 37,591 *(+69.4%)* | **`$0.6718`** *(**+22.7%**; `$0.6554` alt)* |

*\*Gemini 4 standard paid-tier API rates (USD / 1M tokens): Neon `$3.00` in / `$0.15` cached / `$15.00` out; Hydrogen `$1.50` in / `$0.075` cached / `$7.50` out. †`gate` Control Call #1 hit `12,218` residual cached tokens on Antigravity's static system prompt from the prior run; cold-normalized figures add back `+12,218` uncached tokens / `+$0.0348` to eliminate warm-start bias.*

**Key observation:** Across all 3 suites, Orchestrator spawned `0` subagents (`subagent_info = []`) and suffered a `0.0%` Hard Cliff `11.0–13.7s` after `exit_plan_mode` as execution shifted from Neon (`129–136 tok/s`) to Hydrogen (`196–273 tok/s`) inside the same thread. On `corvus-gate`, it suffered **two** consecutive `0.0%` Hard Cliffs (Call #5 entering planning and Call #6 exiting planning). Even on single-shot tasks where Hydrogen only receives one handoff, Orchestrator averaged `+22.7%` higher API cost and `+29.4%` longer wall-clock time than plain `gemini-4-neon-medium`—and in multi-turn interactive debugging, every subsequent bounce pays another full `0%` cliff at deeper context.

---

### Finding C — Unified N = 3 5-Architecture Matrix & Context-Scaling Crossover (`ledger`, `gate`, `stream`)

Combining our N = 3 3-Arm benchmark ([`benchmarks/results/N3-SUMMARY.md`](../benchmarks/results/N3-SUMMARY.md), 9 runs, **270/270 hidden assertions**) with the N = 3 `probe:pingpong` runs above (6 runs, **180/180 hidden assertions** — **450/450 hidden assertions total**):

| Architecture (N = 3 Mean across `ledger`, `gate`, `stream`) | Mean Wall Time | Mean Master Uncached | Mean Total Uncached | Mean Output | `stream` (~4.1k) | `gate` (~5.7k) | `ledger` (~12.0k) | **N = 3 Mean USD** |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Native Inline Orchestrator** (`probe:pingpong`) | 266.3 s | 104,449 | 104,449 | 37,591 | $0.4975 | $0.7030 | $0.8151 | **$0.6718** *(exact split)* |
| **Direct Cold 3 Crows (`OC`)** (`Neon;med + H2;low`) | 191.2 s *(1.39×)* | 42,130 | 147,806 | 33,008 | $0.5948 | $0.6328 | $0.7158 | **$0.6478** *(-3.6% vs Orch)* |
| **Crow`d`-Control PoC Today** *(0% fork T1)* | **171.3 s** *(1.55×)* | **39,569** | 173,854 *(fork T1 miss)* | **28,059** | $0.5580 | $0.6312 | $0.7237 | **$0.6376** *(-5.1% vs Orch)* |
| **Single-Model Neon Medium** (`probe:pingpong`) | 205.8 s | 55,673† | **55,673†** | **22,190** | **$0.3925** | $0.5668† | $0.6835 | **$0.5476†** *(cold-norm)* |
| **Crow`d`-Control Arm 2\* (w/ Fork KV Fix)** | **≤ 171.3 s** *(**1.55× vs Orch**, **1.20× vs Neon**)* | **39,569** | 114,177 *(**-59.7k saved**)* | **28,059** | $0.4892 | **$0.5558** | **$0.6127** | **$0.5526** *(**-17.7% vs Orch**, **-14.7% vs OC**)* |

Notice the clear **context-scaling crossover**:
- On tiny ~4k-token repos (`stream`), single-session Neon (`$0.3925`) beats 5-session overhead, while **Arm 2\*** (`$0.4892`) still beats Inline Orchestrator (`$0.4975`).
- At **~5.7k+ repo tokens (`gate`)**, **Arm 2\*** (`$0.5558`, `176.7s`) already beats **both** Single-Model Neon (`$0.5668`, `209.4s`) and Inline Orchestrator (`$0.7030`, `260.9s`).
- At **~12.0k repo tokens (`ledger`)**, **Arm 2\*** (`$0.6127`, `182.2s`) beats Single-Model Neon by **-10.4%** (`1.39×` faster) and Inline Orchestrator by **-24.8%** (`1.76×` faster)—while cutting Crow tool calls in half (`17.3` vs `35.0` OC) and keeping Master `2.6×` leaner (`39.6k` vs `104.4k`).

---

## 3. Root-Cause Diagnosis (`session/fork` Turn-1 Miss)

Look at Turn 3 (`F1 Turn 1`) in the 5-turn probe table above:
- Layer 1 (model config & thinking level) and Layer 2 (built-in tool declarations) serialize **before** Layer 3 (`system_instruction`) and represent **~8,000+ identical tokens** (well above Gemini 4's 4,096-token implicit cache floor).
- If the only difference between `S1` and `F1` were session metadata inside Layer 3 (`system_instruction`), Layer 1+2 would still produce a partial multi-thousand-token cache hit on `F1 Turn 1`.
- Observing **`cachedReadTokens = 0`** on `F1 Turn 1`, followed immediately by **`84.8%`** on `F1 Turn 2` while **`S1 Turn 3`** remained warm at **`84.7%`**, strongly indicates **two compounding causes**:
  1. **Session-Scoped Cache Keying / Routing Affinity:** `session/fork` mints a new `cascade_id` / `sessionId`, and the upstream serving layer partitions implicit KV-cache lookup and/or replica routing strictly by `sessionId`.
  2. **Layer-3 Session Identifiers:** Session-specific fields embedded inside `system_instruction` (`Conversation ID`, `Artifact Directory Path`) also diverge between parent and child, invalidating Layer 4 (the forked history) under Token-0 prefix matching.

---

## 4. Quantified Production Impact (Compute & Cost Savings)

Consider a realistic multi-file engineering workflow where a Scout (or `/swarm` coordinator) warms **45,000 tokens** of codebase context before fanning out *N* parallel forked workers (`~2,500` uncached trailing + task tokens per worker on Turn 1 once cross-fork KV sharing works):

| Parallel Forked Workers (*N*) | Uncached Prefill Today (0% Fork T1) | Uncached Prefill With Cross-Fork KV Sharing | Redundant Prefill Eliminated | Hydrogen Turn-1 Cost Saved / Fan-Out |
| :---: | :---: | :---: | :---: | :---: |
| **2 workers** | 135,000 tokens | ~50,000 tokens | **~63.0%** | `$0.121` |
| **3 workers** | 180,000 tokens | ~52,500 tokens | **~70.8%** | `$0.182` |
| **5 workers** | 270,000 tokens | ~57,500 tokens | **~78.7%** | `$0.303` |
| **8 workers (`/swarm` scale)** | 405,000 tokens | ~65,000 tokens | **~84.0%** | `$0.485` |

At scale across Antigravity's `/swarm`, `/btw` side questions, `/fork`, and `agy acp` `session/fork` users, reusing the parent's warm KV prefix directly reduces peak TPU/GPU prefill compute load AND lowers Time-to-First-Token (TTFT) latency for every forked branch.

---

## 5. Proposed Upstream Changes

1. **Preserve Parent Cache-Routing Key on `session/fork`:** When `ForkConversation` creates a child `cascade_id`, allow the child's Turn 1 (or prefix-lookup routing key) to carry/inherit the parent's cache-affinity shard key (e.g., `root_cache_affinity_id` / `parent_session_id` hint on the serving router) so the request lands on the warm replica holding the parent's KV prefix.
2. **Keep Layer 3 (`system_instruction`) Byte-Identical Across Forks:** Move per-session identifiers (`Conversation ID`, `Artifact Directory Path`) out of Layer 3 (`system_instruction`)—either passing artifact paths dynamically via tool metadata or injecting a lightweight post-fork delta block in Layer 4 *after* the shared history prefix.
3. **Preserve Telemetry Visibility:** Keep exposing per-step `cache_read_tokens` / `cachedReadTokens` in `agy -p --output-format stream-json` and `agy acp`'s `session/prompt` response so ecosystem benchmarks can verify cross-fork hit rates once shipped.

We are happy to re-run `bun run probe:fork-cache`, `bun run probe:pingpong`, and `bun run benchmark:3arm` against any upcoming `agy` release to help verify the fix.
