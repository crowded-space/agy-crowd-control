export type PresetMurderProfile =
  | "Hydrogen;High"
  | "Hydrogen;Medium"
  | "Hydrogen;xHigh";

export interface MurderProfilePreset {
  id: PresetMurderProfile;
  tierLabel: "Default" | "Low Profile" | "Extra";
  modelMatch: string;
  thinkingAliases: string[];
  description: string;
}

export const DEFAULT_MURDER_PROFILE: PresetMurderProfile = "Hydrogen;High";

export const MURDER_PROFILE_PRESETS: Record<PresetMurderProfile, MurderProfilePreset> = {
  "Hydrogen;High": {
    id: "Hydrogen;High",
    tierLabel: "Default",
    modelMatch: "hydrogen",
    thinkingAliases: ["high", "High"],
    description: "Balanced default profile for Scout + Murder execution.",
  },
  "Hydrogen;Medium": {
    id: "Hydrogen;Medium",
    tierLabel: "Low Profile",
    modelMatch: "hydrogen",
    thinkingAliases: ["medium", "Medium"],
    description: "Faster, lighter-quota profile for straightforward parallel edits.",
  },
  "Hydrogen;xHigh": {
    id: "Hydrogen;xHigh",
    tierLabel: "Extra",
    modelMatch: "hydrogen",
    thinkingAliases: ["xhigh", "xHigh", "extra", "Extra", "extra_high"],
    description: "Maximum Hydrogen reasoning depth for complex multi-file tasks.",
  },
};

export interface ProfileSpec {
  /** User-selected profile string, e.g. "Hydrogen;High", "Hydrogen;Medium", "Hydrogen;xHigh", or "<Model>;<Effort>" */
  profile: string;
  /** Optional explicit wire model ID override returned by `agy models` / ACP `session/new` */
  rawModelId?: string;
  /** Optional explicit wire thinking-level / effort override */
  rawThinkingLevel?: string;
}

export interface ScoutSpec {
  workspaceDir: string;
  scopeSummary: string;
  targetFiles: string[];
  planPath?: string;
  planText?: string;
  extraInstructions?: string;
  /** Optional cache-isolation salt used ONLY for controlled 3-Arm benchmarks */
  benchmarkSalt?: string;
}

export interface CrowConstraints {
  must?: string[];
  mustNot?: string[];
  toolsAllowed?: string[];
  toolsForbidden?: string[];
  security?: string[];
}

export interface CrowVerificationPlan {
  target: string;
  checks: string[];
  evidenceRequired: string;
  independentReviewerRequired?: boolean;
}

export interface CrowContract {
  taskId: string;
  roleTitle: string;
  goal: string;
  minimalContext?: string;
  inputs?: string[];
  ownedFiles: string[];
  nonGoals?: string[];
  instructions: string[];
  constraints?: CrowConstraints;
  verificationPlan?: CrowVerificationPlan;
  successCriteria: string[];
  blockedProtocol?: string;
  isVerifier?: boolean;
}

export type CanonicalStatus = "COMPLETED" | "BLOCKED" | "FAILED" | "PARTIAL";
export type VerificationStatus = "PASSED" | "FAILED" | "NOT_RUN";

export interface CanonicalCrowReport {
  status: CanonicalStatus;
  taskId: string;
  result: string;
  artifacts: string[];
  keyFindings: string[];
  assumptions: string[];
  risksOrGaps: string[];
  verification: VerificationStatus;
  provenance: string[];
  nextAction: string;
  parsedCleanly: boolean;
}

export interface TurnTelemetry {
  turnIndex: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  thoughtTokens?: number;
  cacheHitPct: number | null;
  timestamp: string;
}

export interface AgentTelemetry {
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  totalOutputTokens: number;
  totalThoughtTokens: number;
  contextUsedTokens?: number;
  contextWindowTokens?: number;
  turn1CacheHitPct: number | null;
  overallCacheHitPct: number | null;
  turns: TurnTelemetry[];
}

export interface ToolCallEvent {
  id: string;
  title: string;
  kind?: string;
  status: "pending" | "in_progress" | "completed" | "failed";
  locations: string[];
  startedAt: string;
  updatedAt: string;
  summary?: string;
}

export type ExecutionMode = "scout-fork" | "direct-cold";

export type SessionLifecycleStatus =
  | "PENDING"
  | "SKIPPED"
  | "WARMING"
  | "FORKED"
  | "RUNNING"
  | "COMPLETED"
  | "BLOCKED"
  | "FAILED"
  | "PARTIAL"
  | "CANCELLED";

export interface SessionState {
  id: string;
  role: "scout" | "crow" | "verifier";
  taskId: string;
  title: string;
  acpSessionId?: string;
  status: SessionLifecycleStatus;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  ownedFiles: string[];
  touchedFiles: string[];
  toolCalls: ToolCallEvent[];
  telemetry: AgentTelemetry;
  report?: CanonicalCrowReport;
  error?: string;
  transcriptPath?: string;
  lastActivity?: string;
  /** Latest short preview line for UI cards without shipping full transcripts */
  previewLine?: string;
}

export interface HygieneCheckResult {
  law: 1 | 2 | 3 | 4 | 5;
  name: string;
  passed: boolean;
  severity: "info" | "warn" | "error";
  detail: string;
}

export type RunLifecycleStatus =
  | "INITIALIZING"
  | "SCOUTING"
  | "SCOUT_READY"
  | "FORKING"
  | "MURDER_RUNNING"
  | "COMPLETED"
  | "PARTIAL"
  | "FAILED"
  | "CANCELLED";

export interface QuotaBucket {
  id: string;
  remainingPct: number;
  resetAt?: string;
  description?: string;
}

export interface QuotaSnapshot {
  capturedAt: string;
  fiveHour: QuotaBucket | null;
  weekly: QuotaBucket | null;
}

export interface RunQuotaTelemetry {
  before?: QuotaSnapshot;
  after?: QuotaSnapshot;
}

export interface MurderRunState {
  runId: string;
  executionMode: ExecutionMode;
  workspaceDir: string;
  profile: string;
  resolvedModelId?: string;
  resolvedThinkingLevel?: string;
  createdAt: string;
  updatedAt: string;
  scoutCompletedAt?: string;
  /** Target 3-minute return window from Scout completion (Law #4) */
  targetReturnDeadlineAt?: string;
  /** Approximate 5-minute hot KV cache eviction cliff from Scout completion */
  hotCacheCliffAt?: string;
  status: RunLifecycleStatus;
  hygieneChecks: HygieneCheckResult[];
  scout: SessionState;
  crows: SessionState[];
  quota?: RunQuotaTelemetry;
  runDir: string;
  dashboardPath: string;
  acpLogPath: string;
  /** True when backed by a live in-memory ACP session in this server process; false when loaded from disk */
  isLive?: boolean;
  error?: string;
}

export interface ManifestOptions {
  /** Override path to `agy` binary (or mock executable in tests) */
  agyCommand?: string;
  /** Extra CLI args passed to `agy` before/after `acp` (default `["acp"]`) */
  agyArgs?: string[];
  /** Pass `--sandbox` to `agy acp` */
  sandbox?: boolean;
  /** Pass `--dangerously-skip-permissions` to `agy acp` (sandbox/disposable envs only) */
  dangerouslySkipPermissions?: boolean;
  /** Optional custom agent name (`--agent <name>`) */
  agent?: string;
  /** Optional hard per-Crow timeout in ms (default 0 = unlimited; Law #4 soft-warns at 180_000 = 3 min in scout-fork mode) */
  crowTimeoutMs?: number;
  /** Scout warmup timeout in ms (default 180_000 = 3 min; pass 0 for unlimited) */
  scoutTimeoutMs?: number;
  /** Allow overlapping ownedFiles across parallel Crows (default false) */
  allowFileOverlap?: boolean;
  /** Mirror live Markdown transcripts to `<workspace>/.crowd-control/runs/<runId>` (default true) */
  mirrorToWorkspace?: boolean;
  /** Persistent data directory override (defaults to `CROWD_CONTROL_DATA_DIR` or `~/.gemini/crowd-control`) */
  dataDir?: string;
}

export interface MurderManifest {
  version?: string;
  profile: string;
  rawModelId?: string;
  rawThinkingLevel?: string;
  scout: ScoutSpec;
  murder: CrowContract[];
  options?: ManifestOptions;
}

export interface DoctorReport {
  ok: boolean;
  platform: NodeJS.Platform;
  agyFound: boolean;
  agyPath?: string;
  agyVersion?: string;
  agyMinVersion: string;
  versionOk: boolean;
  acpSupported: boolean;
  nodeVersion: string;
  bunVersion?: string;
  installCommand: string;
  authHint: string;
  issues: string[];
}

export function createEmptyTelemetry(): AgentTelemetry {
  return {
    totalInputTokens: 0,
    totalCacheReadTokens: 0,
    totalCacheWriteTokens: 0,
    totalOutputTokens: 0,
    totalThoughtTokens: 0,
    turn1CacheHitPct: null,
    overallCacheHitPct: null,
    turns: [],
  };
}
