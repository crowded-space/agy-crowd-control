# Crowd-Control MCP Tools, CLI Manifest & Peeking Guide

## 1. MCP Tools (Path B — Antigravity 2.0 App Primary Mode)

Exposed by plugin server `crowd-control_acp` (`mcp_config.json`):

| Tool | Visibility | UI Behavior (Antigravity 2.0) | Purpose |
| :--- | :--- | :--- | :--- |
| `crowd_control_doctor` | Model + App | Plain text | Checks `agy` (`>= 1.5.23`), ACP support, Node/Bun versions, and prints OS install command if missing. |
| `crowd_control_monitor` | Model + App | Opens **`Murder Monitor`** (`aux_pane`) and registers **`Crowd-Control`** (`global` sidebar) | Opens/refreshes the live interactive Murder Monitor panel. Accepts `{}`. |
| `crowd_control_scout` | Model + App | Auto-opens/updates `aux_pane` | Starts `agy acp`, opens `session/new`, locks Murder profile (`Hydrogen;High` / `Hydrogen;Medium` / `Hydrogen;xHigh`), warms shared KV cache. |
| `crowd_control_fork_murder` | Model + App | Updates `aux_pane` | Calls `session/fork` *N* times immediately and runs parallel Crows with 9-section contracts. |
| `crowd_control_dispatch_cold` | Model + App | Updates `aux_pane` | Original Concept direct parallel cold `session/new` Crows (no Scout / no `session/fork`). |
| `crowd_control_wait_murder` | Model + App | Updates `aux_pane` | Awaits active Crows (bounded by `maxWaitMs`, or `0` for instant wakeup checks) and returns compact Canonical Crow Reports + KV telemetry. |
| `crowd_control_peek` | Model + App | Plain text | Compact status & optional last-40-line transcript tail for non-UI clients or mechanical checks. |
| `crowd_control_close` | Model + App | Plain text | Clean Phase F teardown: closes the ACP subprocess for a finished run while preserving terminal status. |
| `crowd_control_cancel` | Model + App | Plain text | Cancels one Crow (`taskId`), stops active sessions, or reconciles orphaned runs after a restart. |
| `crowd_control_app_*` | **App only** (`visibility: ["app"]`) | Used exclusively by `monitor.html` | Live run polling, full transcript peeking, and one-click Cancel at **zero Master context token cost**. |

---

## 2. Live Peeking Channels

1. **Antigravity 2.0 Side Panel (`Murder Monitor`):**
   - Auto-opens beside chat on `crowd_control_scout` / `crowd_control_fork_murder`, or open anytime via the side-panel `+` menu / **Plugins > Crowd-Control**.
   - Click **Peek Live** on Scout or any Crow to read its streaming transcript and tool calls.
   - Click any **file chip** to open that file in Antigravity 2.0's native file viewer tab (`com.google.antigravity/toggle-aux-pane`).
   - Click **Attach to Prompt** to selectively pull one Crow's compact telemetry/result into your next message.
2. **Live Auto-Updating Markdown Files:**
   - Mirrored to `<workspace>/.crowd-control/runs/<runId>/dashboard.md`, `scout.md`, and `<taskId>.md` (gitignored).
3. **Raw ACP Logs & CLI Resume:**
   - Raw JSON-RPC logs are saved per run at `<dataDir>/runs/<runId>/acp.log`.
   - Each Crow's ACP `sessionId` is shown in the Murder Monitor and can be inspected via `agy` CLI session commands.

---

## 3. Standalone CLI Manifest Schema (Path A)

Run with:
```bash
node <plugin-root>/dist/orchestrate.mjs run manifest.json --profile "Hydrogen;High"
```

Example `manifest.json`:
```json
{
  "profile": "Hydrogen;High",
  "scout": {
    "workspaceDir": "/absolute/path/to/repo",
    "planPath": "plan.md",
    "scopeSummary": "Refactor auth middleware and token validation across 3 modules.",
    "targetFiles": [
      "src/auth/types.ts",
      "src/auth/middleware.ts",
      "src/auth/jwt.ts",
      "tests/auth.test.ts"
    ]
  },
  "murder": [
    {
      "taskId": "CROW-01",
      "roleTitle": "JWT Expiry Validator",
      "goal": "Add strict clock-skew and expiry validation to src/auth/jwt.ts.",
      "ownedFiles": ["src/auth/jwt.ts"],
      "instructions": [
        "Update verifyJwt() to enforce maxClockSkewSec = 30.",
        "Return structured error codes for EXPIRED and MALFORMED tokens."
      ],
      "successCriteria": [
        "verifyJwt rejects expired tokens with EXPIRED.",
        "No files outside src/auth/jwt.ts are modified."
      ]
    }
  ],
  "options": {
    "sandbox": true,
    "crowTimeoutMs": 240000
  }
}
```
