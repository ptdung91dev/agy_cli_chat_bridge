import type {
  ChatCheckpointSummary,
  ConnectionStatus,
  ContextTag,
  GlobalGeminiMdState,
  ImageAttachmentInput,
  ModeOption,
  ModelOption,
  PermissionPolicy,
  PermissionRequestItem,
  ProcessRuntimeSnapshot,
  QueuedPromptSummary,
  QuotaState,
  ReplyLanguageSettings,
  SessionSummary,
  SkillsStateSnapshot,
  SlashCommandInfo,
  ToolCallItem,
  WebviewToExtensionMessage,
  WorkspaceSearchItem,
  WorkspaceSkillSource,
} from "../../src/shared/types.js";
import { resolveUiLocale, t, type UiLocale } from "../../src/shared/i18n.js";
import type { ImeGuardState } from "../imeGuard.js";

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewToExtensionMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
};

export const MAX_THOUGHT_CHARS = 24000;
export const MAX_TOOL_DETAIL_CHARS = 8000;
export const MAX_TIMELINE_MESSAGES = 80;
export const STREAM_RENDER_INTERVAL_MS = 60;
export const DEFAULT_INPUT_HEIGHT_PX = 25;
export const MIN_INPUT_HEIGHT_PX = 24;
export const AUTO_GROW_MAX_LINES = 5;
export const MAX_MANUAL_INPUT_HEIGHT_PX = 420;
export const MAX_PROMPT_HISTORY = 100;
export const QUOTA_PIE_CIRCUMFERENCE = 2 * Math.PI * 4.75;
export const QUOTA_RING_CIRCUMFERENCE = 2 * Math.PI * 8.5;

export const PICKER_CHECK_SVG = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>`;
export const PICKER_GLOBE_SVG = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M2.4 8h11.2M8 2a9.2 9.2 0 0 1 0 12M8 2a9.2 9.2 0 0 0 0 12"/></svg>`;

export interface ActiveTurnNodes {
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

export interface AutocompleteState {
  mode: "at" | "slash" | null;
  triggerStart: number;
  selectedIndex: number;
  items: Array<
    | { type: "workspace"; item: WorkspaceSearchItem }
    | { type: "command"; command: SlashCommandInfo }
  >;
}

export interface PendingPromptOnReady {
  text: string;
  images: ImageAttachmentInput[];
  tags: ContextTag[];
}

export interface SkillEditorState {
  open: boolean;
  isNew: boolean;
  source?: WorkspaceSkillSource;
  dirName?: string;
  name?: string;
}

export type NoticeLevel = "info" | "warn" | "error";

export function queryDomRefs() {
  return {
    processStatusChip: document.getElementById("processStatusChip")!,
    activeModelSpinner: document.getElementById("activeModelSpinner")!,
    statusBanner: document.getElementById("statusBanner")!,
    folderTrustBanner: document.getElementById("folderTrustBanner")!,
    folderTrustPath: document.getElementById("folderTrustPath")!,
    folderTrustVscodeNote: document.getElementById("folderTrustVscodeNote")!,
    folderTrustError: document.getElementById("folderTrustError")!,
    btnTrustFolder: document.getElementById("btnTrustFolder") as HTMLButtonElement,
    btnTrustParent: document.getElementById("btnTrustParent") as HTMLButtonElement,
    btnTrustDismiss: document.getElementById("btnTrustDismiss") as HTMLButtonElement,
    quotaGem5hWrap: document.getElementById("quotaGem5hWrap")!,
    quotaGem5hFill: document.getElementById("quotaGem5hFill") as unknown as SVGCircleElement,
    quotaGem1wWrap: document.getElementById("quotaGem1wWrap")!,
    quotaGem1wRing: document.getElementById("quotaGem1wRing") as unknown as SVGCircleElement,
    quotaCla5hWrap: document.getElementById("quotaCla5hWrap")!,
    quotaCla5hFill: document.getElementById("quotaCla5hFill") as unknown as SVGCircleElement,
    quotaCla1wWrap: document.getElementById("quotaCla1wWrap")!,
    quotaCla1wRing: document.getElementById("quotaCla1wRing") as unknown as SVGCircleElement,
    btnQuota: document.getElementById("btnQuota")!,
    popoverBackdrop: document.getElementById("popoverBackdrop")!,
    quotaPanel: document.getElementById("quotaPanel")!,
    quotaBody: document.getElementById("quotaBody")!,
    btnRefreshQuota: document.getElementById("btnRefreshQuota")!,
    btnCloseQuota: document.getElementById("btnCloseQuota")!,

    btnBackToHistory: document.getElementById("btnBackToHistory") as HTMLButtonElement | null,
    teamTopControls: document.getElementById("teamTopControls"),
    teamSegToggle: document.getElementById("teamSegToggle"),
    btnTeamSubGraph: document.getElementById("btnTeamSubGraph") as HTMLButtonElement | null,
    btnTeamSubReport: document.getElementById("btnTeamSubReport") as HTMLButtonElement | null,
    btnTeamSubConsole: document.getElementById("btnTeamSubConsole") as HTMLButtonElement | null,
    teamGovSlots: document.getElementById("teamGovSlots"),
    teamSlotBars: document.getElementById("teamSlotBars"),
    teamSlotLabel: document.getElementById("teamSlotLabel"),
    btnTeamResume: document.getElementById("btnTeamResume") as HTMLButtonElement | null,
    btnTeamStop: document.getElementById("btnTeamStop") as HTMLButtonElement | null,
    topbarSep: document.getElementById("topbarSep"),
    btnMenuTeamRefresh: document.getElementById("btnMenuTeamRefresh") as HTMLButtonElement | null,

    chatHistoryView: document.getElementById("chatHistoryView"),
    chatHistoryCount: document.getElementById("chatHistoryCount"),
    chatHistorySearch: document.getElementById("chatHistorySearch") as HTMLInputElement | null,
    chatHistoryDate: document.getElementById("chatHistoryDate") as HTMLInputElement | null,
    btnClearChatHistoryFilter: document.getElementById("btnClearChatHistoryFilter") as HTMLButtonElement | null,
    chatHistoryList: document.getElementById("chatHistoryList"),

    btnSettings: document.getElementById("btnSettings")!,
    btnManual: document.getElementById("btnManual")!,
    tabChat: document.getElementById("tabChat") as HTMLButtonElement | null,
    tabTeam: document.getElementById("tabTeam") as HTMLButtonElement | null,
    btnCheckpoints: document.getElementById("btnCheckpoints") as HTMLButtonElement | null,
    cpCountLabel: document.getElementById("cpCountLabel"),
    checkpointsPanel: document.getElementById("checkpointsPanel"),
    checkpointsList: document.getElementById("checkpointsList"),
    btnCloseCheckpoints: document.getElementById("btnCloseCheckpoints"),
    checkpointDockSlot: document.getElementById("checkpointDockSlot"),
    composerCard: document.getElementById("composerCard"),
    settingsPanel: document.getElementById("settingsPanel")!,
    btnCloseSettings: document.getElementById("btnCloseSettings")!,
    manualPanel: document.getElementById("manualPanel")!,
    btnCloseManual: document.getElementById("btnCloseManual")!,
    manualTabButtons: Array.from(
      document.querySelectorAll<HTMLButtonElement>("[data-manual-tab]")
    ),
    langPickerWrap: document.getElementById("langPickerWrap")!,
    langPickerBtn: document.getElementById("langPickerBtn") as HTMLButtonElement,
    langPickerLabel: document.getElementById("langPickerLabel")!,
    langMenu: document.getElementById("langMenu")!,
    tabSettingsGeneral: document.getElementById("tabSettingsGeneral") as HTMLButtonElement,
    geminiMdUnsyncedDot: document.getElementById("geminiMdUnsyncedDot")!,
    tabSettingsSkills: document.getElementById("tabSettingsSkills") as HTMLButtonElement,
    skillsTabCount: document.getElementById("skillsTabCount")!,
    settingsGeneralView: document.getElementById("settingsGeneralView")!,
    settingsSkillsView: document.getElementById("settingsSkillsView")!,
    geminiMdSyncBadge: document.getElementById("geminiMdSyncBadge")!,
    btnRefreshGeminiMd: document.getElementById("btnRefreshGeminiMd") as HTMLButtonElement,
    geminiMdLangBadge: document.getElementById("geminiMdLangBadge")!,
    geminiMdLockedRules: document.getElementById("geminiMdLockedRules")!,
    geminiMdCustomRulesInput: document.getElementById("geminiMdCustomRulesInput") as HTMLTextAreaElement,
    geminiMdErrorBox: document.getElementById("geminiMdErrorBox")!,
    geminiMdSavedBanner: document.getElementById("geminiMdSavedBanner")!,
    btnRestartForGeminiMd: document.getElementById("btnRestartForGeminiMd") as HTMLButtonElement,
    btnSaveGeminiMd: document.getElementById("btnSaveGeminiMd") as HTMLButtonElement,
    settingsLanguageSelect: document.getElementById("settingsLanguageSelect") as HTMLSelectElement,
    settingsCustomLangWrap: document.getElementById("settingsCustomLangWrap")!,
    settingsCustomLangInput: document.getElementById("settingsCustomLangInput") as HTMLInputElement,
    btnSaveCustomLang: document.getElementById("btnSaveCustomLang") as HTMLButtonElement,
    geminiMdConflictBanner: document.getElementById("geminiMdConflictBanner")!,
    geminiMdConflictText: document.getElementById("geminiMdConflictText")!,
    skillsRestartBanner: document.getElementById("skillsRestartBanner")!,
    btnRestartForSkills: document.getElementById("btnRestartForSkills") as HTMLButtonElement,
    skillsGlobalError: document.getElementById("skillsGlobalError")!,
    skillsNoticeBanner: document.getElementById("skillsNoticeBanner"),
    skillsListView: document.getElementById("skillsListView")!,
    skillsSearchInput: document.getElementById("skillsSearchInput") as HTMLInputElement,
    btnAutoBootstrapSkills: document.getElementById("btnAutoBootstrapSkills") as HTMLButtonElement | null,
    btnRefreshSkills: document.getElementById("btnRefreshSkills") as HTMLButtonElement,
    btnAddSkill: document.getElementById("btnAddSkill") as HTMLButtonElement,
    skillsList: document.getElementById("skillsList")!,
    skillsEditorView: document.getElementById("skillsEditorView")!,
    btnSkillBack: document.getElementById("btnSkillBack") as HTMLButtonElement,
    skillEditorTitle: document.getElementById("skillEditorTitle")!,
    btnSkillOpenFile: document.getElementById("btnSkillOpenFile") as HTMLButtonElement,
    skillNameInput: document.getElementById("skillNameInput") as HTMLInputElement,
    skillNameHint: document.getElementById("skillNameHint")!,
    skillDescInput: document.getElementById("skillDescInput") as HTMLInputElement,
    skillBodyInput: document.getElementById("skillBodyInput") as HTMLTextAreaElement,
    skillEditorError: document.getElementById("skillEditorError")!,
    btnSkillDelete: document.getElementById("btnSkillDelete") as HTMLButtonElement,
    btnSkillCancel: document.getElementById("btnSkillCancel") as HTMLButtonElement,
    btnSkillSave: document.getElementById("btnSkillSave") as HTMLButtonElement,
    confirmDialogOverlay: document.getElementById("confirmDialogOverlay")!,
    confirmDialogTitle: document.getElementById("confirmDialogTitle")!,
    confirmDialogMessage: document.getElementById("confirmDialogMessage")!,
    btnConfirmCancel: document.getElementById("btnConfirmCancel") as HTMLButtonElement,
    btnConfirmOk: document.getElementById("btnConfirmOk") as HTMLButtonElement,
    btnNewChat: document.getElementById("btnNewChat") as HTMLButtonElement,
    btnRestart: document.getElementById("btnRestart")!,
    restartMenu: document.getElementById("restartMenu")!,
    btnRestartCli: document.getElementById("btnRestartCli")!,
    btnRestartExtension: document.getElementById("btnRestartExtension")!,
    btnReloadWindow: document.getElementById("btnReloadWindow")!,

    appShell: document.getElementById("app")!,
    timeline: document.getElementById("timeline")!,
    emptyState: document.getElementById("emptyState")!,
    emptyReadyView: document.getElementById("emptyReadyView") as HTMLElement | null,
    emptyBootView: document.getElementById("emptyBootView") as HTMLElement | null,
    bootCardSpinner: document.getElementById("bootCardSpinner") as HTMLElement | null,
    bootCardTitle: document.getElementById("bootCardTitle") as HTMLElement | null,
    bootCardStep: document.getElementById("bootCardStep") as HTMLElement | null,
    bootCardProgress: document.getElementById("bootCardProgress") as HTMLElement | null,
    bootCardHint: document.getElementById("bootCardHint") as HTMLElement | null,
    btnBootSwitchTeam: document.getElementById("btnBootSwitchTeam") as HTMLButtonElement | null,
    btnBootRetry: document.getElementById("btnBootRetry") as HTMLButtonElement | null,
    bootPendingBar: document.getElementById("bootPendingBar") as HTMLElement | null,
    bootPendingText: document.getElementById("bootPendingText") as HTMLElement | null,
    btnCancelBootPending: document.getElementById("btnCancelBootPending") as HTMLButtonElement | null,

    autocompletePopup: document.getElementById("autocompletePopup")!,
    composerResizeHandle: document.getElementById("composerResizeHandle")!,
    dropOverlay: document.getElementById("dropOverlay")!,
    permissionSlot: document.getElementById("permissionSlot"),
    queueTray: document.getElementById("queueTray"),
    attachmentTray: document.getElementById("attachmentTray")!,
    promptInput: document.getElementById("promptInput") as HTMLTextAreaElement,

    btnAttachMenu: document.getElementById("btnAttachMenu")!,
    attachMenu: document.getElementById("attachMenu")!,
    btnPickImage: document.getElementById("btnPickImage")!,
    btnAttachActive: document.getElementById("btnAttachActive")!,
    btnAttachSelection: document.getElementById("btnAttachSelection")!,
    imageFileInput: document.getElementById("imageFileInput") as HTMLInputElement,

    modePickerWrap: document.getElementById("modePickerWrap")!,
    modePickerBtn: document.getElementById("modePickerBtn") as HTMLButtonElement,
    modePickerIcon: document.getElementById("modePickerIcon")!,
    modePickerLabel: document.getElementById("modePickerLabel")!,
    modeMenu: document.getElementById("modeMenu")!,
    modelPickerWrap: document.getElementById("modelPickerWrap")!,
    modelPickerBtn: document.getElementById("modelPickerBtn") as HTMLButtonElement,
    modelPickerLabel: document.getElementById("modelPickerLabel")!,
    modelMenu: document.getElementById("modelMenu")!,
    teamLeadModelWrap: document.getElementById("teamLeadModelWrap") as HTMLElement | null,
    teamLeadModelBtn: document.getElementById("teamLeadModelBtn") as HTMLButtonElement | null,
    teamLeadModelLabel: document.getElementById("teamLeadModelLabel") as HTMLElement | null,
    teamLeadModelMenu: document.getElementById("teamLeadModelMenu") as HTMLElement | null,
    teamWorkerModelWrap: document.getElementById("teamWorkerModelWrap") as HTMLElement | null,
    teamWorkerModelBtn: document.getElementById("teamWorkerModelBtn") as HTMLButtonElement | null,
    teamWorkerModelLabel: document.getElementById("teamWorkerModelLabel") as HTMLElement | null,
    teamWorkerModelMenu: document.getElementById("teamWorkerModelMenu") as HTMLElement | null,
    btnSend: document.getElementById("btnSend") as HTMLButtonElement,
    btnStop: document.getElementById("btnStop") as HTMLButtonElement,
    imageLightbox: document.getElementById("imageLightbox")!,
    lightboxImg: document.getElementById("lightboxImg") as HTMLImageElement,

    processDrawer: document.getElementById("processDrawer")!,
    processDrawerBody: document.getElementById("processDrawerBody")!,
    btnRefreshProcesses: document.getElementById("btnRefreshProcesses")!,
    btnCloseProcessDrawer: document.getElementById("btnCloseProcessDrawer")!,
    processPhaseDot: document.getElementById("processPhaseDot")!,
    processPhaseText: document.getElementById("processPhaseText")!,
    processElapsed: document.getElementById("processElapsed")!,
    btnForceStopAll: document.getElementById("btnForceStopAll")!,
    btnQuickRestart: document.getElementById("btnQuickRestart")!,
    btnToggleProcessDrawer: document.getElementById("btnToggleProcessDrawer")!,
    processCountLabel: document.getElementById("processCountLabel")!,
    processDrawerChevron: document.getElementById("processDrawerChevron")!,

    permAllowWorkspace: document.getElementById("permAllowWorkspace") as HTMLInputElement | null,
    permAllowOutside: document.getElementById("permAllowOutside") as HTMLInputElement | null,
    permTurboScopeNote: document.getElementById("permTurboScopeNote") as HTMLElement | null,
    permAllowFileEdit: document.getElementById("permAllowFileEdit") as HTMLInputElement | null,
    permAllowFileDelete: document.getElementById("permAllowFileDelete") as HTMLInputElement | null,
    permDoFirstAskLess: document.getElementById("permDoFirstAskLess") as HTMLInputElement | null,
    btnDbReadonly: document.getElementById("btnDbReadonly") as HTMLButtonElement | null,
    btnDbReadwrite: document.getElementById("btnDbReadwrite") as HTMLButtonElement | null,
  };
}

export type WebviewDomRefs = ReturnType<typeof queryDomRefs>;

export interface WebviewState {
  currentStatus: ConnectionStatus;
  lastStatusMessage: string;
  bootSlowTimerId: number | null;
  isBootSlow: boolean;
  pendingPromptOnReady: PendingPromptOnReady | null;
  currentSessionId: string | null;
  currentModelId: string;
  availableModels: ModelOption[];
  availableModes: ModeOption[];
  currentModeIdState: string;
  sessions: SessionSummary[];
  slashCommands: SlashCommandInfo[];
  maxImageSizeMB: number;
  isStreaming: boolean;
  autoScroll: boolean;
  latestRuntime: ProcessRuntimeSnapshot | null;
  latestQuota: QuotaState | null;
  processDrawerOpen: boolean;
  processElapsedTimerId: number | null;
  killingPids: Set<number>;

  promptHistory: string[];
  historyIndex: number;
  draftPromptText: string;
  turnCounter: number;
  currentQueue: QueuedPromptSummary[];
  queuePaused: boolean;
  queueCollapsed: boolean;
  editingQueueId: string | null;
  editingQueueDraft: string;
  permissionQueue: PermissionRequestItem[];
  lastPermissionDismissedAt: number;

  permissionPolicyState: PermissionPolicy;
  replyLanguageState: ReplyLanguageSettings;
  skillsState: SkillsStateSnapshot;
  skillsNoticeTimerId: number | null;
  globalGeminiMdState: GlobalGeminiMdState;
  geminiMdSavedFlag: boolean;
  activeSettingsTab: "general" | "skills";
  pendingConfirmAction: (() => void) | null;
  skillEditorState: SkillEditorState;

  manualInputHeightPx: number | null;
  pendingImages: ImageAttachmentInput[];
  pendingTags: ContextTag[];
  activeTurn: ActiveTurnNodes | null;
  imeState: ImeGuardState;

  composerExecMode: "chat" | "harness";
  teamLeadModelId: string;
  teamWorkerModelId: string;
  checkpoints: ChatCheckpointSummary[];
  canRedoCheckpoint: boolean;
  pendingRevertCpId: string | null;

  chatViewMode: "history" | "detail";
  chatHistorySearchQuery: string;
  chatHistoryDateFilter: string;

  acState: AutocompleteState;
  searchReqCounter: number;
  latestSearchReqId: string;
  dragCounter: number;
  lastQuotaOpenRefreshAt: number;
}

export interface WebviewContext {
  dom: WebviewDomRefs;
  state: WebviewState;
  post: (msg: WebviewToExtensionMessage) => void;
  getUiLocale: () => UiLocale;
  formatNum: (n: number) => string;
  getThoughtTruncationPrefix: () => string;
  getTagDisplayIcon: (tag: ContextTag) => string;
  getModelDisplayLabel: (modelId: string) => string;
  openLightbox: (src: string) => void;
}

/**
 * Initialize the VS Code bridge, clear legacy persisted composer height,
 * and build the shared DOM/state context for all webview UI modules.
 */
export function createWebviewContext(): WebviewContext {
  const vscode = acquireVsCodeApi();
  const dom = queryDomRefs();

  // Always start on a single line instead of restoring a persisted manual height
  const savedUiState = (vscode.getState() as Record<string, unknown> | null) || null;
  if (savedUiState && "manualInputHeightPx" in savedUiState) {
    const cleanedState = { ...savedUiState };
    delete cleanedState.manualInputHeightPx;
    vscode.setState(cleanedState);
  }

  const state: WebviewState = {
    currentStatus: "stopped",
    lastStatusMessage: "",
    bootSlowTimerId: null,
    isBootSlow: false,
    pendingPromptOnReady: null,
    currentSessionId: null,
    currentModelId: "auto",
    availableModels: [],
    availableModes: [],
    currentModeIdState: "accept-edits",
    sessions: [],
    slashCommands: [],
    maxImageSizeMB: 5,
    isStreaming: false,
    autoScroll: true,
    latestRuntime: null,
    latestQuota: null,
    processDrawerOpen: false,
    processElapsedTimerId: null,
    killingPids: new Set<number>(),

    promptHistory: [],
    historyIndex: -1,
    draftPromptText: "",
    turnCounter: 0,
    currentQueue: [],
    queuePaused: false,
    queueCollapsed: false,
    editingQueueId: null,
    editingQueueDraft: "",
    permissionQueue: [],
    lastPermissionDismissedAt: 0,

    permissionPolicyState: {
      allowWorkspaceFiles: true,
      allowOutsideWorkspaceFiles: false,
      allowFileEdit: true,
      allowFileDelete: false,
      dbAccessMode: "readonly",
      doFirstAskLess: true,
    },
    replyLanguageState: {
      mode: "en",
      custom: "",
      geminiMdConflict: null,
    },
    skillsState: {
      hasWorkspace: false,
      skills: [],
      needsRestart: false,
    },
    skillsNoticeTimerId: null,
    globalGeminiMdState: {
      filePath: "~/.gemini/GEMINI.md",
      exists: false,
      languageRule: "*** Always respond in English.",
      fixedRules: [
        "*** Do not run any commands related to Prisma.",
        "*** Do not execute SQL queries, especially DELETE and UPDATE statements.",
      ],
      customRules: "",
      synced: false,
    },
    geminiMdSavedFlag: false,
    activeSettingsTab: "general",
    pendingConfirmAction: null,
    skillEditorState: { open: false, isNew: false },

    manualInputHeightPx: null,
    pendingImages: [],
    pendingTags: [],
    activeTurn: null,
    imeState: {
      isComposing: false,
      lastCompositionEndAt: 0,
    },

    composerExecMode: "chat",
    teamLeadModelId: "gemini-4-neon-medium",
    teamWorkerModelId: "gemini-helium-high",
    checkpoints: [],
    canRedoCheckpoint: false,
    pendingRevertCpId: null,

    chatViewMode: "history",
    chatHistorySearchQuery: "",
    chatHistoryDateFilter: "",

    acState: {
      mode: null,
      triggerStart: -1,
      selectedIndex: 0,
      items: [],
    },
    searchReqCounter: 0,
    latestSearchReqId: "",
    dragCounter: 0,
    lastQuotaOpenRefreshAt: 0,
  };

  const post = (msg: WebviewToExtensionMessage): void => {
    vscode.postMessage(msg);
  };

  const getUiLocale = (): UiLocale => resolveUiLocale(state.replyLanguageState.mode);

  const formatNum = (n: number): string => {
    const loc = getUiLocale();
    return n.toLocaleString(loc === "vi" ? "vi-VN" : loc === "ja" ? "ja-JP" : "en-US");
  };

  const getThoughtTruncationPrefix = (): string => t(getUiLocale(), "thoughtTruncated");

  const getTagDisplayIcon = (tag: ContextTag): string => {
    if (tag.kind === "folder") return "📁";
    if (tag.kind === "selection") return "✂";
    if (tag.mimeType === "application/pdf") return "📕";
    return "📄";
  };

  const getModelDisplayLabel = (modelId: string): string => {
    const found = state.availableModels.find((m) => m.modelId === modelId);
    return found?.displayName || found?.name || modelId || "auto";
  };

  const openLightbox = (src: string): void => {
    dom.lightboxImg.src = src;
    dom.imageLightbox.classList.remove("hidden");
  };

  return {
    dom,
    state,
    post,
    getUiLocale,
    formatNum,
    getThoughtTruncationPrefix,
    getTagDisplayIcon,
    getModelDisplayLabel,
    openLightbox,
  };
}
