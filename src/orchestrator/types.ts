/** Shared data types for the Deterministic Orchestrator Harness (v2.1). */

export type RunFlowTier = "small" | "medium" | "large";

export type RunStage =
  | "G0_INTAKE"
  | "G1_SPEC"
  | "G2_SKILLS"
  | "G3_PLAN"
  | "G4_CONTRACT"
  | "G5_EXECUTE"
  | "G6_INTEGRATE"
  | "G7_REVIEW"
  | "G8_ACCEPT"
  | "G9_RETROSPECT"
  | "COMPLETED"
  | "STOPPED"
  | "PAUSED_RESOURCE"
  | "PAUSED_QUOTA"
  | "WAITING_USER"
  | "FAILED";

export type ChangeLocationKind = "create" | "modify" | "delete";

export interface ChangeLocation {
  path: string;
  kind: ChangeLocationKind;
  note?: string;
}

export type AcceptanceCheckMode = "command" | "static" | "rubric";

export interface AcceptanceCriterion {
  id: string;
  how: AcceptanceCheckMode;
  check: string;
  expect: string;
  judge?: "machine" | "independent";
}

export interface SpecRequirement {
  id: string;
  text: string;
  priority: "must" | "should" | "could";
  changeLocations: ChangeLocation[];
  acceptance: AcceptanceCriterion[];
}

export interface SpecAssumption {
  id: string;
  text: string;
  risk: "low" | "med" | "high";
  confirmedByUser: boolean;
}

export type RequestCategory =
  | "qa_or_audit"
  | "prototype_demo"
  | "docs_or_config"
  | "micro_fix"
  | "single_feature"
  | "bug_investigation"
  | "multi_change"
  | "complex_system"
  | "unknown";

export type ExecutionStrategy =
  | "direct_execute"
  | "light_flow"
  | "standard_flow"
  | "full_rigor";

export interface TriageDecision {
  category: RequestCategory;
  strategy: ExecutionStrategy;
  tier: RunFlowTier;
  shouldModifySourceCode: boolean;
  impactedAreas: string[];
  riskSignals: string[];
  reason: string;
  verificationHint?: string;
  suggestedCheckCmd?: string;
  source: "ai" | "fallback";
  conversationId?: string;
  autoEscalated?: boolean;
  autoEscalateReason?: string;
}

export interface ComplexityAssessment {
  tier: RunFlowTier;
  score: number;
  reason: string;
  skipSpecReview?: boolean;
  skipPlanner?: boolean;
  skipFinalAcceptor?: boolean;
  suggestedMaxReviewRounds?: number;
  suggestedTasks?: DagTask[];
}

export interface RunSpec {
  runId: string;
  version: number;
  originalRequest: string;
  interpretation: string;
  goals: string[];
  nonGoals: string[];
  assumptions: SpecAssumption[];
  requirements: SpecRequirement[];
  constraints: string[];
  sharedFiles: string[];
  openQuestions: string[];
  qaScenarios?: string[];
  complexity?: ComplexityAssessment;
  specHash?: string;
}

export interface SpecValidationIssue {
  code: string;
  message: string;
  path?: string;
}

export interface DagTask {
  id: string;
  title: string;
  role: "contract" | "worker" | "integrate" | "fix";
  model?: string;
  requirementIds: string[];
  dependsOn: string[];
  ownedPaths: string[];
  forbiddenPaths: string[];
  doneCheck?: string;
  brief: string;
  allowedCommandPrefixes?: string[];
}

export interface TaskDag {
  runId: string;
  tasks: DagTask[];
}

export type TaskStatus =
  | "pending"
  | "running"
  | "needs_coordinator"
  | "completed"
  | "failed"
  | "blocked"
  | "rolled_back";

export interface TaskRuntimeState {
  task: DagTask;
  waveIndex: number;
  status: TaskStatus;
  conversationId?: string;
  attempts: number;
  lastError?: string;
  summary?: string;
  risks?: string[];
  changedFiles: string[];
  tokensUsed: number;
  startedAt?: string;
  finishedAt?: string;
}

export interface LeaseEntry {
  runId: string;
  taskId: string;
  conversationId?: string;
  runnerPid?: number;
  ownedPaths: string[];
  forbiddenPaths: string[];
  allowedCommandPrefixes?: string[];
  acquiredAt: number;
  expiresAt: number;
  heartbeatAt: number;
}

export interface ActiveLeasesFile {
  runnerPid: number;
  updatedAt: string;
  leases: LeaseEntry[];
}

export interface WorkerEscalation {
  reason: string;
  targetPathOrCmd?: string;
  proposal?: string;
}

export interface WorkerCheckRecord {
  command: string;
  exitCode: number;
  summary?: string;
}

export interface WorkerReport {
  status: "DONE" | "NEEDS_COORDINATOR" | "BLOCKED";
  summary: string;
  changedFiles: string[];
  checksRun: WorkerCheckRecord[];
  risks: string[];
  escalation?: WorkerEscalation;
  conversationId?: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cachedReadTokens: number;
    thoughtTokens: number;
    totalTokens: number;
  };
}

export type FindingSeverity = "blocker" | "major" | "minor";

export interface ReviewFinding {
  id: string;
  lens: "logic" | "regression" | "safety" | "spec";
  severity: FindingSeverity;
  file?: string;
  line?: number;
  evidence: string;
  message: string;
  fix: string;
}

export interface AcceptanceEvidence {
  acId: string;
  requirementId: string;
  how: AcceptanceCheckMode;
  passed: boolean;
  exitCode?: number;
  outputSummary: string;
  checkedAt: string;
}

export interface EscalationItem {
  id: string;
  runId: string;
  taskId?: string;
  kind: "rule_violation" | "requirement_conflict" | "open_questions" | "resource_pause" | "user_edit_collision" | "max_rounds";
  title: string;
  message: string;
  targetPathOrCmd?: string;
  options: string[];
  createdAt: string;
  resolved?: boolean;
  resolution?: string;
}

export interface MilestoneState {
  id: string;
  title: string;
  status: "pending" | "running" | "completed" | "failed";
  requirementIds: string[];
}

export type ResourceZone = "green" | "yellow" | "red";

export interface ResourceSnapshot {
  capturedAt: string;
  freeRamGB: number;
  totalRamGB: number;
  physicalCores: number;
  freeDiskC_GB: number;
  agyCacheMB: number;
  runDirMB: number;
  quota5hPct: number | null;
  quotaWeeklyPct: number | null;
  quotaResetAt?: string;
}

export interface GovernorDecision {
  zone: ResourceZone;
  maxWorkers: number;
  ramPerWorkerGB: number;
  reasons: string[];
  snapshot: ResourceSnapshot;
}

export interface ProjectFingerprint {
  workspaceRoot: string;
  detectedStacks: string[];
  hasGit: boolean;
  scripts: Record<string, string>;
  sampleFiles: string[];
  stackFingerprintHash: string;
  capturedAt: string;
}

export interface SkillHealthSignal {
  skillName: string;
  status: "ok" | "missing" | "stale" | "broken_ref" | "over_budget";
  reasons: string[];
  brokenPaths: string[];
}

export interface RunTokenUsage {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  thoughtTokens: number;
  totalTokens: number;
}

export interface HarnessToolEntry {
  key: string;
  name: string;
  target?: string;
  status: "active" | "done" | "error";
  durationSec?: number;
  errorMessage?: string;
}

export interface HarnessAgentNode {
  id: string;
  role: "spec_writer" | "spec_reviewer" | "planner" | "worker" | "tester" | "code_reviewer" | "acceptor";
  title: string;
  waveIndex: number;
  waveLabel?: string;
  model?: string;
  pid?: number;
  status: "pending" | "running" | "completed" | "failed" | "stopped" | "needs_coordinator";
  dependsOn: string[];
  ownedPaths: string[];
  directiveSummary?: string;
  resultSummary?: string;
  currentActivity?: string;
  tokens: number;
  activeElapsedMs?: number;
  startedAt?: string;
  finishedAt?: string;
  tools: HarnessToolEntry[];
  executedCommandCount?: number;
  errorCount?: number;
  errorDetails?: string[];
  recovered?: boolean;
}

export interface HarnessMilestoneEvent {
  ts: string;
  kind: "stage" | "spawn" | "done" | "warn" | "error";
  summary: string;
}

export interface HarnessActivityEntry {
  ts: string;
  taskId: string;
  kind: "info" | "tool" | "error";
  summary: string;
  status?: "active" | "done" | "error";
}

export interface RunAttachmentRef {
  kind: "image" | "file" | "folder" | "selection" | "embedded";
  name: string;
  path: string;
  mimeType?: string;
  note?: string;
  /** Ephemeral in-memory data URL hydrated when sending snapshot to Webview (not persisted to state.json). */
  previewDataUrl?: string;
}

export interface RunFinalReport {
  generatedAt: string;
  outcome: "completed" | "failed" | "stopped" | "waiting_user" | "paused";
  headline: string;
  triageLabel?: string;
  executiveSummary?: string;
  deliverableExcerpt?: { file: string; preview: string };
  rootCauseOrAnalysis?: string;
  scopeGoals?: string[];
  acceptanceSummary?: string;
  intentCheck?: string;
  workDone: Array<{
    taskId: string;
    title: string;
    role: string;
    status: TaskRuntimeState["status"];
    summary: string;
    changedFiles: string[];
    risks?: string[];
    error?: string;
  }>;
  changedFiles: string[];
  verification: {
    total: number;
    passed: number;
    failed: number;
    failedItems: Array<{ acId: string; exitCode?: number; summary: string }>;
  };
  issuesAndNotes: string[];
  markdownPath?: string;
}

export interface QaTestExecution {
  name: string;
  command?: string;
  passed: boolean;
  details: string;
}

export interface QaTestDefect {
  id: string;
  severity: "blocker" | "major" | "minor";
  area: string;
  reproSteps: string;
  expected: string;
  actual: string;
  suggestedFix?: string;
}

export interface QaTestReport {
  verdict: "PASS" | "FAIL";
  summary: string;
  testsRun: QaTestExecution[];
  defects: QaTestDefect[];
  edgeCasesChecked: string[];
  executedAt: string;
  stale?: boolean;
  unverifiedExecution?: boolean;
  round?: number;
  dismissedDefectIds?: string[];
  markdownPath?: string;
}

export interface RunState {
  runId: string;
  workspaceRoot: string;
  originalRequest: string;
  attachments?: RunAttachmentRef[];
  flowTier: RunFlowTier;
  triage?: TriageDecision;
  stage: RunStage;
  activeWorker?: string;
  phaseDetail?: string;
  activityLog?: HarnessActivityEntry[];
  agents?: HarnessAgentNode[];
  timeline?: HarnessMilestoneEvent[];
  specHash?: string;
  spec?: RunSpec;
  milestones: MilestoneState[];
  tasks: TaskRuntimeState[];
  reviewRound: number;
  maxReviewRounds: number;
  specRound: number;
  evidence: AcceptanceEvidence[];
  qaReport?: QaTestReport;
  qaConversationId?: string;
  qaRoundsCompleted?: number;
  qaReportHistory?: QaTestReport[];
  verifiedFalsePositiveAcs?: Record<
    string,
    { targetFile: string; targetHash?: string; reason: string; verificationEvidence: string }
  >;
  escalations: EscalationItem[];
  touchedFiles: string[];
  usage: RunTokenUsage;
  acceptanceSummary?: string;
  acceptanceIntentCheck?: string;
  finalReport?: RunFinalReport;
  lastError?: string;
  pausedUntil?: string;
  activeElapsedMs?: number;
  activeSegmentStartedAt?: number;
  autoContinueAttempts?: number;
  createdAt: string;
  updatedAt: string;
}

export interface OrchestratorDashboardSnapshot {
  activeRun: RunState | null;
  recentRuns: Array<{ runId: string; originalRequest: string; stage: RunStage; updatedAt: string }>;
  governor: GovernorDecision | null;
  fingerprint: ProjectFingerprint | null;
  skillHealth: SkillHealthSignal[];
  stopPendingRollbackFiles: string[];
  leadModel?: string;
  workerModel?: string;
}
