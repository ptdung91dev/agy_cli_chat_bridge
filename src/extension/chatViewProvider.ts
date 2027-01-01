import os from "node:os";
import path from "node:path";
import * as vscode from "vscode";
import {
  GeminiAcpClient,
  type AcpSessionResult,
  type AcpSessionUpdatePayload,
} from "../acp/acpClient.js";
import { resolveGeminiCliCommand } from "../acp/cliResolver.js";
import { buildPromptBlocks } from "../acp/uriHelper.js";
import { OrchestratorService } from "../orchestrator/orchestratorService.js";
import { ChatCheckpointManager } from "../services/chatCheckpointManager.js";
import { QuotaTracker, type PersistedDailyUsage } from "../services/quotaTracker.js";
import { applyReplyLanguageToPromptText } from "../services/replyLanguage.js";
import { WorkspaceIndexer } from "../services/workspaceIndexer.js";
import { isNoQuestionApprovalMode } from "../shared/chatFeatures.js";
import { formatError, locText } from "../shared/formatters.js";
import { t, type UiLocale } from "../shared/i18n.js";
import type {
  ConnectionStatus,
  ContextTag,
  ExtensionToWebviewMessage,
  ImageAttachmentInput,
  ModeOption,
  ModelOption,
  SlashCommandInfo,
  WebviewToExtensionMessage,
} from "../shared/types.js";
import { AttachmentController, openWorkspaceFile } from "./chat/attachments.js";
import { bindAcpClientEvents, fetchAgyUsageStdout, ProcessMonitor } from "./chat/processMonitor.js";
import { PromptQueueController } from "./chat/promptQueue.js";
import {
  applyDefaultSettingsForSession,
  deleteSessionById,
  ensureTurboInModes,
  findChatTeamConflict,
  getModelDisplayLabel,
  getSavedSessions,
  handleLoadSessionError,
  PermissionModeGuard,
  recordPromptInSessionHistory,
  redoChatCheckpoint,
  renameSavedSession,
  replayLoadedHistory,
  revertChatCheckpoint,
  routeAcpSessionUpdate,
  switchSessionMode,
  switchSessionModel,
  upsertSessionSummary,
} from "./chat/sessionHelpers.js";
import { SettingsAndSkillsController } from "./chat/settingsAndSkills.js";
import { buildWebviewHtml } from "./chat/webviewHtml.js";

const DAILY_QUOTA_KEY = "geminiCliChat.dailyUsage.v1";

/**
 * VS Code WebviewViewProvider for the Antigravity CLI chat view.
 * Bridges the Webview UI and the `agy --acp` subprocess, coordinating sessions,
 * quota tracking, checkpoints, attachments, prompt queue, settings/skills, and Team AI.
 */
export class GeminiChatViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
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
  private isSilentAboutFetch = false;
  private silentAboutBuffer = "";
  private silentAboutPromise: Promise<void> | null = null;
  private startupPromise: Promise<void> | null = null;
  private restartPromise: Promise<void> | null = null;
  private isForceStopping = false;
  private disposed = false;
  private webviewReady = false;
  private loadingSessionId: string | null = null;
  private bufferedHistoryUpdates: AcpSessionUpdatePayload[] = [];
  private lastCliWorkspaceRoot: string | null = null;

  private readonly quotaTracker: QuotaTracker;
  private readonly outputChannel: vscode.OutputChannel;
  private readonly configWatcher: vscode.Disposable;
  private readonly workspaceWatcher: vscode.Disposable;
  private readonly trustWatcher: vscode.Disposable;
  private readonly orchestrator: OrchestratorService;
  private readonly processMonitor: ProcessMonitor;
  private readonly promptQueue: PromptQueueController;
  private readonly attachments: AttachmentController;
  private readonly settingsAndSkills: SettingsAndSkillsController;
  private readonly modeGuard = new PermissionModeGuard();
  private checkpointManager: ChatCheckpointManager | null = null;
  private checkpointWorkspaceRoot: string | null = null;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly indexer: WorkspaceIndexer
  ) {
    this.outputChannel = vscode.window.createOutputChannel("Antigravity CLI Chat Bridge");
    this.quotaTracker = new QuotaTracker({
      getDailyUsage: () => this.context.globalState.get<PersistedDailyUsage>(DAILY_QUOTA_KEY),
      saveDailyUsage: (data) => this.context.globalState.update(DAILY_QUOTA_KEY, data),
    });
    this.orchestrator = new OrchestratorService(
      context.extensionPath,
      () => this.indexer.getWorkspaceRoot(),
      this.quotaTracker,
      () => this.getUiLocale(),
      () => this.settingsAndSkills.isTurboMode()
    );
    this.settingsAndSkills = new SettingsAndSkillsController({
      getWorkspaceRoot: () => this.indexer.getWorkspaceRoot(),
      getCurrentModeId: () => this.currentModeId,
      isSendingPrompt: () => this.isSendingPrompt,
      orchestrator: this.orchestrator,
      restartCli: () => this.restartCli(),
      openWorkspaceFile: (filePath, line) => this.openFile(filePath, line),
      postMessage: (msg) => this.postMessage(msg),
      notifyError: (msg) => this.notifyError(msg),
    });
    this.processMonitor = new ProcessMonitor({
      getClient: () => this.client,
      getStatus: () => ({ status: this.status, message: this.statusMessage }),
      getLocale: () => this.getUiLocale(),
      getActiveWorkers: () => this.orchestrator.getActiveWorkers(),
      stopSingleWorker: (runId, taskId) => this.orchestrator.stopSingleWorker(runId, taskId),
      isSendingPrompt: () => this.isSendingPrompt,
      isDisposed: () => this.disposed,
      outputChannel: this.outputChannel,
      postMessage: (msg) => this.postMessage(msg),
      notifyError: (msg) => this.notifyError(msg),
      onForceStopTimeout: (notice) => void this.forceStopAll(notice),
    });
    this.promptQueue = new PromptQueueController({
      getLocale: () => this.getUiLocale(),
      postMessage: (msg) => this.postMessage(msg),
      notifyError: (msg) => this.notifyError(msg),
      isBusy: () => this.isSendingPrompt || this.isPreparingPrompt,
      isClientRunning: () => Boolean(this.client?.isRunning),
      dispatchPrompt: (text, images, tags) => void this.handleSendPrompt(text, images, tags),
    });
    this.attachments = new AttachmentController({
      getWorkspaceRoot: () => this.indexer.getWorkspaceRoot(),
      getLocale: () => this.getUiLocale(),
      isWebviewReady: () => Boolean(this.view && this.webviewReady),
      postMessage: (msg) => this.postMessage(msg),
      notifyError: (msg) => this.notifyError(msg),
    });

    this.orchestrator.on("snapshot", (orchestratorState) => {
      this.postMessage({ type: "orchestratorStateUpdated", orchestratorState });
      this.processMonitor.publishRuntimeSnapshot();
    });
    this.orchestrator.on("quotaChanged", (quota) => this.postMessage({ type: "quotaUpdated", quota }));

    this.configWatcher = vscode.workspace.onDidChangeConfiguration((e) => {
      if (this.settingsAndSkills.updatingReplyLanguage) return;
      if (
        e.affectsConfiguration("geminiCliChat.replyLanguage") ||
        e.affectsConfiguration("geminiCliChat.replyLanguageCustom")
      ) {
        this.postMessage({ type: "replyLanguageUpdated", replyLanguage: this.settingsAndSkills.getReplyLanguageSettings() });
        this.postMessage({ type: "globalGeminiMdUpdated", globalGeminiMd: this.settingsAndSkills.getGlobalGeminiMdState() });
      }
      if (
        e.affectsConfiguration("geminiCliChat.allowWorkspaceFiles") ||
        e.affectsConfiguration("geminiCliChat.allowOutsideWorkspaceFiles") ||
        e.affectsConfiguration("geminiCliChat.allowFileEdit") ||
        e.affectsConfiguration("geminiCliChat.allowFileDelete") ||
        e.affectsConfiguration("geminiCliChat.dbAccessMode") ||
        e.affectsConfiguration("geminiCliChat.doFirstAskLess")
      ) {
        this.settingsAndSkills.syncPolicyAndGeminiMd();
      }
    });

    this.workspaceWatcher = vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void this.indexer.refresh();
      this.settingsAndSkills.pushFolderTrustState();
      const nextCwd = this.getEffectiveCwd();
      if (this.lastCliWorkspaceRoot && nextCwd !== this.lastCliWorkspaceRoot && this.client?.isRunning) {
        if (this.isSendingPrompt) {
          this.notifyError(this.tr(
            "Workspace changed. Please restart Antigravity CLI after the current turn finishes.",
            "Workspace đã thay đổi. Vui lòng khởi động lại Antigravity CLI sau khi lượt hiện tại kết thúc.",
            "ワークスペースが変更されました。現在の応答完了後に「↻ Antigravity CLI を再起動」してください。"
          ));
        } else {
          void this.restartCli();
        }
      }
    });
    this.trustWatcher = vscode.workspace.onDidGrantWorkspaceTrust(() => this.settingsAndSkills.pushFolderTrustState());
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
    webviewView.webview.html = buildWebviewHtml({
      webview: webviewView.webview,
      extensionUri: this.context.extensionUri,
      extensionVersion: this.context.extension?.packageJSON?.version,
      locale: this.getUiLocale(),
      status: this.status,
    });
    webviewView.webview.onDidReceiveMessage((msg: WebviewToExtensionMessage) => {
      void this.handleWebviewMessage(msg);
    }, undefined, this.context.subscriptions);
    webviewView.onDidDispose(() => {
      if (this.view === webviewView) {
        this.view = null;
        this.webviewReady = false;
      }
    }, undefined, this.context.subscriptions);
  }

  async createNewSession(): Promise<void> {
    if (this.silentAboutPromise) await this.silentAboutPromise;
    if (this.isSendingPrompt) {
      this.notifyError(this.tr(
        "Cannot create a new session while a response is in progress.",
        "Không thể tạo phiên mới khi đang xử lý phản hồi.",
        "応答処理中は新しいセッションを作成できません。"
      ));
      return;
    }
    await this.ensureConnected();
    if (!this.client?.isRunning) return;
    const res = await this.client.newSession(this.getEffectiveCwd());
    this.promptQueue.clear();
    this.modeGuard.reset();
    await this.applySessionDefaults(res);
    this.applySessionResult(res, true, t(this.getUiLocale(), "defaultNewChatTitle"));
    this.postMessage({ type: "quotaUpdated", quota: this.quotaTracker.getState() });
    void this.fetchAboutSilently();
  }

  async restartCli(): Promise<void> {
    if (this.disposed || this.isForceStopping) return;
    if (this.restartPromise) return this.restartPromise;
    this.restartPromise = (async () => {
      this.processMonitor.resetAll();
      const pendingStartup = this.startupPromise;
      const oldClient = this.client;
      this.client = null;
      this.currentSessionId = null;
      this.loadingSessionId = null;
      this.bufferedHistoryUpdates = [];
      this.isSendingPrompt = false;
      this.promptQueue.clear();
      this.modeGuard.reset();
      if (oldClient) await oldClient.forceKillTree();
      if (pendingStartup) { try { await pendingStartup; } catch { /* ignored on restart */ } }
      if (this.disposed) return;
      await this.ensureConnected(true);
      if ((this.client as GeminiAcpClient | null)?.isRunning) {
        this.settingsAndSkills.clearSkillsRestartFlagIfNeeded();
      }
    })();
    try { await this.restartPromise; } finally { this.restartPromise = null; }
  }

  async insertExplorerPaths(uris: vscode.Uri[]): Promise<void> {
    await this.attachments.insertExplorerPaths(uris);
  }

  async attachActiveFileToComposer(): Promise<void> {
    await this.attachments.attachActiveFileToComposer();
  }

  async attachSelectionToComposer(): Promise<void> {
    await this.attachments.attachSelectionToComposer();
  }

  openQuotaStatsInTerminal(): void {
    const customCli = vscode.workspace.getConfiguration("geminiCliChat").get<string>("cliPath", "").trim();
    const resolved = resolveGeminiCliCommand(customCli);
    const term = vscode.window.createTerminal({ name: "Antigravity CLI (usage)", cwd: this.getEffectiveCwd() });
    term.show(true);
    const cmd = resolved.command.includes(" ") ? `"${resolved.command}"` : resolved.command;
    term.sendText(`${cmd} usage`, true);
  }

  dispose(): void {
    this.disposed = true;
    this.processMonitor.dispose();
    this.teardownClient();
    this.configWatcher.dispose();
    this.workspaceWatcher.dispose();
    this.trustWatcher.dispose();
    this.orchestrator.dispose();
    this.outputChannel.dispose();
  }

  private getUiLocale(): UiLocale { return this.settingsAndSkills.getUiLocale(); }
  private tr(en: string, vi: string, ja: string): string { return locText(this.getUiLocale(), en, vi, ja); }
  private setStatus(status: ConnectionStatus, message?: string): void {
    this.status = status;
    this.statusMessage = message;
    this.postMessage({ type: "connectionStatus", status, message });
  }
  private notifyError(message: string): void { this.postMessage({ type: "notify", level: "error", message }); }
  private postMessage(msg: ExtensionToWebviewMessage): void { if (this.view) void this.view.webview.postMessage(msg); }
  private teardownClient(): void { if (this.client) { this.client.dispose(); this.client = null; } }
  private getEffectiveCwd(): string { return this.indexer.getWorkspaceRoot() || os.homedir(); }
  private async openFile(filePath: string, line?: number): Promise<void> {
    await openWorkspaceFile(filePath, this.indexer.getWorkspaceRoot(), this.getUiLocale(), line);
  }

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
    const st = mgr?.getState();
    this.postMessage({ type: "checkpointsUpdated", checkpoints: st?.checkpoints ?? [], canRedo: st?.canRedo ?? false });
  }

  private async handleWebviewMessage(msg: WebviewToExtensionMessage): Promise<void> {
    try {
      switch (msg.type) {
        case "ready": this.pushInitState(); void this.ensureConnected(); break;
        case "sendPrompt": await this.handleSendPrompt(msg.text, msg.images, msg.tags); break;
        case "cancelPrompt": await this.handleCancelPrompt(); break;
        case "updateQueueItem": this.promptQueue.updateItem(msg.id, msg.text); break;
        case "removeQueueItem": this.promptQueue.removeItem(msg.id); break;
        case "clearQueue": this.promptQueue.clear(); break;
        case "resumeQueue": this.promptQueue.resume(); break;
        case "forceStopAll":
          await this.forceStopAll(this.tr(
            "Force-stopped all processes and restarted the CLI.",
            "Đã buộc dừng toàn bộ tiến trình và khởi động lại CLI.",
            "全プロセスを強制終了し、CLI を再起動しました。"
          ));
          break;
        case "setProcessPanelExpanded": this.processMonitor.setPanelExpanded(Boolean(msg.expanded)); break;
        case "refreshProcesses": await this.processMonitor.refreshDescendantProcesses(true, true); break;
        case "killChildProcess": await this.processMonitor.handleKillChildProcess(msg.pid); break;
        case "readClipboardAttachments":
          await this.attachments.handleReadClipboardAttachments(msg.fallbackPaths, msg.fallbackUris ?? [], msg.handledNames);
          break;
        case "resolveDroppedAttachments":
          await this.attachments.handleResolveDroppedAttachments(msg.uris, msg.rawPaths, msg.handledNames ?? []);
          break;
        case "newSession":
          try { await this.createNewSession(); } catch (err) {
            this.notifyError(this.tr(
              `Failed to create a new session: ${formatError(err)}`,
              `Không thể tạo phiên mới: ${formatError(err)}`,
              `新しいセッションを作成できません: ${formatError(err)}`
            ));
          }
          break;
        case "loadSession": await this.handleLoadSession(msg.sessionId); break;
        case "renameSession":
          await renameSavedSession(
            this.context.workspaceState, msg.sessionId, msg.title,
            this.getUiLocale(), (m) => this.postMessage(m), (m) => this.notifyError(m)
          );
          break;
        case "deleteSession":
          if (typeof msg.sessionId === "string" && msg.sessionId.trim()) {
            await deleteSessionById(this.context.workspaceState, msg.sessionId, (m) => this.postMessage(m));
          }
          break;
        case "setReplyLanguage": await this.settingsAndSkills.handleSetReplyLanguage(msg.mode, msg.custom); break;
        case "openGlobalGeminiMd": await this.settingsAndSkills.handleOpenGlobalGeminiMd(); break;
        case "refreshGlobalGeminiMd":
          this.postMessage({ type: "globalGeminiMdUpdated", globalGeminiMd: this.settingsAndSkills.getGlobalGeminiMdState() });
          break;
        case "saveGlobalGeminiMd": this.settingsAndSkills.handleSaveGlobalGeminiMd(msg.customRules); break;
        case "refreshFolderTrust": this.settingsAndSkills.pushFolderTrustState(); break;
        case "setFolderTrust": await this.settingsAndSkills.handleSetFolderTrust(msg.decision); break;
        case "setPermissionPolicy": await this.settingsAndSkills.handleSetPermissionPolicy(msg.policy); break;
        case "refreshSkills":
          this.postMessage({ type: "skillsUpdated", skillsState: this.settingsAndSkills.buildSkillsStateSnapshot() });
          break;
        case "getSkillDetail": this.settingsAndSkills.handleGetSkillDetail(msg.source, msg.dirName); break;
        case "saveSkill": this.settingsAndSkills.handleSaveSkill(msg); break;
        case "deleteSkill":
          await this.settingsAndSkills.handleDeleteSkill(msg.source, msg.dirName, msg.name, Boolean(msg.confirmed));
          break;
        case "setSkillEnabled": this.settingsAndSkills.handleSetSkillEnabled(msg.name, msg.enabled); break;
        case "openSkillFile": await this.settingsAndSkills.handleOpenSkillFile(msg.source, msg.dirName); break;
        case "setModel": await this.handleSetModel(msg.modelId); break;
        case "setMode": await this.handleSetMode(msg.modeId); break;
        case "respondPermission":
          this.modeGuard.markPermissionResponded(msg.requestId);
          if (this.client) {
            this.client.respondPermission(
              msg.requestId,
              msg.cancelled || !msg.optionId ? { outcome: "cancelled" } : { outcome: "selected", optionId: msg.optionId }
            );
          }
          break;
        case "searchWorkspace": {
          const items = await this.indexer.search(msg.query, 24);
          this.postMessage({ type: "workspaceSearchResults", requestId: msg.requestId, items });
          break;
        }
        case "attachActiveFile": await this.attachActiveFileToComposer(); break;
        case "attachSelection": await this.attachSelectionToComposer(); break;
        case "openFile": await this.openFile(msg.path, msg.line); break;
        case "refreshQuota": await this.fetchAboutSilently(); break;
        case "openQuotaStatsTerminal": this.openQuotaStatsInTerminal(); break;
        case "restartCli": await this.restartCli(); break;
        case "restartExtension": await vscode.commands.executeCommand("workbench.action.restartExtensionHost"); break;
        case "reloadWindow": await vscode.commands.executeCommand("workbench.action.reloadWindow"); break;
        case "chatRevertCheckpoint":
          revertChatCheckpoint({
            cpId: msg.cpId,
            mode: msg.mode,
            isSendingPrompt: this.isSendingPrompt,
            manager: this.getCheckpointManager(),
            activeLeases: this.orchestrator.getActiveLeasedPaths(),
            locale: this.getUiLocale(),
            postCheckpointsUpdated: () => this.postCheckpointsUpdated(),
            postMessage: (m) => this.postMessage(m),
            notifyError: (m) => this.notifyError(m),
          });
          break;
        case "chatRedoCheckpoint":
          redoChatCheckpoint({
            isSendingPrompt: this.isSendingPrompt,
            manager: this.getCheckpointManager(),
            activeLeases: this.orchestrator.getActiveLeasedPaths(),
            locale: this.getUiLocale(),
            postCheckpointsUpdated: () => this.postCheckpointsUpdated(),
            postMessage: (m) => this.postMessage(m),
          });
          break;
        case "orchestratorOpenArtifact": {
          const targetPath = this.orchestrator.resolveArtifactPath(msg.runId, msg.file);
          if (!targetPath) {
            this.notifyError(this.tr(
              `Invalid artifact path: ${msg.file}`,
              `Đường dẫn tệp kết quả không hợp lệ: ${msg.file}`,
              `無効な成果物パスです: ${msg.file}`
            ));
            break;
          }
          if (msg.file === "debug.md") this.orchestrator.exportDebugLog(msg.runId);
          await this.openFile(targetPath);
          break;
        }
        default:
          await this.settingsAndSkills.handleOrchestratorMessage(msg);
          break;
      }
    } catch (err) {
      this.notifyError(this.tr(
        `Message handling error (${msg.type}): ${formatError(err)}`,
        `Lỗi xử lý tin nhắn (${msg.type}): ${formatError(err)}`,
        `メッセージ処理エラー (${msg.type}): ${formatError(err)}`
      ));
    }
  }

  private async ensureConnected(forceRestart: boolean = false): Promise<void> {
    if (this.disposed) return;
    if (!forceRestart && this.client?.isRunning && this.currentSessionId) return;
    if (this.startupPromise) return this.startupPromise;

    this.startupPromise = (async () => {
      let client: GeminiAcpClient | null = null;
      try {
        const cwd = this.getEffectiveCwd();
        if (!forceRestart && this.client?.isRunning && !this.currentSessionId) {
          try {
            const reuseRes = await this.client.newSession(cwd);
            if (this.disposed || !this.client?.isRunning) return;
            await this.applySessionDefaults(reuseRes);
            if (this.disposed || !this.client?.isRunning) return;
            this.applySessionResult(reuseRes, true, t(this.getUiLocale(), "defaultNewChatTitle"));
            this.setStatus("ready");
            this.processMonitor.updatePhase("idle");
            this.processMonitor.syncPolling();
            return;
          } catch { /* fall through to clean restart */ }
        }
        if (this.client) {
          const prevClient = this.client;
          this.client = null;
          await prevClient.forceKillTree();
          if (this.disposed) return;
        }

        this.setStatus("starting", t(this.getUiLocale(), "bootStep1"));
        this.processMonitor.updatePhase("starting", t(this.getUiLocale(), "bootStep1"));
        const config = vscode.workspace.getConfiguration("geminiCliChat");
        const defaultApprovalMode = config.get<string>("defaultApprovalMode", "auto");
        const skipPermissions =
          config.get<boolean>("dangerouslySkipPermissions", false) ||
          isNoQuestionApprovalMode(defaultApprovalMode);
        const resolved = resolveGeminiCliCommand(
          config.get<string>("cliPath", ""),
          process.env, process.platform, process.execPath, defaultApprovalMode, { skipPermissions }
        );
        this.outputChannel.appendLine(`[ACP] 起動中: ${resolved.command} ${resolved.args.join(" ")} (${resolved.resolvedFrom}) cwd=${cwd}`);

        const nextClient = new GeminiAcpClient({ command: resolved.command, args: resolved.args, cwd, useShell: resolved.useShell });
        this.lastCliWorkspaceRoot = cwd;
        client = nextClient;
        this.client = nextClient;
        this.bindClientEvents(nextClient);

        await nextClient.start();
        if (this.disposed || this.client !== nextClient) { nextClient.dispose(); return; }
        this.setStatus("starting", t(this.getUiLocale(), "bootStep2"));
        this.processMonitor.updatePhase("starting", t(this.getUiLocale(), "bootStep2"));
        const initRes = await nextClient.initialize();
        if (this.disposed || this.client !== nextClient) { nextClient.dispose(); return; }
        this.outputChannel.appendLine(`[ACP] 初期化完了 v${initRes.agentInfo?.version ?? "不明"}`);

        this.setStatus("starting", t(this.getUiLocale(), "bootStep3"));
        this.processMonitor.updatePhase("starting", t(this.getUiLocale(), "bootStep3"));
        const sessionRes = await nextClient.newSession(cwd);
        if (this.disposed || this.client !== nextClient) { nextClient.dispose(); return; }
        await this.applySessionDefaults(sessionRes);
        if (this.disposed || this.client !== nextClient) { nextClient.dispose(); return; }
        this.applySessionResult(sessionRes, true, t(this.getUiLocale(), "defaultNewChatTitle"));
        this.setStatus("ready");
        this.settingsAndSkills.clearSkillsRestartFlagIfNeeded();
        await this.processMonitor.captureBaselineChildPids();
        this.processMonitor.updatePhase("idle");
        this.processMonitor.syncPolling();
        void this.fetchAboutSilently();
      } catch (err) {
        const message = formatError(err);
        this.outputChannel.appendLine(`[起動エラー] ${message}`);
        if (client && this.client === client) {
          this.client = null;
          client.dispose();
          this.setStatus("error", message);
          this.processMonitor.updatePhase("error", message);
        } else if (client) {
          client.dispose();
        } else if (!this.client) {
          this.setStatus("error", message);
          this.processMonitor.updatePhase("error", message);
        }
      }
    })();
    try { await this.startupPromise; } finally { this.startupPromise = null; }
  }

  private bindClientEvents(nextClient: GeminiAcpClient): void {
    bindAcpClientEvents({
      nextClient,
      isCurrentClient: () => this.client === nextClient,
      isTurboMode: () => this.settingsAndSkills.isTurboMode(),
      onSessionUpdate: (sessionId, update) => this.handleSessionUpdate(sessionId, update),
      onTrackPermission: (requestId) => this.modeGuard.trackPermissionRequest(requestId, this.currentModeId),
      onPhaseUpdate: (phase, detail) => this.processMonitor.updatePhase(phase, detail),
      onErrorStatus: (message) => {
        this.setStatus("error", message);
        this.processMonitor.updatePhase("error", message);
      },
      onExit: (exitMessage) => {
        this.client = null;
        this.isSendingPrompt = false;
        this.processMonitor.resetAll();
        this.setStatus("stopped", exitMessage);
        this.processMonitor.updatePhase("stopped", exitMessage);
      },
      getLocale: () => this.getUiLocale(),
      outputChannel: this.outputChannel,
      postMessage: (m) => this.postMessage(m),
    });
  }

  private async handleSendPrompt(text: string, images: ImageAttachmentInput[], tags: ContextTag[]): Promise<void> {
    if (this.isSendingPrompt || this.isPreparingPrompt) {
      this.promptQueue.enqueue(text, images, tags);
      return;
    }
    this.isPreparingPrompt = true;
    try {
      if (this.silentAboutPromise) await this.silentAboutPromise;
      if (this.isSendingPrompt) { this.promptQueue.enqueue(text, images, tags); return; }
      await this.ensureConnected();
      if (this.isSendingPrompt) { this.promptQueue.enqueue(text, images, tags); return; }
      if (!this.client?.isRunning || !this.currentSessionId) {
        this.notifyError(this.tr(
          "Antigravity CLI is not ready. Please restart the CLI.",
          "Antigravity CLI chưa sẵn sàng. Vui lòng khởi động lại CLI.",
          "Antigravity CLI が準備できていません。CLI を再起動してください。"
        ));
        return;
      }
      if (!text.trim() && images.length === 0 && tags.length === 0) return;
      this.isSendingPrompt = true;
      this.isPreparingPrompt = false;
      this.promptQueue.setPaused(false);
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

    const echoTags = tags.map(({ content: _c, blob: _b, ...rest }) => rest);
    this.postMessage({ type: "userEcho", text, images, tags: echoTags, checkpointId });
    this.postMessage({ type: "assistantStart", modelId: this.currentModelId, modelLabel: getModelDisplayLabel(this.models, this.currentModelId) });

    const activeSessionId = this.currentSessionId!;
    const preTurnPids = this.processMonitor.beginTurn();
    this.processMonitor.updatePhase("waiting", t(this.getUiLocale(), "phaseWaiting"));
    this.processMonitor.syncPolling();
    this.quotaTracker.clearWarning();
    let turnStopReason = "end_turn";

    try {
      this.orchestrator.syncPolicyToWorkspace(true);
      const langSettings = this.settingsAndSkills.getReplyLanguageSettings();
      const activeLeases = this.orchestrator.getActiveLeasedPaths();
      const lockNotice = activeLeases.length > 0
        ? `\n\n[ACTIVE TEAM AI LOCKS - DO NOT MODIFY THESE FILES: ${activeLeases.flatMap((l) => l.paths.map((p) => `${p} (${l.taskId})`)).join(", ")}]`
        : "";
      const promptTextForCli = applyReplyLanguageToPromptText(text, langSettings.mode, langSettings.custom, this.settingsAndSkills.getPermissionPolicy()) + lockNotice;
      const blocks = buildPromptBlocks(promptTextForCli, images, tags, this.indexer.getWorkspaceRoot());
      const response = await this.client.prompt(activeSessionId, blocks);
      turnStopReason = response.stopReason;
      if (this.currentSessionId !== activeSessionId) return;
      const quota = this.quotaTracker.recordPromptCompletion(response, !isSlashCommand);
      if (!isSlashCommand) {
        recordPromptInSessionHistory(
          this.context.workspaceState, activeSessionId,
          trimmed || this.tr("[Image / Attachment]", "[Ảnh / Tệp đính kèm]", "[画像 / 添付ファイル]"),
          this.currentModelId, (m) => this.postMessage(m)
        );
      }
      const modelsUsed = (response._meta?.quota?.model_usage ?? []).map((m) => m.model).filter((m): m is string => Boolean(m));
      const inputTokens = response.usage?.inputTokens ?? 0;
      const outputTokens = response.usage?.outputTokens ?? 0;
      const totalTokens = response.usage?.totalTokens ?? inputTokens + outputTokens;
      const cpSummary = finalizeCheckpointNow();
      this.postMessage({ type: "quotaUpdated", quota });
      this.postMessage({
        type: "turnComplete", stopReason: response.stopReason,
        modelsUsed: modelsUsed.length > 0 ? modelsUsed : [this.currentModelId],
        turnTokens: totalTokens > 0 ? { input: inputTokens, output: outputTokens, total: totalTokens } : undefined,
        changedFiles: cpSummary?.files, checkpointId,
      });
    } catch (err) {
      turnStopReason = "error";
      if (this.currentSessionId !== activeSessionId) return;
      const cpSummary = finalizeCheckpointNow();
      const errMsg = formatError(err);
      this.postMessage({ type: "quotaUpdated", quota: this.quotaTracker.recordPossibleQuotaError(errMsg) });
      this.postMessage({
        type: "turnComplete", stopReason: "error", error: errMsg,
        modelsUsed: [this.currentModelId], changedFiles: cpSummary?.files, checkpointId,
      });
    } finally {
      finalizeCheckpointNow();
      if (this.currentSessionId === activeSessionId) {
        const shouldSweep = this.processMonitor.cancelling || this.processMonitor.hasCancelAttempted || turnStopReason === "cancelled";
        this.isSendingPrompt = false;
        this.processMonitor.endTurn();
        this.modeGuard.clearPendingPermissions();
        this.processMonitor.updatePhase(this.client?.isRunning ? "idle" : "stopped");
        this.processMonitor.syncPolling();
        if (shouldSweep && this.client?.isRunning) {
          void this.processMonitor.sweepTurnChildProcesses(preTurnPids);
        } else {
          void this.processMonitor.refreshDescendantProcesses(true);
        }
        const dispatched = this.promptQueue.tryAutoRunNext(shouldSweep, turnStopReason, this.currentSessionId === activeSessionId);
        if (!dispatched && (turnStopReason === "error" || shouldSweep) && this.promptQueue.length > 0 && this.currentSessionId === activeSessionId) {
          this.promptQueue.setPaused(true);
          this.promptQueue.postUpdated();
          if (turnStopReason === "error") this.notifyError(t(this.getUiLocale(), "queuePausedNotice"));
        }
      }
    }
  }

  private async handleLoadSession(sessionId: string): Promise<void> {
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      this.notifyError(this.tr("No valid session ID found.", "Không tìm thấy ID phiên hợp lệ.", "有効なセッション ID が見つかりませんでした。"));
      return;
    }
    if (this.silentAboutPromise) await this.silentAboutPromise;
    if (this.isSendingPrompt) {
      this.notifyError(this.tr(
        "Cannot switch sessions while a response is in progress.",
        "Không thể chuyển phiên khi đang xử lý phản hồi.",
        "応答処理中はセッションを切り替えられません。"
      ));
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
      const normalizedRes: AcpSessionResult = { ...res, sessionId: res.sessionId || sessionId };
      const existingTitle = getSavedSessions(this.context.workspaceState).find((s) => s.sessionId === normalizedRes.sessionId)?.title;
      this.promptQueue.clear();
      this.modeGuard.reset();
      this.applySessionResult(normalizedRes, true, existingTitle || t(this.getUiLocale(), "restoredSessionTitle"), Boolean(existingTitle || buffered.length > 0));
      replayLoadedHistory(buffered, this.currentModelId, this.models, this.getUiLocale(), (m) => this.postMessage(m));
      this.postMessage({ type: "quotaUpdated", quota: this.quotaTracker.getState() });
      void this.fetchAboutSilently();
    } catch (err) {
      await handleLoadSessionError({
        err, sessionId, workspaceState: this.context.workspaceState,
        locale: this.getUiLocale(), postMessage: (m) => this.postMessage(m), notifyError: (m) => this.notifyError(m),
      });
    } finally {
      this.loadingSessionId = null;
      this.bufferedHistoryUpdates = [];
    }
  }

  private async handleSetModel(modelId: string): Promise<void> {
    await this.ensureConnected();
    if (!this.client?.isRunning || !this.currentSessionId) return;
    await switchSessionModel({
      client: this.client, sessionId: this.currentSessionId, modelId, currentModelId: this.currentModelId,
      setCurrentModelId: (id) => { this.currentModelId = id; },
      globalState: this.context.globalState, workspaceState: this.context.workspaceState,
      locale: this.getUiLocale(), postMessage: (m) => this.postMessage(m), notifyError: (m) => this.notifyError(m),
      refreshQuota: () => void this.fetchAboutSilently(),
    });
  }

  private async handleSetMode(modeId: string): Promise<void> {
    await this.ensureConnected();
    if (!this.client?.isRunning || !this.currentSessionId) return;
    await switchSessionMode({
      client: this.client, sessionId: this.currentSessionId, modeId, modes: this.modes, currentModeId: this.currentModeId,
      setCurrentModeId: (id) => { this.currentModeId = id; }, modeGuard: this.modeGuard,
      syncPolicyAndGeminiMd: () => this.settingsAndSkills.syncPolicyAndGeminiMd(),
      locale: this.getUiLocale(), postMessage: (m) => this.postMessage(m), notifyError: (m) => this.notifyError(m),
    });
  }

  private async fetchAboutSilently(): Promise<void> {
    if (this.silentAboutPromise) return this.silentAboutPromise;
    this.silentAboutPromise = (async () => {
      try {
        const stdout = await fetchAgyUsageStdout();
        if (stdout.trim()) {
          this.postMessage({ type: "quotaUpdated", quota: this.quotaTracker.updateAgyUsage(stdout) });
          return;
        }
      } catch (err) {
        this.outputChannel.appendLine(`[agy usage] ${formatError(err)}`);
      }
      if (!this.client?.isRunning || !this.currentSessionId || this.isSendingPrompt) return;
      this.isSilentAboutFetch = true;
      this.silentAboutBuffer = "";
      try {
        await this.client.prompt(this.currentSessionId, [{ type: "text", text: "/usage" }], 10000);
        if (this.silentAboutBuffer.trim()) {
          this.postMessage({ type: "quotaUpdated", quota: this.quotaTracker.updateAgyUsage(this.silentAboutBuffer) });
        }
      } catch (err) {
        this.outputChannel.appendLine(`[usage] ${formatError(err)}`);
      } finally {
        this.isSilentAboutFetch = false;
        this.silentAboutBuffer = "";
      }
    })();
    try { await this.silentAboutPromise; } finally { this.silentAboutPromise = null; }
  }

  private handleIncomingModeUpdate(modeId: string): void {
    this.modeGuard.handleIncomingModeUpdate({
      modeId, currentModeId: this.currentModeId,
      setCurrentModeId: (id) => { this.currentModeId = id; },
      client: this.client, currentSessionId: this.currentSessionId,
      outputChannel: this.outputChannel, postMessage: (m) => this.postMessage(m),
    });
  }

  private handleSessionUpdate(sessionId: string, update: AcpSessionUpdatePayload): void {
    const isForLoading = Boolean(this.loadingSessionId && sessionId === this.loadingSessionId);
    if (!isForLoading && this.currentSessionId && sessionId && sessionId !== this.currentSessionId) return;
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
    routeAcpSessionUpdate({
      update,
      isSendingPrompt: this.isSendingPrompt,
      isSilentAboutFetch: this.isSilentAboutFetch,
      appendSilentAbout: (text) => { this.silentAboutBuffer += text; },
      onModeUpdate: (modeId) => this.handleIncomingModeUpdate(modeId),
      getPhase: () => this.processMonitor.phase,
      isCancelling: () => this.processMonitor.cancelling,
      getActiveToolCount: () => this.processMonitor.activeToolCount,
      getFirstActiveToolTitle: () => this.processMonitor.getFirstActiveToolTitle(),
      setActiveTool: (id, title, status) => this.processMonitor.setActiveTool(id, title, status),
      deleteActiveTool: (id) => this.processMonitor.deleteActiveTool(id),
      updatePhase: (phase, detail) => this.processMonitor.updatePhase(phase, detail),
      refreshProcesses: () => void this.processMonitor.refreshDescendantProcesses(true),
      updateContextQuota: (used, size) => {
        this.postMessage({ type: "quotaUpdated", quota: this.quotaTracker.updateContextWindow(used, size) });
      },
      setSlashCommands: (cmds) => { this.slashCommands = cmds; },
      detectAndCancelConflict: (tool, status, contentText) => {
        if (!this.currentSessionId) return;
        const conflict = findChatTeamConflict({
          tool, status, contentText,
          workspaceRoot: this.indexer.getWorkspaceRoot(),
          activeLeases: this.orchestrator.getActiveLeasedPaths(),
        });
        if (conflict) {
          this.processMonitor.setCancelling(true);
          this.promptQueue.setPaused(true);
          this.promptQueue.postUpdated();
          this.client?.cancel(this.currentSessionId);
          this.postMessage({ type: "notify", level: "error", message: t(this.getUiLocale(), "chatTeamConflictNotice", conflict) });
        }
      },
      locale: this.getUiLocale(),
      postMessage: (m) => this.postMessage(m),
    });
  }

  private async applySessionDefaults(res: AcpSessionResult): Promise<void> {
    if (!this.client) return;
    await applyDefaultSettingsForSession({
      client: this.client, res, globalState: this.context.globalState, currentModelId: this.currentModelId,
      setCurrentModelId: (id) => { this.currentModelId = id; },
      setCurrentModeId: (id) => { this.currentModeId = id; },
      outputChannel: this.outputChannel, postMessage: (m) => this.postMessage(m),
    });
  }

  private applySessionResult(res: AcpSessionResult, resetTimeline: boolean, title: string, persistInHistory: boolean = false): void {
    if (typeof res.sessionId === "string" && res.sessionId.trim()) this.currentSessionId = res.sessionId;
    if (res.models?.availableModels) this.models = res.models.availableModels;
    if (res.models?.currentModelId) this.currentModelId = res.models.currentModelId;
    if (res.modes?.availableModes) this.modes = ensureTurboInModes(res.modes.availableModes);
    if (res.modes?.currentModeId) this.currentModeId = res.modes.currentModeId;
    const metaTier = res._meta?.antigravity?.tier;
    if (metaTier?.name || metaTier?.id) {
      this.postMessage({ type: "quotaUpdated", quota: this.quotaTracker.updateTierFromMeta(metaTier.name, metaTier.id) });
    }
    if (resetTimeline) this.quotaTracker.resetSession();
    if (persistInHistory) {
      upsertSessionSummary(this.context.workspaceState, { sessionId: res.sessionId, title, updatedAt: new Date().toISOString(), modelId: this.currentModelId });
    }
    this.postMessage({
      type: "sessionChanged", sessionId: res.sessionId, sessions: getSavedSessions(this.context.workspaceState),
      models: this.models, currentModelId: this.currentModelId, modes: this.modes, currentModeId: this.currentModeId,
      slashCommands: this.slashCommands, resetTimeline, title,
    });
  }

  private pushInitState(): void {
    this.webviewReady = true;
    const maxImageSizeMB = vscode.workspace.getConfiguration("geminiCliChat").get<number>("maxImageSizeMB", 5);
    const root = this.indexer.getWorkspaceRoot();
    this.orchestrator.syncPolicyToWorkspace(true);
    const cpState = this.getCheckpointManager()?.getState();
    this.postMessage({
      type: "initState", status: this.status, statusMessage: this.statusMessage, sessionId: this.currentSessionId,
      sessions: getSavedSessions(this.context.workspaceState), models: this.models, currentModelId: this.currentModelId,
      modes: this.modes, currentModeId: this.currentModeId, slashCommands: this.slashCommands,
      quota: this.quotaTracker.getState(), workspaceName: root ? path.basename(root) : t(this.getUiLocale(), "noWorkspaceLabel"),
      hasWorkspace: Boolean(root), maxImageSizeMB, runtime: this.processMonitor.buildRuntimeSnapshot(),
      replyLanguage: this.settingsAndSkills.getReplyLanguageSettings(), skillsState: this.settingsAndSkills.buildSkillsStateSnapshot(),
      globalGeminiMd: this.settingsAndSkills.getGlobalGeminiMdState(), folderTrust: this.settingsAndSkills.getFolderTrustState(),
      permissionPolicy: this.settingsAndSkills.getPermissionPolicy(), orchestratorState: this.orchestrator.getSnapshot(),
      promptQueue: this.promptQueue.getSummaries(), queuePaused: this.promptQueue.isPaused,
      checkpoints: cpState?.checkpoints ?? [], canRedoCheckpoint: cpState?.canRedo ?? false,
    });
    this.attachments.flushPending();
  }

  private async handleCancelPrompt(): Promise<void> {
    if (!this.client || !this.currentSessionId) return;
    if (!this.isSendingPrompt && !this.processMonitor.cancelling) {
      await this.processMonitor.sweepTurnChildProcesses(this.processMonitor.getBaselinePids());
      return;
    }
    if (this.processMonitor.cancelling) {
      await this.forceStopAll(this.tr(
        "Force-stopped and terminated all related subprocesses.",
        "Đã buộc dừng và kết thúc toàn bộ tiến trình con liên quan.",
        "強制停止を実行し、関連するサブプロセスをすべて終了しました。"
      ));
      return;
    }
    this.processMonitor.setCancelling(true);
    this.processMonitor.setCancelAttempted(true);
    this.processMonitor.updatePhase("cancelling", t(this.getUiLocale(), "phaseCancelling"));
    this.processMonitor.syncPolling();
    this.client.cancel(this.currentSessionId);
    this.processMonitor.scheduleCancelEscalation();
  }

  private async forceStopAll(notice: string): Promise<void> {
    if (this.isForceStopping) return;
    this.isForceStopping = true;
    try {
      this.processMonitor.resetAll();
      const wasRunningPrompt = this.isSendingPrompt;
      const oldClient = this.client;
      const pendingStartup = this.startupPromise;
      this.client = null;
      this.currentSessionId = null;
      this.isSendingPrompt = false;
      this.promptQueue.clear();
      this.modeGuard.reset();
      if (wasRunningPrompt) {
        this.postMessage({ type: "turnComplete", stopReason: "cancelled", error: notice, modelsUsed: [this.currentModelId] });
      }
      if (oldClient) await oldClient.forceKillTree();
      if (pendingStartup) { try { await pendingStartup; } catch { /* ignored on force stop */ } }
      this.setStatus("stopped", notice);
      this.processMonitor.updatePhase("stopped", notice);
      if (!this.disposed) await this.ensureConnected(true);
    } finally {
      this.isForceStopping = false;
    }
  }
}
