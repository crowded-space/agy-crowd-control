export interface RedactionRule {
  ruleId: string;
  pattern: RegExp;
  replacement: string;
}

export interface RedactionOptions {
  /** Exact key names (case-insensitive) whose entire string/primitive values must be replaced with `[REDACTED_KEY]` */
  sensitiveKeys?: string[];
  /** Custom regex rules applied to all non-sensitive string values (in order) */
  customRules?: RedactionRule[];
  /** Include built-in rules for emails, bearer tokens, and credit-card-like 16-digit PANs (default true) */
  includeBuiltins?: boolean;
}

export interface RedactionResult<T = unknown> {
  redacted: T;
  totalRedactions: number;
  byRule: Record<string, number>;
  redactedPaths: string[];
}

export interface MetricSample {
  metric: string;
  value: number;
  timestampMs?: number;
  tags?: Record<string, string>;
}

export interface BucketSummary {
  bucketStartMs: number;
  count: number;
  sum: number;
  min: number;
  max: number;
  avg: number;
  p50: number;
  p95: number;
  p99: number;
}

export interface AggregatorConfig {
  /** Fixed bucket width in ms (e.g. 60_000) */
  bucketWidthMs: number;
  /** Maximum number of recent buckets to retain per metric series */
  maxBuckets: number;
}

export type PolicyEffect = "ALLOW" | "DENY";

export interface PolicyCondition {
  attribute: string;
  operator: "eq" | "neq" | "in" | "prefix";
  value: string | string[];
}

export interface PolicyRule {
  ruleId: string;
  effect: PolicyEffect;
  roles: string[]; // `"*"` matches any role
  actions: string[]; // `"*"` or exact or trailing wildcard `"ledger:*"`
  resources: string[]; // `"*"` or glob with `*`
  conditions?: PolicyCondition[];
}

export interface AccessRequest {
  subjectId: string;
  roles: string[];
  action: string;
  resource: string;
  attributes?: Record<string, string>;
}

export interface PolicyDecision {
  allowed: boolean;
  effect: PolicyEffect;
  matchedRuleIds: string[];
  decidingRuleId: string | null;
  reason: string;
}
