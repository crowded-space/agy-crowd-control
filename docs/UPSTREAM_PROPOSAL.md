# Upstream Feature Request: Enable Cross-Fork Implicit KV Cache Sharing on `session/fork` & `/swarm` Forks

> **Target venues:** Google Antigravity Feedback / [Google AI Developers Forum (`discuss.ai.google.dev`)](https://discuss.ai.google.dev/)
> **PoC & 1-Command Reproducer:** [`github.com/crowded-space/agy-crowd-control`](https://github.com/crowded-space/agy-crowd-control)
> **Tested Environment:** `agy` CLI `v1.5.25` (`Antigravity ACP Server 1.5.25`), `gemini-4-hydrogen` (`low` & `medium`), Windows 11, official unmodified `agy acp` stdio server.

---

## 1. Summary (Why This Is a Win-Win for Both Google and Users)

Antigravity CLI (`v1.5.23+`) and `/swarm` support conversation forking (`session/fork` in `agy acp` and `fork: "<member>"` in `/swarm`), enabling high-leverage multi-agent workflows such as **warm Scout → parallel forked worker fan-out**.

However, controlled black-box telemetry on unmodified `agy acp` `v1.5.25` shows that **Turn 1 of a forked session currently suffers a 100% implicit KV cache miss (`cachedReadTokens: 0`)**, even when forked milliseconds after the parent turn on the exact same model, thinking level, toolset, and ACP server process.

This creates a **lose-lose inefficiency**:
- **For Google's serving infrastructure:** Every parallel forked branch (and every forked `/swarm` worker) forces TPU/GPU serving replicas to redundantly re-prefill 30k–100k+ identical parent context tokens that are already hot in memory on the parent session's shard.
- **For Antigravity users:** Re-prefilling identical parent history across parallel forks rapidly drains weekly and 5-hour quotas, discouraging adoption of `session/fork` and `/swarm` fan-out.

Enabling cross-fork implicit KV cache reuse on Turn 1 would eliminate **~71%–84% of redundant prefill compute** across 3–8 parallel forked workers while keeping parallel multi-agent workflows affordable for users.

---

## 2. Minimal 5-Turn Reproduction (`agy` v1.5.25)

We built a strictly ToS-compliant, zero-tool 5-turn reproducer using only official `agy acp` JSON-RPC calls (`initialize`, `session/new`, `session/set_config_option`, `session/fork`, `session/prompt`, `session/close`):

```bash
git clone https://github.com/crowded-space/agy-crowd-control.git
cd agy-crowd-control
bun install
bun run probe:fork-cache --profile "Hydrogen;Low"
```

### Observed Output (`Antigravity ACP Server 1.5.25`, `gemini-4-hydrogen` / `low`, ~15s total elapsed)

| # | Turn | Session | Uncached `inputTokens` | `cachedReadTokens` | Cache Hit % | `outputTokens` |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| 1 | `S1` Turn 1 (cold `session/new`) | `S1` | 13,760 | 0 | **0.0%** | 2 |
| 2 | `S1` Turn 2 (same session) | `S1` | 2,135 | 11,711 | **84.6%** | 2 |
| 3 | **`F1` Turn 1 (`session/fork` from `S1`)** | `F1` | **13,932** | **0** | **0.0%** | 3 |
| 4 | `F1` Turn 2 (same forked session) | `F1` | 2,136 | 11,883 | **84.8%** | 3 |
| 5 | `S1` Turn 3 (back to original `S1`) | `S1` | 2,136 | 11,797 | **84.7%** | 3 |

### Larger Real-World Context Verification (`gemini-4-hydrogen` / `medium`, 6 Repo Files, 44.3k Tokens)

| Agent | ACP Session | Fork Latency | Uncached `inputTokens` | `cachedReadTokens` | Turn-1 Hit % |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Scout** (`session/new`, 6 `read_file` calls) | `18c8a495` | — | 43,724 | 13,618 *(internal Turn 2)* | 23.7% *(agg)* |
| **Forked Crow 1** (`session/fork`) | `01833f17` | <200 ms | 45,532 | **0** | **0.0%** |
| **Forked Crow 2** (`session/fork`) | `5e059894` | <200 ms | 45,555 | **0** | **0.0%** |

Both Crows answered accurately using zero `read_file` tool calls—confirming the forked conversation history was intact—yet paid full uncached prefill on all ~45.5k tokens.

---

## 3. Root-Cause Diagnosis

Look at Turn 3 (`F1 Turn 1`) in the 5-turn table above:
- Layer 1 (model config & thinking level) and Layer 2 (built-in tool declarations) serialize **before** Layer 3 (`system_instruction`) and represent **~8,000+ identical tokens** (well above Gemini 4's 4,096-token implicit cache floor).
- If the only difference between `S1` and `F1` were session metadata inside Layer 3 (`system_instruction`), Layer 1+2 would still produce a partial multi-thousand-token cache hit on `F1 Turn 1`.
- Observing **`cachedReadTokens = 0`** on `F1 Turn 1`, followed immediately by **`84.8%`** on `F1 Turn 2` while **`S1 Turn 3`** remained warm at **`84.7%`**, strongly indicates **two compounding causes**:
  1. **Session-Scoped Cache Keying / Routing Affinity:** `session/fork` mints a new `cascade_id` / `sessionId`, and the upstream serving layer partitions implicit KV-cache lookup and/or replica routing strictly by `sessionId`.
  2. **Layer-3 Session Identifiers:** Session-specific fields embedded inside `system_instruction` (`Conversation ID`, `Artifact Directory Path`) also diverge between parent and child, invalidating Layer 4 (the forked history) under Token-0 prefix matching.

---

## 4. Quantified Potential Impact (Compute & Quota Savings)

Consider a realistic multi-file engineering workflow where a Scout (or `/swarm` coordinator) warms **45,000 tokens** of codebase context before fanning out *N* parallel forked workers (`~2,500` uncached trailing + task tokens per worker on Turn 1 once cross-fork KV sharing works):

| Parallel Forked Workers (*N*) | Uncached Prefill Today (0% Fork T1) | Uncached Prefill With Cross-Fork KV Sharing | Redundant Prefill Eliminated |
| :---: | :---: | :---: | :---: |
| **2 workers** | 135,000 tokens | ~50,000 tokens | **~63.0%** |
| **3 workers** | 180,000 tokens | ~52,500 tokens | **~70.8%** |
| **5 workers** | 270,000 tokens | ~57,500 tokens | **~78.7%** |
| **8 workers (`/swarm` scale)** | 405,000 tokens | ~65,000 tokens | **~84.0%** |

At scale across Antigravity's `/swarm`, `/btw` side questions, `/fork`, and `agy acp` `session/fork` users, reusing the parent's warm KV prefix directly reduces peak TPU/GPU prefill compute load AND lowers Time-to-First-Token (TTFT) latency for every forked branch.

---

## 5. Proposed Upstream Changes

1. **Preserve Parent Cache-Routing Key on `session/fork`:** When `ForkConversation` creates a child `cascade_id`, allow the child's Turn 1 (or prefix-lookup routing key) to carry/inherit the parent's cache-affinity shard key (e.g., `root_cache_affinity_id` / `parent_session_id` hint on the serving router) so the request lands on the warm replica holding the parent's KV prefix.
2. **Keep Layer 3 (`system_instruction`) Byte-Identical Across Forks:** Move per-session identifiers (`Conversation ID`, `Artifact Directory Path`) out of Layer 3 (`system_instruction`)—either passing artifact paths dynamically via tool metadata or injecting a lightweight post-fork delta block in Layer 4 *after* the shared history prefix.
3. **Optional Telemetry Visibility:** Keep exposing `cachedReadTokens` in `agy acp`'s `session/prompt` response so ecosystem plugins and benchmarks can immediately verify cross-fork hit rates once shipped.

We are happy to re-run `bun run probe:fork-cache` and our full 3-Arm benchmark suite against any upcoming `agy` release to help verify the fix.
