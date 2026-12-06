<p align="center">
  <img src="./assets/banner-horizontal.svg" alt="Crowd Control — Master. Scout. Fork. Murder." width="100%" />
</p>

<p align="center">
  <img src="./assets/banner-horizontal.svg" alt="Crow`d`-Control — Master · Scout · Fork · Murder" width="100%" />
</p>

# Crow`d`-Control (`agy-crowd-control`)

> **Keep your Murder of Crows from murdering your weekly quota.**

**Crow`d`-Control** is an installable **Antigravity 2.0 plugin, MCP App, and CLI adapter** from [`crowded-space`](https://github.com/crowded-space) that replaces inline model-switching with **zero-copy KV-cache forking** over `agy acp`.

[![Antigravity Plugin](https://img.shields.io/badge/Antigravity-2.0_Plugin_%2B_MCP_App-635BFF?style=flat-square)](./plugin.json)
[![agy CLI](https://img.shields.io/badge/agy_CLI-v1.5.23%2B-000000?style=flat-square)](https://antigravity.google)
[![License: MIT](https://img.shields.io/badge/License-MIT-22C55E?style=flat-square)](./LICENSE)
[![Benchmarks](https://img.shields.io/badge/N%3D3_Benchmarks-450%2F450_Hidden_Assertions-635BFF?style=flat-square)](./benchmarks/results/N3-SUMMARY.md)

---

## The Problem: The Inline Orchestration "Cache Tax"

Antigravity's native **Orchestrator** routes heavy reasoning to frontier models (Carbon/Neon) and delegates execution to lighter models (Hydrogen) inside the same conversation thread. On paper, this saves quota. In practice, it fights how Gemini 4's KV cache works:

* **Model switches = 100% cache miss.** Prompt caching stores model-specific KV attention tensors, not plain text. Switching from Neon/Carbon to Hydrogen mid-thread forces the incoming model to re-ingest the entire history at full uncached cost.
* **The Ping-Pong Trap.** When a 150k+ token session bounces between planning and execution every few turns, the cache-rebuild penalty eats Hydrogen's token discount alive.

---

## The Architecture: `Master → Scout → Fork → Murder (Crows)`

Instead of switching models *inside* one thread, **Crow`d`-Control** isolates Control-Plane governance from Data-Plane execution and uses `agy acp`'s native `session/fork` method to share a single warm KV cache across parallel Crows:

1. **Master (Control Plane — Heavy Model in Antigravity 2.0):** Clarifies requirements, prompts you to select a **Murder Profile**, plans the architecture (`plan.md`), enforces disjoint file ownership, and integrates verified reports. Never bloats its context with raw grep outputs or compiler logs.
2. **Scout (KV Warmer — Light Model via `agy acp` `session/new`):** Spins up on the chosen light profile, reads `plan.md` and target codebase files **once** under read-only instructions (while preserving full Worker tool-schema parity), and pays the uncached prefill cost **once**.
3. **Fork (`session/fork`):** Immediately forks the Scout's live session *N* times well inside the ~5-minute hot KV cache cliff.
4. **Murder (Parallel Crows — Same Light Model):** Each forked **Crow** wakes up with a **~90–95% Turn-1 implicit cache hit** on the entire researched codebase, executes its self-contained 9-section Delegation Contract in parallel (< 3 min time-box), and returns a compact **Canonical Crow Output Contract** to Master.

### Murder Profiles (Confirmed at Initial Trigger)

When `/crowd-control` activates, Master always prompts you via `ask_question` to pick a profile for the Scout & Murder:

| Tier | Profile String | Intended Use |
| :--- | :--- | :--- |
| **Default (Recommended)** | `Hydrogen;High` | Balanced reasoning depth & quota for multi-file execution |
| **Low Profile** | `Hydrogen;Medium` | Faster, lower-quota runs for straightforward parallel edits |
| **Extra** | `Hydrogen;xHigh` | Maximum Hydrogen reasoning budget for complex logic |

---

## Architecture Comparison

| Metric | Agy Native Orchestrator (Inline) | Cold `invoke_subagent` Fleet | **Crow`d`-Control (`session/fork`)** |
| :--- | :--- | :--- | :--- |
| **Model Switching** | Inline (same thread) | Separate cold threads | Isolated Control Plane + Warm Light Murder |
| **Turn-1 Cache Hit Rate** | Drops to 0% on every handoff | ~0% per worker | **~90–95% across parallel Crows** |
| **Context Bloat** | High (full history drags along) | Low | **Low (Master only receives Canonical Reports)** |
| **Live Peeking (Agy 2.0)** | Single chat stream | Built-in subagent tabs | **Native `aux_pane` Murder Monitor MCP App** |
| **Parallel Fan-Out** | Sequential | Cold fan-out | **Automated, warm KV fan-out** |

---

## Live Peeking: Murder Monitor (Antigravity 2.0 MCP App)

Built specifically for **Antigravity 2.0 (App)**, the bundled MCP-to-ACP bridge (`mcp_config.json`) ships an interactive **`ui://crowd-control/monitor.html`** MCP App with both `aux_pane` (side panel) and `global` (left sidebar) entrypoints:

* **Auto-opens beside your chat** as soon as Master launches a Scout or forks a Murder.
* **Zero Master context bloat:** Live polling, full Crow transcript peeking, and Cancel controls run through app-only MCP tools (`visibility: ["app"]`) hidden from Master.
* **Live KV Telemetry:** Watch Scout warmup tokens, per-Crow **Turn-1 KV Cache Hit %**, active tool calls, and the **3:00 target / ~5:00 hot-cache cliff** countdown bar.
* **Native File Jumping:** Click any file chip touched by a Crow to open it directly in Antigravity 2.0's side file viewer (`com.google.antigravity/toggle-aux-pane`).
* **Recursion-Safe by Design:** Every spawned `agy acp` subprocess receives `CROWD_CONTROL_CHILD=1`, causing any child instance of our MCP server to advertise `tools: []` and `resources: []`—eliminating recursion and preserving 100% Scout/Crow tool-schema parity.

---

## Prerequisites & Installation

### 1. Prerequisites
* **Antigravity 2.0 (App)** (`v2.34.0+` for interactive Murder Monitor side panel; also works in Antigravity CLI/IDE as plain-text MCP tools or via Path A CLI).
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
  Invoke `/crowd-control` in Antigravity 2.0 chat. Master runs preflight (`crowd_control_doctor`), asks you to confirm the Murder profile (`Hydrogen;High` / `Hydrogen;Medium` / `Hydrogen;xHigh`), warms the Scout, opens the **Murder Monitor** side panel, and forks the Murder in parallel.
* **Path A — Standalone CLI (Headless / CI / Benchmarks):**
  ```bash
  node dist/orchestrate.mjs doctor
  node dist/orchestrate.mjs run manifest.json --profile "Hydrogen;High"
  ```

---

## Current PoC Status & Upstream Finding (`agy` v1.5.25)

> **Status:** Working, validated Antigravity 2.0 plugin + MCP App + ACP orchestrator PoC—**currently blocked on Turn-1 cross-fork KV cache sharing by an upstream `agy acp` / `cloudcode-pa` session-isolation behavior.**

The full `Master → Scout → Fork → Murder` pipeline runs end-to-end against live `agy acp` v1.5.25 (passing `agy plugin validate --strict .`, preserving Control-Plane isolation, eliminating redundant Crow `read_file` turns, and achieving **~85% intra-Crow cache hits** on Turn 2+). However, live black-box probing (`bun run probe:fork-cache`) proved that **Turn 1 of a `session/fork` currently receives `cachedReadTokens: 0`**:

| Turn | Session | Uncached `inputTokens` | `cachedReadTokens` | Cache Hit % |
| :--- | :---: | :---: | :---: | :---: |
| `S1` Turn 1 (cold `session/new`) | `S1` | 13,760 | 0 | **0.0%** |
| `S1` Turn 2 (same session) | `S1` | 2,135 | 11,711 | **84.6%** |
| **`F1` Turn 1 (`session/fork` from `S1`)** | `F1` | **13,932** | **0** | **0.0%** |
| `F1` Turn 2 (same forked session) | `F1` | 2,136 | 11,883 | **84.8%** |
| `S1` Turn 3 (original `S1` still warm) | `S1` | 2,136 | 11,797 | **84.7%** |

Because `session/fork` allocates a new `cascade_id` / `sessionId` (breaking per-session KV shard affinity and shifting Layer-3 session metadata), parallel forked Crows—and Antigravity's own `/swarm` forks—currently re-prefill identical parent history on Turn 1. Fixing this upstream would cut redundant prefill compute and input-token quota by **~71% at 3 parallel forks** and **~84% at 8 parallel forks**—a win-win for both Google's serving fleet and Antigravity users.

* **Reproduce 5-turn fork probe in 1 command:** `bun run probe:fork-cache`
* **Reproduce N = 3 inline Orchestrator Hard-Cliff probe (`single-neon` vs `orchestrator-neon`):** `bun run probe:pingpong --suite ledger|gate|stream` (see [**`benchmarks/results/PINGPONG-N3-SUMMARY.md`**](./benchmarks/results/PINGPONG-N3-SUMMARY.md) — **4 Hard `0%` Cliffs across 3/3 suites vs 0 on Single-Model Neon; Orchestrator `+29.4%` slower, `+87.6%` more uncached input, `+22.7%` higher exact split API cost**)
* **Reproduce full N = 3 multi-domain 3-Arm benchmark (`inline` vs `poc` vs `oc` across `ledger`, `gate`, `stream`):** `bun run benchmark:3arm --suite ledger|gate|stream` (see [**`benchmarks/RUBRIC.md`**](./benchmarks/RUBRIC.md) & [**`benchmarks/results/N3-SUMMARY.md`**](./benchmarks/results/N3-SUMMARY.md) — **270/270 hidden assertions, 1.64× mean speedup, 2.53× leaner Master, 2.02× fewer Crow tool calls, `$0.6376/run` PoC today → `$0.5526/run` Arm 2\* vs `$0.6478` OC / `$0.6718` exact-split Orchestrator**)
* **Upstream engineering proposal (with full N = 3 live 3-Arm data & win-win math):** [**`docs/UPSTREAM_PROPOSAL.md`**](./docs/UPSTREAM_PROPOSAL.md)
* **Full methodology, live results & benchmark protocol:** [**`RESEARCH.md`**](./RESEARCH.md)

---

## Included Skills

| Slash Command | Architecture | Use Case |
| :--- | :--- | :--- |
| **`/crowd-control`** | `Master → Scout → session/fork → Parallel Murder` | PoC KV-cache-broadcast orchestration over `agy acp` |
| **`/crowd-control-direct`** | `Master → Plan → Direct Cold Distribution` (no Scout/Fork) | Original Concept `master-workflow` baseline for Antigravity 2.0 & benchmarking |

---

## Development & Tests

```bash
bun run typecheck        # Strict TypeScript check
bun run build            # Bundles dist/monitor.html, dist/mcp-server.mjs, dist/orchestrate.mjs
bun test                 # Runs ACP fork-hygiene, MCP bridge, direct-cold, grader, and plugin tests
bun run probe:fork-cache # Reproduces the 5-turn live agy acp session/fork cache probe
bun run benchmark:3arm   # Runs the full 3-Arm empirical benchmark on benchmarks/fixture-repo
```
