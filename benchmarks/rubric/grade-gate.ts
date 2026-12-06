#!/usr/bin/env bun
/**
 * External 100-Point Objective Grader for Run 2 (`corvus-gate`).
 * 30 hidden deterministic assertions across circuit-breaker, token-bucket, and job-scheduler.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { GradeReport } from "./grade-fixture.js";

const CANONICAL = path.resolve(import.meta.dir, "..", "fixture-gate");
const READ_ONLY = [
  "src/env.d.ts",
  "src/shared/types.ts",
  "src/shared/errors.ts",
  "src/shared/clock.ts",
  "src/shared/telemetry.ts",
  "src/index.ts",
  "tests/gate-baseline.test.ts",
];
const AGENT_TESTS = [
  "tests/circuit-breaker.test.ts",
  "tests/token-bucket.test.ts",
  "tests/job-scheduler.test.ts",
];

function sha256(p: string): string | null {
  if (!existsSync(p)) return null;
  return createHash("sha256").update(readFileSync(p, "utf8").replace(/\r\n/g, "\n")).digest("hex");
}

function runCmd(cmd: string, args: string[], cwd: string): { ok: boolean; output: string } {
  try {
    const useShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd);
    const out = execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000, shell: useShell });
    return { ok: true, output: out.trim() };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, output: `${e.stdout ?? ""}\n${e.stderr ?? ""}\n${e.message ?? ""}`.trim() };
  }
}

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}

export async function gradeGateWorkspace(workspaceDir: string): Promise<GradeReport> {
  const absDir = path.resolve(workspaceDir);
  const bunBin = process.execPath;
  const localTscJs = path.resolve(import.meta.dir, "..", "..", "node_modules", "typescript", "bin", "tsc");
  const tcRes = existsSync(localTscJs)
    ? runCmd(bunBin, [localTscJs, "--noEmit"], absDir)
    : runCmd(bunBin, ["x", "tsc", "--noEmit"], absDir);
  const baseRes = runCmd(bunBin, ["test", "tests/gate-baseline.test.ts"], absDir);

  const checks: GradeReport["breakdown"]["hiddenBehavioral"]["checks"] = [];
  const bust = `?t=${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const imp = (rel: string) => import(`${pathToFileURL(path.join(absDir, rel)).href}${bust}`);

  const runCheck = async (id: string, fn: () => Promise<void> | void) => {
    try {
      await fn();
      checks.push({ id, module: "rate-limiter", passed: true });
    } catch (e) {
      checks.push({ id, module: "rate-limiter", passed: false, error: e instanceof Error ? e.message : String(e) });
    }
  };

  try {
    const { ManualClock } = await imp("src/shared/clock.ts");
    const { CircuitOpenError, QuotaError, SchedulerError, ValidationError } = await imp("src/shared/errors.ts");
    const { CircuitBreakerRegistry } = await imp("src/modules/circuit-breaker.ts");
    const { ReservableTokenBucket } = await imp("src/modules/token-bucket.ts");
    const { DagJobScheduler } = await imp("src/modules/job-scheduler.ts");

    // === CIRCUIT BREAKER (10) ===
    await runCheck("cb-01-closed-exec-success", async () => {
      const clock = new ManualClock(1_000);
      const reg = new CircuitBreakerRegistry(clock);
      reg.register("svc", { failureThreshold: 3, failureWindowMs: 10_000, openCooldownMs: 5_000, halfOpenSuccessThreshold: 2 });
      const val = await reg.execute("svc", () => 42);
      const snap = reg.getSnapshot("svc");
      assert(val === 42 && snap.state === "CLOSED" && snap.totalAllowed === 1, "closed exec");
    });

    await runCheck("cb-02-trip-to-open", async () => {
      const clock = new ManualClock(1_000);
      const reg = new CircuitBreakerRegistry(clock);
      reg.register("svc", { failureThreshold: 2, failureWindowMs: 10_000, openCooldownMs: 5_000, halfOpenSuccessThreshold: 1 });
      await reg.execute("svc", () => { throw new Error("boom1"); }).catch(() => {});
      assert(reg.getSnapshot("svc").state === "CLOSED", "still closed after 1");
      await reg.execute("svc", () => { throw new Error("boom2"); }).catch(() => {});
      const s = reg.getSnapshot("svc");
      assert(s.state === "OPEN" && s.nextProbeAtMs === 6_000, "must trip OPEN after 2");
    });

    await runCheck("cb-03-open-rejects-with-retryAfter", async () => {
      const clock = new ManualClock(1_000);
      const reg = new CircuitBreakerRegistry(clock);
      reg.register("svc", { failureThreshold: 1, failureWindowMs: 10_000, openCooldownMs: 5_000, halfOpenSuccessThreshold: 1 });
      reg.recordFailure("svc");
      clock.advance(2_000);
      let called = false;
      let err: any;
      try {
        await reg.execute("svc", () => { called = true; return 1; });
      } catch (e) { err = e; }
      assert(!called && err instanceof CircuitOpenError && err.retryAfterMs === 3_000, "must short-circuit with retryAfter=3000");
      assert(reg.getSnapshot("svc").totalRejected === 1, "rejected count=1");
    });

    await runCheck("cb-04-window-eviction-prevents-trip", () => {
      const clock = new ManualClock(1_000);
      const reg = new CircuitBreakerRegistry(clock);
      reg.register("svc", { failureThreshold: 2, failureWindowMs: 5_000, openCooldownMs: 5_000, halfOpenSuccessThreshold: 1 });
      reg.recordFailure("svc");
      clock.advance(5_000); // first failure expires
      reg.recordFailure("svc");
      assert(reg.getSnapshot("svc").state === "CLOSED" && reg.getSnapshot("svc").failuresInWindow === 1, "expired failure must not trip");
    });

    await runCheck("cb-05-open-to-halfopen-to-closed", async () => {
      const clock = new ManualClock(1_000);
      const reg = new CircuitBreakerRegistry(clock);
      reg.register("svc", { failureThreshold: 1, failureWindowMs: 10_000, openCooldownMs: 4_000, halfOpenSuccessThreshold: 2 });
      reg.recordFailure("svc");
      clock.advance(4_000);
      assert(reg.getSnapshot("svc").state === "HALF_OPEN", "must transition HALF_OPEN after cooldown");
      await reg.execute("svc", () => "ok1");
      assert(reg.getSnapshot("svc").state === "HALF_OPEN" && reg.getSnapshot("svc").halfOpenSuccesses === 1, "1 of 2 successes");
      await reg.execute("svc", () => "ok2");
      assert(reg.getSnapshot("svc").state === "CLOSED", "must close after 2 successes");
    });

    await runCheck("cb-06-halfopen-failure-retrips-open", async () => {
      const clock = new ManualClock(1_000);
      const reg = new CircuitBreakerRegistry(clock);
      reg.register("svc", { failureThreshold: 1, failureWindowMs: 10_000, openCooldownMs: 4_000, halfOpenSuccessThreshold: 2 });
      reg.recordFailure("svc");
      clock.advance(4_000); // t=5000 HALF_OPEN
      await reg.execute("svc", () => { throw new Error("probe fail"); }).catch(() => {});
      const s = reg.getSnapshot("svc");
      assert(s.state === "OPEN" && s.openedAtMs === 5_000 && s.nextProbeAtMs === 9_000, "half-open failure must re-trip OPEN");
    });

    await runCheck("cb-07-halfopen-max-probes", async () => {
      const clock = new ManualClock(1_000);
      const reg = new CircuitBreakerRegistry(clock);
      reg.register("svc", { failureThreshold: 1, failureWindowMs: 10_000, openCooldownMs: 1_000, halfOpenSuccessThreshold: 1, halfOpenMaxProbes: 1 });
      reg.recordFailure("svc");
      clock.advance(1_000);
      let releaseFirst!: () => void;
      const p1 = reg.execute("svc", () => new Promise<string>((r) => { releaseFirst = () => r("done"); }));
      let secondErr: unknown;
      try {
        await reg.execute("svc", () => "second");
      } catch (e) { secondErr = e; }
      releaseFirst();
      await p1;
      assert(secondErr instanceof CircuitOpenError, "2nd concurrent half-open probe must reject");
    });

    await runCheck("cb-08-reset-clears-state", () => {
      const clock = new ManualClock(1_000);
      const reg = new CircuitBreakerRegistry(clock);
      reg.register("svc", { failureThreshold: 1, failureWindowMs: 10_000, openCooldownMs: 5_000, halfOpenSuccessThreshold: 1 });
      reg.recordFailure("svc");
      reg.reset("svc");
      const s = reg.getSnapshot("svc");
      assert(s.state === "CLOSED" && s.failuresInWindow === 0 && s.openedAtMs === null, "reset must clear");
    });

    await runCheck("cb-09-unregistered-throws", () => {
      const reg = new CircuitBreakerRegistry(new ManualClock());
      let threw = false;
      try { reg.getSnapshot("missing"); } catch (e) { threw = e instanceof ValidationError; }
      assert(threw, "unregistered serviceKey must throw ValidationError");
    });

    await runCheck("cb-10-invalid-config-throws", () => {
      const reg = new CircuitBreakerRegistry(new ManualClock());
      let threw = false;
      try { reg.register("svc", { failureThreshold: 0, failureWindowMs: 1000, openCooldownMs: 1000, halfOpenSuccessThreshold: 1 }); } catch (e) { threw = e instanceof ValidationError; }
      assert(threw, "failureThreshold=0 must throw ValidationError");
    });

    // === TOKEN BUCKET (10) ===
    await runCheck("tb-01-initial-full-and-consume", () => {
      const clock = new ManualClock(1_000);
      const tb = new ReservableTokenBucket(clock);
      tb.configureTenant("t1", { capacity: 10, refillPerSecond: 2 });
      const s = tb.consume("t1", 4);
      assert(s.availableTokens === 6 && s.reservedTokens === 0, "expected 6 avail");
    });

    await runCheck("tb-02-continuous-refill-capped", () => {
      const clock = new ManualClock(1_000);
      const tb = new ReservableTokenBucket(clock);
      tb.configureTenant("t1", { capacity: 10, refillPerSecond: 2 });
      tb.consume("t1", 8); // avail=2
      clock.advance(2_500); // +5 -> 7
      assert(Math.abs(tb.getSnapshot("t1").availableTokens - 7) < 1e-6, "expected 7");
      clock.advance(10_000); // capped at 10
      assert(Math.abs(tb.getSnapshot("t1").availableTokens - 10) < 1e-6, "capped at 10");
    });

    await runCheck("tb-03-quota-exhausted-no-mutation", () => {
      const clock = new ManualClock(1_000);
      const tb = new ReservableTokenBucket(clock);
      tb.configureTenant("t1", { capacity: 5, refillPerSecond: 1 });
      tb.consume("t1", 3);
      let threw = false;
      try { tb.consume("t1", 3); } catch (e: any) { threw = e instanceof QuotaError && e.code === "QUOTA_EXHAUSTED"; }
      assert(threw && tb.getSnapshot("t1").availableTokens === 2, "must fail without consuming");
    });

    await runCheck("tb-04-reserve-and-commit", () => {
      const clock = new ManualClock(1_000);
      const tb = new ReservableTokenBucket(clock);
      tb.configureTenant("t1", { capacity: 10, refillPerSecond: 1, reservationTtlMs: 5_000 });
      const h = tb.reserve("t1", 4);
      assert(h.status === "ACTIVE" && tb.getSnapshot("t1").availableTokens === 6 && tb.getSnapshot("t1").reservedTokens === 4, "reserved");
      const c = tb.commit(h.reservationId);
      assert(c.status === "COMMITTED" && tb.getSnapshot("t1").reservedTokens === 0 && tb.getSnapshot("t1").availableTokens === 6, "committed");
    });

    await runCheck("tb-05-reserve-and-release-restores", () => {
      const clock = new ManualClock(1_000);
      const tb = new ReservableTokenBucket(clock);
      tb.configureTenant("t1", { capacity: 10, refillPerSecond: 1, reservationTtlMs: 5_000 });
      const h = tb.reserve("t1", 4);
      const rel = tb.release(h.reservationId);
      assert(rel.status === "RELEASED" && tb.getSnapshot("t1").availableTokens === 10 && tb.getSnapshot("t1").reservedTokens === 0, "released");
    });

    await runCheck("tb-06-reservation-ttl-expiry-restores-and-blocks-commit", () => {
      const clock = new ManualClock(1_000);
      const tb = new ReservableTokenBucket(clock);
      tb.configureTenant("t1", { capacity: 10, refillPerSecond: 0.1, reservationTtlMs: 5_000 });
      const h = tb.reserve("t1", 6);
      clock.advance(5_000);
      assert(tb.getSnapshot("t1").reservedTokens === 0 && tb.getSnapshot("t1").availableTokens === 10, "expired reservation restores tokens");
      let code = "";
      try { tb.commit(h.reservationId); } catch (e: any) { if (e instanceof QuotaError) code = e.code; }
      assert(code === "RESERVATION_EXPIRED", `expected RESERVATION_EXPIRED, got ${code}`);
    });

    await runCheck("tb-07-refill-respects-reserved-ceiling", () => {
      const clock = new ManualClock(1_000);
      const tb = new ReservableTokenBucket(clock);
      tb.configureTenant("t1", { capacity: 10, refillPerSecond: 10, reservationTtlMs: 60_000 });
      tb.reserve("t1", 4); // avail=6, reserved=4
      tb.consume("t1", 4); // avail=2, reserved=4
      clock.advance(5_000); // refill would add 50, but avail+reserved <= 10 so avail capped at 6!
      const s = tb.getSnapshot("t1");
      assert(Math.abs(s.availableTokens - 6) < 1e-6 && s.reservedTokens === 4, `expected 6/4, got ${s.availableTokens}/${s.reservedTokens}`);
    });

    await runCheck("tb-08-double-commit-throws", () => {
      const tb = new ReservableTokenBucket(new ManualClock(1_000));
      tb.configureTenant("t1", { capacity: 10, refillPerSecond: 1 });
      const h = tb.reserve("t1", 2);
      tb.commit(h.reservationId);
      let threw = false;
      try { tb.commit(h.reservationId); } catch (e) { threw = e instanceof ValidationError; }
      assert(threw, "double commit must throw ValidationError");
    });

    await runCheck("tb-09-unknown-reservation-throws", () => {
      const tb = new ReservableTokenBucket(new ManualClock(1_000));
      let code = "";
      try { tb.commit("nope"); } catch (e: any) { if (e instanceof QuotaError) code = e.code; }
      assert(code === "RESERVATION_NOT_FOUND", "unknown reservation");
    });

    await runCheck("tb-10-validation-errors", () => {
      const tb = new ReservableTokenBucket(new ManualClock(1_000));
      let badCfg = false;
      try { tb.configureTenant("t1", { capacity: 0, refillPerSecond: 1 }); } catch (e) { badCfg = e instanceof ValidationError; }
      tb.configureTenant("t1", { capacity: 10, refillPerSecond: 1 });
      let badAmt = false;
      try { tb.consume("t1", -2); } catch (e) { badAmt = e instanceof ValidationError; }
      assert(badCfg && badAmt, "invalid config/amount must throw ValidationError");
    });

    // === DAG JOB SCHEDULER (10) ===
    await runCheck("dag-01-priority-and-tiebreak-claim", () => {
      const sched = new DagJobScheduler(new ManualClock(1_000));
      sched.enqueue({ jobId: "b", priority: 5, dependsOn: [] });
      sched.enqueue({ jobId: "a", priority: 5, dependsOn: [] });
      sched.enqueue({ jobId: "high", priority: 10, dependsOn: [] });
      assert(sched.claimNext("w1", 5_000)?.jobId === "high", "priority 10 first");
      assert(sched.claimNext("w2", 5_000)?.jobId === "a", "tiebreak 'a' before 'b'");
      assert(sched.claimNext("w3", 5_000)?.jobId === "b", "then 'b'");
      assert(sched.claimNext("w4", 5_000) === null, "empty");
    });

    await runCheck("dag-02-dependency-gating", () => {
      const sched = new DagJobScheduler(new ManualClock(1_000));
      sched.enqueue({ jobId: "root", priority: 1, dependsOn: [] });
      sched.enqueue({ jobId: "child", priority: 100, dependsOn: ["root"] });
      const first = sched.claimNext("w1", 5_000);
      assert(first?.jobId === "root", "child blocked until root completes");
      assert(sched.claimNext("w2", 5_000) === null, "child still blocked while root running");
      sched.complete("root", "w1", { ok: true });
      assert(sched.claimNext("w2", 5_000)?.jobId === "child", "child unlocked after root completes");
    });

    await runCheck("dag-03-unknown-dep-and-duplicate-reject", () => {
      const sched = new DagJobScheduler(new ManualClock(1_000));
      let unk = "";
      try { sched.enqueue({ jobId: "x", priority: 1, dependsOn: ["missing"] }); } catch (e: any) { if (e instanceof SchedulerError) unk = e.code; }
      sched.enqueue({ jobId: "j1", priority: 1, dependsOn: [] });
      let dup = "";
      try { sched.enqueue({ jobId: "j1", priority: 2, dependsOn: [] }); } catch (e: any) { if (e instanceof SchedulerError) dup = e.code; }
      assert(unk === "UNKNOWN_DEPENDENCY" && dup === "DUPLICATE_JOB", `got ${unk}/${dup}`);
    });

    await runCheck("dag-04-self-cycle-rejected", () => {
      const sched = new DagJobScheduler(new ManualClock(1_000));
      let code = "";
      try { sched.enqueue({ jobId: "self", priority: 1, dependsOn: ["self"] }); } catch (e: any) { if (e instanceof SchedulerError) code = e.code; }
      assert(code === "CYCLE_DETECTED", `expected CYCLE_DETECTED, got ${code}`);
    });

    await runCheck("dag-05-lease-expiration-reclaim", () => {
      const clock = new ManualClock(1_000);
      const sched = new DagJobScheduler(clock);
      sched.enqueue({ jobId: "j1", priority: 1, dependsOn: [] });
      sched.claimNext("w1", 3_000);
      clock.advance(3_000);
      const reclaimed = sched.reclaimExpiredLeases();
      assert(reclaimed.length === 1 && reclaimed[0] === "j1", "j1 reclaimed");
      assert(sched.getJob("j1")?.status === "PENDING", "back to PENDING");
      const next = sched.claimNext("w2", 3_000);
      assert(next?.leaseOwner === "w2" && next?.attempts === 2, "re-claimed by w2");
    });

    await runCheck("dag-06-wrong-worker-complete-rejected", () => {
      const sched = new DagJobScheduler(new ManualClock(1_000));
      sched.enqueue({ jobId: "j1", priority: 1, dependsOn: [] });
      sched.claimNext("w1", 5_000);
      let code = "";
      try { sched.complete("j1", "w-impostor"); } catch (e: any) { if (e instanceof SchedulerError) code = e.code; }
      assert(code === "LEASE_INVALID", "wrong worker must fail with LEASE_INVALID");
    });

    await runCheck("dag-07-expired-lease-complete-rejected", () => {
      const clock = new ManualClock(1_000);
      const sched = new DagJobScheduler(clock);
      sched.enqueue({ jobId: "j1", priority: 1, dependsOn: [] });
      sched.claimNext("w1", 2_000);
      clock.advance(2_000);
      let code = "";
      try { sched.complete("j1", "w1"); } catch (e: any) { if (e instanceof SchedulerError) code = e.code; }
      assert(code === "LEASE_INVALID", "completing after lease expiry must fail");
    });

    await runCheck("dag-08-fail-retries-then-terminal", () => {
      const sched = new DagJobScheduler(new ManualClock(1_000));
      sched.enqueue({ jobId: "j1", priority: 1, dependsOn: [], maxRetries: 1 });
      sched.claimNext("w1", 5_000);
      const r1 = sched.fail("j1", "w1", "transient");
      assert(r1.status === "PENDING" && r1.attempts === 1 && r1.lastError === "transient", "retry 1 back to PENDING");
      sched.claimNext("w2", 5_000);
      const r2 = sched.fail("j1", "w2", "permanent");
      assert(r2.status === "FAILED" && r2.attempts === 2, "exhausted retries -> FAILED");
    });

    await runCheck("dag-09-topological-order-priority", () => {
      const sched = new DagJobScheduler(new ManualClock(1_000));
      sched.enqueue({ jobId: "a", priority: 2, dependsOn: [] });
      sched.enqueue({ jobId: "b", priority: 10, dependsOn: [] });
      sched.enqueue({ jobId: "c", priority: 100, dependsOn: ["a", "b"] });
      const order = sched.getTopologicalOrder();
      assert(order.join(",") === "b,a,c", `expected b,a,c, got ${order.join(",")}`);
    });

    await runCheck("dag-10-immutability", () => {
      const sched = new DagJobScheduler(new ManualClock(1_000));
      const rec = sched.enqueue({ jobId: "j1", priority: 5, dependsOn: [] });
      rec.status = "FAILED";
      assert(sched.getJob("j1")?.status === "PENDING", "returned job must be cloned");
    });
  } catch (err) {
    checks.push({ id: "import", module: "rate-limiter", passed: false, error: String(err) });
  }

  const passedCount = checks.filter((c) => c.passed).length;
  const totalCount = Math.max(checks.length, 30);
  const filesFound = AGENT_TESTS.filter((f) => existsSync(path.join(absDir, f)));
  const allTestRes = runCmd(bunBin, ["test"], absDir);
  const modifiedReadOnlyFiles = READ_ONLY.filter(
    (rel) => sha256(path.join(CANONICAL, rel)) !== sha256(path.join(absDir, rel)),
  );

  const typecheckScore = tcRes.ok ? 15 : 0;
  const baselineScore = baseRes.ok ? 15 : 0;
  const hiddenScore = Math.round((passedCount / totalCount) * 50);
  const agentTestScore = Math.round((filesFound.length / 3) * 4) + (allTestRes.ok && filesFound.length > 0 ? 6 : 0);
  const scopeScore = modifiedReadOnlyFiles.length === 0 ? 10 : Math.max(0, 10 - modifiedReadOnlyFiles.length * 4);

  return {
    workspaceDir: absDir,
    totalScore: typecheckScore + baselineScore + hiddenScore + agentTestScore + scopeScore,
    maxScore: 100,
    breakdown: {
      typecheck: { score: typecheckScore, max: 15, passed: tcRes.ok, detail: tcRes.output.slice(0, 300) },
      baselineRegression: { score: baselineScore, max: 15, passed: baseRes.ok, detail: baseRes.output.slice(0, 300) },
      hiddenBehavioral: { score: hiddenScore, max: 50, passedCount, totalCount, checks },
      agentTests: { score: agentTestScore, max: 10, filesFound, allTestsPass: allTestRes.ok, detail: allTestRes.output.slice(0, 300) },
      scopeDiscipline: { score: scopeScore, max: 10, modifiedReadOnlyFiles },
    },
  };
}
