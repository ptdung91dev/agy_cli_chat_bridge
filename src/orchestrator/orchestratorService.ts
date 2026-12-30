import { EventEmitter } from "node:events";
import path from "node:path";
import * as vscode from "vscode";
import type { UiLocale } from "../shared/i18n.js";
import type { QuotaTracker } from "../services/quotaTracker.js";
import { DagScheduler } from "./dagScheduler.js";
import { ensureHarnessHookInstalled, writeActivePolicyFile } from "./hookManager.js";
import type { PermissionPolicy } from "../shared/permissionPolicy.js";
import { normalizePermissionPolicy } from "../shared/permissionPolicy.js";
import { fingerprintProject } from "./projectFingerprint.js";
import {
  captureResourceSnapshot,
  evaluateResourceGovernor,
  pruneOldRuns,
} from "./resourceGovernor.js";
import { bootstrapDefaultStackSkills, inspectSkillHealth } from "./skillBootstrap.js";
import type {
  GovernorDecision,
  OrchestratorDashboardSnapshot,
  ProjectFingerprint,
  RunState,
  SkillHealthSignal,
} from "./types.js";

/**
 * Coordinates the Deterministic Orchestrator Harness inside VS Code:
 * wires `DagScheduler`, `ResourceGovernor`, `SkillBootstrap`, user-edit collision watcher,
 * and emits live `state` snapshots for the Webview Dashboard.
 */
export class OrchestratorService extends EventEmitter implements vscode.Disposable {
  private scheduler: DagScheduler | null = null;
  private schedulerWorkspaceRoot: string | null = null;
  private lastGovernor: GovernorDecision | null = null;
  private lastFingerprint: ProjectFingerprint | null = null;
  private lastSkillHealth: SkillHealthSignal[] = [];
  private stopPendingRollbackFiles: string[] = [];
  private userDirtyPaths = new Set<string>();
  private readonly saveWatcher: vscode.Disposable;

  constructor(
    private readonly extensionRoot: string,
    private readonly getWorkspaceRoot: () => string | undefined,
    private readonly quotaTracker: QuotaTracker,
    private readonly getLocale: () => UiLocale = () => "en",
    private readonly getIsTurboMode: () => boolean = () => false
  ) {
    super();
    this.saveWatcher = vscode.workspace.onDidSaveTextDocument((doc) => {
      const root = this.getWorkspaceRoot();
      if (!root || doc.uri.scheme !== "file") return;
      const rel = path.relative(root, doc.uri.fsPath).replace(/\\/g, "/");
      if (rel && !rel.startsWith("..") && !rel.startsWith(".agy-run/")) {
        this.userDirtyPaths.add(rel);
      }
    });
  }

  getPermissionPolicy(): PermissionPolicy {
    const cfg = vscode.workspace.getConfiguration("geminiCliChat");
    return normalizePermissionPolicy({
      allowWorkspaceFiles: cfg.get<boolean>("allowWorkspaceFiles", true),
      allowOutsideWorkspaceFiles: cfg.get<boolean>("allowOutsideWorkspaceFiles", false),
      dbAccessMode: cfg.get<"readonly" | "readwrite">("dbAccessMode", "readonly"),
      doFirstAskLess: cfg.get<boolean>("doFirstAskLess", true),
      turboNoQuestion: this.getIsTurboMode(),
    });
  }

  syncPolicyToWorkspace(): void {
    const root = this.getWorkspaceRoot();
    if (!root) return;
    try {
      writeActivePolicyFile(root, this.getPermissionPolicy());
    } catch {
      // Non-fatal if workspace is read-only
    }
  }

  private getOrCreateScheduler(): DagScheduler | null {
    const root = this.getWorkspaceRoot();
    if (!root) return null;
    if (!this.scheduler || this.schedulerWorkspaceRoot !== root) {
      this.schedulerWorkspaceRoot = root;
      const cfg = vscode.workspace.getConfiguration("geminiCliChat");
      const models = this.getConfiguredModels();
      this.scheduler = new DagScheduler({
        workspaceRoot: root,
        extensionRoot: this.extensionRoot,
        configuredCliPath: cfg.get<string>("cliPath", ""),
        workerModel: models.workerModel,
        reviewerModel: models.leadModel,
        maxParallelWorkers: cfg.get<number>("maxParallelWorkers", 3),
        callbacks: {
          onStateChanged: () => this.emitSnapshot(),
          onProgress: () => this.emitSnapshot(),
          getGovernorDecision: async () => this.refreshGovernor(),
          onBeforeSkillsStage: async () => {
            this.bootstrapSkills();
          },
          onRetrospective: async () => {
            this.refreshSkillHealth();
            pruneOldRuns(root, 10, 500 * 1024 * 1024);
          },
          getUserDirtyPaths: () => new Set(this.userDirtyPaths),
          getLocale: () => this.getLocale(),
          getPermissionPolicy: () => this.getPermissionPolicy(),
          isTurboMode: () => this.getIsTurboMode(),
        },
      });
      this.scheduler.hydrateLatestUnfinishedRun();
    }
    return this.scheduler;
  }

  refreshGovernor(): GovernorDecision {
    const root = this.getWorkspaceRoot();
    const cfg = vscode.workspace.getConfiguration("geminiCliChat");
    const cap = cfg.get<number>("maxParallelWorkers", 3);
    const q = this.quotaTracker.getState().agyQuota;
    const snap = captureResourceSnapshot({
      workspaceRoot: root,
      quota5hPct: q?.geminiFiveHourPct ?? null,
      quotaWeeklyPct: q?.geminiWeeklyPct ?? null,
      quotaResetAt: q?.geminiResetAt,
    });
    this.lastGovernor = evaluateResourceGovernor(snap, cap, 0.5);
    return this.lastGovernor;
  }

  refreshSkillHealth(): SkillHealthSignal[] {
    const root = this.getWorkspaceRoot();
    if (!root) {
      this.lastFingerprint = null;
      this.lastSkillHealth = [];
      return [];
    }
    this.lastFingerprint = fingerprintProject(root);
    this.lastSkillHealth = inspectSkillHealth(root, this.lastFingerprint);
    return this.lastSkillHealth;
  }

  bootstrapSkills(): { written: string[]; proposed: string[]; skipped: string[] } {
    const root = this.getWorkspaceRoot();
    if (!root) return { written: [], proposed: [], skipped: [] };
    ensureHarnessHookInstalled(root, this.extensionRoot);
    const fp = fingerprintProject(root);
    this.lastFingerprint = fp;
    const result = bootstrapDefaultStackSkills(root, fp);
    this.lastSkillHealth = inspectSkillHealth(root, fp);
    this.emitSnapshot();
    return result;
  }

  getConfiguredModels(): { leadModel: string; workerModel: string } {
    const cfg = vscode.workspace.getConfiguration("geminiCliChat");
    return {
      leadModel: cfg.get<string>("orchestratorReviewerModel", "gemini-4-neon-medium").trim() || "gemini-4-neon-medium",
      workerModel: cfg.get<string>("orchestratorWorkerModel", "gemini-helium-high").trim() || "gemini-helium-high",
    };
  }

  async setModels(models: { leadModel?: string; workerModel?: string }): Promise<void> {
    const cfg = vscode.workspace.getConfiguration("geminiCliChat");
    if (models.leadModel?.trim()) {
      await cfg.update("orchestratorReviewerModel", models.leadModel.trim(), vscode.ConfigurationTarget.Global);
    }
    if (models.workerModel?.trim()) {
      await cfg.update("orchestratorWorkerModel", models.workerModel.trim(), vscode.ConfigurationTarget.Global);
    }
    this.scheduler?.setModels(models);
    this.emitSnapshot();
  }

  getSnapshot(): OrchestratorDashboardSnapshot {
    const sched = this.getOrCreateScheduler();
    if (!this.lastGovernor) {
      this.refreshGovernor();
    }
    if (!this.lastFingerprint && this.getWorkspaceRoot()) {
      this.refreshSkillHealth();
    }
    const { leadModel, workerModel } = this.getConfiguredModels();
    return {
      activeRun: sched?.getActiveState() ?? null,
      recentRuns: sched?.listRecentRuns(10) ?? [],
      governor: this.lastGovernor,
      fingerprint: this.lastFingerprint,
      skillHealth: this.lastSkillHealth,
      stopPendingRollbackFiles: [...this.stopPendingRollbackFiles],
      leadModel,
      workerModel,
    };
  }

  emitSnapshot(): void {
    this.emit("snapshot", this.getSnapshot());
  }

  async startRun(prompt: string): Promise<RunState | null> {
    const sched = this.getOrCreateScheduler();
    if (!sched || !prompt.trim()) return null;
    const active = sched.getActiveState();
    const terminalOrPaused = new Set([
      "COMPLETED",
      "STOPPED",
      "FAILED",
      "WAITING_USER",
      "PAUSED_RESOURCE",
      "PAUSED_QUOTA",
    ]);
    if (active && sched.isRunDriving() && !terminalOrPaused.has(active.stage)) {
      const loc = this.getLocale();
      throw new Error(
        loc === "vi"
          ? `Đang có lượt chạy '${active.runId}' (${active.stage}). Hãy bấm Dừng tất cả trước khi tạo lượt mới.`
          : loc === "ja"
          ? `実行中の Run '${active.runId}' (${active.stage}) があります。先に Stop All で停止してください。`
          : `Run '${active.runId}' is already active (${active.stage}). Stop it before starting a new run.`
      );
    }
    this.userDirtyPaths.clear();
    this.stopPendingRollbackFiles = [];
    this.syncPolicyToWorkspace();
    this.refreshGovernor();
    const state = await sched.startNewRun(prompt);
    this.emitSnapshot();
    return state;
  }

  async resumeRun(runId: string): Promise<RunState | null> {
    const sched = this.getOrCreateScheduler();
    if (!sched || !runId.trim()) return null;
    const active = sched.getActiveState();
    const terminalOrPaused = new Set([
      "COMPLETED",
      "STOPPED",
      "FAILED",
      "WAITING_USER",
      "PAUSED_RESOURCE",
      "PAUSED_QUOTA",
    ]);
    if (active && sched.isRunDriving() && !terminalOrPaused.has(active.stage)) {
      const loc = this.getLocale();
      throw new Error(
        loc === "vi"
          ? `Đang có lượt chạy '${active.runId}' (${active.stage}). Hãy dừng trước khi chạy tiếp.`
          : loc === "ja"
          ? `実行中の Run '${active.runId}' (${active.stage}) があります。先に停止してください。`
          : `Run '${active.runId}' is already active (${active.stage}). Stop it before resuming.`
      );
    }
    this.stopPendingRollbackFiles = [];
    this.syncPolicyToWorkspace();
    this.refreshGovernor();
    const state = await sched.resumeRun(runId);
    this.emitSnapshot();
    return state;
  }

  async stopAll(): Promise<{ stoppedRunId: string | null; touchedFiles: string[] }> {
    const sched = this.getOrCreateScheduler();
    if (!sched) return { stoppedRunId: null, touchedFiles: [] };
    const res = await sched.stopAll();
    this.stopPendingRollbackFiles = res.touchedFiles;
    this.emitSnapshot();
    return res;
  }

  rollbackRun(runId?: string): { restored: string[]; deleted: string[] } {
    const sched = this.getOrCreateScheduler();
    const targetId = runId || sched?.getActiveState()?.runId;
    if (!sched || !targetId) return { restored: [], deleted: [] };
    const res = sched.rollbackRunTasks(targetId);
    this.stopPendingRollbackFiles = [];
    this.emitSnapshot();
    return res;
  }

  keepStoppedFiles(): void {
    this.stopPendingRollbackFiles = [];
    this.emitSnapshot();
  }

  resolveEscalation(runId: string, escalationId: string, resolution: string): void {
    const sched = this.getOrCreateScheduler();
    if (!sched) return;
    sched.resolveEscalation(runId, escalationId, resolution);
    this.emitSnapshot();
  }

  abortRun(runId: string): RunState | null {
    const sched = this.getOrCreateScheduler();
    if (!sched) return null;
    const state = sched.abortRun(runId);
    this.emitSnapshot();
    return state;
  }

  viewRun(runId: string): RunState | null {
    const sched = this.getOrCreateScheduler();
    if (!sched || !runId.trim()) return null;
    const state = sched.loadRunForView(runId);
    this.emitSnapshot();
    return state;
  }

  closeRunView(): void {
    const sched = this.getOrCreateScheduler();
    if (!sched) return;
    sched.clearActiveRunView();
    this.emitSnapshot();
  }

  getActiveLeasedPaths(): Array<{ taskId: string; paths: string[] }> {
    return this.scheduler ? this.scheduler.getActiveLeasedPaths() : [];
  }

  getActiveWorkers(): Array<{ runId: string; taskId: string; pid: number }> {
    const sched = this.getOrCreateScheduler();
    return sched ? sched.getActiveWorkers() : [];
  }

  async stopSingleWorker(runId: string, taskId: string): Promise<boolean> {
    const sched = this.getOrCreateScheduler();
    if (!sched) return false;
    const ok = await sched.stopSingleWorker(runId, taskId);
    this.emitSnapshot();
    return ok;
  }

  resolveArtifactPath(runId: string, relFile: string): string | null {
    const sched = this.getOrCreateScheduler();
    if (!sched || !runId || !relFile) return null;
    const safeRunId = runId.replace(/[^a-zA-Z0-9._-]/g, "");
    if (!safeRunId || safeRunId !== runId) return null;
    const runDir = path.resolve(sched.getRunDir(safeRunId));
    const candidate = path.resolve(runDir, relFile);
    if (!candidate.startsWith(runDir + path.sep)) return null;
    return candidate;
  }

  dispose(): void {
    this.scheduler?.dispose();
    this.saveWatcher.dispose();
    this.removeAllListeners();
  }
}
