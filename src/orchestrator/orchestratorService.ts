import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import type { UiLocale } from "../shared/i18n.js";
import type { ContextTag, ImageAttachmentInput } from "../shared/types.js";
import type { QuotaTracker } from "../services/quotaTracker.js";
import { normalizeReplyLanguageMode } from "../services/replyLanguage.js";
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
  private stopPendingRollbackRunId: string | null = null;
  private userDirtyPaths = new Set<string>();
  private readonly attachmentPreviewCache = new Map<string, string>();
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
      const rel = path.relative(root, doc.uri.fsPath);
      const normRel = rel.replace(/\\/g, "/");
      if (normRel && !normRel.startsWith("..") && !path.isAbsolute(rel) && !normRel.startsWith(".agy-run/")) {
        this.userDirtyPaths.add(normRel);
      }
    });
  }

  getPermissionPolicy(): PermissionPolicy {
    const cfg = vscode.workspace.getConfiguration("geminiCliChat");
    return normalizePermissionPolicy({
      allowWorkspaceFiles: cfg.get<boolean>("allowWorkspaceFiles", true),
      allowOutsideWorkspaceFiles: cfg.get<boolean>("allowOutsideWorkspaceFiles", false),
      allowFileEdit: cfg.get<boolean>("allowFileEdit", true),
      allowFileDelete: cfg.get<boolean>("allowFileDelete", false),
      dbAccessMode: cfg.get<"readonly" | "readwrite">("dbAccessMode", "readonly"),
      doFirstAskLess: cfg.get<boolean>("doFirstAskLess", true),
      turboNoQuestion: this.getIsTurboMode(),
    });
  }

  syncPolicyToWorkspace(onlyIfGuardActive: boolean = false): void {
    const root = this.getWorkspaceRoot();
    if (!root) return;
    try {
      if (
        onlyIfGuardActive &&
        !fs.existsSync(path.join(root, ".agy-run")) &&
        !fs.existsSync(path.join(root, ".agents", "scripts", "agy-harness-guard.js"))
      ) {
        return;
      }
      writeActivePolicyFile(root, this.getPermissionPolicy());
    } catch {
      // Non-fatal if workspace is read-only
    }
  }

  private getOrCreateScheduler(): DagScheduler | null {
    const root = this.getWorkspaceRoot();
    if (!root) return null;
    if (!this.scheduler || this.schedulerWorkspaceRoot !== root) {
      this.scheduler?.dispose();
      this.schedulerWorkspaceRoot = root;
      this.userDirtyPaths.clear();
      this.stopPendingRollbackFiles = [];
      this.stopPendingRollbackRunId = null;
      this.lastFingerprint = null;
      this.lastSkillHealth = [];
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
          onUsageRecorded: (usage, model) => {
            const nextQuota = this.quotaTracker.recordExternalUsage({
              inputTokens: usage.inputTokens,
              outputTokens: usage.outputTokens,
              cachedReadTokens: usage.cachedReadTokens,
              thoughtTokens: usage.thoughtTokens,
              totalTokens: usage.totalTokens,
              model,
              countsAsRequest: true,
            });
            this.emit("quotaChanged", nextQuota);
          },
          onLiveContextUpdated: (contextTokens) => {
            const nextQuota = this.quotaTracker.updateContextWindow(contextTokens, 0);
            this.emit("quotaChanged", nextQuota);
          },
          onQuotaError: (errorMessage) => {
            const nextQuota = this.quotaTracker.recordPossibleQuotaError(errorMessage);
            this.emit("quotaChanged", nextQuota);
          },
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
          getReplyLanguageSettings: () => {
            const c = vscode.workspace.getConfiguration("geminiCliChat");
            return {
              mode: normalizeReplyLanguageMode(c.get<string>("replyLanguage", "en")),
              custom: c.get<string>("replyLanguageCustom", ""),
            };
          },
          getPermissionPolicy: () => this.getPermissionPolicy(),
          isTurboMode: () => this.getIsTurboMode(),
        },
      });
      const hydrated = this.scheduler.hydrateLatestUnfinishedRun();
      if (hydrated) {
        this.quotaTracker.hydrateFromActiveRun(hydrated);
      }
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
      const value = models.leadModel.trim();
      await cfg.update("orchestratorReviewerModel", value, vscode.ConfigurationTarget.Global);
      if (cfg.inspect("orchestratorReviewerModel")?.workspaceValue !== undefined) {
        await cfg.update("orchestratorReviewerModel", value, vscode.ConfigurationTarget.Workspace);
      }
    }
    if (models.workerModel?.trim()) {
      const value = models.workerModel.trim();
      await cfg.update("orchestratorWorkerModel", value, vscode.ConfigurationTarget.Global);
      if (cfg.inspect("orchestratorWorkerModel")?.workspaceValue !== undefined) {
        await cfg.update("orchestratorWorkerModel", value, vscode.ConfigurationTarget.Workspace);
      }
    }
    this.scheduler?.setModels(models);
    this.emitSnapshot();
  }

  private inferAttachmentImageMime(filePath: string, rawMime?: string): string | null {
    const cleanMime = typeof rawMime === "string" ? rawMime.trim().toLowerCase() : "";
    if (cleanMime.startsWith("image/")) return cleanMime;
    const ext = path.extname(filePath).toLowerCase();
    switch (ext) {
      case ".png":
        return "image/png";
      case ".jpg":
      case ".jpeg":
        return "image/jpeg";
      case ".webp":
        return "image/webp";
      case ".gif":
        return "image/gif";
      case ".bmp":
        return "image/bmp";
      case ".svg":
        return "image/svg+xml";
      case ".avif":
        return "image/avif";
      default:
        return null;
    }
  }

  private hydrateRunAttachmentsForSnapshot(run: RunState | null): RunState | null {
    if (!run || !Array.isArray(run.attachments) || run.attachments.length === 0) {
      return run;
    }
    let changed = false;
    const hydrated = run.attachments.map((att) => {
      if (!att || att.previewDataUrl) return att;
      const mime =
        att.kind === "image" || att.kind === "embedded"
          ? this.inferAttachmentImageMime(att.path, att.mimeType)
          : null;
      if (!mime) return att;
      const cacheKey = `${run.runId}::${att.path}`;
      const cached = this.attachmentPreviewCache.get(cacheKey);
      if (cached) {
        changed = true;
        return { ...att, previewDataUrl: cached };
      }
      try {
        const absPath = path.isAbsolute(att.path)
          ? att.path
          : path.resolve(this.schedulerWorkspaceRoot || run.workspaceRoot, att.path);
        const st = fs.statSync(absPath);
        if (!st.isFile() || st.size <= 0 || st.size > 3 * 1024 * 1024) {
          return att;
        }
        const dataUrl = `data:${mime};base64,${fs.readFileSync(absPath).toString("base64")}`;
        if (this.attachmentPreviewCache.size >= 32) {
          const oldestKey = this.attachmentPreviewCache.keys().next().value;
          if (oldestKey) this.attachmentPreviewCache.delete(oldestKey);
        }
        this.attachmentPreviewCache.set(cacheKey, dataUrl);
        changed = true;
        return { ...att, previewDataUrl: dataUrl };
      } catch {
        return att;
      }
    });
    return changed ? { ...run, attachments: hydrated } : run;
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
    const rawActive = sched?.getActiveState() ?? null;
    return {
      activeRun: this.hydrateRunAttachmentsForSnapshot(rawActive),
      recentRuns: sched?.listRecentRuns(50) ?? [],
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

  async startRun(
    prompt: string,
    images?: ImageAttachmentInput[],
    tags?: ContextTag[]
  ): Promise<RunState | null> {
    const sched = this.getOrCreateScheduler();
    const hasAttachments =
      (Array.isArray(images) && images.length > 0) ||
      (Array.isArray(tags) && tags.length > 0);
    if (!sched || (!prompt.trim() && !hasAttachments)) return null;
    if (sched.isRunDriving()) {
      const active = sched.getActiveState();
      const loc = this.getLocale();
      throw new Error(
        loc === "vi"
          ? `Đang có lượt chạy '${active?.runId ?? ""}' (${active?.stage ?? "running"}). Hãy bấm Dừng tất cả trước khi tạo lượt mới.`
          : loc === "ja"
          ? `実行中の Run '${active?.runId ?? ""}' (${active?.stage ?? "running"}) があります。先に Stop All で停止してください。`
          : `Run '${active?.runId ?? ""}' is already active (${active?.stage ?? "running"}). Stop it before starting a new run.`
      );
    }
    this.userDirtyPaths.clear();
    this.stopPendingRollbackFiles = [];
    this.stopPendingRollbackRunId = null;
    const cfg = vscode.workspace.getConfiguration("geminiCliChat");
    sched.setModels(this.getConfiguredModels());
    sched.updateConfig({
      configuredCliPath: cfg.get<string>("cliPath", ""),
      maxParallelWorkers: cfg.get<number>("maxParallelWorkers", 3),
    });
    this.syncPolicyToWorkspace();
    this.refreshGovernor();
    const state = await sched.startNewRun(prompt, images, tags);
    this.emitSnapshot();
    return state;
  }

  async resumeRun(runId: string): Promise<RunState | null> {
    const sched = this.getOrCreateScheduler();
    if (!sched || !runId.trim()) return null;
    if (sched.isRunDriving()) {
      const active = sched.getActiveState();
      const loc = this.getLocale();
      throw new Error(
        loc === "vi"
          ? `Đang có lượt chạy '${active?.runId ?? ""}' (${active?.stage ?? "running"}). Hãy dừng trước khi chạy tiếp.`
          : loc === "ja"
          ? `実行中の Run '${active?.runId ?? ""}' (${active?.stage ?? "running"}) があります。先に停止してください。`
          : `Run '${active?.runId ?? ""}' is already active (${active?.stage ?? "running"}). Stop it before resuming.`
      );
    }
    this.userDirtyPaths.clear();
    this.stopPendingRollbackFiles = [];
    this.stopPendingRollbackRunId = null;
    const cfg = vscode.workspace.getConfiguration("geminiCliChat");
    sched.setModels(this.getConfiguredModels());
    sched.updateConfig({
      configuredCliPath: cfg.get<string>("cliPath", ""),
      maxParallelWorkers: cfg.get<number>("maxParallelWorkers", 3),
    });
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
    this.stopPendingRollbackRunId = res.touchedFiles.length > 0 ? res.stoppedRunId : null;
    this.emitSnapshot();
    return res;
  }

  rollbackRun(runId?: string): { restored: string[]; deleted: string[] } {
    const sched = this.getOrCreateScheduler();
    const targetId = runId || this.stopPendingRollbackRunId || sched?.getActiveState()?.runId;
    if (!sched || !targetId) return { restored: [], deleted: [] };
    if (sched.isRunDriving()) return { restored: [], deleted: [] };
    const res = sched.rollbackRunTasks(targetId);
    this.stopPendingRollbackFiles = [];
    this.stopPendingRollbackRunId = null;
    this.emitSnapshot();
    return res;
  }

  keepStoppedFiles(): void {
    this.stopPendingRollbackFiles = [];
    this.stopPendingRollbackRunId = null;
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

  exportDebugLog(runId: string): string | null {
    const sched = this.getOrCreateScheduler();
    return sched ? sched.exportDebugLog(runId) : null;
  }

  resolveArtifactPath(runId: string, relFile: string): string | null {
    const sched = this.getOrCreateScheduler();
    if (!sched || !runId || !relFile) return null;
    const safeRunId = runId.replace(/[^a-zA-Z0-9._-]/g, "");
    if (!safeRunId || safeRunId !== runId || runId === "." || runId.includes("..")) return null;
    const runDir = path.resolve(sched.getRunDir(safeRunId));
    const baseDir = path.resolve(path.dirname(runDir));
    const relRun = path.relative(baseDir, runDir);
    if (!relRun || relRun.startsWith("..") || path.isAbsolute(relRun)) return null;
    const candidate = path.resolve(runDir, relFile);
    const relFileCheck = path.relative(runDir, candidate);
    if (!relFileCheck || relFileCheck.startsWith("..") || path.isAbsolute(relFileCheck)) return null;
    return candidate;
  }

  dispose(): void {
    this.scheduler?.dispose();
    this.saveWatcher.dispose();
    this.removeAllListeners();
  }
}
