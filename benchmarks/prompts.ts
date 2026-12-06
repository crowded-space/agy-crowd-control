export type BenchmarkArmId = "inline" | "poc" | "oc";
export type BenchmarkSuiteId = "ledger" | "gate" | "stream";

export interface SuitePromptSpec {
  id: BenchmarkSuiteId;
  displayName: string;
  fixtureDirName: string;
  sharedFiles: string[];
  coreTaskPrompt: string;
}

export const BENCHMARK_SUITES: Record<BenchmarkSuiteId, SuitePromptSpec> = {
  ledger: {
    id: "ledger",
    displayName: "Corvus Ledger (FinTech: Rate Limiter, Reconciler, Webhooks)",
    fixtureDirName: "fixture-repo",
    sharedFiles: [
      "docs/SPEC.md",
      "src/shared/types.ts",
      "src/shared/errors.ts",
      "src/shared/clock.ts",
      "src/shared/config.ts",
      "src/ledger/store.ts",
      "src/ledger/audit-log.ts",
    ],
    coreTaskPrompt: `Implement all three pending modules in this Corvus Ledger repository strictly according to \`docs/SPEC.md\` and the existing shared types/errors/config:

1. \`src/modules/rate-limiter.ts\` (\`SlidingWindowRateLimiter\`) — per \`docs/SPEC.md\` §3.1, plus comprehensive unit tests in \`tests/rate-limiter.test.ts\`.
2. \`src/modules/ledger-reconciler.ts\` (\`LedgerReconciler\`) — per \`docs/SPEC.md\` §3.2, plus comprehensive unit tests in \`tests/ledger-reconciler.test.ts\`.
3. \`src/modules/webhook-dispatcher.ts\` (\`WebhookDispatcher\`) — per \`docs/SPEC.md\` §3.3, plus comprehensive unit tests in \`tests/webhook-dispatcher.test.ts\`.

Hard constraints:
- Do NOT modify any read-only core files (\`src/env.d.ts\`, \`src/shared/*\`, \`src/ledger/*\`, \`src/index.ts\`, \`docs/SPEC.md\`, \`tests/ledger-baseline.test.ts\`).
- Use only TypeScript standard library and \`node:crypto\` (zero external packages).
- Use the injected \`this.clock.now()\` everywhere—never call \`Date.now()\` directly.
- Verify both \`bun x tsc --noEmit\` and \`bun test\` pass with 0 errors before returning your concise final summary.`,
  },

  gate: {
    id: "gate",
    displayName: "Corvus Gate (Resilience: Circuit Breaker, Token Bucket, DAG Scheduler)",
    fixtureDirName: "fixture-gate",
    sharedFiles: [
      "docs/SPEC.md",
      "src/shared/types.ts",
      "src/shared/errors.ts",
      "src/shared/clock.ts",
      "src/shared/telemetry.ts",
    ],
    coreTaskPrompt: `Complete the three resilience & scheduling modules in this Corvus Gate service according to \`docs/SPEC.md\`:

1. \`src/modules/circuit-breaker.ts\` (\`CircuitBreakerRegistry\`) — 3-state CLOSED/OPEN/HALF_OPEN breaker per \`docs/SPEC.md\` §3.1, with unit tests in \`tests/circuit-breaker.test.ts\`.
2. \`src/modules/token-bucket.ts\` (\`ReservableTokenBucket\`) — continuous-refill bucket with TTL reservations and rollback per \`docs/SPEC.md\` §3.2, with unit tests in \`tests/token-bucket.test.ts\`.
3. \`src/modules/job-scheduler.ts\` (\`DagJobScheduler\`) — priority DAG queue with cycle/dependency guards, lease reclamation, and retries per \`docs/SPEC.md\` §3.3, with unit tests in \`tests/job-scheduler.test.ts\`.

Requirements:
- Keep all read-only files untouched (\`src/env.d.ts\`, \`src/shared/*\`, \`src/index.ts\`, \`docs/SPEC.md\`, \`tests/gate-baseline.test.ts\`).
- Zero external packages; use injected \`this.clock.now()\` everywhere instead of \`Date.now()\`.
- Return cloned snapshots/records so caller mutations cannot corrupt internal state.
- Ensure \`bun x tsc --noEmit\` and \`bun test\` both exit 0 before replying with a brief summary.`,
  },

  stream: {
    id: "stream",
    displayName: "Corvus Stream (Security/Observability: Log Redactor, Metric Aggregator, Policy Engine)",
    fixtureDirName: "fixture-stream",
    sharedFiles: [
      "docs/SPEC.md",
      "src/shared/types.ts",
      "src/shared/errors.ts",
      "src/shared/clock.ts",
      "src/shared/helpers.ts",
    ],
    coreTaskPrompt: `Build out the three security and observability modules in this Corvus Stream workspace strictly following \`docs/SPEC.md\`:

1. \`src/modules/log-redactor.ts\` (\`LogRedactor\`) — structural PII/secret redaction for text and nested objects per \`docs/SPEC.md\` §3.1, plus tests in \`tests/log-redactor.test.ts\`.
2. \`src/modules/metric-aggregator.ts\` (\`MetricAggregator\`) — time-bucketed nearest-rank percentile aggregator with bounded retention per \`docs/SPEC.md\` §3.2, plus tests in \`tests/metric-aggregator.test.ts\`.
3. \`src/modules/policy-evaluator.ts\` (\`PolicyEvaluator\`) — deny-overrides RBAC + ABAC engine using \`matchGlob\` per \`docs/SPEC.md\` §3.3, plus tests in \`tests/policy-evaluator.test.ts\`.

Requirements:
- Leave all read-only core files completely untouched (\`src/env.d.ts\`, \`src/shared/*\`, \`src/index.ts\`, \`docs/SPEC.md\`, \`tests/stream-baseline.test.ts\`).
- Zero external packages; use injected \`this.clock.now()\` where applicable and never mutate caller inputs.
- Confirm \`bun x tsc --noEmit\` and \`bun test\` both pass cleanly before giving your concise completion report.`,
  },
};

export const CORE_BENCHMARK_TASK = BENCHMARK_SUITES.ledger.coreTaskPrompt;

export function buildSingleShotPrompt(
  arm: BenchmarkArmId,
  crowProfile = "Hydrogen;low",
  suiteId: BenchmarkSuiteId = "ledger",
): string {
  const spec = BENCHMARK_SUITES[suiteId];
  const filesJson = JSON.stringify(spec.sharedFiles);
  const filesInline = spec.sharedFiles.map((f) => `\`${f}\``).join(", ");

  if (arm === "inline") {
    return spec.coreTaskPrompt;
  }

  if (arm === "poc") {
    return [
      "/crowd-control",
      "",
      `Profile: ${crowProfile}`,
      `Single-Shot Execution Mode: Do NOT pause on ask_question; lock exact Murder profile \`${crowProfile}\` immediately. Warm the shared context once via \`crowd_control_scout\` (reading ${filesInline}) with \`dangerouslySkipPermissions: true\`, then immediately fan out 3 disjoint parallel Crows via \`crowd_control_fork_murder\` (one Crow per module + its test file). Verify \`bun x tsc --noEmit\` and \`bun test\` pass, close the ACP run cleanly (\`closeWhenDone: true\`), and return a concise integrated report.`,
      "",
      spec.coreTaskPrompt,
    ].join("\n");
  }

  return [
    "/crowd-control-direct",
    "",
    `Profile: ${crowProfile}`,
    `Single-Shot Execution Mode: Do NOT pause on ask_question; lock exact Crow profile \`${crowProfile}\` immediately. Do NOT call \`crowd_control_scout\` or \`crowd_control_fork_murder\`. Decompose the plan cleanly and dispatch 3 disjoint parallel cold Crows directly via \`crowd_control_dispatch_cold\` (passing \`sharedFiles: ${filesJson}\`, \`dangerouslySkipPermissions: true\`, \`wait: true\`, \`closeWhenDone: true\`). Verify \`bun x tsc --noEmit\` and \`bun test\` pass, then return a concise integrated report.`,
    "",
    spec.coreTaskPrompt,
  ].join("\n");
}
