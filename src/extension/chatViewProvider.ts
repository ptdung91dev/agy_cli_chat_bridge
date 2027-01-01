import crypto from "node:crypto";
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import * as vscode from "vscode";
import {
  GeminiAcpClient,
  parseModeUpdateChunk,
  type AcpPermissionEvent,
  type AcpSessionResult,
  type AcpSessionUpdatePayload,
} from "../acp/acpClient.js";
import { resolveGeminiCliCommand } from "../acp/cliResolver.js";
import {
  readLocalFileAttachment,
  readOsClipboardFilePaths,
  resolvePromptPathTokens,
} from "../acp/pathInputHelper.js";
import {
  classifyChildProcessRole,
  killProcessTree,
  listDescendantProcesses,
  validateChildProcessKillTarget,
} from "../acp/processTree.js";
import { buildPromptBlocks, guessMimeType, toGeminiResourceUri } from "../acp/uriHelper.js";
import {
  checkFolderTrust,
  normalizeTrustPath,
  saveFolderTrustDecision,
} from "../services/folderTrust.js";
import {
  readGlobalGeminiMdState,
  syncGlobalGeminiMdLanguage,
  writeGlobalGeminiMd,
} from "../services/globalGeminiMd.js";
import { resolveUiLocale, t, type UiLocale } from "../shared/i18n.js";
import { normalizePermissionPolicy, type PermissionPolicy } from "../shared/permissionPolicy.js";
import { QuotaTracker, type PersistedDailyUsage } from "../services/quotaTracker.js";
import {
  applyReplyLanguageToPromptText,
  detectGeminiMdLanguageConflictText,
  getGlobalGeminiMdPath,
  normalizeReplyLanguageMode,
} from "../services/replyLanguage.js";
import {
  DEFAULT_NEW_CHAT_TITLE,
  isMissingCliSessionError,
  removeSessionById,
  sanitizeSavedSessions,
  upsertActiveSessionOnPrompt,
} from "../services/sessionHistory.js";
import {
  deleteWorkspaceSkill,
  listWorkspaceSkills,
  readWorkspaceSkillDetail,
  saveWorkspaceSkill,
  setWorkspaceSkillEnabled,
} from "../services/skillManager.js";
import { WorkspaceIndexer } from "../services/workspaceIndexer.js";
import { ChatCheckpointManager } from "../services/chatCheckpointManager.js";
import { OrchestratorService } from "../orchestrator/orchestratorService.js";
import { pathsMayOverlap } from "../orchestrator/specValidator.js";
import {
  buildQueuedPromptSummary,
  isNoQuestionApprovalMode,
  normalizeApprovalModeId,
  pickAutoApprovePermissionOption,
  shouldAttemptYoloRestore,
  shouldAutoRunNextQueuedPrompt,
  shouldPreventYoloDowngrade,
  updateQueuedPromptText,
} from "../shared/chatFeatures.js";
import type {
  ActiveToolStatusItem,
  ChatProgressPhase,
  ChildProcessInfo,
  ConnectionStatus,
  ContextTag,
  ExtensionToWebviewMessage,
  FolderTrustState,
  GlobalGeminiMdState,
  ImageAttachmentInput,
  ModeOption,
  ModelOption,
  ProcessRuntimeSnapshot,
  QueuedPromptItem,
  ReplyLanguageMode,
  ReplyLanguageSettings,
  SessionSummary,
  SkillsStateSnapshot,
  SlashCommandInfo,
  WebviewToExtensionMessage,
  WorkspaceSkillSource,
} from "../shared/types.js";

const DAILY_QUOTA_KEY = "geminiCliChat.dailyUsage.v1";
const SESSIONS_KEY = "geminiCliChat.sessions.v1";
const LAST_MODEL_KEY = "geminiCliChat.lastSelectedModelId.v1";

/**
 * Gemini CLI チャット用の VS Code WebviewViewProvider。
 * Webview UI と `gemini --acp` プロセス間の橋渡し・セッション管理・Quota 集計を担う。
 */
export class GeminiChatViewProvider
  implements vscode.WebviewViewProvider, vscode.Disposable
{
  public static readonly viewType = "geminiCliChat.chatView";

  private view: vscode.WebviewView | null = null;
  private client: GeminiAcpClient | null = null;
  private status: ConnectionStatus = "stopped";
  private statusMessage: string | undefined;
  private currentSessionId: string | null = null;
  private models: ModelOption[] = [];
  private currentModelId = "auto";
  private modes: ModeOption[] = [];
  private currentModeId = "auto";
  private slashCommands: SlashCommandInfo[] = [];
  private isSendingPrompt = false;
  private isPreparingPrompt = false;
  private promptQueue: QueuedPromptItem[] = [];
  private isQueuePaused = false;
  private pendingPermissionIds = new Set<number | string>();
  private restoreYoloAfterPermission = false;
  private lastPermissionResponseAt = 0;
  private isUserSettingMode = false;
  private yoloRestoreAttempts = 0;
  private lastYoloRestoreAt = 0;
  private isSilentAboutFetch = false;
  private silentAboutBuffer = "";
  private silentAboutPromise: Promise<void> | null = null;
  private startupPromise: Promise<void> | null = null;
  private restartPromise: Promise<void> | null = null;
  private disposed = false;

  private currentPhase: ChatProgressPhase = "stopped";
  private currentPhaseDetail: string | undefined;
  private turnStartedAt: number | null = null;
  private activeTools = new Map<string, ActiveToolStatusItem>();
  private baselineChildPids = new Set<number>();
  private latestDescendants: ChildProcessInfo[] = [];
  private processPanelExpanded = false;
  private isCancelling = false;
  private cancelAttempted = false;
  private isForceStopping = false;
  private cancelEscalationTimer: ReturnType<typeof setTimeout> | null = null;
  private processPollTimer: ReturnType<typeof setInterval> | null = null;
  private activePollPromise: Promise<ChildProcessInfo[]> | null = null;
  private pollEpoch = 0;
  private activePollEpoch = 0;
  private killingChildPids = new Set<number>();
  private webviewReady = false;
  private pendingPromptPaths: string[] = [];
  private pendingExplorerMessages: ExtensionToWebviewMessage[] = [];
  private loadingSessionId: string | null = null;
  private bufferedHistoryUpdates: AcpSessionUpdatePayload[] = [];
  private skillsNeedsRestart = false;
  private isUpdatingReplyLanguage = false;
  private lastCliWorkspaceRoot: string | null = null;
  private dismissedTrustFolders = new Set<string>();

  private readonly quotaTracker: QuotaTracker;
  private readonly outputChannel: vscode.OutputChannel;
  private readonly configWatcher: vscode.Disposable;
  private readonly workspaceWatcher: vscode.Disposable;
  private readonly trustWatcher: vscode.Disposable;
  private readonly orchestrator: OrchestratorService;
  private checkpointManager: ChatCheckpointManager | null = null;
  private checkpointWorkspaceRoot: string | null = null;

  private getCheckpointManager(): ChatCheckpointManager | null {
    const root = this.indexer.getWorkspaceRoot();
    if (!root) return null;
    if (!this.checkpointManager || this.checkpointWorkspaceRoot !== root) {
      this.checkpointWorkspaceRoot = root;
      this.checkpointManager = new ChatCheckpointManager(root);
    }
    return this.checkpointManager;
  }

  private postCheckpointsUpdated(): void {
    const mgr = this.getCheckpointManager();
    if (!mgr) {
      this.postMessage({ type: "checkpointsUpdated", checkpoints: [], canRedo: false });
      return;
    }
    const st = mgr.getState();
    this.postMessage({ type: "checkpointsUpdated", checkpoints: st.checkpoints, canRedo: st.canRedo });
  }

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly indexer: WorkspaceIndexer
  ) {
    this.outputChannel = vscode.window.createOutputChannel("Antigravity CLI Chat Bridge");
    this.quotaTracker = new QuotaTracker({
      getDailyUsage: () =>
        this.context.globalState.get<PersistedDailyUsage>(DAILY_QUOTA_KEY),
      saveDailyUsage: (data) =>
        this.context.globalState.update(DAILY_QUOTA_KEY, data),
    });
    this.orchestrator = new OrchestratorService(
      context.extensionPath,
      () => this.indexer.getWorkspaceRoot(),
      this.quotaTracker,
      () => this.getUiLocale(),
      () => this.isTurboMode()
    );
    this.orchestrator.on("snapshot", (orchestratorState) => {
      this.postMessage({ type: "orchestratorStateUpdated", orchestratorState });
      this.publishRuntimeSnapshot();
    });
    this.orchestrator.on("quotaChanged", (quota) => {
      this.postMessage({ type: "quotaUpdated", quota });
    });
    this.configWatcher = vscode.workspace.onDidChangeConfiguration((e) => {
      if (this.isUpdatingReplyLanguage) {
        return;
      }
      if (
        e.affectsConfiguration("geminiCliChat.replyLanguage") ||
        e.affectsConfiguration("geminiCliChat.replyLanguageCustom")
      ) {
        const replyLanguage = this.getReplyLanguageSettings();
        this.postMessage({
          type: "replyLanguageUpdated",
          replyLanguage,
        });
        this.postMessage({
          type: "globalGeminiMdUpdated",
          globalGeminiMd: this.getGlobalGeminiMdState(),
        });
      }
      if (
        e.affectsConfiguration("geminiCliChat.allowWorkspaceFiles") ||
        e.affectsConfiguration("geminiCliChat.allowOutsideWorkspaceFiles") ||
        e.affectsConfiguration("geminiCliChat.allowFileEdit") ||
        e.affectsConfiguration("geminiCliChat.allowFileDelete") ||
        e.affectsConfiguration("geminiCliChat.dbAccessMode") ||
        e.affectsConfiguration("geminiCliChat.doFirstAskLess")
      ) {
        const next = this.getPermissionPolicy();
        this.orchestrator.syncPolicyToWorkspace();
        const config = vscode.workspace.getConfiguration("geminiCliChat");
        const mode = normalizeReplyLanguageMode(config.get<string>("replyLanguage", "en"));
        const custom = config.get<string>("replyLanguageCustom", "");
        const globalGeminiMd = syncGlobalGeminiMdLanguage(mode, custom, undefined, "", next);
        this.postMessage({ type: "permissionPolicyUpdated", permissionPolicy: next });
        this.postMessage({ type: "globalGeminiMdUpdated", globalGeminiMd });
      }
    });
    this.workspaceWatcher = vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void this.indexer.refresh();
      this.pushFolderTrustState();
      const nextCwd = this.getEffectiveCwd();
      if (
        this.lastCliWorkspaceRoot &&
        nextCwd !== this.lastCliWorkspaceRoot &&
        this.client?.isRunning
      ) {
        if (this.isSendingPrompt) {
          this.notifyError(
            this.locText(
              "Workspace changed. Please restart Antigravity CLI after the current turn finishes.",
              "Workspace đã thay đổi. Vui lòng khởi động lại Antigravity CLI sau khi lượt hiện tại kết thúc.",
              "ワークスペースが変更されました。現在の応答完了後に「↻ Antigravity CLI を再起動」してください。"
            )
          );
        } else {
          void this.restartCli();
        }
      }
    });
    this.trustWatcher = vscode.workspace.onDidGrantWorkspaceTrust(() => {
      this.pushFolderTrustState();
    });
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    this.webviewReady = false;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, "dist"),
        vscode.Uri.joinPath(this.context.extensionUri, "media"),
      ],
    };

    webviewView.webview.html = this.getWebviewHtml(webviewView.webview);

    webviewView.webview.onDidReceiveMessage(
      (msg: WebviewToExtensionMessage) => {
        void this.handleWebviewMessage(msg);
      },
      undefined,
      this.context.subscriptions
    );

    webviewView.onDidDispose(
      () => {
        if (this.view === webviewView) {
          this.view = null;
          this.webviewReady = false;
        }
      },
      undefined,
      this.context.subscriptions
    );
  }

  async createNewSession(): Promise<void> {
    if (this.silentAboutPromise) {
      await this.silentAboutPromise;
    }
    if (this.isSendingPrompt) {
      this.notifyError(
        this.locText(
          "Cannot create a new session while a response is in progress.",
          "Không thể tạo phiên mới khi đang xử lý phản hồi.",
          "応答処理中は新しいセッションを作成できません。"
        )
      );
      return;
    }
    await this.ensureConnected();
    if (!this.client?.isRunning) return;

    const cwd = this.getEffectiveCwd();
    const res = await this.client.newSession(cwd);
    this.handleClearQueue();
    this.resetPermissionModeGuard();
    await this.applyDefaultSettingsForSession(res);
    this.applySessionResult(res, true, t(this.getUiLocale(), "defaultNewChatTitle"));
    this.postMessage({ type: "quotaUpdated", quota: this.quotaTracker.getState() });
    void this.fetchAboutSilently();
  }

  async restartCli(): Promise<void> {
    if (this.disposed || this.isForceStopping) return;
    if (this.restartPromise) {
      return this.restartPromise;
    }

    this.restartPromise = (async () => {
      this.clearCancelTimer();
      this.stopProcessPolling();
      const pendingStartup = this.startupPromise;
      const oldClient = this.client;
      this.client = null;
      this.currentSessionId = null;
      this.loadingSessionId = null;
      this.bufferedHistoryUpdates = [];
      this.isSendingPrompt = false;
      this.isCancelling = false;
      this.cancelAttempted = false;
      this.activeTools.clear();
      this.turnStartedAt = null;
      this.baselineChildPids.clear();
      this.latestDescendants = [];
      this.killingChildPids.clear();
      this.handleClearQueue();
      this.resetPermissionModeGuard();

      if (oldClient) {
        await oldClient.forceKillTree();
      }
      if (pendingStartup) {
        try {
          await pendingStartup;
        } catch {
          // 中断された起動処理のエラーは無視して再起動を続行する
        }
      }
      if (this.disposed) return;

      await this.ensureConnected(true);
      const restartedClient = this.client as GeminiAcpClient | null;
      if (restartedClient?.isRunning) {
        this.skillsNeedsRestart = false;
        this.postMessage({
          type: "skillsUpdated",
          skillsState: this.buildSkillsStateSnapshot(),
        });
      }
    })();

    try {
      await this.restartPromise;
    } finally {
      this.restartPromise = null;
    }
  }

  async insertExplorerPaths(uris: vscode.Uri[]): Promise<void> {
    const rawPaths = uris
      .map((u) => (u.scheme === "file" ? u.fsPath : ""))
      .filter(Boolean);
    if (rawPaths.length === 0) return;
    await this.attachFilesFromLocalPaths(rawPaths, []);
  }

  async attachActiveFileToComposer(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== "file") {
      void vscode.window.showInformationMessage(
        this.locText(
          "No active file available to attach.",
          "Không có tệp đang mở nào để đính kèm.",
          "添付できるアクティブなファイルがありません。"
        )
      );
      return;
    }
    const absPath = editor.document.uri.fsPath;
    const relPath = this.toRelativePath(absPath);
    const tag: ContextTag = {
      id: `file:${absPath}`,
      kind: "file",
      label: path.basename(absPath),
      relativePath: relPath,
      absolutePath: absPath,
      uri: toGeminiResourceUri(relPath, absPath, this.indexer.getWorkspaceRoot()),
      mimeType: guessMimeType(absPath, "file"),
    };
    this.postMessage({ type: "composerAddTag", tag });
  }

  async attachSelectionToComposer(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.selection.isEmpty) {
      void vscode.window.showInformationMessage(
        this.locText(
          "Please select a code range to attach.",
          "Vui lòng bôi đen vùng code cần đính kèm.",
          "添付するコード範囲を選択してください。"
        )
      );
      return;
    }
    const doc = editor.document;
    const absPath = doc.uri.fsPath;
    const relPath = this.toRelativePath(absPath);
    const startLine = editor.selection.start.line + 1;
    const endLine = editor.selection.end.line + 1;
    const selectedText = doc.getText(editor.selection);

    const tag: ContextTag = {
      id: `sel:${absPath}:${startLine}-${endLine}`,
      kind: "selection",
      label: `${path.basename(absPath)}:${startLine}-${endLine}`,
      relativePath: relPath,
      absolutePath: absPath,
      startLine,
      endLine,
      content: selectedText,
      mimeType: guessMimeType(absPath, "selection"),
    };
    this.postMessage({ type: "composerAddTag", tag });
  }

  openQuotaStatsInTerminal(): void {
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    const customCli = config.get<string>("cliPath", "").trim();
    const resolved = resolveGeminiCliCommand(customCli);
    const term = vscode.window.createTerminal({
      name: "Antigravity CLI (usage)",
      cwd: this.getEffectiveCwd(),
    });
    term.show(true);
    const cmd = resolved.command.includes(" ") ? `"${resolved.command}"` : resolved.command;
    term.sendText(`${cmd} usage`, true);
  }

  dispose(): void {
    this.disposed = true;
    this.clearCancelTimer();
    this.stopProcessPolling();
    this.teardownClient();
    this.configWatcher.dispose();
    this.workspaceWatcher.dispose();
    this.trustWatcher.dispose();
    this.orchestrator.dispose();
    this.outputChannel.dispose();
  }

  private async handleWebviewMessage(msg: WebviewToExtensionMessage): Promise<void> {
    try {
      switch (msg.type) {
        case "ready": {
          this.pushInitState();
          void this.ensureConnected();
          break;
        }
        case "sendPrompt": {
          await this.handleSendPrompt(msg.text, msg.images, msg.tags);
          break;
        }
        case "cancelPrompt": {
          await this.handleCancelPrompt();
          break;
        }
        case "updateQueueItem": {
          this.handleUpdateQueueItem(msg.id, msg.text);
          break;
        }
        case "removeQueueItem": {
          this.handleRemoveQueueItem(msg.id);
          break;
        }
        case "clearQueue": {
          this.handleClearQueue();
          break;
        }
        case "resumeQueue": {
          this.handleResumeQueue();
          break;
        }
        case "forceStopAll": {
          await this.forceStopAll(
            this.locText(
              "Force-stopped all processes and restarted the CLI.",
              "Đã buộc dừng toàn bộ tiến trình và khởi động lại CLI.",
              "全プロセスを強制終了し、CLI を再起動しました。"
            )
          );
          break;
        }
        case "setProcessPanelExpanded": {
          this.processPanelExpanded = Boolean(msg.expanded);
          this.syncProcessPolling();
          if (this.processPanelExpanded) {
            void this.refreshDescendantProcesses(true);
          }
          break;
        }
        case "refreshProcesses": {
          await this.refreshDescendantProcesses(true, true);
          break;
        }
        case "killChildProcess": {
          await this.handleKillChildProcess(msg.pid);
          break;
        }
        case "readClipboardAttachments": {
          await this.handleReadClipboardAttachments(
            msg.fallbackPaths,
            msg.fallbackUris ?? [],
            msg.handledNames
          );
          break;
        }
        case "resolveDroppedAttachments": {
          await this.handleResolveDroppedAttachments(
            msg.uris,
            msg.rawPaths,
            msg.handledNames ?? []
          );
          break;
        }
        case "newSession": {
          try {
            await this.createNewSession();
          } catch (err) {
            this.notifyError(
              this.locText(
                `Failed to create a new session: ${formatError(err)}`,
                `Không thể tạo phiên mới: ${formatError(err)}`,
                `新しいセッションを作成できません: ${formatError(err)}`
              )
            );
          }
          break;
        }
        case "loadSession": {
          await this.handleLoadSession(msg.sessionId);
          break;
        }
        case "renameSession": {
          await this.handleRenameSession(msg.sessionId, msg.title);
          break;
        }
        case "deleteSession": {
          await this.handleDeleteSession(msg.sessionId);
          break;
        }
        case "setReplyLanguage": {
          await this.handleSetReplyLanguage(msg.mode, msg.custom);
          break;
        }
        case "openGlobalGeminiMd": {
          await this.handleOpenGlobalGeminiMd();
          break;
        }
        case "refreshGlobalGeminiMd": {
          this.postMessage({
            type: "globalGeminiMdUpdated",
            globalGeminiMd: this.getGlobalGeminiMdState(),
          });
          break;
        }
        case "saveGlobalGeminiMd": {
          this.handleSaveGlobalGeminiMd(msg.customRules);
          break;
        }
        case "refreshFolderTrust": {
          this.pushFolderTrustState();
          break;
        }
        case "setFolderTrust": {
          await this.handleSetFolderTrust(msg.decision);
          break;
        }
        case "orchestratorRefresh": {
          this.orchestrator.refreshGovernor();
          this.orchestrator.refreshSkillHealth();
          this.postMessage({
            type: "orchestratorStateUpdated",
            orchestratorState: this.orchestrator.getSnapshot(),
          });
          break;
        }
        case "orchestratorStartRun": {
          void this.orchestrator.startRun(msg.prompt, msg.images, msg.tags).catch((err) => {
            this.notifyError(`Orchestrator error: ${formatError(err)}`);
          });
          break;
        }
        case "orchestratorResumeRun": {
          void this.orchestrator.resumeRun(msg.runId).catch((err) => {
            this.notifyError(`Orchestrator error: ${formatError(err)}`);
          });
          break;
        }
        case "orchestratorStopAll": {
          const stopped = await this.orchestrator.stopAll();
          if (stopped.stoppedRunId) {
            const loc = this.getUiLocale();
            this.postMessage({
              type: "notify",
              level: "info",
              message: loc === "vi"
                ? `Đã dừng khẩn cấp Run '${stopped.stoppedRunId}'.`
                : loc === "ja"
                ? `Run '${stopped.stoppedRunId}' を緊急停止しました。`
                : `Emergency stopped Run '${stopped.stoppedRunId}'.`,
            });
          }
          break;
        }
        case "orchestratorRollbackRun": {
          const rb = this.orchestrator.rollbackRun(msg.runId);
          const loc = this.getUiLocale();
          this.postMessage({
            type: "notify",
            level: "info",
            message: loc === "vi"
              ? `Đã khôi phục: ${rb.restored.length} tệp / xóa ${rb.deleted.length} tệp`
              : loc === "ja"
              ? `復元完了: ${rb.restored.length} 件復元 / ${rb.deleted.length} 件削除`
              : `Rollback done: ${rb.restored.length} restored / ${rb.deleted.length} deleted`,
          });
          break;
        }
        case "orchestratorKeepStoppedFiles": {
          this.orchestrator.keepStoppedFiles();
          break;
        }
        case "orchestratorResolveEscalation": {
          this.orchestrator.resolveEscalation(msg.runId, msg.escalationId, msg.resolution);
          if (/abort|cancel|stop|hủy|中止/i.test(msg.resolution)) {
            this.orchestrator.abortRun(msg.runId);
          } else if (/resume|continue|allow|tiếp tục|cho phép|再開|続行|許可/i.test(msg.resolution)) {
            void this.orchestrator.resumeRun(msg.runId).catch((err) => {
              this.notifyError(`Orchestrator error: ${formatError(err)}`);
            });
          }
          break;
        }
        case "orchestratorBootstrapSkills": {
          const res = this.orchestrator.bootstrapSkills();
          const skillsState = this.buildSkillsStateSnapshot();
          this.postMessage({
            type: "skillsUpdated",
            skillsState,
          });
          const fp = this.orchestrator.getSnapshot().fingerprint;
          const stacksLabel = fp?.detectedStacks?.length ? ` (${fp.detectedStacks.join(", ")})` : "";
          const loc = this.getUiLocale();
          this.postMessage({
            type: "notify",
            level: "info",
            message:
              loc === "vi"
                ? `Đã đồng bộ kỹ năng${stacksLabel}: tạo mới ${res.written.length}, đề xuất ${res.proposed.length}, giữ nguyên ${res.skipped.length}.`
                : loc === "ja"
                ? `Stack スキルを同期しました${stacksLabel}: 作成 ${res.written.length}, 提案 ${res.proposed.length}, 維持 ${res.skipped.length}。`
                : `Stack skills synced${stacksLabel}: created ${res.written.length}, proposed ${res.proposed.length}, unchanged ${res.skipped.length}.`,
          });
          break;
        }
        case "orchestratorViewRun": {
          this.orchestrator.viewRun(msg.runId);
          break;
        }
        case "orchestratorCloseRunView": {
          this.orchestrator.closeRunView();
          break;
        }
        case "orchestratorSetModels": {
          await this.orchestrator.setModels({
            leadModel: msg.leadModel,
            workerModel: msg.workerModel,
          });
          break;
        }
        case "setPermissionPolicy": {
          await this.handleSetPermissionPolicy(msg.policy);
          break;
        }
        case "chatRevertCheckpoint": {
          if (this.isSendingPrompt) {
            this.notifyError(
              this.getUiLocale() === "vi"
                ? "Đang xử lý yêu cầu, hãy dừng trước khi khôi phục."
                : this.getUiLocale() === "ja"
                ? "応答処理中のため復元できません。先に停止してください。"
                : "Cannot restore while a turn is running. Stop it first."
            );
            break;
          }
          const mgr = this.getCheckpointManager();
          if (!mgr) break;
          const preview = mgr.previewRevert(msg.cpId);
          const activeLeases = this.orchestrator.getActiveLeasedPaths();
          if (preview && activeLeases.length > 0) {
            for (const f of preview.files) {
              const conflict = activeLeases.find((l) =>
                l.paths.some((lp) => pathsMayOverlap(f.path, lp))
              );
              if (conflict) {
                this.postMessage({
                  type: "notify",
                  level: "error",
                  message: t(this.getUiLocale(), "chatTeamConflictNotice", {
                    path: f.path,
                    taskId: conflict.taskId,
                  }),
                });
                return;
              }
            }
          }
          const res = mgr.revertToBefore(msg.cpId);
          if (res) {
            this.postCheckpointsUpdated();
            this.postMessage({
              type: "checkpointReverted",
              cpId: msg.cpId,
              mode: msg.mode,
              promptText: res.promptText,
              restored: res.restored,
              deleted: res.deleted,
            });
          }
          break;
        }
        case "chatRedoCheckpoint": {
          if (this.isSendingPrompt) break;
          const activeLeases = this.orchestrator.getActiveLeasedPaths();
          if (activeLeases.length > 0) {
            const loc = this.getUiLocale();
            this.postMessage({
              type: "notify",
              level: "error",
              message:
                loc === "vi"
                  ? "Không thể áp dụng lại khi Team AI đang chạy và khóa file. Hãy chờ hoặc dừng Team AI trước."
                  : loc === "ja"
                  ? "Team AI がファイルロック中のためやり直せません。完了または停止後に実行してください。"
                  : "Cannot reapply while Team AI holds active file locks. Wait or stop Team AI first.",
            });
            break;
          }
          const mgr = this.getCheckpointManager();
          if (!mgr) break;
          const res = mgr.redoLastRevert();
          if (res) {
            this.postCheckpointsUpdated();
            const loc = this.getUiLocale();
            this.postMessage({
              type: "notify",
              level: "info",
              message:
                loc === "vi"
                  ? `Đã áp dụng lại (${res.restored.length} file).`
                  : loc === "ja"
                  ? `変更をやり直しました (${res.restored.length} 件)。`
                  : `Reapplied (${res.restored.length} file(s)).`,
            });
          }
          break;
        }
        case "orchestratorStopWorker": {
          await this.orchestrator.stopSingleWorker(msg.runId, msg.taskId);
          break;
        }
        case "orchestratorOpenArtifact": {
          const targetPath = this.orchestrator.resolveArtifactPath(msg.runId, msg.file);
          if (!targetPath) {
            this.notifyError(
              this.locText(
                `Invalid artifact path: ${msg.file}`,
                `Đường dẫn tệp kết quả không hợp lệ: ${msg.file}`,
                `無効な成果物パスです: ${msg.file}`
              )
            );
            break;
          }
          if (msg.file === "debug.md") {
            this.orchestrator.exportDebugLog(msg.runId);
          }
          await this.openWorkspaceFile(targetPath);
          break;
        }
        case "refreshSkills": {
          this.postMessage({
            type: "skillsUpdated",
            skillsState: this.buildSkillsStateSnapshot(),
          });
          break;
        }
        case "getSkillDetail": {
          this.handleGetSkillDetail(msg.source, msg.dirName);
          break;
        }
        case "saveSkill": {
          this.handleSaveSkill(msg);
          break;
        }
        case "deleteSkill": {
          await this.handleDeleteSkill(
            msg.source,
            msg.dirName,
            msg.name,
            Boolean(msg.confirmed)
          );
          break;
        }
        case "setSkillEnabled": {
          this.handleSetSkillEnabled(msg.name, msg.enabled);
          break;
        }
        case "openSkillFile": {
          await this.handleOpenSkillFile(msg.source, msg.dirName);
          break;
        }
        case "setModel": {
          await this.handleSetModel(msg.modelId);
          break;
        }
        case "setMode": {
          await this.handleSetMode(msg.modeId);
          break;
        }
        case "respondPermission": {
          this.pendingPermissionIds.delete(msg.requestId);
          if (this.restoreYoloAfterPermission) {
            this.lastPermissionResponseAt = Date.now();
          }
          if (this.client) {
            if (msg.cancelled || !msg.optionId) {
              this.client.respondPermission(msg.requestId, { outcome: "cancelled" });
            } else {
              this.client.respondPermission(msg.requestId, {
                outcome: "selected",
                optionId: msg.optionId,
              });
            }
          }
          break;
        }
        case "searchWorkspace": {
          const items = await this.indexer.search(msg.query, 24);
          this.postMessage({
            type: "workspaceSearchResults",
            requestId: msg.requestId,
            items,
          });
          break;
        }
        case "attachActiveFile": {
          await this.attachActiveFileToComposer();
          break;
        }
        case "attachSelection": {
          await this.attachSelectionToComposer();
          break;
        }
        case "openFile": {
          await this.openWorkspaceFile(msg.path, msg.line);
          break;
        }
        case "refreshQuota": {
          await this.fetchAboutSilently();
          break;
        }
        case "openQuotaStatsTerminal": {
          this.openQuotaStatsInTerminal();
          break;
        }
        case "restartCli": {
          await this.restartCli();
          break;
        }
        case "restartExtension": {
          await vscode.commands.executeCommand("workbench.action.restartExtensionHost");
          break;
        }
        case "reloadWindow": {
          await vscode.commands.executeCommand("workbench.action.reloadWindow");
          break;
        }
      }
    } catch (err) {
      this.notifyError(
        this.locText(
          `Message handling error (${msg.type}): ${formatError(err)}`,
          `Lỗi xử lý tin nhắn (${msg.type}): ${formatError(err)}`,
          `メッセージ処理エラー (${msg.type}): ${formatError(err)}`
        )
      );
    }
  }

  private async ensureConnected(forceRestart: boolean = false): Promise<void> {
    if (this.disposed) return;
    if (!forceRestart && this.client?.isRunning && this.currentSessionId) {
      return;
    }
    if (this.startupPromise) {
      return this.startupPromise;
    }

    this.startupPromise = (async () => {
      let client: GeminiAcpClient | null = null;
      try {
        const cwd = this.getEffectiveCwd();

        // 既存プロセスが稼働中かつ sessionId のみ欠落している場合は二重起動せず再利用を試みる
        if (!forceRestart && this.client?.isRunning && !this.currentSessionId) {
          try {
            const reuseRes = await this.client.newSession(cwd);
            if (this.disposed || !this.client?.isRunning) return;
            await this.applyDefaultSettingsForSession(reuseRes);
            if (this.disposed || !this.client?.isRunning) return;
            this.applySessionResult(reuseRes, true, t(this.getUiLocale(), "defaultNewChatTitle"));
            this.setStatus("ready");
            this.updatePhase("idle");
            this.syncProcessPolling();
            return;
          } catch {
            // 再利用に失敗した場合は既存プロセスを確実に終了してから再起動する
          }
        }

        // 単一インスタンス保証: 新規起動前にこのウィンドウの既存 ACP プロセスを確実に終了する
        if (this.client) {
          const prevClient = this.client;
          this.client = null;
          await prevClient.forceKillTree();
          if (this.disposed) return;
        }

        this.setStatus("starting", t(this.getUiLocale(), "bootStep1"));
        this.updatePhase("starting", t(this.getUiLocale(), "bootStep1"));
        const config = vscode.workspace.getConfiguration("geminiCliChat");
        const cliPath = config.get<string>("cliPath", "");
        const defaultApprovalMode = config.get<string>("defaultApprovalMode", "auto");
        const skipPermissions =
          config.get<boolean>("dangerouslySkipPermissions", false) ||
          isNoQuestionApprovalMode(defaultApprovalMode);
        const resolved = resolveGeminiCliCommand(
          cliPath,
          process.env,
          process.platform,
          process.execPath,
          defaultApprovalMode,
          { skipPermissions }
        );

        this.outputChannel.appendLine(
          `[ACP] 起動中: ${resolved.command} ${resolved.args.join(" ")} (${resolved.resolvedFrom}) cwd=${cwd}`
        );

        const nextClient = new GeminiAcpClient({
          command: resolved.command,
          args: resolved.args,
          cwd,
          useShell: resolved.useShell,
        });
        this.lastCliWorkspaceRoot = cwd;
        client = nextClient;
        this.client = nextClient;

        nextClient.on("sessionUpdate", (payload: { sessionId: string; update: AcpSessionUpdatePayload }) => {
          if (this.client !== nextClient) return;
          this.handleSessionUpdate(payload.sessionId, payload.update);
        });

        nextClient.on("permissionRequest", (event: AcpPermissionEvent) => {
          if (this.client !== nextClient) return;
          if (this.isTurboMode()) {
            const optionId = pickAutoApprovePermissionOption(event.options);
            if (optionId) {
              nextClient.respondPermission(event.requestId, {
                outcome: "selected",
                optionId,
              });
              this.outputChannel.appendLine(
                `[Turbo] Auto-approved permission: ${event.toolCall.title} (${optionId})`
              );
              return;
            }
          }
          this.pendingPermissionIds.add(event.requestId);
          if (normalizeApprovalModeId(this.currentModeId) === "yolo") {
            this.restoreYoloAfterPermission = true;
            this.yoloRestoreAttempts = 0;
          }
          this.updatePhase(
            "waiting",
            this.locText(
              `Waiting for approval: ${event.toolCall.title}`,
              `Chờ xác nhận: ${event.toolCall.title}`,
              `承認待ち: ${event.toolCall.title}`
            )
          );
          this.postMessage({
            type: "permissionRequest",
            request: {
              requestId: event.requestId,
              sessionId: event.sessionId,
              toolCall: event.toolCall,
              options: event.options,
            },
          });
        });

        nextClient.on("stderr", (text: string) => {
          this.outputChannel.appendLine(`[stderr] ${text.trim()}`);
        });

        nextClient.on("log", (text: string) => {
          this.outputChannel.appendLine(`[stdout] ${text}`);
        });

        nextClient.on("error", (err: Error) => {
          this.outputChannel.appendLine(`[error] ${err.message}`);
          if (this.client !== nextClient) return;
          this.setStatus("error", err.message);
          this.updatePhase("error", err.message);
        });

        nextClient.on("exit", ({ code, signal }: { code: number | null; signal: string | null }) => {
          this.outputChannel.appendLine(`[exit] code=${code} signal=${signal}`);
          if (this.client === nextClient) {
            this.client = null;
            this.clearCancelTimer();
            this.isSendingPrompt = false;
            this.isCancelling = false;
            this.cancelAttempted = false;
            this.activeTools.clear();
            this.turnStartedAt = null;
            this.baselineChildPids.clear();
            this.latestDescendants = [];
            this.killingChildPids.clear();
            this.syncProcessPolling();
            const exitMessage =
              code === 0
                ? this.locText(
                    "Antigravity CLI exited.",
                    "Antigravity CLI đã thoát.",
                    "Antigravity CLI は終了しました。"
                  )
                : this.locText(
                    `Antigravity CLI exited unexpectedly (code=${code ?? "null"}).`,
                    `Antigravity CLI thoát bất thường (code=${code ?? "null"}).`,
                    `Antigravity CLI が予期せず終了しました (code=${code ?? "null"})。`
                  );
            this.setStatus("stopped", exitMessage);
            this.updatePhase("stopped", exitMessage);
          }
        });

        await nextClient.start();
        if (this.disposed || this.client !== nextClient) {
          nextClient.dispose();
          return;
        }
        this.setStatus("starting", t(this.getUiLocale(), "bootStep2"));
        this.updatePhase("starting", t(this.getUiLocale(), "bootStep2"));
        const initRes = await nextClient.initialize();
        if (this.disposed || this.client !== nextClient) {
          nextClient.dispose();
          return;
        }
        this.outputChannel.appendLine(
          `[ACP] 初期化完了 v${initRes.agentInfo?.version ?? "不明"}`
        );

        this.setStatus("starting", t(this.getUiLocale(), "bootStep3"));
        this.updatePhase("starting", t(this.getUiLocale(), "bootStep3"));
        const sessionRes = await nextClient.newSession(cwd);
        if (this.disposed || this.client !== nextClient) {
          nextClient.dispose();
          return;
        }
        await this.applyDefaultSettingsForSession(sessionRes);
        if (this.disposed || this.client !== nextClient) {
          nextClient.dispose();
          return;
        }
        this.applySessionResult(sessionRes, true, t(this.getUiLocale(), "defaultNewChatTitle"));
        this.setStatus("ready");
        if (this.skillsNeedsRestart) {
          this.skillsNeedsRestart = false;
          this.postMessage({
            type: "skillsUpdated",
            skillsState: this.buildSkillsStateSnapshot(),
          });
        }
        await this.captureBaselineChildPids();
        this.updatePhase("idle");
        this.syncProcessPolling();

        // セッション開始直後にバックグラウンドでアカウント・Tier 情報を取得する
        void this.fetchAboutSilently();
      } catch (err) {
        const message = formatError(err);
        this.outputChannel.appendLine(`[起動エラー] ${message}`);
        if (client && this.client === client) {
          this.client = null;
          client.dispose();
          this.setStatus("error", message);
          this.updatePhase("error", message);
        } else if (client) {
          client.dispose();
        } else if (!this.client) {
          this.setStatus("error", message);
          this.updatePhase("error", message);
        }
      }
    })();

    try {
      await this.startupPromise;
    } finally {
      this.startupPromise = null;
    }
  }

  private async handleSendPrompt(
    text: string,
    images: ImageAttachmentInput[],
    tags: ContextTag[]
  ): Promise<void> {
    if (this.isSendingPrompt || this.isPreparingPrompt) {
      this.enqueuePrompt(text, images, tags);
      return;
    }

    this.isPreparingPrompt = true;
    try {
      if (this.silentAboutPromise) {
        await this.silentAboutPromise;
      }

      if (this.isSendingPrompt) {
        this.enqueuePrompt(text, images, tags);
        return;
      }

      await this.ensureConnected();
      if (this.isSendingPrompt) {
        this.enqueuePrompt(text, images, tags);
        return;
      }
      if (!this.client?.isRunning || !this.currentSessionId) {
        this.notifyError(
          this.locText(
            "Antigravity CLI is not ready. Please restart the CLI.",
            "Antigravity CLI chưa sẵn sàng. Vui lòng khởi động lại CLI.",
            "Antigravity CLI が準備できていません。CLI を再起動してください。"
          )
        );
        return;
      }

      const trimmed = text.trim();
      if (!trimmed && images.length === 0 && tags.length === 0) {
        return;
      }

      // 送信開始時点でフラグを立ててから await 以降の再入を防ぐ
      this.isSendingPrompt = true;
      this.isPreparingPrompt = false;
      this.isQueuePaused = false;
    } finally {
      this.isPreparingPrompt = false;
    }

    const trimmed = text.trim();
    const isSlashCommand = trimmed.startsWith("/") || trimmed.startsWith("$");
    const cpMgr = !isSlashCommand ? this.getCheckpointManager() : null;
    const checkpointId = cpMgr ? cpMgr.beginPrompt(trimmed) : undefined;
    let cpFinalized = false;
    const finalizeCheckpointNow = () => {
      if (!cpMgr || !checkpointId || cpFinalized) return undefined;
      cpFinalized = true;
      const summary = cpMgr.finalizePrompt(checkpointId);
      this.postCheckpointsUpdated();
      return summary;
    };

    // 送信したプロンプトをタイムラインへ即座に表示する（PDF/長文の巨大データはエコー側で省略）
    const echoTags = tags.map(({ content: _c, blob: _b, ...rest }) => rest);
    this.postMessage({
      type: "userEcho",
      text,
      images,
      tags: echoTags,
      checkpointId,
    });
    this.postMessage({
      type: "assistantStart",
      modelId: this.currentModelId,
      modelLabel: this.getModelDisplayLabel(this.currentModelId),
    });

    const activeSessionId = this.currentSessionId!;
    const preTurnPids = new Set<number>(this.baselineChildPids);
    for (const d of this.latestDescendants) {
      if (d.role === "mcp") {
        preTurnPids.add(d.pid);
      }
    }

    this.isCancelling = false;
    this.cancelAttempted = false;
    this.turnStartedAt = Date.now();
    this.activeTools.clear();
    this.updatePhase("waiting", t(this.getUiLocale(), "phaseWaiting"));
    this.syncProcessPolling();
    this.quotaTracker.clearWarning();
    let turnStopReason = "end_turn";

    try {
      this.orchestrator.syncPolicyToWorkspace(true);
      const langSettings = this.getReplyLanguageSettings();
      const activeLeases = this.orchestrator.getActiveLeasedPaths();
      const lockNotice =
        activeLeases.length > 0
          ? `\n\n[ACTIVE TEAM AI LOCKS — DO NOT MODIFY THESE FILES: ${activeLeases
              .flatMap((l) => l.paths.map((p) => `${p} (${l.taskId})`))
              .join(", ")}]`
          : "";
      const promptTextForCli =
        applyReplyLanguageToPromptText(
          text,
          langSettings.mode,
          langSettings.custom,
          this.getPermissionPolicy()
        ) + lockNotice;
      const blocks = buildPromptBlocks(
        promptTextForCli,
        images,
        tags,
        this.indexer.getWorkspaceRoot()
      );
      const response = await this.client.prompt(activeSessionId, blocks);
      turnStopReason = response.stopReason;
      if (this.currentSessionId !== activeSessionId) {
        return;
      }
      const quota = this.quotaTracker.recordPromptCompletion(response, !isSlashCommand);
      if (!isSlashCommand) {
        this.recordPromptInSessionHistory(
          activeSessionId,
          trimmed ||
            this.locText("[Image / Attachment]", "[Ảnh / Tệp đính kèm]", "[画像 / 添付ファイル]")
        );
      }

      const modelsUsed = (response._meta?.quota?.model_usage ?? [])
        .map((m) => m.model)
        .filter((m): m is string => Boolean(m));
      const inputTokens = response.usage?.inputTokens ?? 0;
      const outputTokens = response.usage?.outputTokens ?? 0;
      const totalTokens = response.usage?.totalTokens ?? inputTokens + outputTokens;

      const cpSummary = finalizeCheckpointNow();
      this.postMessage({ type: "quotaUpdated", quota });
      this.postMessage({
        type: "turnComplete",
        stopReason: response.stopReason,
        modelsUsed: modelsUsed.length > 0 ? modelsUsed : [this.currentModelId],
        turnTokens:
          totalTokens > 0
            ? { input: inputTokens, output: outputTokens, total: totalTokens }
            : undefined,
        changedFiles: cpSummary?.files,
        checkpointId,
      });
    } catch (err) {
      turnStopReason = "error";
      if (this.currentSessionId !== activeSessionId) {
        return;
      }
      const cpSummary = finalizeCheckpointNow();
      const errMsg = formatError(err);
      const quota = this.quotaTracker.recordPossibleQuotaError(errMsg);
      this.postMessage({ type: "quotaUpdated", quota });
      this.postMessage({
        type: "turnComplete",
        stopReason: "error",
        error: errMsg,
        modelsUsed: [this.currentModelId],
        changedFiles: cpSummary?.files,
        checkpointId,
      });
    } finally {
      finalizeCheckpointNow();
      if (this.currentSessionId === activeSessionId) {
        const shouldSweep =
          this.isCancelling || this.cancelAttempted || turnStopReason === "cancelled";
        this.clearCancelTimer();
        this.isSendingPrompt = false;
        this.isCancelling = false;
        this.cancelAttempted = false;
        this.turnStartedAt = null;
        this.activeTools.clear();
        // ターン終了時に未応答の許可リクエスト ID が残らないよう掃除する
        // （応答直後の YOLO 復元ウィンドウは lastPermissionResponseAt で維持）
        this.pendingPermissionIds.clear();
        this.updatePhase(this.client?.isRunning ? "idle" : "stopped");
        this.syncProcessPolling();
        if (shouldSweep && this.client?.isRunning) {
          void this.sweepTurnChildProcesses(preTurnPids);
        } else {
          void this.refreshDescendantProcesses(true);
        }

        // 応答完了後、キューに待機中のプロンプトがあれば自動的に次を実行する
        // （手動キャンセルまたはエラー終了時は安全のためキューの自動実行を停止する）
        const canAutoRunNext = shouldAutoRunNextQueuedPrompt({
          shouldSweep,
          stopReason: turnStopReason,
          queueLength: this.promptQueue.length,
          isClientRunning: Boolean(this.client?.isRunning),
          sameSession: this.currentSessionId === activeSessionId,
        });
        if (canAutoRunNext) {
          this.isQueuePaused = false;
          const next = this.promptQueue.shift()!;
          this.postQueueUpdated();
          void this.handleSendPrompt(next.text, next.images, next.tags);
        } else if (
          (turnStopReason === "error" || shouldSweep) &&
          this.promptQueue.length > 0 &&
          this.currentSessionId === activeSessionId
        ) {
          this.isQueuePaused = true;
          this.postQueueUpdated();
          if (turnStopReason === "error") {
            this.notifyError(
              t(this.getUiLocale(), "queuePausedNotice")
            );
          }
        }
      }
    }
  }

  private enqueuePrompt(
    text: string,
    images: ImageAttachmentInput[],
    tags: ContextTag[]
  ): void {
    const trimmed = text.trim();
    if (!trimmed && images.length === 0 && tags.length === 0) {
      return;
    }
    const queueItem: QueuedPromptItem = {
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      text,
      images,
      tags,
      createdAt: Date.now(),
    };
    this.promptQueue.push(queueItem);
    this.postQueueUpdated();
  }

  private postQueueUpdated(): void {
    this.postMessage({
      type: "queueUpdated",
      queue: this.promptQueue.map(buildQueuedPromptSummary),
      paused: this.isQueuePaused,
    });
  }

  private handleResumeQueue(): void {
    if (this.isSendingPrompt || this.isPreparingPrompt) {
      return;
    }
    if (this.promptQueue.length === 0) {
      if (this.isQueuePaused) {
        this.isQueuePaused = false;
        this.postQueueUpdated();
      }
      return;
    }
    this.isQueuePaused = false;
    const next = this.promptQueue.shift()!;
    this.postQueueUpdated();
    void this.handleSendPrompt(next.text, next.images, next.tags);
  }

  private handleUpdateQueueItem(id: string, nextText: string): void {
    const result = updateQueuedPromptText(this.promptQueue, id, nextText);
    if (result.status === "not_found") {
      this.postQueueUpdated();
      this.notifyError(
        this.locText(
          "This message has already started sending and cannot be edited.",
          "Tin nhắn này đã bắt đầu gửi nên không thể chỉnh sửa.",
          "このメッセージはすでに送信開始されたため編集できません。"
        )
      );
      return;
    }
    if (result.status === "empty") {
      this.postQueueUpdated();
      this.notifyError(
        this.locText(
          "Cannot save an empty message (click the trash icon to remove it).",
          "Tin nhắn trống nên không thể lưu (dùng biểu tượng thùng rác nếu muốn xóa).",
          "メッセージが空のため保存できません（削除する場合はゴミ箱アイコンを押してください）。"
        )
      );
      return;
    }
    this.promptQueue = result.queue;
    this.postQueueUpdated();
  }

  private handleRemoveQueueItem(id: string): void {
    const nextQueue = this.promptQueue.filter((item) => item.id !== id);
    if (nextQueue.length === this.promptQueue.length) {
      return;
    }
    this.promptQueue = nextQueue;
    if (this.promptQueue.length === 0) {
      this.isQueuePaused = false;
    }
    this.postQueueUpdated();
  }

  private handleClearQueue(): void {
    if (this.promptQueue.length === 0 && !this.isQueuePaused) return;
    this.promptQueue = [];
    this.isQueuePaused = false;
    this.postQueueUpdated();
  }

  private resetPermissionModeGuard(): void {
    this.pendingPermissionIds.clear();
    this.restoreYoloAfterPermission = false;
    this.lastPermissionResponseAt = 0;
    this.yoloRestoreAttempts = 0;
    this.lastYoloRestoreAt = 0;
  }

  private handleIncomingModeUpdate(modeId: string): void {
    if (!modeId) return;
    if (this.isUserSettingMode) {
      return;
    }
    if (
      normalizeApprovalModeId(this.currentModeId).toLowerCase() === "turbo" &&
      !isNoQuestionApprovalMode(modeId)
    ) {
      this.outputChannel.appendLine(
        `[Turbo] Ignoring unsolicited CLI mode downgrade (${modeId}); staying in Turbo mode.`
      );
      this.currentModeId = "turbo";
      this.postMessage({ type: "modeUpdated", modeId: "turbo" });
      return;
    }
    const now = Date.now();
    if (
      shouldPreventYoloDowngrade({
        currentModeId: this.currentModeId,
        incomingModeId: modeId,
        restoreYoloAfterPermission: this.restoreYoloAfterPermission,
        hasPendingPermission: this.pendingPermissionIds.size > 0,
        lastPermissionResponseAt: this.lastPermissionResponseAt,
        now,
      })
    ) {
      this.outputChannel.appendLine(
        `[ACP] 許可処理後の自動モード変更 (${modeId}) を検知したため YOLO モードを維持します。`
      );
      this.currentModeId = "yolo";
      this.postMessage({ type: "modeUpdated", modeId: "yolo" });
      if (
        this.client?.isRunning &&
        this.currentSessionId &&
        shouldAttemptYoloRestore({
          attempts: this.yoloRestoreAttempts,
          lastAttemptAt: this.lastYoloRestoreAt,
          now,
        })
      ) {
        this.yoloRestoreAttempts++;
        this.lastYoloRestoreAt = now;
        void this.client.setMode(this.currentSessionId, "yolo").catch((err) => {
          this.outputChannel.appendLine(
            `[ACP] YOLO モードの復元失敗: ${formatError(err)}`
          );
        });
      }
      return;
    }

    this.currentModeId = modeId;
    this.postMessage({ type: "modeUpdated", modeId });
  }

  private async handleLoadSession(sessionId: string): Promise<void> {
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      this.notifyError(
        this.locText(
          "No valid session ID found.",
          "Không tìm thấy ID phiên hợp lệ.",
          "有効なセッション ID が見つかりませんでした。"
        )
      );
      return;
    }
    if (this.silentAboutPromise) {
      await this.silentAboutPromise;
    }
    if (this.isSendingPrompt) {
      this.notifyError(
        this.locText(
          "Cannot switch sessions while a response is in progress.",
          "Không thể chuyển phiên khi đang xử lý phản hồi.",
          "応答処理中はセッションを切り替えられません。"
        )
      );
      return;
    }
    await this.ensureConnected();
    if (!this.client?.isRunning) return;

    this.loadingSessionId = sessionId;
    this.bufferedHistoryUpdates = [];
    try {
      const res = await this.client.loadSession(sessionId, this.getEffectiveCwd());
      const buffered = [...this.bufferedHistoryUpdates];
      this.bufferedHistoryUpdates = [];
      this.loadingSessionId = null;

      const normalizedRes: AcpSessionResult = {
        ...res,
        sessionId: res.sessionId || sessionId,
      };
      const existingTitle = this.getSavedSessions().find(
        (s) => s.sessionId === normalizedRes.sessionId
      )?.title;
      this.handleClearQueue();
      this.resetPermissionModeGuard();
      this.applySessionResult(
        normalizedRes,
        true,
        existingTitle || t(this.getUiLocale(), "restoredSessionTitle"),
        Boolean(existingTitle || buffered.length > 0)
      );
      this.replayLoadedHistory(buffered);
      this.postMessage({ type: "quotaUpdated", quota: this.quotaTracker.getState() });
      void this.fetchAboutSilently();
    } catch (err) {
      const errMsg = formatError(err);
      if (isMissingCliSessionError(errMsg)) {
        const existingTitle = this.getSavedSessions().find(
          (s) => s.sessionId === sessionId
        )?.title;
        const removed = removeSessionById(this.getSavedSessions(), sessionId);
        if (removed.removed) {
          await this.context.workspaceState.update(SESSIONS_KEY, removed.sessions);
          this.postMessage({ type: "sessionsUpdated", sessions: removed.sessions });
        }
        this.notifyError(
          this.locText(
            `History file for session '${existingTitle || sessionId}' was not found and has been removed from the list.`,
            `Không tìm thấy lịch sử của phiên '${existingTitle || sessionId}' nên đã xóa khỏi danh sách.`,
            `セッション '${existingTitle || sessionId}' の履歴ファイルが見つからないため一覧から削除しました。`
          )
        );
      } else {
        this.notifyError(
          this.locText(
            `Failed to load session ${sessionId}: ${errMsg}`,
            `Không thể tải phiên ${sessionId}: ${errMsg}`,
            `セッション ${sessionId} を読み込めませんでした: ${errMsg}`
          )
        );
      }
    } finally {
      this.loadingSessionId = null;
      this.bufferedHistoryUpdates = [];
    }
  }

  private async handleRenameSession(
    sessionId: string,
    providedTitle?: string
  ): Promise<void> {
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      return;
    }
    const list = this.getSavedSessions();
    const target = list.find((s) => s.sessionId === sessionId);
    if (!target) {
      this.notifyError(
        this.locText(
          "Session to rename was not found.",
          "Không tìm thấy phiên cần đổi tên.",
          "名前を変更する対象のセッションが見つかりません。"
        )
      );
      return;
    }

    let nextTitle = typeof providedTitle === "string" ? providedTitle.trim() : "";
    if (providedTitle === undefined) {
      const input = await vscode.window.showInputBox({
        title: this.locText("Rename chat", "Đổi tên cuộc trò chuyện", "チャット名の変更"),
        prompt: this.locText(
          "Enter a new chat name",
          "Nhập tên mới cho cuộc trò chuyện",
          "新しいチャット名を入力してください"
        ),
        value: target.title || "",
        valueSelection: [0, (target.title || "").length],
        validateInput: (val) => {
          const trimmed = val.trim();
          if (trimmed.length === 0) {
            return this.locText(
              "Please enter a chat name.",
              "Vui lòng nhập tên cuộc trò chuyện.",
              "チャット名を入力してください。"
            );
          }
          if (
            trimmed === DEFAULT_NEW_CHAT_TITLE ||
            trimmed === t(this.getUiLocale(), "defaultNewChatTitle")
          ) {
            return this.locText(
              "Please enter a name other than the default.",
              "Vui lòng nhập tên khác tên mặc định.",
              "既定名以外の名前を入力してください。"
            );
          }
          return null;
        },
      });
      if (input === undefined) return;
      nextTitle = input.trim();
    }
    if (
      !nextTitle ||
      nextTitle === DEFAULT_NEW_CHAT_TITLE ||
      nextTitle === t(this.getUiLocale(), "defaultNewChatTitle")
    ) {
      return;
    }

    // 入力待機中に他処理で履歴が更新された場合も取りこぼさないよう再取得してから反映する
    const latestList = this.getSavedSessions();
    const latestTarget = latestList.find((s) => s.sessionId === sessionId);
    if (!latestTarget) {
      this.notifyError(
        this.locText(
          "Session to rename was not found.",
          "Không tìm thấy phiên cần đổi tên.",
          "名前を変更する対象のセッションが見つかりません。"
        )
      );
      return;
    }
    latestTarget.title = nextTitle;
    await this.context.workspaceState.update(SESSIONS_KEY, latestList);
    this.postMessage({ type: "sessionsUpdated", sessions: latestList });
  }

  private async handleDeleteSession(sessionId: string): Promise<void> {
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      return;
    }
    const removed = removeSessionById(this.getSavedSessions(), sessionId);
    if (!removed.removed) return;
    await this.context.workspaceState.update(SESSIONS_KEY, removed.sessions);
    this.postMessage({ type: "sessionsUpdated", sessions: removed.sessions });
  }

  private async handleSetModel(modelId: string): Promise<void> {
    await this.ensureConnected();
    if (!this.client?.isRunning || !this.currentSessionId) return;
    try {
      await this.client.setModel(this.currentSessionId, modelId);
      this.currentModelId = modelId;
      await this.context.globalState.update(LAST_MODEL_KEY, modelId);
      this.postMessage({ type: "modelUpdated", modelId });
      this.persistCurrentSessionMeta();
      void this.fetchAboutSilently();
    } catch (err) {
      this.notifyError(
        this.locText(
          `Failed to switch to model '${modelId}': ${formatError(err)}`,
          `Không thể chuyển sang model '${modelId}': ${formatError(err)}`,
          `モデル '${modelId}' へ切り替えできません: ${formatError(err)}`
        )
      );
      this.postMessage({ type: "modelUpdated", modelId: this.currentModelId });
    }
  }

  private isTurboMode(): boolean {
    return (
      isNoQuestionApprovalMode(this.currentModeId) ||
      this.getPermissionPolicy().turboNoQuestion === true
    );
  }

  private ensureTurboInModes(modes: ModeOption[]): ModeOption[] {
    if (modes.some((m) => normalizeApprovalModeId(m.id).toLowerCase() === "turbo")) {
      return modes;
    }
    const next = [...modes];
    const autoIdx = next.findIndex((m) => normalizeApprovalModeId(m.id).toLowerCase() === "auto");
    const turboEntry: ModeOption = { id: "turbo", name: "Turbo" };
    if (autoIdx >= 0) {
      next.splice(autoIdx + 1, 0, turboEntry);
    } else {
      next.push(turboEntry);
    }
    return next;
  }

  private async handleSetMode(modeId: string): Promise<void> {
    await this.ensureConnected();
    if (!this.client?.isRunning || !this.currentSessionId) return;
    this.resetPermissionModeGuard();
    this.isUserSettingMode = true;
    try {
      const normalized = normalizeApprovalModeId(modeId).toLowerCase();
      if (normalized === "turbo") {
        const cliMode =
          this.modes.find((m) => normalizeApprovalModeId(m.id).toLowerCase() === "yolo")?.id ??
          this.modes.find((m) => normalizeApprovalModeId(m.id).toLowerCase() === "auto")?.id;
        if (cliMode) {
          await this.client.setMode(this.currentSessionId, cliMode);
        }
        this.currentModeId = "turbo";
        const config = vscode.workspace.getConfiguration("geminiCliChat");
        await config.update("defaultApprovalMode", "turbo", vscode.ConfigurationTarget.Global);
        this.orchestrator.syncPolicyToWorkspace();
        const nextPolicy = this.getPermissionPolicy();
        const langMode = normalizeReplyLanguageMode(config.get<string>("replyLanguage", "en"));
        const langCustom = config.get<string>("replyLanguageCustom", "");
        const globalGeminiMd = syncGlobalGeminiMdLanguage(langMode, langCustom, undefined, "", nextPolicy);
        this.postMessage({ type: "permissionPolicyUpdated", permissionPolicy: nextPolicy });
        this.postMessage({ type: "globalGeminiMdUpdated", globalGeminiMd });
        this.postMessage({ type: "modeUpdated", modeId: "turbo" });
        return;
      }
      await this.client.setMode(this.currentSessionId, modeId);
      this.currentModeId = modeId;
      const config = vscode.workspace.getConfiguration("geminiCliChat");
      const currentDefault = config.get<string>("defaultApprovalMode", "auto").trim().toLowerCase();
      if (currentDefault === "turbo") {
        const nextDefault = normalizeApprovalModeId(modeId);
        await config.update("defaultApprovalMode", nextDefault, vscode.ConfigurationTarget.Global);
      }
      this.orchestrator.syncPolicyToWorkspace();
      const nextPolicy = this.getPermissionPolicy();
      const langMode = normalizeReplyLanguageMode(config.get<string>("replyLanguage", "en"));
      const langCustom = config.get<string>("replyLanguageCustom", "");
      const globalGeminiMd = syncGlobalGeminiMdLanguage(langMode, langCustom, undefined, "", nextPolicy);
      this.postMessage({ type: "permissionPolicyUpdated", permissionPolicy: nextPolicy });
      this.postMessage({ type: "globalGeminiMdUpdated", globalGeminiMd });
      this.postMessage({ type: "modeUpdated", modeId });
    } catch (err) {
      this.notifyError(
        this.locText(
          `Failed to switch to approval mode '${modeId}': ${formatError(err)}`,
          `Không thể chuyển sang chế độ duyệt '${modeId}': ${formatError(err)}`,
          `承認モード '${modeId}' へ切り替えできません: ${formatError(err)}`
        )
      );
      this.postMessage({ type: "modeUpdated", modeId: this.currentModeId });
    } finally {
      this.isUserSettingMode = false;
    }
  }

  private async fetchAboutSilently(): Promise<void> {
    if (this.silentAboutPromise) {
      return this.silentAboutPromise;
    }

    this.silentAboutPromise = (async () => {
      // Prefer direct `agy usage` CLI call — works even when ACP is stopped/busy and returns exact 5h/weekly TSV
      try {
        const config = vscode.workspace.getConfiguration("geminiCliChat");
        const resolved = resolveGeminiCliCommand(config.get<string>("cliPath", ""));
        const stdout = await new Promise<string>((resolve, reject) => {
          execFile(
            resolved.command,
            ["usage"],
            { timeout: 10000, windowsHide: true, encoding: "utf8" },
            (err, out) => {
              if (err && !out) reject(err);
              else resolve(String(out || ""));
            }
          );
        });
        if (stdout.trim()) {
          const quota = this.quotaTracker.updateAgyUsage(stdout);
          this.postMessage({ type: "quotaUpdated", quota });
          return;
        }
      } catch (err) {
        this.outputChannel.appendLine(`[agy usage] ${formatError(err)}`);
      }

      if (!this.client?.isRunning || !this.currentSessionId || this.isSendingPrompt) {
        return;
      }
      this.isSilentAboutFetch = true;
      this.silentAboutBuffer = "";
      try {
        await this.client.prompt(
          this.currentSessionId,
          [{ type: "text", text: "/usage" }],
          10000
        );
        if (this.silentAboutBuffer.trim()) {
          const quota = this.quotaTracker.updateAgyUsage(this.silentAboutBuffer);
          this.postMessage({ type: "quotaUpdated", quota });
        }
      } catch (err) {
        this.outputChannel.appendLine(`[usage] ${formatError(err)}`);
      } finally {
        this.isSilentAboutFetch = false;
        this.silentAboutBuffer = "";
      }
    })();

    try {
      await this.silentAboutPromise;
    } finally {
      this.silentAboutPromise = null;
    }
  }

  private handleSessionUpdate(
    sessionId: string,
    update: AcpSessionUpdatePayload
  ): void {
    const isForLoading = Boolean(this.loadingSessionId && sessionId === this.loadingSessionId);
    if (!isForLoading && this.currentSessionId && sessionId && sessionId !== this.currentSessionId) {
      return;
    }

    if (isForLoading) {
      if (
        update.sessionUpdate === "user_message_chunk" ||
        update.sessionUpdate === "agent_thought_chunk" ||
        update.sessionUpdate === "agent_message_chunk" ||
        update.sessionUpdate === "tool_call" ||
        update.sessionUpdate === "tool_call_update"
      ) {
        this.bufferedHistoryUpdates.push(update);
        return;
      }
    }

    if (update.sessionUpdate === "agent_message_chunk") {
      const text = (update as { content?: { text?: string } }).content?.text;
      if (typeof text === "string" && text.length > 0) {
        // モード変更時に Gemini CLI が送出するシステムチャンクは回答や /about バッファへ混入させない
        const modeUpdateId = parseModeUpdateChunk(text);
        if (modeUpdateId) {
          this.handleIncomingModeUpdate(modeUpdateId);
          return;
        }
        if (this.isSilentAboutFetch) {
          this.silentAboutBuffer += text;
          return;
        }
        if (!this.isSendingPrompt) {
          return;
        }
        if (
          !this.isCancelling &&
          this.activeTools.size === 0 &&
          this.currentPhase !== "answering"
        ) {
          this.updatePhase("answering", t(this.getUiLocale(), "phaseAnswering"));
        }
        this.postMessage({ type: "messageChunk", text });
      }
      return;
    }

    if (this.isSilentAboutFetch) {
      return;
    }

    switch (update.sessionUpdate) {
      case "agent_thought_chunk": {
        if (!this.isSendingPrompt) return;
        const text = (update as { content?: { text?: string } }).content?.text;
        if (typeof text === "string" && text.length > 0) {
          if (
            !this.isCancelling &&
            this.activeTools.size === 0 &&
            this.currentPhase !== "thinking"
          ) {
            this.updatePhase("thinking", t(this.getUiLocale(), "phaseThinking"));
          }
          this.postMessage({ type: "thoughtChunk", text });
        }
        break;
      }
      case "tool_call":
      case "tool_call_update": {
        if (!this.isSendingPrompt) return;
        const u = update as {
          toolCallId: string;
          status?: "pending" | "in_progress" | "completed" | "failed";
          title?: string;
          kind?: string;
          content?: unknown;
          locations?: Array<{ path: string; line?: number }>;
        };
        const status = u.status || "pending";
        const title =
          u.title || this.locText("Tool execution", "Thực thi công cụ", "ツール実行");
        if (status === "pending" || status === "in_progress") {
          this.activeTools.set(u.toolCallId, {
            toolCallId: u.toolCallId,
            title,
            status,
          });
        } else {
          this.activeTools.delete(u.toolCallId);
        }

        if (!this.isCancelling) {
          if (this.activeTools.size > 0) {
            const firstTool = Array.from(this.activeTools.values())[0];
            this.updatePhase("tooling", firstTool.title);
          } else {
            this.updatePhase("answering", t(this.getUiLocale(), "phaseAnswering"));
          }
        }
        if (update.sessionUpdate === "tool_call") {
          void this.refreshDescendantProcesses(true);
        }

        const toolCall = this.toDisplayToolCall(u);

        // Chat <-> Team AI conflict detection: immediately cancel Chat turn if it collides with an active Team AI lease
        if (!this.isCancelling && this.currentSessionId) {
          const contentTxt = toolCall.contentText || "";
          const conflictMatch = contentTxt.match(/CHAT_TEAM_CONFLICT:\s*File\s*'([^']+)'\s*is currently locked by Team AI task\s*'([^']+)'/i);
          let conflictPath: string | null = conflictMatch ? conflictMatch[1] : null;
          let conflictTask: string | null = conflictMatch ? conflictMatch[2] : null;
          if (!conflictPath && (status === "pending" || status === "in_progress")) {
            const isMutating = /edit|write|create|delete|modify|replace/i.test(`${u.kind || ""} ${u.title || ""}`);
            const activeLeases = this.orchestrator.getActiveLeasedPaths();
            if (isMutating && activeLeases.length > 0 && Array.isArray(u.locations)) {
              const root = this.indexer.getWorkspaceRoot();
              for (const loc of u.locations) {
                const rel = root ? path.relative(root, loc.path).replace(/\\/g, "/") : loc.path;
                for (const lease of activeLeases) {
                  if (lease.paths.some((lp) => pathsMayOverlap(rel, lp))) {
                    conflictPath = rel;
                    conflictTask = lease.taskId;
                    break;
                  }
                }
                if (conflictPath) break;
              }
            }
          }
          if (conflictPath && conflictTask) {
            this.isCancelling = true;
            this.isQueuePaused = true;
            this.postQueueUpdated();
            this.client?.cancel(this.currentSessionId);
            this.postMessage({
              type: "notify",
              level: "error",
              message: t(this.getUiLocale(), "chatTeamConflictNotice", {
                path: conflictPath,
                taskId: conflictTask,
              }),
            });
          }
        }

        this.postMessage({
          type: "toolCallUpdate",
          toolCall,
        });
        break;
      }
      case "plan": {
        if (!this.isSendingPrompt) return;
        const entries = Array.isArray((update as { entries?: unknown[] }).entries)
          ? ((update as { entries: unknown[] }).entries as ExtensionToWebviewMessage & {
              type: "planUpdate";
            } extends { entries: infer E }
              ? E
              : never)
          : [];
        this.postMessage({ type: "planUpdate", entries });
        break;
      }
      case "usage_update": {
        const u = update as { used: number; size: number };
        const quota = this.quotaTracker.updateContextWindow(u.used, u.size);
        this.postMessage({ type: "quotaUpdated", quota });
        break;
      }
      case "available_commands_update": {
        const cmds = Array.isArray(
          (update as { availableCommands?: SlashCommandInfo[] }).availableCommands
        )
          ? (update as { availableCommands: SlashCommandInfo[] }).availableCommands
          : [];
        this.slashCommands = cmds;
        this.postMessage({ type: "commandsUpdate", commands: cmds });
        break;
      }
      case "current_mode_update": {
        const modeId = (update as { currentModeId?: string }).currentModeId;
        if (modeId) {
          this.handleIncomingModeUpdate(modeId);
        }
        break;
      }
      default:
        break;
    }
  }

  private toDisplayToolCall(u: {
    toolCallId: string;
    status?: "pending" | "in_progress" | "completed" | "failed";
    title?: string;
    kind?: string;
    content?: unknown;
    locations?: Array<{ path: string; line?: number }>;
  }) {
    return {
      toolCallId: u.toolCallId,
      title: u.title || this.locText("Tool execution", "Thực thi công cụ", "ツール実行"),
      kind: u.kind,
      status: u.status || "pending",
      contentText: extractDisplayToolContent(u.content, this.getUiLocale()),
      locations: u.locations,
    };
  }

  /** `session/load` 時に CLI から配信される履歴チャンクをタイムラインへ復元描画する */
  private replayLoadedHistory(updates: AcpSessionUpdatePayload[]): void {
    if (updates.length === 0) return;

    let assistantOpen = false;
    const ensureAssistantOpen = () => {
      if (assistantOpen) return;
      assistantOpen = true;
      this.postMessage({
        type: "assistantStart",
        modelId: this.currentModelId,
        modelLabel: this.getModelDisplayLabel(this.currentModelId),
      });
    };
    const closeAssistantIfOpen = () => {
      if (!assistantOpen) return;
      assistantOpen = false;
      this.postMessage({
        type: "turnComplete",
        stopReason: "end_turn",
        modelsUsed: [this.currentModelId],
      });
    };

    for (const update of updates) {
      if (update.sessionUpdate === "user_message_chunk") {
        const text = (update as { content?: { text?: string } }).content?.text;
        if (typeof text === "string" && text.trim()) {
          closeAssistantIfOpen();
          this.postMessage({
            type: "userEcho",
            text,
            images: [],
            tags: [],
          });
        }
        continue;
      }
      if (update.sessionUpdate === "agent_thought_chunk") {
        const text = (update as { content?: { text?: string } }).content?.text;
        if (typeof text === "string" && text.length > 0) {
          ensureAssistantOpen();
          this.postMessage({ type: "thoughtChunk", text });
        }
        continue;
      }
      if (update.sessionUpdate === "agent_message_chunk") {
        const text = (update as { content?: { text?: string } }).content?.text;
        if (typeof text === "string" && text.length > 0) {
          ensureAssistantOpen();
          this.postMessage({ type: "messageChunk", text });
        }
        continue;
      }
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
        ensureAssistantOpen();
        const u = update as {
          toolCallId: string;
          status?: "pending" | "in_progress" | "completed" | "failed";
          title?: string;
          kind?: string;
          content?: unknown;
          locations?: Array<{ path: string; line?: number }>;
        };
        this.postMessage({
          type: "toolCallUpdate",
          toolCall: this.toDisplayToolCall(u),
        });
      }
    }

    closeAssistantIfOpen();
  }

  private applySessionResult(
    res: AcpSessionResult,
    resetTimeline: boolean,
    title: string,
    persistInHistory: boolean = false
  ): void {
    if (typeof res.sessionId === "string" && res.sessionId.trim()) {
      this.currentSessionId = res.sessionId;
    }
    if (res.models?.availableModels) {
      this.models = res.models.availableModels;
    }
    if (res.models?.currentModelId) {
      this.currentModelId = res.models.currentModelId;
    }
    if (res.modes?.availableModes) {
      this.modes = this.ensureTurboInModes(res.modes.availableModes);
    }
    if (res.modes?.currentModeId) {
      this.currentModeId = res.modes.currentModeId;
    }
    const metaTier = res._meta?.antigravity?.tier;
    if (metaTier?.name || metaTier?.id) {
      const quota = this.quotaTracker.updateTierFromMeta(metaTier.name, metaTier.id);
      this.postMessage({ type: "quotaUpdated", quota });
    }

    if (resetTimeline) {
      this.quotaTracker.resetSession();
    }

    if (persistInHistory) {
      this.upsertSessionSummary({
        sessionId: res.sessionId,
        title,
        updatedAt: new Date().toISOString(),
        modelId: this.currentModelId,
      });
    }

    this.postMessage({
      type: "sessionChanged",
      sessionId: res.sessionId,
      sessions: this.getSavedSessions(),
      models: this.models,
      currentModelId: this.currentModelId,
      modes: this.modes,
      currentModeId: this.currentModeId,
      slashCommands: this.slashCommands,
      resetTimeline,
      title,
    });
  }

  private async applyDefaultSettingsForSession(res: AcpSessionResult): Promise<void> {
    if (!this.client?.isRunning) return;
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    const configuredDefaultModel = config.get<string>("defaultModel", "").trim();
    const lastSelectedModel = this.context.globalState.get<string>(LAST_MODEL_KEY, "").trim();
    const defaultModel = configuredDefaultModel || lastSelectedModel;
    const rawDefaultMode = config.get<string>("defaultApprovalMode", "auto").trim();
    const defaultMode = normalizeApprovalModeId(rawDefaultMode);

    if (
      defaultModel &&
      defaultModel !== this.currentModelId &&
      res.models?.availableModels?.some((m) => m.modelId === defaultModel)
    ) {
      try {
        await this.client.setModel(res.sessionId, defaultModel);
        if (res.models) {
          res.models.currentModelId = defaultModel;
        }
        this.currentModelId = defaultModel;
        this.postMessage({ type: "modelUpdated", modelId: defaultModel });
      } catch (err) {
        this.outputChannel.appendLine(
          `[ACP] デフォルトモデル (${defaultModel}) の適用失敗: ${formatError(err)}`
        );
      }
    }

    const targetMode = defaultMode
      ? res.modes?.availableModes?.find(
          (m) => normalizeApprovalModeId(m.id) === defaultMode
        )
      : undefined;
    const sessionCurrentMode = res.modes?.currentModeId;
    if (defaultMode.toLowerCase() === "turbo") {
      const cliMode =
        res.modes?.availableModes?.find((m) => normalizeApprovalModeId(m.id).toLowerCase() === "yolo") ??
        res.modes?.availableModes?.find((m) => normalizeApprovalModeId(m.id).toLowerCase() === "auto");
      if (cliMode && (!sessionCurrentMode || normalizeApprovalModeId(sessionCurrentMode) !== normalizeApprovalModeId(cliMode.id))) {
        try {
          await this.client.setMode(res.sessionId, cliMode.id);
          if (res.modes) {
            res.modes.currentModeId = cliMode.id;
          }
        } catch (err) {
          this.outputChannel.appendLine(
            `[Turbo] Failed to set underlying CLI mode '${cliMode.id}': ${formatError(err)}`
          );
        }
      }
      if (res.modes) {
        res.modes.currentModeId = "turbo";
      }
      this.currentModeId = "turbo";
      this.postMessage({ type: "modeUpdated", modeId: "turbo" });
      this.outputChannel.appendLine("[Turbo] Applied default Turbo (No-question) mode.");
    } else if (
      targetMode &&
      (!sessionCurrentMode ||
        normalizeApprovalModeId(sessionCurrentMode) !== defaultMode)
    ) {
      try {
        await this.client.setMode(res.sessionId, targetMode.id);
        if (res.modes) {
          res.modes.currentModeId = targetMode.id;
        }
        this.currentModeId = targetMode.id;
        this.postMessage({ type: "modeUpdated", modeId: targetMode.id });
        this.outputChannel.appendLine(
          `[ACP] デフォルト承認モード '${targetMode.id}' を適用しました。`
        );
      } catch (err) {
        this.outputChannel.appendLine(
          `[ACP] デフォルト承認モード '${targetMode.id}' の適用失敗: ${formatError(err)}`
        );
      }
    } else if (sessionCurrentMode) {
      this.currentModeId = sessionCurrentMode;
    }
  }

  private getUiLocale(): UiLocale {
    return resolveUiLocale(this.getReplyLanguageSettings().mode);
  }

  private locText(en: string, vi: string, ja: string): string {
    const loc = this.getUiLocale();
    return loc === "vi" ? vi : loc === "ja" ? ja : en;
  }

  private getPermissionPolicy(): PermissionPolicy {
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    return normalizePermissionPolicy({
      allowWorkspaceFiles: config.get<boolean>("allowWorkspaceFiles", true),
      allowOutsideWorkspaceFiles: config.get<boolean>("allowOutsideWorkspaceFiles", false),
      allowFileEdit: config.get<boolean>("allowFileEdit", true),
      allowFileDelete: config.get<boolean>("allowFileDelete", false),
      dbAccessMode: config.get<"readonly" | "readwrite">("dbAccessMode", "readonly"),
      doFirstAskLess: config.get<boolean>("doFirstAskLess", true),
      turboNoQuestion: isNoQuestionApprovalMode(this.currentModeId),
    });
  }

  private async handleSetPermissionPolicy(partial: Partial<PermissionPolicy>): Promise<void> {
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    const next = normalizePermissionPolicy({ ...this.getPermissionPolicy(), ...partial });
    const target = vscode.ConfigurationTarget.Global;
    this.isUpdatingReplyLanguage = true;
    try {
      await config.update("allowWorkspaceFiles", next.allowWorkspaceFiles, target);
      await config.update("allowOutsideWorkspaceFiles", next.allowOutsideWorkspaceFiles, target);
      await config.update("allowFileEdit", next.allowFileEdit !== false, target);
      await config.update("allowFileDelete", next.allowFileDelete === true, target);
      await config.update("dbAccessMode", next.dbAccessMode, target);
      await config.update("doFirstAskLess", next.doFirstAskLess !== false, target);
      this.orchestrator.syncPolicyToWorkspace();
      const mode = normalizeReplyLanguageMode(config.get<string>("replyLanguage", "en"));
      const custom = config.get<string>("replyLanguageCustom", "");
      const globalGeminiMd = syncGlobalGeminiMdLanguage(mode, custom, undefined, "", next);
      this.postMessage({ type: "permissionPolicyUpdated", permissionPolicy: next });
      this.postMessage({ type: "globalGeminiMdUpdated", globalGeminiMd });
    } catch (err) {
      this.notifyError(`Failed to save permission rules: ${formatError(err)}`);
    } finally {
      this.isUpdatingReplyLanguage = false;
    }
  }

  private getGlobalGeminiMdState(): GlobalGeminiMdState {
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    const mode = normalizeReplyLanguageMode(config.get<string>("replyLanguage", "en"));
    const custom = config.get<string>("replyLanguageCustom", "");
    return readGlobalGeminiMdState(mode, custom, undefined, this.getPermissionPolicy());
  }

  private getReplyLanguageSettings(): ReplyLanguageSettings {
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    const mode = normalizeReplyLanguageMode(config.get<string>("replyLanguage", "en"));
    const custom = config.get<string>("replyLanguageCustom", "");
    const mdState = readGlobalGeminiMdState(mode, custom, undefined, this.getPermissionPolicy());
    const geminiMdConflict = detectGeminiMdLanguageConflictText(mdState.customRules, mode);
    return { mode, custom, geminiMdConflict };
  }

  private buildSkillsStateSnapshot(error?: string): SkillsStateSnapshot {
    const root = this.indexer.getWorkspaceRoot();
    if (!root) {
      return {
        hasWorkspace: false,
        skills: [],
        needsRestart: this.skillsNeedsRestart,
        error,
      };
    }
    try {
      return {
        hasWorkspace: true,
        skills: listWorkspaceSkills(root),
        needsRestart: this.skillsNeedsRestart,
        error,
      };
    } catch (err) {
      return {
        hasWorkspace: true,
        skills: [],
        needsRestart: this.skillsNeedsRestart,
        error: formatError(err),
      };
    }
  }

  private async handleSetReplyLanguage(
    rawMode: ReplyLanguageMode,
    rawCustom?: string
  ): Promise<void> {
    const mode = normalizeReplyLanguageMode(rawMode);
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    const prevCustom = config.get<string>("replyLanguageCustom", "");
    const nextCustom = typeof rawCustom === "string" ? rawCustom.trim() : prevCustom;
    const target = vscode.ConfigurationTarget.Global;

    this.isUpdatingReplyLanguage = true;
    let globalGeminiMd: GlobalGeminiMdState;
    try {
      await config.update("replyLanguage", mode, target);
      if (typeof rawCustom === "string") {
        await config.update("replyLanguageCustom", nextCustom, target);
      }

      // グローバル共通ルールの言語ルールと固定 2 ルールも同期更新する
      try {
        globalGeminiMd = syncGlobalGeminiMdLanguage(
          mode,
          nextCustom,
          undefined,
          prevCustom,
          this.getPermissionPolicy()
        );
      } catch (err) {
        const msg = t(resolveUiLocale(mode), "geminiMdSyncError", { err: formatError(err) });
        globalGeminiMd = {
          ...readGlobalGeminiMdState(mode, nextCustom, undefined, this.getPermissionPolicy()),
          error: msg,
        };
      }
    } finally {
      this.isUpdatingReplyLanguage = false;
    }

    this.postMessage({
      type: "replyLanguageUpdated",
      replyLanguage: this.getReplyLanguageSettings(),
    });
    this.postMessage({
      type: "globalGeminiMdUpdated",
      globalGeminiMd,
    });
  }

  private getFolderTrustState(): FolderTrustState {
    const root = this.indexer.getWorkspaceRoot() || null;
    const norm = root ? normalizeTrustPath(root) : "";
    return checkFolderTrust(root, {
      vscodeTrusted: vscode.workspace.isTrusted,
      dismissed: Boolean(norm && this.dismissedTrustFolders.has(norm)),
    });
  }

  private pushFolderTrustState(): void {
    this.postMessage({
      type: "folderTrustUpdated",
      folderTrust: this.getFolderTrustState(),
    });
  }

  private async handleSetFolderTrust(
    decision: "TRUST_FOLDER" | "TRUST_PARENT" | "DISMISS"
  ): Promise<void> {
    const root = this.indexer.getWorkspaceRoot();
    if (!root) return;
    const norm = normalizeTrustPath(root);

    if (decision === "DISMISS") {
      if (norm) this.dismissedTrustFolders.add(norm);
      this.pushFolderTrustState();
      return;
    }

    const current = this.getFolderTrustState();
    const targetFolder = decision === "TRUST_PARENT" ? current.parentPath : root;
    if (!targetFolder) {
      this.postMessage({
        type: "folderTrustUpdated",
        folderTrust: {
          ...current,
          error: t(this.getUiLocale(), "trustNoParentError"),
        },
      });
      return;
    }

    try {
      saveFolderTrustDecision(targetFolder, decision, {
        clearExplicitUntrustFor: decision === "TRUST_PARENT" ? root : undefined,
      });
      if (norm) this.dismissedTrustFolders.delete(norm);
      this.pushFolderTrustState();

      if (this.isSendingPrompt) {
        this.notifyError(t(this.getUiLocale(), "trustSavedNotice"));
        return;
      }
      await this.restartCli();
    } catch (err) {
      this.postMessage({
        type: "folderTrustUpdated",
        folderTrust: {
          ...current,
          error: formatError(err),
        },
      });
    }
  }

  private handleSaveGlobalGeminiMd(customRules: string): void {
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    const mode = normalizeReplyLanguageMode(config.get<string>("replyLanguage", "en"));
    const customLang = config.get<string>("replyLanguageCustom", "");
    try {
      const globalGeminiMd = writeGlobalGeminiMd(
        mode,
        customLang,
        customRules,
        undefined,
        this.getPermissionPolicy()
      );
      this.postMessage({
        type: "globalGeminiMdUpdated",
        globalGeminiMd,
        saved: true,
      });
      this.postMessage({
        type: "replyLanguageUpdated",
        replyLanguage: this.getReplyLanguageSettings(),
      });
    } catch (err) {
      this.postMessage({
        type: "globalGeminiMdError",
        message: t(this.getUiLocale(), "geminiMdSaveError", { err: formatError(err) }),
      });
    }
  }

  private async handleOpenGlobalGeminiMd(): Promise<void> {
    const filePath = getGlobalGeminiMdPath();
    await this.openWorkspaceFile(filePath);
  }

  private handleGetSkillDetail(source: WorkspaceSkillSource, dirName: string): void {
    const root = this.indexer.getWorkspaceRoot();
    if (!root) {
      this.postMessage({
        type: "skillDetailLoaded",
        skill: null,
        error: t(this.getUiLocale(), "skillsNoWorkspace"),
      });
      return;
    }
    try {
      const skill = readWorkspaceSkillDetail(root, source, dirName);
      this.postMessage({ type: "skillDetailLoaded", skill });
    } catch (err) {
      this.postMessage({
        type: "skillDetailLoaded",
        skill: null,
        error: formatError(err),
      });
    }
  }

  private handleSaveSkill(msg: {
    isNew: boolean;
    source?: WorkspaceSkillSource;
    dirName?: string;
    name: string;
    description: string;
    body: string;
  }): void {
    const root = this.indexer.getWorkspaceRoot();
    if (!root) {
      this.postMessage({
        type: "skillSaveError",
        message: t(this.getUiLocale(), "skillSaveNoWorkspace"),
      });
      return;
    }
    try {
      const skill = saveWorkspaceSkill(root, msg);
      this.skillsNeedsRestart = true;
      this.postMessage({
        type: "skillSaved",
        skill,
        skillsState: this.buildSkillsStateSnapshot(),
      });
    } catch (err) {
      this.postMessage({
        type: "skillSaveError",
        message: formatError(err),
      });
    }
  }

  private async handleDeleteSkill(
    source: WorkspaceSkillSource,
    dirName: string,
    name: string,
    alreadyConfirmedInUi: boolean = false
  ): Promise<void> {
    const root = this.indexer.getWorkspaceRoot();
    if (!root) {
      this.notifyError(t(this.getUiLocale(), "skillDeleteNoWorkspace"));
      return;
    }
    if (!alreadyConfirmedInUi) {
      const folderLabel = source === "agents" ? ".agents/skills" : ".gemini/skills";
      const locale = this.getUiLocale();
      const deleteLabel = t(locale, "confirmDeleteBtn");
      const confirmed = await vscode.window.showWarningMessage(
        locale === "vi"
          ? `Xóa vĩnh viễn kỹ năng "${name || dirName}" khỏi ${folderLabel}? (Các tệp phụ cũng sẽ bị xóa.)`
          : locale === "ja"
          ? `スキル「${name || dirName}」をワークスペースの ${folderLabel} から完全に削除しますか？（フォルダ内の補助ファイルも削除されます）`
          : `Permanently delete skill "${name || dirName}" from ${folderLabel}? (Helper files inside the folder will also be deleted.)`,
        { modal: true },
        deleteLabel
      );
      if (confirmed !== deleteLabel) {
        return;
      }
    }
    try {
      deleteWorkspaceSkill(root, source, dirName, name);
      this.skillsNeedsRestart = true;
      this.postMessage({
        type: "skillsUpdated",
        skillsState: this.buildSkillsStateSnapshot(),
      });
    } catch (err) {
      this.notifyError(
        this.locText(
          `Failed to delete skill: ${formatError(err)}`,
          `Không thể xóa kỹ năng: ${formatError(err)}`,
          `スキルを削除できませんでした: ${formatError(err)}`
        )
      );
    }
  }

  private handleSetSkillEnabled(name: string, enabled: boolean): void {
    const root = this.indexer.getWorkspaceRoot();
    if (!root) {
      this.notifyError(t(this.getUiLocale(), "skillToggleNoWorkspace"));
      return;
    }
    try {
      setWorkspaceSkillEnabled(root, name, enabled);
      this.skillsNeedsRestart = true;
      this.postMessage({
        type: "skillsUpdated",
        skillsState: this.buildSkillsStateSnapshot(),
      });
    } catch (err) {
      this.postMessage({
        type: "skillsUpdated",
        skillsState: this.buildSkillsStateSnapshot(formatError(err)),
      });
      this.notifyError(
        this.locText(
          `Failed to update skill settings: ${formatError(err)}`,
          `Không thể cập nhật cài đặt kỹ năng: ${formatError(err)}`,
          `スキル設定を更新できませんでした: ${formatError(err)}`
        )
      );
    }
  }

  private async handleOpenSkillFile(
    source: WorkspaceSkillSource,
    dirName: string
  ): Promise<void> {
    const root = this.indexer.getWorkspaceRoot();
    if (!root) return;
    try {
      const skill = readWorkspaceSkillDetail(root, source, dirName);
      await this.openWorkspaceFile(skill.filePath);
    } catch (err) {
      this.notifyError(
        this.locText(
          `Failed to open skill file: ${formatError(err)}`,
          `Không thể mở tệp kỹ năng: ${formatError(err)}`,
          `スキルファイルを開けませんでした: ${formatError(err)}`
        )
      );
    }
  }

  private pushInitState(): void {
    this.webviewReady = true;
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    const maxImageSizeMB = config.get<number>("maxImageSizeMB", 5);
    const root = this.indexer.getWorkspaceRoot();
    this.orchestrator.syncPolicyToWorkspace(true);
    const orchestratorState = this.orchestrator.getSnapshot();
    this.postMessage({
      type: "initState",
      status: this.status,
      statusMessage: this.statusMessage,
      sessionId: this.currentSessionId,
      sessions: this.getSavedSessions(),
      models: this.models,
      currentModelId: this.currentModelId,
      modes: this.modes,
      currentModeId: this.currentModeId,
      slashCommands: this.slashCommands,
      quota: this.quotaTracker.getState(),
      workspaceName: root ? path.basename(root) : t(this.getUiLocale(), "noWorkspaceLabel"),
      hasWorkspace: Boolean(root),
      maxImageSizeMB,
      runtime: this.buildRuntimeSnapshot(),
      replyLanguage: this.getReplyLanguageSettings(),
      skillsState: this.buildSkillsStateSnapshot(),
      globalGeminiMd: this.getGlobalGeminiMdState(),
      folderTrust: this.getFolderTrustState(),
      permissionPolicy: this.getPermissionPolicy(),
      orchestratorState,
      promptQueue: this.promptQueue.map(buildQueuedPromptSummary),
      queuePaused: this.isQueuePaused,
      checkpoints: this.getCheckpointManager()?.getState().checkpoints ?? [],
      canRedoCheckpoint: this.getCheckpointManager()?.getState().canRedo ?? false,
    });
    if (this.pendingPromptPaths.length > 0) {
      const queued = [...this.pendingPromptPaths];
      this.pendingPromptPaths = [];
      this.postMessage({ type: "insertPromptPaths", paths: queued });
    }
    if (this.pendingExplorerMessages.length > 0) {
      const queuedMsgs = [...this.pendingExplorerMessages];
      this.pendingExplorerMessages = [];
      for (const queuedMsg of queuedMsgs) {
        this.postMessage(queuedMsg);
      }
    }
  }

  private clearCancelTimer(): void {
    if (this.cancelEscalationTimer) {
      clearTimeout(this.cancelEscalationTimer);
      this.cancelEscalationTimer = null;
    }
  }

  private stopProcessPolling(): void {
    if (this.processPollTimer) {
      clearInterval(this.processPollTimer);
      this.processPollTimer = null;
    }
  }

  private syncProcessPolling(): void {
    const shouldPoll =
      !this.disposed &&
      Boolean(this.client?.pid) &&
      (this.isSendingPrompt || this.isCancelling || this.processPanelExpanded);

    if (!shouldPoll) {
      this.stopProcessPolling();
      return;
    }
    if (!this.processPollTimer) {
      this.processPollTimer = setInterval(() => {
        void this.refreshDescendantProcesses(true);
      }, 2000);
    }
  }

  private buildRuntimeSnapshot(): ProcessRuntimeSnapshot {
    const acpPid = this.client?.pid ?? null;
    const harnessWorkers = this.orchestrator.getActiveWorkers();
    const harnessNodes: ChildProcessInfo[] = harnessWorkers.map((w) => ({
      pid: w.pid,
      parentPid: acpPid ?? 0,
      name: `agy worker: ${w.taskId}`,
      commandLine: `Harness ${w.runId} / ${w.taskId} (agy -p)`,
      depth: 1,
      role: "tool",
    }));
    const seenPids = new Set(harnessNodes.map((n) => n.pid));
    const mergedDescendants = [
      ...harnessNodes,
      ...this.latestDescendants.filter((d) => !seenPids.has(d.pid)),
    ];
    return {
      acpPid,
      status: this.status,
      statusMessage: this.statusMessage,
      startedAt: this.client?.processStartedAt ?? undefined,
      phase: this.currentPhase,
      phaseDetail: this.currentPhaseDetail,
      turnStartedAt: this.turnStartedAt ?? undefined,
      activeTools: Array.from(this.activeTools.values()),
      descendants: mergedDescendants,
      cancelAttempted: this.cancelAttempted,
    };
  }

  private publishRuntimeSnapshot(): void {
    this.postMessage({
      type: "processStatusUpdate",
      runtime: this.buildRuntimeSnapshot(),
    });
  }

  private updatePhase(phase: ChatProgressPhase, detail?: string): void {
    this.currentPhase = phase;
    this.currentPhaseDetail = detail;
    this.publishRuntimeSnapshot();
  }

  private async captureBaselineChildPids(): Promise<void> {
    const acpPid = this.client?.pid;
    if (!acpPid) return;
    const raw = await listDescendantProcesses(acpPid);
    if (this.client?.pid !== acpPid) return;
    this.baselineChildPids = new Set(raw.map((n) => n.pid));
  }

  private async refreshDescendantProcesses(
    publish: boolean = true,
    forceRefresh: boolean = false
  ): Promise<ChildProcessInfo[]> {
    if (this.activePollPromise) {
      if (!forceRefresh) {
        return this.activePollPromise;
      }
      // 強制再取得時は、進行中の古いポーリング結果を採用させないためエポックを更新して待機する
      this.pollEpoch++;
      try {
        await this.activePollPromise;
      } catch {
        // 先行ポーリングの失敗は無視して最新取得へ進む
      }
    }

    const acpPid = this.client?.pid;
    if (!acpPid) {
      this.latestDescendants = [];
      if (publish) {
        this.publishRuntimeSnapshot();
      }
      return [];
    }

    const myEpoch = ++this.pollEpoch;
    this.activePollEpoch = myEpoch;
    const pollTask = (async () => {
      try {
        const nodes = await listDescendantProcesses(acpPid);
        if (this.client?.pid !== acpPid || myEpoch !== this.pollEpoch) {
          return this.latestDescendants;
        }
        this.latestDescendants = nodes.map((n) => ({
          ...n,
          role: classifyChildProcessRole(
            n.name,
            n.commandLine,
            n.pid,
            this.baselineChildPids
          ),
        }));
        if (publish) {
          this.publishRuntimeSnapshot();
        }
        return this.latestDescendants;
      } finally {
        if (this.activePollEpoch === myEpoch) {
          this.activePollPromise = null;
        }
      }
    })();

    this.activePollPromise = pollTask;
    return pollTask;
  }

  private async sweepTurnChildProcesses(preTurnPids: ReadonlySet<number>): Promise<void> {
    await new Promise((r) => setTimeout(r, 250));
    const acpPid = this.client?.pid;
    if (!acpPid || this.disposed) return;

    const nodes = await listDescendantProcesses(acpPid);
    if (this.client?.pid !== acpPid) return;

    // ターン中に起動したツール系サブプロセスのみを対象にし、常駐 MCP サーバーは誤殺しない
    const candidates = nodes.filter((n) => {
      if (preTurnPids.has(n.pid)) return false;
      const role = classifyChildProcessRole(
        n.name,
        n.commandLine,
        n.pid,
        this.baselineChildPids
      );
      return role !== "mcp";
    });
    const candidatePidSet = new Set(candidates.map((c) => c.pid));
    const topLevelTargets = candidates.filter((c) => !candidatePidSet.has(c.parentPid));

    for (const target of topLevelTargets) {
      this.outputChannel.appendLine(
        `[ACP] 停止後の残存サブプロセスツリーを終了します: PID=${target.pid} (${target.name})`
      );
      await killProcessTree(target.pid);
    }

    await this.refreshDescendantProcesses(true, true);
  }

  private async handleKillChildProcess(targetPid: number): Promise<void> {
    if (this.killingChildPids.has(targetPid)) {
      return;
    }

    const harnessMatch = this.orchestrator.getActiveWorkers().find((w) => w.pid === targetPid);
    if (harnessMatch) {
      this.killingChildPids.add(targetPid);
      try {
        const stopped = await this.orchestrator.stopSingleWorker(
          harnessMatch.runId,
          harnessMatch.taskId
        );
        this.postMessage({
          type: "childProcessKillDone",
          pid: targetPid,
          killed: stopped,
        });
      } finally {
        this.killingChildPids.delete(targetPid);
        this.publishRuntimeSnapshot();
      }
      return;
    }

    const acpPid = this.client?.pid ?? null;
    if (!acpPid) {
      this.postMessage({
        type: "childProcessKillDone",
        pid: targetPid,
        killed: false,
        message: this.locText(
          "Cannot terminate process because Antigravity CLI is not running.",
          "Không thể kết thúc tiến trình vì Antigravity CLI chưa chạy.",
          "Antigravity CLI が起動していないため終了できません。"
        ),
      });
      return;
    }

    this.killingChildPids.add(targetPid);
    let killed = false;
    let message: string | undefined;

    try {
      const currentNodes = await listDescendantProcesses(acpPid);
      if (this.client?.pid !== acpPid || this.disposed) {
        message = this.locText(
          "Operation cancelled because the CLI process changed.",
          "Đã hủy thao tác vì tiến trình CLI đã thay đổi.",
          "CLI プロセスが切り替わったため操作を中断しました。"
        );
        return;
      }

      const check = validateChildProcessKillTarget(
        targetPid,
        acpPid,
        currentNodes,
        this.baselineChildPids
      );

      if (!check.allowed) {
        message =
          check.reasonCode === "invalid_pid"
            ? this.locText("Invalid process ID.", "ID tiến trình không hợp lệ.", "無効なプロセス ID です。")
            : check.reasonCode === "parent_protected"
            ? this.locText(
                "The parent ACP process cannot be killed individually (use Stop or Force Stop).",
                "Không thể tắt lẻ tiến trình ACP cha (hãy dùng Dừng hoặc Buộc dừng).",
                "親 ACP プロセス自体は個別終了できません（停止または強制停止を使用してください）。"
              )
            : check.reasonCode === "mcp_protected"
            ? (() => {
                const mcpName = currentNodes.find((n) => n.pid === targetPid)?.name ?? "MCP";
                return this.locText(
                  `PID ${targetPid} (${mcpName}) is a shared MCP server and cannot be killed individually.`,
                  `PID ${targetPid} (${mcpName}) là MCP server dùng chung nên không thể tắt lẻ.`,
                  `PID ${targetPid} (${mcpName}) はセッション共用の MCP サーバーのため、個別終了は無効です。`
                );
              })()
            : this.locText(
                `Process PID ${targetPid} has already exited or is no longer a child process.`,
                `Tiến trình PID ${targetPid} đã thoát hoặc không còn là tiến trình con.`,
                `プロセス PID ${targetPid} はすでに終了しているか、現在の配下に見つかりません。`
              );
        if (check.reasonCode !== "not_found") {
          this.notifyError(message);
        }
        await this.refreshDescendantProcesses(true, true);
        return;
      }

      this.outputChannel.appendLine(
        `[ACP] 個別子プロセスツリーを強制終了します: PID=${targetPid} (${check.target.name}) role=${check.role}`
      );
      await killProcessTree(targetPid);
      killed = true;
      await new Promise((r) => setTimeout(r, 150));
      await this.refreshDescendantProcesses(true, true);
    } catch (err) {
      message = this.locText(
        `Failed to terminate PID ${targetPid}: ${formatError(err)}`,
        `Không thể kết thúc PID ${targetPid}: ${formatError(err)}`,
        `PID ${targetPid} の終了に失敗しました: ${formatError(err)}`
      );
      this.notifyError(message);
    } finally {
      this.killingChildPids.delete(targetPid);
      this.postMessage({
        type: "childProcessKillDone",
        pid: targetPid,
        killed,
        message,
      });
    }
  }

  private async handleCancelPrompt(): Promise<void> {
    if (!this.client || !this.currentSessionId) {
      return;
    }
    if (!this.isSendingPrompt && !this.isCancelling) {
      await this.sweepTurnChildProcesses(this.baselineChildPids);
      return;
    }
    if (this.isCancelling) {
      // 停止待機中に再度 Stop が押された場合は全プロセスを即時強制終了する
      await this.forceStopAll(
        this.locText(
          "Force-stopped and terminated all related subprocesses.",
          "Đã buộc dừng và kết thúc toàn bộ tiến trình con liên quan.",
          "強制停止を実行し、関連するサブプロセスをすべて終了しました。"
        )
      );
      return;
    }

    this.isCancelling = true;
    this.cancelAttempted = true;
    this.updatePhase("cancelling", t(this.getUiLocale(), "phaseCancelling"));
    this.syncProcessPolling();
    this.client.cancel(this.currentSessionId);

    this.clearCancelTimer();
    this.cancelEscalationTimer = setTimeout(() => {
      if (this.isSendingPrompt && this.isCancelling && !this.disposed) {
        this.outputChannel.appendLine(
          "[ACP] 停止応答がタイムアウト (3.5秒) したため、全プロセスツリーを強制終了します。"
        );
        void this.forceStopAll(
          this.locText(
            "Stop request timed out; force-stopped all subprocesses and restarted the CLI.",
            "Yêu cầu dừng quá thời gian; đã buộc dừng toàn bộ tiến trình con và khởi động lại CLI.",
            "停止応答がタイムアウトしたため、すべてのサブプロセスを強制終了し CLI を再起動しました。"
          )
        );
      }
    }, 3500);
  }

  private async forceStopAll(notice: string): Promise<void> {
    if (this.isForceStopping) return;
    this.isForceStopping = true;
    try {
      this.clearCancelTimer();
      this.stopProcessPolling();

      const wasRunningPrompt = this.isSendingPrompt;
      const oldClient = this.client;
      const pendingStartup = this.startupPromise;

      this.client = null;
      this.currentSessionId = null;
      this.isSendingPrompt = false;
      this.isCancelling = false;
      this.cancelAttempted = false;
      this.turnStartedAt = null;
      this.activeTools.clear();
      this.baselineChildPids.clear();
      this.latestDescendants = [];
      this.killingChildPids.clear();
      this.handleClearQueue();
      this.resetPermissionModeGuard();

      if (wasRunningPrompt) {
        this.postMessage({
          type: "turnComplete",
          stopReason: "cancelled",
          error: notice,
          modelsUsed: [this.currentModelId],
        });
      }

      if (oldClient) {
        await oldClient.forceKillTree();
      }
      if (pendingStartup) {
        try {
          await pendingStartup;
        } catch {
          // 強制停止で中断された起動エラーは無視する
        }
      }

      this.setStatus("stopped", notice);
      this.updatePhase("stopped", notice);

      if (!this.disposed) {
        await this.ensureConnected(true);
      }
    } finally {
      this.isForceStopping = false;
    }
  }

  private resolveUrisToLocalPaths(uris: string[], rawPaths: string[]): string[] {
    const resolvedPaths = [...rawPaths];
    for (const u of uris) {
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(u)) {
        try {
          const parsed = vscode.Uri.parse(u, true);
          if (parsed.fsPath) {
            resolvedPaths.push(parsed.fsPath);
            continue;
          }
        } catch {
          // URI パース失敗時はそのまま試みる
        }
      }
      resolvedPaths.push(u);
    }
    return resolvedPaths;
  }

  private async handleResolveDroppedAttachments(
    uris: string[],
    rawPaths: string[],
    handledNames: string[] = []
  ): Promise<void> {
    const resolvedPaths = this.resolveUrisToLocalPaths(uris, rawPaths);
    await this.attachFilesFromLocalPaths(resolvedPaths, handledNames);
  }

  private async handleReadClipboardAttachments(
    fallbackPaths: string[],
    fallbackUris: string[],
    handledNames: string[]
  ): Promise<void> {
    const osPaths = await readOsClipboardFilePaths();
    const resolvedFallback = this.resolveUrisToLocalPaths(fallbackUris, fallbackPaths);
    const mergedRawPaths = Array.from(new Set([...osPaths, ...resolvedFallback]));
    if (mergedRawPaths.length === 0) {
      return;
    }
    await this.attachFilesFromLocalPaths(mergedRawPaths, handledNames);
  }

  private async attachFilesFromLocalPaths(
    rawPaths: string[],
    handledNames: string[]
  ): Promise<void> {
    const uniquePaths = Array.from(new Set(rawPaths.map((p) => p.trim()).filter(Boolean)));
    if (uniquePaths.length === 0) return;

    const handledNameSet = new Set(handledNames.map((n) => n.toLowerCase()));
    const seenNormalizedPaths = new Set<string>();
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    const maxImageBytes = config.get<number>("maxImageSizeMB", 5) * 1024 * 1024;
    const directoryPaths: string[] = [];

    for (const rawPath of uniquePaths) {
      const root = this.indexer.getWorkspaceRoot();
      const targetPath =
        !path.isAbsolute(rawPath) && root ? path.resolve(root, rawPath) : rawPath;
      const normalizedKey =
        process.platform === "win32"
          ? path.normalize(targetPath).toLowerCase()
          : path.normalize(targetPath);
      if (seenNormalizedPaths.has(normalizedKey)) {
        continue;
      }
      seenNormalizedPaths.add(normalizedKey);

      const res = await readLocalFileAttachment(
        targetPath,
        maxImageBytes,
        handledNameSet.size > 0 ? handledNameSet : undefined
      );
      let outbound: ExtensionToWebviewMessage | null = null;
      if (res.kind === "skipped") {
        continue;
      } else if (res.kind === "image") {
        outbound = { type: "composerAddImage", image: res.image };
      } else if (res.kind === "tag") {
        outbound = { type: "composerAddTag", tag: res.tag };
      } else if (res.kind === "directory") {
        directoryPaths.push(path.resolve(res.fsPath));
      } else {
        this.notifyError(res.message);
      }
      if (outbound) {
        if (this.view && this.webviewReady) {
          this.postMessage(outbound);
        } else {
          this.pendingExplorerMessages.push(outbound);
        }
      }
    }

    if (directoryPaths.length > 0) {
      // フォルダはワークスペース相対名へ短縮せずフルパスとして入力欄へ挿入する
      const tokens = resolvePromptPathTokens([], directoryPaths);
      if (tokens.length > 0) {
        if (this.view && this.webviewReady) {
          this.postMessage({ type: "insertPromptPaths", paths: tokens });
        } else {
          this.pendingPromptPaths.push(...tokens);
        }
      }
    }
  }

  private getModelDisplayLabel(modelId: string): string {
    const found = this.models.find((m) => m.modelId === modelId);
    return found?.displayName || found?.name || modelId || "auto";
  }

  private setStatus(status: ConnectionStatus, message?: string): void {
    this.status = status;
    this.statusMessage = message;
    this.postMessage({ type: "connectionStatus", status, message });
  }

  private notifyError(message: string): void {
    this.postMessage({ type: "notify", level: "error", message });
  }

  private postMessage(msg: ExtensionToWebviewMessage): void {
    if (this.view) {
      void this.view.webview.postMessage(msg);
    }
  }

  private teardownClient(): void {
    if (this.client) {
      this.client.dispose();
      this.client = null;
    }
  }

  private getEffectiveCwd(): string {
    return this.indexer.getWorkspaceRoot() || os.homedir();
  }

  private toRelativePath(absPath: string): string {
    const root = this.indexer.getWorkspaceRoot();
    if (!root) return path.basename(absPath);
    const rel = path.relative(root, absPath).replace(/\\/g, "/");
    return rel.startsWith("..") ? absPath : rel;
  }

  private async openWorkspaceFile(filePath: string, line?: number): Promise<void> {
    try {
      const root = this.indexer.getWorkspaceRoot();
      const targetPath = path.isAbsolute(filePath)
        ? filePath
        : root
        ? path.resolve(root, filePath)
        : filePath;
      const uri = vscode.Uri.file(targetPath);
      const stat = await vscode.workspace.fs.stat(uri);
      if (stat.type === vscode.FileType.Directory) {
        await vscode.commands.executeCommand("revealInExplorer", uri);
        return;
      }
      if (/\.(?:png|jpe?g|webp|gif|bmp|ico|avif|pdf)$/i.test(targetPath)) {
        await vscode.commands.executeCommand("vscode.open", uri);
        return;
      }
      const doc = await vscode.workspace.openTextDocument(uri);
      const editor = await vscode.window.showTextDocument(doc, { preview: true });
      if (line && line > 0) {
        const pos = new vscode.Position(line - 1, 0);
        editor.selection = new vscode.Selection(pos, pos);
        editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
      }
    } catch (err) {
      void vscode.window.showWarningMessage(
        this.locText(
          `Failed to open file '${filePath}': ${formatError(err)}`,
          `Không thể mở tệp '${filePath}': ${formatError(err)}`,
          `ファイル '${filePath}' を開けませんでした: ${formatError(err)}`
        )
      );
    }
  }

  private getSavedSessions(): SessionSummary[] {
    const raw = this.context.workspaceState.get<unknown>(SESSIONS_KEY, []);
    const { sessions, changed } = sanitizeSavedSessions(raw);
    if (changed) {
      void this.context.workspaceState.update(SESSIONS_KEY, sessions);
    }
    return sessions;
  }

  private upsertSessionSummary(summary: SessionSummary): void {
    const { sessions } = sanitizeSavedSessions([
      summary,
      ...this.getSavedSessions().filter((s) => s.sessionId !== summary.sessionId),
    ]);
    void this.context.workspaceState.update(SESSIONS_KEY, sessions);
  }

  private recordPromptInSessionHistory(sessionId: string, rawPrompt: string): void {
    const next = upsertActiveSessionOnPrompt(
      this.getSavedSessions(),
      sessionId,
      rawPrompt,
      this.currentModelId
    );
    void this.context.workspaceState.update(SESSIONS_KEY, next);
    this.postMessage({ type: "sessionsUpdated", sessions: next });
  }

  private persistCurrentSessionMeta(): void {
    if (!this.currentSessionId) return;
    const list = this.getSavedSessions();
    const target = list.find((s) => s.sessionId === this.currentSessionId);
    if (target) {
      target.modelId = this.currentModelId;
      target.updatedAt = new Date().toISOString();
      void this.context.workspaceState.update(SESSIONS_KEY, list);
    }
  }

  private getWebviewHtml(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString("hex");
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "dist", "webview.js")
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "dist", "styles.css")
    );
    const rawVersion = this.context.extension?.packageJSON?.version;
    const extensionVersion = String(
      typeof rawVersion === "string" && rawVersion.trim() ? rawVersion.trim() : "0.0.0"
    ).replace(/[&<>"']/g, (ch) => {
      switch (ch) {
        case "&":
          return "&amp;";
        case "<":
          return "&lt;";
        case ">":
          return "&gt;";
        case '"':
          return "&quot;";
        default:
          return "&#39;";
      }
    });

    const locale = this.getUiLocale();

    return `<!DOCTYPE html>
<html lang="${locale}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data: blob:; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};" />
  <title>${t(locale, "appTitle")}</title>
  <link rel="stylesheet" href="${styleUri}" />
</head>
<body>
  <div id="app" class="app-shell">
    <div class="drop-overlay hidden" id="dropOverlay">
      <div class="drop-overlay-icon">📥</div>
      <div class="drop-overlay-title" data-i18n="dropTitle">${t(locale, "dropTitle")}</div>
      <div class="drop-overlay-sub" data-i18n="dropSub">${t(locale, "dropSub")}</div>
    </div>
    <nav class="main-tabs" role="tablist" data-i18n-aria="workspaceModeAria" aria-label="${t(locale, "workspaceModeAria")}">
      <button type="button" class="main-tab is-active" id="tabChat" role="tab" aria-selected="true" data-main-tab="chat">
        <span class="tab-dot" aria-hidden="true"></span>
        <span data-i18n="tabChat">${t(locale, "tabChat")}</span>
      </button>
      <button type="button" class="main-tab" id="tabTeam" role="tab" aria-selected="false" data-main-tab="team">
        <span class="harness-dot hidden" id="harnessStatusDot" aria-hidden="true"></span>
        <span data-i18n="tabTeamAi">${t(locale, "tabTeamAi")}</span>
      </button>
    </nav>
    <header class="topbar">
      <div class="topbar-left">
        <button type="button" class="mini-btn topbar-back-btn hidden" id="btnBackToHistory" data-i18n-title="historyBackTitle" title="${t(locale, "historyBackTitle")}">
          <span class="topbar-back-ico" aria-hidden="true">←</span>
          <span data-i18n="historyBackBtn">${t(locale, "historyBackBtn")}</span>
        </button>
        <button type="button" class="mini-btn checkpoints-trigger-btn hidden" id="btnCheckpoints" data-i18n-title="checkpointsTitle" title="${t(locale, "checkpointsTitle")}">⏱ <span id="cpCountLabel">${t(locale, "checkpointsBtn", { count: 0 })}</span></button>
        <div class="topbar-team-controls hidden" id="teamTopControls">
          <div class="h-seg-toggle hidden" id="teamSegToggle">
            <button type="button" class="h-seg-btn is-active" id="btnTeamSubGraph" data-team-sub="graph" data-i18n="harnessViewFlow">${t(locale, "harnessViewFlow")}</button>
            <button type="button" class="h-seg-btn" id="btnTeamSubReport" data-team-sub="report" data-i18n="harnessViewReport">${t(locale, "harnessViewReport")}</button>
            <button type="button" class="h-seg-btn" id="btnTeamSubConsole" data-team-sub="console" data-i18n="harnessViewConsole">${t(locale, "harnessViewConsole")}</button>
          </div>
          <div class="h-gov-slots zone-green" id="teamGovSlots">
            <span class="h-slot-bars" id="teamSlotBars"></span>
            <span id="teamSlotLabel">0/3</span>
          </div>
        </div>
      </div>
      <div class="topbar-actions">
        <button type="button" class="icon-btn" id="btnNewChat" data-i18n-title="btnNewChatTitle" title="${t(locale, "btnNewChatTitle")}">＋</button>
        <button type="button" class="icon-btn topbar-team-btn is-play hidden" id="btnTeamResume" data-i18n-title="harnessResumeBtn" title="${t(locale, "harnessResumeBtn")}"><svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg></button>
        <button type="button" class="icon-btn topbar-team-btn is-stop hidden" id="btnTeamStop" data-i18n-title="harnessStopAllTitle" title="${t(locale, "harnessStopAllTitle")}"><svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="4" y="4" width="16" height="16" rx="2"></rect></svg></button>
        <span class="topbar-sep" id="topbarSep" aria-hidden="true"></span>
        <button type="button" class="icon-btn" id="btnSettings" data-i18n-title="btnSettingsTitle" title="${t(locale, "btnSettingsTitle")}">⚙</button>
        <button type="button" class="icon-btn" id="btnManual" data-i18n-title="btnManualTitle" title="${t(locale, "btnManualTitle")}">？</button>
        <div class="restart-menu-wrap">
          <button type="button" class="icon-btn" id="btnRestart" data-i18n-title="btnRestartTitle" title="${t(locale, "btnRestartTitle")}" aria-haspopup="menu" aria-expanded="false">↻</button>
          <div class="restart-menu hidden" id="restartMenu" role="menu">
            <button type="button" class="menu-item hidden" id="btnMenuTeamRefresh" role="menuitem" data-i18n-title="harnessRefreshTitle" title="${t(locale, "harnessRefreshTitle")}">
              <span class="menu-item-ico" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M2 3h12v1H2V3zm0 4h8v1H2V7zm0 4h10v1H2v-1zm11.2-.2l1.3 1.3-1.3 1.3-.7-.7.2-.2H11v-1h1.7l-.2-.2.7-.5z"/></svg></span>
              <span data-i18n="teamRefreshRunsItem">${t(locale, "teamRefreshRunsItem")}</span>
            </button>
            <button type="button" class="menu-item" id="btnRestartCli" role="menuitem">
              <span class="menu-item-ico" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M2 2.5l.5-.5h11l.5.5v11l-.5.5h-11l-.5-.5v-11zM3 3v10h10V3H3zm1.35 2.15l.7-.7L7.6 7l-2.55 2.55-.7-.7L6.2 7 4.35 5.15zM7.5 9h4v1h-4V9z"/></svg></span>
              <span data-i18n="restartCliItem">${t(locale, "restartCliItem")}</span>
            </button>
            <button type="button" class="menu-item" id="btnRestartExtension" role="menuitem">
              <span class="menu-item-ico" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M2 7h5V2H2v5zm1-4h3v3H3V3zm-1 11h5V9H2v5zm1-4h3v3H3v-3zm6 4h5V9H9v5zm1-4h3v3h-3v-3zm.5-9L9 2.5V6l1.5 1.5H14L15.5 6V2.5L14 1h-3.5zM10 2h4v4h-4V2z"/></svg></span>
              <span data-i18n="restartExtItem">${t(locale, "restartExtItem")}</span>
            </button>
            <button type="button" class="menu-item" id="btnReloadWindow" role="menuitem" data-i18n-title="reloadWindowTitle" title="${t(locale, "reloadWindowTitle")}">
              <span class="menu-item-ico" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M1.5 2l-.5.5v11l.5.5h13l.5-.5v-11l-.5-.5h-13zM2 13V5h12v8H2zm12-9H2V3h12v1z"/></svg></span>
              <span data-i18n="reloadWindowItem">${t(locale, "reloadWindowItem")}</span>
            </button>
          </div>
        </div>
      </div>
    </header>

    <div class="status-banner hidden" id="statusBanner"></div>

    <div class="folder-trust-banner hidden" id="folderTrustBanner" role="region" data-i18n-aria="trustRegionLabel" aria-label="${t(locale, "trustRegionLabel")}">
      <div class="folder-trust-head">
        <span class="folder-trust-title" data-i18n="trustTitle">${t(locale, "trustTitle")}</span>
      </div>
      <div class="folder-trust-desc" id="folderTrustDesc" data-i18n="trustDesc">${t(locale, "trustDesc")}</div>
      <div class="folder-trust-path" id="folderTrustPath"></div>
      <div class="folder-trust-note hidden" id="folderTrustVscodeNote" data-i18n="trustVscodeNote">${t(locale, "trustVscodeNote")}</div>
      <div class="folder-trust-error hidden" id="folderTrustError"></div>
      <div class="folder-trust-actions">
        <button type="button" class="mini-btn settings-primary-btn" id="btnTrustFolder" data-i18n="trustFolderBtn">${t(locale, "trustFolderBtn")}</button>
        <button type="button" class="mini-btn" id="btnTrustParent" data-i18n="trustParentBtn">${t(locale, "trustParentBtn")}</button>
        <button type="button" class="mini-btn" id="btnTrustDismiss" data-i18n="trustDismissBtn">${t(locale, "trustDismissBtn")}</button>
      </div>
    </div>

    <div class="popover-backdrop hidden" id="popoverBackdrop"></div>

    <div class="popover-panel hidden" id="quotaPanel">
      <div class="popover-header">
        <span data-i18n="quotaTitle">${t(locale, "quotaTitle")}</span>
        <div class="popover-header-actions">
          <button class="mini-btn" id="btnRefreshQuota" data-i18n="quotaRefreshBtn" data-i18n-title="quotaRefreshTitle" title="${t(locale, "quotaRefreshTitle")}">${t(locale, "quotaRefreshBtn")}</button>
          <button class="mini-close" id="btnCloseQuota" data-i18n-title="closeTitle" title="${t(locale, "closeTitle")}">×</button>
        </div>
      </div>
      <div class="quota-body" id="quotaBody"></div>
    </div>

    <div class="popover-panel hidden" id="checkpointsPanel">
      <div class="popover-header">
        <span data-i18n="checkpointsTitle">${t(locale, "checkpointsTitle")}</span>
        <button class="mini-close" id="btnCloseCheckpoints" data-i18n-title="closeTitle" title="${t(locale, "closeTitle")}">×</button>
      </div>
      <div class="history-list" id="checkpointsList"></div>
    </div>

    <section class="fullview-panel hidden" id="settingsPanel" data-i18n-aria="settingsTitle" aria-label="${t(locale, "settingsTitle")}">
      <div class="fullview-header">
        <div class="fullview-header-left">
          <button type="button" class="mini-btn fullview-back-btn" id="btnCloseSettings" data-i18n="backToChat" data-i18n-title="backToChatTitle" title="${t(locale, "backToChatTitle")}">${t(locale, "backToChat")}</button>
          <span class="fullview-title" data-i18n="settingsTitle">${t(locale, "settingsTitle")}</span>
        </div>
      </div>
      <div class="settings-tabs" role="tablist">
        <button type="button" class="settings-tab active" id="tabSettingsGeneral" data-settings-tab="general" role="tab">
          <span data-i18n="settingsTabGeneral">${t(locale, "settingsTabGeneral")}</span> <span class="settings-tab-dot hidden" id="geminiMdUnsyncedDot" data-i18n-title="geminiMdUnsyncedTitle" title="${t(locale, "geminiMdUnsyncedTitle")}"></span>
        </button>
        <button type="button" class="settings-tab" id="tabSettingsSkills" data-settings-tab="skills" role="tab">
          <span data-i18n="settingsTabSkills">${t(locale, "settingsTabSkills")}</span> <span class="settings-tab-count" id="skillsTabCount">0</span>
        </button>
      </div>

      <div class="settings-body" id="settingsGeneralView">
        <div class="settings-field">
          <label class="settings-label" for="settingsLanguageSelect" data-i18n="replyLangLabel">${t(locale, "replyLangLabel")}</label>
          <select id="settingsLanguageSelect" class="settings-select">
            <option value="en" data-i18n="langOptEn">${t(locale, "langOptEn")}</option>
            <option value="vi" data-i18n="langOptVi">${t(locale, "langOptVi")}</option>
            <option value="ja" data-i18n="langOptJa">${t(locale, "langOptJa")}</option>
            <option value="custom" data-i18n="langOptCustom">${t(locale, "langOptCustom")}</option>
          </select>
          <div class="settings-hint" data-i18n="replyLangHint">${t(locale, "replyLangHint")}</div>
        </div>

        <div class="settings-field hidden" id="settingsCustomLangWrap">
          <label class="settings-label" for="settingsCustomLangInput" data-i18n="customLangLabel">${t(locale, "customLangLabel")}</label>
          <div class="settings-inline-row">
            <input
              type="text"
              id="settingsCustomLangInput"
              class="settings-input"
              data-i18n-placeholder="customLangPlaceholder"
              placeholder="${t(locale, "customLangPlaceholder")}"
            />
            <button type="button" class="mini-btn settings-primary-btn" id="btnSaveCustomLang" data-i18n="customLangSaveBtn">${t(locale, "customLangSaveBtn")}</button>
          </div>
          <div class="settings-hint" data-i18n="customLangHint">${t(locale, "customLangHint")}</div>
        </div>

        <div class="settings-warn-box hidden" id="geminiMdConflictBanner">
          <div class="settings-warn-text" id="geminiMdConflictText"></div>
        </div>

        <div class="settings-divider"></div>

        <div class="settings-field">
          <span class="settings-label" data-i18n="permSectionTitle">${t(locale, "permSectionTitle")}</span>
          <div class="perm-readonly-pill" data-i18n="permReadAlwaysLabel">${t(locale, "permReadAlwaysLabel")}</div>
          <label class="perm-toggle-row">
            <span data-i18n="permWorkspaceLabel">${t(locale, "permWorkspaceLabel")}</span>
            <input type="checkbox" id="permAllowWorkspace" checked />
          </label>
          <label class="perm-toggle-row">
            <span data-i18n="permOutsideLabel">${t(locale, "permOutsideLabel")}</span>
            <input type="checkbox" id="permAllowOutside" />
          </label>
          <div class="perm-turbo-note hidden" id="permTurboScopeNote" data-i18n="permTurboScopeNotice">${t(locale, "permTurboScopeNotice")}</div>
          <div class="perm-subdivider"></div>
          <label class="perm-toggle-row">
            <span data-i18n="permFileEditLabel">${t(locale, "permFileEditLabel")}</span>
            <input type="checkbox" id="permAllowFileEdit" checked />
          </label>
          <label class="perm-toggle-row">
            <span data-i18n="permFileDeleteLabel">${t(locale, "permFileDeleteLabel")}</span>
            <input type="checkbox" id="permAllowFileDelete" />
          </label>
          <label class="perm-toggle-row">
            <span data-i18n="permDoFirstLabel">${t(locale, "permDoFirstLabel")}</span>
            <input type="checkbox" id="permDoFirstAskLess" checked />
          </label>
          <div class="perm-toggle-row">
            <span data-i18n="permDbLabel">${t(locale, "permDbLabel")}</span>
            <div class="composer-mode-toggle" role="radiogroup" data-i18n-aria="permDbLabel" aria-label="${t(locale, "permDbLabel")}">
              <button type="button" class="composer-mode-btn is-active" id="btnDbReadonly" data-db-mode="readonly" data-i18n="permDbReadonly">${t(locale, "permDbReadonly")}</button>
              <button type="button" class="composer-mode-btn" id="btnDbReadwrite" data-db-mode="readwrite" data-i18n="permDbReadwrite">${t(locale, "permDbReadwrite")}</button>
            </div>
          </div>
          <div class="settings-hint" data-i18n="permDbHint">${t(locale, "permDbHint")}</div>
        </div>

        <div class="settings-divider"></div>

        <div class="settings-field">
          <div class="settings-label-row">
            <span class="settings-label" data-i18n="commonRulesTitle">${t(locale, "commonRulesTitle")}</span>
            <div class="geminimd-meta-actions">
              <span class="skill-badge warn hidden" id="geminiMdSyncBadge" data-i18n="unsyncedBadge">${t(locale, "unsyncedBadge")}</span>
              <button type="button" class="mini-btn" id="btnRefreshGeminiMd" data-i18n-title="refreshTitle" title="${t(locale, "refreshTitle")}">↻</button>
            </div>
          </div>

          <div class="settings-label-row">
            <span class="settings-sub-label" data-i18n="lockedRulesLabel">${t(locale, "lockedRulesLabel")}</span>
            <span class="skill-badge" id="geminiMdLangBadge">${t(locale, "langLabelEn")}</span>
          </div>
          <div class="geminimd-locked-box" id="geminiMdLockedRules"></div>
          <div class="settings-hint" data-i18n="lockedRulesHint">${t(locale, "lockedRulesHint")}</div>
        </div>

        <div class="settings-field">
          <label class="settings-label" for="geminiMdCustomRulesInput" data-i18n="customRulesLabel">${t(locale, "customRulesLabel")}</label>
          <textarea
            id="geminiMdCustomRulesInput"
            class="settings-textarea"
            rows="4"
            data-i18n-placeholder="customRulesPlaceholder"
            placeholder="${t(locale, "customRulesPlaceholder")}"
          ></textarea>
        </div>

        <div class="settings-warn-box hidden" id="geminiMdErrorBox"></div>
        <div class="geminimd-saved-banner hidden" id="geminiMdSavedBanner">
          <span data-i18n="savedRestartNotice">${t(locale, "savedRestartNotice")}</span>
          <button type="button" class="mini-btn settings-primary-btn" id="btnRestartForGeminiMd" data-i18n="restartBtn">${t(locale, "restartBtn")}</button>
        </div>

        <div class="geminimd-actions">
          <button type="button" class="mini-btn settings-primary-btn" id="btnSaveGeminiMd" data-i18n="saveSyncBtn">${t(locale, "saveSyncBtn")}</button>
        </div>

        <div class="settings-note" data-i18n-html="settingsNoteHtml">${t(locale, "settingsNoteHtml")}</div>
      </div>

      <div class="settings-body hidden" id="settingsSkillsView">
        <div class="skills-restart-banner hidden" id="skillsRestartBanner">
          <span data-i18n="skillsRestartNotice">${t(locale, "skillsRestartNotice")}</span>
          <button type="button" class="mini-btn settings-primary-btn" id="btnRestartForSkills" data-i18n="skillsRestartBtn">${t(locale, "skillsRestartBtn")}</button>
        </div>

        <div class="skills-error-banner hidden" id="skillsGlobalError"></div>
        <div class="skills-notice-banner hidden" id="skillsNoticeBanner" role="status" aria-live="polite"></div>

        <div id="skillsListView" class="skills-list-view">
          <div class="skills-toolbar">
            <input type="text" id="skillsSearchInput" class="settings-input skills-search" data-i18n-placeholder="skillsSearchPlaceholder" placeholder="${t(locale, "skillsSearchPlaceholder")}" />
            <button type="button" class="mini-btn" id="btnAutoBootstrapSkills" data-i18n-title="harnessBootstrapSkillsTitle" title="${t(locale, "harnessBootstrapSkillsTitle")}">AUTO</button>
            <button type="button" class="mini-btn" id="btnRefreshSkills" data-i18n-title="skillsRefreshTitle" title="${t(locale, "skillsRefreshTitle")}">↻</button>
            <button type="button" class="mini-btn settings-primary-btn" id="btnAddSkill" data-i18n="skillsAddBtn" data-i18n-title="skillsAddTitle" title="${t(locale, "skillsAddTitle")}">${t(locale, "skillsAddBtn")}</button>
          </div>
          <div class="skills-list" id="skillsList"></div>
        </div>

        <div id="skillsEditorView" class="skills-editor-view hidden">
          <div class="skills-editor-head">
            <button type="button" class="mini-btn" id="btnSkillBack" data-i18n="skillEditorBack">${t(locale, "skillEditorBack")}</button>
            <span class="skills-editor-title" id="skillEditorTitle" data-i18n="skillEditorEditTitle">${t(locale, "skillEditorEditTitle")}</span>
            <button type="button" class="mini-btn hidden" id="btnSkillOpenFile" data-i18n="skillEditorOpenFile" data-i18n-title="skillsOpenTitle" title="${t(locale, "skillsOpenTitle")}">${t(locale, "skillEditorOpenFile")}</button>
          </div>

          <div class="settings-field">
            <label class="settings-label" for="skillNameInput" data-i18n="skillEditorNameLabel">${t(locale, "skillEditorNameLabel")}</label>
            <input type="text" id="skillNameInput" class="settings-input" data-i18n-placeholder="skillEditorNamePlaceholder" placeholder="${t(locale, "skillEditorNamePlaceholder")}" />
            <div class="settings-hint" id="skillNameHint" data-i18n-html="skillEditorNameHintHtml">${t(locale, "skillEditorNameHintHtml")}</div>
          </div>

          <div class="settings-field">
            <label class="settings-label" for="skillDescInput" data-i18n="skillEditorDescLabel">${t(locale, "skillEditorDescLabel")}</label>
            <input type="text" id="skillDescInput" class="settings-input" data-i18n-placeholder="skillEditorDescPlaceholder" placeholder="${t(locale, "skillEditorDescPlaceholder")}" />
          </div>

          <div class="settings-field">
            <label class="settings-label" for="skillBodyInput" data-i18n="skillEditorBodyLabel">${t(locale, "skillEditorBodyLabel")}</label>
            <textarea id="skillBodyInput" class="settings-textarea" rows="7" data-i18n-placeholder="skillEditorBodyPlaceholder" placeholder="${t(locale, "skillEditorBodyPlaceholder")}"></textarea>
          </div>

          <div class="settings-warn-box hidden" id="skillEditorError"></div>

          <div class="skills-editor-actions">
            <button type="button" class="mini-btn skills-danger-btn hidden" id="btnSkillDelete" data-i18n="skillEditorDeleteBtn">${t(locale, "skillEditorDeleteBtn")}</button>
            <div class="skills-editor-actions-right">
              <button type="button" class="mini-btn" id="btnSkillCancel" data-i18n="skillEditorCancelBtn">${t(locale, "skillEditorCancelBtn")}</button>
              <button type="button" class="mini-btn settings-primary-btn" id="btnSkillSave" data-i18n="skillEditorSaveBtn">${t(locale, "skillEditorSaveBtn")}</button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="fullview-panel hidden" id="manualPanel" data-i18n-aria="manualTitle" aria-label="${t(locale, "manualTitle")}">
      <div class="fullview-header">
        <div class="fullview-header-left">
          <button type="button" class="mini-btn fullview-back-btn" id="btnCloseManual" data-i18n="backToChat" data-i18n-title="backToChatTitle" title="${t(locale, "backToChatTitle")}">${t(locale, "backToChat")}</button>
          <span class="fullview-title" data-i18n="manualTitle">${t(locale, "manualTitle")}</span>
        </div>
        <span class="fullview-version-badge" data-i18n-title="extVersionTitle" title="${t(locale, "extVersionTitle")}">v${extensionVersion}</span>
      </div>

      <div class="settings-tabs manual-tabs" role="tablist">
        <button type="button" class="settings-tab active" data-manual-tab="overview" role="tab" data-i18n="manualTabOverview">${t(locale, "manualTabOverview")}</button>
        <button type="button" class="settings-tab" data-manual-tab="features" role="tab" data-i18n="manualTabFeatures">${t(locale, "manualTabFeatures")}</button>
        <button type="button" class="settings-tab" data-manual-tab="safety" role="tab" data-i18n="manualTabSafety">${t(locale, "manualTabSafety")}</button>
      </div>

      <div class="manual-body" id="manualBody">${t(locale, "manualBodyHtml")}</div>
    </section>

    <section class="chat-history-view" id="chatHistoryView" data-i18n-aria="historyTitle" aria-label="${t(locale, "historyTitle")}">
      <div class="hist-head">
        <span class="hist-title" data-i18n="historyTitle">${t(locale, "historyTitle")}</span>
        <span class="hist-count" id="chatHistoryCount">0</span>
      </div>
      <div class="hist-filter-bar">
        <input type="search" class="hist-search-input" id="chatHistorySearch" data-i18n-placeholder="historySearchPlaceholder" placeholder="${t(locale, "historySearchPlaceholder")}" />
        <input type="date" class="hist-date-input" id="chatHistoryDate" data-i18n-title="historyDateFilterTitle" title="${t(locale, "historyDateFilterTitle")}" />
        <button type="button" class="hist-clear-btn hidden" id="btnClearChatHistoryFilter" data-i18n-title="historyClearFilterTitle" title="${t(locale, "historyClearFilterTitle")}">×</button>
      </div>
      <div class="hist-list" id="chatHistoryList"></div>
    </section>

    <main class="timeline hidden" id="timeline">
      <div class="empty-state" id="emptyState">
        <div class="empty-ready-view${this.status === "ready" ? "" : " hidden"}" id="emptyReadyView">
          <div class="empty-sparkle">✦</div>
          <h3>${t(locale, "appTitle")}</h3>
          <p data-i18n-html="emptyDescHtml">${t(locale, "emptyDescHtml")}</p>
          <div class="empty-chips">
            <button class="quick-chip" id="chipOverview" data-i18n="chipOverview" data-i18n-prompt="chipOverviewPrompt" data-prompt="${t(locale, "chipOverviewPrompt")}">${t(locale, "chipOverview")}</button>
            <button class="quick-chip" data-prompt="/usage" data-i18n="chipUsage">${t(locale, "chipUsage")}</button>
            <button class="quick-chip" data-prompt="/help" data-i18n="chipHelp">${t(locale, "chipHelp")}</button>
          </div>
        </div>
        <div class="empty-boot-view${this.status === "ready" ? " hidden" : ""}" id="emptyBootView" role="status" aria-live="polite">
          <div class="boot-card-head">
            <span class="boot-spinner" id="bootCardSpinner" aria-hidden="true"></span>
            <span class="boot-card-title" id="bootCardTitle">${t(locale, "bootCardTitle")}</span>
          </div>
          <div class="boot-card-step" id="bootCardStep">${t(locale, "bootStep1")}</div>
          <div class="boot-progress-track" id="bootCardProgress"><span class="boot-progress-bar"></span></div>
          <div class="boot-card-hint" id="bootCardHint">${t(locale, "bootCardTeamHint")}</div>
          <div class="boot-card-actions">
            <button type="button" class="mini-btn" id="btnBootSwitchTeam">${t(locale, "bootSwitchTeamBtn")}</button>
            <button type="button" class="mini-btn settings-primary-btn hidden" id="btnBootRetry">${t(locale, "bootRetryBtn")}</button>
          </div>
        </div>
      </div>
    </main>

    <footer class="composer-wrap">
      <div class="autocomplete-popup hidden" id="autocompletePopup"></div>
      <div
        class="composer-resize-handle"
        id="composerResizeHandle"
        data-i18n-title="composerResizeTitle"
        title="${t(locale, "composerResizeTitle")}"
      >
        <span class="composer-resize-grip"></span>
      </div>

      <div class="permission-slot hidden" id="permissionSlot"></div>
      <div class="harness-dock-slot hidden" id="harnessDockSlot"></div>
      <div class="harness-dock-slot hidden" id="checkpointDockSlot"></div>
      <div class="queue-tray hidden" id="queueTray"></div>
      <div class="composer-card" id="composerCard">
        <div class="boot-pending-bar hidden" id="bootPendingBar">
          <span class="boot-spinner is-sm" aria-hidden="true"></span>
          <span class="boot-pending-text" id="bootPendingText"></span>
          <button type="button" class="mini-btn" id="btnCancelBootPending">${t(locale, "bootCancelPendingBtn")}</button>
        </div>
        <div class="attachment-tray hidden" id="attachmentTray"></div>

        <textarea
          id="promptInput"
          class="prompt-input"
          rows="1"
          data-i18n-placeholder="composerPlaceholder"
          placeholder="${t(locale, "composerPlaceholder")}"
        ></textarea>

        <div class="composer-toolbar">
          <div class="toolbar-left">
            <div class="attach-menu-wrap">
              <button class="tool-btn" id="btnAttachMenu" data-i18n-title="attachMenuTitle" title="${t(locale, "attachMenuTitle")}">＋</button>
              <div class="attach-menu hidden" id="attachMenu">
                <button class="menu-item" id="btnPickImage" data-i18n="attachPickFile">${t(locale, "attachPickFile")}</button>
                <button class="menu-item" id="btnAttachActive" data-i18n="attachActiveFile">${t(locale, "attachActiveFile")}</button>
                <button class="menu-item" id="btnAttachSelection" data-i18n="attachSelection">${t(locale, "attachSelection")}</button>
              </div>
              <input type="file" id="imageFileInput" accept="image/*,.pdf,text/*,.md,.json,.csv,.log,.ts,.tsx,.js,.jsx,.py,.yaml,.yml,.sql,.xml" multiple class="hidden" />
            </div>

            <div class="mode-picker-wrap" id="modelPickerWrap">
              <button type="button" class="mode-picker-btn model-picker-btn" id="modelPickerBtn" aria-haspopup="listbox" aria-expanded="false" data-i18n-title="modelPickerTitle" title="${t(locale, "modelPickerTitle")}">
                <span class="model-select-spark" aria-hidden="true">✦</span>
                <span class="picker-label" id="modelPickerLabel">Auto</span>
                <svg class="select-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>
              </button>
              <div class="mode-menu align-left hidden" id="modelMenu" role="listbox" data-i18n-aria="modelMenuHeader" aria-label="${t(locale, "modelMenuHeader")}"></div>
            </div>

            <div class="mode-picker-wrap team-model-picker-wrap hidden" id="teamLeadModelWrap">
              <button type="button" class="mode-picker-btn model-picker-btn" id="teamLeadModelBtn" aria-haspopup="listbox" aria-expanded="false" data-i18n-title="teamLeadModelTitle" title="${t(locale, "teamLeadModelTitle")}">
                <span class="team-model-tag is-lead" data-i18n="teamLeadModelTag">${t(locale, "teamLeadModelTag")}</span>
                <span class="picker-label" id="teamLeadModelLabel">Neon (Medium)</span>
                <svg class="select-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>
              </button>
              <div class="mode-menu align-left hidden" id="teamLeadModelMenu" role="listbox" data-i18n-aria="teamLeadModelHeader" aria-label="${t(locale, "teamLeadModelHeader")}"></div>
            </div>

            <div class="mode-picker-wrap team-model-picker-wrap hidden" id="teamWorkerModelWrap">
              <button type="button" class="mode-picker-btn model-picker-btn" id="teamWorkerModelBtn" aria-haspopup="listbox" aria-expanded="false" data-i18n-title="teamWorkerModelTitle" title="${t(locale, "teamWorkerModelTitle")}">
                <span class="team-model-tag is-worker" data-i18n="teamWorkerModelTag">${t(locale, "teamWorkerModelTag")}</span>
                <span class="picker-label" id="teamWorkerModelLabel">Helium (High)</span>
                <svg class="select-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>
              </button>
              <div class="mode-menu align-left hidden" id="teamWorkerModelMenu" role="listbox" data-i18n-aria="teamWorkerModelHeader" aria-label="${t(locale, "teamWorkerModelHeader")}"></div>
            </div>

            <div class="mode-picker-wrap" id="langPickerWrap">
              <button type="button" class="mode-picker-btn lang-picker-btn" id="langPickerBtn" aria-haspopup="listbox" aria-expanded="false" data-i18n-title="langPickerTitle" title="${t(locale, "langPickerTitle")}">
                <svg class="lang-select-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M2.4 8h11.2M8 2a9.2 9.2 0 0 1 0 12M8 2a9.2 9.2 0 0 0 0 12"/></svg>
                <span class="picker-label" id="langPickerLabel">English</span>
                <svg class="select-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>
              </button>
              <div class="mode-menu align-left hidden" id="langMenu" role="listbox" data-i18n-aria="langMenuHeader" aria-label="${t(locale, "langMenuHeader")}"></div>
            </div>
          </div>

          <div class="toolbar-right">
            <div class="mode-picker-wrap" id="modePickerWrap">
              <button type="button" class="mode-picker-btn" id="modePickerBtn" aria-haspopup="listbox" aria-expanded="false" data-i18n-title="modePickerTitle" title="${t(locale, "modePickerTitle")}">
                <span class="mode-picker-icon" id="modePickerIcon" aria-hidden="true"></span>
                <span class="mode-picker-label" id="modePickerLabel">Accept edits</span>
                <svg class="select-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>
              </button>
              <div class="mode-menu hidden" id="modeMenu" role="listbox" data-i18n-aria="modeMenuHeader" aria-label="${t(locale, "modeMenuHeader")}"></div>
            </div>

            <button type="button" class="send-btn" id="btnSend" data-i18n-title="sendBtnTitle" data-i18n-aria="sendBtnTitle" title="${t(locale, "sendBtnTitle")}" aria-label="${t(locale, "sendBtnTitle")}">
              <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4"/></svg>
            </button>
            <button type="button" class="stop-btn hidden" id="btnStop" data-i18n-title="stopBtnTitle" data-i18n-aria="stopBtnTitle" title="${t(locale, "stopBtnTitle")}" aria-label="${t(locale, "stopBtnTitle")}">
              <svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true"><rect x="3" y="3" width="10" height="10" rx="2"/></svg>
            </button>
          </div>
        </div>
      </div>
    </footer>

    <section class="process-dock" id="processDock" data-i18n-aria="processDockLabel" aria-label="${t(locale, "processDockLabel")}">
      <div class="process-drawer hidden" id="processDrawer">
        <div class="process-drawer-head">
          <span data-i18n="processDrawerTitle">${t(locale, "processDrawerTitle")}</span>
          <div class="process-drawer-actions">
            <button type="button" class="mini-btn" id="btnRefreshProcesses" data-i18n="quotaRefreshBtn" data-i18n-title="processRefreshTitle" title="${t(locale, "processRefreshTitle")}">${t(locale, "quotaRefreshBtn")}</button>
            <button type="button" class="mini-close" id="btnCloseProcessDrawer" data-i18n-title="closeTitle" title="${t(locale, "closeTitle")}">×</button>
          </div>
        </div>
        <div class="process-drawer-body" id="processDrawerBody"></div>
      </div>

      <div class="process-bar" id="processBar">
        <div class="process-bar-left" id="processStatusChip" data-tooltip="Antigravity CLI">
          <span class="process-phase-dot" id="processPhaseDot"></span>
          <span class="active-model-spinner hidden" id="activeModelSpinner"></span>
          <span class="process-phase-text" id="processPhaseText">${t(locale, "phaseChipIdle")}</span>
        </div>
        <div class="process-bar-right">
          <button type="button" class="icon-btn quota-btn" id="btnQuota" data-i18n-aria="quotaTitle" aria-label="${t(locale, "quotaTitle")}">
            <span class="quota-group" data-i18n-aria="quotaGemAria" aria-label="${t(locale, "quotaGemAria")}">
              <span class="quota-group-tag is-gem">G</span>
              <span class="quota-ring-wrap" id="quotaGem5hWrap" data-tooltip="Gemini 5h: ...">
                <svg class="quota-ring" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                  <circle class="quota-pie-track" cx="12" cy="12" r="9.5"></circle>
                  <circle class="quota-pie-progress is-gem-5h is-muted" id="quotaGem5hFill" cx="12" cy="12" r="4.75" stroke-dasharray="29.85" stroke-dashoffset="29.85"></circle>
                </svg>
              </span>
              <span class="quota-ring-wrap" id="quotaGem1wWrap" data-tooltip="Gemini ${t(locale, "quotaWeeklyShort")}: ...">
                <svg class="quota-ring" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                  <circle class="quota-ring-track" cx="12" cy="12" r="8.5"></circle>
                  <circle class="quota-ring-progress is-gem-1w is-muted" id="quotaGem1wRing" cx="12" cy="12" r="8.5" stroke-dasharray="53.41" stroke-dashoffset="53.41"></circle>
                </svg>
              </span>
            </span>
            <span class="quota-group" data-i18n-aria="quotaClaAria" aria-label="${t(locale, "quotaClaAria")}">
              <span class="quota-group-tag is-cla">C</span>
              <span class="quota-ring-wrap" id="quotaCla5hWrap" data-tooltip="Claude 5h: ...">
                <svg class="quota-ring" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                  <circle class="quota-pie-track" cx="12" cy="12" r="9.5"></circle>
                  <circle class="quota-pie-progress is-cla-5h is-muted" id="quotaCla5hFill" cx="12" cy="12" r="4.75" stroke-dasharray="29.85" stroke-dashoffset="29.85"></circle>
                </svg>
              </span>
              <span class="quota-ring-wrap" id="quotaCla1wWrap" data-tooltip="Claude ${t(locale, "quotaWeeklyShort")}: ...">
                <svg class="quota-ring" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                  <circle class="quota-ring-track" cx="12" cy="12" r="8.5"></circle>
                  <circle class="quota-ring-progress is-cla-1w is-muted" id="quotaCla1wRing" cx="12" cy="12" r="8.5" stroke-dasharray="53.41" stroke-dashoffset="53.41"></circle>
                </svg>
              </span>
            </span>
          </button>
          <button type="button" class="process-action-btn danger hidden" id="btnForceStopAll" data-i18n="forceStopBtn" data-i18n-title="forceStopBtnTitle" title="${t(locale, "forceStopBtnTitle")}">${t(locale, "forceStopBtn")}</button>
          <button type="button" class="process-action-btn hidden" id="btnQuickRestart" data-i18n="quickRestartBtn" data-i18n-title="quickRestartBtnTitle" title="${t(locale, "quickRestartBtnTitle")}">${t(locale, "quickRestartBtn")}</button>
          <button type="button" class="process-count-btn" id="btnToggleProcessDrawer" data-i18n-title="processToggleTitle" title="${t(locale, "processToggleTitle")}">
            <span id="processCountLabel">${t(locale, "processCountLabel", { count: 0 })}</span>
            <span id="processDrawerChevron">▴</span>
          </button>
          <span class="process-elapsed hidden" id="processElapsed" data-i18n-title="elapsedTitle" title="${t(locale, "elapsedTitle")}">${t(locale, "elapsedUnit", { sec: "0.0" })}</span>
        </div>
      </div>
    </section>

    <div class="confirm-overlay hidden" id="confirmDialogOverlay" role="dialog" aria-modal="true" aria-labelledby="confirmDialogTitle">
      <div class="confirm-dialog" id="confirmDialog">
        <div class="confirm-title" id="confirmDialogTitle" data-i18n="confirmDeleteTitle">${t(locale, "confirmDeleteTitle")}</div>
        <div class="confirm-message" id="confirmDialogMessage"></div>
        <div class="confirm-actions">
          <button type="button" class="mini-btn" id="btnConfirmCancel" data-i18n="confirmCancelBtn">${t(locale, "confirmCancelBtn")}</button>
          <button type="button" class="mini-btn confirm-danger-btn" id="btnConfirmOk" data-i18n="confirmDeleteBtn">${t(locale, "confirmDeleteBtn")}</button>
        </div>
      </div>
    </div>

    <div class="lightbox hidden" id="imageLightbox">
      <img id="lightboxImg" data-i18n-alt="lightboxAlt" alt="${t(locale, "lightboxAlt")}" />
    </div>
  </div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

function extractDisplayToolContent(content: unknown, locale: UiLocale = "en"): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const MAX_TOOL_TEXT = 8000;
  const parts: string[] = [];
  const diffLabel = locale === "vi" ? "Khác biệt" : locale === "ja" ? "差分" : "Diff";
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (obj.type === "content" && obj.content && typeof obj.content === "object") {
      const inner = obj.content as Record<string, unknown>;
      if (typeof inner.text === "string" && inner.text.trim()) {
        parts.push(inner.text);
      }
    } else if (obj.type === "diff") {
      const p = typeof obj.path === "string" ? obj.path : "";
      const newText = typeof obj.newText === "string" ? obj.newText : "";
      parts.push(`${diffLabel} (${p}):\n${newText.slice(0, 1200)}`);
    }
  }
  if (parts.length === 0) return undefined;
  const joined = parts.join("\n\n");
  if (joined.length > MAX_TOOL_TEXT) {
    return `${joined.slice(0, MAX_TOOL_TEXT)}\n${t(locale, "diffTruncated")}`;
  }
  return joined;
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
