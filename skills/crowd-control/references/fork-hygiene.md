# Gemini 4 Caching Mechanics & The 4 Laws of Fork Hygiene

## Why Crowd-Control Forks via `agy acp`

Gemini 4 models (Carbon, Neon, Hydrogen) use **implicit-only prefix caching**:
- **95% input token discount** on matching prefixes from **Token 0** onward.
- **4,096-token floor:** Implicit caching only engages once the shared prefix exceeds 4,096 tokens.
- **2,050-token trailing window:** Every request recomputes the trailing ~2,050 tokens uncached.
- **Weight-locked KV tensors:** Switching models mid-thread (e.g., Neon → Hydrogen in native inline Orchestrator) guarantees a **0% cache hit** on the handoff turn.
- **~5-minute hot in-memory cliff:** Idle gaps past ~5 minutes risk RAM eviction.

### Fixed 4-Part Serialization Order (Token 0 → End)
1. **Model config & `thinking_level` / built-in server tools**
2. **Tools & function declarations** (built-ins, sorted deferred tools, non-deferred custom functions & MCP tools)
3. **Developer `system_instruction`** (including enabled plugin `rules/AGENTS.md`)
4. **Conversation history & latest user turn**

A single differing token anywhere in layers 1–3 busts **100%** of the prefix below it.

---

## The 4 Laws of Fork Hygiene

### Law #1 — Model & Thinking-Level Parity
Scout and every forked Crow MUST run on the exact same model and thinking level:
- **Default:** `Hydrogen;High`
- **Low Profile:** `Hydrogen;Medium`
- **Extra:** `Hydrogen;xHigh`

Crowd-Control locks the resolved ACP `model` + `thinking_level` on the Scout session and verifies identical values on every forked Crow.

### Law #2 — Tool Schema Parity
Never declare a reduced read-only toolset for the Scout and add write tools for the Murder—changing layer 2 invalidates 100% of the Scout's KV cache.
- Give Scout and Crows the **exact same tool declarations**.
- Enforce Scout read-only behavior via prompt instructions + the adapter's Scout mutation permission guard (`session/request_permission`).
- Pass `CROWD_CONTROL_CHILD=1` into the `agy acp` child environment so our own MCP server exposes **zero tools (`[]`)** inside Scout and Crows—preventing recursion and keeping tool arrays minimal and identical.

### Law #3 — Zero Pre-Fork Dynamics
Everything above `session/fork` must be byte-for-byte identical across all Crows:
- No timestamps (`2026-...`), no random UUIDs, no turn counters, no `CROW-01` IDs in `plan.md` or Scout prompts.
- Every Crow's unique role, `TASK_ID`, `ownedFiles`, and instructions live strictly in the **post-fork user message**.

### Law #4 — Time-Boxed Crows (< 3 Minutes)
Keep each Crow scoped to complete within **3 minutes** (well inside the ~5-minute hot KV cliff):
- Prefer 2–4 small parallel Crows over one 10-minute Crow.
- Fork immediately after Scout completes (do not let the warm Scout sit idle).
- Monitor elapsed time in the **Murder Monitor** Hot KV Window bar.
