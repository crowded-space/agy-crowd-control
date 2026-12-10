---
name: crowd-control
description: >-
  Orchestrate complex multi-file work in Antigravity 2.0 using a strict
  Control-Plane Master -> Scout -> Fork -> Murder (Crows) pipeline over
  `agy acp` `session/fork`. Warms shared codebase context once with a
  light-model Scout, forks a parallel Murder of Crows (~85% intra-Crow KV
  hits today; ~90-95% Turn-1 target with upstream cross-fork sharing),
  enforces 9-section delegation contracts, and streams live progress to the
  Murder Monitor side panel. Use for `/crowd-control`, multi-file refactors,
  parallel execution, delegation-first master workflow, or keeping the Master
  session lean and quota-efficient.
---

# Crowd-Control (`Master → Scout → Fork → Murder`)

## 1. Purpose & Role Separation

Crowd-Control combines strict hierarchical Control-Plane discipline with **zero-copy Gemini 4 KV-cache forking** over `agy acp`:

- **Master (Control Plane — Heavy Model in Antigravity 2.0):** Owns the user objective, `plan.md`, task DAG, disjoint file ownership, delegation contracts, verification gates, and final integration. Never bloats its own context with raw grep outputs, full file sweeps, or compiler logs.
- **Scout (Shared KV Warmer — Light Model via `agy acp` `session/new`):** Reads `plan.md` and target codebase files **once** under strict read-only instructions (while keeping the full Worker tool schema intact), paying the uncached prefill cost once.
- **Murder (Parallel Execution Fleet of Crows — Same Light Model via `session/fork`):** Immediately forked *N* times from the warm Scout session. Each **Crow** receives its self-contained 9-section contract strictly as the **post-fork user message**, executing in parallel with ~85% intra-Crow KV cache hits today (~90–95% Turn-1 target once upstream cross-fork KV sharing lands), and returning a compact **Canonical Crow Output Contract**.
- **Verifier Crow (Independent Reviewer):** Checks diffs and test outcomes against binary acceptance criteria. Route browser/UI playtesting to Antigravity's built-in `browser` subagent when visual verification is required.

> **Reference docs (read on demand):**
> - Post-fork 9-section Crow contract & output schema: [references/crow-contract-template.md](./references/crow-contract-template.md)
> - Gemini 4 caching mechanics & the 4 Laws of Fork Hygiene: [references/fork-hygiene.md](./references/fork-hygiene.md)
> - MCP tool schemas, standalone CLI manifest, and peeking guide: [references/manifest-schema.md](./references/manifest-schema.md)

---

## 2. Non-Negotiable Antigravity Operating Rules

### 2.1 Master is Control-Plane Only
Master **may**:
- clarify requirements, run `crowd_control_doctor`, and confirm the Murder profile via `ask_question`;
- track phases via `update_steps` and `update_focus`;
- write `plan.md` (artifact or workspace plan) and define the DAG + disjoint `ownedFiles`;
- invoke `crowd_control_scout`, `crowd_control_fork_murder`, `crowd_control_wait_murder`, `crowd_control_peek`, `crowd_control_monitor`, `crowd_control_close`, and `crowd_control_cancel`;
- inspect compact Canonical Crow Reports and make integration/revision decisions;
- perform **mechanical control checks** (confirming a file exists, checking `git status --short`, verifying all `TASK_ID`s reached terminal state).

Master **must not**:
- perform deep multi-file research sweeps or substantive implementation inline when a Scout + Murder should run;
- replace a delegated Crow with an inline shortcut merely because it seems faster;
- silently take over after a Crow fails;
- claim `VERIFICATION: PASSED` for checks that were not actually executed;
- silently fall back to cold `invoke_subagent` when `agy acp` is missing or broken (always trigger the **Exception Gate** in Section 7).

### 2.2 Mandatory Initial Profile Confirmation
- **Interactive chats (no profile stated in the prompt):** Call `ask_question` before starting the Scout so the user explicitly chooses the Murder profile:
  1. **`Hydrogen;High` (Recommended — Default):** Balanced reasoning & quota for Scout + Murder.
  2. **`Hydrogen;Medium` (Low Profile):** Faster, lighter-quota profile for straightforward parallel edits.
  3. **`Hydrogen;xHigh` (Extra):** Maximum Hydrogen reasoning budget for tricky multi-file logic.
  *(The UI automatically adds an "Other" option for a custom exact model/thinking string.)*
- **Single-shot / benchmark prompts with an explicit profile (e.g., `Profile: Hydrogen;low`):** Honor the user's exact profile string unmodified and proceed immediately without blocking on `ask_question`.

*(Always pass the user's exact chosen profile string unmodified into `crowd_control_scout`.)*

### 2.3 The 4 Laws of Fork Hygiene
Every run must obey all four laws (full mechanics in [references/fork-hygiene.md](./references/fork-hygiene.md)):
1. **Model & Thinking Parity:** Scout and every Crow in the Murder run on the exact same resolved model and thinking level.
2. **Tool Schema Parity:** Never strip write tools from the Scout schema; keep Scout and Crow tool declarations byte-identical and enforce Scout read-only behavior by instruction (plus the adapter's Scout mutation permission guard).
3. **Zero Pre-Fork Dynamics:** Never inject timestamps, random UUIDs, turn counters, or Crow `TASK_ID`s into `planText`, `scopeSummary`, or `extraInstructions` before `session/fork`. All per-Crow details belong strictly in the post-fork `crowd_control_fork_murder` contract.
4. **Time-Boxed Crows (< 3 Minutes):** Prefer 2–4 short parallel Crows over one long 10-minute Crow so reports return well inside Master's ~5-minute hot KV cache window.

---

## 3. Antigravity 2.0 Execution Lifecycle

### Phase A — Preflight, Auto-Open Monitor & Understand
1. On your **very first turn**, call **`crowd_control_monitor({})`** and **`crowd_control_doctor`** in parallel (or `node <plugin>/dist/orchestrate.mjs doctor` in Path A CLI mode):
   - Calling `crowd_control_monitor({})` immediately auto-opens the **Murder Monitor** side panel (`aux_pane`) in Antigravity 2.0 with live Google AI Plan 5h/Weekly limits and armed auto-discovery polling so the user sees the run stream live from the moment Scout starts.
   - `crowd_control_doctor` verifies `agy` (`v1.5.23+`) and ACP availability. If `agy` is missing or outdated, stop immediately and trigger the **Exception Gate** (Section 7) with the exact install command (`irm https://antigravity.google/cli/install.ps1 | iex` on Windows; `curl -fsSL https://antigravity.google/cli/install.sh | bash` on macOS/Linux) and `agy acp --login`.
2. Call `ask_question` to confirm the **Murder Profile** (`Hydrogen;High`, `Hydrogen;Medium`, or `Hydrogen;xHigh`) and any ambiguous scope/verification choices.
3. Extract hard constraints, non-goals, and the final binary acceptance test.

### Phase B — Decompose & Plan
1. Classify every work package:
   - **Atomic:** Single focused change (only spin up Crowd-Control if shared research/context warrants it).
   - **Parallel:** Independent workstreams with **disjoint `ownedFiles`** → fork concurrently in one Murder.
   - **Sequential:** Downstream Crow depends on upstream edits → dispatch in a second wave (or fresh Scout if files changed heavily).
   - **Verification:** Independent check of diffs, types, and test suites.
   - **Integration:** Master reconciles accepted outputs into the final answer.
2. Write a concise, static `plan.md` (no timestamps or Crow task IDs inside the shared plan if it feeds the Scout!).
3. Publish the high-level checklist with `update_steps`.

### Phase C — Scout Warmup (`crowd_control_scout`)
1. Call `crowd_control_scout` with:
   - `workspaceDir` (absolute path),
   - `profile` (exact user-selected string, e.g. `"Hydrogen;High"`),
   - `scopeSummary` and `targetFiles` (every shared file the Murder needs warm in KV cache — ideally 30k–60k+ tokens when doing multi-file work, always > 4,096 tokens for implicit caching to engage),
   - `planPath` or static `planText`.
2. While `crowd_control_scout` runs, the auto-opened **Murder Monitor** side panel (`aux_pane`) automatically detects and attaches to the live `SCOUTING` run via background polling. Call `crowd_control_monitor({ runId })` right after Scout returns (or after launching `crowd_control_fork_murder` with `wait: false`) to ensure the open side panel stays focused on the active run.
3. Confirm `SCOUT: COMPLETED` before forking.

### Phase D — Immediate Fork & Parallel Murder (`crowd_control_fork_murder`)
1. **Fork immediately** (within seconds of Scout completion) so all Crows hit the hot KV cache:
   - Call `crowd_control_fork_murder` with `runId` and an array of self-contained **9-section Crow Contracts** (see [references/crow-contract-template.md](./references/crow-contract-template.md)).
   - Ensure every parallel execution Crow declares **disjoint `ownedFiles`**.
   - Use `wait: true` (default, up to `maxWaitMs: 120000`) for short runs. Crows run with **no hard ACP timeout** by default; if `DONE: false` on a large suite, schedule a **4-minute (`DurationSeconds: 240` — never `120s`)** cache-warm wakeup calling `crowd_control_wait_murder({ runId, maxWaitMs: 0 })` until all Crows settle.
2. Remind the user they can **peek any Crow live** inside the **Murder Monitor** side panel (streaming transcript, Turn-1 KV cache hit %, tool calls, clickable file tabs, and Cancel button) at zero Master token cost.
3. Track task states: `PLANNED → READY → RUNNING → BLOCKED | COMPLETED → VERIFIED → ACCEPTED`.

### Phase E — Verify
1. Inspect every Crow's compact **Canonical Crow Output Contract** (`STATUS`, `RESULT`, `ARTIFACTS`, `VERIFICATION`, `RISKS_OR_GAPS`) and **Turn-1 KV Cache Hit %**.
2. A `COMPLETED` Crow is **not automatically `ACCEPTED`**:
   - For material changes, dispatch an independent **Verifier Crow** (`isVerifier: true`, `ownedFiles: []`) to check diffs, run the test suite, and verify every acceptance criterion against observable evidence.
   - For visual/web UI behavior, delegate to Antigravity's built-in `browser` subagent.
   - Never accept vague approvals ("looks good").

### Phase F — Integrate & Teardown
1. Reconcile accepted Crow outputs against the user's objective.
2. For defects or conflicts, classify the failure (Section 5) and dispatch a **targeted revision Crow** rather than rewriting code inline in Master.
3. Close the ACP run cleanly (`closeWhenDone: true` on the final `crowd_control_fork_murder` / `crowd_control_wait_murder`, or `crowd_control_close({ runId })`) so no idle `agy acp` process lingers.
4. Update `update_steps` with all steps `done` and deliver the final integrated summary with provenance and KV cache telemetry.

---

## 4. Preflight & Completion Gates

### Master Preflight (before `crowd_control_scout`)
- [ ] `crowd_control_doctor` confirmed `agy >= 1.5.23` and ACP support (or Exception Gate approved).
- [ ] User selected the Murder profile via `ask_question` (`Hydrogen;High` / `Hydrogen;Medium` / `Hydrogen;xHigh`).
- [ ] Shared `targetFiles` are scoped cleanly with zero dynamic tokens above the fork line.
- [ ] Parallel Crow contracts have disjoint `ownedFiles` and binary success criteria.
- [ ] Verification owner is identified.

### Master Completion Gate (before final reply)
- [ ] Every required Crow reached an acceptable terminal state.
- [ ] Material changes passed explicit verification (or are transparently reported as unverified with reason).
- [ ] Conflicts, assumptions, and `RISKS_OR_GAPS` are resolved or disclosed.
- [ ] Active ACP subprocess was closed cleanly.
- [ ] Final response makes zero fabricated claims about files, tests, or verification.

---

## 5. Failure Taxonomy & Recovery

Never silently take over a failed Crow. First classify the failure:

| Failure Class | Action |
| :--- | :--- |
| **Instruction defect** | Contract was ambiguous or incomplete → issue a corrected contract. |
| **Input defect** | Missing file, symbol, or upstream output → fix dependency before re-dispatch. |
| **Capability defect** | Crow lacked a required tool/permission or needed IDE/browser access → reassign to capable surface or trigger Exception Gate. |
| **Execution defect** | Crow erred despite a clear contract → issue a targeted fix Crow (bounded retries; max 2 retries per task before escalating). |
| **Requirement conflict** | Two valid requirements conflict → resolve at Master decision point or ask user via `ask_question`. |
| **Cache-cliff timeout** | Crow exceeded 3 min / approached 5-min cliff → split into smaller disjoint Crows on retry. |

---

## 6. Path A Standalone CLI Fallback (Headless / Benchmarks)

When running outside Antigravity 2.0's MCP bridge (or during 3-Arm benchmarks), Master writes a `manifest.json` matching [references/manifest-schema.md](./references/manifest-schema.md) and executes:

```bash
node <plugin-root>/dist/orchestrate.mjs run manifest.json --profile "Hydrogen;High"
```

---

## 7. Exception Gate

If Crowd-Control cannot execute through `agy acp` (for example: `agy` CLI is not installed or < `1.5.23`, authentication is missing, `session/fork` fails, or work requires an IDE-only/browser-only tool that cannot be delegated to a Crow), **stop before doing substantive work inline** and ask the user:

> **Constraint check:** [state exact issue — e.g., `agy` CLI v1.5.23+ is not installed on this machine]. Proceeding without `agy acp` would require me to [state exact exception — e.g., install `agy` first via `irm https://antigravity.google/cli/install.ps1 | iex`, OR fall back to cold native `invoke_subagent` with 0% Turn-1 KV sharing, OR execute inline]. How would you like to proceed?

---

## 8. Final Principle

**Master owns the outcome, not the labor.** Warm context once with a Scout, fork a disciplined Murder of Crows, let the user peek live via Murder Monitor, verify independently, and integrate only from accepted evidence.
