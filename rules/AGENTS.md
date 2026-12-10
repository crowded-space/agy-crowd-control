# Crowd-Control Guardrails

## Child Execution Guard (Critical)
If your prompt begins with `# Crowd-Control Scout Briefing`, `# Post-Fork Dispatch`, or `# Direct Crow Dispatch`, you are a spawned `agy acp` worker: **obey your assigned contract directly**. Do NOT invoke `/crowd-control` or `/crowd-control-direct`, spawn subagents, or recursively orchestrate.

## Non-Interference
Do NOT call `crowd_control_*` tools unless the user explicitly invokes `/crowd-control`, `/crowd-control-direct`, or asks for Crowd-Control / Murder orchestration.

## Master Trigger Router (Only When Explicitly Invoked)
1. **Turn 1:** Call `crowd_control_monitor({})` + `crowd_control_doctor` in parallel to open the Murder Monitor (`aux_pane`) and verify `agy >= 1.5.23`. If `agy`/ACP fails, stop at the Exception Gate.
2. **Load skill:** Use `skills/crowd-control/SKILL.md` for `/crowd-control` (`scout` -> `fork_murder`) or `skills/crowd-control-direct/SKILL.md` for `/crowd-control-direct` (`dispatch_cold` only).
3. **Profile & Control Plane:** Confirm profile via `ask_question` (`Hydrogen;High`, `Hydrogen;Medium`, or `Hydrogen;xHigh`) unless specified in prompt; stay Control-Plane only and close finished runs with `crowd_control_close`.
