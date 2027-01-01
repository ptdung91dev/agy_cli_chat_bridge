import fs from "node:fs";
import path from "node:path";
import { killProcessTree, killProcessTreeSync } from "../acp/processTree.js";
import type { UiLocale } from "../shared/i18n.js";
import { buildDebugLogMarkdown, buildRunFinalReport, formatQaReportMarkdown, formatRunReportMarkdown } from "../shared/runReport.js";
import type { ContextTag, ImageAttachmentInput } from "../shared/types.js";
import {
  ensureHarnessHookInstalled,
  HARNESS_RUN_DIR_NAME,
  readJsonSafe,
  writeJsonAtomic,
} from "./hookManager.js";
import { GlobalBuildMutex, LeaseManager } from "./leaseManager.js";
import {
  captureWorkspaceManifest,
  diffManifests,
  rollbackTask,
  type WorkspaceManifest,
} from "./snapshotManager.js";
import {
  classifyFlowTier,
  parseStandaloneNodeEval,
  shouldAutoEscalateFromActualDiff,
} from "./specValidator.js";
import type {
  EscalationItem,
  HarnessActivityEntry,
  HarnessAgentNode,
  HarnessMilestoneEvent,
  QaTestReport,
  RunStage,
  RunState,
  TaskDag,
  TaskRuntimeState,
} from "./types.js";
import { WorkerRunner } from "./workerRunner.js";
import {
  attachAgentPid as attachAgentPidImpl,
  canAutoContinueState as canAutoContinueStateImpl,
  checkCircuitBreakers as checkCircuitBreakersImpl,
  createWorkerEventHandler as createWorkerEventHandlerImpl,
  failRunFromTask as failRunFromTaskImpl,
  finalizeStoppedOrFailedIfActive as finalizeStoppedOrFailedIfActiveImpl,
  finishAgent as finishAgentImpl,
  flushActiveElapsed as flushActiveElapsedImpl,
  flushAgentActiveElapsed as flushAgentActiveElapsedImpl,
  hydrateLatestUnfinishedRun as hydrateLatestUnfinishedRunImpl,
  isSchedulerTurboMode,
  listRecentRunsFromDisk,
  markPriorFailedNodesRecovered as markPriorFailedNodesRecoveredImpl,
  reconcileStateForContinue as reconcileStateForContinueImpl,
  recordActivity as recordActivityImpl,
  recordAgentError as recordAgentErrorImpl,
  recordMilestone as recordMilestoneImpl,
  recoverUnflushedActiveElapsed as recoverUnflushedActiveElapsedImpl,
  registerScheduledDag as registerScheduledDagImpl,
  upsertAgent as upsertAgentImpl,
  type AgentUpsertInfo,
  type SchedulerContext,
} from "./scheduler/agentState.js";
import {
  formatRunAttachmentsBlock,
  materializeRunAttachments,
} from "./scheduler/attachments.js";
import {
  TERMINAL_OR_PAUSED_STAGES,
  resolveQaStrategy,
  shouldRunQaTester,
  type DagSchedulerCallbacks,
  type DagSchedulerOptions,
} from "./scheduler/schemas.js";
import {
  getAcceptanceCommandBlockReason,
  isGitStatusOnlyPreExistingDirty,
  runAcceptanceChecks as runAcceptanceChecksImpl,
  runShellCheck,
  splitShellCheckCommands,
} from "./scheduler/shellRunner.js";
import {
  runPlanStage as runPlanStageImpl,
  runSpecStage as runSpecStageImpl,
  runTriageStage as runTriageStageImpl,
} from "./scheduler/specAndPlanStages.js";
import {
  buildActiveRulesBlock,
  buildCraftsmanshipRulesBlock,
  buildLanguageRuleBlock,
  escSchedulerCopy,
  formatQaReportSummaryForPrompt as formatQaReportSummaryForPromptImpl,
  getSchedulerLocale,
  persistFinalReportFile,
  writeDebugLogFile,
  writeSharedBriefingFile,
} from "./scheduler/stagePrompts.js";
import {
  runFinalAcceptanceStage as runFinalAcceptanceStageImpl,
  runQaTesterStage as runQaTesterStageImpl,
  runReviewStage as runReviewStageImpl,
} from "./scheduler/verifyAndReviewStages.js";
import {
  executeSingleTask as executeSingleTaskImpl,
  getApprovedEscalationTargets as getApprovedEscalationTargetsImpl,
  runWavesStage as runWavesStageImpl,
} from "./scheduler/waveExecution.js";

export {
  buildDebugLogMarkdown,
  buildRunFinalReport,
  formatQaReportMarkdown,
  formatRunAttachmentsBlock,
  formatRunReportMarkdown,
  getAcceptanceCommandBlockReason,
  isGitStatusOnlyPreExistingDirty,
  materializeRunAttachments,
  parseStandaloneNodeEval,
  resolveQaStrategy,
  runShellCheck,
  shouldRunQaTester,
  splitShellCheckCommands,
  type DagSchedulerCallbacks,
  type DagSchedulerOptions,
};

/**
 * Deterministic G0 -> G9 Orchestrator Scheduler (v2.1).
 * Persists all state atomically to `.agy-run/<runId>/state.json` so long-running tasks
 * survive reloads, crashes, and quota pauses.
 */
export class DagScheduler {
  private readonly runner = new WorkerRunner();
  private readonly leaseManager: LeaseManager;
  private readonly buildMutex = new GlobalBuildMutex();
  private activeState: RunState | null = null;
  private stopRequested = false;
  private isDriving = false;
  private drivingPromise: Promise<RunState> | null = null;
  private driveGeneration = 0;
  private lastProgressEmitAt = 0;
  private readonly maxRunDurationMs = 120 * 60 * 1000;
  private readonly maxRunTokens = 5_000_000;
  private activeSegmentStartedAt: number | null = null;
  private sessionBaselineActiveMs = 0;
  private sessionBaselineTokens = 0;
  private activeCheckPids = new Set<number>();
  private activeWaveBeforeManifest: { runId: string; manifest: WorkspaceManifest } | null = null;
  private manuallyStoppedTasks = new Set<string>();
  private siblingCancelledTasks = new Set<string>();
  private readonly ctx: SchedulerContext;

  constructor(private readonly options: DagSchedulerOptions) {
    this.leaseManager = new LeaseManager(options.workspaceRoot);
    const self = this;
    this.ctx = {
      get options() { return self.options; },
      get runner() { return self.runner; },
      get leaseManager() { return self.leaseManager; },
      get buildMutex() { return self.buildMutex; },
      get maxRunDurationMs() { return self.maxRunDurationMs; },
      get maxRunTokens() { return self.maxRunTokens; },
      get activeCheckPids() { return self.activeCheckPids; },
      get manuallyStoppedTasks() { return self.manuallyStoppedTasks; },
      get siblingCancelledTasks() { return self.siblingCancelledTasks; },
      get activeState() { return self.activeState; },
      set activeState(v) { self.activeState = v; },
      get stopRequested() { return self.stopRequested; },
      set stopRequested(v) { self.stopRequested = v; },
      get isDriving() { return self.isDriving; },
      set isDriving(v) { self.isDriving = v; },
      get lastProgressEmitAt() { return self.lastProgressEmitAt; },
      set lastProgressEmitAt(v) { self.lastProgressEmitAt = v; },
      get activeSegmentStartedAt() { return self.activeSegmentStartedAt; },
      set activeSegmentStartedAt(v) { self.activeSegmentStartedAt = v; },
      get sessionBaselineActiveMs() { return self.sessionBaselineActiveMs; },
      set sessionBaselineActiveMs(v) { self.sessionBaselineActiveMs = v; },
      get sessionBaselineTokens() { return self.sessionBaselineTokens; },
      set sessionBaselineTokens(v) { self.sessionBaselineTokens = v; },
      get activeWaveBeforeManifest() { return self.activeWaveBeforeManifest; },
      set activeWaveBeforeManifest(v) { self.activeWaveBeforeManifest = v; },
      getRunDir: (runId) => self.getRunDir(runId),
      getStatePath: (runId) => self.getStatePath(runId),
      getStopFilePath: (runId) => self.getStopFilePath(runId),
      getBriefingPath: (runId) => self.getBriefingPath(runId),
      isStopped: (runId) => self.isStopped(runId),
      isTurboMode: () => self.isTurboMode(),
      locale: () => self.locale(),
      escCopy: (en, vi, ja) => self.escCopy(en, vi, ja),
      activeRulesBlock: () => self.activeRulesBlock(),
      languageRuleBlock: () => self.languageRuleBlock(),
      craftsmanshipRulesBlock: () => self.craftsmanshipRulesBlock(),
      saveState: (state) => self.saveState(state),
      setStage: (state, stage) => self.setStage(state, stage),
      appendLedger: (runId, line) => self.appendLedger(runId, line),
      addUsage: (state, u, model) => self.addUsage(state, u, model),
      handleQuotaExceededNotice: (rawError) => self.handleQuotaExceededNotice(rawError),
      writeSharedBriefing: (state) => self.writeSharedBriefing(state),
      registerScheduledDag: (state, dag, waves) => self.registerScheduledDag(state, dag, waves),
      recordMilestone: (state, kind, summary) => self.recordMilestone(state, kind, summary),
      upsertAgent: (state, info) => self.upsertAgent(state, info),
      recordAgentError: (state, id, message) => self.recordAgentError(state, id, message),
      markPriorFailedNodesRecovered: (state, beforeWaveIndex) => self.markPriorFailedNodesRecovered(state, beforeWaveIndex),
      finishAgent: (state, id, status, tokens, currentActivity) => self.finishAgent(state, id, status, tokens, currentActivity),
      failRunFromTask: (state, tState, message, tokens, taskStatus) => self.failRunFromTask(state, tState, message, tokens, taskStatus),
      attachAgentPid: (state, id, pid) => self.attachAgentPid(state, id, pid),
      recordActivity: (state, taskId, kind, summary, status, forceEmit) => self.recordActivity(state, taskId, kind, summary, status, forceEmit),
      createWorkerEventHandler: (state, taskId) => self.createWorkerEventHandler(state, taskId),
      formatQaReportSummaryForPrompt: (qa) => self.formatQaReportSummaryForPrompt(qa),
      getApprovedEscalationTargets: (state, taskId) => self.getApprovedEscalationTargets(state, taskId),
      executeSingleTask: (state, tState, activeWaveOwnedPaths, defaultWorkerModel, workspaceWide, initialBeforeManifest) =>
        self.executeSingleTask(state, tState, activeWaveOwnedPaths, defaultWorkerModel, workspaceWide, initialBeforeManifest),
      runAcceptanceChecks: (state, recentlyChangedFiles) => self.runAcceptanceChecks(state, recentlyChangedFiles),
    };
  }

  private isTurboMode(): boolean { return isSchedulerTurboMode(this.options); }
  private flushActiveElapsed(state: RunState, keepRunning: boolean): void { flushActiveElapsedImpl(this.ctx, state, keepRunning); }
  private flushAgentActiveElapsed(node: HarnessAgentNode, endIso: string): void { flushAgentActiveElapsedImpl(node, endIso); }
  private recoverUnflushedActiveElapsed(state: RunState): void { recoverUnflushedActiveElapsedImpl(state); }
  private locale(): UiLocale { return getSchedulerLocale(this.options); }
  private escCopy(en: string, vi: string, ja: string): string { return escSchedulerCopy(this.options, en, vi, ja); }
  private activeRulesBlock(): string { return buildActiveRulesBlock(this.options); }
  private languageRuleBlock(): string { return buildLanguageRuleBlock(this.options); }
  private craftsmanshipRulesBlock(): string { return buildCraftsmanshipRulesBlock(); }
  private recordMilestone(state: RunState, kind: HarnessMilestoneEvent["kind"], summary: string): void { recordMilestoneImpl(state, kind, summary); }
  private upsertAgent(state: RunState, info: AgentUpsertInfo): HarnessAgentNode { return upsertAgentImpl(state, info); }
  private recordAgentError(state: RunState, id: string, message: string): void { recordAgentErrorImpl(state, id, message); }
  private markPriorFailedNodesRecovered(state: RunState, beforeWaveIndex?: number): void { markPriorFailedNodesRecoveredImpl(state, beforeWaveIndex); }
  private canAutoContinueState(state: RunState): boolean { return canAutoContinueStateImpl(this.ctx, state); }
  private finishAgent(state: RunState, id: string, status: HarnessAgentNode["status"], tokens?: number, currentActivity?: string): void { finishAgentImpl(state, id, status, tokens, currentActivity); }
  private failRunFromTask(state: RunState, tState: TaskRuntimeState, message: string, tokens?: number, taskStatus?: TaskRuntimeState["status"]): false { return failRunFromTaskImpl(this.ctx, state, tState, message, tokens, taskStatus); }
  private finalizeStoppedOrFailedIfActive(state: RunState): void { finalizeStoppedOrFailedIfActiveImpl(this.ctx, state); }
  private attachAgentPid(state: RunState, id: string, pid: number): void { attachAgentPidImpl(this.ctx, state, id, pid); }
  private recordActivity(state: RunState, taskId: string, kind: HarnessActivityEntry["kind"], summary: string, status?: HarnessActivityEntry["status"], forceEmit: boolean = false): void { recordActivityImpl(this.ctx, state, taskId, kind, summary, status, forceEmit); }
  private createWorkerEventHandler(state: RunState, taskId: string): (ev: Record<string, unknown>) => void { return createWorkerEventHandlerImpl(this.ctx, state, taskId); }
  private checkCircuitBreakers(state: RunState): boolean { return checkCircuitBreakersImpl(this.ctx, state); }
  private formatQaReportSummaryForPrompt(qa?: QaTestReport): string { return formatQaReportSummaryForPromptImpl(qa); }
  private getApprovedEscalationTargets(state: RunState, taskId: string): { resolvedEscs: EscalationItem[]; paths: string[]; cmds: string[] } { return getApprovedEscalationTargetsImpl(this.ctx, state, taskId); }

  private runTriageStage(state: RunState, leadModel: string): Promise<boolean> { return runTriageStageImpl(this.ctx, state, leadModel); }
  private runSpecStage(state: RunState, workerModel: string, reviewerModel: string): Promise<boolean> { return runSpecStageImpl(this.ctx, state, workerModel, reviewerModel); }
  private runPlanStage(state: RunState, plannerModel: string): Promise<boolean> { return runPlanStageImpl(this.ctx, state, plannerModel); }
  private runWavesStage(state: RunState, defaultWorkerModel: string): Promise<boolean> { return runWavesStageImpl(this.ctx, state, defaultWorkerModel); }
  private executeSingleTask(
    state: RunState,
    tState: TaskRuntimeState,
    activeWaveOwnedPaths: string[],
    defaultWorkerModel: string,
    workspaceWide: boolean = false,
    initialBeforeManifest?: WorkspaceManifest
  ): Promise<boolean> {
    return executeSingleTaskImpl(this.ctx, state, tState, activeWaveOwnedPaths, defaultWorkerModel, workspaceWide, initialBeforeManifest);
  }
  private runAcceptanceChecks(state: RunState, recentlyChangedFiles?: string[]): Promise<void> { return runAcceptanceChecksImpl(this.ctx, state, recentlyChangedFiles); }
  private runQaTesterStage(state: RunState, workerModel: string, reviewerModel?: string): Promise<boolean> { return runQaTesterStageImpl(this.ctx, state, workerModel, reviewerModel); }
  private runReviewStage(state: RunState, workerModel: string, reviewerModel: string): Promise<boolean> { return runReviewStageImpl(this.ctx, state, workerModel, reviewerModel); }
  private runFinalAcceptanceStage(state: RunState, reviewerModel: string): Promise<boolean> { return runFinalAcceptanceStageImpl(this.ctx, state, reviewerModel); }

  getActiveWorkers(runId?: string): Array<{ runId: string; taskId: string; pid: number }> {
    return this.runner.getActiveWorkers(runId);
  }

  async stopSingleWorker(runId: string, taskId: string): Promise<boolean> {
    const key = `${runId}::${taskId}`;
    this.manuallyStoppedTasks.add(key);
    const killed = await this.runner.killSingleTask(runId, taskId);
    if (!killed) {
      this.manuallyStoppedTasks.delete(key);
    }
    const state =
      this.activeState?.runId === runId
        ? this.activeState
        : readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (state) {
      const node = state.agents?.find((a) => a.id === taskId);
      if (killed || node?.status === "running") {
        this.finishAgent(state, taskId, "stopped", undefined, this.escCopy("Stopped by user", "Đã dừng", "停止済"));
        this.recordMilestone(state, "warn", this.escCopy(`Stopped worker '${taskId}'.`, `Đã dừng worker '${taskId}'.`, `ワーカー '${taskId}' を停止しました。`));
        this.saveState(state);
      }
    }
    return killed;
  }

  getRunDir(runId: string): string {
    return path.join(this.options.workspaceRoot, HARNESS_RUN_DIR_NAME, runId);
  }

  getStatePath(runId: string): string {
    return path.join(this.getRunDir(runId), "state.json");
  }

  getStopFilePath(runId: string): string {
    return path.join(this.getRunDir(runId), "STOP");
  }

  getActiveState(): RunState | null {
    return this.activeState;
  }

  /** Load a saved run read-only for inspection in the Org-Flow UI (never starts execution). */
  loadRunForView(runId: string): RunState | null {
    if (this.isDriving) return this.activeState;
    const state = readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (!state) return null;
    this.activeState = state;
    return state;
  }

  /** Clear the currently inspected idle/finished run so the UI returns to Recent Runs. */
  clearActiveRunView(): void {
    if (this.isDriving) return;
    this.activeState = null;
  }

  /** Update Lead (planner/reviewer/acceptor) and Worker (BA/dev/fix) models dynamically. */
  setModels(models: { leadModel?: string; workerModel?: string }): void {
    if (models.leadModel?.trim()) {
      this.options.reviewerModel = models.leadModel.trim();
    }
    if (models.workerModel?.trim()) {
      this.options.workerModel = models.workerModel.trim();
    }
  }

  /** Update CLI path and worker concurrency limit dynamically before starting/resuming runs. */
  updateConfig(cfg: { configuredCliPath?: string; maxParallelWorkers?: number }): void {
    if (cfg.configuredCliPath !== undefined) {
      this.options.configuredCliPath = cfg.configuredCliPath;
    }
    if (typeof cfg.maxParallelWorkers === "number" && Number.isFinite(cfg.maxParallelWorkers)) {
      this.options.maxParallelWorkers = Math.max(1, Math.floor(cfg.maxParallelWorkers));
    }
  }

  isRunDriving(): boolean {
    return this.isDriving;
  }

  hydrateLatestUnfinishedRun(): RunState | null {
    return hydrateLatestUnfinishedRunImpl(this.ctx);
  }

  reconcileStateForContinue(state: RunState): { completedCount: number; requeuedIds: string[] } {
    return reconcileStateForContinueImpl(this.ctx, state);
  }

  getActiveLeasedPaths(): Array<{ taskId: string; paths: string[] }> {
    return this.leaseManager.getActiveLeases().map((l) => ({
      taskId: l.taskId,
      paths: l.ownedPaths,
    }));
  }

  dispose(): void {
    this.stopRequested = true;
    for (const pid of this.activeCheckPids) {
      killProcessTreeSync(pid);
    }
    this.activeCheckPids.clear();
    this.runner.dispose();
    if (this.activeState) {
      this.leaseManager.releaseAllForRun(this.activeState.runId);
    }
  }

  private saveState(state: RunState): void {
    const nowMs = Date.now();
    if (
      this.isDriving &&
      this.activeState?.runId === state.runId &&
      this.activeSegmentStartedAt !== null
    ) {
      state.activeElapsedMs =
        (state.activeElapsedMs ?? 0) + Math.max(0, nowMs - this.activeSegmentStartedAt);
      this.activeSegmentStartedAt = nowMs;
      state.activeSegmentStartedAt = nowMs;
    }
    state.updatedAt = new Date(nowMs).toISOString();
    this.activeState = state;
    writeJsonAtomic(this.getStatePath(state.runId), state);
    this.options.callbacks?.onStateChanged?.(state);
  }

  private appendLedger(runId: string, line: string): void {
    const ledgerPath = path.join(this.getRunDir(runId), "ledger.md");
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
    fs.appendFileSync(ledgerPath, `- [${new Date().toISOString()}] ${line}\n`, "utf8");
  }

  private addUsage(
    state: RunState,
    u: { inputTokens: number; outputTokens: number; cachedReadTokens: number; thoughtTokens: number; totalTokens: number },
    model?: string
  ): void {
    state.usage.inputTokens += u.inputTokens;
    state.usage.outputTokens += u.outputTokens;
    state.usage.cachedReadTokens += u.cachedReadTokens;
    state.usage.thoughtTokens += u.thoughtTokens;
    state.usage.totalTokens += u.totalTokens;
    this.options.callbacks?.onUsageRecorded?.(u, model);
    const sessionTokens = state.usage.totalTokens - this.sessionBaselineTokens;
    if (!this.isTurboMode() && sessionTokens > this.maxRunTokens && !this.stopRequested) {
      this.checkCircuitBreakers(state);
    }
  }

  private handleQuotaExceededNotice(rawError?: string): string {
    const msg = this.escCopy("Paused due to quota limit.", "Tạm dừng do hết hạn mức.", "クォータ上限のため一時停止しました。");
    this.options.callbacks?.onQuotaError?.(rawError?.trim() || msg);
    return msg;
  }

  private setStage(state: RunState, stage: RunStage): void {
    state.stage = stage;
    if (TERMINAL_OR_PAUSED_STAGES.has(stage) && this.activeSegmentStartedAt !== null) {
      this.flushActiveElapsed(state, false);
    }
    this.saveState(state);
  }

  private isStopped(runId: string): boolean {
    return this.stopRequested || fs.existsSync(this.getStopFilePath(runId));
  }

  /** Create a new run and drive G0 -> G9 automatically. */
  async startNewRun(
    originalRequest: string,
    images?: ImageAttachmentInput[],
    tags?: ContextTag[]
  ): Promise<RunState> {
    if (this.isDriving) {
      throw new Error(
        this.escCopy(
          "Another run is currently executing. Wait or stop it before starting a new run.",
          "Đang có lượt chạy khác hoạt động. Hãy dừng trước khi tạo lượt mới.",
          "別の実行が進行中です。停止してから新規実行を開始してください。"
        )
      );
    }
    this.stopRequested = false;
    this.manuallyStoppedTasks.clear();
    this.siblingCancelledTasks.clear();
    const runId = `run-${Date.now()}`;
    const runDir = this.getRunDir(runId);
    fs.mkdirSync(runDir, { recursive: true });
    const attachments = materializeRunAttachments(runDir, images, tags);
    const trimmedRequest = originalRequest.trim();
    const effectiveRequest =
      trimmedRequest ||
      (attachments.length > 0
        ? this.escCopy(
            "Analyze and address the attached image(s)/file(s).",
            "Phân tích và xử lý các ảnh/tệp đính kèm.",
            "添付された画像・ファイルを確認して対応してください。"
          )
        : "");
    if (!effectiveRequest) {
      fs.rmSync(runDir, { recursive: true, force: true });
      throw new Error(
        this.escCopy(
          "Please enter a request or attach a valid image/file.",
          "Vui lòng nhập yêu cầu hoặc đính kèm ảnh/tệp hợp lệ.",
          "依頼内容を入力するか、有効な画像・ファイルを添付してください。"
        )
      );
    }
    const now = new Date().toISOString();
    const state: RunState = {
      runId,
      workspaceRoot: this.options.workspaceRoot,
      originalRequest: effectiveRequest,
      ...(attachments.length > 0 ? { attachments } : {}),
      flowTier: classifyFlowTier(effectiveRequest),
      stage: "G0_INTAKE",
      activeWorker: "coordinator",
      phaseDetail: "Initializing run...",
      activityLog: [
        {
          ts: now,
          taskId: "coordinator",
          kind: "info",
          summary: `Run created (${classifyFlowTier(effectiveRequest)})`,
          status: "done",
        },
      ],
      agents: [],
      timeline: [
        {
          ts: now,
          kind: "stage",
          summary: this.escCopy(
            `Started run (${classifyFlowTier(effectiveRequest)})`,
            `Bắt đầu lượt chạy (${classifyFlowTier(effectiveRequest)})`,
            `実行を開始しました (${classifyFlowTier(effectiveRequest)})`
          ),
        },
      ],
      milestones: [],
      tasks: [],
      reviewRound: 0,
      maxReviewRounds: 3,
      specRound: 0,
      evidence: [],
      escalations: [],
      touchedFiles: [],
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cachedReadTokens: 0,
        thoughtTokens: 0,
        totalTokens: 0,
      },
      createdAt: now,
      updatedAt: now,
    };

    this.saveState(state);
    this.appendLedger(runId, `Started run (${state.flowTier}): ${state.originalRequest.slice(0, 120)}`);
    ensureHarnessHookInstalled(this.options.workspaceRoot, this.options.extensionRoot);

    return this.driveRun(state);
  }

  /** Resume an existing run from `.agy-run/<runId>/state.json` after reload/crash/quota pause. */
  async resumeRun(runId: string): Promise<RunState> {
    if (this.isDriving) {
      throw new Error(
        this.escCopy(
          "Another run is currently executing. Wait or stop it before resuming.",
          "Đang có lượt chạy khác hoạt động. Hãy dừng trước khi chạy tiếp.",
          "別の実行が進行中です。停止してから再開してください。"
        )
      );
    }
    const state = readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (!state) {
      throw new Error(`Run '${runId}' state.json was not found.`);
    }
    this.stopRequested = false;
    this.manuallyStoppedTasks.clear();
    this.siblingCancelledTasks.clear();
    this.leaseManager.releaseAllForRun(runId);
    this.recoverUnflushedActiveElapsed(state);
    this.reconcileStateForContinue(state);
    state.autoContinueAttempts = 0;
    this.saveState(state);
    ensureHarnessHookInstalled(this.options.workspaceRoot, this.options.extensionRoot);
    return this.driveRun(state);
  }

  /**
   * 5-step Stop All (REQ-08 / AC-08):
   * 1. Write STOP flag file (blocks PreInvocation & PreToolUse immediately)
   * 2. Kill all active worker process trees
   * 3. Release all leases for the run
   * 4. Mark state STOPPED and return list of touched files for user Keep/Rollback choice
   */
  async stopAll(runId?: string): Promise<{ stoppedRunId: string | null; touchedFiles: string[] }> {
    this.stopRequested = true;
    const targetRunId = runId || this.activeState?.runId || null;
    if (!targetRunId) {
      return { stoppedRunId: null, touchedFiles: [] };
    }
    fs.mkdirSync(this.getRunDir(targetRunId), { recursive: true });
    fs.writeFileSync(this.getStopFilePath(targetRunId), new Date().toISOString(), "utf8");

    await this.runner.killAllForRun(targetRunId);
    const checkKills = Array.from(this.activeCheckPids).map((pid) => killProcessTree(pid));
    this.activeCheckPids.clear();
    if (checkKills.length > 0) {
      await Promise.all(checkKills);
    }
    if (this.drivingPromise) {
      await Promise.race([
        this.drivingPromise.catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, 3000)),
      ]);
    }
    this.manuallyStoppedTasks.clear();
    this.siblingCancelledTasks.clear();
    this.leaseManager.releaseAllForRun(targetRunId);

    const state =
      this.activeState?.runId === targetRunId
        ? this.activeState
        : readJsonSafe<RunState | null>(this.getStatePath(targetRunId), null);
    let touched: string[] = [];
    if (state) {
      for (const t of state.tasks) {
        if (t.status === "running") {
          t.status = "blocked";
          t.lastError = "Stopped by user (Stop All).";
        }
      }
      const stopNowIso = new Date().toISOString();
      for (const a of state.agents || []) {
        if (a.status === "running") {
          this.flushAgentActiveElapsed(a, stopNowIso);
          a.status = "stopped";
          a.pid = undefined;
          a.finishedAt = stopNowIso;
        }
      }
      const touchedSet = new Set<string>(state.touchedFiles);
      for (const t of state.tasks) {
        for (const f of t.changedFiles || []) {
          if (f) touchedSet.add(f);
        }
      }
      if (this.activeWaveBeforeManifest?.runId === targetRunId) {
        const currentManifest = captureWorkspaceManifest(this.options.workspaceRoot);
        for (const f of diffManifests(this.activeWaveBeforeManifest.manifest, currentManifest)) {
          touchedSet.add(f);
        }
      }
      touched = Array.from(touchedSet);
      state.touchedFiles = touched;
      state.stage = "STOPPED";
      if (this.activeState?.runId === targetRunId) {
        this.flushActiveElapsed(state, false);
      } else {
        this.recoverUnflushedActiveElapsed(state);
      }
      state.activeWorker = undefined;
      state.phaseDetail = this.escCopy("Stopped by user.", "Đã dừng theo yêu cầu.", "ユーザーにより停止されました。");
      this.recordMilestone(state, "warn", state.phaseDetail);
      this.recordActivity(state, "coordinator", "info", state.phaseDetail, "done", true);
      state.activeWorker = undefined;
      this.saveState(state);
      this.appendLedger(targetRunId, `STOP ALL triggered. Touched files: ${touched.length}`);
    }
    return { stoppedRunId: targetRunId, touchedFiles: touched };
  }

  abortRun(runId: string): RunState | null {
    const isActiveRun = this.activeState?.runId === runId;
    if (isActiveRun) {
      this.stopRequested = true;
      for (const pid of this.activeCheckPids) {
        killProcessTreeSync(pid);
      }
      this.activeCheckPids.clear();
    }
    try {
      fs.mkdirSync(this.getRunDir(runId), { recursive: true });
      fs.writeFileSync(this.getStopFilePath(runId), new Date().toISOString(), "utf8");
    } catch {
      // ignore if run dir cannot be written
    }
    void this.runner.killAllForRun(runId);
    this.leaseManager.releaseAllForRun(runId);
    const state = isActiveRun
      ? this.activeState
      : readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (!state) return null;
    for (const t of state.tasks) {
      if (t.status === "running") {
        t.status = "blocked";
        t.lastError = "Aborted by user.";
        t.finishedAt = new Date().toISOString();
      }
    }
    const abortNowIso = new Date().toISOString();
    for (const a of state.agents || []) {
      if (a.status === "running") {
        this.flushAgentActiveElapsed(a, abortNowIso);
        a.status = "stopped";
        a.pid = undefined;
        a.finishedAt = abortNowIso;
      }
    }
    state.stage = "STOPPED";
    if (isActiveRun) {
      this.flushActiveElapsed(state, false);
    } else {
      this.recoverUnflushedActiveElapsed(state);
    }
    state.activeWorker = undefined;
    state.phaseDetail = this.escCopy("Aborted by user.", "Đã hủy theo yêu cầu.", "ユーザーにより中止されました。");
    this.recordMilestone(state, "warn", state.phaseDetail);
    this.recordActivity(state, "coordinator", "info", state.phaseDetail, "done", true);
    state.activeWorker = undefined;
    this.saveState(state);
    this.appendLedger(runId, "Run aborted by user.");
    return state;
  }

  rollbackRunTasks(runId: string): { restored: string[]; deleted: string[] } {
    if (this.isDriving) return { restored: [], deleted: [] };
    const state = readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (!state) return { restored: [], deleted: [] };
    const restored = new Set<string>();
    const deleted = new Set<string>();
    const userDirty = this.options.callbacks?.getUserDirtyPaths?.();
    for (const t of [...state.tasks].reverse()) {
      const r = rollbackTask(this.options.workspaceRoot, runId, t.task.id, userDirty);
      r.restored.forEach((f) => restored.add(f));
      r.deleted.forEach((f) => deleted.add(f));
      t.status = "rolled_back";
    }
    state.touchedFiles = [];
    this.saveState(state);
    this.appendLedger(runId, `Rolled back run files (restored=${restored.size}, deleted=${deleted.size}).`);
    return { restored: Array.from(restored), deleted: Array.from(deleted) };
  }

  resolveEscalation(runId: string, escalationId: string, resolution: string): RunState {
    const state =
      this.activeState?.runId === runId
        ? this.activeState
        : readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (!state) throw new Error(`Run '${runId}' was not found.`);
    const item = state.escalations.find((e) => e.id === escalationId);
    if (item) {
      item.resolved = true;
      item.resolution = resolution;
    }
    this.saveState(state);
    this.appendLedger(runId, `Escalation '${escalationId}' resolved by user: ${resolution}`);
    return state;
  }

  listRecentRuns(limit: number = 10): Array<{ runId: string; originalRequest: string; stage: RunStage; updatedAt: string }> {
    return listRecentRunsFromDisk(this.options.workspaceRoot, limit);
  }

  private async driveRun(state: RunState): Promise<RunState> {
    const workerModel = this.options.workerModel || "gemini-helium-high";
    const reviewerModel = this.options.reviewerModel || "gemini-4-neon-medium";
    const gen = ++this.driveGeneration;
    this.isDriving = true;
    this.recoverUnflushedActiveElapsed(state);
    this.sessionBaselineActiveMs = state.activeElapsedMs ?? 0;
    this.sessionBaselineTokens = state.usage.totalTokens;
    this.activeSegmentStartedAt = Date.now();
    state.activeSegmentStartedAt = this.activeSegmentStartedAt;

    const task = (async (): Promise<RunState> => {
      try {
        let prevAutoContinueErr = "";
        const maxAuto = this.isTurboMode() ? 4 : 2;
        for (let attempt = 0; attempt <= maxAuto; attempt++) {
          let stoppedMidway = false;

          // G0: AI Triage (classifies request category & strategy using real project context;
          // falls back safely to category="unknown", strategy="standard_flow" on any error)
          if (!stoppedMidway && !state.triage && !state.specHash && state.tasks.length === 0) {
            if (!this.checkCircuitBreakers(state)) return state;
            const ok = await this.runTriageStage(state, reviewerModel);
            if (!ok) stoppedMidway = true;
          }
          if (!stoppedMidway && !this.checkCircuitBreakers(state)) return state;

          // G1: Grounded Research & Executable Spec (Step 0)
          if (!stoppedMidway && (!state.specHash || !state.spec)) {
            if (!this.checkCircuitBreakers(state)) return state;
            this.setStage(state, "G1_SPEC");
            const ok = await this.runSpecStage(state, workerModel, reviewerModel);
            if (!ok) stoppedMidway = true;
          }
          if (!stoppedMidway && !this.checkCircuitBreakers(state)) return state;

          // G2: Stack Skill Bootstrap / Refresh
          if (!stoppedMidway) {
            this.markPriorFailedNodesRecovered(state, 10);
            this.setStage(state, "G2_SKILLS");
            await this.options.callbacks?.onBeforeSkillsStage?.(state);
            if (this.isStopped(state.runId)) return state;
            if (!this.checkCircuitBreakers(state)) return state;
          }

          // G3: Plan -> DAG
          if (!stoppedMidway && state.tasks.length === 0) {
            this.setStage(state, "G3_PLAN");
            const ok = await this.runPlanStage(state, reviewerModel);
            if (!ok) stoppedMidway = true;
          }
          if (!stoppedMidway && !this.checkCircuitBreakers(state)) return state;

          // Stale-evidence recovery: when resuming with pending fix-* tasks, re-run the 0-token machine
          // checks first. If they now pass, retire the obsolete fix tasks.
          if (
            !stoppedMidway &&
            state.tasks.some((t) => t.task.role === "fix" && t.status === "pending") &&
            state.evidence.some((e) => !e.passed)
          ) {
            await this.runAcceptanceChecks(state);
            if (this.isStopped(state.runId)) return state;
            if (!state.evidence.some((e) => !e.passed)) {
              for (const t of state.tasks) {
                if (t.task.role === "fix" && t.status === "pending") {
                  t.status = "completed";
                  t.lastError = undefined;
                  const ag = state.agents?.find((a) => a.id === t.task.id);
                  if (ag) {
                    this.finishAgent(
                      state,
                      t.task.id,
                      "completed",
                      0,
                      this.escCopy("Checks now pass", "Kiểm tra đã đạt", "検証は合格済み")
                    );
                  }
                }
              }
              this.appendLedger(
                state.runId,
                "Pending fix task(s) retired: re-run machine checks all pass (stale failing evidence was a false negative)."
              );
              this.saveState(state);
            }
          }

          // G4 + G5: Execute waves with Lease + Snapshot + 2-tier audit
          if (!stoppedMidway) {
            this.markPriorFailedNodesRecovered(state, 20);
            this.setStage(state, "G5_EXECUTE");
            const execOk = await this.runWavesStage(state, workerModel);
            if (!execOk) stoppedMidway = true;
          }
          if (!stoppedMidway && !this.checkCircuitBreakers(state)) return state;

          // Real-diff 0-token safety net: auto-escalate fast-path runs to standard_flow when warranted.
          if (!stoppedMidway && state.triage) {
            const esc = shouldAutoEscalateFromActualDiff(state.triage, state.touchedFiles);
            if (esc.escalate) {
              state.triage.autoEscalated = true;
              state.triage.autoEscalateReason = esc.reason;
              state.triage.strategy = "standard_flow";
              state.triage.tier = "medium";
              state.flowTier = "medium";
              state.maxReviewRounds = Math.max(state.maxReviewRounds, 2);
              const escMsg = this.escCopy(
                `Auto-escalated to standard_flow: ${esc.reason}`,
                `Tự động nâng lên quy trình chuẩn: ${esc.reason}`,
                `標準フローへ自動昇格しました: ${esc.reason}`
              );
              this.recordMilestone(state, "warn", escMsg);
              this.recordActivity(state, "coordinator", "info", escMsg, "done", true);
              this.appendLedger(state.runId, `Triage auto-escalated from actual diff: ${esc.reason}`);
              this.saveState(state);
            }
          }

          // G6: Integration Verification Barrier
          if (!stoppedMidway) {
            this.markPriorFailedNodesRecovered(state, 80);
            this.setStage(state, "G6_INTEGRATE");
            await this.runAcceptanceChecks(state);
            if (this.isStopped(state.runId)) return state;
            const qaOk = await this.runQaTesterStage(state, workerModel, reviewerModel);
            if (!qaOk) stoppedMidway = true;
            if (this.isStopped(state.runId)) return state;
          }

          // G7: Convergent Multi-Lens Code Review
          if (!stoppedMidway) {
            if (!this.checkCircuitBreakers(state)) return state;
            this.setStage(state, "G7_REVIEW");
            const revOk = await this.runReviewStage(state, workerModel, reviewerModel);
            if (!revOk) stoppedMidway = true;
          }
          if (!stoppedMidway && !this.checkCircuitBreakers(state)) return state;

          // G8: 3-Tier Final Acceptance
          if (!stoppedMidway) {
            this.markPriorFailedNodesRecovered(state, 900);
            this.setStage(state, "G8_ACCEPT");
            const accOk = await this.runFinalAcceptanceStage(state, reviewerModel);
            if (!accOk) stoppedMidway = true;
          }

          if (!stoppedMidway) {
            // G9: Retrospective
            this.markPriorFailedNodesRecovered(state);
            this.setStage(state, "G9_RETROSPECT");
            await this.options.callbacks?.onRetrospective?.(state);
            this.setStage(state, "COMPLETED");
            this.persistFinalReport(state);
            this.appendLedger(state.runId, "Run COMPLETED.");
            return state;
          }

          // Auto-continue bounded recoverable stops so users don't have to click Resume manually
          const curErr = String(state.lastError || "").trim();
          if (curErr && prevAutoContinueErr && curErr === prevAutoContinueErr) {
            this.appendLedger(state.runId, `Auto-continue stopped: identical error repeated (${curErr.slice(0, 120)}).`);
            return state;
          }
          if (!this.canAutoContinueState(state) || !this.checkCircuitBreakers(state)) {
            return state;
          }
          prevAutoContinueErr = curErr;
          state.autoContinueAttempts = (state.autoContinueAttempts ?? 0) + 1;
          for (const esc of state.escalations || []) {
            if (!esc.resolved && (esc.kind === "max_rounds" || (this.isTurboMode() && esc.id.startsWith("esc-acc-")))) {
              esc.resolved = true;
              esc.resolution = `Auto-continue (${state.autoContinueAttempts}/${maxAuto})`;
            }
          }
          this.markPriorFailedNodesRecovered(state);
          this.reconcileStateForContinue(state);
          state.lastError = undefined;
          if (this.activeSegmentStartedAt === null) {
            this.activeSegmentStartedAt = Date.now();
            state.activeSegmentStartedAt = this.activeSegmentStartedAt;
          }
          const autoMsg = this.escCopy(
            `Auto-continuing (${state.autoContinueAttempts}/${maxAuto}) after recoverable error...`,
            `Tự động tiếp tục (${state.autoContinueAttempts}/${maxAuto}) sau lỗi có thể khắc phục...`,
            `復旧可能なエラーのため自動続行します (${state.autoContinueAttempts}/${maxAuto})...`
          );
          this.recordMilestone(state, "warn", autoMsg);
          this.recordActivity(state, "coordinator", "info", autoMsg, "active", true);
          this.appendLedger(state.runId, `Auto-continue attempt ${state.autoContinueAttempts}/${maxAuto} triggered.`);
          this.saveState(state);
        }
        return state;
      } catch (err) {
        state.lastError = err instanceof Error ? err.message : String(err);
        this.setStage(state, this.isStopped(state.runId) ? "STOPPED" : "FAILED");
        this.appendLedger(state.runId, `Run failed: ${state.lastError}`);
        return state;
      } finally {
        if (this.driveGeneration === gen) {
          this.activeWaveBeforeManifest = null;
          this.manuallyStoppedTasks.clear();
          this.siblingCancelledTasks.clear();
          void this.runner.killAllForRun(state.runId);
          this.flushActiveElapsed(state, false);
          this.finalizeStoppedOrFailedIfActive(state);
          if (TERMINAL_OR_PAUSED_STAGES.has(state.stage) && (state.stage !== "COMPLETED" || !state.finalReport)) {
            this.persistFinalReport(state);
          }
          this.isDriving = false;
          this.drivingPromise = null;
          this.leaseManager.releaseAllForRun(state.runId);
        }
      }
    })();

    this.drivingPromise = task;
    return task;
  }

  writeDebugLog(state: RunState): string | null {
    return writeDebugLogFile(this.getRunDir(state.runId), this.options, state);
  }

  exportDebugLog(runId: string): string | null {
    if (!runId || !runId.trim()) return null;
    const state =
      this.activeState?.runId === runId
        ? this.activeState
        : readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (!state) return null;
    return this.writeDebugLog(state);
  }

  private persistFinalReport(state: RunState): void {
    persistFinalReportFile(this.getRunDir(state.runId), this.options, state, (s) => this.saveState(s));
  }

  private getBriefingPath(runId: string): string {
    return path.join(this.getRunDir(runId), "briefing.md");
  }

  private writeSharedBriefing(state: RunState): void {
    writeSharedBriefingFile(this.getBriefingPath(state.runId), state);
  }

  private registerScheduledDag(
    state: RunState,
    dag: TaskDag,
    waves: TaskDag["tasks"][]
  ): void {
    registerScheduledDagImpl(this.ctx, state, dag, waves);
  }
}
