import type {
  ChatCheckpointFileDelta,
  ChatCheckpointSummary,
  ConnectionStatus,
  ContextTag,
  ExtensionToWebviewMessage,
  FolderTrustState,
  GlobalGeminiMdState,
  ImageAttachmentInput,
  ModeOption,
  ModelOption,
  PermissionPolicy,
  PermissionRequestItem,
  PlanEntryItem,
  ProcessRuntimeSnapshot,
  QueuedPromptSummary,
  QuotaState,
  ReplyLanguageMode,
  ReplyLanguageSettings,
  SessionSummary,
  SkillsStateSnapshot,
  SlashCommandInfo,
  ToolCallItem,
  TurnTokenSummary,
  WebviewToExtensionMessage,
  WorkspaceSearchItem,
  WorkspaceSkillDetail,
  WorkspaceSkillSource,
} from "../src/shared/types.js";
import { resolveUiLocale, t, type UiLocale, type UiMessageKey } from "../src/shared/i18n.js";
import {
  isImeComposingEnter,
  shouldSubmitOnEnter,
  type ImeGuardState,
} from "./imeGuard.js";
import {
  insertPathsIntoPromptText,
  parseResourceUrlsJson,
  parseUriListText,
} from "../src/shared/pathUtils.js";
import {
  classifyAttachmentKind,
  guessMimeByPathOrType,
  hasBinaryNullBytes,
  MAX_EMBEDDED_PDF_BYTES,
  MAX_EMBEDDED_TEXT_BYTES,
} from "../src/shared/fileAttachment.js";
import {
  groupModelsByFamily,
  isCursorOnFirstLine,
  isCursorOnLastLine,
  navigatePromptHistoryDown,
  navigatePromptHistoryUp,
  partitionToolCallsForDisplay,
} from "../src/shared/chatFeatures.js";
import { escapeHtml, renderMarkdown } from "./markdown.js";
import { createHarnessPanelController } from "./harnessPanel.js";

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewToExtensionMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
};

const vscode = acquireVsCodeApi();

const MAX_THOUGHT_CHARS = 24000;
function getThoughtTruncationPrefix(): string {
  const loc = getUiLocale();
  return t(loc, "thoughtTruncated");
}
const MAX_TOOL_DETAIL_CHARS = 8000;
const MAX_TIMELINE_MESSAGES = 80;
const STREAM_RENDER_INTERVAL_MS = 60;
const DEFAULT_INPUT_HEIGHT_PX = 25;
const MIN_INPUT_HEIGHT_PX = 24;
const AUTO_GROW_MAX_LINES = 5;
const MAX_MANUAL_INPUT_HEIGHT_PX = 420;

interface ActiveTurnNodes {
  root: HTMLElement;
  startedAt: number;
  finished: boolean;
  requestedModelId: string;
  requestedModelLabel: string;
  modelBadgeEl: HTMLElement;
  turnTokensEl: HTMLElement;
  thoughtDetails: HTMLDetailsElement | null;
  thoughtSummaryTextEl: HTMLElement | null;
  thoughtSpinnerEl: HTMLElement | null;
  thoughtHintEl: HTMLElement | null;
  thoughtBody: HTMLElement | null;
  thoughtBuffer: string;
  thoughtCharsTotal: number;
  thoughtTruncated: boolean;
  thoughtDirty: boolean;
  toolsWrap: HTMLElement;
  toolHistoryDetails: HTMLDetailsElement;
  toolHistorySummaryTextEl: HTMLElement;
  toolHistoryList: HTMLElement;
  toolCurrentWrap: HTMLElement;
  toolNodes: Map<string, HTMLElement>;
  toolOrder: string[];
  toolStatuses: Map<string, ToolCallItem["status"]>;
  planCard: HTMLElement | null;
  answerEl: HTMLElement;
  answerBuffer: string;
  renderRafId: number | null;
  renderTimerId: number | null;
  lastRenderAt: number;
  typingEl: HTMLElement;
}

interface AutocompleteState {
  mode: "at" | "slash" | null;
  triggerStart: number;
  selectedIndex: number;
  items: Array<
    | { type: "workspace"; item: WorkspaceSearchItem }
    | { type: "command"; command: SlashCommandInfo }
  >;
}

// DOM 要素参照
const processStatusChip = document.getElementById("processStatusChip")!;
const activeModelSpinner = document.getElementById("activeModelSpinner")!;
const statusBanner = document.getElementById("statusBanner")!;
const folderTrustBanner = document.getElementById("folderTrustBanner")!;
const folderTrustPath = document.getElementById("folderTrustPath")!;
const folderTrustVscodeNote = document.getElementById("folderTrustVscodeNote")!;
const folderTrustError = document.getElementById("folderTrustError")!;
const btnTrustFolder = document.getElementById("btnTrustFolder") as HTMLButtonElement;
const btnTrustParent = document.getElementById("btnTrustParent") as HTMLButtonElement;
const btnTrustDismiss = document.getElementById("btnTrustDismiss") as HTMLButtonElement;
const quotaGem5hWrap = document.getElementById("quotaGem5hWrap")!;
const quotaGem5hFill = document.getElementById("quotaGem5hFill") as unknown as SVGCircleElement;
const quotaGem1wWrap = document.getElementById("quotaGem1wWrap")!;
const quotaGem1wRing = document.getElementById("quotaGem1wRing") as unknown as SVGCircleElement;
const quotaCla5hWrap = document.getElementById("quotaCla5hWrap")!;
const quotaCla5hFill = document.getElementById("quotaCla5hFill") as unknown as SVGCircleElement;
const quotaCla1wWrap = document.getElementById("quotaCla1wWrap")!;
const quotaCla1wRing = document.getElementById("quotaCla1wRing") as unknown as SVGCircleElement;
const QUOTA_PIE_CIRCUMFERENCE = 2 * Math.PI * 4.75;
const QUOTA_RING_CIRCUMFERENCE = 2 * Math.PI * 8.5;
const btnQuota = document.getElementById("btnQuota")!;
const popoverBackdrop = document.getElementById("popoverBackdrop")!;
const quotaPanel = document.getElementById("quotaPanel")!;
const quotaBody = document.getElementById("quotaBody")!;
const btnRefreshQuota = document.getElementById("btnRefreshQuota")!;
const btnCloseQuota = document.getElementById("btnCloseQuota")!;

const btnBackToHistory = document.getElementById("btnBackToHistory") as HTMLButtonElement | null;
const teamTopControls = document.getElementById("teamTopControls");
const teamSegToggle = document.getElementById("teamSegToggle");
const btnTeamSubGraph = document.getElementById("btnTeamSubGraph") as HTMLButtonElement | null;
const btnTeamSubReport = document.getElementById("btnTeamSubReport") as HTMLButtonElement | null;
const btnTeamSubConsole = document.getElementById("btnTeamSubConsole") as HTMLButtonElement | null;
const teamGovSlots = document.getElementById("teamGovSlots");
const teamSlotBars = document.getElementById("teamSlotBars");
const teamSlotLabel = document.getElementById("teamSlotLabel");
const btnTeamResume = document.getElementById("btnTeamResume") as HTMLButtonElement | null;
const btnTeamStop = document.getElementById("btnTeamStop") as HTMLButtonElement | null;
const topbarSep = document.getElementById("topbarSep");
const btnMenuTeamRefresh = document.getElementById("btnMenuTeamRefresh") as HTMLButtonElement | null;

const chatHistoryView = document.getElementById("chatHistoryView");
const chatHistoryCount = document.getElementById("chatHistoryCount");
const chatHistorySearch = document.getElementById("chatHistorySearch") as HTMLInputElement | null;
const chatHistoryDate = document.getElementById("chatHistoryDate") as HTMLInputElement | null;
const btnClearChatHistoryFilter = document.getElementById("btnClearChatHistoryFilter") as HTMLButtonElement | null;
const chatHistoryList = document.getElementById("chatHistoryList");

const btnSettings = document.getElementById("btnSettings")!;
const btnManual = document.getElementById("btnManual")!;
const tabChat = document.getElementById("tabChat") as HTMLButtonElement | null;
const tabTeam = document.getElementById("tabTeam") as HTMLButtonElement | null;
const btnCheckpoints = document.getElementById("btnCheckpoints") as HTMLButtonElement | null;
const cpCountLabel = document.getElementById("cpCountLabel");
const checkpointsPanel = document.getElementById("checkpointsPanel");
const checkpointsList = document.getElementById("checkpointsList");
const btnCloseCheckpoints = document.getElementById("btnCloseCheckpoints");
const checkpointDockSlot = document.getElementById("checkpointDockSlot");
const composerCard = document.getElementById("composerCard");
const settingsPanel = document.getElementById("settingsPanel")!;
const btnCloseSettings = document.getElementById("btnCloseSettings")!;
const manualPanel = document.getElementById("manualPanel")!;
const btnCloseManual = document.getElementById("btnCloseManual")!;
const manualTabButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-manual-tab]")
);
const langPickerWrap = document.getElementById("langPickerWrap")!;
const langPickerBtn = document.getElementById("langPickerBtn") as HTMLButtonElement;
const langPickerLabel = document.getElementById("langPickerLabel")!;
const langMenu = document.getElementById("langMenu")!;
const tabSettingsGeneral = document.getElementById("tabSettingsGeneral") as HTMLButtonElement;
const geminiMdUnsyncedDot = document.getElementById("geminiMdUnsyncedDot")!;
const tabSettingsSkills = document.getElementById("tabSettingsSkills") as HTMLButtonElement;
const skillsTabCount = document.getElementById("skillsTabCount")!;
const settingsGeneralView = document.getElementById("settingsGeneralView")!;
const settingsSkillsView = document.getElementById("settingsSkillsView")!;
const geminiMdSyncBadge = document.getElementById("geminiMdSyncBadge")!;
const btnRefreshGeminiMd = document.getElementById("btnRefreshGeminiMd") as HTMLButtonElement;
const geminiMdLangBadge = document.getElementById("geminiMdLangBadge")!;
const geminiMdLockedRules = document.getElementById("geminiMdLockedRules")!;
const geminiMdCustomRulesInput = document.getElementById("geminiMdCustomRulesInput") as HTMLTextAreaElement;
const geminiMdErrorBox = document.getElementById("geminiMdErrorBox")!;
const geminiMdSavedBanner = document.getElementById("geminiMdSavedBanner")!;
const btnRestartForGeminiMd = document.getElementById("btnRestartForGeminiMd") as HTMLButtonElement;
const btnSaveGeminiMd = document.getElementById("btnSaveGeminiMd") as HTMLButtonElement;
const settingsLanguageSelect = document.getElementById("settingsLanguageSelect") as HTMLSelectElement;
const settingsCustomLangWrap = document.getElementById("settingsCustomLangWrap")!;
const settingsCustomLangInput = document.getElementById("settingsCustomLangInput") as HTMLInputElement;
const btnSaveCustomLang = document.getElementById("btnSaveCustomLang") as HTMLButtonElement;
const geminiMdConflictBanner = document.getElementById("geminiMdConflictBanner")!;
const geminiMdConflictText = document.getElementById("geminiMdConflictText")!;
const skillsRestartBanner = document.getElementById("skillsRestartBanner")!;
const btnRestartForSkills = document.getElementById("btnRestartForSkills") as HTMLButtonElement;
const skillsGlobalError = document.getElementById("skillsGlobalError")!;
const skillsNoticeBanner = document.getElementById("skillsNoticeBanner");
let skillsNoticeTimerId: number | null = null;
const skillsListView = document.getElementById("skillsListView")!;
const skillsSearchInput = document.getElementById("skillsSearchInput") as HTMLInputElement;
const btnAutoBootstrapSkills = document.getElementById("btnAutoBootstrapSkills") as HTMLButtonElement | null;
const btnRefreshSkills = document.getElementById("btnRefreshSkills") as HTMLButtonElement;
const btnAddSkill = document.getElementById("btnAddSkill") as HTMLButtonElement;
const skillsList = document.getElementById("skillsList")!;
const skillsEditorView = document.getElementById("skillsEditorView")!;
const btnSkillBack = document.getElementById("btnSkillBack") as HTMLButtonElement;
const skillEditorTitle = document.getElementById("skillEditorTitle")!;
const btnSkillOpenFile = document.getElementById("btnSkillOpenFile") as HTMLButtonElement;
const skillNameInput = document.getElementById("skillNameInput") as HTMLInputElement;
const skillNameHint = document.getElementById("skillNameHint")!;
const skillDescInput = document.getElementById("skillDescInput") as HTMLInputElement;
const skillBodyInput = document.getElementById("skillBodyInput") as HTMLTextAreaElement;
const skillEditorError = document.getElementById("skillEditorError")!;
const btnSkillDelete = document.getElementById("btnSkillDelete") as HTMLButtonElement;
const btnSkillCancel = document.getElementById("btnSkillCancel") as HTMLButtonElement;
const btnSkillSave = document.getElementById("btnSkillSave") as HTMLButtonElement;
const confirmDialogOverlay = document.getElementById("confirmDialogOverlay")!;
const confirmDialogTitle = document.getElementById("confirmDialogTitle")!;
const confirmDialogMessage = document.getElementById("confirmDialogMessage")!;
const btnConfirmCancel = document.getElementById("btnConfirmCancel") as HTMLButtonElement;
const btnConfirmOk = document.getElementById("btnConfirmOk") as HTMLButtonElement;
const btnNewChat = document.getElementById("btnNewChat") as HTMLButtonElement;
const btnRestart = document.getElementById("btnRestart")!;
const restartMenu = document.getElementById("restartMenu")!;
const btnRestartCli = document.getElementById("btnRestartCli")!;
const btnRestartExtension = document.getElementById("btnRestartExtension")!;
const btnReloadWindow = document.getElementById("btnReloadWindow")!;

const appShell = document.getElementById("app")!;
const timeline = document.getElementById("timeline")!;
const emptyState = document.getElementById("emptyState")!;
const emptyReadyView = document.getElementById("emptyReadyView") as HTMLElement | null;
const emptyBootView = document.getElementById("emptyBootView") as HTMLElement | null;
const bootCardSpinner = document.getElementById("bootCardSpinner") as HTMLElement | null;
const bootCardTitle = document.getElementById("bootCardTitle") as HTMLElement | null;
const bootCardStep = document.getElementById("bootCardStep") as HTMLElement | null;
const bootCardProgress = document.getElementById("bootCardProgress") as HTMLElement | null;
const bootCardHint = document.getElementById("bootCardHint") as HTMLElement | null;
const btnBootSwitchTeam = document.getElementById("btnBootSwitchTeam") as HTMLButtonElement | null;
const btnBootRetry = document.getElementById("btnBootRetry") as HTMLButtonElement | null;
const bootPendingBar = document.getElementById("bootPendingBar") as HTMLElement | null;
const bootPendingText = document.getElementById("bootPendingText") as HTMLElement | null;
const btnCancelBootPending = document.getElementById("btnCancelBootPending") as HTMLButtonElement | null;

const autocompletePopup = document.getElementById("autocompletePopup")!;
const composerResizeHandle = document.getElementById("composerResizeHandle")!;
const dropOverlay = document.getElementById("dropOverlay")!;
const permissionSlot = document.getElementById("permissionSlot");
const queueTray = document.getElementById("queueTray");
const attachmentTray = document.getElementById("attachmentTray")!;
const promptInput = document.getElementById("promptInput") as HTMLTextAreaElement;

const btnAttachMenu = document.getElementById("btnAttachMenu")!;
const attachMenu = document.getElementById("attachMenu")!;
const btnPickImage = document.getElementById("btnPickImage")!;
const btnAttachActive = document.getElementById("btnAttachActive")!;
const btnAttachSelection = document.getElementById("btnAttachSelection")!;
const imageFileInput = document.getElementById("imageFileInput") as HTMLInputElement;

const modePickerWrap = document.getElementById("modePickerWrap")!;
const modePickerBtn = document.getElementById("modePickerBtn") as HTMLButtonElement;
const modePickerIcon = document.getElementById("modePickerIcon")!;
const modePickerLabel = document.getElementById("modePickerLabel")!;
const modeMenu = document.getElementById("modeMenu")!;
const modelPickerWrap = document.getElementById("modelPickerWrap")!;
const modelPickerBtn = document.getElementById("modelPickerBtn") as HTMLButtonElement;
const modelPickerLabel = document.getElementById("modelPickerLabel")!;
const modelMenu = document.getElementById("modelMenu")!;
const teamLeadModelWrap = document.getElementById("teamLeadModelWrap") as HTMLElement | null;
const teamLeadModelBtn = document.getElementById("teamLeadModelBtn") as HTMLButtonElement | null;
const teamLeadModelLabel = document.getElementById("teamLeadModelLabel") as HTMLElement | null;
const teamLeadModelMenu = document.getElementById("teamLeadModelMenu") as HTMLElement | null;
const teamWorkerModelWrap = document.getElementById("teamWorkerModelWrap") as HTMLElement | null;
const teamWorkerModelBtn = document.getElementById("teamWorkerModelBtn") as HTMLButtonElement | null;
const teamWorkerModelLabel = document.getElementById("teamWorkerModelLabel") as HTMLElement | null;
const teamWorkerModelMenu = document.getElementById("teamWorkerModelMenu") as HTMLElement | null;
const btnSend = document.getElementById("btnSend") as HTMLButtonElement;
const btnStop = document.getElementById("btnStop") as HTMLButtonElement;
const imageLightbox = document.getElementById("imageLightbox")!;
const lightboxImg = document.getElementById("lightboxImg") as HTMLImageElement;

const processDrawer = document.getElementById("processDrawer")!;
const processDrawerBody = document.getElementById("processDrawerBody")!;
const btnRefreshProcesses = document.getElementById("btnRefreshProcesses")!;
const btnCloseProcessDrawer = document.getElementById("btnCloseProcessDrawer")!;
const processPhaseDot = document.getElementById("processPhaseDot")!;
const processPhaseText = document.getElementById("processPhaseText")!;
const processElapsed = document.getElementById("processElapsed")!;
const btnForceStopAll = document.getElementById("btnForceStopAll")!;
const btnQuickRestart = document.getElementById("btnQuickRestart")!;
const btnToggleProcessDrawer = document.getElementById("btnToggleProcessDrawer")!;
const processCountLabel = document.getElementById("processCountLabel")!;
const processDrawerChevron = document.getElementById("processDrawerChevron")!;

// アプリケーション状態
let currentStatus: ConnectionStatus = "stopped";
let lastStatusMessage = "";
let bootSlowTimerId: number | null = null;
let isBootSlow = false;
let pendingPromptOnReady: {
  text: string;
  images: ImageAttachmentInput[];
  tags: ContextTag[];
} | null = null;
let currentSessionId: string | null = null;
let currentModelId = "auto";
let availableModels: ModelOption[] = [];
let availableModes: ModeOption[] = [];
let currentModeIdState = "accept-edits";
let sessions: SessionSummary[] = [];
let slashCommands: SlashCommandInfo[] = [];
let maxImageSizeMB = 5;
let isStreaming = false;
let autoScroll = true;
let latestRuntime: ProcessRuntimeSnapshot | null = null;
let latestQuota: QuotaState | null = null;
let processDrawerOpen = false;
let processElapsedTimerId: number | null = null;
const killingPids = new Set<number>();

// チャット入力履歴 & 送信待ちキュー状態
const promptHistory: string[] = [];
const MAX_PROMPT_HISTORY = 100;
let historyIndex = -1;
let draftPromptText = "";
let turnCounter = 0;
let currentQueue: QueuedPromptSummary[] = [];
let queuePaused = false;
let queueCollapsed = false;
let editingQueueId: string | null = null;
let editingQueueDraft = "";
let permissionQueue: PermissionRequestItem[] = [];
let lastPermissionDismissedAt = 0;

const permAllowWorkspace = document.getElementById("permAllowWorkspace") as HTMLInputElement | null;
const permAllowOutside = document.getElementById("permAllowOutside") as HTMLInputElement | null;
const permTurboScopeNote = document.getElementById("permTurboScopeNote") as HTMLElement | null;
const permAllowFileEdit = document.getElementById("permAllowFileEdit") as HTMLInputElement | null;
const permAllowFileDelete = document.getElementById("permAllowFileDelete") as HTMLInputElement | null;
const permDoFirstAskLess = document.getElementById("permDoFirstAskLess") as HTMLInputElement | null;
const btnDbReadonly = document.getElementById("btnDbReadonly") as HTMLButtonElement | null;
const btnDbReadwrite = document.getElementById("btnDbReadwrite") as HTMLButtonElement | null;

let permissionPolicyState: PermissionPolicy = {
  allowWorkspaceFiles: true,
  allowOutsideWorkspaceFiles: false,
  allowFileEdit: true,
  allowFileDelete: false,
  dbAccessMode: "readonly",
  doFirstAskLess: true,
};

function renderPermissionPolicyUI(): void {
  const turboActive = permissionPolicyState.turboNoQuestion === true;
  if (permAllowWorkspace) {
    permAllowWorkspace.checked = turboActive ? true : permissionPolicyState.allowWorkspaceFiles;
    permAllowWorkspace.disabled = turboActive;
  }
  if (permAllowOutside) {
    permAllowOutside.checked = turboActive ? true : permissionPolicyState.allowOutsideWorkspaceFiles;
    permAllowOutside.disabled = turboActive;
  }
  permTurboScopeNote?.classList.toggle("hidden", !turboActive);
  if (permAllowFileEdit) permAllowFileEdit.checked = permissionPolicyState.allowFileEdit !== false;
  if (permAllowFileDelete) permAllowFileDelete.checked = permissionPolicyState.allowFileDelete === true;
  if (permDoFirstAskLess) permDoFirstAskLess.checked = permissionPolicyState.doFirstAskLess !== false;
  const isRw = permissionPolicyState.dbAccessMode === "readwrite";
  btnDbReadonly?.classList.toggle("is-active", !isRw);
  btnDbReadwrite?.classList.toggle("is-active", isRw);
}

permAllowWorkspace?.addEventListener("change", () => {
  permissionPolicyState = { ...permissionPolicyState, allowWorkspaceFiles: permAllowWorkspace.checked };
  post({ type: "setPermissionPolicy", policy: { allowWorkspaceFiles: permAllowWorkspace.checked } });
});
permAllowOutside?.addEventListener("change", () => {
  permissionPolicyState = { ...permissionPolicyState, allowOutsideWorkspaceFiles: permAllowOutside.checked };
  post({ type: "setPermissionPolicy", policy: { allowOutsideWorkspaceFiles: permAllowOutside.checked } });
});
permAllowFileEdit?.addEventListener("change", () => {
  permissionPolicyState = { ...permissionPolicyState, allowFileEdit: permAllowFileEdit.checked };
  post({ type: "setPermissionPolicy", policy: { allowFileEdit: permAllowFileEdit.checked } });
});
permAllowFileDelete?.addEventListener("change", () => {
  permissionPolicyState = { ...permissionPolicyState, allowFileDelete: permAllowFileDelete.checked };
  post({ type: "setPermissionPolicy", policy: { allowFileDelete: permAllowFileDelete.checked } });
});
permDoFirstAskLess?.addEventListener("change", () => {
  permissionPolicyState = { ...permissionPolicyState, doFirstAskLess: permDoFirstAskLess.checked };
  post({ type: "setPermissionPolicy", policy: { doFirstAskLess: permDoFirstAskLess.checked } });
});
btnDbReadonly?.addEventListener("click", () => {
  permissionPolicyState = { ...permissionPolicyState, dbAccessMode: "readonly" };
  renderPermissionPolicyUI();
  post({ type: "setPermissionPolicy", policy: { dbAccessMode: "readonly" } });
});
btnDbReadwrite?.addEventListener("click", () => {
  permissionPolicyState = { ...permissionPolicyState, dbAccessMode: "readwrite" };
  renderPermissionPolicyUI();
  post({ type: "setPermissionPolicy", policy: { dbAccessMode: "readwrite" } });
});

let replyLanguageState: ReplyLanguageSettings = {
  mode: "en",
  custom: "",
  geminiMdConflict: null,
};
let skillsState: SkillsStateSnapshot = {
  hasWorkspace: false,
  skills: [],
  needsRestart: false,
};
btnTrustFolder.addEventListener("click", () => {
  btnTrustFolder.disabled = true;
  btnTrustParent.disabled = true;
  post({ type: "setFolderTrust", decision: "TRUST_FOLDER" });
});

btnTrustParent.addEventListener("click", () => {
  btnTrustFolder.disabled = true;
  btnTrustParent.disabled = true;
  post({ type: "setFolderTrust", decision: "TRUST_PARENT" });
});

btnTrustDismiss.addEventListener("click", () => {
  post({ type: "setFolderTrust", decision: "DISMISS" });
});

let globalGeminiMdState: GlobalGeminiMdState = {
  filePath: "~/.gemini/GEMINI.md",
  exists: false,
  languageRule: "*** Always respond in English.",
  fixedRules: [
    "*** Do not run any commands related to Prisma.",
    "*** Do not execute SQL queries, especially DELETE and UPDATE statements.",
  ],
  customRules: "",
  synced: false,
};
let geminiMdSavedFlag = false;
let activeSettingsTab: "general" | "skills" = "general";
let pendingConfirmAction: (() => void) | null = null;

let skillEditorState: {
  open: boolean;
  isNew: boolean;
  source?: WorkspaceSkillSource;
  dirName?: string;
  name?: string;
} = { open: false, isNew: false };

// 初期表示は常に 1 行にするため、過去の永続化された手動高さは引き継がない
const savedUiState = (vscode.getState() as Record<string, unknown> | null) || null;
if (savedUiState && "manualInputHeightPx" in savedUiState) {
  const cleanedState = { ...savedUiState };
  delete cleanedState.manualInputHeightPx;
  vscode.setState(cleanedState);
}
let manualInputHeightPx: number | null = null;

let pendingImages: ImageAttachmentInput[] = [];
let pendingTags: ContextTag[] = [];
let activeTurn: ActiveTurnNodes | null = null;

const imeState: ImeGuardState = {
  isComposing: false,
  lastCompositionEndAt: 0,
};

let composerExecMode: "chat" | "harness" = "chat";
let teamLeadModelId = "gemini-4-neon-medium";
let teamWorkerModelId = "gemini-helium-high";
let checkpoints: ChatCheckpointSummary[] = [];
let canRedoCheckpoint = false;
let pendingRevertCpId: string | null = null;

function renderCheckpointsUI(): void {
  const loc = getUiLocale();
  const activeCount = checkpoints.filter((c) => !c.reverted).length;
  if (cpCountLabel) {
    cpCountLabel.textContent = t(loc, "checkpointsBtn", { count: activeCount });
  }
  if (checkpointsList) {
    if (checkpoints.length === 0) {
      checkpointsList.innerHTML = `<div class="history-empty">${escapeHtml(t(loc, "checkpointsEmpty"))}</div>`;
    } else {
      const latestActive = [...checkpoints].reverse().find((c) => !c.reverted)?.id;
      checkpointsList.innerHTML = [...checkpoints]
        .reverse()
        .map((cp) => {
          const isLatest = cp.id === latestActive;
          const badge = cp.reverted
            ? `<span class="cp-badge is-reverted">${escapeHtml(loc === "vi" ? "Đã khôi phục" : loc === "ja" ? "復元済" : "Restored")}</span>`
            : isLatest
            ? `<span class="cp-badge">${escapeHtml(loc === "vi" ? "Hiện tại" : loc === "ja" ? "現在" : "Current")}</span>`
            : `<span class="cp-badge is-old">${escapeHtml(loc === "vi" ? "Trước đó" : loc === "ja" ? "以前" : "Earlier")}</span>`;
          const actBtn = !cp.reverted
            ? `<button type="button" class="mini-btn" data-pop-revert="${escapeHtml(cp.id)}">${escapeHtml(t(loc, "revertBtn"))}</button>`
            : "";
          const filesCount = cp.files.length;
          return `<div class="cp-row${cp.reverted ? " is-reverted" : ""}">
            <div class="cp-row-top">${badge}<span class="cp-row-meta">${filesCount} file</span></div>
            <div class="cp-row-prompt">${escapeHtml(cp.promptPreview)}</div>
            <div class="cp-row-foot">${actBtn}</div>
          </div>`;
        })
        .join("");
      checkpointsList.querySelectorAll<HTMLButtonElement>("[data-pop-revert]").forEach((b) => {
        b.addEventListener("click", () => {
          const id = b.dataset.popRevert;
          if (!id) return;
          closeAllPopovers();
          openRevertConfirmDock(id);
        });
      });
    }
  }
  renderCheckpointDock();
}

function openRevertConfirmDock(cpId: string): void {
  pendingRevertCpId = cpId;
  renderCheckpointDock();
}

function renderCheckpointDock(): void {
  if (!checkpointDockSlot) return;
  const loc = getUiLocale();
  if (composerExecMode === "harness") {
    checkpointDockSlot.classList.add("hidden");
    checkpointDockSlot.innerHTML = "";
    return;
  }
  if (pendingRevertCpId) {
    const idx = checkpoints.findIndex((c) => c.id === pendingRevertCpId);
    const target = idx >= 0 ? checkpoints[idx] : null;
    if (!target) {
      pendingRevertCpId = null;
      checkpointDockSlot.classList.add("hidden");
      checkpointDockSlot.innerHTML = "";
      return;
    }
    const seen = new Set<string>();
    const affected: Array<{ path: string; action: "created" | "modified" | "deleted" }> = [];
    for (let i = idx; i < checkpoints.length; i++) {
      const c = checkpoints[i];
      if (c.reverted) continue;
      for (const f of c.files) {
        if (seen.has(f.path)) continue;
        seen.add(f.path);
        affected.push(f);
      }
    }
    const filesHtml =
      affected.length > 0
        ? affected
            .map((f) => {
              const label =
                f.action === "created"
                  ? loc === "vi" ? "Xóa file mới" : loc === "ja" ? "新規削除" : "Delete new"
                  : loc === "vi" ? "Khôi phục" : loc === "ja" ? "復元" : "Restore";
              const cls = f.action === "created" ? "is-del" : "is-restore";
              return `<div class="cp-dock-file"><span>${escapeHtml(f.path)}</span><span class="cp-dock-tag ${cls}">${escapeHtml(label)}</span></div>`;
            })
            .join("")
        : `<div class="cp-dock-file"><span>${escapeHtml(loc === "vi" ? "Không có file nào thay đổi." : loc === "ja" ? "変更ファイルはありません。" : "No files changed.")}</span></div>`;

    checkpointDockSlot.innerHTML = `<div class="h-dock-bar is-warn cp-dock-card">
      <div class="h-dock-text"><strong>${escapeHtml(t(loc, "revertConfirmTitle"))}</strong></div>
      <div class="cp-dock-quote">${escapeHtml(target.promptPreview)}</div>
      <div class="cp-dock-files">${filesHtml}</div>
      <div class="h-dock-btns">
        <button type="button" class="mini-btn settings-primary-btn" data-cp-do="files_and_prompt">${escapeHtml(t(loc, "revertFilesAndPromptBtn"))}</button>
        <button type="button" class="mini-btn" data-cp-do="files_only">${escapeHtml(t(loc, "revertFilesOnlyBtn"))}</button>
        <button type="button" class="mini-btn" data-cp-cancel="1">${escapeHtml(t(loc, "confirmCancelBtn"))}</button>
      </div>
    </div>`;
    checkpointDockSlot.classList.remove("hidden");
    checkpointDockSlot.querySelector<HTMLButtonElement>("[data-cp-do='files_and_prompt']")?.addEventListener("click", () => {
      const id = pendingRevertCpId;
      pendingRevertCpId = null;
      renderCheckpointDock();
      if (id) post({ type: "chatRevertCheckpoint", cpId: id, mode: "files_and_prompt" });
    });
    checkpointDockSlot.querySelector<HTMLButtonElement>("[data-cp-do='files_only']")?.addEventListener("click", () => {
      const id = pendingRevertCpId;
      pendingRevertCpId = null;
      renderCheckpointDock();
      if (id) post({ type: "chatRevertCheckpoint", cpId: id, mode: "files_only" });
    });
    checkpointDockSlot.querySelector<HTMLButtonElement>("[data-cp-cancel]")?.addEventListener("click", () => {
      pendingRevertCpId = null;
      renderCheckpointDock();
    });
    return;
  }

  if (canRedoCheckpoint) {
    checkpointDockSlot.innerHTML = `<div class="h-dock-bar cp-redo-bar">
      <span class="h-dock-text">${escapeHtml(loc === "vi" ? "Đã khôi phục file về mốc đã chọn." : loc === "ja" ? "指定ポイントへファイルを復元しました。" : "Files restored to the selected point.")}</span>
      <button type="button" class="mini-btn settings-primary-btn" data-cp-redo="1">${escapeHtml(t(loc, "redoBtn"))}</button>
    </div>`;
    checkpointDockSlot.classList.remove("hidden");
    checkpointDockSlot.querySelector<HTMLButtonElement>("[data-cp-redo]")?.addEventListener("click", () => {
      post({ type: "chatRedoCheckpoint" });
    });
    return;
  }

  checkpointDockSlot.classList.add("hidden");
  checkpointDockSlot.innerHTML = "";
}

let chatViewMode: "history" | "detail" = "history";
let chatHistorySearchQuery = "";
let chatHistoryDateFilter = "";

function toLocalDateKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function setChatViewMode(next: "history" | "detail"): void {
  chatViewMode = next;
  if (next === "history") {
    renderHistoryList();
  }
  syncTopbarControls();
}

function syncTopbarControls(): void {
  const isHarness = composerExecMode === "harness";
  const teamState = harnessPanel.getTopBarState();

  appShell.classList.toggle("is-team-tab", isHarness);
  appShell.classList.toggle("is-chat-history", !isHarness && chatViewMode === "history");

  // Main content panes (2 layouts per tab: outer history vs inner active view)
  chatHistoryView?.classList.toggle("hidden", isHarness || chatViewMode !== "history");
  timeline.classList.toggle("hidden", !isHarness && chatViewMode === "history");

  // Unified topbar left slot
  const showBack = isHarness ? teamState.showBack : chatViewMode === "detail";
  btnBackToHistory?.classList.toggle("hidden", !showBack);
  btnCheckpoints?.classList.toggle("hidden", isHarness || chatViewMode !== "detail");
  teamTopControls?.classList.toggle("hidden", !isHarness);
  teamSegToggle?.classList.toggle("hidden", !(isHarness && teamState.hasRun));
  btnTeamSubGraph?.classList.toggle("is-active", teamState.subView === "graph");
  btnTeamSubReport?.classList.toggle("is-active", teamState.subView === "report");
  btnTeamSubConsole?.classList.toggle("is-active", teamState.subView === "console");
  if (teamGovSlots) {
    teamGovSlots.className = `h-gov-slots zone-${teamState.govZone}`;
    teamGovSlots.title = teamState.govTooltip;
  }
  if (teamSlotBars) {
    teamSlotBars.innerHTML = teamState.slotBarsHtml;
  }
  if (teamSlotLabel) {
    teamSlotLabel.textContent = `${teamState.usedSlots}/${teamState.maxSlots}`;
  }

  // Unified topbar right slot (hide buttons unusable in current tab/layout)
  btnNewChat.classList.toggle("hidden", isHarness);
  const showTeamResume = isHarness && teamState.hasRun && teamState.canContinue;
  const showTeamStop = isHarness && teamState.running;
  btnTeamResume?.classList.toggle("hidden", !showTeamResume);
  btnTeamStop?.classList.toggle("hidden", !showTeamStop);
  topbarSep?.classList.toggle("hidden", isHarness && !showTeamResume && !showTeamStop);
  btnMenuTeamRefresh?.classList.toggle("hidden", !isHarness);
}

function syncComposerExecModeUI(): void {
  const isHarness = composerExecMode === "harness";
  tabChat?.classList.toggle("is-active", !isHarness);
  tabChat?.setAttribute("aria-selected", String(!isHarness));
  tabTeam?.classList.toggle("is-active", isHarness);
  tabTeam?.setAttribute("aria-selected", String(isHarness));
  document.getElementById("modelPickerWrap")?.classList.toggle("hidden", isHarness);
  teamLeadModelWrap?.classList.toggle("hidden", !isHarness);
  teamWorkerModelWrap?.classList.toggle("hidden", !isHarness);
  if (isHarness) {
    attachMenu.classList.add("hidden");
    closeModelMenu();
  } else {
    closeTeamModelMenus();
    renderHistoryList();
  }
  composerCard?.classList.toggle("is-harness-mode", isHarness);
  promptInput.placeholder = t(
    getUiLocale(),
    isHarness ? "composerModeHarnessPlaceholder" : "composerPlaceholder"
  );
  harnessPanel.setHarnessModeActive(isHarness);
  syncTopbarControls();
  renderCheckpointDock();
  syncCliReadinessUI();
  if (isHarness) {
    btnSend.disabled = harnessPanel.isRunning();
    btnStop.classList.toggle("hidden", !harnessPanel.isRunning());
  } else {
    btnStop.classList.toggle("hidden", !isStreaming);
  }
}

const harnessPanel = createHarnessPanelController({
  timeline,
  emptyState,
  post,
  getLocale: () => getUiLocale(),
  onOpenImage: (src) => openLightbox(src),
  onRunningChange: (running) => {
    if (composerExecMode === "harness") {
      btnSend.disabled = running;
      btnStop.classList.toggle("hidden", !running);
    }
    syncTopbarControls();
  },
  onHeaderStateChange: () => {
    syncTopbarControls();
  },
  scrollToBottom: () => {
    timeline.scrollTop = timeline.scrollHeight;
  },
});

let acState: AutocompleteState = {
  mode: null,
  triggerStart: -1,
  selectedIndex: 0,
  items: [],
};
let searchReqCounter = 0;
let latestSearchReqId = "";

function post(msg: WebviewToExtensionMessage): void {
  vscode.postMessage(msg);
}

// 自動スクロール制御（ユーザーが上へスクロールした場合は追従を停止）
timeline.addEventListener("scroll", () => {
  const distanceFromBottom =
    timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight;
  autoScroll = distanceFromBottom < 48;
});

function scrollToBottomIfNeeded(): void {
  if (autoScroll) {
    timeline.scrollTop = timeline.scrollHeight;
  }
}

// 日本語・CJK IME 変換ガード
promptInput.addEventListener("compositionstart", () => {
  imeState.isComposing = true;
});

promptInput.addEventListener("compositionend", () => {
  imeState.isComposing = false;
  imeState.lastCompositionEndAt = Date.now();
  // 変換確定後に @ / コマンド補完トリガーを再判定する
  detectAutocompleteTrigger();
});

promptInput.addEventListener("input", () => {
  resizeTextarea();
  if (historyIndex !== -1 && promptInput.value !== promptHistory[historyIndex]) {
    historyIndex = -1;
    draftPromptText = "";
  }
  if (!imeState.isComposing) {
    detectAutocompleteTrigger();
  }
});

promptInput.addEventListener("keydown", (e: KeyboardEvent) => {
  if (acState.mode && acState.items.length > 0) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      acState.selectedIndex = (acState.selectedIndex + 1) % acState.items.length;
      renderAutocompletePopup();
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      acState.selectedIndex =
        (acState.selectedIndex - 1 + acState.items.length) % acState.items.length;
      renderAutocompletePopup();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      closeAutocomplete();
      return;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      const isImeActive =
        e.key === "Enter"
          ? isImeComposingEnter(e, imeState)
          : Boolean(e.isComposing || imeState.isComposing || e.keyCode === 229);
      if (!isImeActive) {
        e.preventDefault();
        applyAutocompleteSelection(acState.selectedIndex);
        return;
      }
    }
  }

  // チャット入力履歴のナビゲーション（上矢印：過去、下矢印：未来）
  // ※ IME 変換中、補完ポップアップ表示中、テキスト選択中は発火しない
  const isImeActive = Boolean(e.isComposing || imeState.isComposing || e.keyCode === 229);
  if (!isImeActive && promptInput.selectionStart === promptInput.selectionEnd) {
    const curPos = promptInput.selectionStart;
    if (e.key === "ArrowUp" && isCursorOnFirstLine(promptInput.value, curPos)) {
      const next = navigatePromptHistoryUp(
        { history: promptHistory, historyIndex, draftText: draftPromptText },
        promptInput.value
      );
      if (next.handled) {
        e.preventDefault();
        historyIndex = next.historyIndex;
        draftPromptText = next.draftText;
        promptInput.value = next.value;
        resizeTextarea();
        promptInput.setSelectionRange(next.cursorPos, next.cursorPos);
        return;
      }
    }

    if (e.key === "ArrowDown" && isCursorOnLastLine(promptInput.value, curPos)) {
      const next = navigatePromptHistoryDown(
        { history: promptHistory, historyIndex, draftText: draftPromptText },
        promptInput.value
      );
      if (next.handled) {
        e.preventDefault();
        historyIndex = next.historyIndex;
        draftPromptText = next.draftText;
        promptInput.value = next.value;
        resizeTextarea();
        promptInput.setSelectionRange(next.cursorPos, next.cursorPos);
        return;
      }
    }
  }

  if (shouldSubmitOnEnter(e, imeState)) {
    e.preventDefault();
    submitPrompt();
  }
});

// クリップボード貼り付け (Ctrl+V: 画像 / PDF / テキストファイル) および OS ファイルドロップ
function extractTransferFiles(dt: DataTransfer | null): {
  files: File[];
  rawPaths: string[];
  uris: string[];
  hasDirectoryEntry: boolean;
  types: string[];
  textPlain: string;
} {
  if (!dt) {
    return {
      files: [],
      rawPaths: [],
      uris: [],
      hasDirectoryEntry: false,
      types: [],
      textPlain: "",
    };
  }

  const files: File[] = [];
  const rawPaths: string[] = [];
  const seenFile = new Set<File>();
  let hasDirectoryEntry = false;

  const pushFile = (file: File) => {
    if (seenFile.has(file)) return;
    seenFile.add(file);
    files.push(file);
    const localPath = (file as File & { path?: string }).path;
    if (typeof localPath === "string" && localPath.trim()) {
      rawPaths.push(localPath.trim());
    }
  };

  if (dt.items) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i] as DataTransferItem & {
        webkitGetAsEntry?: () => { isDirectory?: boolean } | null;
      };
      if (item.kind === "file") {
        const entry = item.webkitGetAsEntry?.();
        const f = item.getAsFile();
        if (entry?.isDirectory) {
          hasDirectoryEntry = true;
          const dirPath = (f as (File & { path?: string }) | null)?.path;
          if (typeof dirPath === "string" && dirPath.trim()) {
            rawPaths.push(dirPath.trim());
          }
          continue;
        }
        if (f) pushFile(f);
      }
    }
  }
  if (dt.files && !hasDirectoryEntry && files.length === 0) {
    for (let i = 0; i < dt.files.length; i++) {
      pushFile(dt.files[i]);
    }
  }

  const safeGetData = (format: string): string => {
    try {
      return dt.getData(format) || "";
    } catch {
      return "";
    }
  };

  const uris = Array.from(
    new Set([
      ...parseUriListText(safeGetData("application/vnd.code.uri-list")),
      ...parseUriListText(safeGetData("text/uri-list")),
      ...parseResourceUrlsJson(safeGetData("resourceurls")),
    ])
  );
  for (const codeFilePath of parseResourceUrlsJson(safeGetData("codefiles"))) {
    if (!rawPaths.includes(codeFilePath)) {
      rawPaths.push(codeFilePath);
    }
  }

  const types = Array.from(dt.types || []);
  const textPlain = safeGetData("text/plain");

  const hasVsCodeDragType = types.some((raw) => {
    const t = raw.toLowerCase();
    return (
      t === "application/vnd.code.uri-list" ||
      t === "application/vnd.code.tree.explorer" ||
      t === "resourceurls" ||
      t === "codefiles" ||
      t === "codeeditors"
    );
  });
  if (uris.length === 0 && rawPaths.length === 0 && hasVsCodeDragType && textPlain.trim()) {
    for (const line of parseUriListText(textPlain)) {
      if (/^(file|vscode-remote|vscode-vfs):/i.test(line)) {
        uris.push(line);
      } else {
        rawPaths.push(line);
      }
    }
  }

  return {
    files,
    rawPaths,
    uris,
    hasDirectoryEntry,
    types,
    textPlain,
  };
}

promptInput.addEventListener("paste", (e: ClipboardEvent) => {
  const data = extractTransferFiles(e.clipboardData);

  const handledNames: string[] = [];
  if (data.files.length > 0) {
    e.preventDefault();
    for (const f of data.files) {
      if (f.name) handledNames.push(f.name);
    }
    void addFileAttachments(data.files);
  }

  const localUris = data.uris.filter((u) =>
    /^(file|vscode-remote|vscode-vfs):/i.test(u)
  );
  const hasFileSignal =
    data.files.length > 0 ||
    localUris.length > 0 ||
    data.types.some((raw) => {
      const t = raw.toLowerCase();
      return (
        t === "files" ||
        t === "codefiles" ||
        t === "application/vnd.code.uri-list" ||
        t === "resourceurls"
      );
    });
  if (hasFileSignal) {
    e.preventDefault();
  }

  // 画像・PDF・テキストファイルを OS クリップボードや Explorer URI からも取得して直接埋め込み添付する
  if (hasFileSignal || data.textPlain === "") {
    post({
      type: "readClipboardAttachments",
      fallbackPaths: data.rawPaths,
      fallbackUris: localUris,
      handledNames,
    });
  }
});

// チャット領域全体でのドラッグ＆ドロップ（視覚ハイライト＋画像 / PDF / テキストファイル直接添付）
let dragCounter = 0;

function setDropOverlayVisible(visible: boolean): void {
  dropOverlay.classList.toggle("hidden", !visible);
  appShell.classList.toggle("drag-over", visible);
}

function clearDropState(): void {
  dragCounter = 0;
  setDropOverlayVisible(false);
}

window.addEventListener("dragenter", (e) => {
  if (hasDraggedFiles(e)) {
    e.preventDefault();
    dragCounter++;
    setDropOverlayVisible(true);
  }
});

window.addEventListener("dragover", (e) => {
  if (hasDraggedFiles(e)) {
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = "copy";
    }
    setDropOverlayVisible(true);
  }
});

window.addEventListener("dragleave", (e) => {
  if (!hasDraggedFiles(e)) return;
  dragCounter = Math.max(0, dragCounter - 1);
  if (e.relatedTarget === null || !document.documentElement.contains(e.relatedTarget as Node)) {
    clearDropState();
    return;
  }
  if (dragCounter === 0) {
    setDropOverlayVisible(false);
  }
});

window.addEventListener("drop", (e) => {
  clearDropState();
  if (!hasDraggedFiles(e)) return;

  e.preventDefault();
  e.stopPropagation();
  const data = extractTransferFiles(e.dataTransfer);
  const handledNames: string[] = [];
  if (data.files.length > 0) {
    for (const f of data.files) {
      if (f.name) handledNames.push(f.name);
    }
    void addFileAttachments(data.files);
  }

  const hasUnhandledTargets =
    data.files.length === 0
      ? data.uris.length > 0 || data.rawPaths.length > 0
      : data.hasDirectoryEntry ||
        data.uris.length > 0 ||
        data.rawPaths.length > data.files.length;

  if (hasUnhandledTargets && (data.uris.length > 0 || data.rawPaths.length > 0)) {
    post({
      type: "resolveDroppedAttachments",
      uris: data.uris,
      rawPaths: data.rawPaths,
      handledNames,
    });
  } else if (data.hasDirectoryEntry && data.uris.length === 0 && data.rawPaths.length === 0) {
    showActiveTabNotice(
      t(getUiLocale(), "folderEmbedError")
    );
  }
});

window.addEventListener("dragend", clearDropState);
window.addEventListener("blur", clearDropState);

function hasDraggedFiles(e: DragEvent): boolean {
  const dt = e.dataTransfer;
  if (!dt) return false;
  const hasMatchingType = Array.from(dt.types || []).some((raw) => {
    const t = raw.toLowerCase();
    return (
      t === "files" ||
      t === "application/vnd.code.uri-list" ||
      t === "text/uri-list" ||
      t === "resourceurls" ||
      t === "codefiles" ||
      t === "application/vnd.code.tree.explorer"
    );
  });
  if (hasMatchingType) return true;
  return Array.from(dt.items || []).some((item) => item.kind === "file");
}

// トップバー＆メニュー操作
btnNewChat.addEventListener("click", () => {
  closeAllOverlays();
  setChatViewMode("detail");
  post({ type: "newSession" });
});

btnBackToHistory?.addEventListener("click", () => {
  closeAllPopovers();
  if (composerExecMode === "harness") {
    harnessPanel.closeRunView();
  } else {
    setChatViewMode("history");
  }
});

btnTeamSubGraph?.addEventListener("click", () => harnessPanel.setSubView("graph"));
btnTeamSubReport?.addEventListener("click", () => harnessPanel.setSubView("report"));
btnTeamSubConsole?.addEventListener("click", () => harnessPanel.setSubView("console"));
btnTeamResume?.addEventListener("click", () => harnessPanel.resumeActiveRun());
btnTeamStop?.addEventListener("click", () => harnessPanel.stopAll());
btnAutoBootstrapSkills?.addEventListener("click", () => harnessPanel.bootstrapSkills());
btnMenuTeamRefresh?.addEventListener("click", () => {
  closeAllPopovers();
  harnessPanel.refresh();
});

chatHistorySearch?.addEventListener("input", () => {
  chatHistorySearchQuery = chatHistorySearch.value;
  renderHistoryList();
});

chatHistoryDate?.addEventListener("change", () => {
  chatHistoryDateFilter = chatHistoryDate.value;
  renderHistoryList();
});

btnClearChatHistoryFilter?.addEventListener("click", () => {
  chatHistorySearchQuery = "";
  chatHistoryDateFilter = "";
  if (chatHistorySearch) chatHistorySearch.value = "";
  if (chatHistoryDate) chatHistoryDate.value = "";
  renderHistoryList();
});

btnRestart.addEventListener("click", (e) => {
  e.stopPropagation();
  const willOpen = restartMenu.classList.contains("hidden");
  closeAllPopovers();
  if (willOpen) {
    restartMenu.classList.remove("hidden");
    btnRestart.setAttribute("aria-expanded", "true");
  }
});

btnRestartCli.addEventListener("click", () => {
  closeAllPopovers();
  post({ type: "restartCli" });
});

btnRestartExtension.addEventListener("click", () => {
  closeAllPopovers();
  post({ type: "restartExtension" });
});

btnReloadWindow.addEventListener("click", () => {
  closeAllPopovers();
  post({ type: "reloadWindow" });
});

let lastQuotaOpenRefreshAt = 0;

btnQuota.addEventListener("click", () => {
  const willOpen = quotaPanel.classList.contains("hidden");
  closeAllPopovers();
  if (willOpen) {
    quotaPanel.classList.remove("hidden");
    syncPopoverBackdrop();
    if (latestQuota) {
      renderQuota(latestQuota);
    }
    const now = Date.now();
    if (now - lastQuotaOpenRefreshAt > 5000) {
      lastQuotaOpenRefreshAt = now;
      post({ type: "refreshQuota" });
    }
  }
});

btnCloseQuota.addEventListener("click", () => {
  quotaPanel.classList.add("hidden");
  syncPopoverBackdrop();
});
btnRefreshQuota.addEventListener("click", () => post({ type: "refreshQuota" }));

btnSettings.addEventListener("click", () => {
  const willOpen = settingsPanel.classList.contains("hidden");
  closeAllOverlays();
  if (willOpen) {
    openSettingsPanel(activeSettingsTab);
  }
});

btnCloseSettings.addEventListener("click", () => {
  settingsPanel.classList.add("hidden");
  syncFullViewState();
});

btnManual.addEventListener("click", () => {
  const willOpen = manualPanel.classList.contains("hidden");
  closeAllOverlays();
  if (willOpen) {
    openManualPanel();
  }
});

tabChat?.addEventListener("click", () => {
  closeAllOverlays();
  if (composerExecMode !== "chat") {
    composerExecMode = "chat";
    syncComposerExecModeUI();
  }
  promptInput.focus();
});

tabTeam?.addEventListener("click", () => {
  closeAllOverlays();
  if (composerExecMode !== "harness") {
    composerExecMode = "harness";
    syncComposerExecModeUI();
  }
  promptInput.focus();
});

btnCheckpoints?.addEventListener("click", (e) => {
  e.stopPropagation();
  const willOpen = checkpointsPanel?.classList.contains("hidden");
  closeAllPopovers();
  if (willOpen && checkpointsPanel) {
    renderCheckpointsUI();
    checkpointsPanel.classList.remove("hidden");
    syncPopoverBackdrop();
  }
});

btnCloseCheckpoints?.addEventListener("click", () => {
  checkpointsPanel?.classList.add("hidden");
  syncPopoverBackdrop();
});

btnCloseManual.addEventListener("click", () => {
  manualPanel.classList.add("hidden");
  syncFullViewState();
});

for (const tabBtn of manualTabButtons) {
  tabBtn.addEventListener("click", () => {
    setManualTab(tabBtn.dataset.manualTab || "overview");
  });
}

settingsPanel.addEventListener("click", (e) => {
  e.stopPropagation();
});

tabSettingsGeneral.addEventListener("click", () => {
  setSettingsTab("general");
  post({ type: "refreshGlobalGeminiMd" });
});

tabSettingsSkills.addEventListener("click", () => {
  setSettingsTab("skills");
  post({ type: "refreshSkills" });
});

btnRefreshGeminiMd.addEventListener("click", () => {
  geminiMdSavedFlag = false;
  hideGeminiMdError();
  post({ type: "refreshGlobalGeminiMd" });
});

btnRestartForGeminiMd.addEventListener("click", () => {
  btnRestartForGeminiMd.disabled = true;
  btnRestartForGeminiMd.textContent = t(getUiLocale(), "restartingBtn");
  geminiMdSavedFlag = false;
  post({ type: "restartCli" });
});

btnSaveGeminiMd.addEventListener("click", () => {
  hideGeminiMdError();
  geminiMdSavedFlag = false;
  geminiMdSavedBanner.classList.add("hidden");
  btnSaveGeminiMd.disabled = true;
  btnSaveGeminiMd.textContent = t(getUiLocale(), "savingBtn");
  post({
    type: "saveGlobalGeminiMd",
    customRules: geminiMdCustomRulesInput.value,
  });
});

function getUiLocale(): UiLocale {
  return resolveUiLocale(replyLanguageState.mode);
}

function getLangOptions(): Array<{ value: ReplyLanguageMode; label: string; desc: string }> {
  const loc = getUiLocale();
  return [
    { value: "en", label: t(loc, "langLabelEn"), desc: t(loc, "langDescEn") },
    { value: "vi", label: t(loc, "langLabelVi"), desc: t(loc, "langDescVi") },
    { value: "ja", label: t(loc, "langLabelJa"), desc: t(loc, "langDescJa") },
    { value: "custom", label: t(loc, "langLabelCustom"), desc: t(loc, "langDescCustom") },
  ];
}

function applyUiLocaleToDom(): void {
  const loc = getUiLocale();
  document.documentElement.lang = loc;

  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    const key = el.dataset.i18n as UiMessageKey | undefined;
    if (key) el.textContent = t(loc, key);
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-html]").forEach((el) => {
    const key = el.dataset.i18nHtml as UiMessageKey | undefined;
    if (key) el.innerHTML = t(loc, key);
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => {
    const key = el.dataset.i18nTitle as UiMessageKey | undefined;
    if (key) el.title = t(loc, key);
  });
  document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-i18n-placeholder]").forEach((el) => {
    const key = el.dataset.i18nPlaceholder as UiMessageKey | undefined;
    if (key) el.placeholder = t(loc, key);
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-aria]").forEach((el) => {
    const key = el.dataset.i18nAria as UiMessageKey | undefined;
    if (key) el.setAttribute("aria-label", t(loc, key));
  });
  document.querySelectorAll<HTMLImageElement>("[data-i18n-alt]").forEach((el) => {
    const key = el.dataset.i18nAlt as UiMessageKey | undefined;
    if (key) el.alt = t(loc, key);
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-prompt]").forEach((el) => {
    const key = el.dataset.i18nPrompt as UiMessageKey | undefined;
    if (key) el.dataset.prompt = t(loc, key);
  });

  const manualBody = document.getElementById("manualBody");
  if (manualBody) {
    const activeTabBtn = document.querySelector<HTMLButtonElement>(".manual-tabs .settings-tab.active");
    const activeView = activeTabBtn?.dataset.manualTab || "overview";
    manualBody.innerHTML = t(loc, "manualBodyHtml");
    manualBody.querySelectorAll<HTMLElement>("[data-manual-view]").forEach((sec) => {
      sec.classList.toggle("hidden", sec.dataset.manualView !== activeView);
    });
  }

  renderModePicker();
  renderModelPicker();
  renderTeamModelPickers();
  renderGlobalGeminiMdUI();
  renderSkillsUI();
  renderHistoryList();
  renderQueueTray();
  renderCheckpointsUI();
  if (latestQuota) {
    renderQuota(latestQuota);
  } else {
    const wk = t(loc, "quotaWeeklyShort");
    quotaGem5hWrap.dataset.tooltip = "Gemini 5h: ...";
    quotaGem1wWrap.dataset.tooltip = `Gemini ${wk}: ...`;
    quotaCla5hWrap.dataset.tooltip = "Claude 5h: ...";
    quotaCla1wWrap.dataset.tooltip = `Claude ${wk}: ...`;
  }
  if (latestRuntime) renderProcessStatus(latestRuntime);
  syncComposerExecModeUI();
  syncCliReadinessUI();
  harnessPanel.rerender();
}

const PICKER_CHECK_SVG = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>`;
const PICKER_GLOBE_SVG = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M2.4 8h11.2M8 2a9.2 9.2 0 0 1 0 12M8 2a9.2 9.2 0 0 0 0 12"/></svg>`;

function closeLangMenu(): void {
  langMenu.classList.add("hidden");
  langPickerBtn.setAttribute("aria-expanded", "false");
}

function renderLangPicker(): void {
  const loc = getUiLocale();
  const options = getLangOptions();
  const active = options.find((o) => o.value === replyLanguageState.mode) || options[0];
  langPickerLabel.textContent = active.label;
  langPickerBtn.title = t(loc, "langPickerLabelTitle", { label: active.label });

  langMenu.innerHTML = `
    <div class="mode-menu-header">${escapeHtml(t(loc, "langMenuHeader"))}</div>
    ${options.map((opt) => {
      const isActive = opt.value === active.value;
      return `
        <button type="button" class="mode-menu-item${isActive ? " is-active" : ""}" data-lang-value="${opt.value}" role="option" aria-selected="${isActive}">
          <span class="mode-item-icon">${PICKER_GLOBE_SVG}</span>
          <span class="mode-item-body">
            <span class="mode-item-name">${escapeHtml(opt.label)}</span>
            <span class="mode-item-desc">${escapeHtml(opt.desc)}</span>
          </span>
          <span class="mode-item-check">${isActive ? PICKER_CHECK_SVG : ""}</span>
        </button>
      `;
    }).join("")}
  `;

  langMenu.querySelectorAll<HTMLButtonElement>("[data-lang-value]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextMode = btn.getAttribute("data-lang-value") as ReplyLanguageMode | null;
      closeLangMenu();
      if (nextMode && nextMode !== replyLanguageState.mode) {
        replyLanguageState = { ...replyLanguageState, mode: nextMode };
        renderReplyLanguageUI();
        applyUiLocaleToDom();
        post({ type: "setReplyLanguage", mode: nextMode });
        if (nextMode === "custom" && !replyLanguageState.custom.trim()) {
          closeAllOverlays();
          openSettingsPanel("general", true);
          settingsCustomLangInput.focus();
        }
      }
    });
  });
}

langPickerBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  attachMenu.classList.add("hidden");
  closeModeMenu();
  closeModelMenu();
  closeTeamModelMenus();
  const willOpen = langMenu.classList.contains("hidden");
  if (willOpen) {
    renderLangPicker();
    langMenu.classList.remove("hidden");
    langPickerBtn.setAttribute("aria-expanded", "true");
  } else {
    closeLangMenu();
  }
});

settingsLanguageSelect.addEventListener("change", () => {
  const nextMode = settingsLanguageSelect.value as ReplyLanguageMode;
  replyLanguageState = { ...replyLanguageState, mode: nextMode };
  renderReplyLanguageUI();
  applyUiLocaleToDom();
  post({ type: "setReplyLanguage", mode: nextMode });
  if (nextMode === "custom") {
    settingsCustomLangInput.focus();
  }
});

btnSaveCustomLang.addEventListener("click", () => {
  const custom = settingsCustomLangInput.value.trim();
  replyLanguageState = { ...replyLanguageState, mode: "custom", custom };
  renderReplyLanguageUI();
  post({ type: "setReplyLanguage", mode: "custom", custom });
});

settingsCustomLangInput.addEventListener("keydown", (e: KeyboardEvent) => {
  if (e.key === "Enter" && !isImeComposingEnter(e, imeState)) {
    e.preventDefault();
    btnSaveCustomLang.click();
  }
});

btnRestartForSkills.addEventListener("click", () => {
  btnRestartForSkills.disabled = true;
  btnRestartForSkills.textContent = t(getUiLocale(), "restartingBtn");
  post({ type: "restartCli" });
});

skillsSearchInput.addEventListener("input", () => {
  renderSkillsList();
});

btnRefreshSkills.addEventListener("click", () => {
  post({ type: "refreshSkills" });
});

btnAddSkill.addEventListener("click", () => {
  if (!skillsState.hasWorkspace) return;
  openSkillEditorNew();
});

btnSkillBack.addEventListener("click", () => closeSkillEditor());
btnSkillCancel.addEventListener("click", () => closeSkillEditor());

btnSkillOpenFile.addEventListener("click", () => {
  if (!skillEditorState.isNew && skillEditorState.source && skillEditorState.dirName) {
    post({
      type: "openSkillFile",
      source: skillEditorState.source,
      dirName: skillEditorState.dirName,
    });
  }
});

btnSkillDelete.addEventListener("click", () => {
  if (!skillEditorState.isNew && skillEditorState.source && skillEditorState.dirName) {
    const source = skillEditorState.source;
    const dirName = skillEditorState.dirName;
    const name = skillEditorState.name || dirName;
    openSkillDeleteConfirm(source, dirName, name);
  }
});

btnSkillSave.addEventListener("click", () => {
  const name = skillNameInput.value.trim();
  const description = skillDescInput.value.trim();
  const body = skillBodyInput.value;
  if (skillEditorState.isNew && !name) {
    showSkillEditorError(t(getUiLocale(), "skillEditorNameRequired"));
    skillNameInput.focus();
    return;
  }
  if (!description) {
    showSkillEditorError(t(getUiLocale(), "skillEditorDescRequired"));
    skillDescInput.focus();
    return;
  }
  hideSkillEditorError();
  btnSkillSave.disabled = true;
  btnSkillSave.textContent = t(getUiLocale(), "savingBtn");
  post({
    type: "saveSkill",
    isNew: skillEditorState.isNew,
    source: skillEditorState.source,
    dirName: skillEditorState.dirName,
    name: skillEditorState.isNew ? name : skillEditorState.name || name,
    description,
    body,
  });
});

skillsList.addEventListener("change", (e) => {
  const target = e.target as HTMLInputElement;
  if (!target.matches(".skill-toggle-checkbox")) return;
  const name = target.dataset.skillName;
  if (!name) return;
  post({ type: "setSkillEnabled", name, enabled: target.checked });
});

skillsList.addEventListener("click", (e) => {
  const el = e.target as HTMLElement;
  if (el.closest(".skill-toggle-label")) return;

  const openBtn = el.closest<HTMLButtonElement>("[data-skill-open]");
  if (openBtn) {
    const source = openBtn.dataset.source as WorkspaceSkillSource;
    const dirName = openBtn.dataset.dirName || "";
    post({ type: "openSkillFile", source, dirName });
    return;
  }

  const delBtn = el.closest<HTMLButtonElement>("[data-skill-delete]");
  if (delBtn) {
    const source = delBtn.dataset.source as WorkspaceSkillSource;
    const dirName = delBtn.dataset.dirName || "";
    const name = delBtn.dataset.name || dirName;
    openSkillDeleteConfirm(source, dirName, name);
    return;
  }

  const editTrigger = el.closest<HTMLElement>("[data-skill-edit]");
  if (editTrigger) {
    const source = editTrigger.dataset.source as WorkspaceSkillSource;
    const dirName = editTrigger.dataset.dirName || "";
    post({ type: "getSkillDetail", source, dirName });
  }
});

popoverBackdrop.addEventListener("click", () => {
  closeAllPopovers();
});

btnAttachMenu.addEventListener("click", (e) => {
  e.stopPropagation();
  closeModeMenu();
  closeModelMenu();
  closeTeamModelMenus();
  closeLangMenu();
  attachMenu.classList.toggle("hidden");
});

btnPickImage.addEventListener("click", () => {
  attachMenu.classList.add("hidden");
  imageFileInput.click();
});

btnAttachActive.addEventListener("click", () => {
  attachMenu.classList.add("hidden");
  post({ type: "attachActiveFile" });
});

btnAttachSelection.addEventListener("click", () => {
  attachMenu.classList.add("hidden");
  post({ type: "attachSelection" });
});

imageFileInput.addEventListener("change", () => {
  const files = Array.from(imageFileInput.files || []);
  if (files.length > 0) {
    void addFileAttachments(files);
  }
  imageFileInput.value = "";
});

document.addEventListener("click", (e) => {
  const target = e.target as Node;
  if (!attachMenu.contains(target) && !btnAttachMenu.contains(target)) {
    attachMenu.classList.add("hidden");
  }
  if (!modePickerWrap.contains(target)) {
    closeModeMenu();
  }
  if (!modelPickerWrap.contains(target)) {
    closeModelMenu();
  }
  if (!langPickerWrap.contains(target)) {
    closeLangMenu();
  }
  if (
    (!teamLeadModelWrap || !teamLeadModelWrap.contains(target)) &&
    (!teamWorkerModelWrap || !teamWorkerModelWrap.contains(target))
  ) {
    closeTeamModelMenus();
  }
  if (!restartMenu.contains(target) && !btnRestart.contains(target)) {
    restartMenu.classList.add("hidden");
    btnRestart.setAttribute("aria-expanded", "false");
  }
  if (!quotaPanel.contains(target) && !btnQuota.contains(target)) {
    quotaPanel.classList.add("hidden");
  }
  syncPopoverBackdrop();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!confirmDialogOverlay.classList.contains("hidden")) {
      e.preventDefault();
      closeConfirmDialog();
      return;
    }
    closeAllPopovers();
    if (!manualPanel.classList.contains("hidden")) {
      manualPanel.classList.add("hidden");
      syncFullViewState();
    } else if (!settingsPanel.classList.contains("hidden")) {
      settingsPanel.classList.add("hidden");
      syncFullViewState();
    }
  }
});

btnConfirmCancel.addEventListener("click", () => {
  closeConfirmDialog();
});

btnConfirmOk.addEventListener("click", () => {
  const action = pendingConfirmAction;
  closeConfirmDialog();
  if (action) {
    action();
  }
});

confirmDialogOverlay.addEventListener("click", (e) => {
  e.stopPropagation();
  if (e.target === confirmDialogOverlay) {
    closeConfirmDialog();
  }
});

function openSkillDeleteConfirm(
  source: WorkspaceSkillSource,
  dirName: string,
  name: string
): void {
  const loc = getUiLocale();
  const folder = source === "agents" ? ".agents/skills" : ".gemini/skills";
  confirmDialogTitle.textContent = t(loc, "confirmDeleteTitle");
  confirmDialogMessage.innerHTML = t(loc, "confirmDeleteBodyHtml", {
    name: escapeHtml(name),
    folder: escapeHtml(folder),
    dirName: escapeHtml(dirName),
  });
  btnConfirmOk.textContent = t(loc, "confirmDeleteBtn");
  pendingConfirmAction = () => {
    post({
      type: "deleteSkill",
      source,
      dirName,
      name,
      confirmed: true,
    });
  };
  confirmDialogOverlay.classList.remove("hidden");
  btnConfirmCancel.focus();
}

function closeConfirmDialog(): void {
  pendingConfirmAction = null;
  confirmDialogOverlay.classList.add("hidden");
}

btnToggleProcessDrawer.addEventListener("click", () => {
  processDrawerOpen = !processDrawerOpen;
  processDrawer.classList.toggle("hidden", !processDrawerOpen);
  processDrawerChevron.textContent = processDrawerOpen ? "▾" : "▴";
  post({ type: "setProcessPanelExpanded", expanded: processDrawerOpen });
  if (latestRuntime) {
    renderProcessDrawer(latestRuntime);
  }
});

btnCloseProcessDrawer.addEventListener("click", () => {
  processDrawerOpen = false;
  processDrawer.classList.add("hidden");
  processDrawerChevron.textContent = "▴";
  post({ type: "setProcessPanelExpanded", expanded: false });
});

btnRefreshProcesses.addEventListener("click", () => {
  post({ type: "refreshProcesses" });
});

btnForceStopAll.addEventListener("click", () => {
  post({ type: "forceStopAll" });
});

btnQuickRestart.addEventListener("click", () => {
  post({ type: "restartCli" });
});

processDrawerBody.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-kill-pid]");
  if (!btn || btn.disabled) return;
  const pid = Number(btn.dataset.killPid);
  if (!Number.isInteger(pid) || pid <= 0 || killingPids.has(pid)) return;
  killingPids.add(pid);
  if (latestRuntime) {
    renderProcessDrawer(latestRuntime);
  }
  post({ type: "killChildProcess", pid });
});

function getModeIconSvg(modeId: string): string {
  if (modeId === "turbo") {
    return `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.2 1.8L3.4 9h4.1l-.7 5.2L12.6 7H8.5l.7-5.2Z"/></svg>`;
  }
  if (modeId === "yolo" || modeId === "auto") {
    return `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8l5 2v4c0 3.2-2.1 5.6-5 6.5-2.9-.9-5-3.3-5-6.5v-4l5-2Z"/><path d="M8 5.2v3.3M8 10.6h.01"/></svg>`;
  }
  if (modeId === "accept-edits" || modeId === "autoEdit" || modeId === "auto_edit") {
    return `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.6 2.4a1.6 1.6 0 0 1 2.2 2.2L5.6 12.8l-3 .8.8-3 8.2-8.2Z"/></svg>`;
  }
  if (modeId === "plan") {
    return `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 2.5h9v11h-9zM6 6h4M6 8.5h4M6 11h2.5"/></svg>`;
  }
  return `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.4"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>`;
}

function getModeDescription(mode: ModeOption): string {
  const loc = getUiLocale();
  switch (mode.id) {
    case "default":
      return t(loc, "modeDescDefault");
    case "accept-edits":
    case "autoEdit":
    case "auto_edit":
      return t(loc, "modeDescAcceptEdits");
    case "auto":
      return t(loc, "modeDescAuto");
    case "turbo":
      return t(loc, "modeDescTurbo");
    case "yolo":
      return t(loc, "modeDescYolo");
    case "plan":
      return t(loc, "modeDescPlan");
    default:
      return mode.description || t(loc, "modeDescFallback");
  }
}

function closeModeMenu(): void {
  modeMenu.classList.add("hidden");
  modePickerBtn.setAttribute("aria-expanded", "false");
}

function renderModePicker(): void {
  const loc = getUiLocale();
  const modeList =
    availableModes.length > 0
      ? availableModes
      : [{ id: currentModeIdState || "auto", name: currentModeIdState === "default" ? "Default" : currentModeIdState === "accept-edits" ? "Accept edits" : currentModeIdState === "turbo" ? "Turbo" : currentModeIdState === "plan" ? "Plan" : "Auto" }];
  const active =
    modeList.find((m) => m.id === currentModeIdState) || modeList[0];

  modePickerIcon.innerHTML = getModeIconSvg(active.id);
  modePickerLabel.textContent = active.name || active.id;
  modePickerBtn.classList.toggle("is-turbo", active.id === "turbo" || active.id === "yolo");
  modePickerBtn.title = t(loc, "modePickerLabelTitle", {
    label: active.name || active.id,
    desc: getModeDescription(active),
  });

  const checkSvg = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>`;
  modeMenu.innerHTML = `
    <div class="mode-menu-header">${escapeHtml(t(loc, "modeMenuHeader"))}</div>
    ${modeList
      .map((mode) => {
        const isActive = mode.id === active.id;
        return `
          <button type="button" class="mode-menu-item${isActive ? " is-active" : ""}" data-mode-id="${escapeHtml(mode.id)}" role="option" aria-selected="${isActive}">
            <span class="mode-item-icon">${getModeIconSvg(mode.id)}</span>
            <span class="mode-item-body">
              <span class="mode-item-name">${escapeHtml(mode.name || mode.id)}</span>
              <span class="mode-item-desc">${escapeHtml(getModeDescription(mode))}</span>
            </span>
            <span class="mode-item-check">${isActive ? checkSvg : ""}</span>
          </button>
        `;
      })
      .join("")}
  `;

  modeMenu.querySelectorAll<HTMLButtonElement>("[data-mode-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextModeId = btn.getAttribute("data-mode-id");
      closeModeMenu();
      if (nextModeId && nextModeId !== currentModeIdState) {
        currentModeIdState = nextModeId;
        renderModePicker();
        post({ type: "setMode", modeId: nextModeId });
      }
    });
  });
}

modePickerBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  attachMenu.classList.add("hidden");
  closeModelMenu();
  closeTeamModelMenus();
  closeLangMenu();
  const willOpen = modeMenu.classList.contains("hidden");
  if (willOpen) {
    renderModePicker();
    modeMenu.classList.remove("hidden");
    modePickerBtn.setAttribute("aria-expanded", "true");
  } else {
    closeModeMenu();
  }
});

function closeModelMenu(): void {
  modelMenu.classList.add("hidden");
  modelPickerBtn.setAttribute("aria-expanded", "false");
}

function closeTeamModelMenus(): void {
  teamLeadModelMenu?.classList.add("hidden");
  teamLeadModelBtn?.setAttribute("aria-expanded", "false");
  teamWorkerModelMenu?.classList.add("hidden");
  teamWorkerModelBtn?.setAttribute("aria-expanded", "false");
}

function buildGroupedModelMenuHtml(list: ModelOption[], activeId: string, headerText: string): string {
  const groups = groupModelsByFamily(list);
  return `
    <div class="mode-menu-header">${escapeHtml(headerText)}</div>
    ${groups
      .map((g) => {
        if (g.variants.length === 1 && !g.variants[0].shortLabel) {
          const m = g.variants[0].model;
          const isActive = m.modelId === activeId;
          return `
            <button type="button" class="mode-menu-item${isActive ? " is-active" : ""}" data-model-id="${escapeHtml(m.modelId)}" role="option" aria-selected="${isActive}">
              <span class="mode-item-icon model-menu-spark">✦</span>
              <span class="mode-item-body">
                <span class="mode-item-name">${escapeHtml(g.family)}</span>
                ${m.description ? `<span class="mode-item-desc">${escapeHtml(m.description)}</span>` : ""}
              </span>
              <span class="mode-item-check">${isActive ? PICKER_CHECK_SVG : ""}</span>
            </button>
          `;
        }
        const familyActive = g.variants.some((v) => v.model.modelId === activeId);
        return `
          <div class="model-group-row${familyActive ? " is-active" : ""}">
            <div class="model-group-head">
              <span class="model-menu-spark">✦</span>
              <span class="model-group-name">${escapeHtml(g.family)}</span>
            </div>
            <div class="model-variant-pills">
              ${g.variants
                .map((v) => {
                  const isActive = v.model.modelId === activeId;
                  return `<button type="button" class="model-variant-pill${isActive ? " is-active" : ""}" data-model-id="${escapeHtml(v.model.modelId)}" role="option" aria-selected="${isActive}" title="${escapeHtml(v.model.displayName || v.model.name || v.model.modelId)}">${escapeHtml(v.shortLabel || v.model.modelId)}</button>`;
                })
                .join("")}
            </div>
          </div>
        `;
      })
      .join("")}
  `;
}

function formatTeamModelShortLabel(m: ModelOption): string {
  const full = m.displayName || m.name || m.modelId;
  return full.replace(/^Gemini\s+(?:4\s+)?/i, "").trim() || full;
}

function clampMenuIntoViewport(menu: HTMLElement): void {
  menu.style.transform = "";
  const rect = menu.getBoundingClientRect();
  const pad = 8;
  let shiftX = 0;
  if (rect.right > window.innerWidth - pad) {
    shiftX = window.innerWidth - pad - rect.right;
  }
  if (rect.left + shiftX < pad) {
    shiftX += pad - (rect.left + shiftX);
  }
  if (shiftX !== 0) {
    menu.style.transform = `translateX(${Math.round(shiftX)}px)`;
  }
}

function getTeamModelCandidates(): ModelOption[] {
  const list: ModelOption[] = availableModels.filter((m) => m.modelId !== "auto").map((m) => ({ ...m }));
  const friendlyNames: Record<string, string> = {
    "gemini-4-neon-medium": "Gemini 4 Neon (Medium)",
    "gemini-helium-high": "Gemini Helium (High)",
  };
  const ensureModel = (id: string) => {
    const trimmed = id.trim();
    if (!trimmed) return;
    if (!list.some((m) => m.modelId === trimmed)) {
      const label = friendlyNames[trimmed] || trimmed;
      list.push({ modelId: trimmed, name: label, displayName: label });
    }
  };
  if (list.length === 0) {
    ensureModel("gemini-4-neon-medium");
    ensureModel("gemini-helium-high");
  }
  ensureModel(teamLeadModelId);
  ensureModel(teamWorkerModelId);
  return list;
}

function renderTeamModelPickers(): void {
  const loc = getUiLocale();
  const list = getTeamModelCandidates();

  const renderOne = (
    role: "lead" | "worker",
    btn: HTMLButtonElement | null,
    labelEl: HTMLElement | null,
    menuEl: HTMLElement | null,
    selectedId: string,
    headerKey: "teamLeadModelHeader" | "teamWorkerModelHeader"
  ) => {
    if (!btn || !labelEl || !menuEl) return;
    const active = list.find((m) => m.modelId === selectedId) || list[0];
    const fullName = active.displayName || active.name || active.modelId;
    labelEl.textContent = formatTeamModelShortLabel(active);
    btn.title = `${t(loc, headerKey)}: ${fullName}`;
    menuEl.innerHTML = buildGroupedModelMenuHtml(list, active.modelId, t(loc, headerKey));
    menuEl.querySelectorAll<HTMLButtonElement>("[data-model-id]").forEach((optBtn) => {
      optBtn.addEventListener("click", () => {
        const nextId = optBtn.getAttribute("data-model-id");
        closeTeamModelMenus();
        if (!nextId) return;
        if (role === "lead" && nextId !== teamLeadModelId) {
          teamLeadModelId = nextId;
          renderTeamModelPickers();
          post({ type: "orchestratorSetModels", leadModel: nextId });
          if (harnessPanel.isRunning()) {
            const curLoc = getUiLocale();
            harnessPanel.showNotice(
              curLoc === "vi"
                ? "Model Điều phối mới sẽ áp dụng từ lượt chạy hoặc Resume kế tiếp."
                : curLoc === "ja"
                ? "新しい統括モデルは次回実行または再開時から適用されます。"
                : "New Lead model will apply on the next run or resume.",
              "info"
            );
          }
        } else if (role === "worker" && nextId !== teamWorkerModelId) {
          teamWorkerModelId = nextId;
          renderTeamModelPickers();
          post({ type: "orchestratorSetModels", workerModel: nextId });
          if (harnessPanel.isRunning()) {
            const curLoc = getUiLocale();
            harnessPanel.showNotice(
              curLoc === "vi"
                ? "Model Thực thi mới sẽ áp dụng từ lượt chạy hoặc Resume kế tiếp."
                : curLoc === "ja"
                ? "新しい実行モデルは次回実行または再開時から適用されます。"
                : "New Worker model will apply on the next run or resume.",
              "info"
            );
          }
        }
      });
    });
  };

  renderOne("lead", teamLeadModelBtn, teamLeadModelLabel, teamLeadModelMenu, teamLeadModelId, "teamLeadModelHeader");
  renderOne("worker", teamWorkerModelBtn, teamWorkerModelLabel, teamWorkerModelMenu, teamWorkerModelId, "teamWorkerModelHeader");
}

function renderModelPicker(): void {
  const list =
    availableModels.length > 0
      ? availableModels
      : [{ modelId: currentModelId || "auto", name: currentModelId || "Auto" }];
  const active = list.find((m) => m.modelId === currentModelId) || list[0];
  const activeLabel = active.displayName || active.name || active.modelId;

  modelPickerLabel.textContent = activeLabel;
  modelPickerBtn.title = `${t(getUiLocale(), "modelMenuHeader")}: ${activeLabel}${active.description ? ` (${active.description})` : ""}`;
  modelMenu.innerHTML = buildGroupedModelMenuHtml(list, active.modelId, t(getUiLocale(), "modelMenuHeader"));

  modelMenu.querySelectorAll<HTMLButtonElement>("[data-model-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextModelId = btn.getAttribute("data-model-id");
      closeModelMenu();
      if (nextModelId && nextModelId !== currentModelId) {
        currentModelId = nextModelId;
        renderModelPicker();
        updateActiveModelIndicator();
        post({ type: "setModel", modelId: nextModelId });
      }
    });
  });
}

teamLeadModelBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  attachMenu.classList.add("hidden");
  closeModeMenu();
  closeModelMenu();
  closeLangMenu();
  const willOpen = teamLeadModelMenu?.classList.contains("hidden");
  closeTeamModelMenus();
  if (willOpen && teamLeadModelMenu) {
    renderTeamModelPickers();
    teamLeadModelMenu.classList.remove("hidden");
    clampMenuIntoViewport(teamLeadModelMenu);
    teamLeadModelBtn.setAttribute("aria-expanded", "true");
  }
});

teamWorkerModelBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  attachMenu.classList.add("hidden");
  closeModeMenu();
  closeModelMenu();
  closeLangMenu();
  const willOpen = teamWorkerModelMenu?.classList.contains("hidden");
  closeTeamModelMenus();
  if (willOpen && teamWorkerModelMenu) {
    renderTeamModelPickers();
    teamWorkerModelMenu.classList.remove("hidden");
    clampMenuIntoViewport(teamWorkerModelMenu);
    teamWorkerModelBtn.setAttribute("aria-expanded", "true");
  }
});

modelPickerBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  attachMenu.classList.add("hidden");
  closeModeMenu();
  closeTeamModelMenus();
  closeLangMenu();
  const willOpen = modelMenu.classList.contains("hidden");
  if (willOpen) {
    renderModelPicker();
    modelMenu.classList.remove("hidden");
    modelPickerBtn.setAttribute("aria-expanded", "true");
  } else {
    closeModelMenu();
  }
});

btnSend.addEventListener("click", () => submitPrompt());
btnStop.addEventListener("click", () => {
  if (composerExecMode === "harness" && harnessPanel.isRunning()) {
    post({ type: "orchestratorStopAll" });
    return;
  }
  post({ type: "cancelPrompt" });
});

imageLightbox.addEventListener("click", () => {
  imageLightbox.classList.add("hidden");
  lightboxImg.src = "";
});

// クイック起動チップ
emptyState.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".quick-chip");
  if (!btn) return;
  const promptText = btn.dataset.prompt || "";
  if (promptText) {
    promptInput.value = promptText;
    resizeTextarea();
    submitPrompt();
  }
});

function syncPopoverBackdrop(): void {
  const anyOpen =
    !quotaPanel.classList.contains("hidden") ||
    Boolean(checkpointsPanel && !checkpointsPanel.classList.contains("hidden"));
  popoverBackdrop.classList.toggle("hidden", !anyOpen);
}

function syncFullViewState(): void {
  const settingsOpen = !settingsPanel.classList.contains("hidden");
  const manualOpen = !manualPanel.classList.contains("hidden");
  const anyFullView = settingsOpen || manualOpen;
  appShell.classList.toggle("is-fullview", anyFullView);
  btnSettings.classList.toggle("is-active", settingsOpen);
  btnManual.classList.toggle("is-active", manualOpen);
  syncPopoverBackdrop();
}

function closeAllPopovers(): void {
  closeConfirmDialog();
  quotaPanel.classList.add("hidden");
  checkpointsPanel?.classList.add("hidden");
  attachMenu.classList.add("hidden");
  closeModeMenu();
  closeModelMenu();
  closeTeamModelMenus();
  closeLangMenu();
  restartMenu.classList.add("hidden");
  btnRestart.setAttribute("aria-expanded", "false");
  popoverBackdrop.classList.add("hidden");
}

function closeAllOverlays(): void {
  closeAllPopovers();
  settingsPanel.classList.add("hidden");
  manualPanel.classList.add("hidden");
  syncFullViewState();
}

function setManualTab(tabId: string): void {
  for (const btn of manualTabButtons) {
    btn.classList.toggle("active", btn.dataset.manualTab === tabId);
  }
  manualPanel.querySelectorAll<HTMLElement>("[data-manual-view]").forEach((view) => {
    view.classList.toggle("hidden", view.dataset.manualView !== tabId);
  });
}

function openManualPanel(tabId: string = "overview"): void {
  setManualTab(tabId);
  manualPanel.classList.remove("hidden");
  syncFullViewState();
}

function openSettingsPanel(
  tab: "general" | "skills" = "general",
  skipGeminiMdRefresh: boolean = false
): void {
  setSettingsTab(tab);
  renderReplyLanguageUI();
  renderPermissionPolicyUI();
  renderGlobalGeminiMdUI();
  renderSkillsUI();
  settingsPanel.classList.remove("hidden");
  syncFullViewState();
  post({ type: "refreshSkills" });
  if (!skipGeminiMdRefresh) {
    post({ type: "refreshGlobalGeminiMd" });
  }
}

function setSettingsTab(tab: "general" | "skills"): void {
  activeSettingsTab = tab;
  tabSettingsGeneral.classList.toggle("active", tab === "general");
  tabSettingsSkills.classList.toggle("active", tab === "skills");
  settingsGeneralView.classList.toggle("hidden", tab !== "general");
  settingsSkillsView.classList.toggle("hidden", tab !== "skills");
  if (tab === "general") {
    renderGlobalGeminiMdUI();
  } else if (tab === "skills") {
    renderSkillsUI();
  }
}

function getLangDisplayLabel(mode: ReplyLanguageMode): string {
  const loc = getUiLocale();
  if (mode === "vi") return t(loc, "langLabelVi");
  if (mode === "ja") return t(loc, "langLabelJa");
  if (mode === "custom") return t(loc, "langLabelCustom");
  return t(loc, "langLabelEn");
}

function renderFolderTrustBanner(trust: FolderTrustState): void {
  const shouldShow =
    Boolean(trust.featureEnabled && trust.workspaceRoot && !trust.isTrusted && !trust.dismissed);
  folderTrustBanner.classList.toggle("hidden", !shouldShow);
  btnTrustFolder.disabled = false;
  btnTrustParent.disabled = false;
  if (!shouldShow) {
    return;
  }

  folderTrustPath.textContent = trust.workspaceRoot || "";
  folderTrustVscodeNote.classList.toggle("hidden", Boolean(trust.vscodeTrusted));

  if (trust.parentPath) {
    btnTrustParent.classList.remove("hidden");
    btnTrustParent.title = t(getUiLocale(), "trustParentBtnTitle", { path: trust.parentPath });
  } else {
    btnTrustParent.classList.add("hidden");
    btnTrustParent.title = "";
  }

  if (trust.error) {
    folderTrustError.textContent = trust.error;
    folderTrustError.classList.remove("hidden");
  } else {
    folderTrustError.textContent = "";
    folderTrustError.classList.add("hidden");
  }
}

function renderGlobalGeminiMdUI(): void {
  geminiMdLangBadge.textContent = getLangDisplayLabel(replyLanguageState.mode);

  const unsynced = !globalGeminiMdState.synced;
  geminiMdUnsyncedDot.classList.toggle("hidden", !unsynced);
  geminiMdSyncBadge.classList.toggle("hidden", !unsynced);

  const lockedLines: string[] = [];
  if (globalGeminiMdState.languageRule) {
    lockedLines.push(globalGeminiMdState.languageRule);
  }
  lockedLines.push(...globalGeminiMdState.fixedRules);
  geminiMdLockedRules.innerHTML = lockedLines
    .map((line) => `<div class="geminimd-locked-line">${escapeHtml(line)}</div>`)
    .join("");

  if (document.activeElement !== geminiMdCustomRulesInput) {
    geminiMdCustomRulesInput.value = globalGeminiMdState.customRules || "";
  }

  btnSaveGeminiMd.disabled = false;
  btnSaveGeminiMd.textContent = globalGeminiMdState.synced
    ? t(getUiLocale(), "saveBtn")
    : t(getUiLocale(), "saveSyncBtn");
  btnRestartForGeminiMd.disabled = false;
  btnRestartForGeminiMd.textContent = t(getUiLocale(), "restartBtn");
  geminiMdSavedBanner.classList.toggle("hidden", !geminiMdSavedFlag);

  if (globalGeminiMdState.error) {
    showGeminiMdError(globalGeminiMdState.error);
  } else {
    hideGeminiMdError();
  }
}

function showGeminiMdError(message: string): void {
  geminiMdErrorBox.textContent = message;
  geminiMdErrorBox.classList.remove("hidden");
}

function hideGeminiMdError(): void {
  geminiMdErrorBox.textContent = "";
  geminiMdErrorBox.classList.add("hidden");
}

function renderReplyLanguageUI(): void {
  renderLangPicker();
  settingsLanguageSelect.value = replyLanguageState.mode;
  const isCustom = replyLanguageState.mode === "custom";
  settingsCustomLangWrap.classList.toggle("hidden", !isCustom);
  if (document.activeElement !== settingsCustomLangInput) {
    settingsCustomLangInput.value = replyLanguageState.custom || "";
  }
  const conflict = replyLanguageState.geminiMdConflict;
  if (conflict) {
    geminiMdConflictText.textContent = t(getUiLocale(), "langConflictBanner", { conflict });
    geminiMdConflictBanner.classList.remove("hidden");
  } else {
    geminiMdConflictBanner.classList.add("hidden");
  }
}

function renderSkillsUI(): void {
  skillsTabCount.textContent = String(skillsState.skills.length);
  btnAddSkill.disabled = !skillsState.hasWorkspace;
  skillsSearchInput.disabled = !skillsState.hasWorkspace;

  btnRestartForSkills.disabled = false;
  btnRestartForSkills.textContent = t(getUiLocale(), "skillsRestartBtn");
  skillsRestartBanner.classList.toggle("hidden", !skillsState.needsRestart);

  if (skillsState.error) {
    skillsGlobalError.textContent = skillsState.error;
    skillsGlobalError.classList.remove("hidden");
  } else {
    skillsGlobalError.classList.add("hidden");
  }

  renderSkillsList();
}

function renderSkillsList(): void {
  const loc = getUiLocale();
  if (!skillsState.hasWorkspace) {
    skillsList.innerHTML = `<div class="skills-empty">${escapeHtml(t(loc, "skillsNoWorkspace"))}</div>`;
    return;
  }

  const query = skillsSearchInput.value.trim().toLowerCase();
  const filtered = skillsState.skills.filter((s) => {
    if (!query) return true;
    return (
      s.name.toLowerCase().includes(query) ||
      s.description.toLowerCase().includes(query)
    );
  });

  if (filtered.length === 0) {
    skillsList.innerHTML = query
      ? `<div class="skills-empty">${escapeHtml(t(loc, "skillsNoMatch", { query }))}</div>`
      : `<div class="skills-empty">${t(loc, "skillsEmptyHtml")}</div>`;
    return;
  }

  skillsList.innerHTML = filtered
    .map((s) => {
      const badges: string[] = [];
      if (s.source === "agents") {
        badges.push(`<span class="skill-badge">.agents</span>`);
      } else {
        badges.push(`<span class="skill-badge warn" title="${escapeHtml(t(loc, "skillsLegacyTitle"))}">${escapeHtml(t(loc, "skillsLegacyBadge"))}</span>`);
      }
      if (s.shadowedByAlias) {
        badges.push(`<span class="skill-badge warn" title="${escapeHtml(t(loc, "skillsOverrideTitle"))}">${escapeHtml(t(loc, "skillsOverrideBadge"))}</span>`);
      }
      if (s.disabledByUserConfig) {
        badges.push(`<span class="skill-badge danger" title="${escapeHtml(t(loc, "skillsUserDisabledTitle"))}">${escapeHtml(t(loc, "skillsUserDisabledBadge"))}</span>`);
      }
      const toggleTitle = s.disabledByUserConfig
        ? t(loc, "skillsCannotEnableTitle")
        : s.enabled
        ? t(loc, "skillsDisableAction")
        : t(loc, "skillsEnableAction");
      const desc = s.description || t(loc, "skillsNoDesc");
      return `<div class="skill-row ${s.enabled ? "" : "disabled"}" data-skill-row>
        <label class="skill-toggle-label" title="${escapeHtml(toggleTitle)}">
          <input
            type="checkbox"
            class="skill-toggle-checkbox"
            data-skill-name="${escapeHtml(s.name)}"
            ${s.enabled ? "checked" : ""}
            ${s.disabledByUserConfig ? "disabled" : ""}
          />
        </label>
        <button type="button" class="skill-row-main" data-skill-edit data-source="${escapeHtml(s.source)}" data-dir-name="${escapeHtml(s.dirName)}" title="${escapeHtml(desc)}">
          <div class="skill-row-head">
            <span class="skill-name">${escapeHtml(s.name)}</span>
            ${badges.join("")}
          </div>
          <div class="skill-desc">${escapeHtml(desc)}</div>
        </button>
        <div class="skill-row-actions">
          <button type="button" class="history-action-btn" data-skill-edit data-source="${escapeHtml(s.source)}" data-dir-name="${escapeHtml(s.dirName)}" title="${escapeHtml(t(loc, "skillsEditTitle"))}">✎</button>
          <button type="button" class="history-action-btn" data-skill-open data-source="${escapeHtml(s.source)}" data-dir-name="${escapeHtml(s.dirName)}" title="${escapeHtml(t(loc, "skillsOpenTitle"))}">↗</button>
          <button type="button" class="history-action-btn danger" data-skill-delete data-source="${escapeHtml(s.source)}" data-dir-name="${escapeHtml(s.dirName)}" data-name="${escapeHtml(s.name)}" title="${escapeHtml(t(loc, "skillsDeleteTitle"))}">🗑</button>
        </div>
      </div>`;
    })
    .join("");
}

function openSkillEditorNew(): void {
  const loc = getUiLocale();
  skillEditorState = { open: true, isNew: true };
  skillEditorTitle.textContent = t(loc, "skillEditorAddTitle");
  skillNameInput.value = "";
  skillNameInput.disabled = false;
  skillNameHint.innerHTML = t(loc, "skillEditorNameHintHtml");
  skillDescInput.value = "";
  skillBodyInput.value = loc === "vi" ? "## Mục đích\n\n\n## Các bước\n1. \n" : loc === "ja" ? "## 目的\n\n\n## 手順\n1. \n" : "## Purpose\n\n\n## Steps\n1. \n";
  btnSkillDelete.classList.add("hidden");
  btnSkillOpenFile.classList.add("hidden");
  btnSkillSave.disabled = false;
  btnSkillSave.textContent = t(loc, "skillEditorCreateBtn");
  hideSkillEditorError();
  skillsListView.classList.add("hidden");
  skillsEditorView.classList.remove("hidden");
  skillNameInput.focus();
}

function openSkillEditorExisting(skill: WorkspaceSkillDetail): void {
  const loc = getUiLocale();
  skillEditorState = {
    open: true,
    isNew: false,
    source: skill.source,
    dirName: skill.dirName,
    name: skill.name,
  };
  skillEditorTitle.textContent = `${t(loc, "skillEditorEditTitle")}: ${skill.name}`;
  skillNameInput.value = skill.name;
  skillNameInput.disabled = true;
  skillNameHint.innerHTML = `<code>${escapeHtml(skill.source === "agents" ? ".agents" : ".gemini")}/skills/${escapeHtml(skill.dirName)}/SKILL.md</code>`;
  skillDescInput.value = skill.description;
  skillBodyInput.value = skill.body;
  btnSkillDelete.classList.remove("hidden");
  btnSkillOpenFile.classList.remove("hidden");
  btnSkillSave.disabled = false;
  btnSkillSave.textContent = t(loc, "skillEditorSaveBtn");
  hideSkillEditorError();
  skillsListView.classList.add("hidden");
  skillsEditorView.classList.remove("hidden");
  skillDescInput.focus();
}

function closeSkillEditor(): void {
  skillEditorState = { open: false, isNew: false };
  hideSkillEditorError();
  skillsEditorView.classList.add("hidden");
  skillsListView.classList.remove("hidden");
}

function showSkillEditorError(message: string): void {
  skillEditorError.textContent = message;
  skillEditorError.classList.remove("hidden");
}

function hideSkillEditorError(): void {
  skillEditorError.textContent = "";
  skillEditorError.classList.add("hidden");
}

function getInputLineMetrics(): {
  singleLineHeight: number;
  maxAutoGrowHeight: number;
} {
  const cs = window.getComputedStyle(promptInput);
  const fontSize = parseFloat(cs.fontSize) || 14.5;
  const parsedLineHeight = parseFloat(cs.lineHeight);
  const lineHeight = Number.isFinite(parsedLineHeight) ? parsedLineHeight : fontSize * 1.5;
  const paddingY =
    (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  const borderY =
    (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
  const singleLineHeight = Math.max(
    MIN_INPUT_HEIGHT_PX,
    Math.ceil(lineHeight + paddingY + borderY)
  );
  const maxAutoGrowHeight = Math.max(
    singleLineHeight,
    Math.ceil(lineHeight * AUTO_GROW_MAX_LINES + paddingY + borderY)
  );
  return { singleLineHeight, maxAutoGrowHeight };
}

function getMaxInputHeightPx(): number {
  return Math.min(
    MAX_MANUAL_INPUT_HEIGHT_PX,
    Math.max(140, Math.floor(window.innerHeight * 0.55))
  );
}

function clampInputHeightPx(height: number): number {
  const minH = getInputLineMetrics().singleLineHeight;
  return Math.max(minH, Math.min(Math.round(height), getMaxInputHeightPx()));
}

function saveManualInputHeight(height: number | null): void {
  manualInputHeightPx = height;
}

function resizeTextarea(): void {
  if (manualInputHeightPx !== null) {
    promptInput.style.height = `${clampInputHeightPx(manualInputHeightPx)}px`;
    return;
  }
  const { singleLineHeight, maxAutoGrowHeight } = getInputLineMetrics();
  if (promptInput.value.length === 0) {
    promptInput.style.height = `${singleLineHeight}px`;
    return;
  }
  promptInput.style.height = "auto";
  const target = Math.min(
    Math.max(singleLineHeight, promptInput.scrollHeight),
    Math.min(maxAutoGrowHeight, getMaxInputHeightPx())
  );
  promptInput.style.height = `${target}px`;
}

// コンポーザー上端ドラッグによる入力欄の高さ調整
let activeResizeDrag: { pointerId: number; startY: number; startHeight: number } | null = null;

composerResizeHandle.addEventListener("pointerdown", (e: PointerEvent) => {
  if (e.button !== 0) return;
  e.preventDefault();
  const rect = promptInput.getBoundingClientRect();
  activeResizeDrag = {
    pointerId: e.pointerId,
    startY: e.clientY,
    startHeight: rect.height || DEFAULT_INPUT_HEIGHT_PX,
  };
  composerResizeHandle.classList.add("dragging");
  document.body.classList.add("is-resizing-composer");
  try {
    composerResizeHandle.setPointerCapture(e.pointerId);
  } catch {
    // 非対応環境では window リスナーへフォールバックする
  }
});

const handleComposerPointerMove = (e: PointerEvent) => {
  if (!activeResizeDrag || e.pointerId !== activeResizeDrag.pointerId) return;
  const deltaY = activeResizeDrag.startY - e.clientY;
  manualInputHeightPx = clampInputHeightPx(activeResizeDrag.startHeight + deltaY);
  resizeTextarea();
};

const cleanupComposerResizeDrag = (pointerId?: number): void => {
  activeResizeDrag = null;
  composerResizeHandle.classList.remove("dragging");
  document.body.classList.remove("is-resizing-composer");
  saveManualInputHeight(manualInputHeightPx);
  if (pointerId === undefined) return;
  try {
    if (composerResizeHandle.hasPointerCapture(pointerId)) {
      composerResizeHandle.releasePointerCapture(pointerId);
    }
  } catch {
    // 解放済みキャプチャエラーは無視する
  }
};

const finishComposerResize = (e: PointerEvent) => {
  if (!activeResizeDrag || e.pointerId !== activeResizeDrag.pointerId) return;
  cleanupComposerResizeDrag(e.pointerId);
};

window.addEventListener("pointermove", handleComposerPointerMove);
window.addEventListener("pointerup", finishComposerResize);
window.addEventListener("pointercancel", finishComposerResize);
window.addEventListener("blur", () => {
  if (!activeResizeDrag) return;
  cleanupComposerResizeDrag();
});

composerResizeHandle.addEventListener("dblclick", () => {
  saveManualInputHeight(null);
  resizeTextarea();
});

window.addEventListener("resize", () => {
  resizeTextarea();
});

function submitPrompt(): void {
  const text = promptInput.value;
  const trimmed = text.trim();
  if (composerExecMode === "harness") {
    if (harnessPanel.isRunning()) {
      const curLoc = getUiLocale();
      harnessPanel.showNotice(
        curLoc === "vi"
          ? "Đang có lượt chạy Team AI. Hãy dừng hoặc chờ hoàn tất trước khi gửi yêu cầu mới (nội dung đã được giữ lại)."
          : curLoc === "ja"
          ? "Team AI が実行中です。停止または完了後に送信してください（入力内容は保持されています）。"
          : "Team AI is currently running. Stop it or wait before sending a new task (your prompt was kept).",
        "warn"
      );
      return;
    }
    if (!trimmed && pendingImages.length === 0 && pendingTags.length === 0) {
      harnessPanel.showNotice(t(getUiLocale(), "harnessEmptyPromptHint"), "warn");
      return;
    }
    if (trimmed && (promptHistory.length === 0 || promptHistory[promptHistory.length - 1] !== trimmed)) {
      promptHistory.push(trimmed);
      if (promptHistory.length > MAX_PROMPT_HISTORY) {
        promptHistory.shift();
      }
    }
    historyIndex = -1;
    draftPromptText = "";
    closeAutocomplete();
    timeline.querySelectorAll(".js-dismissible-notice").forEach((el) => el.remove());
    post({
      type: "orchestratorStartRun",
      prompt: trimmed,
      images: pendingImages,
      tags: pendingTags,
    });
    promptInput.value = "";
    resizeTextarea();
    pendingImages = [];
    pendingTags = [];
    renderAttachmentTray();
    return;
  }

  if (currentStatus === "starting") {
    if (!trimmed && pendingImages.length === 0 && pendingTags.length === 0) {
      return;
    }
    setChatViewMode("detail");
    pendingPromptOnReady = pendingPromptOnReady
      ? {
          text: [pendingPromptOnReady.text.trim(), text.trim()].filter(Boolean).join("\n\n"),
          images: [...pendingPromptOnReady.images, ...pendingImages],
          tags: [...pendingPromptOnReady.tags, ...pendingTags],
        }
      : {
          text,
          images: [...pendingImages],
          tags: [...pendingTags],
        };
    closeAutocomplete();
    promptInput.value = "";
    resizeTextarea();
    pendingImages = [];
    pendingTags = [];
    renderAttachmentTray();
    renderBootPendingBar();
    return;
  }

  if (currentStatus !== "ready") return;
  if (!trimmed && pendingImages.length === 0 && pendingTags.length === 0) {
    return;
  }

  setChatViewMode("detail");

  if (trimmed) {
    if (promptHistory.length === 0 || promptHistory[promptHistory.length - 1] !== trimmed) {
      promptHistory.push(trimmed);
      if (promptHistory.length > MAX_PROMPT_HISTORY) {
        promptHistory.shift();
      }
    }
  }
  historyIndex = -1;
  draftPromptText = "";

  closeAutocomplete();
  post({
    type: "sendPrompt",
    text,
    images: pendingImages,
    tags: pendingTags,
  });

  promptInput.value = "";
  resizeTextarea();
  pendingImages = [];
  pendingTags = [];
  renderAttachmentTray();
}

const QUEUE_ICON_EDIT = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.6 2.4a1.6 1.6 0 0 1 2.2 2.2L5.6 12.8l-3 .8.8-3 8.2-8.2Z"/></svg>`;
const QUEUE_ICON_TRASH = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.2h11M6 4.2V2.8h4v1.4M4.2 4.2l.6 9.1a1 1 0 0 0 1 .9h4.4a1 1 0 0 0 1-.9l.6-9.1M6.6 7v4.4M9.4 7v4.4"/></svg>`;
const QUEUE_ICON_CHEVRON = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>`;

function renderQueueTray(): void {
  if (!queueTray) return;
  if (currentQueue.length === 0) {
    editingQueueId = null;
    editingQueueDraft = "";
    queueCollapsed = false;
    queueTray.classList.add("hidden");
    queueTray.innerHTML = "";
    return;
  }

  // 編集中の項目が送信開始・削除で消えていたら編集状態を解除する
  if (editingQueueId && !currentQueue.some((q) => q.id === editingQueueId)) {
    editingQueueId = null;
    editingQueueDraft = "";
  }

  // 編集中は折りたたみ状態にしない
  if (editingQueueId && queueCollapsed) {
    queueCollapsed = false;
  }

  // 再描画前にインライン編集欄のフォーカスとカーソル位置を退避する
  const prevEditInput = editingQueueId
    ? queueTray.querySelector<HTMLTextAreaElement>(
        `[data-queue-input="${CSS.escape(editingQueueId)}"]`
      )
    : null;
  const hadEditFocus = Boolean(prevEditInput && document.activeElement === prevEditInput);
  const prevSelStart = prevEditInput?.selectionStart ?? editingQueueDraft.length;
  const prevSelEnd = prevEditInput?.selectionEnd ?? editingQueueDraft.length;

  queueTray.classList.remove("hidden");
  queueTray.classList.toggle("is-collapsed", queueCollapsed);

  const loc = getUiLocale();
  const subText = queuePaused ? t(loc, "queuePaused") : "";
  const resumeBtnHtml =
    queuePaused && !isStreaming && currentStatus === "ready"
      ? `<button type="button" class="queue-resume-btn" id="btnQueueResume">${escapeHtml(t(loc, "queueResumeBtn"))}</button>`
      : "";

  const listHtml = queueCollapsed
    ? ""
    : `
    <div class="queue-tray-list">
      ${currentQueue
        .map((item) => {
          const attachMeta: string[] = [];
          if (item.imageCount > 0) attachMeta.push(`🖼${item.imageCount}`);
          if (item.tagCount > 0) attachMeta.push(`@${item.tagCount}`);
          const metaBadge =
            attachMeta.length > 0
              ? `<span class="queue-row-meta">${escapeHtml(attachMeta.join(" · "))}</span>`
              : "";

          if (editingQueueId === item.id) {
            return `
              <div class="queue-row is-editing" data-queue-id="${escapeHtml(item.id)}">
                <textarea class="queue-edit-input" rows="2" data-queue-input="${escapeHtml(item.id)}" placeholder="...">${escapeHtml(editingQueueDraft)}</textarea>
                <div class="queue-edit-foot">
                  <span class="queue-edit-hint">${metaBadge ? `${metaBadge} · ` : ""}Enter / Shift+Enter / Esc</span>
                  <div class="queue-edit-actions">
                    <button type="button" class="queue-cancel-btn" data-queue-cancel="${escapeHtml(item.id)}">${escapeHtml(t(loc, "queueCancelBtn"))}</button>
                    <button type="button" class="queue-save-btn" data-queue-save="${escapeHtml(item.id)}">${escapeHtml(t(loc, "queueSaveBtn"))}</button>
                  </div>
                </div>
              </div>
            `;
          }

          return `
            <div class="queue-row" data-queue-id="${escapeHtml(item.id)}">
              <span class="queue-row-text" title="${escapeHtml(item.preview)}">${escapeHtml(item.preview)}</span>
              ${metaBadge}
              <div class="queue-row-actions">
                <button type="button" class="queue-icon-btn" data-queue-edit="${escapeHtml(item.id)}" title="${escapeHtml(t(loc, "queueEditTitle"))}">${QUEUE_ICON_EDIT}</button>
                <button type="button" class="queue-icon-btn danger" data-queue-remove="${escapeHtml(item.id)}" title="${escapeHtml(t(loc, "queueDeleteTitle"))}">${QUEUE_ICON_TRASH}</button>
              </div>
            </div>
          `;
        })
        .join("")}
    </div>
  `;

  queueTray.innerHTML = `
    <div class="queue-tray-header">
      <div class="queue-tray-header-left">
        <span class="queue-tray-title">${escapeHtml(t(loc, "queueTitle", { count: currentQueue.length }))}</span>
        ${subText ? `<span class="queue-tray-sub is-paused">${escapeHtml(subText)}</span>` : ""}
      </div>
      <div class="queue-tray-header-actions">
        ${resumeBtnHtml}
        <button type="button" class="queue-clear-btn" id="btnQueueClearAll">${escapeHtml(t(loc, "queueClearBtn"))}</button>
        <button type="button" class="queue-collapse-btn${queueCollapsed ? " is-collapsed" : ""}" id="btnQueueToggle" title="${escapeHtml(t(loc, "queueCollapseTitle"))}">${QUEUE_ICON_CHEVRON}</button>
      </div>
    </div>
    ${listHtml}
  `;

  const btnToggle = document.getElementById("btnQueueToggle");
  btnToggle?.addEventListener("click", () => {
    queueCollapsed = !queueCollapsed;
    renderQueueTray();
  });

  const btnResume = document.getElementById("btnQueueResume");
  btnResume?.addEventListener("click", () => {
    post({ type: "resumeQueue" });
  });

  const btnClear = document.getElementById("btnQueueClearAll");
  btnClear?.addEventListener("click", () => {
    editingQueueId = null;
    editingQueueDraft = "";
    post({ type: "clearQueue" });
  });

  queueTray.querySelectorAll<HTMLButtonElement>("[data-queue-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-queue-remove");
      if (id) {
        if (editingQueueId === id) {
          editingQueueId = null;
          editingQueueDraft = "";
        }
        post({ type: "removeQueueItem", id });
      }
    });
  });

  queueTray.querySelectorAll<HTMLButtonElement>("[data-queue-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-queue-edit");
      if (!id) return;
      const target = currentQueue.find((q) => q.id === id);
      if (!target) return;
      editingQueueId = target.id;
      editingQueueDraft = target.text;
      queueCollapsed = false;
      renderQueueTray();
      const input = queueTray.querySelector<HTMLTextAreaElement>(
        `[data-queue-input="${CSS.escape(target.id)}"]`
      );
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        input.scrollIntoView({ block: "nearest" });
      }
    });
  });

  if (editingQueueId) {
    const activeEditId = editingQueueId;
    const input = queueTray.querySelector<HTMLTextAreaElement>(
      `[data-queue-input="${CSS.escape(activeEditId)}"]`
    );
    const btnSave = queueTray.querySelector<HTMLButtonElement>(
      `[data-queue-save="${CSS.escape(activeEditId)}"]`
    );
    const btnCancel = queueTray.querySelector<HTMLButtonElement>(
      `[data-queue-cancel="${CSS.escape(activeEditId)}"]`
    );
    const editImeState: ImeGuardState = { isComposing: false, lastCompositionEndAt: 0 };

    const commitEdit = () => {
      const target = currentQueue.find((q) => q.id === activeEditId);
      if (!target) {
        editingQueueId = null;
        editingQueueDraft = "";
        renderQueueTray();
        return;
      }
      const nextText = input ? input.value : editingQueueDraft;
      if (!nextText.trim() && target.imageCount === 0 && target.tagCount === 0) {
        const loc = getUiLocale();
        appendSystemNotice(
          loc === "vi"
            ? "Tin nhắn trống nên không thể lưu (dùng biểu tượng thùng rác nếu muốn xóa)."
            : loc === "ja"
              ? "メッセージが空のため保存できません（削除する場合はゴミ箱アイコンを押してください）。"
              : "Cannot save an empty message (use the trash icon to delete it)."
        );
        input?.focus();
        return;
      }
      editingQueueId = null;
      editingQueueDraft = "";
      post({ type: "updateQueueItem", id: activeEditId, text: nextText });
      promptInput.focus();
    };

    const cancelEdit = () => {
      editingQueueId = null;
      editingQueueDraft = "";
      renderQueueTray();
      promptInput.focus();
    };

    if (input) {
      input.addEventListener("compositionstart", () => {
        editImeState.isComposing = true;
      });
      input.addEventListener("compositionend", () => {
        editImeState.isComposing = false;
        editImeState.lastCompositionEndAt = Date.now();
      });
      input.addEventListener("input", () => {
        editingQueueDraft = input.value;
      });
      input.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.preventDefault();
          cancelEdit();
          return;
        }
        if (shouldSubmitOnEnter(e, editImeState)) {
          e.preventDefault();
          commitEdit();
        }
      });
    }

    btnSave?.addEventListener("click", commitEdit);
    btnCancel?.addEventListener("click", cancelEdit);

    if (hadEditFocus && input) {
      input.focus();
      const maxLen = input.value.length;
      input.setSelectionRange(Math.min(prevSelStart, maxLen), Math.min(prevSelEnd, maxLen));
    }
  }
}

function getModelDisplayLabel(modelId: string): string {
  const found = availableModels.find((m) => m.modelId === modelId);
  return found?.displayName || found?.name || modelId || "auto";
}

function updateActiveModelIndicator(runningLabel?: string): void {
  const modelLabel = runningLabel || getModelDisplayLabel(currentModelId);
  const showSpinner =
    isStreaming ||
    latestRuntime?.phase === "starting" ||
    latestRuntime?.phase === "waiting" ||
    latestRuntime?.phase === "thinking" ||
    latestRuntime?.phase === "tooling" ||
    latestRuntime?.phase === "answering" ||
    latestRuntime?.phase === "cancelling";

  activeModelSpinner.classList.toggle("hidden", !showSpinner);
  processPhaseDot.classList.toggle("hidden", Boolean(showSpinner));

  const detail = latestRuntime
    ? getPhaseDisplayText(latestRuntime)
    : currentStatus === "starting"
    ? t(getUiLocale(), "procStatusStarting")
    : currentStatus === "error"
    ? t(getUiLocale(), "procStatusError")
    : currentStatus === "stopped"
    ? t(getUiLocale(), "procStatusStopped")
    : t(getUiLocale(), "phaseIdle");
  const tip = `Antigravity CLI · ${modelLabel} · ${detail}`;
  processStatusChip.dataset.tooltip = tip;
  processStatusChip.setAttribute("aria-label", tip);
}

function setStreamingState(streaming: boolean, runningLabel?: string): void {
  isStreaming = streaming;
  syncCliReadinessUI();
  if (streaming) {
    btnSend.classList.remove("hidden");
    btnSend.classList.add("is-queue");
    btnSend.title = t(getUiLocale(), "sendBtnTitle");
    btnStop.classList.remove("hidden");
    btnStop.title = t(getUiLocale(), "phaseCancelling");
  } else {
    btnSend.classList.remove("hidden");
    btnSend.classList.remove("is-queue");
    btnSend.title = t(getUiLocale(), "sendBtnTitle");
    btnStop.classList.toggle("hidden", !(composerExecMode === "harness" && harnessPanel.isRunning()));
    btnStop.title = t(getUiLocale(), "stopBtnTitle");
  }
  updateActiveModelIndicator(runningLabel);
  if (currentQueue.length > 0 && queuePaused) {
    renderQueueTray();
  }
  if (latestRuntime) {
    updateProcessElapsedAndButtons(latestRuntime);
  }
}

function renderBootPendingBar(): void {
  if (!bootPendingBar || !bootPendingText || !btnCancelBootPending) return;
  const loc = getUiLocale();
  if (!pendingPromptOnReady || composerExecMode === "harness") {
    bootPendingBar.classList.add("hidden");
    bootPendingText.textContent = "";
    return;
  }
  const preview = pendingPromptOnReady.text.trim().replace(/\s+/g, " ");
  const shortPreview = preview.length > 48 ? `${preview.slice(0, 48)}…` : preview;
  const attachmentCount = pendingPromptOnReady.images.length + pendingPromptOnReady.tags.length;
  const suffix = shortPreview
    ? `: "${shortPreview}"`
    : attachmentCount > 0
    ? ` (${attachmentCount})`
    : "";
  bootPendingText.textContent = `${t(loc, "bootPendingSendLabel")}${suffix}`;
  btnCancelBootPending.textContent = t(loc, "bootCancelPendingBtn");
  const sp = bootPendingBar.querySelector<HTMLElement>(".boot-spinner");
  if (sp) {
    sp.classList.toggle("hidden", currentStatus !== "starting");
  }
  bootPendingBar.classList.remove("hidden");
}

function syncCliReadinessUI(): void {
  const loc = getUiLocale();
  const isHarness = composerExecMode === "harness";
  const isStarting = currentStatus === "starting";
  const isError = currentStatus === "error";
  const isStopped = currentStatus === "stopped";
  const isReady = currentStatus === "ready";
  const lockChatControls = !isHarness && !isReady;
  const disabledTip = t(loc, "bootDisabledTooltip");

  const setBtnLocked = (el: HTMLButtonElement, locked: boolean, defaultTitle: string) => {
    el.disabled = locked;
    el.classList.toggle("is-cli-loading", locked);
    if (locked) {
      el.title = disabledTip;
    } else if (defaultTitle) {
      el.title = defaultTitle;
    }
  };

  setBtnLocked(btnNewChat, lockChatControls, t(loc, "btnNewChatTitle"));
  setBtnLocked(modelPickerBtn, lockChatControls, t(loc, "modelPickerTitle"));
  setBtnLocked(modePickerBtn, lockChatControls, t(loc, "modePickerTitle"));

  if (lockChatControls) {
    closeModelMenu();
    closeModeMenu();
  }

  composerCard?.classList.toggle("is-cli-booting", !isHarness && isStarting);
  if (!isHarness) {
    promptInput.placeholder = isStarting
      ? t(loc, "bootComposerPlaceholder")
      : t(loc, "composerPlaceholder");
  }
  btnSend.disabled = isHarness ? harnessPanel.isRunning() : !(isReady || isStarting);

  // Update central boot card inside #emptyState
  if (emptyReadyView && emptyBootView) {
    const showBootCard = !isReady;
    emptyReadyView.classList.toggle("hidden", showBootCard);
    emptyBootView.classList.toggle("hidden", !showBootCard);
    emptyBootView.classList.toggle("is-error", isError || isStopped);
    if (bootCardSpinner) {
      bootCardSpinner.classList.toggle("hidden", !isStarting);
    }
    if (bootCardProgress) {
      bootCardProgress.classList.toggle("hidden", !isStarting);
    }
    if (bootCardTitle) {
      bootCardTitle.textContent = isStarting
        ? t(loc, "bootCardTitle")
        : t(loc, "bootCardErrorTitle");
    }
    if (bootCardStep) {
      bootCardStep.textContent = isStarting
        ? lastStatusMessage || t(loc, "bootStep1")
        : lastStatusMessage || t(loc, isError ? "phaseError" : "phaseStopped");
    }
    if (bootCardHint) {
      bootCardHint.textContent = t(loc, "bootCardTeamHint");
    }
    if (btnBootSwitchTeam) {
      btnBootSwitchTeam.textContent = t(loc, "bootSwitchTeamBtn");
    }
    if (btnBootRetry) {
      btnBootRetry.textContent = t(loc, "bootRetryBtn");
      btnBootRetry.classList.toggle("hidden", isStarting && !isBootSlow);
    }
  }

  // Update top status banner with spinner, progress bar, and optional retry action
  if (isReady) {
    statusBanner.className = "status-banner hidden";
    statusBanner.textContent = "";
  } else {
    statusBanner.className = `status-banner ${
      isStarting ? "is-starting" : isError ? "error" : "is-stopped"
    }`;
    statusBanner.textContent = "";
    const row = document.createElement("div");
    row.className = "status-banner-row";

    if (isStarting) {
      const sp = document.createElement("span");
      sp.className = "boot-spinner is-sm";
      sp.setAttribute("aria-hidden", "true");
      row.appendChild(sp);
    }

    const txt = document.createElement("span");
    txt.className = "status-banner-text";
    txt.textContent = isStarting
      ? lastStatusMessage || t(loc, "phaseStarting")
      : lastStatusMessage || t(loc, isError ? "phaseError" : "phaseStopped");
    row.appendChild(txt);

    if (isError || isStopped || (isStarting && isBootSlow)) {
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "mini-btn status-banner-btn";
      retryBtn.textContent = t(loc, "bootRetryBtn");
      retryBtn.addEventListener("click", () => {
        post({ type: "restartCli" });
      });
      row.appendChild(retryBtn);
    }

    statusBanner.appendChild(row);

    if (isStarting) {
      const track = document.createElement("div");
      track.className = "status-banner-progress";
      const bar = document.createElement("span");
      bar.className = "boot-progress-bar";
      track.appendChild(bar);
      statusBanner.appendChild(track);
    }
  }

  renderBootPendingBar();
}

btnBootSwitchTeam?.addEventListener("click", () => {
  closeAllOverlays();
  if (composerExecMode !== "harness") {
    composerExecMode = "harness";
    syncComposerExecModeUI();
  }
  promptInput.focus();
});

btnBootRetry?.addEventListener("click", () => {
  post({ type: "restartCli" });
});

btnCancelBootPending?.addEventListener("click", () => {
  if (!pendingPromptOnReady) return;
  promptInput.value = pendingPromptOnReady.text;
  pendingImages = [...pendingPromptOnReady.images];
  pendingTags = [...pendingPromptOnReady.tags];
  pendingPromptOnReady = null;
  renderAttachmentTray();
  resizeTextarea();
  renderBootPendingBar();
  promptInput.focus();
});

function updateConnectionStatus(status: ConnectionStatus, message?: string): void {
  currentStatus = status;
  lastStatusMessage = message || "";

  if (status === "starting") {
    if (bootSlowTimerId === null) {
      isBootSlow = false;
      bootSlowTimerId = window.setTimeout(() => {
        bootSlowTimerId = null;
        if (currentStatus === "starting") {
          isBootSlow = true;
          syncCliReadinessUI();
        }
      }, 12000);
    }
  } else {
    if (bootSlowTimerId !== null) {
      clearTimeout(bootSlowTimerId);
      bootSlowTimerId = null;
    }
    isBootSlow = false;
  }

  if (!latestRuntime) {
    processPhaseDot.className = `process-phase-dot ${
      status === "ready" ? "ready" : status === "starting" ? "warn" : status === "error" ? "error" : "stopped"
    }`;
    processPhaseText.textContent =
      status === "ready"
        ? t(getUiLocale(), "phaseChipIdle")
        : status === "starting"
        ? t(getUiLocale(), "phaseChipStarting")
        : status === "error"
        ? t(getUiLocale(), "phaseChipError")
        : t(getUiLocale(), "phaseChipStopped");
  }
  updateActiveModelIndicator();

  if (status === "stopped" || status === "error") {
    clearPermissionQueue();
  }
  if ((status === "stopped" || status === "error") && isStreaming) {
    finishAssistantTurn("error", message || t(getUiLocale(), "phaseStopped"));
  }
  if (currentQueue.length > 0 && queuePaused) {
    renderQueueTray();
  }

  syncCliReadinessUI();

  if (status === "ready" && pendingPromptOnReady) {
    const queued = pendingPromptOnReady;
    pendingPromptOnReady = null;
    renderBootPendingBar();
    const trimmed = queued.text.trim();
    if (trimmed) {
      if (promptHistory.length === 0 || promptHistory[promptHistory.length - 1] !== trimmed) {
        promptHistory.push(trimmed);
        if (promptHistory.length > MAX_PROMPT_HISTORY) {
          promptHistory.shift();
        }
      }
    }
    historyIndex = -1;
    draftPromptText = "";
    post({
      type: "sendPrompt",
      text: queued.text,
      images: queued.images,
      tags: queued.tags,
    });
  }
}

// オートコンプリート (@ ファイル/フォルダ, / スラッシュコマンド)
function detectAutocompleteTrigger(): void {
  const cursor = promptInput.selectionStart ?? promptInput.value.length;
  const before = promptInput.value.slice(0, cursor);

  if (before.startsWith("/") && !before.includes(" ") && !before.includes("\n")) {
    const query = before.slice(1).toLowerCase();
    const matched = slashCommands.filter((c) =>
      c.name.toLowerCase().startsWith(query)
    );
    acState = {
      mode: "slash",
      triggerStart: 0,
      selectedIndex: 0,
      items: matched.map((command) => ({ type: "command", command })),
    };
    renderAutocompletePopup();
    return;
  }

  const atMatch = before.match(/(^|[\s\n])@([^\s@]*)$/);
  if (atMatch) {
    const query = atMatch[2];
    const triggerStart = before.length - query.length - 1;
    const reqId = `ws-${++searchReqCounter}`;
    latestSearchReqId = reqId;

    acState.mode = "at";
    acState.triggerStart = triggerStart;
    acState.selectedIndex = 0;

    post({ type: "searchWorkspace", requestId: reqId, query });
    return;
  }

  closeAutocomplete();
}

function closeAutocomplete(): void {
  acState = { mode: null, triggerStart: -1, selectedIndex: 0, items: [] };
  autocompletePopup.classList.add("hidden");
  autocompletePopup.innerHTML = "";
}

function renderAutocompletePopup(): void {
  if (!acState.mode || acState.items.length === 0) {
    autocompletePopup.classList.add("hidden");
    autocompletePopup.innerHTML = "";
    return;
  }

  autocompletePopup.innerHTML = acState.items
    .map((entry, idx) => {
      const selectedClass = idx === acState.selectedIndex ? "selected" : "";
      if (entry.type === "command") {
        return `<button type="button" class="ac-item ${selectedClass}" data-idx="${idx}">
          <span class="ac-main"><span>/</span><span class="ac-name">${escapeHtml(entry.command.name)}</span></span>
          <span class="ac-sub">${escapeHtml(entry.command.description || "")}</span>
        </button>`;
      }
      const icon = entry.item.kind === "folder" ? "📁" : "📄";
      return `<button type="button" class="ac-item ${selectedClass}" data-idx="${idx}">
        <span class="ac-main"><span>${icon}</span><span class="ac-name">${escapeHtml(entry.item.name)}</span></span>
        <span class="ac-sub">${escapeHtml(entry.item.relativePath)}</span>
      </button>`;
    })
    .join("");

  autocompletePopup.classList.remove("hidden");

  autocompletePopup.querySelectorAll<HTMLButtonElement>(".ac-item").forEach((btn) => {
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      applyAutocompleteSelection(Number(btn.dataset.idx));
    });
  });
}

function applyAutocompleteSelection(index: number): void {
  const chosen = acState.items[index];
  if (!chosen) return;

  const cursor = promptInput.selectionStart ?? promptInput.value.length;
  const before = promptInput.value.slice(0, acState.triggerStart);
  const after = promptInput.value.slice(cursor);

  if (chosen.type === "command") {
    promptInput.value = `/${chosen.command.name} ${after}`;
    const pos = chosen.command.name.length + 2;
    promptInput.setSelectionRange(pos, pos);
  } else {
    const item = chosen.item;
    addContextTag({
      id: `${item.kind}:${item.absolutePath}`,
      kind: item.kind,
      label: item.relativePath,
      relativePath: item.relativePath,
      absolutePath: item.absolutePath,
    });
    // 入力中の `@検索語` を除去してトレイのタグピルへ集約する
    promptInput.value = `${before}${after}`;
    promptInput.setSelectionRange(before.length, before.length);
  }

  resizeTextarea();
  closeAutocomplete();
  promptInput.focus();
}

function formatBytesBrief(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => {
      const loc = getUiLocale();
      reject(
        new Error(
          loc === "vi"
            ? `Không đọc được file '${file.name}'.`
            : loc === "ja"
            ? `ファイル '${file.name}' を読み込めませんでした。`
            : `Failed to read file '${file.name}'.`
        )
      );
    };
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      const idx = dataUrl.indexOf(",");
      resolve(idx >= 0 ? dataUrl.slice(idx + 1) : "");
    };
    reader.readAsDataURL(file);
  });
}

async function addFileAttachments(files: File[]): Promise<void> {
  const imageFiles: File[] = [];

  for (const file of files) {
    const kind = classifyAttachmentKind(file.name, file.type);
    if (kind === "image") {
      imageFiles.push(file);
      continue;
    }

    const localPath = (file as File & { path?: string }).path?.trim() || file.name;
    const idSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    if (kind === "pdf") {
      if (file.size > MAX_EMBEDDED_PDF_BYTES) {
        const loc = getUiLocale();
        showActiveTabNotice(
          loc === "vi"
            ? `PDF '${file.name}' vượt giới hạn 15MB nên không thể đính kèm.`
            : loc === "ja"
            ? `PDF '${file.name}' は上限 (15MB) を超えているため添付できません。`
            : `PDF '${file.name}' exceeds the 15MB limit and cannot be attached.`
        );
        continue;
      }
      try {
        const blob = await readFileAsBase64(file);
        addContextTag({
          id: `emb:${file.name}:${file.size}:${idSuffix}`,
          kind: "embedded",
          label: file.name || "document.pdf",
          relativePath: localPath || "document.pdf",
          absolutePath: localPath || "document.pdf",
          mimeType: "application/pdf",
          blob,
          sizeBytes: file.size,
        });
      } catch (err) {
        const loc = getUiLocale();
        showActiveTabNotice(
          err instanceof Error
            ? err.message
            : loc === "vi"
              ? `Không đọc được PDF '${file.name}'.`
              : loc === "ja"
                ? `PDF '${file.name}' を読み込めませんでした。`
                : `Failed to read PDF '${file.name}'.`
        );
      }
      continue;
    }

    if (kind === "text") {
      if (file.size > MAX_EMBEDDED_TEXT_BYTES) {
        const loc = getUiLocale();
        showActiveTabNotice(
          loc === "vi"
            ? `File văn bản '${file.name}' vượt giới hạn 1MB nên không thể đính kèm.`
            : loc === "ja"
              ? `テキストファイル '${file.name}' は上限 (1MB) を超えているため添付できません。`
              : `Text file '${file.name}' exceeds the 1MB limit and cannot be attached.`
        );
        continue;
      }
      try {
        const headBytes = new Uint8Array(await file.slice(0, 8192).arrayBuffer());
        if (hasBinaryNullBytes(headBytes)) {
          const loc = getUiLocale();
          showActiveTabNotice(
            loc === "vi"
              ? `File '${file.name}' là file nhị phân nên không hỗ trợ đính kèm trực tiếp.`
              : loc === "ja"
                ? `ファイル '${file.name}' はバイナリ形式のため直接添付に対応していません。`
                : `File '${file.name}' is binary and cannot be attached directly.`
          );
          continue;
        }
        const content = await file.text();
        addContextTag({
          id: `emb:${file.name}:${file.size}:${idSuffix}`,
          kind: "embedded",
          label: file.name || "file.txt",
          relativePath: localPath || "file.txt",
          absolutePath: localPath || "file.txt",
          mimeType: guessMimeByPathOrType(file.name, file.type),
          content,
          sizeBytes: file.size,
        });
      } catch (err) {
        const loc = getUiLocale();
        showActiveTabNotice(
          err instanceof Error
            ? err.message
            : loc === "vi"
              ? `Không đọc được file '${file.name}'.`
              : loc === "ja"
                ? `ファイル '${file.name}' を読み込めませんでした。`
                : `Failed to read file '${file.name}'.`
        );
      }
      continue;
    }

    {
      const loc = getUiLocale();
      showActiveTabNotice(
        loc === "vi"
          ? `File '${file.name}' không thuộc định dạng hỗ trợ đính kèm trực tiếp (ảnh, PDF, văn bản).`
          : loc === "ja"
            ? `ファイル '${file.name}' は直接添付（画像・PDF・テキスト）に対応していない形式です。`
            : `File '${file.name}' is not supported for direct attachment (images, PDF, text).`
      );
    }
  }

  if (imageFiles.length > 0) {
    await addImageFiles(imageFiles);
  }
}

// 画像読み込み＆大容量スクリーンショットの自動縮小
async function addImageFiles(files: File[]): Promise<void> {
  const maxBytes = maxImageSizeMB * 1024 * 1024;
  for (const file of files) {
    try {
      const processed = await readAndOptimizeImage(file, maxBytes);
      pendingImages.push(processed);
    } catch (err) {
      const loc = getUiLocale();
      showActiveTabNotice(
        err instanceof Error
          ? err.message
          : loc === "vi"
          ? "Không đọc được file ảnh."
          : loc === "ja"
          ? "画像ファイルを読み込めませんでした。"
          : "Failed to read image file."
      );
    }
  }
  renderAttachmentTray();
}

function readAndOptimizeImage(
  file: File,
  maxBytes: number
): Promise<ImageAttachmentInput> {
  return new Promise((resolve, reject) => {
    const loc = getUiLocale();
    const reader = new FileReader();
    reader.onerror = () =>
      reject(
        new Error(
          loc === "vi"
            ? `Không đọc được ảnh '${file.name}'.`
            : loc === "ja"
            ? `画像 ${file.name} を読み込めませんでした。`
            : `Failed to read image '${file.name}'.`
        )
      );
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      const base64Part = dataUrl.split(",")[1] || "";
      const approxBytes = Math.floor((base64Part.length * 3) / 4);

      if (approxBytes <= maxBytes) {
        resolve({
          id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: file.name || "pasted-image.png",
          mimeType: guessMimeByPathOrType(file.name || "pasted-image.png", file.type),
          data: base64Part,
          sizeBytes: approxBytes,
        });
        return;
      }

      // 上限超過時は Canvas でリサイズ・JPEG 圧縮する
      const img = new Image();
      img.onerror = () =>
        reject(
          new Error(
            loc === "vi"
              ? `Ảnh '${file.name}' vượt giới hạn ${maxImageSizeMB}MB.`
              : loc === "ja"
              ? `画像 ${file.name} は上限 ${maxImageSizeMB}MB を超えています。`
              : `Image '${file.name}' exceeds the ${maxImageSizeMB}MB limit.`
          )
        );
      img.onload = () => {
        const maxDim = 1920;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(
            new Error(
              loc === "vi"
                ? "Không khởi tạo được Canvas để nén ảnh."
                : loc === "ja"
                ? "画像圧縮用の Canvas を初期化できませんでした。"
                : "Failed to initialize Canvas for image compression."
            )
          );
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const compressedUrl = canvas.toDataURL("image/jpeg", 0.85);
        const compressedBase64 = compressedUrl.split(",")[1] || "";
        const compressedBytes = Math.floor((compressedBase64.length * 3) / 4);
        if (compressedBytes > maxBytes) {
          reject(
            new Error(
              loc === "vi"
                ? `Ảnh '${file.name}' sau khi nén vẫn vượt ${maxImageSizeMB}MB.`
                : loc === "ja"
                ? `画像 ${file.name} は圧縮後も上限 ${maxImageSizeMB}MB を超えています。`
                : `Image '${file.name}' still exceeds ${maxImageSizeMB}MB after compression.`
            )
          );
          return;
        }
        resolve({
          id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: file.name || "pasted-image.jpg",
          mimeType: "image/jpeg",
          data: compressedBase64,
          sizeBytes: compressedBytes,
        });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

function addContextTag(tag: ContextTag): void {
  if (pendingTags.some((t) => t.id === tag.id)) return;
  if (
    tag.kind === "embedded" &&
    /^([a-zA-Z]:[\\/]|\/)/.test(tag.absolutePath)
  ) {
    const existingIdx = pendingTags.findIndex(
      (t) => t.kind === "embedded" && t.absolutePath === tag.absolutePath
    );
    if (existingIdx >= 0) {
      pendingTags[existingIdx] = tag;
      renderAttachmentTray();
      return;
    }
  }
  pendingTags.push(tag);
  renderAttachmentTray();
}

function getTagDisplayIcon(tag: ContextTag): string {
  if (tag.kind === "folder") return "📁";
  if (tag.kind === "selection") return "✂";
  if (tag.mimeType === "application/pdf") return "📕";
  return "📄";
}

function renderAttachmentTray(): void {
  if (pendingImages.length === 0 && pendingTags.length === 0) {
    attachmentTray.classList.add("hidden");
    attachmentTray.innerHTML = "";
    return;
  }

  attachmentTray.innerHTML = "";
  attachmentTray.classList.remove("hidden");

  for (const img of pendingImages) {
    const wrap = document.createElement("div");
    wrap.className = "tray-thumb-wrap";
    const imageEl = document.createElement("img");
    imageEl.className = "tray-thumb";
    imageEl.src = `data:${img.mimeType};base64,${img.data}`;
    imageEl.title = img.name;
    imageEl.addEventListener("click", () => openLightbox(imageEl.src));

    const rm = document.createElement("button");
    rm.className = "tray-remove";
    rm.type = "button";
    rm.textContent = "×";
    rm.addEventListener("click", () => {
      pendingImages = pendingImages.filter((i) => i.id !== img.id);
      renderAttachmentTray();
    });

    wrap.append(imageEl, rm);
    attachmentTray.appendChild(wrap);
  }

  for (const tag of pendingTags) {
    const pill = document.createElement("span");
    pill.className = "tray-pill";
    const icon = getTagDisplayIcon(tag);
    const sizeNote = tag.kind === "embedded" ? formatBytesBrief(tag.sizeBytes) : "";
    const label = document.createElement("span");
    label.className = "tray-pill-label";
    label.textContent = sizeNote
      ? `${icon} ${tag.label} (${sizeNote})`
      : `${icon} ${tag.label}`;
    label.title =
      tag.kind === "embedded"
        ? `${getUiLocale() === "vi" ? "Đính kèm trực tiếp" : getUiLocale() === "ja" ? "直接添付" : "Attached"}: ${tag.relativePath}${sizeNote ? ` (${sizeNote})` : ""}`
        : tag.relativePath;

    const rm = document.createElement("button");
    rm.className = "tray-remove";
    rm.type = "button";
    rm.textContent = "×";
    rm.addEventListener("click", () => {
      pendingTags = pendingTags.filter((t) => t.id !== tag.id);
      renderAttachmentTray();
    });

    pill.append(label, rm);
    attachmentTray.appendChild(pill);
  }
}

function openLightbox(src: string): void {
  lightboxImg.src = src;
  imageLightbox.classList.remove("hidden");
}

// タイムライン描画
function clearTimeline(): void {
  cancelScheduledRender(activeTurn);
  for (const child of Array.from(timeline.children)) {
    if (child.id !== "harnessTimelineCard") {
      child.remove();
    }
  }
  if (!timeline.contains(emptyState)) {
    timeline.prepend(emptyState);
  }
  emptyState.classList.remove("hidden");
  activeTurn = null;
  turnCounter = 0;
  clearPermissionQueue();
  setStreamingState(false);
  if (composerExecMode === "harness" && !timeline.querySelector("#harnessTimelineCard")) {
    harnessPanel.rerender();
  }
}

/** タイムラインの DOM ノードと Base64 画像が無限に蓄積しないよう上限件数でトリミングする */
function pruneTimelineIfNeeded(): void {
  const messageCards = Array.from(timeline.children).filter(
    (el) =>
      el.classList.contains("msg-user") ||
      el.classList.contains("msg-assistant") ||
      el.classList.contains("turn-error")
  );
  if (messageCards.length <= MAX_TIMELINE_MESSAGES) {
    return;
  }

  const removeCount = messageCards.length - MAX_TIMELINE_MESSAGES;
  let actualRemoved = 0;
  for (let i = 0; i < removeCount; i++) {
    const target = messageCards[i];
    if (activeTurn && target === activeTurn.root) break;
    const prev = target.previousElementSibling;
    if (prev && prev.classList.contains("turn-divider")) {
      prev.remove();
    }
    target.remove();
    actualRemoved++;
  }
  if (actualRemoved === 0) {
    return;
  }

  // 先頭に残った不要な区切り線を整理する
  let firstMsg = timeline.firstElementChild;
  while (
    firstMsg &&
    (firstMsg === emptyState || firstMsg.classList.contains("timeline-trim-notice"))
  ) {
    firstMsg = firstMsg.nextElementSibling;
  }
  while (firstMsg && firstMsg.classList.contains("turn-divider")) {
    const next = firstMsg.nextElementSibling;
    firstMsg.remove();
    firstMsg = next;
  }

  let notice = timeline.querySelector<HTMLElement>(".timeline-trim-notice");
  if (!notice) {
    notice = document.createElement("div");
    notice.className = "timeline-trim-notice";
    timeline.insertBefore(notice, timeline.firstChild);
  }
  const prevTrimmed = Number(notice.dataset.trimmedCount || "0");
  const totalTrimmed = prevTrimmed + actualRemoved;
  notice.dataset.trimmedCount = String(totalTrimmed);
  const loc = getUiLocale();
  notice.textContent =
    loc === "vi"
      ? `Đã ẩn ${totalTrimmed} mục cũ để tiết kiệm bộ nhớ (tạo chat mới để làm mới)`
      : loc === "ja"
        ? `メモリ節約のため過去の履歴 ${totalTrimmed} 件を非表示にしました（新しいチャットで初期化できます）`
        : `Hid ${totalTrimmed} earlier item(s) to save memory (start a new chat to reset)`;
}

function appendUserEcho(
  text: string,
  images: ImageAttachmentInput[],
  tags: ContextTag[],
  checkpointId?: string
): void {
  emptyState.classList.add("hidden");

  const hasPreviousMessage = Boolean(
    timeline.querySelector(".msg-user, .msg-assistant, .turn-error")
  );
  turnCounter++;
  if (hasPreviousMessage) {
    const divider = document.createElement("div");
    divider.className = "turn-divider";
    divider.setAttribute("role", "separator");
    const label = document.createElement("span");
    label.className = "turn-divider-label";
    label.textContent =
      getUiLocale() === "vi"
        ? `Lượt ${turnCounter}`
        : getUiLocale() === "ja"
          ? `ターン ${turnCounter}`
          : `Turn ${turnCounter}`;
    divider.appendChild(label);
    timeline.appendChild(divider);
  }

  const card = document.createElement("div");
  card.className = "msg-user";
  if (checkpointId) {
    card.dataset.checkpointId = checkpointId;
    const revBtn = document.createElement("button");
    revBtn.type = "button";
    revBtn.className = "msg-revert-btn";
    revBtn.textContent = t(getUiLocale(), "revertBtn");
    revBtn.title = t(getUiLocale(), "revertConfirmTitle");
    revBtn.addEventListener("click", () => {
      openRevertConfirmDock(checkpointId);
    });
    card.appendChild(revBtn);
  }

  if (tags.length > 0) {
    const tagsEl = document.createElement("div");
    tagsEl.className = "msg-tags";
    for (const tag of tags) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "context-chip";
      const icon = getTagDisplayIcon(tag);
      chip.textContent = `${icon} ${tag.label}`;
      chip.title = tag.relativePath;
      if (tag.kind !== "embedded" || tag.absolutePath !== tag.label) {
        chip.addEventListener("click", () => {
          post({ type: "openFile", path: tag.absolutePath, line: tag.startLine });
        });
      }
      tagsEl.appendChild(chip);
    }
    card.appendChild(tagsEl);
  }

  if (images.length > 0) {
    const imgsEl = document.createElement("div");
    imgsEl.className = "msg-images";
    for (const img of images) {
      const el = document.createElement("img");
      el.className = "msg-thumb";
      el.src = `data:${img.mimeType};base64,${img.data}`;
      el.alt = img.name;
      el.addEventListener("click", () => openLightbox(el.src));
      imgsEl.appendChild(el);
    }
    card.appendChild(imgsEl);
  }

  if (text.trim()) {
    const textEl = document.createElement("div");
    textEl.className = "msg-user-text";
    textEl.textContent = text;
    card.appendChild(textEl);
  }

  timeline.appendChild(card);
  pruneTimelineIfNeeded();
  autoScroll = true;
  scrollToBottomIfNeeded();
}

function createThoughtCard(): {
  details: HTMLDetailsElement;
  spinnerEl: HTMLElement;
  summaryTextEl: HTMLElement;
  hintEl: HTMLElement;
  body: HTMLElement;
} {
  const details = document.createElement("details");
  details.className = "thought-card";
  // 思考内容はデフォルトで非表示（open 属性を付与しない）

  const summary = document.createElement("summary");
  const summaryLeft = document.createElement("span");
  summaryLeft.className = "thought-summary-left";

  const spinnerEl = document.createElement("span");
  spinnerEl.className = "active-model-spinner";

  const summaryTextEl = document.createElement("span");
  summaryTextEl.textContent = t(getUiLocale(), "phaseThinking");

  summaryLeft.append(spinnerEl, summaryTextEl);

  const hintEl = document.createElement("span");
  hintEl.className = "thought-summary-hint";
  hintEl.textContent = getUiLocale() === "vi" ? "Mở" : getUiLocale() === "ja" ? "表示" : "Show";

  summary.append(summaryLeft, hintEl);

  const body = document.createElement("div");
  body.className = "thought-body";

  details.append(summary, body);
  return { details, spinnerEl, summaryTextEl, hintEl, body };
}

function syncThoughtBodyIfOpen(turn: ActiveTurnNodes): void {
  if (!turn.thoughtDetails || !turn.thoughtBody) return;
  if (!turn.thoughtDetails.open) return;

  if (turn.thoughtDirty || !turn.thoughtBody.textContent) {
    const loc = getUiLocale();
    turn.thoughtBody.textContent =
      turn.thoughtBuffer ||
      (loc === "vi"
        ? "(Chưa có nội dung suy luận)"
        : loc === "ja"
        ? "（思考テキストはまだ出力されていません）"
        : "(No thought text yet)");
    turn.thoughtDirty = false;
    // ターン完了済みかつ DOM へ反映済みであれば文字列バッファの二重保持を解放する
    if (turn.finished) {
      turn.thoughtBuffer = "";
    }
  }
}

function updateThoughtSummary(turn: ActiveTurnNodes, isDone: boolean): void {
  if (!turn.thoughtSummaryTextEl || !turn.thoughtSpinnerEl) return;
  const elapsedSec = ((Date.now() - turn.startedAt) / 1000).toFixed(1);
  const loc = getUiLocale();
  const elapsedLabel = t(loc, "elapsedUnit", { sec: elapsedSec });
  const charUnit = loc === "vi" ? "ký tự" : loc === "ja" ? "文字" : "chars";
  if (isDone) {
    turn.thoughtSpinnerEl.classList.add("hidden");
    turn.thoughtSummaryTextEl.textContent = `💭 ${t(loc, "thoughtTitle")} (${elapsedLabel} · ${formatNum(turn.thoughtCharsTotal)} ${charUnit})`;
  } else {
    turn.thoughtSpinnerEl.classList.remove("hidden");
    const countPart =
      turn.thoughtCharsTotal > 0 ? ` · ${formatNum(turn.thoughtCharsTotal)} ${charUnit}` : "";
    turn.thoughtSummaryTextEl.textContent = `${t(loc, "phaseThinking")} (${elapsedLabel}${countPart})`;
  }
}

function startAssistantTurn(modelId?: string, modelLabel?: string): void {
  emptyState.classList.add("hidden");
  cancelScheduledRender(activeTurn);
  const reqId = modelId || currentModelId;
  const reqLabel = modelLabel || getModelDisplayLabel(reqId);
  setStreamingState(true, reqLabel);

  const root = document.createElement("div");
  root.className = "msg-assistant";

  const headerEl = document.createElement("div");
  headerEl.className = "assistant-header";

  const modelBadgeEl = document.createElement("span");
  modelBadgeEl.className = "assistant-model-badge";
  const runningTxt =
    getUiLocale() === "vi" ? "Đang xử lý" : getUiLocale() === "ja" ? "実行中" : "Running";
  modelBadgeEl.innerHTML = `<span class="active-model-spinner"></span><span>✦ ${escapeHtml(reqLabel)} · ${runningTxt}</span>`;

  const turnTokensEl = document.createElement("span");
  turnTokensEl.className = "assistant-turn-tokens";

  headerEl.append(modelBadgeEl, turnTokensEl);

  const thought = createThoughtCard();
  const toolsWrap = document.createElement("div");
  toolsWrap.className = "tools-wrap hidden";

  const toolHistoryDetails = document.createElement("details");
  toolHistoryDetails.className = "tool-history-details hidden";
  const toolHistorySummary = document.createElement("summary");
  toolHistorySummary.className = "tool-history-summary";
  const toolHistorySummaryTextEl = document.createElement("span");
  toolHistorySummaryTextEl.className = "tool-history-summary-text";
  const toolHistoryHintEl = document.createElement("span");
  toolHistoryHintEl.className = "tool-history-hint";
  toolHistoryHintEl.textContent = getUiLocale() === "vi" ? "Mở" : getUiLocale() === "ja" ? "表示" : "Show";
  toolHistorySummary.append(toolHistorySummaryTextEl, toolHistoryHintEl);

  const toolHistoryList = document.createElement("div");
  toolHistoryList.className = "tool-history-list";
  toolHistoryDetails.append(toolHistorySummary, toolHistoryList);

  toolHistoryDetails.addEventListener("toggle", () => {
    const loc = getUiLocale();
    toolHistoryHintEl.textContent = toolHistoryDetails.open
      ? loc === "vi" ? "Đóng" : loc === "ja" ? "閉じる" : "Hide"
      : loc === "vi" ? "Mở" : loc === "ja" ? "表示" : "Show";
  });

  const toolCurrentWrap = document.createElement("div");
  toolCurrentWrap.className = "tool-current-wrap hidden";

  toolsWrap.append(toolHistoryDetails, toolCurrentWrap);

  const answerEl = document.createElement("div");
  answerEl.className = "assistant-markdown";
  const typingEl = document.createElement("div");
  typingEl.className = "typing-indicator";
  typingEl.textContent = t(getUiLocale(), "phaseWaiting");

  root.append(headerEl, thought.details, toolsWrap, answerEl, typingEl);
  timeline.appendChild(root);

  const turn: ActiveTurnNodes = {
    root,
    startedAt: Date.now(),
    finished: false,
    requestedModelId: reqId,
    requestedModelLabel: reqLabel,
    modelBadgeEl,
    turnTokensEl,
    thoughtDetails: thought.details,
    thoughtSummaryTextEl: thought.summaryTextEl,
    thoughtSpinnerEl: thought.spinnerEl,
    thoughtHintEl: thought.hintEl,
    thoughtBody: thought.body,
    thoughtBuffer: "",
    thoughtCharsTotal: 0,
    thoughtTruncated: false,
    thoughtDirty: false,
    toolsWrap,
    toolHistoryDetails,
    toolHistorySummaryTextEl,
    toolHistoryList,
    toolCurrentWrap,
    toolNodes: new Map(),
    toolOrder: [],
    toolStatuses: new Map(),
    planCard: null,
    answerEl,
    answerBuffer: "",
    renderRafId: null,
    renderTimerId: null,
    lastRenderAt: 0,
    typingEl,
  };

  thought.details.addEventListener("toggle", () => {
    const loc = getUiLocale();
    if (thought.details.open) {
      thought.hintEl.textContent = loc === "vi" ? "Đóng" : loc === "ja" ? "閉じる" : "Hide";
      syncThoughtBodyIfOpen(turn);
    } else {
      thought.hintEl.textContent = loc === "vi" ? "Mở" : loc === "ja" ? "表示" : "Show";
    }
  });

  activeTurn = turn;
  pruneTimelineIfNeeded();
  scrollToBottomIfNeeded();
}

function appendThoughtChunk(text: string): void {
  if (!activeTurn) startAssistantTurn();
  const turn = activeTurn!;
  turn.thoughtDetails?.classList.remove("hidden");
  turn.thoughtCharsTotal += text.length;
  turn.thoughtBuffer += text;

  // 思考ログが肥大化した場合は先頭をまとめて省略してメモリと再結合コストを抑える
  if (turn.thoughtBuffer.length > MAX_THOUGHT_CHARS) {
    const prefix = getThoughtTruncationPrefix();
    const keepLen = Math.max(
      1000,
      Math.floor(MAX_THOUGHT_CHARS * 0.85) - prefix.length
    );
    turn.thoughtBuffer =
      prefix + turn.thoughtBuffer.slice(-keepLen);
    turn.thoughtTruncated = true;
  }

  turn.thoughtDirty = true;
  updateThoughtSummary(turn, false);
  // ユーザーが展開しているときのみ DOM を更新する
  syncThoughtBodyIfOpen(turn);
  scrollToBottomIfNeeded();
}

function cancelScheduledRender(turn: ActiveTurnNodes | null): void {
  if (!turn) return;
  if (turn.renderRafId !== null) {
    cancelAnimationFrame(turn.renderRafId);
    turn.renderRafId = null;
  }
  if (turn.renderTimerId !== null) {
    clearTimeout(turn.renderTimerId);
    turn.renderTimerId = null;
  }
}

function flushAnswerRender(turn: ActiveTurnNodes): void {
  cancelScheduledRender(turn);
  if (!turn.answerBuffer) return;
  turn.answerEl.innerHTML = renderMarkdown(turn.answerBuffer, t(getUiLocale(), "copyBtn"));
  bindCodeCopyButtons(turn.answerEl);
  turn.lastRenderAt = Date.now();
  scrollToBottomIfNeeded();
}

function scheduleAnswerRender(turn: ActiveTurnNodes): void {
  if (turn.renderRafId !== null || turn.renderTimerId !== null) {
    return;
  }
  const elapsed = Date.now() - turn.lastRenderAt;
  const runInRaf = () => {
    turn.renderTimerId = null;
    turn.renderRafId = requestAnimationFrame(() => {
      turn.renderRafId = null;
      flushAnswerRender(turn);
    });
  };

  if (elapsed >= STREAM_RENDER_INTERVAL_MS) {
    runInRaf();
  } else {
    turn.renderTimerId = window.setTimeout(
      runInRaf,
      STREAM_RENDER_INTERVAL_MS - elapsed
    );
  }
}

function appendMessageChunk(text: string): void {
  if (!activeTurn) startAssistantTurn();
  const turn = activeTurn!;

  // 本文が出力され始めたら思考中インジケーターを切り替える
  if (!turn.answerBuffer) {
    turn.typingEl.textContent = t(getUiLocale(), "phaseAnswering");
    if (turn.thoughtCharsTotal > 0) {
      updateThoughtSummary(turn, true);
    } else {
      turn.thoughtDetails?.classList.add("hidden");
    }
  }

  turn.answerBuffer += text;
  scheduleAnswerRender(turn);
}

function syncTurnToolsLayout(turn: ActiveTurnNodes, finished: boolean): void {
  if (turn.toolOrder.length === 0) {
    turn.toolsWrap.classList.add("hidden");
    turn.toolHistoryDetails.classList.add("hidden");
    turn.toolCurrentWrap.classList.add("hidden");
    return;
  }

  turn.toolsWrap.classList.remove("hidden");
  const { currentToolId, historyToolIds } = partitionToolCallsForDisplay(
    turn.toolOrder,
    turn.toolStatuses,
    finished
  );

  // 履歴タスクを順不同にならないよう並び替え（既存要素を移動するだけなのでクリック状態は保持）
  for (const id of historyToolIds) {
    const node = turn.toolNodes.get(id);
    if (node) {
      turn.toolHistoryList.appendChild(node);
    }
  }

  if (historyToolIds.length > 0) {
    const failedCount = historyToolIds.filter(
      (id) => turn.toolStatuses.get(id) === "failed"
    ).length;
    const loc = getUiLocale();
    const failSuffix = failedCount > 0 ? ` · ⚠ ${failedCount}` : "";
    turn.toolHistorySummaryTextEl.textContent = `🔧 ${t(loc, "toolsSummary", { count: historyToolIds.length })}${failSuffix}`;
    turn.toolHistoryDetails.classList.remove("hidden");
  } else {
    turn.toolHistoryDetails.classList.add("hidden");
  }

  if (currentToolId) {
    const currentNode = turn.toolNodes.get(currentToolId);
    if (currentNode) {
      turn.toolCurrentWrap.appendChild(currentNode);
      turn.toolCurrentWrap.classList.remove("hidden");
    } else {
      turn.toolCurrentWrap.classList.add("hidden");
    }
  } else {
    turn.toolCurrentWrap.classList.add("hidden");
  }
}

function upsertToolCall(tool: ToolCallItem): void {
  if (!activeTurn) startAssistantTurn();
  const turn = activeTurn!;
  let card = turn.toolNodes.get(tool.toolCallId);
  if (!card) {
    card = document.createElement("div");
    card.className = "tool-card";
    turn.toolNodes.set(tool.toolCallId, card);
    turn.toolOrder.push(tool.toolCallId);
  }
  turn.toolStatuses.set(tool.toolCallId, tool.status);

  const badgeLabel =
    tool.status === "completed"
      ? (getUiLocale() === "vi" ? "Xong" : getUiLocale() === "ja" ? "完了" : "Done")
      : tool.status === "failed"
      ? (getUiLocale() === "vi" ? "Lỗi" : getUiLocale() === "ja" ? "失敗" : "Failed")
      : tool.status === "in_progress"
      ? (getUiLocale() === "vi" ? "Đang chạy" : getUiLocale() === "ja" ? "実行中" : "Running")
      : (getUiLocale() === "vi" ? "Chờ" : getUiLocale() === "ja" ? "保留中" : "Pending");

  const icon =
    tool.kind === "edit"
      ? "✏"
      : tool.kind === "execute"
      ? "⌘"
      : tool.kind === "search"
      ? "🔎"
      : "🔧";

  const displayContent =
    tool.contentText && tool.contentText.length > MAX_TOOL_DETAIL_CHARS
      ? `${tool.contentText.slice(0, MAX_TOOL_DETAIL_CHARS)}\n${
          getUiLocale() === "vi" ? "...(đã rút gọn)" : getUiLocale() === "ja" ? "...（省略）" : "...(truncated)"
        }`
      : tool.contentText;

  card.innerHTML = `
    <div class="tool-header">
      <div class="tool-title-wrap">
        <span>${icon}</span>
        <span class="tool-title">${escapeHtml(tool.title)}</span>
      </div>
      <span class="tool-badge ${escapeHtml(tool.status)}">${badgeLabel}</span>
    </div>
    ${displayContent ? `<div class="tool-detail hidden">${escapeHtml(displayContent)}</div>` : ""}
    ${
      tool.locations && tool.locations.length > 0
        ? `<div class="tool-locations"></div>`
        : ""
    }
  `;

  const header = card.querySelector(".tool-header");
  const detail = card.querySelector(".tool-detail");
  if (header && detail) {
    header.addEventListener("click", () => detail.classList.toggle("hidden"));
  }

  const locContainer = card.querySelector(".tool-locations");
  if (locContainer && tool.locations) {
    for (const loc of tool.locations) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "context-chip";
      btn.textContent = loc.line ? `${loc.path}:${loc.line}` : loc.path;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        post({ type: "openFile", path: loc.path, line: loc.line });
      });
      locContainer.appendChild(btn);
    }
  }

  syncTurnToolsLayout(turn, false);
  scrollToBottomIfNeeded();
}

function updatePlanCard(entries: PlanEntryItem[]): void {
  if (!activeTurn) startAssistantTurn();
  const turn = activeTurn!;
  if (!turn.planCard) {
    turn.planCard = document.createElement("div");
    turn.planCard.className = "plan-card";
    turn.root.insertBefore(turn.planCard, turn.answerEl);
  }
  const rows = entries
    .map((e) => {
      const mark =
        e.status === "completed" ? "✅" : e.status === "in_progress" ? "⏳" : "○";
      return `<div class="plan-entry"><span>${mark}</span><span>${escapeHtml(e.content)}</span></div>`;
    })
    .join("");
  turn.planCard.innerHTML = `<div class="plan-title">${escapeHtml(getUiLocale() === "vi" ? "Kế hoạch" : getUiLocale() === "ja" ? "実行計画" : "Plan")}</div>${rows}`;
  scrollToBottomIfNeeded();
}

function clearPermissionQueue(): void {
  permissionQueue = [];
  renderActivePermissionCard();
}

function renderActivePermissionCard(): void {
  if (!permissionSlot) return;
  if (permissionQueue.length === 0) {
    permissionSlot.classList.add("hidden");
    permissionSlot.innerHTML = "";
    return;
  }

  const req = permissionQueue[0];
  permissionSlot.classList.remove("hidden");
  permissionSlot.innerHTML = "";

  const card = document.createElement("div");
  card.className = "permission-card";

  const header = document.createElement("div");
  header.className = "permission-header";

  const title = document.createElement("div");
  title.className = "permission-title";
  title.textContent = `${t(getUiLocale(), "permissionTitleFallback")}: ${req.toolCall.title}`;
  header.appendChild(title);

  if (permissionQueue.length > 1) {
    const queueBadge = document.createElement("span");
    queueBadge.className = "permission-queue-badge";
    queueBadge.textContent = t(getUiLocale(), "permissionMoreWaiting", { count: permissionQueue.length - 1 });
    header.appendChild(queueBadge);
  }
  card.appendChild(header);

  if (req.toolCall.contentText) {
    const detail = document.createElement("div");
    detail.className = "permission-detail";
    detail.textContent = req.toolCall.contentText;
    card.appendChild(detail);
  }

  const actions = document.createElement("div");
  actions.className = "permission-actions";

  // 直前の承認クリックの連打が次のリクエストに誤爆しないよう短時間だけ無効化する
  const guardDelayMs = Math.max(0, 250 - (Date.now() - lastPermissionDismissedAt));
  const actionButtons: HTMLButtonElement[] = [];

  for (const opt of req.options) {
    const btn = document.createElement("button");
    btn.type = "button";
    const isReject = opt.kind.startsWith("reject");
    btn.className = `perm-btn ${isReject ? "danger" : "primary"}`;
    btn.textContent = opt.name;
    if (guardDelayMs > 0) {
      btn.disabled = true;
    }
    btn.addEventListener("click", () => {
      post({
        type: "respondPermission",
        requestId: req.requestId,
        optionId: opt.optionId,
      });
      // 選択後は即座に非表示にし、待機中のものがあれば次の1件だけ表示する
      lastPermissionDismissedAt = Date.now();
      permissionQueue = permissionQueue.filter((item) => item.requestId !== req.requestId);
      renderActivePermissionCard();
    });
    actionButtons.push(btn);
    actions.appendChild(btn);
  }

  if (guardDelayMs > 0) {
    window.setTimeout(() => {
      for (const btn of actionButtons) {
        if (btn.isConnected) {
          btn.disabled = false;
        }
      }
    }, guardDelayMs);
  }

  card.appendChild(actions);
  permissionSlot.appendChild(card);
}

function appendPermissionCard(req: PermissionRequestItem): void {
  emptyState.classList.add("hidden");
  if (!permissionQueue.some((item) => item.requestId === req.requestId)) {
    permissionQueue.push(req);
  }
  renderActivePermissionCard();
}

function formatAnsweredModelLabel(
  requestedId: string,
  requestedLabel: string,
  modelsUsed?: string[]
): string {
  const uniqueUsed = Array.from(new Set((modelsUsed || []).filter(Boolean)));
  if (uniqueUsed.length === 0) {
    return requestedLabel;
  }
  const usedStr = uniqueUsed.join(", ");
  if (requestedId === "auto" && !(uniqueUsed.length === 1 && uniqueUsed[0] === "auto")) {
    return `Auto → ${usedStr}`;
  }
  return usedStr;
}

function finishAssistantTurn(
  stopReason: string,
  error?: string,
  modelsUsed?: string[],
  turnTokens?: TurnTokenSummary,
  changedFiles?: ChatCheckpointFileDelta[]
): void {
  setStreamingState(false);
  if (activeTurn) {
    // 残っている未描画チャンクを確実に全文描画し、思考カードの状態を確定する
    flushAnswerRender(activeTurn);
    activeTurn.typingEl.remove();

    if (activeTurn.thoughtDetails) {
      if (activeTurn.thoughtCharsTotal === 0) {
        activeTurn.thoughtDetails.remove();
        activeTurn.thoughtDetails = null;
      } else {
        updateThoughtSummary(activeTurn, true);
        syncThoughtBodyIfOpen(activeTurn);
      }
    }

    const finalModelText = formatAnsweredModelLabel(
      activeTurn.requestedModelId,
      activeTurn.requestedModelLabel,
      modelsUsed
    );
    activeTurn.modelBadgeEl.classList.add("completed");
    activeTurn.modelBadgeEl.textContent = `✦ ${finalModelText}`;

    if (turnTokens && turnTokens.total > 0) {
      const loc = getUiLocale();
      const inLbl = loc === "vi" ? "vào" : loc === "ja" ? "入力" : "in";
      const outLbl = loc === "vi" ? "ra" : loc === "ja" ? "出力" : "out";
      activeTurn.turnTokensEl.textContent = `${formatNum(turnTokens.input)} ${inLbl} / ${formatNum(turnTokens.output)} ${outLbl} tok`;
    }

    if (error) {
      const errBox = document.createElement("div");
      errBox.className = "turn-error";
      errBox.textContent = error;
      activeTurn.root.appendChild(errBox);
    } else if (stopReason === "cancelled" && !activeTurn.answerBuffer.trim()) {
      const cancelNote = document.createElement("div");
      cancelNote.className = "typing-indicator";
      cancelNote.textContent = t(getUiLocale(), "phaseStopped");
      activeTurn.root.appendChild(cancelNote);
    }

    const elapsedLabel = t(getUiLocale(), "elapsedUnit", {
      sec: ((Date.now() - activeTurn.startedAt) / 1000).toFixed(1),
    });
    const footerEl = document.createElement("div");
    footerEl.className = "assistant-footer";

    const footerModelEl = document.createElement("span");
    footerModelEl.className = "assistant-footer-item";
    footerModelEl.textContent = `✦ ${finalModelText}`;

    const footerTimeEl = document.createElement("span");
    footerTimeEl.className = "assistant-footer-item assistant-footer-duration";
    footerTimeEl.textContent = `⏱ ${elapsedLabel}`;

    footerEl.append(footerModelEl, footerTimeEl);
    activeTurn.root.appendChild(footerEl);

    if (changedFiles && changedFiles.length > 0) {
      const filesDetails = document.createElement("details");
      filesDetails.className = "changed-files-fold";
      const sum = document.createElement("summary");
      sum.textContent = `${changedFiles.length} file`;
      filesDetails.appendChild(sum);
      const list = document.createElement("div");
      list.className = "changed-files-list";
      for (const cf of changedFiles) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "changed-file-row";
        row.textContent = `${cf.action === "created" ? "+" : cf.action === "deleted" ? "-" : "~"} ${cf.path}`;
        if (cf.action !== "deleted") {
          row.addEventListener("click", () => {
            post({ type: "openFile", path: cf.path });
          });
        }
        list.appendChild(row);
      }
      filesDetails.appendChild(list);
      activeTurn.root.appendChild(filesDetails);
    }

    // ターン完了時はすべてのタスクを折りたたみ履歴にまとめて回答表示を優先する
    syncTurnToolsLayout(activeTurn, true);

    // 完了後に不要な長文バッファ・ツールマップを解放してクロージャ経由のメモリ保持を防ぐ
    activeTurn.finished = true;
    activeTurn.answerBuffer = "";
    activeTurn.toolNodes.clear();
    activeTurn.toolOrder = [];
    activeTurn.toolStatuses.clear();
    if (activeTurn.thoughtDetails?.open) {
      activeTurn.thoughtBuffer = "";
    }
    activeTurn = null;
  } else if (error) {
    appendSystemNotice(error);
  }
  if (stopReason === "cancelled" || stopReason === "error") {
    clearPermissionQueue();
  }
  scrollToBottomIfNeeded();
}

function showSkillsNotice(message: string, level: "info" | "warn" | "error" = "info"): void {
  if (!skillsNoticeBanner) return;
  if (skillsNoticeTimerId !== null) {
    clearTimeout(skillsNoticeTimerId);
    skillsNoticeTimerId = null;
  }
  skillsNoticeBanner.textContent = message;
  skillsNoticeBanner.classList.remove("hidden", "lv-info", "lv-warn", "lv-error");
  skillsNoticeBanner.classList.add(`lv-${level}`);
  if (level === "info") {
    skillsNoticeTimerId = window.setTimeout(() => {
      skillsNoticeBanner.classList.add("hidden");
      skillsNoticeTimerId = null;
    }, 5500);
  }
}

function showActiveTabNotice(message: string, level: "info" | "warn" | "error" = "error"): void {
  if (!settingsPanel.classList.contains("hidden") && activeSettingsTab === "skills") {
    showSkillsNotice(message, level);
    return;
  }
  if (composerExecMode === "harness") {
    harnessPanel.showNotice(message, level);
  } else {
    appendSystemNotice(message, level);
  }
}

function appendSystemNotice(message: string, level: "info" | "warn" | "error" = "error"): void {
  emptyState.classList.add("hidden");
  const box = document.createElement("div");
  box.className = `turn-error js-dismissible-notice ${level === "info" || level === "warn" ? "is-info-notice" : ""}`.trim();
  const textSpan = document.createElement("span");
  textSpan.className = "notice-text";
  textSpan.textContent = message;
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "notice-close-btn";
  closeBtn.textContent = "×";
  closeBtn.title = t(getUiLocale(), "closeTitle");
  closeBtn.addEventListener("click", () => box.remove());
  box.append(textSpan, closeBtn);
  timeline.appendChild(box);
  scrollToBottomIfNeeded();
}

function bindCodeCopyButtons(container: HTMLElement): void {
  container.querySelectorAll<HTMLButtonElement>(".copy-code-btn").forEach((btn) => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = "1";
    btn.addEventListener("click", () => {
      const code = btn.closest(".code-block")?.querySelector("code")?.textContent || "";
      void navigator.clipboard
        .writeText(code)
        .then(() => {
          btn.textContent = t(getUiLocale(), "copiedBtn");
          setTimeout(() => {
            btn.textContent = t(getUiLocale(), "copyBtn");
          }, 1200);
        })
        .catch(() => {
          btn.textContent = getUiLocale() === "vi" ? "Lỗi" : getUiLocale() === "ja" ? "失敗" : "Failed";
          setTimeout(() => {
            btn.textContent = t(getUiLocale(), "copyBtn");
          }, 1200);
        });
    });
  });
}

// モデル／承認モード選択 UI
function renderModelAndModeSelects(
  models: ModelOption[],
  activeModelId: string,
  modes: ModeOption[],
  currentModeId: string
): void {
  availableModels = models;
  currentModelId = activeModelId || "auto";
  renderModelPicker();
  renderTeamModelPickers();

  availableModes = modes;
  currentModeIdState = currentModeId || "auto";
  renderModePicker();

  updateActiveModelIndicator();
}

function getLevelClass(pct: number): string {
  if (pct > 85) return "danger";
  if (pct > 65) return "warn";
  return "";
}

function getRemainingLevelClass(remainingPct: number): string {
  if (remainingPct < 15) return "danger";
  if (remainingPct < 35) return "warn";
  return "";
}

/** プログレスバー中心の Quota ビューアを描画する（CSP 準拠で幅は CSSOM 経由設定） */
function renderQuota(q: QuotaState): void {
  latestQuota = q;
  const loc = getUiLocale();
  const ctxPct =
    q.contextLimit > 0
      ? Math.min(100, Math.round((q.contextUsed / q.contextLimit) * 1000) / 10)
      : 0;
  const ctxRemaining = Math.max(0, q.contextLimit - q.contextUsed);
  const ctxLevel = getLevelClass(ctxPct);

  const roundPct = (v: number) => Math.max(0, Math.min(100, Math.round(v * 10) / 10));
  const hasDailyLimit = Boolean(q.dailyLimit && q.dailyLimit > 0);
  const dailyRemaining =
    hasDailyLimit && q.dailyLimit ? Math.max(0, q.dailyLimit - q.dailyRequests) : null;
  const dailyRemainingPct =
    hasDailyLimit && q.dailyLimit && dailyRemaining !== null
      ? roundPct((dailyRemaining / q.dailyLimit) * 100)
      : 0;
  const dailyRemainingLevel = getRemainingLevelClass(dailyRemainingPct);
  const agy = q.agyQuota;

  const fmtQuotaLeft = (pct: number) => {
    const rounded = roundPct(pct);
    return loc === "vi" ? `còn ${rounded}%` : loc === "ja" ? `残り ${rounded}%` : `${rounded}% left`;
  };
  const formatResetCountdown = (iso?: string): string => {
    if (!iso) return "";
    const targetMs = Date.parse(iso);
    if (!Number.isFinite(targetMs)) return "";
    const diffMin = Math.floor((targetMs - Date.now()) / 60000);
    if (diffMin <= 0) {
      return loc === "vi" ? "Sắp reset" : loc === "ja" ? "まもなくリセット" : "Resetting soon";
    }
    const days = Math.floor(diffMin / (60 * 24));
    const hours = Math.floor((diffMin % (60 * 24)) / 60);
    const mins = diffMin % 60;
    let dur = "";
    if (days > 0) {
      dur =
        loc === "vi"
          ? hours > 0 ? `${days} ngày ${hours} giờ` : `${days} ngày`
          : loc === "ja"
          ? hours > 0 ? `${days}日${hours}時間` : `${days}日`
          : hours > 0 ? `${days}d ${hours}h` : `${days}d`;
    } else if (hours > 0) {
      dur =
        loc === "vi"
          ? mins > 0 ? `${hours} giờ ${mins} phút` : `${hours} giờ`
          : loc === "ja"
          ? mins > 0 ? `${hours}時間${mins}分` : `${hours}時間`
          : mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
    } else {
      dur = loc === "vi" ? `${mins} phút` : loc === "ja" ? `${mins}分` : `${mins}m`;
    }
    return loc === "vi"
      ? `Reset sau ${dur}`
      : loc === "ja"
      ? `${dur}後にリセット`
      : `Resets in ${dur}`;
  };
  const weeklyTipLabel = t(loc, "quotaWeeklyShort");

  const updateIndicator = (
    wrap: HTMLElement,
    el: SVGCircleElement,
    isPie: boolean,
    baseCls: string,
    pctRaw: number | undefined,
    label: string,
    resetIso?: string
  ) => {
    const circ = isPie ? QUOTA_PIE_CIRCUMFERENCE : QUOTA_RING_CIRCUMFERENCE;
    const hasVal = typeof pctRaw === "number" && Number.isFinite(pctRaw);
    const pct = hasVal ? roundPct(pctRaw!) : 0;
    const visual = hasVal && pct > 0 ? Math.max(pct, 5) : 0;
    const offset = circ * (1 - visual / 100);
    const statusCls = !hasVal ? "is-muted" : pct < 10 ? "is-crit" : pct < 25 ? "is-warn" : "";
    el.setAttribute("stroke-dasharray", circ.toFixed(2));
    el.setAttribute("stroke-dashoffset", offset.toFixed(2));
    el.setAttribute(
      "class",
      `${isPie ? "quota-pie-progress" : "quota-ring-progress"} ${baseCls} ${statusCls}`.trim()
    );
    wrap.classList.toggle("is-empty-crit", hasVal && pct === 0);
    const resetTxt = hasVal ? formatResetCountdown(resetIso) : "";
    const tip = hasVal
      ? resetTxt
        ? `${label}: ${fmtQuotaLeft(pct)} · ${resetTxt}`
        : `${label}: ${fmtQuotaLeft(pct)}`
      : `${label}: ${t(loc, "quotaMeasuring")}`;
    wrap.dataset.tooltip = tip;
    wrap.setAttribute("aria-label", tip);
  };

  updateIndicator(quotaGem5hWrap, quotaGem5hFill, true, "is-gem-5h", agy?.geminiFiveHourPct, "Gemini 5h", agy?.geminiFiveHourResetAt ?? agy?.geminiResetAt);
  updateIndicator(quotaGem1wWrap, quotaGem1wRing, false, "is-gem-1w", agy?.geminiWeeklyPct, `Gemini ${weeklyTipLabel}`, agy?.geminiWeeklyResetAt);
  updateIndicator(quotaCla5hWrap, quotaCla5hFill, true, "is-cla-5h", agy?.claudeFiveHourPct, "Claude 5h", agy?.claudeFiveHourResetAt ?? agy?.claudeResetAt);
  updateIndicator(quotaCla1wWrap, quotaCla1wRing, false, "is-cla-1w", agy?.claudeWeeklyPct, `Claude ${weeklyTipLabel}`, agy?.claudeWeeklyResetAt);
  btnQuota.removeAttribute("title");

  const totalModelTokens = q.modelUsage.reduce(
    (sum, m) => sum + m.inputTokens + m.outputTokens,
    0
  );

  const modelBreakdownHtml =
    q.modelUsage.length > 0
      ? q.modelUsage
          .map((m) => {
            const subTotal = m.inputTokens + m.outputTokens;
            const sharePct =
              totalModelTokens > 0
                ? Math.min(100, Math.round((subTotal / totalModelTokens) * 1000) / 10)
                : 0;
            return `<div class="model-bar-item">
              <div class="model-bar-head">
                <span class="model-bar-name" title="${escapeHtml(m.model)}">${escapeHtml(m.model)}</span>
                <span class="model-bar-stats">${formatNum(subTotal)} tok (${sharePct}%)</span>
              </div>
              <div class="progress-track slim">
                <div class="progress-fill" data-bar-width="${sharePct}%"></div>
              </div>
              <div class="quota-subgrid">
                <span>${escapeHtml(t(loc, "quotaInputOutput").split("/")[0].trim())}: <strong>${formatNum(m.inputTokens)}</strong></span>
                <span>${escapeHtml(t(loc, "quotaInputOutput").split("/")[1].trim())}: <strong>${formatNum(m.outputTokens)}</strong></span>
              </div>
            </div>`;
          })
          .join("")
      : `<div class="quota-label">${escapeHtml(t(loc, "quotaNoData"))}</div>`;

  const weeklyLabel = t(loc, "quotaWeeklyLabel");
  const formatDailyLimitDisplay = (): string => {
    if (agy && (typeof agy.geminiFiveHourPct === "number" || typeof agy.geminiWeeklyPct === "number")) {
      const parts: string[] = [];
      if (typeof agy.geminiFiveHourPct === "number") {
        parts.push(`5h: ${fmtQuotaLeft(agy.geminiFiveHourPct)}`);
      }
      if (typeof agy.geminiWeeklyPct === "number") {
        parts.push(`${weeklyLabel}: ${fmtQuotaLeft(agy.geminiWeeklyPct)}`);
      }
      return `Gemini ${parts.join(" / ")}`;
    }
    const raw = q.dailyLimitLabel || "";
    if (!raw || raw === "Pending refresh") return t(loc, "quotaPendingRefresh");
    if (raw === "Vertex AI quota") {
      return loc === "vi" ? "Hạn mức Vertex AI" : loc === "ja" ? "Vertex AI クォータ" : raw;
    }
    const perDayUnit = loc === "vi" ? "lần/ngày" : loc === "ja" ? "回/日" : "req/day";
    const apiKeyTag = loc === "vi" ? "(khóa API)" : loc === "ja" ? "(API キー)" : "(API key)";
    return raw
      .replace(/(\d[\d,]*)/g, (m) => {
        const n = Number(m.replace(/,/g, ""));
        return Number.isFinite(n) ? formatNum(n) : m;
      })
      .replace(/req\/day/g, perDayUnit)
      .replace(/\(API key\)/g, apiKeyTag);
  };
  const localizedDailyLimitLabel = formatDailyLimitDisplay();

  const hasAgyQuota = Boolean(
    agy &&
      (typeof agy.geminiFiveHourPct === "number" ||
        typeof agy.geminiWeeklyPct === "number" ||
        typeof agy.claudeFiveHourPct === "number" ||
        typeof agy.claudeWeeklyPct === "number")
  );
  const fiveHourRowLabel = loc === "vi" ? "Giới hạn 5h" : loc === "ja" ? "5時間制限" : "5h limit";
  const weeklyRowLabel = loc === "vi" ? "Giới hạn tuần" : loc === "ja" ? "週間制限" : "Weekly limit";
  const renderQuotaWindowRow = (rowLabel: string, pctRaw: number | undefined, resetIso?: string): string => {
    if (typeof pctRaw !== "number") return "";
    const pct = roundPct(pctRaw);
    const resetTxt = formatResetCountdown(resetIso);
    return `<div class="model-bar-item">
      <div class="model-bar-head"><span>${escapeHtml(rowLabel)}</span><span>${escapeHtml(fmtQuotaLeft(pct))}</span></div>
      <div class="progress-track slim"><div class="progress-fill ${getRemainingLevelClass(pct)}" data-bar-width="${pct}%"></div></div>
      ${resetTxt ? `<div class="quota-reset-meta">${escapeHtml(resetTxt)}</div>` : ""}
    </div>`;
  };
  const renderQuotaGroup = (groupTitle: string, rows: string[]): string => {
    const body = rows.filter(Boolean).join("");
    if (!body) return "";
    return `<div class="quota-group-block">
      <div class="quota-group-header">${escapeHtml(groupTitle)}</div>
      ${body}
    </div>`;
  };
  const geminiGroupHtml = agy
    ? renderQuotaGroup("Gemini Models", [
        renderQuotaWindowRow(weeklyRowLabel, agy.geminiWeeklyPct, agy.geminiWeeklyResetAt),
        renderQuotaWindowRow(fiveHourRowLabel, agy.geminiFiveHourPct, agy.geminiFiveHourResetAt ?? agy.geminiResetAt),
      ])
    : "";
  const claudeGroupHtml = agy
    ? renderQuotaGroup("Claude & GPT Models", [
        renderQuotaWindowRow(weeklyRowLabel, agy.claudeWeeklyPct, agy.claudeWeeklyResetAt),
        renderQuotaWindowRow(fiveHourRowLabel, agy.claudeFiveHourPct, agy.claudeFiveHourResetAt ?? agy.claudeResetAt),
      ])
    : "";

  const agyQuotaCardHtml =
    hasAgyQuota && (geminiGroupHtml || claudeGroupHtml)
      ? `
    <div class="quota-card">
      <div class="quota-card-head">
        <span class="quota-card-title">${escapeHtml(t(loc, "quotaAgyCardTitle"))}</span>
        <span class="quota-pct-badge neutral">${escapeHtml(q.about.tier || "agy")}</span>
      </div>
      ${geminiGroupHtml}
      ${claudeGroupHtml}
    </div>`
      : "";

  quotaBody.innerHTML = `
    ${
      q.quotaWarning
        ? `<div class="quota-warn-box">⚠ ${escapeHtml(q.quotaWarning)}</div>`
        : ""
    }
    ${agyQuotaCardHtml}

    <div class="quota-card">
      <div class="quota-card-head">
        <span class="quota-card-title">${escapeHtml(t(loc, "quotaCtxTitle"))}</span>
        <span class="quota-pct-badge ${ctxLevel}">${ctxPct}%</span>
      </div>
      <div class="progress-track">
        <div class="progress-fill ${ctxLevel}" data-bar-width="${ctxPct}%"></div>
      </div>
      <div class="quota-subgrid">
        <span>${escapeHtml(t(loc, "quotaUsedLabel"))} <strong>${formatNum(q.contextUsed)}</strong></span>
        <span>${escapeHtml(t(loc, "quotaFreeLabel"))} <strong>${formatNum(ctxRemaining)}</strong></span>
        <span>${escapeHtml(t(loc, "quotaLimitLabel"))} <strong>${formatNum(q.contextLimit)}</strong></span>
      </div>
    </div>

    <div class="quota-card">
      <div class="quota-card-head">
        <span class="quota-card-title">${escapeHtml(t(loc, "quotaDailyTitle", { date: q.dailyDate }))}</span>
        ${
          hasAgyQuota
            ? `<span class="quota-pct-badge neutral">${formatNum(q.dailyRequests)}${escapeHtml(t(loc, "quotaRequestsUnit"))}</span>`
            : `<span class="quota-pct-badge ${hasDailyLimit ? dailyRemainingLevel : "neutral"}">
                ${hasDailyLimit ? escapeHtml(fmtQuotaLeft(dailyRemainingPct)) : escapeHtml(t(loc, "quotaMeasuring"))}
              </span>`
        }
      </div>
      ${
        !hasAgyQuota && hasDailyLimit
          ? `<div class="progress-track">
              <div class="progress-fill ${dailyRemainingLevel}" data-bar-width="${dailyRemainingPct}%"></div>
            </div>`
          : ""
      }
      <div class="quota-subgrid">
        <span>${escapeHtml(t(loc, "quotaRequestsLabel"))} <strong>${formatNum(q.dailyRequests)}${!hasAgyQuota && q.dailyLimit ? ` / ${formatNum(q.dailyLimit)}` : escapeHtml(t(loc, "quotaRequestsUnit"))}</strong></span>
        ${
          !hasAgyQuota && dailyRemaining !== null
            ? `<span>${escapeHtml(t(loc, "quotaRemainingEst"))} <strong>${formatNum(dailyRemaining)}${escapeHtml(t(loc, "quotaRequestsUnit"))}</strong></span>`
            : `<span>${escapeHtml(t(loc, "quotaDailyTokens"))} <strong>${formatNum(q.dailyTokens)}</strong></span>`
        }
      </div>
      <div class="quota-subgrid">
        <span>${escapeHtml(t(loc, "quotaPlanLimit"))} <strong>${escapeHtml(localizedDailyLimitLabel)}</strong></span>
        ${!hasAgyQuota && dailyRemaining !== null ? `<span>${escapeHtml(t(loc, "quotaDailyTokens"))} <strong>${formatNum(q.dailyTokens)}</strong></span>` : ""}
      </div>
    </div>

    <div class="quota-card">
      <div class="quota-card-head">
        <span class="quota-card-title">${escapeHtml(t(loc, "quotaByModelTitle"))}</span>
        <span class="quota-pct-badge neutral">${formatNum(totalModelTokens)} tok</span>
      </div>
      ${modelBreakdownHtml}
    </div>

    <div class="quota-card">
      <div class="quota-card-head">
        <span class="quota-card-title">${escapeHtml(t(loc, "quotaDetailsTitle"))}</span>
      </div>
      <div class="quota-meta-grid">
        <div class="quota-meta-cell">
          <span class="quota-meta-label">${escapeHtml(t(loc, "quotaInputOutput"))}</span>
          <span class="quota-meta-val">${formatNum(q.sessionInputTokens)} / ${formatNum(q.sessionOutputTokens)}</span>
        </div>
        <div class="quota-meta-cell">
          <span class="quota-meta-label">${escapeHtml(t(loc, "quotaCacheThought"))}</span>
          <span class="quota-meta-val">${formatNum(q.sessionCachedTokens)} / ${formatNum(q.sessionThoughtTokens)}</span>
        </div>
        <div class="quota-meta-cell">
          <span class="quota-meta-label">${escapeHtml(t(loc, "quotaAccount"))}</span>
          <span class="quota-meta-val" title="${escapeHtml(q.about.userEmail || "-")}">${escapeHtml(q.about.userEmail || "-")}</span>
        </div>
        <div class="quota-meta-cell">
          <span class="quota-meta-label">${escapeHtml(t(loc, "quotaTierLabel"))}</span>
          <span class="quota-meta-val" title="${escapeHtml(q.about.tier || "-")}">${escapeHtml(q.about.tier || "-")}</span>
        </div>
        <div class="quota-meta-cell">
          <span class="quota-meta-label">${escapeHtml(t(loc, "quotaAuthProject"))}</span>
          <span class="quota-meta-val" title="${escapeHtml([q.about.authType, q.about.gcpProject].filter(Boolean).join(" · ") || "-")}">${escapeHtml([q.about.authType, q.about.gcpProject].filter(Boolean).join(" · ") || "-")}</span>
        </div>
        <div class="quota-meta-cell">
          <span class="quota-meta-label">${escapeHtml(t(loc, "quotaCliVersion"))}</span>
          <span class="quota-meta-val">${escapeHtml(q.about.version || "-")}</span>
        </div>
      </div>
    </div>

    <div class="quota-actions">
      <button type="button" class="primary-outline-btn" id="btnOpenStatsTerminal">${escapeHtml(t(loc, "quotaOpenTerminalBtn"))}</button>
    </div>
  `;

  // CSP 準拠のためプログレスバー幅は CSSOM 経由で適用する
  quotaBody.querySelectorAll<HTMLElement>("[data-bar-width]").forEach((el) => {
    el.style.width = el.dataset.barWidth || "0%";
  });

  document
    .getElementById("btnOpenStatsTerminal")
    ?.addEventListener("click", () => post({ type: "openQuotaStatsTerminal" }));
}

function renderHistoryList(): void {
  if (!chatHistoryList) return;
  const loc = getUiLocale();
  const hasFilter = Boolean(chatHistorySearchQuery.trim() || chatHistoryDateFilter);
  btnClearChatHistoryFilter?.classList.toggle("hidden", !hasFilter);

  const validSessions = sessions
    .filter((s) => typeof s?.sessionId === "string" && s.sessionId.trim().length > 0)
    .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));

  if (validSessions.length === 0) {
    if (chatHistoryCount) chatHistoryCount.textContent = "0";
    chatHistoryList.innerHTML = `<div class="hist-empty">${escapeHtml(t(loc, "historyEmpty"))}<div class="hist-empty-hint">${escapeHtml(t(loc, "historyEmptyHint"))}</div></div>`;
    return;
  }

  const q = chatHistorySearchQuery.trim().toLowerCase();
  const filtered = validSessions.filter((s) => {
    if (chatHistoryDateFilter && toLocalDateKey(s.updatedAt) !== chatHistoryDateFilter) {
      return false;
    }
    if (q) {
      const hay = `${s.title || ""} ${s.modelId || ""} ${s.sessionId || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (chatHistoryCount) chatHistoryCount.textContent = String(filtered.length);

  if (filtered.length === 0) {
    chatHistoryList.innerHTML = `<div class="hist-empty">${escapeHtml(t(loc, "historyNoMatches"))}</div>`;
    return;
  }

  chatHistoryList.innerHTML = "";
  const dateLocale = loc === "vi" ? "vi-VN" : loc === "ja" ? "ja-JP" : "en-US";
  const viewLabel = t(loc, "historyViewBtn");

  for (const s of filtered) {
    const row = document.createElement("div");
    row.className = `h-recent-row hist-card-row${s.sessionId === currentSessionId ? " is-current" : ""}`;

    const body = document.createElement("div");
    body.className = "h-recent-body";

    const titleEl = document.createElement("div");
    titleEl.className = "h-recent-req";
    titleEl.title = s.title;
    titleEl.textContent = s.title;

    const metaEl = document.createElement("div");
    metaEl.className = "h-recent-meta";
    const d = new Date(s.updatedAt);
    const timeStr = Number.isNaN(d.getTime())
      ? ""
      : d.toLocaleString(dateLocale, {
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        });
    metaEl.innerHTML = `<span class="h-recent-badge">${escapeHtml(s.modelId || "auto")}</span>${timeStr ? `<span>${escapeHtml(timeStr)}</span>` : ""}<span class="h-recent-id">#${escapeHtml(s.sessionId.slice(-6))}</span>`;

    body.append(titleEl, metaEl);

    const rowActions = document.createElement("div");
    rowActions.className = "hist-card-actions";

    const viewBtn = document.createElement("button");
    viewBtn.type = "button";
    viewBtn.className = "h-recent-btn";
    viewBtn.textContent = viewLabel;
    viewBtn.addEventListener("click", () => {
      if (!s.sessionId) return;
      closeAllOverlays();
      const hasLoadedMsgs = Boolean(
        timeline.querySelector(".msg-user, .msg-assistant, .turn-error")
      );
      setChatViewMode("detail");
      if (s.sessionId !== currentSessionId || !hasLoadedMsgs) {
        post({ type: "loadSession", sessionId: s.sessionId });
      }
    });

    const renameBtn = document.createElement("button");
    renameBtn.type = "button";
    renameBtn.className = "history-action-btn";
    renameBtn.title = t(loc, "historyRenameTitle");
    renameBtn.textContent = "✎";
    renameBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!s.sessionId) return;
      post({ type: "renameSession", sessionId: s.sessionId });
    });

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "history-action-btn danger";
    deleteBtn.title = t(loc, "historyDeleteTitle");
    deleteBtn.textContent = "🗑";
    deleteBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!s.sessionId) return;
      post({ type: "deleteSession", sessionId: s.sessionId });
    });

    rowActions.append(viewBtn, renameBtn, deleteBtn);
    row.append(body, rowActions);
    chatHistoryList.appendChild(row);
  }
}

function formatNum(n: number): string {
  const loc = getUiLocale();
  return n.toLocaleString(loc === "vi" ? "vi-VN" : loc === "ja" ? "ja-JP" : "en-US");
}

function getPhaseDisplayText(runtime: ProcessRuntimeSnapshot): string {
  const loc = getUiLocale();
  const pidTag = runtime.acpPid ? ` · PID ${runtime.acpPid}` : "";
  switch (runtime.phase) {
    case "starting":
      return runtime.phaseDetail || t(loc, "phaseStarting");
    case "waiting":
      return runtime.phaseDetail || t(loc, "phaseWaiting");
    case "thinking":
      return runtime.phaseDetail || t(loc, "phaseThinking");
    case "tooling":
      return runtime.phaseDetail
        ? t(loc, "phaseToolDetail", { detail: runtime.phaseDetail })
        : t(loc, "phaseTool");
    case "answering":
      return runtime.phaseDetail || t(loc, "phaseAnswering");
    case "cancelling":
      return runtime.phaseDetail || t(loc, "phaseCancelling");
    case "error":
      return runtime.phaseDetail
        ? t(loc, "phaseErrorDetail", { detail: runtime.phaseDetail })
        : t(loc, "phaseError");
    case "stopped":
      return runtime.phaseDetail || t(loc, "phaseStopped");
    case "idle":
    default:
      return `${t(loc, "phaseIdle")}${pidTag}`;
  }
}

function getPhaseDotClass(runtime: ProcessRuntimeSnapshot): string {
  switch (runtime.phase) {
    case "waiting":
    case "thinking":
    case "tooling":
    case "answering":
      return "process-phase-dot active";
    case "starting":
    case "cancelling":
      return "process-phase-dot warn";
    case "error":
      return "process-phase-dot error";
    case "stopped":
      return "process-phase-dot stopped";
    case "idle":
    default:
      return "process-phase-dot ready";
  }
}

function syncProcessElapsedTimer(runtime: ProcessRuntimeSnapshot): void {
  const isTurnRunning =
    Boolean(runtime.turnStartedAt) &&
    (runtime.phase === "waiting" ||
      runtime.phase === "thinking" ||
      runtime.phase === "tooling" ||
      runtime.phase === "answering" ||
      runtime.phase === "cancelling");

  if (!isTurnRunning) {
    if (processElapsedTimerId !== null) {
      clearInterval(processElapsedTimerId);
      processElapsedTimerId = null;
    }
    processElapsed.classList.add("hidden");
    return;
  }

  const updateElapsedText = () => {
    const start = latestRuntime?.turnStartedAt;
    if (!start) {
      processElapsed.classList.add("hidden");
      return;
    }
    const sec = ((Date.now() - start) / 1000).toFixed(1);
    processElapsed.textContent = t(getUiLocale(), "elapsedUnit", { sec });
    processElapsed.classList.remove("hidden");
  };

  updateElapsedText();
  if (processElapsedTimerId === null) {
    processElapsedTimerId = window.setInterval(updateElapsedText, 250);
  }
}

function updateProcessElapsedAndButtons(runtime: ProcessRuntimeSnapshot): void {
  const showForceStop =
    isStreaming ||
    runtime.phase === "waiting" ||
    runtime.phase === "thinking" ||
    runtime.phase === "tooling" ||
    runtime.phase === "answering" ||
    runtime.phase === "cancelling";
  btnForceStopAll.classList.toggle("hidden", !showForceStop);

  const showRestart =
    runtime.status === "stopped" ||
    runtime.status === "error" ||
    runtime.phase === "stopped" ||
    runtime.phase === "error";
  btnQuickRestart.classList.toggle("hidden", !showRestart);
}

function getCompactPhaseLabel(runtime: ProcessRuntimeSnapshot): string {
  const loc = getUiLocale();
  switch (runtime.phase) {
    case "starting":
      return t(loc, "phaseChipStarting");
    case "waiting":
      return t(loc, "phaseChipWaiting");
    case "thinking":
      return t(loc, "phaseChipThinking");
    case "tooling":
      return runtime.phaseDetail ? `AGY ${runtime.phaseDetail}` : t(loc, "phaseChipTool");
    case "answering":
      return t(loc, "phaseChipAnswering");
    case "cancelling":
      return t(loc, "phaseChipCancelling");
    case "error":
      return t(loc, "phaseChipError");
    case "stopped":
      return t(loc, "phaseChipStopped");
    case "idle":
    default:
      return t(loc, "phaseChipIdle");
  }
}

function renderProcessStatus(runtime: ProcessRuntimeSnapshot): void {
  const loc = getUiLocale();
  latestRuntime = runtime;
  processPhaseDot.className = getPhaseDotClass(runtime);
  processPhaseText.textContent = getCompactPhaseLabel(runtime);
  updateActiveModelIndicator();

  const subCount = runtime.descendants.length + runtime.activeTools.length;
  processCountLabel.textContent =
    runtime.descendants.length > 0
      ? t(loc, "processCountSubLabel", { count: runtime.descendants.length })
      : runtime.activeTools.length > 0
      ? t(loc, "processCountToolLabel", { count: runtime.activeTools.length })
      : t(loc, "processCountLabel", { count: runtime.acpPid ? 1 : 0 });
  btnToggleProcessDrawer.title =
    subCount > 0
      ? t(loc, "processToggleSubTitle", { count: subCount })
      : t(loc, "processToggleTitle");

  syncProcessElapsedTimer(runtime);
  updateProcessElapsedAndButtons(runtime);

  if (processDrawerOpen) {
    renderProcessDrawer(runtime);
  }
}

function renderProcessDrawer(runtime: ProcessRuntimeSnapshot): void {
  const loc = getUiLocale();
  const statusBadge =
    runtime.status === "ready"
      ? t(loc, "procStatusRunning")
      : runtime.status === "starting"
      ? t(loc, "procStatusStarting")
      : runtime.status === "error"
      ? t(loc, "procStatusError")
      : t(loc, "procStatusStopped");

  const uptimeStr = runtime.startedAt
    ? t(loc, "elapsedUnit", { sec: Math.max(0, Math.round((Date.now() - runtime.startedAt) / 1000)) })
    : "-";

  const mainProcessHtml = runtime.acpPid
    ? `<div class="proc-row">
        <div class="proc-row-head">
          <span class="proc-name">${escapeHtml(t(loc, "procMainName"))}</span>
          <span class="proc-badge ok">PID ${runtime.acpPid} · ${escapeHtml(statusBadge)}</span>
        </div>
        <div class="proc-meta">${escapeHtml(t(loc, "procMainMeta", { uptime: uptimeStr, state: getPhaseDisplayText(runtime) }))}</div>
      </div>`
    : `<div class="proc-empty">${escapeHtml(t(loc, "procMainEmpty"))}</div>`;

  const activeToolsHtml =
    runtime.activeTools.length > 0
      ? `<div class="proc-section-title">${escapeHtml(t(loc, "procActiveToolsTitle", { count: runtime.activeTools.length }))}</div>` +
        runtime.activeTools
          .map(
            (tItem) => `<div class="proc-row">
              <div class="proc-row-head">
                <span class="proc-name" title="${escapeHtml(tItem.title)}">🔧 ${escapeHtml(tItem.title)}</span>
                <span class="proc-badge running">${escapeHtml(tItem.status === "in_progress" ? t(loc, "procToolRunning") : t(loc, "procToolWaiting"))}</span>
              </div>
            </div>`
          )
          .join("")
      : "";

  const descendantsHtml =
    `<div class="proc-section-title">${escapeHtml(t(loc, "procDescendantsTitle", { count: runtime.descendants.length }))}</div>` +
    (runtime.descendants.length > 0
      ? runtime.descendants
          .map((d) => {
            const roleLabel =
              d.role === "tool" ? t(loc, "procRoleTool") : d.role === "mcp" ? t(loc, "procRoleMcp") : t(loc, "procRoleOther");
            const cmdPreview = d.commandLine || d.name;
            const isKilling = killingPids.has(d.pid);
            const actionHtml =
              d.role === "mcp"
                ? `<button type="button" class="proc-kill-btn protected" disabled title="${escapeHtml(t(loc, "procProtectedTitle"))}">${escapeHtml(t(loc, "procProtectedBtn"))}</button>`
                : `<button type="button" class="proc-kill-btn" data-kill-pid="${d.pid}" ${isKilling ? "disabled" : ""} title="${escapeHtml(t(loc, "procKillTitle", { pid: d.pid }))}">${escapeHtml(isKilling ? t(loc, "procKillingBtn") : t(loc, "procKillBtn"))}</button>`;
            return `<div class="proc-row">
              <div class="proc-row-head">
                <span class="proc-name" title="${escapeHtml(cmdPreview)}">${"&nbsp;".repeat(Math.max(0, (d.depth - 1) * 2))}${escapeHtml(d.name)}</span>
                <div class="proc-row-actions">
                  <span class="proc-badge ${d.role === "tool" ? "running" : "neutral"}">${escapeHtml(roleLabel)} · PID ${d.pid}</span>
                  ${actionHtml}
                </div>
              </div>
              <div class="proc-cmd" title="${escapeHtml(cmdPreview)}">${escapeHtml(cmdPreview)}</div>
            </div>`;
          })
          .join("")
      : `<div class="proc-empty">${escapeHtml(t(loc, "procDescendantsEmpty"))}</div>`);

  processDrawerBody.innerHTML = `
    <div class="proc-section-title">${escapeHtml(t(loc, "procParentTitle"))}</div>
    ${mainProcessHtml}
    ${activeToolsHtml}
    ${descendantsHtml}
  `;
}

// 拡張ホストからのメッセージ受信ディスパッチャー
window.addEventListener("message", (event: MessageEvent<ExtensionToWebviewMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case "initState": {
      currentSessionId = msg.sessionId;
      sessions = msg.sessions;
      slashCommands = msg.slashCommands;
      maxImageSizeMB = msg.maxImageSizeMB;
      updateConnectionStatus(msg.status, msg.statusMessage);
      renderModelAndModeSelects(
        msg.models,
        msg.currentModelId,
        msg.modes,
        msg.currentModeId
      );
      renderQuota(msg.quota);
      renderProcessStatus(msg.runtime);
      replyLanguageState = msg.replyLanguage;
      globalGeminiMdState = msg.globalGeminiMd;
      skillsState = msg.skillsState;
      if (msg.permissionPolicy) {
        permissionPolicyState = msg.permissionPolicy;
        renderPermissionPolicyUI();
      }
      renderReplyLanguageUI();
      applyUiLocaleToDom();
      renderFolderTrustBanner(msg.folderTrust);
      if (msg.orchestratorState?.leadModel) teamLeadModelId = msg.orchestratorState.leadModel;
      if (msg.orchestratorState?.workerModel) teamWorkerModelId = msg.orchestratorState.workerModel;
      renderTeamModelPickers();
      harnessPanel.applyState(msg.orchestratorState);
      renderHistoryList();
      syncTopbarControls();
      if (msg.promptQueue) {
        currentQueue = msg.promptQueue;
        queuePaused = Boolean(msg.queuePaused);
        renderQueueTray();
      }
      if (msg.checkpoints) {
        checkpoints = msg.checkpoints;
        canRedoCheckpoint = Boolean(msg.canRedoCheckpoint);
        renderCheckpointsUI();
      }
      break;
    }
    case "checkpointsUpdated": {
      checkpoints = msg.checkpoints;
      canRedoCheckpoint = msg.canRedo;
      renderCheckpointsUI();
      break;
    }
    case "checkpointReverted": {
      if (msg.mode === "files_and_prompt" && msg.promptText) {
        promptInput.value = msg.promptText;
        resizeTextarea();
        promptInput.focus();
      }
      const loc = getUiLocale();
      appendSystemNotice(
        loc === "vi"
          ? `Đã khôi phục ${msg.restored.length} file${msg.deleted.length ? `, xóa ${msg.deleted.length} file mới` : ""}.`
          : loc === "ja"
          ? `${msg.restored.length} 件を復元${msg.deleted.length ? `、新規 ${msg.deleted.length} 件を削除` : ""}しました。`
          : `Restored ${msg.restored.length} file(s)${msg.deleted.length ? `, deleted ${msg.deleted.length} new file(s)` : ""}.`
      );
      break;
    }
    case "queueUpdated": {
      currentQueue = msg.queue;
      queuePaused = Boolean(msg.paused);
      renderQueueTray();
      break;
    }
    case "folderTrustUpdated": {
      renderFolderTrustBanner(msg.folderTrust);
      break;
    }
    case "orchestratorStateUpdated": {
      if (msg.orchestratorState?.leadModel) teamLeadModelId = msg.orchestratorState.leadModel;
      if (msg.orchestratorState?.workerModel) teamWorkerModelId = msg.orchestratorState.workerModel;
      renderTeamModelPickers();
      harnessPanel.applyState(msg.orchestratorState);
      syncTopbarControls();
      break;
    }
    case "globalGeminiMdUpdated": {
      globalGeminiMdState = msg.globalGeminiMd;
      if (msg.saved) {
        geminiMdSavedFlag = true;
        hideGeminiMdError();
      }
      renderGlobalGeminiMdUI();
      break;
    }
    case "globalGeminiMdError": {
      geminiMdSavedFlag = false;
      geminiMdSavedBanner.classList.add("hidden");
      btnSaveGeminiMd.disabled = false;
      btnSaveGeminiMd.textContent = globalGeminiMdState.synced
        ? t(getUiLocale(), "saveBtn")
        : t(getUiLocale(), "saveSyncBtn");
      showGeminiMdError(msg.message);
      break;
    }
    case "replyLanguageUpdated": {
      replyLanguageState = msg.replyLanguage;
      renderReplyLanguageUI();
      applyUiLocaleToDom();
      break;
    }
    case "permissionPolicyUpdated": {
      permissionPolicyState = msg.permissionPolicy;
      renderPermissionPolicyUI();
      break;
    }
    case "skillsUpdated": {
      skillsState = msg.skillsState;
      renderSkillsUI();
      if (
        skillEditorState.open &&
        !skillEditorState.isNew &&
        !skillsState.skills.some(
          (s) =>
            s.source === skillEditorState.source &&
            s.dirName === skillEditorState.dirName
        )
      ) {
        closeSkillEditor();
      }
      break;
    }
    case "skillDetailLoaded": {
      if (msg.skill) {
        openSkillEditorExisting(msg.skill);
      } else {
        appendSystemNotice(msg.error || t(getUiLocale(), "skillLoadError"));
      }
      break;
    }
    case "skillSaved": {
      skillsState = msg.skillsState;
      btnSkillSave.disabled = false;
      btnSkillSave.textContent = t(getUiLocale(), "skillEditorSaveBtn");
      renderSkillsUI();
      closeSkillEditor();
      break;
    }
    case "skillSaveError": {
      btnSkillSave.disabled = false;
      btnSkillSave.textContent = skillEditorState.isNew
        ? t(getUiLocale(), "skillEditorCreateBtn")
        : t(getUiLocale(), "skillEditorSaveBtn");
      showSkillEditorError(msg.message);
      break;
    }
    case "connectionStatus": {
      updateConnectionStatus(msg.status, msg.message);
      if (msg.status !== "starting") {
        btnRestartForGeminiMd.disabled = false;
        btnRestartForGeminiMd.textContent = t(getUiLocale(), "restartBtn");
        btnRestartForSkills.disabled = false;
        btnRestartForSkills.textContent = t(getUiLocale(), "skillsRestartBtn");
      }
      if (msg.status === "ready" && geminiMdSavedFlag) {
        geminiMdSavedFlag = false;
        geminiMdSavedBanner.classList.add("hidden");
      }
      break;
    }
    case "processStatusUpdate": {
      if (!msg.runtime.acpPid) {
        killingPids.clear();
      }
      renderProcessStatus(msg.runtime);
      break;
    }
    case "childProcessKillDone": {
      killingPids.delete(msg.pid);
      if (processDrawerOpen && latestRuntime) {
        renderProcessDrawer(latestRuntime);
      }
      break;
    }
    case "sessionChanged": {
      currentSessionId = msg.sessionId;
      sessions = msg.sessions;
      slashCommands = msg.slashCommands;
      renderModelAndModeSelects(
        msg.models,
        msg.currentModelId,
        msg.modes,
        msg.currentModeId
      );
      if (msg.resetTimeline) {
        clearTimeline();
      }
      renderHistoryList();
      syncTopbarControls();
      break;
    }
    case "sessionsUpdated": {
      sessions = msg.sessions;
      renderHistoryList();
      break;
    }
    case "userEcho": {
      if (composerExecMode === "chat" && chatViewMode !== "detail") {
        setChatViewMode("detail");
      }
      appendUserEcho(msg.text, msg.images, msg.tags, msg.checkpointId);
      break;
    }
    case "assistantStart": {
      startAssistantTurn(msg.modelId, msg.modelLabel);
      break;
    }
    case "thoughtChunk": {
      appendThoughtChunk(msg.text);
      break;
    }
    case "messageChunk": {
      appendMessageChunk(msg.text);
      break;
    }
    case "toolCallUpdate": {
      upsertToolCall(msg.toolCall);
      break;
    }
    case "planUpdate": {
      updatePlanCard(msg.entries);
      break;
    }
    case "commandsUpdate": {
      slashCommands = msg.commands;
      break;
    }
    case "modeUpdated": {
      currentModeIdState = msg.modeId;
      renderModePicker();
      break;
    }
    case "modelUpdated": {
      currentModelId = msg.modelId;
      renderModelPicker();
      updateActiveModelIndicator();
      break;
    }
    case "permissionRequest": {
      appendPermissionCard(msg.request);
      break;
    }
    case "turnComplete": {
      finishAssistantTurn(msg.stopReason, msg.error, msg.modelsUsed, msg.turnTokens, msg.changedFiles);
      break;
    }
    case "quotaUpdated": {
      renderQuota(msg.quota);
      break;
    }
    case "workspaceSearchResults": {
      if (msg.requestId !== latestSearchReqId || acState.mode !== "at") return;
      acState.items = msg.items.map((item) => ({ type: "workspace", item }));
      acState.selectedIndex = 0;
      renderAutocompletePopup();
      break;
    }
    case "composerAddTag": {
      addContextTag(msg.tag);
      promptInput.focus();
      break;
    }
    case "composerAddImage": {
      const isDup = pendingImages.some(
        (img) =>
          img.name === msg.image.name &&
          img.sizeBytes === msg.image.sizeBytes &&
          img.data === msg.image.data
      );
      if (!isDup) {
        pendingImages.push(msg.image);
        renderAttachmentTray();
      }
      promptInput.focus();
      break;
    }
    case "insertPromptPaths": {
      const start = promptInput.selectionStart ?? promptInput.value.length;
      const end = promptInput.selectionEnd ?? promptInput.value.length;
      const { nextValue, nextCursor } = insertPathsIntoPromptText(
        promptInput.value,
        start,
        end,
        msg.paths
      );
      promptInput.value = nextValue;
      promptInput.setSelectionRange(nextCursor, nextCursor);
      historyIndex = -1;
      draftPromptText = "";
      resizeTextarea();
      closeAutocomplete();
      promptInput.focus();
      break;
    }
    case "notify": {
      showActiveTabNotice(msg.message, msg.level);
      break;
    }
  }
});

// Webview DOM の準備完了を拡張ホストへ通知する
resizeTextarea();
post({ type: "ready" });
