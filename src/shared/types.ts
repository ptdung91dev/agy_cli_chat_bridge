import type { OrchestratorDashboardSnapshot } from "../orchestrator/types.js";
import type { PermissionPolicy } from "./permissionPolicy.js";
export type { DbAccessMode, PermissionPolicy } from "./permissionPolicy.js";

/** 拡張ホストと Webview 間で共有する接続状態・メッセージ・データ型定義 */

export type ConnectionStatus = "starting" | "ready" | "error" | "stopped";

export interface ModelOption {
  modelId: string;
  name: string;
  displayName?: string;
  description?: string;
  inputLimit?: number;
  outputLimit?: number;
}

export interface ModeOption {
  id: string;
  name: string;
  description?: string;
}

export interface SlashCommandInfo {
  name: string;
  description?: string;
}

export interface ImageAttachmentInput {
  id: string;
  name: string;
  mimeType: string;
  /** data: プレフィックスを除いた純粋な Base64 文字列 */
  data: string;
  sizeBytes?: number;
}

export type ContextTagKind = "file" | "folder" | "selection" | "embedded";

export interface ContextTag {
  id: string;
  kind: ContextTagKind;
  label: string;
  relativePath: string;
  absolutePath: string;
  uri?: string;
  content?: string;
  blob?: string;
  sizeBytes?: number;
  startLine?: number;
  endLine?: number;
  mimeType?: string;
}

export interface WorkspaceSearchItem {
  kind: "file" | "folder";
  name: string;
  relativePath: string;
  absolutePath: string;
}

export interface ToolCallLocation {
  path: string;
  line?: number;
}

export interface ToolCallItem {
  toolCallId: string;
  title: string;
  kind?: string;
  status: "pending" | "in_progress" | "completed" | "failed";
  contentText?: string;
  locations?: ToolCallLocation[];
}

export interface PlanEntryItem {
  content: string;
  priority: "high" | "medium" | "low";
  status: "pending" | "in_progress" | "completed";
}

export interface PermissionOptionItem {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

export interface PermissionRequestItem {
  requestId: number | string;
  sessionId: string;
  toolCall: ToolCallItem;
  options: PermissionOptionItem[];
  resolvedOptionId?: string;
  cancelled?: boolean;
}

export interface AboutInfo {
  version?: string;
  os?: string;
  sandbox?: string;
  model?: string;
  authType?: string;
  gcpProject?: string;
  ideClient?: string;
  userEmail?: string;
  tier?: string;
  updatedAt?: string;
}

export interface ModelUsageEntry {
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface TurnTokenSummary {
  input: number;
  output: number;
  total: number;
}

export interface AgyQuotaSummary {
  geminiFiveHourPct?: number;
  geminiWeeklyPct?: number;
  geminiResetAt?: string;
  geminiFiveHourResetAt?: string;
  geminiWeeklyResetAt?: string;
  claudeFiveHourPct?: number;
  claudeWeeklyPct?: number;
  claudeResetAt?: string;
  claudeFiveHourResetAt?: string;
  claudeWeeklyResetAt?: string;
  updatedAt?: string;
}

export interface QuotaState {
  contextUsed: number;
  contextLimit: number;
  sessionInputTokens: number;
  sessionOutputTokens: number;
  sessionCachedTokens: number;
  sessionThoughtTokens: number;
  sessionRequests: number;
  modelUsage: ModelUsageEntry[];
  dailyDate: string;
  dailyRequests: number;
  dailyTokens: number;
  dailyLimit: number | null;
  dailyLimitLabel: string;
  quotaWarning?: string;
  about: AboutInfo;
  agyQuota?: AgyQuotaSummary;
}

export interface SessionSummary {
  sessionId: string;
  title: string;
  updatedAt: string;
  modelId?: string;
}

export type ReplyLanguageMode = "en" | "vi" | "ja" | "custom";

export type FolderTrustRule = "TRUST_FOLDER" | "TRUST_PARENT" | "DO_NOT_TRUST";

export interface FolderTrustState {
  featureEnabled: boolean;
  workspaceRoot: string | null;
  parentPath: string | null;
  isTrusted: boolean;
  matchedRule: FolderTrustRule | null;
  matchedPath: string | null;
  vscodeTrusted: boolean;
  dismissed: boolean;
  error?: string;
}

export interface ReplyLanguageSettings {
  mode: ReplyLanguageMode;
  custom: string;
  geminiMdConflict?: string | null;
}

export interface GlobalGeminiMdState {
  filePath: string;
  exists: boolean;
  languageRule: string;
  fixedRules: string[];
  customRules: string;
  synced: boolean;
  error?: string;
}

export type WorkspaceSkillSource = "gemini" | "agents";

export interface WorkspaceSkillSummary {
  name: string;
  dirName: string;
  description: string;
  source: WorkspaceSkillSource;
  filePath: string;
  dirPath: string;
  enabled: boolean;
  /** ユーザー設定側で無効化または優先度上書きされている場合 */
  disabledByUserConfig: boolean;
  /** 同一ワークスペース内で .agents/skills が .gemini/skills を上書きしている場合 */
  shadowedByAlias: boolean;
  /** グローバル (~/.gemini/antigravity-cli/skills または ~/.gemini/skills) と同名競合している場合 */
  shadowedByGlobal?: boolean;
  /** .gemini/skills 配下にあり .agents/skills.json で未マッピングのレガシースキル */
  legacyGeminiDir?: boolean;
  /** managed-by: agy-harness 等の管理元タグ */
  managedBy?: string;
}

export interface WorkspaceSkillDetail extends WorkspaceSkillSummary {
  body: string;
  rawContent: string;
  frontmatterExtras: Record<string, string>;
}

export interface SkillsStateSnapshot {
  hasWorkspace: boolean;
  skills: WorkspaceSkillSummary[];
  needsRestart: boolean;
  error?: string;
}

export type ChatProgressPhase =
  | "idle"
  | "starting"
  | "waiting"
  | "thinking"
  | "tooling"
  | "answering"
  | "cancelling"
  | "stopped"
  | "error";

export interface ChildProcessInfo {
  pid: number;
  parentPid: number;
  name: string;
  commandLine: string;
  depth: number;
  role: "tool" | "mcp" | "other";
}

export interface ActiveToolStatusItem {
  toolCallId: string;
  title: string;
  status: string;
}

export interface ProcessRuntimeSnapshot {
  acpPid: number | null;
  status: ConnectionStatus;
  statusMessage?: string;
  startedAt?: number;
  phase: ChatProgressPhase;
  phaseDetail?: string;
  turnStartedAt?: number;
  activeTools: ActiveToolStatusItem[];
  descendants: ChildProcessInfo[];
  cancelAttempted?: boolean;
}

export interface AcpContentBlockText {
  type: "text";
  text: string;
}

export interface AcpContentBlockImage {
  type: "image";
  mimeType: string;
  data: string;
}

export interface AcpContentBlockResourceLink {
  type: "resource_link";
  uri: string;
  name: string;
  mimeType?: string;
}

export interface AcpContentBlockResource {
  type: "resource";
  resource: {
    uri: string;
    mimeType?: string;
    text?: string;
    blob?: string;
  };
}

export type AcpContentBlock =
  | AcpContentBlockText
  | AcpContentBlockImage
  | AcpContentBlockResourceLink
  | AcpContentBlockResource;

export interface QueuedPromptItem {
  id: string;
  text: string;
  images: ImageAttachmentInput[];
  tags: ContextTag[];
  createdAt: number;
}

/** Webview のキュー表示に使う軽量サマリー（Base64 画像・PDF バイナリを含めない） */
export interface QueuedPromptSummary {
  id: string;
  text: string;
  preview: string;
  imageCount: number;
  tagCount: number;
  createdAt: number;
}

export interface ChatCheckpointFileDelta {
  path: string;
  action: "modified" | "created" | "deleted";
}

export interface ChatCheckpointSummary {
  id: string;
  promptPreview: string;
  promptText: string;
  createdAt: string;
  files: ChatCheckpointFileDelta[];
  reverted: boolean;
}

/** Webview から拡張ホストへ送信するメッセージ */
export type WebviewToExtensionMessage =
  | { type: "ready" }
  | {
      type: "sendPrompt";
      text: string;
      images: ImageAttachmentInput[];
      tags: ContextTag[];
    }
  | { type: "cancelPrompt" }
  | { type: "updateQueueItem"; id: string; text: string }
  | { type: "removeQueueItem"; id: string }
  | { type: "clearQueue" }
  | { type: "resumeQueue" }
  | { type: "newSession" }
  | { type: "loadSession"; sessionId: string }
  | { type: "setModel"; modelId: string }
  | { type: "setMode"; modeId: string }
  | {
      type: "respondPermission";
      requestId: number | string;
      optionId?: string;
      cancelled?: boolean;
    }
  | { type: "searchWorkspace"; requestId: string; query: string }
  | { type: "attachActiveFile" }
  | { type: "attachSelection" }
  | { type: "openFile"; path: string; line?: number }
  | { type: "refreshQuota" }
  | { type: "openQuotaStatsTerminal" }
  | { type: "restartCli" }
  | { type: "restartExtension" }
  | { type: "reloadWindow" }
  | { type: "forceStopAll" }
  | { type: "setProcessPanelExpanded"; expanded: boolean }
  | { type: "refreshProcesses" }
  | { type: "killChildProcess"; pid: number }
  | {
      type: "readClipboardAttachments";
      fallbackPaths: string[];
      fallbackUris?: string[];
      handledNames: string[];
    }
  | {
      type: "resolveDroppedAttachments";
      uris: string[];
      rawPaths: string[];
      handledNames?: string[];
    }
  | { type: "renameSession"; sessionId: string; title?: string }
  | { type: "deleteSession"; sessionId: string }
  | { type: "setReplyLanguage"; mode: ReplyLanguageMode; custom?: string }
  | { type: "openGlobalGeminiMd" }
  | { type: "refreshGlobalGeminiMd" }
  | { type: "saveGlobalGeminiMd"; customRules: string }
  | { type: "refreshSkills" }
  | { type: "getSkillDetail"; source: WorkspaceSkillSource; dirName: string }
  | {
      type: "saveSkill";
      isNew: boolean;
      source?: WorkspaceSkillSource;
      dirName?: string;
      name: string;
      description: string;
      body: string;
    }
  | {
      type: "deleteSkill";
      source: WorkspaceSkillSource;
      dirName: string;
      name: string;
      confirmed?: boolean;
    }
  | { type: "setSkillEnabled"; name: string; enabled: boolean }
  | { type: "openSkillFile"; source: WorkspaceSkillSource; dirName: string }
  | { type: "setFolderTrust"; decision: "TRUST_FOLDER" | "TRUST_PARENT" | "DISMISS" }
  | { type: "refreshFolderTrust" }
  | { type: "orchestratorRefresh" }
  | {
      type: "orchestratorStartRun";
      prompt: string;
      images?: ImageAttachmentInput[];
      tags?: ContextTag[];
    }
  | { type: "orchestratorResumeRun"; runId: string }
  | { type: "orchestratorViewRun"; runId: string }
  | { type: "orchestratorCloseRunView" }
  | { type: "orchestratorSetModels"; leadModel?: string; workerModel?: string }
  | { type: "orchestratorStopAll" }
  | { type: "orchestratorRollbackRun"; runId?: string }
  | { type: "orchestratorKeepStoppedFiles" }
  | { type: "orchestratorResolveEscalation"; runId: string; escalationId: string; resolution: string }
  | { type: "orchestratorBootstrapSkills" }
  | { type: "orchestratorStopWorker"; runId: string; taskId: string }
  | { type: "orchestratorOpenArtifact"; runId: string; file: string }
  | { type: "setPermissionPolicy"; policy: Partial<PermissionPolicy> }
  | { type: "chatRevertCheckpoint"; cpId: string; mode: "files_and_prompt" | "files_only" }
  | { type: "chatRedoCheckpoint" };

/** 拡張ホストから Webview へ送信するメッセージ */
export type ExtensionToWebviewMessage =
  | {
      type: "initState";
      status: ConnectionStatus;
      statusMessage?: string;
      sessionId: string | null;
      sessions: SessionSummary[];
      models: ModelOption[];
      currentModelId: string;
      modes: ModeOption[];
      currentModeId: string;
      slashCommands: SlashCommandInfo[];
      quota: QuotaState;
      workspaceName: string;
      hasWorkspace: boolean;
      maxImageSizeMB: number;
      runtime: ProcessRuntimeSnapshot;
      replyLanguage: ReplyLanguageSettings;
      skillsState: SkillsStateSnapshot;
      globalGeminiMd: GlobalGeminiMdState;
      folderTrust: FolderTrustState;
      permissionPolicy: PermissionPolicy;
      orchestratorState?: OrchestratorDashboardSnapshot;
      promptQueue?: QueuedPromptSummary[];
      queuePaused?: boolean;
      checkpoints?: ChatCheckpointSummary[];
      canRedoCheckpoint?: boolean;
    }
  | {
      type: "connectionStatus";
      status: ConnectionStatus;
      message?: string;
    }
  | {
      type: "sessionChanged";
      sessionId: string;
      sessions: SessionSummary[];
      models: ModelOption[];
      currentModelId: string;
      modes: ModeOption[];
      currentModeId: string;
      slashCommands: SlashCommandInfo[];
      resetTimeline: boolean;
      title?: string;
    }
  | { type: "sessionsUpdated"; sessions: SessionSummary[] }
  | {
      type: "userEcho";
      text: string;
      images: ImageAttachmentInput[];
      tags: ContextTag[];
      checkpointId?: string;
    }
  | {
      type: "assistantStart";
      modelId: string;
      modelLabel: string;
    }
  | { type: "thoughtChunk"; text: string }
  | { type: "messageChunk"; text: string }
  | { type: "toolCallUpdate"; toolCall: ToolCallItem }
  | { type: "planUpdate"; entries: PlanEntryItem[] }
  | { type: "commandsUpdate"; commands: SlashCommandInfo[] }
  | { type: "modeUpdated"; modeId: string }
  | { type: "modelUpdated"; modelId: string }
  | { type: "permissionRequest"; request: PermissionRequestItem }
  | {
      type: "turnComplete";
      stopReason: string;
      error?: string;
      modelsUsed?: string[];
      turnTokens?: TurnTokenSummary;
      changedFiles?: ChatCheckpointFileDelta[];
      checkpointId?: string;
    }
  | { type: "quotaUpdated"; quota: QuotaState }
  | {
      type: "workspaceSearchResults";
      requestId: string;
      items: WorkspaceSearchItem[];
    }
  | { type: "composerAddTag"; tag: ContextTag }
  | { type: "composerAddImage"; image: ImageAttachmentInput }
  | { type: "notify"; level: "info" | "warn" | "error"; message: string }
  | { type: "processStatusUpdate"; runtime: ProcessRuntimeSnapshot }
  | { type: "childProcessKillDone"; pid: number; killed: boolean; message?: string }
  | { type: "insertPromptPaths"; paths: string[] }
  | { type: "replyLanguageUpdated"; replyLanguage: ReplyLanguageSettings }
  | { type: "permissionPolicyUpdated"; permissionPolicy: PermissionPolicy }
  | { type: "skillsUpdated"; skillsState: SkillsStateSnapshot }
  | { type: "skillDetailLoaded"; skill: WorkspaceSkillDetail | null; error?: string }
  | { type: "skillSaved"; skill: WorkspaceSkillDetail; skillsState: SkillsStateSnapshot }
  | { type: "skillSaveError"; message: string }
  | {
      type: "globalGeminiMdUpdated";
      globalGeminiMd: GlobalGeminiMdState;
      saved?: boolean;
    }
  | { type: "globalGeminiMdError"; message: string }
  | { type: "folderTrustUpdated"; folderTrust: FolderTrustState }
  | { type: "queueUpdated"; queue: QueuedPromptSummary[]; paused?: boolean }
  | { type: "orchestratorStateUpdated"; orchestratorState: OrchestratorDashboardSnapshot }
  | { type: "checkpointsUpdated"; checkpoints: ChatCheckpointSummary[]; canRedo: boolean }
  | {
      type: "checkpointReverted";
      cpId: string;
      mode: "files_and_prompt" | "files_only";
      promptText: string;
      restored: string[];
      deleted: string[];
    };
