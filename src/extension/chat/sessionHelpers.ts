import path from "node:path";
import * as vscode from "vscode";
import {
  AcpSessionResult,
  AcpSessionUpdatePayload,
  GeminiAcpClient,
  parseModeUpdateChunk,
} from "../../acp/acpClient.js";
import { pathsMayOverlap } from "../../orchestrator/specValidator.js";
import type { ChatCheckpointManager } from "../../services/chatCheckpointManager.js";
import {
  DEFAULT_NEW_CHAT_TITLE,
  isMissingCliSessionError,
  removeSessionById,
  sanitizeSavedSessions,
  upsertActiveSessionOnPrompt,
} from "../../services/sessionHistory.js";
import {
  isNoQuestionApprovalMode,
  normalizeApprovalModeId,
  shouldAttemptYoloRestore,
  shouldPreventYoloDowngrade,
} from "../../shared/chatFeatures.js";
import { formatError, locText } from "../../shared/formatters.js";
import { t, type UiLocale } from "../../shared/i18n.js";
import type {
  ExtensionToWebviewMessage,
  ModeOption,
  ModelOption,
  SessionSummary,
  SlashCommandInfo,
  ToolCallItem,
} from "../../shared/types.js";

export const SESSIONS_KEY = "geminiCliChat.sessions.v1";
export const LAST_MODEL_KEY = "geminiCliChat.lastSelectedModelId.v1";

/** Ensure the synthetic Turbo mode option is present in the available modes list. */
export function ensureTurboInModes(modes: ModeOption[]): ModeOption[] {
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

/** Extract bounded human-readable content or diff text from an ACP tool call payload. */
export function extractDisplayToolContent(content: unknown, locale: UiLocale = "en"): string | undefined {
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

/** Convert a raw ACP tool call update into the UI ToolCallItem shape. */
export function toDisplayToolCall(
  u: {
    toolCallId: string;
    status?: "pending" | "in_progress" | "completed" | "failed";
    title?: string;
    kind?: string;
    content?: unknown;
    locations?: Array<{ path: string; line?: number }>;
  },
  locale: UiLocale
): ToolCallItem {
  return {
    toolCallId: u.toolCallId,
    title: u.title || locText(locale, "Tool execution", "Thực thi công cụ", "ツール実行"),
    kind: u.kind,
    status: u.status || "pending",
    contentText: extractDisplayToolContent(u.content, locale),
    locations: u.locations,
  };
}

/** Return the display label for a model ID using available models as lookup. */
export function getModelDisplayLabel(models: ModelOption[], modelId: string): string {
  const found = models.find((m) => m.modelId === modelId);
  return found?.displayName || found?.name || modelId || "auto";
}

/** Replay history chunks delivered by CLI during `session/load` into the Webview timeline. */
export function replayLoadedHistory(
  updates: AcpSessionUpdatePayload[],
  currentModelId: string,
  models: ModelOption[],
  locale: UiLocale,
  postMessage: (msg: ExtensionToWebviewMessage) => void
): void {
  if (updates.length === 0) return;

  let assistantOpen = false;
  const ensureAssistantOpen = () => {
    if (assistantOpen) return;
    assistantOpen = true;
    postMessage({
      type: "assistantStart",
      modelId: currentModelId,
      modelLabel: getModelDisplayLabel(models, currentModelId),
    });
  };
  const closeAssistantIfOpen = () => {
    if (!assistantOpen) return;
    assistantOpen = false;
    postMessage({
      type: "turnComplete",
      stopReason: "end_turn",
      modelsUsed: [currentModelId],
    });
  };

  for (const update of updates) {
    if (update.sessionUpdate === "user_message_chunk") {
      const text = (update as { content?: { text?: string } }).content?.text;
      if (typeof text === "string" && text.trim()) {
        closeAssistantIfOpen();
        postMessage({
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
        postMessage({ type: "thoughtChunk", text });
      }
      continue;
    }
    if (update.sessionUpdate === "agent_message_chunk") {
      const text = (update as { content?: { text?: string } }).content?.text;
      if (typeof text === "string" && text.length > 0) {
        ensureAssistantOpen();
        postMessage({ type: "messageChunk", text });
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
      postMessage({
        type: "toolCallUpdate",
        toolCall: toDisplayToolCall(u, locale),
      });
    }
  }

  closeAssistantIfOpen();
}

/** Read and sanitize saved session summaries from workspaceState. */
export function getSavedSessions(workspaceState: vscode.Memento): SessionSummary[] {
  const raw = workspaceState.get<unknown>(SESSIONS_KEY, []);
  const { sessions, changed } = sanitizeSavedSessions(raw);
  if (changed) {
    void workspaceState.update(SESSIONS_KEY, sessions);
  }
  return sessions;
}

/** Insert or move a session summary to the top of saved history. */
export function upsertSessionSummary(
  workspaceState: vscode.Memento,
  summary: SessionSummary
): void {
  const { sessions } = sanitizeSavedSessions([
    summary,
    ...getSavedSessions(workspaceState).filter((s) => s.sessionId !== summary.sessionId),
  ]);
  void workspaceState.update(SESSIONS_KEY, sessions);
}

/** Update history when a user prompt is sent and notify the Webview. */
export function recordPromptInSessionHistory(
  workspaceState: vscode.Memento,
  sessionId: string,
  rawPrompt: string,
  currentModelId: string,
  postMessage: (msg: ExtensionToWebviewMessage) => void
): void {
  const next = upsertActiveSessionOnPrompt(
    getSavedSessions(workspaceState),
    sessionId,
    rawPrompt,
    currentModelId
  );
  void workspaceState.update(SESSIONS_KEY, next);
  postMessage({ type: "sessionsUpdated", sessions: next });
}

/** Persist updated modelId and timestamp for the currently active session. */
export function persistCurrentSessionMeta(
  workspaceState: vscode.Memento,
  currentSessionId: string | null,
  currentModelId: string
): void {
  if (!currentSessionId) return;
  const list = getSavedSessions(workspaceState);
  const target = list.find((s) => s.sessionId === currentSessionId);
  if (target) {
    target.modelId = currentModelId;
    target.updatedAt = new Date().toISOString();
    void workspaceState.update(SESSIONS_KEY, list);
  }
}

/** Remove a session from workspaceState and push the updated list to Webview. */
export async function deleteSessionById(
  workspaceState: vscode.Memento,
  sessionId: string,
  postMessage: (msg: ExtensionToWebviewMessage) => void
): Promise<boolean> {
  const removed = removeSessionById(getSavedSessions(workspaceState), sessionId);
  if (!removed.removed) return false;
  await workspaceState.update(SESSIONS_KEY, removed.sessions);
  postMessage({ type: "sessionsUpdated", sessions: removed.sessions });
  return true;
}

/** Rename a saved session directly or by prompting the user via VS Code InputBox. */
export async function renameSavedSession(
  workspaceState: vscode.Memento,
  sessionId: string,
  providedTitle: string | undefined,
  locale: UiLocale,
  postMessage: (msg: ExtensionToWebviewMessage) => void,
  notifyError: (msg: string) => void
): Promise<void> {
  if (typeof sessionId !== "string" || !sessionId.trim()) {
    return;
  }
  const list = getSavedSessions(workspaceState);
  const target = list.find((s) => s.sessionId === sessionId);
  if (!target) {
    notifyError(
      locText(
        locale,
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
      title: locText(locale, "Rename chat", "Đổi tên cuộc trò chuyện", "チャット名の変更"),
      prompt: locText(
        locale,
        "Enter a new chat name",
        "Nhập tên mới cho cuộc trò chuyện",
        "新しいチャット名を入力してください"
      ),
      value: target.title || "",
      valueSelection: [0, (target.title || "").length],
      validateInput: (val) => {
        const trimmed = val.trim();
        if (trimmed.length === 0) {
          return locText(
            locale,
            "Please enter a chat name.",
            "Vui lòng nhập tên cuộc trò chuyện.",
            "チャット名を入力してください。"
          );
        }
        if (
          trimmed === DEFAULT_NEW_CHAT_TITLE ||
          trimmed === t(locale, "defaultNewChatTitle")
        ) {
          return locText(
            locale,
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
    nextTitle === t(locale, "defaultNewChatTitle")
  ) {
    return;
  }

  // Re-read history after awaiting user input so concurrent updates are preserved
  const latestList = getSavedSessions(workspaceState);
  const latestTarget = latestList.find((s) => s.sessionId === sessionId);
  if (!latestTarget) {
    notifyError(
      locText(
        locale,
        "Session to rename was not found.",
        "Không tìm thấy phiên cần đổi tên.",
        "名前を変更する対象のセッションが見つかりません。"
      )
    );
    return;
  }
  latestTarget.title = nextTitle;
  await workspaceState.update(SESSIONS_KEY, latestList);
  postMessage({ type: "sessionsUpdated", sessions: latestList });
}

/** Apply configured default model and approval mode when initializing a new ACP session. */
export async function applyDefaultSettingsForSession(params: {
  client: GeminiAcpClient;
  res: AcpSessionResult;
  globalState: vscode.Memento;
  currentModelId: string;
  setCurrentModelId: (id: string) => void;
  setCurrentModeId: (id: string) => void;
  outputChannel: vscode.OutputChannel;
  postMessage: (msg: ExtensionToWebviewMessage) => void;
}): Promise<void> {
  const {
    client,
    res,
    globalState,
    currentModelId,
    setCurrentModelId,
    setCurrentModeId,
    outputChannel,
    postMessage,
  } = params;
  if (!client.isRunning) return;

  const config = vscode.workspace.getConfiguration("geminiCliChat");
  const configuredDefaultModel = config.get<string>("defaultModel", "").trim();
  const lastSelectedModel = globalState.get<string>(LAST_MODEL_KEY, "").trim();
  const defaultModel = configuredDefaultModel || lastSelectedModel;
  const rawDefaultMode = config.get<string>("defaultApprovalMode", "auto").trim();
  const defaultMode = normalizeApprovalModeId(rawDefaultMode);

  if (
    defaultModel &&
    defaultModel !== currentModelId &&
    res.models?.availableModels?.some((m) => m.modelId === defaultModel)
  ) {
    try {
      await client.setModel(res.sessionId, defaultModel);
      if (res.models) {
        res.models.currentModelId = defaultModel;
      }
      setCurrentModelId(defaultModel);
      postMessage({ type: "modelUpdated", modelId: defaultModel });
    } catch (err) {
      outputChannel.appendLine(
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
        await client.setMode(res.sessionId, cliMode.id);
        if (res.modes) {
          res.modes.currentModeId = cliMode.id;
        }
      } catch (err) {
        outputChannel.appendLine(
          `[Turbo] Failed to set underlying CLI mode '${cliMode.id}': ${formatError(err)}`
        );
      }
    }
    if (res.modes) {
      res.modes.currentModeId = "turbo";
    }
    setCurrentModeId("turbo");
    postMessage({ type: "modeUpdated", modeId: "turbo" });
    outputChannel.appendLine("[Turbo] Applied default Turbo (No-question) mode.");
  } else if (
    targetMode &&
    (!sessionCurrentMode ||
      normalizeApprovalModeId(sessionCurrentMode) !== defaultMode)
  ) {
    try {
      await client.setMode(res.sessionId, targetMode.id);
      if (res.modes) {
        res.modes.currentModeId = targetMode.id;
      }
      setCurrentModeId(targetMode.id);
      postMessage({ type: "modeUpdated", modeId: targetMode.id });
      outputChannel.appendLine(
        `[ACP] デフォルト承認モード '${targetMode.id}' を適用しました。`
      );
    } catch (err) {
      outputChannel.appendLine(
        `[ACP] デフォルト承認モード '${targetMode.id}' の適用失敗: ${formatError(err)}`
      );
    }
  } else if (sessionCurrentMode) {
    setCurrentModeId(sessionCurrentMode);
  }
}

/**
 * Guards Turbo and YOLO modes against unsolicited downgrades sent by the CLI
 * immediately after permission prompts.
 */
export class PermissionModeGuard {
  private pendingPermissionIds = new Set<number | string>();
  private restoreYoloAfterPermission = false;
  private lastPermissionResponseAt = 0;
  private userSettingMode = false;
  private yoloRestoreAttempts = 0;
  private lastYoloRestoreAt = 0;

  setUserSettingMode(val: boolean): void {
    this.userSettingMode = val;
  }

  reset(): void {
    this.pendingPermissionIds.clear();
    this.restoreYoloAfterPermission = false;
    this.lastPermissionResponseAt = 0;
    this.yoloRestoreAttempts = 0;
    this.lastYoloRestoreAt = 0;
  }

  trackPermissionRequest(requestId: number | string, currentModeId: string): void {
    this.pendingPermissionIds.add(requestId);
    if (normalizeApprovalModeId(currentModeId) === "yolo") {
      this.restoreYoloAfterPermission = true;
      this.yoloRestoreAttempts = 0;
    }
  }

  markPermissionResponded(requestId: number | string): void {
    this.pendingPermissionIds.delete(requestId);
    if (this.restoreYoloAfterPermission) {
      this.lastPermissionResponseAt = Date.now();
    }
  }

  clearPendingPermissions(): void {
    // Keep lastPermissionResponseAt intact so the YOLO restore window stays active
    this.pendingPermissionIds.clear();
  }

  handleIncomingModeUpdate(params: {
    modeId: string;
    currentModeId: string;
    setCurrentModeId: (id: string) => void;
    client: GeminiAcpClient | null;
    currentSessionId: string | null;
    outputChannel: vscode.OutputChannel;
    postMessage: (msg: ExtensionToWebviewMessage) => void;
  }): void {
    const {
      modeId,
      currentModeId,
      setCurrentModeId,
      client,
      currentSessionId,
      outputChannel,
      postMessage,
    } = params;
    if (!modeId || this.userSettingMode) {
      return;
    }
    if (
      normalizeApprovalModeId(currentModeId).toLowerCase() === "turbo" &&
      !isNoQuestionApprovalMode(modeId)
    ) {
      outputChannel.appendLine(
        `[Turbo] Ignoring unsolicited CLI mode downgrade (${modeId}); staying in Turbo mode.`
      );
      setCurrentModeId("turbo");
      postMessage({ type: "modeUpdated", modeId: "turbo" });
      return;
    }
    const now = Date.now();
    if (
      shouldPreventYoloDowngrade({
        currentModeId,
        incomingModeId: modeId,
        restoreYoloAfterPermission: this.restoreYoloAfterPermission,
        hasPendingPermission: this.pendingPermissionIds.size > 0,
        lastPermissionResponseAt: this.lastPermissionResponseAt,
        now,
      })
    ) {
      outputChannel.appendLine(
        `[ACP] 許可処理後の自動モード変更 (${modeId}) を検知したため YOLO モードを維持します。`
      );
      setCurrentModeId("yolo");
      postMessage({ type: "modeUpdated", modeId: "yolo" });
      if (
        client?.isRunning &&
        currentSessionId &&
        shouldAttemptYoloRestore({
          attempts: this.yoloRestoreAttempts,
          lastAttemptAt: this.lastYoloRestoreAt,
          now,
        })
      ) {
        this.yoloRestoreAttempts++;
        this.lastYoloRestoreAt = now;
        void client.setMode(currentSessionId, "yolo").catch((err) => {
          outputChannel.appendLine(
            `[ACP] YOLO モードの復元失敗: ${formatError(err)}`
          );
        });
      }
      return;
    }

    setCurrentModeId(modeId);
    postMessage({ type: "modeUpdated", modeId });
  }
}

/** Detect Chat <-> Team AI file lock collisions from tool call metadata or error text. */
export function findChatTeamConflict(params: {
  tool: { kind?: string; title?: string; locations?: Array<{ path: string; line?: number }> };
  status: string;
  contentText: string;
  workspaceRoot: string | undefined;
  activeLeases: Array<{ taskId: string; paths: string[] }>;
}): { path: string; taskId: string } | null {
  const { tool, status, contentText, workspaceRoot, activeLeases } = params;
  const conflictMatch = contentText.match(
    /CHAT_TEAM_CONFLICT:\s*File\s*'([^']+)'\s*is currently locked by Team AI task\s*'([^']+)'/i
  );
  if (conflictMatch) {
    return { path: conflictMatch[1], taskId: conflictMatch[2] };
  }
  if ((status === "pending" || status === "in_progress") && activeLeases.length > 0 && Array.isArray(tool.locations)) {
    const isMutating = /edit|write|create|delete|modify|replace/i.test(`${tool.kind || ""} ${tool.title || ""}`);
    if (!isMutating) return null;
    for (const loc of tool.locations) {
      const rel = workspaceRoot ? path.relative(workspaceRoot, loc.path).replace(/\\/g, "/") : loc.path;
      for (const lease of activeLeases) {
        if (lease.paths.some((lp) => pathsMayOverlap(rel, lp))) {
          return { path: rel, taskId: lease.taskId };
        }
      }
    }
  }
  return null;
}

/** Switch the active ACP session model, persist it, and notify Webview. */
export async function switchSessionModel(params: {
  client: GeminiAcpClient;
  sessionId: string;
  modelId: string;
  currentModelId: string;
  setCurrentModelId: (id: string) => void;
  globalState: vscode.Memento;
  workspaceState: vscode.Memento;
  locale: UiLocale;
  postMessage: (msg: ExtensionToWebviewMessage) => void;
  notifyError: (msg: string) => void;
  refreshQuota: () => void;
}): Promise<void> {
  try {
    await params.client.setModel(params.sessionId, params.modelId);
    params.setCurrentModelId(params.modelId);
    await params.globalState.update(LAST_MODEL_KEY, params.modelId);
    params.postMessage({ type: "modelUpdated", modelId: params.modelId });
    persistCurrentSessionMeta(params.workspaceState, params.sessionId, params.modelId);
    params.refreshQuota();
  } catch (err) {
    params.notifyError(
      locText(
        params.locale,
        `Failed to switch to model '${params.modelId}': ${formatError(err)}`,
        `Không thể chuyển sang model '${params.modelId}': ${formatError(err)}`,
        `モデル '${params.modelId}' へ切り替えできません: ${formatError(err)}`
      )
    );
    params.postMessage({ type: "modelUpdated", modelId: params.currentModelId });
  }
}

/** Switch the active ACP approval mode (including synthetic Turbo mode). */
export async function switchSessionMode(params: {
  client: GeminiAcpClient;
  sessionId: string;
  modeId: string;
  modes: ModeOption[];
  currentModeId: string;
  setCurrentModeId: (id: string) => void;
  modeGuard: PermissionModeGuard;
  syncPolicyAndGeminiMd: () => void;
  locale: UiLocale;
  postMessage: (msg: ExtensionToWebviewMessage) => void;
  notifyError: (msg: string) => void;
}): Promise<void> {
  params.modeGuard.reset();
  params.modeGuard.setUserSettingMode(true);
  try {
    const normalized = normalizeApprovalModeId(params.modeId).toLowerCase();
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    if (normalized === "turbo") {
      const cliMode =
        params.modes.find((m) => normalizeApprovalModeId(m.id).toLowerCase() === "yolo")?.id ??
        params.modes.find((m) => normalizeApprovalModeId(m.id).toLowerCase() === "auto")?.id;
      if (cliMode) {
        await params.client.setMode(params.sessionId, cliMode);
      }
      params.setCurrentModeId("turbo");
      await config.update("defaultApprovalMode", "turbo", vscode.ConfigurationTarget.Global);
      params.syncPolicyAndGeminiMd();
      params.postMessage({ type: "modeUpdated", modeId: "turbo" });
      return;
    }
    await params.client.setMode(params.sessionId, params.modeId);
    params.setCurrentModeId(params.modeId);
    const currentDefault = config.get<string>("defaultApprovalMode", "auto").trim().toLowerCase();
    if (currentDefault === "turbo") {
      await config.update(
        "defaultApprovalMode",
        normalizeApprovalModeId(params.modeId),
        vscode.ConfigurationTarget.Global
      );
    }
    params.syncPolicyAndGeminiMd();
    params.postMessage({ type: "modeUpdated", modeId: params.modeId });
  } catch (err) {
    params.notifyError(
      locText(
        params.locale,
        `Failed to switch to approval mode '${params.modeId}': ${formatError(err)}`,
        `Không thể chuyển sang chế độ duyệt '${params.modeId}': ${formatError(err)}`,
        `承認モード '${params.modeId}' へ切り替えできません: ${formatError(err)}`
      )
    );
    params.postMessage({ type: "modeUpdated", modeId: params.currentModeId });
  } finally {
    params.modeGuard.setUserSettingMode(false);
  }
}

/** Handle missing session cleanup or error reporting after a failed `session/load`. */
export async function handleLoadSessionError(params: {
  err: unknown;
  sessionId: string;
  workspaceState: vscode.Memento;
  locale: UiLocale;
  postMessage: (msg: ExtensionToWebviewMessage) => void;
  notifyError: (msg: string) => void;
}): Promise<void> {
  const errMsg = formatError(params.err);
  if (isMissingCliSessionError(errMsg)) {
    const saved = getSavedSessions(params.workspaceState);
    const existingTitle = saved.find((s) => s.sessionId === params.sessionId)?.title;
    const removed = removeSessionById(saved, params.sessionId);
    if (removed.removed) {
      await params.workspaceState.update(SESSIONS_KEY, removed.sessions);
      params.postMessage({ type: "sessionsUpdated", sessions: removed.sessions });
    }
    params.notifyError(
      locText(
        params.locale,
        `History file for session '${existingTitle || params.sessionId}' was not found and has been removed from the list.`,
        `Không tìm thấy lịch sử của phiên '${existingTitle || params.sessionId}' nên đã xóa khỏi danh sách.`,
        `セッション '${existingTitle || params.sessionId}' の履歴ファイルが見つからないため一覧から削除しました。`
      )
    );
    return;
  }
  params.notifyError(
    locText(
      params.locale,
      `Failed to load session ${params.sessionId}: ${errMsg}`,
      `Không thể tải phiên ${params.sessionId}: ${errMsg}`,
      `セッション ${params.sessionId} を読み込めませんでした: ${errMsg}`
    )
  );
}

/** Revert workspace files (and optionally chat prompt) to the snapshot before `cpId`. */
export function revertChatCheckpoint(params: {
  cpId: string;
  mode: "files_and_prompt" | "files_only";
  isSendingPrompt: boolean;
  manager: ChatCheckpointManager | null;
  activeLeases: Array<{ taskId: string; paths: string[] }>;
  locale: UiLocale;
  postCheckpointsUpdated: () => void;
  postMessage: (msg: ExtensionToWebviewMessage) => void;
  notifyError: (msg: string) => void;
}): void {
  if (params.isSendingPrompt) {
    params.notifyError(
      locText(
        params.locale,
        "Cannot restore while a turn is running. Stop it first.",
        "Đang xử lý yêu cầu, hãy dừng trước khi khôi phục.",
        "応答処理中のため復元できません。先に停止してください。"
      )
    );
    return;
  }
  if (!params.manager) return;
  const preview = params.manager.previewRevert(params.cpId);
  if (preview && params.activeLeases.length > 0) {
    for (const f of preview.files) {
      const conflict = params.activeLeases.find((l) =>
        l.paths.some((lp) => pathsMayOverlap(f.path, lp))
      );
      if (conflict) {
        params.postMessage({
          type: "notify",
          level: "error",
          message: t(params.locale, "chatTeamConflictNotice", {
            path: f.path,
            taskId: conflict.taskId,
          }),
        });
        return;
      }
    }
  }
  const res = params.manager.revertToBefore(params.cpId);
  if (res) {
    params.postCheckpointsUpdated();
    params.postMessage({
      type: "checkpointReverted",
      cpId: params.cpId,
      mode: params.mode,
      promptText: res.promptText,
      restored: res.restored,
      deleted: res.deleted,
    });
  }
}

/** Redo the most recently reverted checkpoint when Team AI does not hold file locks. */
export function redoChatCheckpoint(params: {
  isSendingPrompt: boolean;
  manager: ChatCheckpointManager | null;
  activeLeases: Array<{ taskId: string; paths: string[] }>;
  locale: UiLocale;
  postCheckpointsUpdated: () => void;
  postMessage: (msg: ExtensionToWebviewMessage) => void;
}): void {
  if (params.isSendingPrompt) return;
  if (params.activeLeases.length > 0) {
    params.postMessage({
      type: "notify",
      level: "error",
      message: locText(
        params.locale,
        "Cannot reapply while Team AI holds active file locks. Wait or stop Team AI first.",
        "Không thể áp dụng lại khi Team AI đang chạy và khóa file. Hãy chờ hoặc dừng Team AI trước.",
        "Team AI がファイルロック中のためやり直せません。完了または停止後に実行してください。"
      ),
    });
    return;
  }
  if (!params.manager) return;
  const res = params.manager.redoLastRevert();
  if (res) {
    params.postCheckpointsUpdated();
    params.postMessage({
      type: "notify",
      level: "info",
      message: locText(
        params.locale,
        `Reapplied (${res.restored.length} file(s)).`,
        `Đã áp dụng lại (${res.restored.length} file).`,
        `変更をやり直しました (${res.restored.length} 件)。`
      ),
    });
  }
}

/** Route an incoming ACP sessionUpdate event to the appropriate Webview message or handler. */
export function routeAcpSessionUpdate(params: {
  update: AcpSessionUpdatePayload;
  isSendingPrompt: boolean;
  isSilentAboutFetch: boolean;
  appendSilentAbout: (text: string) => void;
  onModeUpdate: (modeId: string) => void;
  getPhase: () => string;
  isCancelling: () => boolean;
  getActiveToolCount: () => number;
  getFirstActiveToolTitle: () => string | undefined;
  setActiveTool: (id: string, title: string, status: "pending" | "in_progress") => void;
  deleteActiveTool: (id: string) => void;
  updatePhase: (phase: "thinking" | "tooling" | "answering", detail: string) => void;
  refreshProcesses: () => void;
  updateContextQuota: (used: number, size: number) => void;
  setSlashCommands: (cmds: SlashCommandInfo[]) => void;
  detectAndCancelConflict: (
    tool: { kind?: string; title?: string; locations?: Array<{ path: string; line?: number }> },
    status: string,
    contentText: string
  ) => void;
  locale: UiLocale;
  postMessage: (msg: ExtensionToWebviewMessage) => void;
}): void {
  const { update, locale } = params;
  if (update.sessionUpdate === "agent_message_chunk") {
    const text = (update as { content?: { text?: string } }).content?.text;
    if (typeof text !== "string" || text.length === 0) return;
    const modeUpdateId = parseModeUpdateChunk(text);
    if (modeUpdateId) { params.onModeUpdate(modeUpdateId); return; }
    if (params.isSilentAboutFetch) { params.appendSilentAbout(text); return; }
    if (!params.isSendingPrompt) return;
    if (!params.isCancelling() && params.getActiveToolCount() === 0 && params.getPhase() !== "answering") {
      params.updatePhase("answering", t(locale, "phaseAnswering"));
    }
    params.postMessage({ type: "messageChunk", text });
    return;
  }
  if (params.isSilentAboutFetch) return;
  switch (update.sessionUpdate) {
    case "agent_thought_chunk": {
      if (!params.isSendingPrompt) return;
      const text = (update as { content?: { text?: string } }).content?.text;
      if (typeof text === "string" && text.length > 0) {
        if (!params.isCancelling() && params.getActiveToolCount() === 0 && params.getPhase() !== "thinking") {
          params.updatePhase("thinking", t(locale, "phaseThinking"));
        }
        params.postMessage({ type: "thoughtChunk", text });
      }
      break;
    }
    case "tool_call":
    case "tool_call_update": {
      if (!params.isSendingPrompt) return;
      const u = update as {
        toolCallId: string; status?: "pending" | "in_progress" | "completed" | "failed";
        title?: string; kind?: string; content?: unknown; locations?: Array<{ path: string; line?: number }>;
      };
      const status = u.status || "pending";
      const title = u.title || locText(locale, "Tool execution", "Thực thi công cụ", "ツール実行");
      if (status === "pending" || status === "in_progress") params.setActiveTool(u.toolCallId, title, status);
      else params.deleteActiveTool(u.toolCallId);
      if (!params.isCancelling()) {
        const hasTools = params.getActiveToolCount() > 0;
        params.updatePhase(
          hasTools ? "tooling" : "answering",
          hasTools ? (params.getFirstActiveToolTitle() ?? title) : t(locale, "phaseAnswering")
        );
      }
      if (update.sessionUpdate === "tool_call") params.refreshProcesses();
      const toolCall = toDisplayToolCall(u, locale);
      if (!params.isCancelling()) {
        params.detectAndCancelConflict(u, status, toolCall.contentText || "");
      }
      params.postMessage({ type: "toolCallUpdate", toolCall });
      break;
    }
    case "plan": {
      if (!params.isSendingPrompt) return;
      const entries = Array.isArray((update as { entries?: unknown[] }).entries)
        ? ((update as { entries: unknown[] }).entries as ExtensionToWebviewMessage & { type: "planUpdate" } extends { entries: infer E } ? E : never)
        : [];
      params.postMessage({ type: "planUpdate", entries });
      break;
    }
    case "usage_update": {
      const u = update as { used: number; size: number };
      params.updateContextQuota(u.used, u.size);
      break;
    }
    case "available_commands_update": {
      const cmds = Array.isArray((update as { availableCommands?: SlashCommandInfo[] }).availableCommands)
        ? (update as { availableCommands: SlashCommandInfo[] }).availableCommands
        : [];
      params.setSlashCommands(cmds);
      params.postMessage({ type: "commandsUpdate", commands: cmds });
      break;
    }
    case "current_mode_update": {
      const modeId = (update as { currentModeId?: string }).currentModeId;
      if (modeId) params.onModeUpdate(modeId);
      break;
    }
    default: break;
  }
}
