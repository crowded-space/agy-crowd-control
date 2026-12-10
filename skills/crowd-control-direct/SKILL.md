---
name: crowd-control-direct
description: >-
  Original Concept Master-Worker orchestration (`Master -> Plan -> Direct Cold
  Distribution`) for Antigravity 2.0 using `agy acp` WITHOUT Scout warmup or
  `session/fork`. Preserves strict Control-Plane separation, 9-section
  delegation contracts, disjoint file ownership, parallel cold `session/new`
  Crows via `crowd_control_dispatch_cold`, and independent verification. Use
  when explicitly invoking `/crowd-control-direct` or benchmarking the original
  Master-Worker baseline against Scout+Fork.
---

# Crowd-Control Direct (`Master → Plan → Direct Cold Murder`)

## 1. Purpose & Role Separation (Original `master-workflow` Concept)

This skill implements the **Original Concept (OC)** hierarchical delegation workflow adapted to Antigravity 2.0 **without** Scout cache warmup or `session/fork`:

- **Master (Control Plane — Heavy Model):** Owns the objective, minimal architecture plan (`plan.md`), task DAG, disjoint `ownedFiles`, 9-section Crow delegation contracts, verification gates, and final integration. Master NEVER writes substantive delegated code inline or ingests full raw logs.
- **Direct Cold Crows (`crowd_control_dispatch_cold` → parallel `session/new`):** Each Crow starts in a fresh, isolated `agy acp` `session/new` session on the selected light-model profile (no shared Scout warmup, no `session/fork`), reads only the inputs declared in its contract, executes inside its exclusive `ownedFiles`, and returns the **Canonical Crow Output Contract**.
- **Verifier Crow (Optional / Material Changes):** Independently checks diffs and test outcomes against binary acceptance criteria.

> **Strict Separation from Scout+Fork PoC:** When running `/crowd-control-direct`, **DO NOT call `crowd_control_scout` or `crowd_control_fork_murder`**. Always dispatch directly via **`crowd_control_dispatch_cold`**.

---

## 2. Non-Negotiable Operating Rules

### 2.1 Master is Control-Plane Only
Master **may**:
- run `crowd_control_doctor` and resolve the Crow profile;
- perform brief mechanical inspection (list project directory or read key spec headers needed to decompose cleanly);
- decompose into a DAG with **disjoint `ownedFiles`** and write a compact `plan.md`;
- dispatch parallel Crows via `crowd_control_dispatch_cold` and await reports via `crowd_control_wait_murder`;
- verify outcomes and integrate final accepted evidence.

Master **must not**:
- write the delegated implementation files or tests inline;
- silently take over a failed Crow without issuing a targeted revision contract (or triggering the Exception Gate);
- claim `VERIFICATION: PASSED` for checks that were not executed.

### 2.2 Crow Profile Selection (Interactive vs. Single-Shot)
- **Interactive chats (no profile stated in prompt):** Call `ask_question` before dispatching so the user picks the Crow profile:
  - `Hydrogen;High` *(Recommended — Default)*
  - `Hydrogen;Medium` *(Low Profile)*
  - `Hydrogen;xHigh` *(Extra)*
- **Single-shot / benchmark prompts with an explicit profile (e.g., `Profile: Hydrogen;low`):** Honor the user's exact profile string unmodified and proceed immediately without blocking on an interactive prompt.

---

## 3. Execution Lifecycle

### Phase A — Preflight, Auto-Open Monitor & Understand
1. On your **very first turn**, call **`crowd_control_monitor({})`** and **`crowd_control_doctor`** in parallel:
   - `crowd_control_monitor({})` immediately auto-opens the **Murder Monitor** side panel (`aux_pane`) in Antigravity 2.0 with live 5h/Weekly plan limits and armed auto-discovery polling.
   - `crowd_control_doctor` verifies `agy` (`>= 1.5.23`) and ACP support. If unavailable, stop at the **Exception Gate** (Section 6).
2. Confirm the Crow profile (via `ask_question` unless explicitly supplied in the user prompt).
3. Record hard constraints, non-goals, and binary acceptance criteria.

### Phase B — Decompose & Plan
1. Inspect only the minimal project layout/spec needed to define accurate contracts (avoid flooding Master with every implementation file).
2. Partition substantive deliverables into independent work packages with strictly **disjoint `ownedFiles`**.
3. Write a concise `plan.md` (or pass inline `planText`) summarizing shared contracts and interfaces.

### Phase C — Direct Parallel Cold Dispatch (`crowd_control_dispatch_cold`)
1. Call `crowd_control_dispatch_cold` with:
   - `workspaceDir` (absolute path),
   - `profile` (exact user-selected string, e.g., `"Hydrogen;High"` or `"Hydrogen;low"`),
   - `sharedFiles` (only the shared spec/types files each Crow actually needs to inspect),
   - `planPath` or `planText`,
   - `crows`: array of complete **9-section Delegation Contracts** (`taskId`, `roleTitle`, `goal`, `minimalContext`, `inputs`, `ownedFiles`, `nonGoals`, `instructions`, `constraints`, `verificationPlan`, `successCriteria`, `blockedProtocol`),
   - `wait: true`, `maxWaitMs: 120000`, `closeWhenDone: true` (or `false` if keeping the session handle open for an immediate Verifier wave). If `DONE: false` on a large suite, schedule a **4-minute (`DurationSeconds: 240`)** cache-warm wakeup calling `crowd_control_wait_murder({ runId, maxWaitMs: 0 })`.
2. While `crowd_control_dispatch_cold` runs, the auto-opened **Murder Monitor** side panel automatically discovers and streams each cold Crow live (`DIRECT COLD` mode). If dispatching with `wait: false`, call `crowd_control_monitor({ runId })` to ensure the side panel focuses the new run.

### Phase D — Verify & Integrate
1. Inspect every Crow's Canonical Output Contract (`STATUS`, `RESULT`, `ARTIFACTS`, `VERIFICATION`, `RISKS_OR_GAPS`).
2. Run a mechanical verification check (e.g., `bun test` / typecheck) or dispatch an independent Verifier Crow (`isVerifier: true`, `ownedFiles: []`) for material changes.
3. For any failed or incomplete Crow, classify the defect (Instruction / Input / Capability / Execution / Requirement conflict) and dispatch a targeted revision Crow (max 2 retries) rather than rewriting inline.
4. Close the ACP run cleanly (`crowd_control_close({ runId })` if `closeWhenDone` was `false`) and deliver the final integrated summary with exact provenance.

---

## 4. Canonical Crow Output Contract

Every Crow terminates with:
```text
STATUS: COMPLETED | BLOCKED | FAILED | PARTIAL
TASK_ID: <stable task id>
RESULT: <concise result statement>
ARTIFACTS: <comma-separated file paths or NONE>
KEY_FINDINGS:
- <finding>
ASSUMPTIONS:
- <assumption or NONE>
RISKS_OR_GAPS:
- <risk/gap or NONE>
VERIFICATION: PASSED | FAILED | NOT_RUN
PROVENANCE: <commands run, files inspected, or test outputs>
NEXT_ACTION: <specific next step or NONE>
```

---

## 5. Reference Specs
- 9-section contract structure: [../crowd-control/references/crow-contract-template.md](../crowd-control/references/crow-contract-template.md)
- MCP tool reference: [../crowd-control/references/manifest-schema.md](../crowd-control/references/manifest-schema.md)

---

## 6. Exception Gate

If `agy` CLI (`v1.5.23+`) or `crowd_control_dispatch_cold` is unavailable, stop before executing substantive work inline and ask:

> **Constraint check:** [state exact issue]. Proceeding would require me to [state exact exception]. How would you like to proceed?
