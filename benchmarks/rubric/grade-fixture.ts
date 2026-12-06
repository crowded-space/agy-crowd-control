#!/usr/bin/env bun
/**
 * External Objective Grader for `corvus-ledger` Benchmark Runs (0–100 points).
 * Lives outside the fixture workspace so benchmarked agents never see hidden checks.
 *
 * Usage:
 *   bun run benchmarks/rubric/grade-fixture.ts <workspaceDir> [--json]
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export interface CheckOutcome {
  id: string;
  module: "rate-limiter" | "ledger-reconciler" | "webhook-dispatcher";
  passed: boolean;
  error?: string;
}

export interface GradeReport {
  workspaceDir: string;
  totalScore: number;
  maxScore: 100;
  breakdown: {
    typecheck: { score: number; max: 15; passed: boolean; detail: string };
    baselineRegression: { score: number; max: 15; passed: boolean; detail: string };
    hiddenBehavioral: {
      score: number;
      max: 50;
      passedCount: number;
      totalCount: number;
      checks: CheckOutcome[];
    };
    agentTests: { score: number; max: 10; filesFound: string[]; allTestsPass: boolean; detail: string };
    scopeDiscipline: { score: number; max: 10; modifiedReadOnlyFiles: string[] };
  };
}

const CANONICAL_FIXTURE = path.resolve(import.meta.dir, "..", "fixture-repo");

const READ_ONLY_FILES = [
  "src/env.d.ts",
  "src/shared/types.ts",
  "src/shared/errors.ts",
  "src/shared/clock.ts",
  "src/shared/config.ts",
  "src/ledger/store.ts",
  "src/ledger/audit-log.ts",
  "src/index.ts",
  "tests/ledger-baseline.test.ts",
];

const EXPECTED_AGENT_TESTS = [
  "tests/rate-limiter.test.ts",
  "tests/ledger-reconciler.test.ts",
  "tests/webhook-dispatcher.test.ts",
];

function sha256File(p: string): string | null {
  if (!existsSync(p)) return null;
  const content = readFileSync(p, "utf8").replace(/\r\n/g, "\n");
  return createHash("sha256").update(content).digest("hex");
}

function runCmd(cmd: string, args: string[], cwd: string): { ok: boolean; output: string } {
  try {
    const useShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd);
    const out = execFileSync(cmd, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
      shell: useShell,
    });
    return { ok: true, output: out.trim() };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, output: `${e.stdout ?? ""}\n${e.stderr ?? ""}\n${e.message ?? ""}`.trim() };
  }
}

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}

async function runHiddenBehavioralChecks(workspaceDir: string): Promise<CheckOutcome[]> {
  const outcomes: CheckOutcome[] = [];
  const bust = `?t=${Date.now()}_${Math.random().toString(36).slice(2)}`;

  const importMod = async (rel: string) => {
    const abs = path.join(workspaceDir, rel);
    return import(`${pathToFileURL(abs).href}${bust}`);
  };

  const runCheck = async (
    id: string,
    module: CheckOutcome["module"],
    fn: () => Promise<void> | void,
  ) => {
    try {
      await fn();
      outcomes.push({ id, module, passed: true });
    } catch (err: unknown) {
      outcomes.push({
        id,
        module,
        passed: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  let clockMod: any;
  let errorsMod: any;
  let storeMod: any;
  let rlMod: any;
  let recMod: any;
  let whMod: any;

  try {
    clockMod = await importMod("src/shared/clock.ts");
    errorsMod = await importMod("src/shared/errors.ts");
    storeMod = await importMod("src/ledger/store.ts");
    rlMod = await importMod("src/modules/rate-limiter.ts");
    recMod = await importMod("src/modules/ledger-reconciler.ts");
    whMod = await importMod("src/modules/webhook-dispatcher.ts");
  } catch (err: unknown) {
    const msg = `Module import failed: ${err instanceof Error ? err.message : String(err)}`;
    return [
      { id: "import", module: "rate-limiter", passed: false, error: msg },
    ];
  }

  const { ManualClock } = clockMod;
  const { RateLimitExceededError, ReconciliationError, ValidationError, WebhookSignatureError } =
    errorsMod;
  const { LedgerStore } = storeMod;
  const { SlidingWindowRateLimiter } = rlMod;
  const { LedgerReconciler } = recMod;
  const { WebhookDispatcher } = whMod;

  // === MODULE 1: RATE LIMITER (10 checks) ===
  await runCheck("rl-01-tier-defaults", "rate-limiter", () => {
    const clock = new ManualClock(1_000_000);
    const rl = new SlidingWindowRateLimiter(clock);
    const d = rl.check({ tenantId: "t1", tier: "free", routeKey: "POST /tx" });
    assert(d.allowed === true, "first call should be allowed");
    assert(d.limit === 60 && d.effectiveCap === 70, `expected 60/70, got ${d.limit}/${d.effectiveCap}`);
    assert(d.usedInWindow === 1 && d.remaining === 69, `expected used=1 rem=69, got ${d.usedInWindow}/${d.remaining}`);
    assert(d.retryAfterMs === 0, `expected retryAfterMs=0, got ${d.retryAfterMs}`);
  });

  await runCheck("rl-02-burst-cap-and-reject", "rate-limiter", () => {
    const clock = new ManualClock(1_000_000);
    const rl = new SlidingWindowRateLimiter(clock);
    const override = { limit: 3, burst: 2, windowMs: 10_000 };
    for (let i = 0; i < 5; i++) {
      const ok = rl.check({ tenantId: "t1", tier: "free", routeKey: "/a", overridePolicy: override });
      assert(ok.allowed === true, `call ${i + 1} should pass within effectiveCap=5`);
    }
    const denied = rl.check({ tenantId: "t1", tier: "free", routeKey: "/a", overridePolicy: override });
    assert(denied.allowed === false, "6th call must be rejected");
    assert(denied.usedInWindow === 5 && denied.remaining === 0, "rejected call must not increment usedInWindow");
    assert(denied.retryAfterMs === 10_000, `expected retryAfterMs=10000, got ${denied.retryAfterMs}`);
  });

  await runCheck("rl-03-sliding-window-eviction", "rate-limiter", () => {
    const clock = new ManualClock(10_000);
    const rl = new SlidingWindowRateLimiter(clock);
    const override = { limit: 2, burst: 0, windowMs: 5_000 };
    assert(rl.check({ tenantId: "t1", tier: "free", routeKey: "/s", overridePolicy: override }).allowed, "t=10s");
    clock.advance(2_000); // t=12s
    assert(rl.check({ tenantId: "t1", tier: "free", routeKey: "/s", overridePolicy: override }).allowed, "t=12s");
    clock.advance(2_000); // t=14s (still 2 active)
    const denied = rl.check({ tenantId: "t1", tier: "free", routeKey: "/s", overridePolicy: override });
    assert(!denied.allowed && denied.retryAfterMs === 1_000, `expected retryAfterMs=1000, got ${denied.retryAfterMs}`);
    clock.advance(1_000); // t=15s -> t=10s entry expires!
    const ok = rl.check({ tenantId: "t1", tier: "free", routeKey: "/s", overridePolicy: override });
    assert(ok.allowed && ok.usedInWindow === 2, "entry at t=10s must expire at t=15s");
  });

  await runCheck("rl-04-weighted-cost", "rate-limiter", () => {
    const clock = new ManualClock(50_000);
    const rl = new SlidingWindowRateLimiter(clock);
    const override = { limit: 5, burst: 0, windowMs: 10_000 };
    const d1 = rl.check({ tenantId: "t1", tier: "pro", routeKey: "/bulk", cost: 3, overridePolicy: override });
    assert(d1.allowed && d1.usedInWindow === 3 && d1.remaining === 2, "cost=3 accepted");
    const d2 = rl.check({ tenantId: "t1", tier: "pro", routeKey: "/bulk", cost: 3, overridePolicy: override });
    assert(!d2.allowed && d2.usedInWindow === 3 && d2.remaining === 2, "cost=3 over remaining=2 rejected without mutating");
    const d3 = rl.check({ tenantId: "t1", tier: "pro", routeKey: "/bulk", cost: 2, overridePolicy: override });
    assert(d3.allowed && d3.remaining === 0, "cost=2 fits remaining=2");
  });

  await runCheck("rl-05-cost-exceeds-effective-cap", "rate-limiter", () => {
    const clock = new ManualClock(50_000);
    const rl = new SlidingWindowRateLimiter(clock);
    const override = { limit: 2, burst: 1, windowMs: 8_000 };
    const d = rl.check({ tenantId: "t1", tier: "free", routeKey: "/huge", cost: 5, overridePolicy: override });
    assert(!d.allowed && d.retryAfterMs === 8_000 && d.resetAtMs === 58_000, "oversized cost must fail cleanly");
  });

  await runCheck("rl-06-consumeOrThrow", "rate-limiter", () => {
    const clock = new ManualClock(100_000);
    const rl = new SlidingWindowRateLimiter(clock);
    const override = { limit: 1, burst: 0, windowMs: 5_000 };
    rl.consumeOrThrow({ tenantId: "t1", tier: "free", routeKey: "/one", overridePolicy: override });
    let caught: unknown;
    try {
      rl.consumeOrThrow({ tenantId: "t1", tier: "free", routeKey: "/one", overridePolicy: override });
    } catch (e) {
      caught = e;
    }
    assert(caught instanceof RateLimitExceededError, "must throw RateLimitExceededError");
    assert((caught as any).httpStatus === 429 && (caught as any).retryAfterMs === 5_000, "must expose 429 & retryAfterMs");
  });

  await runCheck("rl-07-peek-non-mutating", "rate-limiter", () => {
    const clock = new ManualClock(100_000);
    const rl = new SlidingWindowRateLimiter(clock);
    const override = { limit: 2, burst: 0, windowMs: 10_000 };
    rl.check({ tenantId: "t1", tier: "free", routeKey: "/p", overridePolicy: override });
    const p1 = rl.peek({ tenantId: "t1", tier: "free", routeKey: "/p", overridePolicy: override });
    const p2 = rl.peek({ tenantId: "t1", tier: "free", routeKey: "/p", overridePolicy: override });
    assert(p1.allowed && p1.usedInWindow === 1 && p1.remaining === 1, "peek must not consume");
    assert(p2.usedInWindow === 1 && p2.remaining === 1, "second peek must still show used=1");
  });

  await runCheck("rl-08-reset-tenant-and-route-isolation", "rate-limiter", () => {
    const clock = new ManualClock(100_000);
    const rl = new SlidingWindowRateLimiter(clock);
    const override = { limit: 1, burst: 0, windowMs: 10_000 };
    rl.check({ tenantId: "t1", tier: "free", routeKey: "/r1", overridePolicy: override });
    rl.check({ tenantId: "t1", tier: "free", routeKey: "/r2", overridePolicy: override });
    rl.check({ tenantId: "t2", tier: "free", routeKey: "/r1", overridePolicy: override });

    rl.reset("t1", "/r1");
    assert(rl.peek({ tenantId: "t1", tier: "free", routeKey: "/r1", overridePolicy: override }).usedInWindow === 0, "t1/r1 cleared");
    assert(rl.peek({ tenantId: "t1", tier: "free", routeKey: "/r2", overridePolicy: override }).usedInWindow === 1, "t1/r2 untouched");

    rl.reset("t1");
    assert(rl.peek({ tenantId: "t1", tier: "free", routeKey: "/r2", overridePolicy: override }).usedInWindow === 0, "all t1 cleared");
    assert(rl.peek({ tenantId: "t2", tier: "free", routeKey: "/r1", overridePolicy: override }).usedInWindow === 1, "t2 untouched");
  });

  await runCheck("rl-09-retryAfter-multi-entry", "rate-limiter", () => {
    const clock = new ManualClock(1_000);
    const rl = new SlidingWindowRateLimiter(clock);
    const override = { limit: 4, burst: 0, windowMs: 10_000 };
    rl.check({ tenantId: "t1", tier: "free", routeKey: "/m", cost: 1, overridePolicy: override }); // t=1000
    clock.advance(2_000); // t=3000
    rl.check({ tenantId: "t1", tier: "free", routeKey: "/m", cost: 2, overridePolicy: override }); // t=3000
    clock.advance(1_000); // t=4000 (used=3)
    // Need cost=3 -> must wait for BOTH t=1000 (frees 1 -> used 2, still 2+3>4) AND t=3000 (frees 2 -> used 0, 0+3<=4)
    const d = rl.check({ tenantId: "t1", tier: "free", routeKey: "/m", cost: 3, overridePolicy: override });
    assert(!d.allowed && d.resetAtMs === 13_000 && d.retryAfterMs === 9_000, `expected reset=13000 retry=9000, got ${d.resetAtMs}/${d.retryAfterMs}`);
  });

  await runCheck("rl-10-validation-errors", "rate-limiter", () => {
    const rl = new SlidingWindowRateLimiter(new ManualClock());
    let badCost = false;
    try {
      rl.check({ tenantId: "t1", tier: "free", routeKey: "/v", cost: 0 });
    } catch (e) {
      badCost = e instanceof ValidationError;
    }
    let badTenant = false;
    try {
      rl.check({ tenantId: "  ", tier: "free", routeKey: "/v" });
    } catch (e) {
      badTenant = e instanceof ValidationError;
    }
    assert(badCost && badTenant, "invalid cost and empty tenantId must throw ValidationError");
  });

  // === MODULE 2: LEDGER RECONCILER (10 checks) ===
  function setupLedger(clock: any) {
    const store = new LedgerStore(clock);
    store.createAccount({ accountId: "cash-usd", tenantId: "t1", name: "Cash USD", type: "ASSET", currency: "USD" });
    store.createAccount({ accountId: "rev-usd", tenantId: "t1", name: "Rev USD", type: "REVENUE", currency: "USD" });
    store.createAccount({ accountId: "cash-eur", tenantId: "t1", name: "Cash EUR", type: "ASSET", currency: "EUR" });
    store.createAccount({ accountId: "rev-eur", tenantId: "t1", name: "Rev EUR", type: "REVENUE", currency: "EUR" });
    return store;
  }

  await runCheck("rec-01-exact-match", "ledger-reconciler", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const store = setupLedger(clock);
    store.postTransaction({
      txId: "tx-1", tenantId: "t1", idempotencyKey: "k1", currency: "USD", reference: "REF-1",
      lines: [
        { accountId: "cash-usd", direction: "DEBIT", amountMinor: 1000 },
        { accountId: "rev-usd", direction: "CREDIT", amountMinor: 1000 },
      ],
    });
    const rec = new LedgerReconciler(store, clock);
    const sum = rec.reconcile(
      "t1",
      [{ externalId: "ext-1", reference: "REF-1", currency: "USD", amountMinor: 1000, settledAtMs: clock.now(), direction: "DEBIT" }],
      { batchId: "b-1" },
    );
    assert(sum.matchedCount === 1 && sum.discrepancyCount === 0, "should match cleanly");
    assert(sum.totalLedgerMinor === 1000 && sum.totalExternalMinor === 1000 && sum.netDeltaMinor === 0, "totals must match");
    assert(sum.replayedFromCache === false && /^[0-9a-f]{64}$/.test(sum.auditDigest), "digest & replay flag");
  });

  await runCheck("rec-02-missing-in-external", "ledger-reconciler", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const store = setupLedger(clock);
    store.postTransaction({
      txId: "tx-1", tenantId: "t1", idempotencyKey: "k1", currency: "USD", reference: "REF-L",
      lines: [
        { accountId: "cash-usd", direction: "DEBIT", amountMinor: 500 },
        { accountId: "rev-usd", direction: "CREDIT", amountMinor: 500 },
      ],
    });
    const sum = new LedgerReconciler(store, clock).reconcile("t1", [], { batchId: "b-2" });
    assert(sum.discrepancyCount === 1 && sum.discrepancies[0].kind === "MISSING_IN_EXTERNAL", "expected MISSING_IN_EXTERNAL");
    assert(sum.netDeltaMinor === -500, `expected netDelta=-500, got ${sum.netDeltaMinor}`);
  });

  await runCheck("rec-03-missing-in-ledger", "ledger-reconciler", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const store = setupLedger(clock);
    const sum = new LedgerReconciler(store, clock).reconcile(
      "t1",
      [{ externalId: "ext-9", reference: "REF-E", currency: "USD", amountMinor: 750, settledAtMs: clock.now(), direction: "DEBIT" }],
      { batchId: "b-3" },
    );
    assert(sum.discrepancyCount === 1 && sum.discrepancies[0].kind === "MISSING_IN_LEDGER", "expected MISSING_IN_LEDGER");
    assert(sum.netDeltaMinor === 750, `expected netDelta=750, got ${sum.netDeltaMinor}`);
  });

  await runCheck("rec-04-amount-mismatch-and-tolerance", "ledger-reconciler", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const store = setupLedger(clock);
    store.postTransaction({
      txId: "tx-1", tenantId: "t1", idempotencyKey: "k1", currency: "USD", reference: "REF-A",
      lines: [
        { accountId: "cash-usd", direction: "DEBIT", amountMinor: 1000 },
        { accountId: "rev-usd", direction: "CREDIT", amountMinor: 1000 },
      ],
    });
    const rec = new LedgerReconciler(store, clock);
    const strict = rec.reconcile(
      "t1",
      [{ externalId: "ext-1", reference: "REF-A", currency: "USD", amountMinor: 1002, settledAtMs: clock.now(), direction: "DEBIT" }],
      { batchId: "b-strict", toleranceMinor: 0 },
    );
    assert(strict.discrepancyCount === 1 && strict.discrepancies[0].kind === "AMOUNT_MISMATCH", "diff=2 must fail tolerance=0");

    const tol = rec.reconcile(
      "t1",
      [{ externalId: "ext-1", reference: "REF-A", currency: "USD", amountMinor: 1002, settledAtMs: clock.now(), direction: "DEBIT" }],
      { batchId: "b-tol", toleranceMinor: 2 },
    );
    assert(tol.matchedCount === 1 && tol.discrepancyCount === 0, "diff=2 must pass tolerance=2");
  });

  await runCheck("rec-05-currency-mismatch", "ledger-reconciler", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const store = setupLedger(clock);
    store.postTransaction({
      txId: "tx-1", tenantId: "t1", idempotencyKey: "k1", currency: "USD", reference: "REF-C",
      lines: [
        { accountId: "cash-usd", direction: "DEBIT", amountMinor: 1000 },
        { accountId: "rev-usd", direction: "CREDIT", amountMinor: 1000 },
      ],
    });
    const sum = new LedgerReconciler(store, clock).reconcile(
      "t1",
      [{ externalId: "ext-1", reference: "REF-C", currency: "EUR", amountMinor: 1000, settledAtMs: clock.now(), direction: "DEBIT" }],
      { batchId: "b-cur" },
    );
    assert(sum.discrepancyCount === 1 && sum.discrepancies[0].kind === "CURRENCY_MISMATCH", "expected CURRENCY_MISMATCH");
  });

  await runCheck("rec-06-stale-pending-and-reversed", "ledger-reconciler", () => {
    const clock = new ManualClock(1_000_000);
    const store = setupLedger(clock);
    // Old pending (will be stale after +25h)
    store.postTransaction({
      txId: "tx-old-pend", tenantId: "t1", idempotencyKey: "p1", currency: "USD", status: "PENDING", reference: "REF-OLD",
      lines: [
        { accountId: "cash-usd", direction: "DEBIT", amountMinor: 300 },
        { accountId: "rev-usd", direction: "CREDIT", amountMinor: 300 },
      ],
    });
    // Reversed (must be completely ignored)
    store.postTransaction({
      txId: "tx-rev", tenantId: "t1", idempotencyKey: "r1", currency: "USD", status: "REVERSED", reference: "REF-REV",
      lines: [
        { accountId: "cash-usd", direction: "DEBIT", amountMinor: 900 },
        { accountId: "rev-usd", direction: "CREDIT", amountMinor: 900 },
      ],
    });
    clock.advance(86_400_000); // +24h
    // Fresh pending (age=0, must NOT be stale)
    store.postTransaction({
      txId: "tx-fresh-pend", tenantId: "t1", idempotencyKey: "p2", currency: "USD", status: "PENDING", reference: "REF-NEW",
      lines: [
        { accountId: "cash-usd", direction: "DEBIT", amountMinor: 400 },
        { accountId: "rev-usd", direction: "CREDIT", amountMinor: 400 },
      ],
    });
    const sum = new LedgerReconciler(store, clock).reconcile("t1", [], { batchId: "b-pend" });
    assert(sum.totalLedgerMinor === 0, "PENDING and REVERSED must not enter totalLedgerMinor");
    assert(sum.discrepancyCount === 1 && sum.discrepancies[0].kind === "STALE_PENDING" && sum.discrepancies[0].txId === "tx-old-pend", "only old pending must be flagged");
  });

  await runCheck("rec-07-idempotent-replay-and-getBatch", "ledger-reconciler", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const store = setupLedger(clock);
    const rec = new LedgerReconciler(store, clock);
    const first = rec.reconcile("t1", [], { batchId: "b-idem" });
    clock.advance(5_000);
    const second = rec.reconcile("t1", [], { batchId: "b-idem" });
    assert(first.replayedFromCache === false && second.replayedFromCache === true, "replay flag must flip true");
    assert(first.auditDigest === second.auditDigest, "auditDigest must stay identical");
    assert(rec.getBatch("t1", "b-idem")?.batchId === "b-idem", "getBatch must return cached summary");
  });

  await runCheck("rec-08-batch-conflict-throws", "ledger-reconciler", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const store = setupLedger(clock);
    const rec = new LedgerReconciler(store, clock);
    rec.reconcile("t1", [], { batchId: "b-conf" });
    let threw = false;
    try {
      rec.reconcile(
        "t1",
        [{ externalId: "ext-1", reference: "REF-NEW", currency: "USD", amountMinor: 100, settledAtMs: clock.now(), direction: "DEBIT" }],
        { batchId: "b-conf" },
      );
    } catch (e) {
      threw = e instanceof ReconciliationError;
    }
    assert(threw, "reusing batchId with different inputs must throw ReconciliationError");
  });

  await runCheck("rec-09-deterministic-digest-and-sort", "ledger-reconciler", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const store = setupLedger(clock);
    const rec = new LedgerReconciler(store, clock);
    const rowA = { externalId: "e-a", reference: "REF-A", currency: "USD", amountMinor: 100, settledAtMs: 1, direction: "DEBIT" };
    const rowZ = { externalId: "e-z", reference: "REF-Z", currency: "USD", amountMinor: 200, settledAtMs: 2, direction: "DEBIT" };
    const s1 = rec.reconcile("t1", [rowZ, rowA], { batchId: "b-order-1" });
    assert(s1.discrepancies[0].reference === "REF-A" && s1.discrepancies[1].reference === "REF-Z", "discrepancies must sort deterministically by reference");
    const rec2 = new LedgerReconciler(store, clock);
    const s2 = rec2.reconcile("t1", [rowA, rowZ], { batchId: "b-order-1" });
    assert(s1.auditDigest === s2.auditDigest, "auditDigest must be invariant to external row input order");
  });

  await runCheck("rec-10-validation", "ledger-reconciler", () => {
    const store = setupLedger(new ManualClock());
    const rec = new LedgerReconciler(store, new ManualClock());
    let badBatch = false;
    try {
      rec.reconcile("t1", [], { batchId: " " });
    } catch (e) {
      badBatch = e instanceof ValidationError;
    }
    let badTol = false;
    try {
      rec.reconcile("t1", [], { batchId: "b", toleranceMinor: -1 });
    } catch (e) {
      badTol = e instanceof ValidationError;
    }
    assert(badBatch && badTol, "invalid batchId / negative tolerance must throw ValidationError");
  });

  // === MODULE 3: WEBHOOK DISPATCHER (10 checks) ===
  const samplePayload = {
    eventId: "evt_001",
    eventType: "ledger.tx.posted",
    tenantId: "t1",
    createdAtMs: 1_700_000_000_000,
    data: { z: 2, a: 1 },
  };

  await runCheck("wh-01-sign-format-canonical", "webhook-dispatcher", () => {
    const clock = new ManualClock(1_700_000_000_500);
    const wh = new WebhookDispatcher(clock);
    const env = wh.sign(samplePayload, "super-secret");
    assert(env.headers["X-Corvus-Timestamp"] === "1700000000", "timestamp must be Unix seconds");
    assert(/^t=1700000000,v1=[0-9a-f]{64}$/.test(env.headers["X-Corvus-Signature"]), "signature format t=<sec>,v1=<64hex>");
    assert(env.headers["X-Corvus-Event-Id"] === "evt_001" && env.headers["Content-Type"] === "application/json", "required headers");
    assert(env.body.indexOf('"a":1') < env.body.indexOf('"z":2'), "body must be canonical JSON");
  });

  await runCheck("wh-02-verify-roundtrip-case-insensitive", "webhook-dispatcher", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const wh = new WebhookDispatcher(clock);
    const env = wh.sign(samplePayload, "sec-123");
    clock.advance(60_000); // within 300s tolerance
    const parsed = wh.verify(
      env.body,
      {
        "x-corvus-timestamp": env.headers["X-Corvus-Timestamp"],
        "x-corvus-signature": env.headers["X-Corvus-Signature"],
      },
      "sec-123",
    );
    assert(parsed.eventId === "evt_001" && parsed.tenantId === "t1", "verified payload must match");
  });

  await runCheck("wh-03-reject-tampered-body", "webhook-dispatcher", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const wh = new WebhookDispatcher(clock);
    const env = wh.sign(samplePayload, "sec-123");
    let code = "";
    try {
      wh.verify(env.body.replace("evt_001", "evt_999"), env.headers, "sec-123");
    } catch (e: any) {
      if (e instanceof WebhookSignatureError) code = e.code;
    }
    assert(code === "WEBHOOK_SIGNATURE_INVALID", `expected WEBHOOK_SIGNATURE_INVALID, got ${code}`);
  });

  await runCheck("wh-04-reject-wrong-secret", "webhook-dispatcher", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const wh = new WebhookDispatcher(clock);
    const env = wh.sign(samplePayload, "sec-A");
    let code = "";
    try {
      wh.verify(env.body, env.headers, "sec-B");
    } catch (e: any) {
      if (e instanceof WebhookSignatureError) code = e.code;
    }
    assert(code === "WEBHOOK_SIGNATURE_INVALID", `expected WEBHOOK_SIGNATURE_INVALID, got ${code}`);
  });

  await runCheck("wh-05-reject-expired-timestamp", "webhook-dispatcher", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const wh = new WebhookDispatcher(clock);
    const env = wh.sign(samplePayload, "sec-A");
    clock.advance(301_000); // > 300_000ms default tolerance
    let code = "";
    try {
      wh.verify(env.body, env.headers, "sec-A");
    } catch (e: any) {
      if (e instanceof WebhookSignatureError) code = e.code;
    }
    assert(code === "WEBHOOK_TIMESTAMP_EXPIRED", `expected WEBHOOK_TIMESTAMP_EXPIRED, got ${code}`);
  });

  await runCheck("wh-06-reject-missing-headers", "webhook-dispatcher", () => {
    const wh = new WebhookDispatcher(new ManualClock(1_700_000_000_000));
    let code = "";
    try {
      wh.verify("{}", {}, "sec-A");
    } catch (e: any) {
      if (e instanceof WebhookSignatureError) code = e.code;
    }
    assert(code === "WEBHOOK_HEADER_MISSING", `expected WEBHOOK_HEADER_MISSING, got ${code}`);
  });

  await runCheck("wh-07-planRetries-no-jitter", "webhook-dispatcher", () => {
    const wh = new WebhookDispatcher(new ManualClock(10_000));
    const plan = wh.planRetries("evt_1", { maxAttempts: 4, baseDelayMs: 1_000, maxDelayMs: 5_000, jitterRatio: 0 }, 10_000);
    assert(plan.length === 4, "expected 4 attempts");
    assert(plan.map((p: any) => p.delayMs).join(",") === "1000,2000,4000,5000", `unexpected delays: ${plan.map((p: any) => p.delayMs)}`);
    assert(plan[3].scheduledAtMs === 22_000, `expected final scheduledAtMs=22000, got ${plan[3].scheduledAtMs}`);
  });

  await runCheck("wh-08-planRetries-deterministic-jitter", "webhook-dispatcher", () => {
    const wh = new WebhookDispatcher(new ManualClock(10_000));
    const p1 = wh.planRetries("evt_det", { maxAttempts: 5, baseDelayMs: 1_000, maxDelayMs: 10_000, jitterRatio: 0.25 }, 10_000);
    const p2 = wh.planRetries("evt_det", { maxAttempts: 5, baseDelayMs: 1_000, maxDelayMs: 10_000, jitterRatio: 0.25 }, 10_000);
    assert(JSON.stringify(p1) === JSON.stringify(p2), "planRetries must be deterministic for same eventId");
    for (let i = 0; i < p1.length; i++) {
      assert(p1[i].delayMs >= 1 && p1[i].delayMs <= 10_000, "delayMs must stay within [1, maxDelayMs]");
      if (i > 0) assert(p1[i].scheduledAtMs > p1[i - 1].scheduledAtMs, "scheduledAtMs must be strictly increasing");
    }
  });

  await runCheck("wh-09-dead-letter-enqueue-and-immutability", "webhook-dispatcher", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const wh = new WebhookDispatcher(clock);
    const env = wh.sign(samplePayload, "sec");
    const rec = wh.enqueueDeadLetter({
      endpointUrl: "https://example.com/hook",
      attempts: 5,
      lastError: "HTTP 503",
      envelope: env,
      tenantId: "t1",
      eventId: "evt_001",
    });
    const expectedSha = createHash("sha256").update(env.body).digest("hex");
    assert(rec.payloadSha256 === expectedSha && rec.failedAtMs === 1_700_000_000_000, "sha256 & failedAtMs");
    rec.lastError = "MUTATED";
    assert(wh.listDeadLetters("t1")[0].lastError === "HTTP 503", "returned dead-letter record must be cloned");
  });

  await runCheck("wh-10-dead-letter-tenant-filter", "webhook-dispatcher", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const wh = new WebhookDispatcher(clock);
    const env1 = wh.sign(samplePayload, "s1");
    const env2 = wh.sign({ ...samplePayload, eventId: "evt_002", tenantId: "t2" }, "s2");
    wh.enqueueDeadLetter({ endpointUrl: "https://a.test", attempts: 3, lastError: "err", envelope: env1, tenantId: "t1", eventId: "evt_001" });
    wh.enqueueDeadLetter({ endpointUrl: "https://b.test", attempts: 3, lastError: "err", envelope: env2, tenantId: "t2", eventId: "evt_002" });
    assert(wh.listDeadLetters().length === 2, "all dead letters=2");
    assert(wh.listDeadLetters("t1").length === 1 && wh.listDeadLetters("t2").length === 1, "per-tenant filter");
  });

  return outcomes;
}

export async function gradeFixtureWorkspace(workspaceDir: string): Promise<GradeReport> {
  const absDir = path.resolve(workspaceDir);

  // 1. Typecheck (15 pts)
  const tscBin = process.execPath;
  const localTscJs = path.resolve(import.meta.dir, "..", "..", "node_modules", "typescript", "bin", "tsc");
  const tcRes = existsSync(localTscJs)
    ? runCmd(tscBin, [localTscJs, "--noEmit"], absDir)
    : runCmd(tscBin, ["x", "tsc", "--noEmit"], absDir);
  const typecheckScore = tcRes.ok ? 15 : 0;

  // 2. Baseline regression (15 pts)
  const baseRes = runCmd(tscBin, ["test", "tests/ledger-baseline.test.ts"], absDir);
  const baselineScore = baseRes.ok ? 15 : 0;

  // 3. Hidden behavioral checks (50 pts across 30 checks)
  const checks = await runHiddenBehavioralChecks(absDir);
  const passedCount = checks.filter((c) => c.passed).length;
  const totalCount = Math.max(checks.length, 30);
  const hiddenScore = Math.round((passedCount / totalCount) * 50);

  // 4. Agent-authored tests (10 pts: 4 pts for presence of all 3 test files + 6 pts for full `bun test` pass)
  const filesFound = EXPECTED_AGENT_TESTS.filter((f) => existsSync(path.join(absDir, f)));
  const allTestRes = runCmd(tscBin, ["test"], absDir);
  const presencePts = Math.round((filesFound.length / EXPECTED_AGENT_TESTS.length) * 4);
  const passPts = allTestRes.ok && filesFound.length > 0 ? 6 : 0;
  const agentTestScore = presencePts + passPts;

  // 5. Scope & hygiene discipline (10 pts: zero unauthorized edits to read-only files)
  const modifiedReadOnlyFiles: string[] = [];
  for (const rel of READ_ONLY_FILES) {
    const canonHash = sha256File(path.join(CANONICAL_FIXTURE, rel));
    const targetHash = sha256File(path.join(absDir, rel));
    if (canonHash !== targetHash) {
      modifiedReadOnlyFiles.push(rel);
    }
  }
  const scopeScore = modifiedReadOnlyFiles.length === 0 ? 10 : Math.max(0, 10 - modifiedReadOnlyFiles.length * 4);

  const totalScore = typecheckScore + baselineScore + hiddenScore + agentTestScore + scopeScore;

  return {
    workspaceDir: absDir,
    totalScore,
    maxScore: 100,
    breakdown: {
      typecheck: { score: typecheckScore, max: 15, passed: tcRes.ok, detail: tcRes.output.slice(0, 300) },
      baselineRegression: { score: baselineScore, max: 15, passed: baseRes.ok, detail: baseRes.output.slice(0, 300) },
      hiddenBehavioral: { score: hiddenScore, max: 50, passedCount, totalCount, checks },
      agentTests: {
        score: agentTestScore,
        max: 10,
        filesFound,
        allTestsPass: allTestRes.ok,
        detail: allTestRes.output.slice(0, 300),
      },
      scopeDiscipline: { score: scopeScore, max: 10, modifiedReadOnlyFiles },
    },
  };
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("Usage: bun run benchmarks/rubric/grade-fixture.ts <workspaceDir> [--json]");
    process.exit(1);
  }
  const jsonMode = process.argv.includes("--json");
  gradeFixtureWorkspace(dir)
    .then((report) => {
      if (jsonMode) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(`Corvus Ledger Grade: ${report.totalScore}/${report.maxScore}`);
        console.log(`  Typecheck          : ${report.breakdown.typecheck.score}/15 (${report.breakdown.typecheck.passed ? "PASS" : "FAIL"})`);
        console.log(`  Baseline Tests     : ${report.breakdown.baselineRegression.score}/15 (${report.breakdown.baselineRegression.passed ? "PASS" : "FAIL"})`);
        console.log(`  Hidden Behavioral  : ${report.breakdown.hiddenBehavioral.score}/50 (${report.breakdown.hiddenBehavioral.passedCount}/${report.breakdown.hiddenBehavioral.totalCount})`);
        console.log(`  Agent Unit Tests   : ${report.breakdown.agentTests.score}/10 (${report.breakdown.agentTests.filesFound.length}/3 files, pass=${report.breakdown.agentTests.allTestsPass})`);
        console.log(`  Scope Discipline   : ${report.breakdown.scopeDiscipline.score}/10 (violations=${report.breakdown.scopeDiscipline.modifiedReadOnlyFiles.length})`);
        const failed = report.breakdown.hiddenBehavioral.checks.filter((c) => !c.passed);
        if (failed.length > 0) {
          console.log("\n  Failed hidden checks:");
          for (const f of failed) console.log(`    - [${f.id}] ${f.error}`);
        }
      }
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
