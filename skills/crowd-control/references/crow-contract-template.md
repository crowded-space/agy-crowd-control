# Post-Fork Crow Delegation Contract Template

Every Crow in a Murder receives this 9-section structure strictly **after** `session/fork` (Law #3: Zero Pre-Fork Dynamics). The shared `plan.md` and target files are already warm in the Scout's KV cache—keep the post-fork contract compact, concrete, and self-contained.

---

## Structured Contract Fields (for `crowd_control_fork_murder` & `manifest.json`)

```json
{
  "taskId": "CROW-01",
  "roleTitle": "Short descriptive Crow role",
  "goal": "One clear sentence stating the exact required outcome.",
  "minimalContext": "Only task-specific decisions not already in the Scout files.",
  "inputs": [
    "src/shared/types.ts (already warmed by Scout)",
    "plan.md §2.1"
  ],
  "ownedFiles": [
    "src/module-a/handler.ts",
    "tests/module-a.test.ts"
  ],
  "nonGoals": [
    "Do not edit src/shared/types.ts or sibling Crow files.",
    "Do not refactor unrelated modules."
  ],
  "instructions": [
    "Implement validateToken() in src/module-a/handler.ts matching plan.md §2.1.",
    "Add unit tests in tests/module-a.test.ts covering valid, expired, and malformed tokens.",
    "Run `bun test tests/module-a.test.ts` and record exact pass/fail evidence."
  ],
  "constraints": {
    "must": [
      "Stay strictly inside ownedFiles.",
      "Finish within the 3-minute hot-cache target."
    ],
    "mustNot": [
      "Modify files owned by other Crows.",
      "Claim VERIFICATION: PASSED without running the command."
    ]
  },
  "verificationPlan": {
    "target": "src/module-a/handler.ts",
    "checks": ["bun test tests/module-a.test.ts", "bun run typecheck"],
    "evidenceRequired": "Exact command exit code and passing test count",
    "independentReviewerRequired": true
  },
  "successCriteria": [
    "validateToken handles valid, expired, and malformed tokens per spec.",
    "tests/module-a.test.ts passes with exit code 0.",
    "No files outside ownedFiles were modified."
  ],
  "blockedProtocol": "Stop immediately, return STATUS: BLOCKED with exact blocker and proposed options without editing outside ownedFiles."
}
```

---

## Rendered 9-Section Skeleton (Injected Automatically by `buildCrowPrompt`)

1. **Role & Goal** — Single unambiguous outcome + `TASK_ID`.
2. **Context (Minimal Necessary)** — Delta context, exclusive `ownedFiles`, explicit `nonGoals`.
3. **Inputs & Dependencies** — Explicit files, symbols, or upstream handoffs.
4. **Detailed Instructions** — Concrete numbered actions.
5. **Constraints & Guardrails** — Must / must-not / tool boundaries / security & untrusted-input boundaries.
6. **Expected Output Format** — Exact Canonical Crow Output Contract (below).
7. **Verification Plan** — Target, checks, required evidence, independence flag.
8. **Success Criteria** — Binary, testable checklist.
9. **What to Do If Stuck** — Stop without fabricating; report `STATUS: BLOCKED`.

---

## Canonical Crow Output Contract

Every Crow terminates with this exact block so Master integrates cleanly with minimal token overhead:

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

## Master Pre-Dispatch Checklist

Before calling `crowd_control_fork_murder`:

- [ ] Every Crow has a unique `taskId` (`CROW-01`, `CROW-02`, ...).
- [ ] `ownedFiles` are **disjoint** across all parallel execution Crows.
- [ ] Zero worker-specific IDs or timestamps leaked into the Scout prompt.
- [ ] Every instruction is actionable without needing Master's hidden chat history.
- [ ] Every success criterion is binary and objectively verifiable.
- [ ] Each Crow is scoped to finish in **< 3 minutes**.
