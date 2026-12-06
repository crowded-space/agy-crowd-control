<p align="center">
  <img src="./assets/banner-horizontal.svg" alt="Crow`d`-Control — Master · Scout · Fork · Murder" width="100%" />
</p>

# Crow`d`-Control (`agy-crowd-control`)

> **Keep your Murder of Crows from murdering your weekly quota.**

**Crow`d`-Control** is an installable **Antigravity 2.0 plugin, MCP App, and CLI adapter** from [`crowded-space`](https://github.com/crowded-space) that replaces inline model-switching with **Control-Plane / Data-Plane isolation and KV-cache forking** over `agy acp`—backed by a reproducible black-box KV-cache benchmark suite (`450/450` hidden assertions across 15 live `agy` v1.5.25 runs) and an [upstream Antigravity serving proposal](./docs/UPSTREAM_PROPOSAL.md).

[![Antigravity Plugin](https://img.shields.io/badge/Antigravity-2.0_Plugin_%2B_MCP_App-635BFF?style=flat-square)](./plugin.json)
[![agy CLI](https://img.shields.io/badge/agy_CLI-v1.5.23%2B-000000?style=flat-square)](https://antigravity.google)
[![License: MIT](https://img.shields.io/badge/License-MIT-22C55E?style=flat-square)](./LICENSE)
[![Benchmarks](https://img.shields.io/badge/N%3D3_Benchmarks-450%2F450_Hidden_Assertions-635BFF?style=flat-square)](./benchmarks/results/N3-SUMMARY.md)

---

## Objective & Background: The Inline Orchestration "Cache Tax"

Antigravity's native **Orchestrator** (`gemini-pro-orchestrator-neon`) routes planning to a frontier model (Neon) and delegates execution to a faster, cheaper model (Hydrogen) inside the same conversation thread. On paper, this saves quota. In practice, it fights how Gemini 4 implicit KV caching works:

* **Inline model switches = `0.0%` Hard KV Cache Cliff.** Prompt caching stores model-specific KV attention tensors, not plain text. Switching from Neon to Hydrogen mid-thread forces the incoming model to re-prefill the entire growing history at full uncached cost.
* **The Ping-Pong Trap.** As verified live on `agy` v1.5.25 (`bun run probe:pingpong`), even a single `exit_plan_mode` handoff crashes `cache_read_tokens` from **90–94% straight to `0.0%`**, making native Inline Orchestrator **`+29.4%` slower**, **`+87.6%` heavier on uncached input**, and **`+22.7%` more expensive** than running plain single-model `gemini-4-neon-medium` directly.

**Our objective is two-fold:**
1. **Ship a practical Antigravity 2.0 workflow today** that keeps Master (`Neon`) lean and Control-Plane-only, executes parallel workstreams cleanly on `Hydrogen` via `agy acp` (`1.55×–1.64×` faster than Inline Orchestrator with live side-panel observability), and obeys all 4 Laws of Fork Hygiene.
2. **Provide reproducible black-box evidence for Google's Antigravity / Gemini serving team** proving why enabling **Turn-1 cross-fork implicit KV cache sharing** on `session/fork` (and native `/swarm` forks) eliminates **~71%–84%** of redundant parallel prefill compute—a win-win for both Google's serving fleet and user quota.

---

## The Architecture: `Master → Scout → Fork → Murder (Crows)`

Instead of switching models *inside* one thread, **Crow`d`-Control** decouples Control-Plane governance from Data-Plane execution and uses `agy acp`'s native `session/fork` method so a single light-model Scout warms shared context once for a parallel fleet of Crows:

1. **Master (Control Plane — Heavy Model in Antigravity 2.0):** Auto-opens the **Murder Monitor** side panel, runs preflight (`crowd_control_doctor`), prompts you to select a **Murder Profile**, plans the architecture (`plan.md`), enforces disjoint `ownedFiles`, and integrates verified reports. Never bloats its context with raw grep outputs or compiler logs.
2. **Scout (KV Warmer — Light Model via `agy acp` `session/new`):** Spins up on the chosen light profile, reads `plan.md` and target codebase files **once** under read-only instructions (while preserving full Worker tool-schema parity), paying the prefill cost once.
3. **Fork (`session/fork`):** Immediately forks the Scout's live session *N* times well inside the ~5-minute hot KV cache cliff.
4. **Murder (Parallel Crows — Same Light Model):** Each forked **Crow** receives its self-contained 9-section Delegation Contract strictly as the post-fork prompt, executes in parallel (< 3 min time-box) with **2.02× fewer tool calls** than cold workers and **~85% intra-Crow cache hits** today (**~90–95% Turn-1 hit target** once upstream cross-fork KV sharing lands), and returns a compact **Canonical Crow Output Contract** to Master.

### Murder Profiles (Confirmed at Initial Trigger)

When `/crowd-control` or `/crowd-control-direct` activates interactively, Master prompts you via `ask_question` to choose a profile for the Scout & Murder (single-shot prompts with an explicit `Profile:` skip the prompt and honor it verbatim):

| Tier | Profile String | Intended Use |
| :--- | :--- | :--- |
| **Default (Recommended)** | `Hydrogen;High` | Balanced reasoning depth & quota for multi-file execution |
| **Low Profile** | `Hydrogen;Medium` | Faster, lower-quota runs for straightforward parallel edits |
| **Extra** | `Hydrogen;xHigh` | Maximum Hydrogen reasoning budget for complex logic |

### Architecture Comparison

| Metric | Agy Native Orchestrator (Inline) | Cold `invoke_subagent` / Direct Cold | **Crow`d`-Control (`session/fork`)** |
| :--- | :--- | :--- | :--- |
| **Model Switching** | Inline (same thread, `0%` cliffs) | Separate cold threads | Isolated Control Plane + Warm Light Murder |
| **KV Cache Behavior** | Drops to `0%` at `exit_plan_mode` | `0%` per worker Turn 1 | **~85% intra-Crow today · ~90–95% Turn-1 target (Arm 2\*)** |
| **Master Context Bloat** | High (`100k+` uncached in) | Low (`~42k`) | **Lowest (`~39.6k`, 2.53× leaner Master)** |
| **Redundant File Reads** | Sequential in one thread | High (`35.0` Crow tool calls) | **Low (`17.3` Crow tool calls — 2.02× fewer)** |
| **Live Peeking (Agy 2.0)** | Single chat stream | Built-in subagent tabs | **Auto-opening `aux_pane` Murder Monitor MCP App** |
| **Parallel Fan-Out** | Sequential (`0` subagents observed) | Cold fan-out | **Automated parallel fan-out (`1.55×–1.64×` faster)** |

---

## Live Peeking: Murder Monitor (Antigravity 2.0 MCP App)

Built specifically for **Antigravity 2.0 (App)**, the bundled MCP-to-ACP bridge (`mcp_config.json`) ships an interactive **`ui://crowd-control/monitor.html`** MCP App with both `aux_pane` (side panel) and `global` (left sidebar) entrypoints:

* **Auto-opens on Turn 1:** Triggering `/crowd-control` or `/crowd-control-direct` calls `crowd_control_monitor({})` in parallel with preflight so the **Murder Monitor** opens automatically in Antigravity's side panel, armed with 3-second background auto-discovery polling that snaps live the moment Scout or Murder starts.
* **Live `Usage · Google AI Plan Limits`:** Displays real-time **5-Hour & Weekly remaining limits** via `agy -p /usage --output-format json` (zero model tokens, app-only MCP tool), reset countdowns, per-run burn deltas, and Gemini 4 paid API cost simulation—even in Empty State before launching a run.
* **Zero Master Context Bloat:** Live polling, full Crow transcript peeking (with scroll preservation), quota checks, and Cancel controls run through app-only MCP tools (`visibility: ["app"]`) hidden from Master.
* **Live KV Telemetry & File Jumping:** Watch Scout warmup tokens, per-Crow KV cache hit bars, active tool calls, the **3:00 target / ~5:00 hot-cache cliff** countdown bar, and click any touched file chip to open it in Antigravity's side file viewer (`com.google.antigravity/toggle-aux-pane`).
* **Recursion-Safe by Design:** Every spawned `agy acp` subprocess receives `CROWD_CONTROL_CHILD=1`, causing any child instance of our MCP server to advertise `tools: []` and `resources: []`—eliminating recursion and preserving 100% Scout/Crow tool-schema parity.

---

## Empirical Background & Live Benchmark Findings (`agy` v1.5.25)

> **Status:** Working, validated Antigravity 2.0 plugin + MCP App + ACP orchestrator PoC—already **`1.55×–1.64×` faster** than Inline Orchestrator and **2.53× leaner on Master**, with Turn-1 cross-fork KV cache sharing currently gated by an upstream `agy acp` / `cloudcode-pa` session-isolation behavior.

Across **15 live runs** on unmodified `agy` v1.5.25 spanning 3 independent TypeScript suites (`corvus-ledger`, `corvus-gate`, `corvus-stream`; **450/450 hidden behavioral assertions passed**), our black-box probes established three concrete findings:

### 1. Native Inline Orchestrator Suffers Deterministic `0.0%` Hard Cache Cliffs (`probe:pingpong`)

Comparing pinned single-model **`gemini-4-neon-medium`** against Antigravity's native **`gemini-pro-orchestrator-neon`** via `agy -p --output-format stream-json` (`180/180` hidden assertions across `ledger`, `gate`, `stream` — full data in [**`PINGPONG-N3-SUMMARY.md`**](./benchmarks/results/PINGPONG-N3-SUMMARY.md)):

* **Single-Model `gemini-4-neon-medium`:** **`0`** mid-session cache cliffs across 31 calls (strictly monotonic cache growth up to `96.4%`), mean **`205.8 s`**, `55,673` cold-normalized uncached input, **`$0.5476/run`**.
* **Native `gemini-pro-orchestrator-neon`:** Spawned **`0` subagents** (100% inline) and suffered **4 Hard `0.0%` KV Cache Cliffs across 3/3 suites** (Call #6 right after `exit_plan_mode` on every suite, `11–14 s` after the prior call, re-prefilling `32k–48k` tokens as decode speed jumped from ~`133 tok/s` to `196–273 tok/s`, plus a second cliff entering planning on `gate`). Mean: **`266.3 s` (+29.4% slower)**, `104,449` uncached input (**+87.6%**), exact split-attributed cost **`$0.6718/run` (+22.7% costlier)**.

### 2. `agy acp` `session/fork` Currently Returns `cachedReadTokens: 0` on Turn 1 (`probe:fork-cache`)

Even when forked `<200ms` after `S1` on the exact same model, thinking level, tool schema, and ACP process, `session/fork` misses KV cache on Turn 1 before immediately hitting `84.8%` on Turn 2:

| Turn | Session | Uncached `inputTokens` | `cachedReadTokens` | Cache Hit % |
| :--- | :---: | :---: | :---: | :---: |
| `S1` Turn 1 (cold `session/new`) | `S1` | 13,760 | 0 | **0.0%** |
| `S1` Turn 2 (same session) | `S1` | 2,135 | 11,711 | **84.6%** |
| **`F1` Turn 1 (`session/fork` from `S1`)** | `F1` | **13,932** | **0** | **0.0%** |
| `F1` Turn 2 (same forked session) | `F1` | 2,136 | 11,883 | **84.8%** |
| `S1` Turn 3 (original `S1` still warm) | `S1` | 2,136 | 11,797 | **84.7%** |

Because `session/fork` allocates a new `cascade_id` / `sessionId` (breaking per-session KV shard affinity and shifting Layer-3 session metadata), parallel forked Crows—and Antigravity's own `/swarm` forks—currently re-prefill identical parent history on Turn 1.

### 3. Unified 5-Architecture Comparison & Context-Scaling Crossover (`N = 3`)

Combining [**`N3-SUMMARY.md`**](./benchmarks/results/N3-SUMMARY.md) (3-Arm: `Inline`, `PoC`, `Direct Cold OC`) with [**`PINGPONG-N3-SUMMARY.md`**](./benchmarks/results/PINGPONG-N3-SUMMARY.md) (`Single-Model Neon` & exact-split `Inline Orchestrator`) using standard Gemini 4 API pricing emulation (`Neon $3/$0.15/$15` vs. `Hydrogen $1.50/$0.075/$7.50` per 1M tokens):

| Architecture (`N = 3` Mean, 100% Hidden Pass) | Mean Wall Time | Mean Uncached In | `stream` (~4.1k) | `gate` (~5.7k) | `ledger` (~12k) | **N = 3 Mean USD** |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Inline Orchestrator (`probe:pingpong` exact split) | 266.3 s | 104,449 | `$0.4975` | `$0.7030` | `$0.8151` | **`$0.6718`** |
| Direct Cold 3 Crows (`OC`, `/crowd-control-direct`) | 191.2 s | 147,806 | `$0.5948` | `$0.6328` | `$0.7158` | **`$0.6478`** |
| **Crow`d`-Control PoC Today** *(0% fork Turn 1)* | **171.3 s** | 173,854 | `$0.5580` | `$0.6312` | `$0.7237` | **`$0.6376`** |
| Single-Model `gemini-4-neon-medium` | 205.8 s | **55,673** | **`$0.3925`** | `$0.5668` | `$0.6835` | **`$0.5476`** |
| **Crow`d`-Control Arm 2\*** *(w/ Upstream Fork KV Fix)* | **≤ 171.3 s** | 114,177 | `$0.4892` | **`$0.5558`** | **`$0.6127`** | **`$0.5526`** |

* **Honest Context-Scaling Crossover:** On tiny ~4k-token repos (`stream`), single-session Neon stays cheapest because 5 sessions carry fixed system-prompt overhead. Starting at **~5.7k+ repo tokens (`gate`)** and widening sharply on **`ledger` (~12k)**, decoupled `Scout → Fork` with Turn-1 KV sharing (**Arm 2\***) beats **both** Single-Model Neon (**-10.4%**, `1.39×` faster) and Inline Orchestrator (**-24.8%**, `1.76×` faster)—and at 45k+ real-world repo contexts across 3–8 forks, fixing upstream Turn-1 cross-fork KV sharing saves **~71%–84%** of redundant prefill compute.

**Full Research & Upstream Docs:**
* **Upstream engineering proposal (root cause + win-win math + 1-command reproducers):** [**`docs/UPSTREAM_PROPOSAL.md`**](./docs/UPSTREAM_PROPOSAL.md)
* **N = 3 Ping-Pong Hard-Cliff Probe Report:** [**`benchmarks/results/PINGPONG-N3-SUMMARY.md`**](./benchmarks/results/PINGPONG-N3-SUMMARY.md)
* **N = 3 3-Arm Benchmark Summary & Rubric:** [**`benchmarks/results/N3-SUMMARY.md`**](./benchmarks/results/N3-SUMMARY.md) · [**`benchmarks/RUBRIC.md`**](./benchmarks/RUBRIC.md)
* **Full research methodology & design notes:** [**`RESEARCH.md`**](./RESEARCH.md)

---

## Prerequisites & Installation

### 1. Prerequisites
* **Antigravity 2.0 (App)** (`v2.34.0+` for the interactive Murder Monitor side panel; also works in Antigravity CLI/IDE as plain-text MCP tools or via Path A CLI).
* **Antigravity CLI (`agy`) v1.5.23+** (required for `session/fork` in `agy acp`):
  * **Windows (PowerShell):** `irm https://antigravity.google/cli/install.ps1 | iex`
  * **macOS / Linux:** `curl -fsSL https://antigravity.google/cli/install.sh | bash`
  * Authenticate once: `agy acp --login` (or reuse your Antigravity keyring sign-in).
* **Runtime:** Node.js 20+ (used by the pre-bundled `dist/mcp-server.mjs` and `dist/orchestrate.mjs`) and Bun 1.2+ for development/building.

### 2. Install as an Antigravity Plugin

```bash
# Clone & build (dist/ is ready to run via Node with zero runtime deps)
git clone https://github.com/crowded-space/agy-crowd-control.git
cd agy-crowd-control
bun install
bun run build

# Validate and install locally with agy CLI
agy plugin validate --strict .
agy plugin install .
```

Or copy/symlink the repository folder directly into `~/.gemini/config/plugins/crowd-control/`.

### 3. Usage Modes

* **Path B — Antigravity 2.0 Plugin + Murder Monitor (Recommended):**
  Invoke `/crowd-control` in Antigravity 2.0 chat. Master immediately opens the **Murder Monitor** side panel (`crowd_control_monitor({})`) alongside `crowd_control_doctor`, asks you to confirm the Murder profile (`Hydrogen;High` / `Hydrogen;Medium` / `Hydrogen;xHigh`), warms the Scout, and forks the Murder in parallel.
* **Path A — Standalone CLI (Headless / CI / Benchmarks):**
  ```bash
  node dist/orchestrate.mjs doctor
  node dist/orchestrate.mjs run manifest.json --profile "Hydrogen;High"
  ```

---

## Included Skills

| Slash Command | Architecture | Use Case |
| :--- | :--- | :--- |
| **`/crowd-control`** | `Master → Scout → session/fork → Parallel Murder` | KV-cache-broadcast orchestration over `agy acp` with auto-opening Murder Monitor |
| **`/crowd-control-direct`** | `Master → Plan → Direct Cold Distribution` (no Scout/Fork) | Original Concept `master-workflow` baseline for Antigravity 2.0 & benchmarking |

---

## Development, Tests & Reproducers

```bash
bun run typecheck                           # Strict TypeScript check
bun run build                               # Bundles dist/monitor.html, dist/mcp-server.mjs, dist/orchestrate.mjs
bun test                                    # Runs 23 unit/E2E tests (fork hygiene, /usage quota parser, MCP App, grader, plugin compliance)
bun run probe:fork-cache                    # Reproduces the 5-turn live agy acp session/fork Turn-1 cache probe
bun run probe:pingpong --suite ledger       # Reproduces single-neon vs inline orchestrator exit_plan_mode Hard Cliff (ledger|gate|stream)
bun run benchmark:3arm --suite ledger       # Runs the full 3-Arm benchmark (inline vs poc vs oc; ledger|gate|stream)
```
