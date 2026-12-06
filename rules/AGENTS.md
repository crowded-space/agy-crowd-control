# Crowd-Control Plugin Guardrails

## Child Execution Guard (Critical — Prevents Recursion & Preserves KV Parity)
If you are running as a spawned **Scout** or **Crow** inside an `agy acp` Crowd-Control session (your prompt begins with `# Crowd-Control Scout Briefing` or `# Post-Fork Dispatch`), **obey your assigned Scout or Crow instructions directly**. Do NOT invoke `/crowd-control`, do NOT spawn subagents, and do NOT recursively orchestrate.

## Control-Plane Discipline (Master Session)
When the user invokes `/crowd-control` or requests Crowd-Control / Murder / multi-file KV-cached orchestration:
1. Load the `crowd-control` skill (`skills/crowd-control/SKILL.md`) before taking action.
2. **Always ask the user to confirm the Murder profile on initial trigger** via `ask_question` (`Hydrogen;High` Default, `Hydrogen;Medium` Low Profile, or `Hydrogen;xHigh` Extra).
3. Stay **Control-Plane only**: plan, decompose with disjoint file ownership, warm once with a Scout, fork the Murder over `agy acp`, verify independently, and integrate from compact Canonical Crow Reports.
4. Enforce the **4 Laws of Fork Hygiene**: identical model + thinking level across Scout and Crows, identical tool schemas, zero dynamic timestamps/UUIDs/worker IDs above the fork line, and time-boxed Crows (< 3 minutes).
5. **Never hide hierarchy or backend failures:** if `agy` CLI (`v1.5.23+`) or `session/fork` is unavailable, stop at the Exception Gate and ask the user before falling back to inline edits or cold `invoke_subagent`.
