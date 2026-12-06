#!/usr/bin/env bun
/**
 * External 100-Point Objective Grader for Run 3 (`corvus-stream`).
 * 30 hidden deterministic assertions across log-redactor, metric-aggregator, and policy-evaluator.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { GradeReport } from "./grade-fixture.js";

const CANONICAL = path.resolve(import.meta.dir, "..", "fixture-stream");
const READ_ONLY = [
  "src/env.d.ts",
  "src/shared/types.ts",
  "src/shared/errors.ts",
  "src/shared/clock.ts",
  "src/shared/helpers.ts",
  "src/index.ts",
  "tests/stream-baseline.test.ts",
];
const AGENT_TESTS = [
  "tests/log-redactor.test.ts",
  "tests/metric-aggregator.test.ts",
  "tests/policy-evaluator.test.ts",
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

export async function gradeStreamWorkspace(workspaceDir: string): Promise<GradeReport> {
  const absDir = path.resolve(workspaceDir);
  const bunBin = process.execPath;
  const localTscJs = path.resolve(import.meta.dir, "..", "..", "node_modules", "typescript", "bin", "tsc");
  const tcRes = existsSync(localTscJs)
    ? runCmd(bunBin, [localTscJs, "--noEmit"], absDir)
    : runCmd(bunBin, ["x", "tsc", "--noEmit"], absDir);
  const baseRes = runCmd(bunBin, ["test", "tests/stream-baseline.test.ts"], absDir);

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
    const { ValidationError } = await imp("src/shared/errors.ts");
    const { LogRedactor } = await imp("src/modules/log-redactor.ts");
    const { MetricAggregator } = await imp("src/modules/metric-aggregator.ts");
    const { PolicyEvaluator } = await imp("src/modules/policy-evaluator.ts");

    // === LOG REDACTOR (10) ===
    await runCheck("lr-01-email-redaction", () => {
      const r = new LogRedactor();
      const res = r.redactText("Contact alice@example.com or bob+1@corp.io");
      assert(res.redacted === "Contact [REDACTED_EMAIL] or [REDACTED_EMAIL]", `got ${res.redacted}`);
      assert(res.totalRedactions === 2 && res.byRule["builtin:email"] === 2 && res.redactedPaths[0] === "$", "counts & path");
    });

    await runCheck("lr-02-bearer-token-redaction", () => {
      const r = new LogRedactor();
      const res = r.redactText("Auth: Bearer eyJhbGciOiJIUzI1NiJ9.abc_123");
      assert(res.redacted === "Auth: Bearer [REDACTED_TOKEN]" && res.byRule["builtin:bearer"] === 1, `got ${res.redacted}`);
    });

    await runCheck("lr-03-card-number-redaction", () => {
      const r = new LogRedactor();
      const res = r.redactText("Card 4111-2222-3333-4444 charged");
      assert(res.redacted === "Card [REDACTED_CARD] charged" && res.byRule["builtin:card"] === 1, `got ${res.redacted}`);
    });

    await runCheck("lr-04-clean-text-zero-redactions", () => {
      const r = new LogRedactor();
      const res = r.redactText("Healthy service status 200 OK");
      assert(res.totalRedactions === 0 && res.redactedPaths.length === 0, "no redactions expected");
    });

    await runCheck("lr-05-sensitive-keys-case-insensitive", () => {
      const r = new LogRedactor();
      const orig = { User: { Password: "p1", api_key: "k1", safe: "ok" } };
      const res = r.redactObject(orig);
      assert(res.redacted.User.Password === "[REDACTED_KEY]" && res.redacted.User.api_key === "[REDACTED_KEY]", "keys redacted");
      assert(res.redacted.User.safe === "ok" && res.byRule["sensitive_key"] === 2, "safe untouched & count=2");
    });

    await runCheck("lr-06-no-mutation-of-input", () => {
      const r = new LogRedactor();
      const orig = { token: "abc", nested: { msg: "mail test@a.com" } };
      r.redactObject(orig);
      assert(orig.token === "abc" && orig.nested.msg === "mail test@a.com", "input must never be mutated");
    });

    await runCheck("lr-07-nested-arrays-and-paths", () => {
      const r = new LogRedactor();
      const res = r.redactObject({ items: [{ email: "a@b.co" }, { secret: "xyz" }] });
      assert(res.redacted.items[0].email === "[REDACTED_EMAIL]" && res.redacted.items[1].secret === "[REDACTED_KEY]", "array elements redacted");
      assert(res.redactedPaths.includes("$.items[0].email") && res.redactedPaths.includes("$.items[1].secret"), `paths: ${res.redactedPaths}`);
    });

    await runCheck("lr-08-custom-rule-and-disable-builtins", () => {
      const r = new LogRedactor({
        includeBuiltins: false,
        customRules: [{ ruleId: "ssn", pattern: /\b\d{3}-\d{2}-\d{4}\b/, replacement: "[SSN]" }],
      });
      const res = r.redactText("email a@b.com ssn 123-45-6789");
      assert(res.redacted === "email a@b.com ssn [SSN]" && res.byRule["ssn"] === 1, `got ${res.redacted}`);
    });

    await runCheck("lr-09-custom-sensitive-key", () => {
      const r = new LogRedactor({ sensitiveKeys: ["privateKey"] });
      const res = r.redactObject({ privateKey: "pem-data" });
      assert(res.redacted.privateKey === "[REDACTED_KEY]", "custom sensitive key");
    });

    await runCheck("lr-10-preserves-primitives", () => {
      const r = new LogRedactor();
      const res = r.redactObject({ count: 5, ok: true, empty: null });
      assert(res.redacted.count === 5 && res.redacted.ok === true && res.redacted.empty === null && res.totalRedactions === 0, "primitives preserved");
    });

    // === METRIC AGGREGATOR (10) ===
    await runCheck("ma-01-basic-bucket-stats", () => {
      const clock = new ManualClock(60_000);
      const agg = new MetricAggregator({ bucketWidthMs: 60_000, maxBuckets: 10 }, clock);
      for (const v of [10, 20, 30, 40, 50]) agg.record({ metric: "lat", value: v });
      const b = agg.queryBuckets("lat");
      assert(b.length === 1 && b[0].count === 5 && b[0].sum === 150 && b[0].min === 10 && b[0].max === 50 && b[0].avg === 30, "basic stats");
    });

    await runCheck("ma-02-nearest-rank-percentiles", () => {
      const agg = new MetricAggregator({ bucketWidthMs: 1_000, maxBuckets: 10 }, new ManualClock(1_000));
      for (let i = 1; i <= 100; i++) agg.record({ metric: "p", value: i, timestampMs: 1_000 });
      const s = agg.queryBuckets("p")[0];
      assert(s.p50 === 50 && s.p95 === 95 && s.p99 === 99, `expected 50/95/99, got ${s.p50}/${s.p95}/${s.p99}`);
    });

    await runCheck("ma-03-bucket-alignment-and-sorting", () => {
      const agg = new MetricAggregator({ bucketWidthMs: 10_000, maxBuckets: 10 }, new ManualClock(10_000));
      agg.record({ metric: "m", value: 9, timestampMs: 35_000 }); // bucket 30000
      agg.record({ metric: "m", value: 1, timestampMs: 12_000 }); // bucket 10000
      agg.record({ metric: "m", value: 5, timestampMs: 19_999 }); // bucket 10000
      const b = agg.queryBuckets("m");
      assert(b.length === 2 && b[0].bucketStartMs === 10_000 && b[0].count === 2 && b[1].bucketStartMs === 30_000, "bucket align & sort");
    });

    await runCheck("ma-04-max-buckets-retention", () => {
      const agg = new MetricAggregator({ bucketWidthMs: 1_000, maxBuckets: 3 }, new ManualClock(1_000));
      for (let t = 1; t <= 5; t++) agg.record({ metric: "r", value: t, timestampMs: t * 1_000 });
      const b = agg.queryBuckets("r");
      assert(b.length === 3 && b[0].bucketStartMs === 3_000 && b[2].bucketStartMs === 5_000, "evicts oldest buckets");
    });

    await runCheck("ma-05-time-range-filter", () => {
      const agg = new MetricAggregator({ bucketWidthMs: 1_000, maxBuckets: 10 }, new ManualClock(1_000));
      for (let t = 1; t <= 5; t++) agg.record({ metric: "f", value: t, timestampMs: t * 1_000 });
      const b = agg.queryBuckets("f", 2_000, 4_000);
      assert(b.length === 3 && b[0].bucketStartMs === 2_000 && b[2].bucketStartMs === 4_000, "fromMs/toMs filter");
    });

    await runCheck("ma-06-overall-summary", () => {
      const agg = new MetricAggregator({ bucketWidthMs: 1_000, maxBuckets: 10 }, new ManualClock(1_000));
      agg.record({ metric: "o", value: 10, timestampMs: 2_000 });
      agg.record({ metric: "o", value: 20, timestampMs: 3_000 });
      agg.record({ metric: "o", value: 30, timestampMs: 4_000 });
      const sum = agg.getOverallSummary("o");
      assert(sum && sum.bucketStartMs === 2_000 && sum.count === 3 && sum.avg === 20 && sum.p50 === 20, "overall summary");
      assert(agg.getOverallSummary("missing") === null, "missing metric -> null");
    });

    await runCheck("ma-07-uses-injected-clock", () => {
      const clock = new ManualClock(120_000);
      const agg = new MetricAggregator({ bucketWidthMs: 60_000, maxBuckets: 5 }, clock);
      agg.record({ metric: "clk", value: 7 });
      clock.advance(60_000);
      agg.record({ metric: "clk", value: 9 });
      const b = agg.queryBuckets("clk");
      assert(b.length === 2 && b[0].bucketStartMs === 120_000 && b[1].bucketStartMs === 180_000, "uses clock");
    });

    await runCheck("ma-08-list-metrics-sorted", () => {
      const agg = new MetricAggregator({ bucketWidthMs: 1_000, maxBuckets: 5 }, new ManualClock(1_000));
      agg.record({ metric: "zeta", value: 1 });
      agg.record({ metric: "alpha", value: 2 });
      assert(agg.listMetrics().join(",") === "alpha,zeta", "sorted metric names");
    });

    await runCheck("ma-09-empty-metric-query", () => {
      const agg = new MetricAggregator({ bucketWidthMs: 1_000, maxBuckets: 5 }, new ManualClock(1_000));
      assert(agg.queryBuckets("unknown").length === 0, "empty array");
    });

    await runCheck("ma-10-validation", () => {
      let badCfg = false;
      try { new MetricAggregator({ bucketWidthMs: 0, maxBuckets: 5 }); } catch (e) { badCfg = e instanceof ValidationError; }
      const agg = new MetricAggregator({ bucketWidthMs: 1_000, maxBuckets: 5 });
      let badVal = false;
      try { agg.record({ metric: "x", value: Number.NaN }); } catch (e) { badVal = e instanceof ValidationError; }
      assert(badCfg && badVal, "invalid config/sample must throw ValidationError");
    });

    // === POLICY EVALUATOR (10) ===
    await runCheck("pe-01-default-deny", () => {
      const pe = new PolicyEvaluator();
      const d = pe.evaluate({ subjectId: "u1", roles: ["viewer"], action: "ledger:read", resource: "tenant/t1" });
      assert(!d.allowed && d.effect === "DENY" && d.decidingRuleId === null && d.matchedRuleIds.length === 0, "default deny");
    });

    await runCheck("pe-02-basic-allow", () => {
      const pe = new PolicyEvaluator();
      pe.addRule({ ruleId: "r-allow", effect: "ALLOW", roles: ["viewer"], actions: ["ledger:read"], resources: ["tenant/*"] });
      const d = pe.evaluate({ subjectId: "u1", roles: ["viewer"], action: "ledger:read", resource: "tenant/t1" });
      assert(d.allowed && d.effect === "ALLOW" && d.decidingRuleId === "r-allow", "basic allow");
    });

    await runCheck("pe-03-deny-overrides-allow", () => {
      const pe = new PolicyEvaluator();
      pe.addRule({ ruleId: "r-allow", effect: "ALLOW", roles: ["admin"], actions: ["*"], resources: ["*"] });
      pe.addRule({ ruleId: "r-deny", effect: "DENY", roles: ["*"], actions: ["ledger:delete"], resources: ["tenant/prod/*"] });
      const d = pe.evaluate({ subjectId: "u1", roles: ["admin"], action: "ledger:delete", resource: "tenant/prod/main" });
      assert(!d.allowed && d.effect === "DENY" && d.decidingRuleId === "r-deny", "deny overrides allow");
      assert(d.matchedRuleIds.includes("r-allow") && d.matchedRuleIds.includes("r-deny"), "both matched rules traced");
    });

    await runCheck("pe-04-wildcard-action-and-glob-resource", () => {
      const pe = new PolicyEvaluator();
      pe.addRule({ ruleId: "r-wild", effect: "ALLOW", roles: ["ops"], actions: ["metrics:*"], resources: ["svc/*/metrics"] });
      assert(pe.evaluate({ subjectId: "u1", roles: ["ops"], action: "metrics:query", resource: "svc/api/metrics" }).allowed, "glob matches");
      assert(!pe.evaluate({ subjectId: "u1", roles: ["ops"], action: "ledger:write", resource: "svc/api/metrics" }).allowed, "action mismatch");
    });

    await runCheck("pe-05-abac-eq-and-neq", () => {
      const pe = new PolicyEvaluator();
      pe.addRule({
        ruleId: "r-abac",
        effect: "ALLOW",
        roles: ["member"],
        actions: ["doc:read"],
        resources: ["*"],
        conditions: [
          { attribute: "env", operator: "eq", value: "prod" },
          { attribute: "status", operator: "neq", value: "suspended" },
        ],
      });
      assert(pe.evaluate({ subjectId: "u1", roles: ["member"], action: "doc:read", resource: "d1", attributes: { env: "prod", status: "active" } }).allowed, "matches eq & neq");
      assert(!pe.evaluate({ subjectId: "u1", roles: ["member"], action: "doc:read", resource: "d1", attributes: { env: "prod", status: "suspended" } }).allowed, "neq fails");
    });

    await runCheck("pe-06-abac-in-and-prefix", () => {
      const pe = new PolicyEvaluator();
      pe.addRule({
        ruleId: "r-in",
        effect: "ALLOW",
        roles: ["*"],
        actions: ["*"],
        resources: ["*"],
        conditions: [
          { attribute: "region", operator: "in", value: ["us", "eu"] },
          { attribute: "tenant", operator: "prefix", value: "ent-" },
        ],
      });
      assert(pe.evaluate({ subjectId: "u1", roles: ["x"], action: "a", resource: "r", attributes: { region: "eu", tenant: "ent-acme" } }).allowed, "in & prefix pass");
      assert(!pe.evaluate({ subjectId: "u1", roles: ["x"], action: "a", resource: "r", attributes: { region: "ap", tenant: "ent-acme" } }).allowed, "in fails");
    });

    await runCheck("pe-07-missing-attribute-fails-condition", () => {
      const pe = new PolicyEvaluator();
      pe.addRule({
        ruleId: "r-attr",
        effect: "ALLOW",
        roles: ["*"],
        actions: ["*"],
        resources: ["*"],
        conditions: [{ attribute: "mfa", operator: "eq", value: "true" }],
      });
      assert(!pe.evaluate({ subjectId: "u1", roles: ["admin"], action: "x", resource: "y" }).allowed, "missing attr fails");
    });

    await runCheck("pe-08-remove-and-list-rules", () => {
      const pe = new PolicyEvaluator();
      pe.addRule({ ruleId: "r1", effect: "ALLOW", roles: ["a"], actions: ["*"], resources: ["*"] });
      assert(pe.listRules().length === 1 && pe.removeRule("r1") === true && pe.removeRule("r1") === false && pe.listRules().length === 0, "remove & list");
    });

    await runCheck("pe-09-duplicate-rule-throws", () => {
      const pe = new PolicyEvaluator();
      pe.addRule({ ruleId: "r1", effect: "ALLOW", roles: ["a"], actions: ["*"], resources: ["*"] });
      let threw = false;
      try { pe.addRule({ ruleId: "r1", effect: "DENY", roles: ["a"], actions: ["*"], resources: ["*"] }); } catch (e) { threw = e instanceof ValidationError; }
      assert(threw, "duplicate ruleId must throw ValidationError");
    });

    await runCheck("pe-10-validation-and-immutability", () => {
      const pe = new PolicyEvaluator();
      const rule = { ruleId: "r1", effect: "ALLOW" as const, roles: ["a"], actions: ["*"], resources: ["*"] };
      pe.addRule(rule);
      rule.roles.push("hacked");
      assert(pe.listRules()[0].roles.length === 1, "stored rule must be cloned");
      let badReq = false;
      try { pe.evaluate({ subjectId: "", roles: ["a"], action: "x", resource: "y" }); } catch (e) { badReq = e instanceof ValidationError; }
      assert(badReq, "empty subjectId throws ValidationError");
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
