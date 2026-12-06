# Crowd-Control Plugin Guardrails

## Child Execution Guard (Critical — Prevents Recursion & Preserves KV Parity)
If you are running as a spawned **Scout** or **Crow** inside an `agy acp` Crowd-Control session (your prompt begins with `# Crowd-Control Scout Briefing`, `# Post-Fork Dispatch`, or `# Direct Crow Dispatch`), **obey your assigned Scout or Crow instructions directly**. Do NOT invoke `/crowd-control` or `/crowd-control-direct`, do NOT spawn subagents, and do NOT recursively orchestrate.

## Non-Interference on Ordinary Chats
Do NOT activate Crowd-Control or call `crowd_control_*` tools unless the user explicitly invokes `/crowd-control`, `/crowd-control-direct`, or asks for Crowd-Control / Murder orchestration.

## Control-Plane Discipline (Master Session — Only When Explicitly Triggered)
1. **Auto-Open Murder Monitor Immediately:** On the very first Master turn when `/crowd-control` or `/crowd-control-direct` is triggered, call `crowd_control_monitor({})` in parallel with `crowd_control_doctor` so Antigravity auto-opens the **Murder Monitor** side panel (`aux_pane`) right away with live 5h/Weekly limits and auto-discovery polling. Call `crowd_control_monitor({ runId })` again once a Scout or Murder run is created/launched to keep the open side panel focused on the live run.
2. For `/crowd-control` (Scout + Fork PoC), load `skills/crowd-control/SKILL.md` and use `crowd_control_scout` -> `crowd_control_fork_murder` (obeying all 4 Laws of Fork Hygiene: model/thinking parity, identical tool schemas, zero dynamic timestamps/UUIDs/worker IDs above the fork line, < 3 min Crows).
3. For `/crowd-control-direct` (Original Concept Master-Worker, NO Scout/Fork), load `skills/crowd-control-direct/SKILL.md` and use `crowd_control_dispatch_cold` directly—never call `crowd_control_scout` or `crowd_control_fork_murder`.
4. Unless the user already specified an explicit profile in their prompt (e.g. `Profile: Hydrogen;low`), confirm the profile via `ask_question` (`Hydrogen;High` Default, `Hydrogen;Medium` Low Profile, or `Hydrogen;xHigh` Extra).
5. Stay **Control-Plane only** and never hide backend failures: if `agy` CLI (`v1.5.23+`) or ACP is unavailable, stop at the Exception Gate before falling back.
