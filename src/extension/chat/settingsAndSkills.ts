import * as vscode from "vscode";
import type { OrchestratorService } from "../../orchestrator/orchestratorService.js";
import {
  checkFolderTrust,
  normalizeTrustPath,
  saveFolderTrustDecision,
} from "../../services/folderTrust.js";
import {
  readGlobalGeminiMdState,
  syncGlobalGeminiMdLanguage,
  writeGlobalGeminiMd,
} from "../../services/globalGeminiMd.js";
import {
  detectGeminiMdLanguageConflictText,
  getGlobalGeminiMdPath,
  normalizeReplyLanguageMode,
} from "../../services/replyLanguage.js";
import {
  deleteWorkspaceSkill,
  listWorkspaceSkills,
  readWorkspaceSkillDetail,
  saveWorkspaceSkill,
  setWorkspaceSkillEnabled,
} from "../../services/skillManager.js";
import { isNoQuestionApprovalMode } from "../../shared/chatFeatures.js";
import { formatError, locText } from "../../shared/formatters.js";
import { resolveUiLocale, t, type UiLocale } from "../../shared/i18n.js";
import { normalizePermissionPolicy, type PermissionPolicy } from "../../shared/permissionPolicy.js";
import type {
  ExtensionToWebviewMessage,
  FolderTrustState,
  GlobalGeminiMdState,
  ReplyLanguageMode,
  ReplyLanguageSettings,
  SkillsStateSnapshot,
  WebviewToExtensionMessage,
  WorkspaceSkillSource,
} from "../../shared/types.js";

export interface SettingsAndSkillsDeps {
  getWorkspaceRoot: () => string | undefined;
  getCurrentModeId: () => string;
  isSendingPrompt: () => boolean;
  orchestrator: OrchestratorService;
  restartCli: () => Promise<void>;
  openWorkspaceFile: (filePath: string, line?: number) => Promise<void>;
  postMessage: (msg: ExtensionToWebviewMessage) => void;
  notifyError: (message: string) => void;
}

/**
 * Manages reply language settings, permission policy, global GEMINI.md rules,
 * folder trust state, and workspace skill CRUD operations.
 */
export class SettingsAndSkillsController {
  private skillsNeedsRestart = false;
  private isUpdatingReplyLanguage = false;
  private dismissedTrustFolders = new Set<string>();

  constructor(private readonly deps: SettingsAndSkillsDeps) {}

  get updatingReplyLanguage(): boolean {
    return this.isUpdatingReplyLanguage;
  }

  getUiLocale(): UiLocale {
    return resolveUiLocale(this.getReplyLanguageSettings().mode);
  }

  getPermissionPolicy(): PermissionPolicy {
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    return normalizePermissionPolicy({
      allowWorkspaceFiles: config.get<boolean>("allowWorkspaceFiles", true),
      allowOutsideWorkspaceFiles: config.get<boolean>("allowOutsideWorkspaceFiles", false),
      allowFileEdit: config.get<boolean>("allowFileEdit", true),
      allowFileDelete: config.get<boolean>("allowFileDelete", false),
      dbAccessMode: config.get<"readonly" | "readwrite">("dbAccessMode", "readonly"),
      doFirstAskLess: config.get<boolean>("doFirstAskLess", true),
      turboNoQuestion: isNoQuestionApprovalMode(this.deps.getCurrentModeId()),
    });
  }

  isTurboMode(): boolean {
    return (
      isNoQuestionApprovalMode(this.deps.getCurrentModeId()) ||
      this.getPermissionPolicy().turboNoQuestion === true
    );
  }

  syncPolicyAndGeminiMd(): void {
    const next = this.getPermissionPolicy();
    this.deps.orchestrator.syncPolicyToWorkspace();
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    const mode = normalizeReplyLanguageMode(config.get<string>("replyLanguage", "en"));
    const custom = config.get<string>("replyLanguageCustom", "");
    const globalGeminiMd = syncGlobalGeminiMdLanguage(mode, custom, undefined, "", next);
    this.deps.postMessage({ type: "permissionPolicyUpdated", permissionPolicy: next });
    this.deps.postMessage({ type: "globalGeminiMdUpdated", globalGeminiMd });
  }

  async handleSetPermissionPolicy(partial: Partial<PermissionPolicy>): Promise<void> {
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
      this.deps.orchestrator.syncPolicyToWorkspace();
      const mode = normalizeReplyLanguageMode(config.get<string>("replyLanguage", "en"));
      const custom = config.get<string>("replyLanguageCustom", "");
      const globalGeminiMd = syncGlobalGeminiMdLanguage(mode, custom, undefined, "", next);
      this.deps.postMessage({ type: "permissionPolicyUpdated", permissionPolicy: next });
      this.deps.postMessage({ type: "globalGeminiMdUpdated", globalGeminiMd });
    } catch (err) {
      this.deps.notifyError(`Failed to save permission rules: ${formatError(err)}`);
    } finally {
      this.isUpdatingReplyLanguage = false;
    }
  }

  getGlobalGeminiMdState(): GlobalGeminiMdState {
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    const mode = normalizeReplyLanguageMode(config.get<string>("replyLanguage", "en"));
    const custom = config.get<string>("replyLanguageCustom", "");
    return readGlobalGeminiMdState(mode, custom, undefined, this.getPermissionPolicy());
  }

  getReplyLanguageSettings(): ReplyLanguageSettings {
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    const mode = normalizeReplyLanguageMode(config.get<string>("replyLanguage", "en"));
    const custom = config.get<string>("replyLanguageCustom", "");
    const mdState = readGlobalGeminiMdState(mode, custom, undefined, this.getPermissionPolicy());
    const geminiMdConflict = detectGeminiMdLanguageConflictText(mdState.customRules, mode);
    return { mode, custom, geminiMdConflict };
  }

  clearSkillsRestartFlagIfNeeded(): void {
    if (this.skillsNeedsRestart) {
      this.skillsNeedsRestart = false;
      this.deps.postMessage({
        type: "skillsUpdated",
        skillsState: this.buildSkillsStateSnapshot(),
      });
    }
  }

  buildSkillsStateSnapshot(error?: string): SkillsStateSnapshot {
    const root = this.deps.getWorkspaceRoot();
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

  async handleSetReplyLanguage(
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

      // Sync global common language rules and fixed permission rules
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

    this.deps.postMessage({
      type: "replyLanguageUpdated",
      replyLanguage: this.getReplyLanguageSettings(),
    });
    this.deps.postMessage({
      type: "globalGeminiMdUpdated",
      globalGeminiMd,
    });
  }

  getFolderTrustState(): FolderTrustState {
    const root = this.deps.getWorkspaceRoot() || null;
    const norm = root ? normalizeTrustPath(root) : "";
    return checkFolderTrust(root, {
      vscodeTrusted: vscode.workspace.isTrusted,
      dismissed: Boolean(norm && this.dismissedTrustFolders.has(norm)),
    });
  }

  pushFolderTrustState(): void {
    this.deps.postMessage({
      type: "folderTrustUpdated",
      folderTrust: this.getFolderTrustState(),
    });
  }

  async handleSetFolderTrust(
    decision: "TRUST_FOLDER" | "TRUST_PARENT" | "DISMISS"
  ): Promise<void> {
    const root = this.deps.getWorkspaceRoot();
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
      this.deps.postMessage({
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

      if (this.deps.isSendingPrompt()) {
        this.deps.notifyError(t(this.getUiLocale(), "trustSavedNotice"));
        return;
      }
      await this.deps.restartCli();
    } catch (err) {
      this.deps.postMessage({
        type: "folderTrustUpdated",
        folderTrust: {
          ...current,
          error: formatError(err),
        },
      });
    }
  }

  handleSaveGlobalGeminiMd(customRules: string): void {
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
      this.deps.postMessage({
        type: "globalGeminiMdUpdated",
        globalGeminiMd,
        saved: true,
      });
      this.deps.postMessage({
        type: "replyLanguageUpdated",
        replyLanguage: this.getReplyLanguageSettings(),
      });
    } catch (err) {
      this.deps.postMessage({
        type: "globalGeminiMdError",
        message: t(this.getUiLocale(), "geminiMdSaveError", { err: formatError(err) }),
      });
    }
  }

  async handleOpenGlobalGeminiMd(): Promise<void> {
    const filePath = getGlobalGeminiMdPath();
    await this.deps.openWorkspaceFile(filePath);
  }

  handleGetSkillDetail(source: WorkspaceSkillSource, dirName: string): void {
    const root = this.deps.getWorkspaceRoot();
    if (!root) {
      this.deps.postMessage({
        type: "skillDetailLoaded",
        skill: null,
        error: t(this.getUiLocale(), "skillsNoWorkspace"),
      });
      return;
    }
    try {
      const skill = readWorkspaceSkillDetail(root, source, dirName);
      this.deps.postMessage({ type: "skillDetailLoaded", skill });
    } catch (err) {
      this.deps.postMessage({
        type: "skillDetailLoaded",
        skill: null,
        error: formatError(err),
      });
    }
  }

  handleSaveSkill(msg: {
    isNew: boolean;
    source?: WorkspaceSkillSource;
    dirName?: string;
    name: string;
    description: string;
    body: string;
  }): void {
    const root = this.deps.getWorkspaceRoot();
    if (!root) {
      this.deps.postMessage({
        type: "skillSaveError",
        message: t(this.getUiLocale(), "skillSaveNoWorkspace"),
      });
      return;
    }
    try {
      const skill = saveWorkspaceSkill(root, msg);
      this.skillsNeedsRestart = true;
      this.deps.postMessage({
        type: "skillSaved",
        skill,
        skillsState: this.buildSkillsStateSnapshot(),
      });
    } catch (err) {
      this.deps.postMessage({
        type: "skillSaveError",
        message: formatError(err),
      });
    }
  }

  async handleDeleteSkill(
    source: WorkspaceSkillSource,
    dirName: string,
    name: string,
    alreadyConfirmedInUi: boolean = false
  ): Promise<void> {
    const root = this.deps.getWorkspaceRoot();
    if (!root) {
      this.deps.notifyError(t(this.getUiLocale(), "skillDeleteNoWorkspace"));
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
      this.deps.postMessage({
        type: "skillsUpdated",
        skillsState: this.buildSkillsStateSnapshot(),
      });
    } catch (err) {
      this.deps.notifyError(
        locText(
          this.getUiLocale(),
          `Failed to delete skill: ${formatError(err)}`,
          `Không thể xóa kỹ năng: ${formatError(err)}`,
          `スキルを削除できませんでした: ${formatError(err)}`
        )
      );
    }
  }

  handleSetSkillEnabled(name: string, enabled: boolean): void {
    const root = this.deps.getWorkspaceRoot();
    if (!root) {
      this.deps.notifyError(t(this.getUiLocale(), "skillToggleNoWorkspace"));
      return;
    }
    try {
      setWorkspaceSkillEnabled(root, name, enabled);
      this.skillsNeedsRestart = true;
      this.deps.postMessage({
        type: "skillsUpdated",
        skillsState: this.buildSkillsStateSnapshot(),
      });
    } catch (err) {
      this.deps.postMessage({
        type: "skillsUpdated",
        skillsState: this.buildSkillsStateSnapshot(formatError(err)),
      });
      this.deps.notifyError(
        locText(
          this.getUiLocale(),
          `Failed to update skill settings: ${formatError(err)}`,
          `Không thể cập nhật cài đặt kỹ năng: ${formatError(err)}`,
          `スキル設定を更新できませんでした: ${formatError(err)}`
        )
      );
    }
  }

  async handleOpenSkillFile(
    source: WorkspaceSkillSource,
    dirName: string
  ): Promise<void> {
    const root = this.deps.getWorkspaceRoot();
    if (!root) return;
    try {
      const skill = readWorkspaceSkillDetail(root, source, dirName);
      await this.deps.openWorkspaceFile(skill.filePath);
    } catch (err) {
      this.deps.notifyError(
        locText(
          this.getUiLocale(),
          `Failed to open skill file: ${formatError(err)}`,
          `Không thể mở tệp kỹ năng: ${formatError(err)}`,
          `スキルファイルを開けませんでした: ${formatError(err)}`
        )
      );
    }
  }

  /** Dispatch Team AI orchestrator IPC messages from the Webview. */
  async handleOrchestratorMessage(msg: WebviewToExtensionMessage): Promise<void> {
    const locale = this.getUiLocale();
    const tr = (en: string, vi: string, ja: string) => locText(locale, en, vi, ja);
    switch (msg.type) {
      case "orchestratorRefresh":
        this.deps.orchestrator.refreshGovernor();
        this.deps.orchestrator.refreshSkillHealth();
        this.deps.postMessage({
          type: "orchestratorStateUpdated",
          orchestratorState: this.deps.orchestrator.getSnapshot(),
        });
        break;
      case "orchestratorStartRun":
        void this.deps.orchestrator.startRun(msg.prompt, msg.images, msg.tags).catch((err) => {
          this.deps.notifyError(`Orchestrator error: ${formatError(err)}`);
        });
        break;
      case "orchestratorResumeRun":
        void this.deps.orchestrator.resumeRun(msg.runId).catch((err) => {
          this.deps.notifyError(`Orchestrator error: ${formatError(err)}`);
        });
        break;
      case "orchestratorStopAll": {
        const stopped = await this.deps.orchestrator.stopAll();
        if (stopped.stoppedRunId) {
          this.deps.postMessage({
            type: "notify",
            level: "info",
            message: tr(
              `Emergency stopped Run '${stopped.stoppedRunId}'.`,
              `Đã dừng khẩn cấp Run '${stopped.stoppedRunId}'.`,
              `Run '${stopped.stoppedRunId}' を緊急停止しました。`
            ),
          });
        }
        break;
      }
      case "orchestratorRollbackRun": {
        const rb = this.deps.orchestrator.rollbackRun(msg.runId);
        this.deps.postMessage({
          type: "notify",
          level: "info",
          message: tr(
            `Rollback done: ${rb.restored.length} restored / ${rb.deleted.length} deleted`,
            `Đã khôi phục: ${rb.restored.length} tệp / xóa ${rb.deleted.length} tệp`,
            `復元完了: ${rb.restored.length} 件復元 / ${rb.deleted.length} 件削除`
          ),
        });
        break;
      }
      case "orchestratorKeepStoppedFiles":
        this.deps.orchestrator.keepStoppedFiles();
        break;
      case "orchestratorResolveEscalation":
        this.deps.orchestrator.resolveEscalation(msg.runId, msg.escalationId, msg.resolution);
        if (/abort|cancel|stop|hủy|中止/i.test(msg.resolution)) {
          this.deps.orchestrator.abortRun(msg.runId);
        } else if (/resume|continue|allow|tiếp tục|cho phép|再開|続行|許可/i.test(msg.resolution)) {
          void this.deps.orchestrator.resumeRun(msg.runId).catch((err) => {
            this.deps.notifyError(`Orchestrator error: ${formatError(err)}`);
          });
        }
        break;
      case "orchestratorBootstrapSkills": {
        const res = this.deps.orchestrator.bootstrapSkills();
        this.deps.postMessage({ type: "skillsUpdated", skillsState: this.buildSkillsStateSnapshot() });
        const fp = this.deps.orchestrator.getSnapshot().fingerprint;
        const stacksLabel = fp?.detectedStacks?.length ? ` (${fp.detectedStacks.join(", ")})` : "";
        this.deps.postMessage({
          type: "notify",
          level: "info",
          message: tr(
            `Stack skills synced${stacksLabel}: created ${res.written.length}, proposed ${res.proposed.length}, unchanged ${res.skipped.length}.`,
            `Đã đồng bộ kỹ năng${stacksLabel}: tạo mới ${res.written.length}, đề xuất ${res.proposed.length}, giữ nguyên ${res.skipped.length}.`,
            `Stack スキルを同期しました${stacksLabel}: 作成 ${res.written.length}, 提案 ${res.proposed.length}, 維持 ${res.skipped.length}。`
          ),
        });
        break;
      }
      case "orchestratorViewRun":
        this.deps.orchestrator.viewRun(msg.runId);
        break;
      case "orchestratorCloseRunView":
        this.deps.orchestrator.closeRunView();
        break;
      case "orchestratorSetModels":
        await this.deps.orchestrator.setModels({
          leadModel: msg.leadModel,
          workerModel: msg.workerModel,
        });
        break;
      case "orchestratorStopWorker":
        await this.deps.orchestrator.stopSingleWorker(msg.runId, msg.taskId);
        break;
    }
  }
}
