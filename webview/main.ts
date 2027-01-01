import type {
  ConnectionStatus,
  ExtensionToWebviewMessage,
} from "../src/shared/types.js";
import { t, type UiMessageKey } from "../src/shared/i18n.js";
import { insertPathsIntoPromptText } from "../src/shared/pathUtils.js";
import { createHarnessPanelController } from "./harnessPanel.js";
import { createWebviewContext } from "./modules/state.js";
import { createPickersController } from "./modules/pickers.js";
import { createSettingsAndSkillsController } from "./modules/settingsAndSkills.js";
import { createAttachmentsAndDragDropController } from "./modules/attachmentsAndDragDrop.js";
import { createComposerAndQueueController } from "./modules/composerAndQueue.js";
import { createTimelineController } from "./modules/timeline.js";
import { createQuotaAndProcessController } from "./modules/quotaAndProcess.js";

const ctx = createWebviewContext();
const { dom, state, post, getUiLocale, openLightbox } = ctx;

// Wire UI controllers through explicit callbacks to avoid circular imports
let pickers!: ReturnType<typeof createPickersController>;
let settings!: ReturnType<typeof createSettingsAndSkillsController>;
let attachments!: ReturnType<typeof createAttachmentsAndDragDropController>;
let composer!: ReturnType<typeof createComposerAndQueueController>;
let timelineCtrl!: ReturnType<typeof createTimelineController>;
let quotaProc!: ReturnType<typeof createQuotaAndProcessController>;

const harnessPanel = createHarnessPanelController({
  timeline: dom.timeline,
  emptyState: dom.emptyState,
  post,
  getLocale: () => getUiLocale(),
  onOpenImage: (src) => openLightbox(src),
  onRunningChange: (running) => {
    if (state.composerExecMode === "harness") {
      dom.btnSend.disabled = running;
      dom.btnStop.classList.toggle("hidden", !running);
    }
    syncTopbarControls();
  },
  onHeaderStateChange: () => {
    syncTopbarControls();
  },
  scrollToBottom: () => {
    dom.timeline.scrollTop = dom.timeline.scrollHeight;
  },
});

function setChatViewMode(next: "history" | "detail"): void {
  state.chatViewMode = next;
  if (next === "history") {
    quotaProc.renderHistoryList();
  }
  syncTopbarControls();
}

function syncTopbarControls(): void {
  const isHarness = state.composerExecMode === "harness";
  const teamState = harnessPanel.getTopBarState();

  dom.appShell.classList.toggle("is-team-tab", isHarness);
  dom.appShell.classList.toggle("is-chat-history", !isHarness && state.chatViewMode === "history");

  dom.chatHistoryView?.classList.toggle("hidden", isHarness || state.chatViewMode !== "history");
  dom.timeline.classList.toggle("hidden", !isHarness && state.chatViewMode === "history");

  const showBack = isHarness ? teamState.showBack : state.chatViewMode === "detail";
  dom.btnBackToHistory?.classList.toggle("hidden", !showBack);
  dom.btnCheckpoints?.classList.toggle("hidden", isHarness || state.chatViewMode !== "detail");
  dom.teamTopControls?.classList.toggle("hidden", !isHarness);
  dom.teamSegToggle?.classList.toggle("hidden", !(isHarness && teamState.hasRun));
  dom.btnTeamSubGraph?.classList.toggle("is-active", teamState.subView === "graph");
  dom.btnTeamSubReport?.classList.toggle("is-active", teamState.subView === "report");
  dom.btnTeamSubConsole?.classList.toggle("is-active", teamState.subView === "console");
  if (dom.teamGovSlots) {
    dom.teamGovSlots.className = `h-gov-slots zone-${teamState.govZone}`;
    dom.teamGovSlots.title = teamState.govTooltip;
  }
  if (dom.teamSlotBars) {
    dom.teamSlotBars.innerHTML = teamState.slotBarsHtml;
  }
  if (dom.teamSlotLabel) {
    dom.teamSlotLabel.textContent = `${teamState.usedSlots}/${teamState.maxSlots}`;
  }

  dom.btnNewChat.classList.toggle("hidden", isHarness);
  const showTeamResume = isHarness && teamState.hasRun && teamState.canContinue;
  const showTeamStop = isHarness && teamState.running;
  dom.btnTeamResume?.classList.toggle("hidden", !showTeamResume);
  dom.btnTeamStop?.classList.toggle("hidden", !showTeamStop);
  dom.topbarSep?.classList.toggle("hidden", isHarness && !showTeamResume && !showTeamStop);
  dom.btnMenuTeamRefresh?.classList.toggle("hidden", !isHarness);
}

function syncComposerExecModeUI(): void {
  const isHarness = state.composerExecMode === "harness";
  dom.tabChat?.classList.toggle("is-active", !isHarness);
  dom.tabChat?.setAttribute("aria-selected", String(!isHarness));
  dom.tabTeam?.classList.toggle("is-active", isHarness);
  dom.tabTeam?.setAttribute("aria-selected", String(isHarness));
  dom.modelPickerWrap.classList.toggle("hidden", isHarness);
  dom.teamLeadModelWrap?.classList.toggle("hidden", !isHarness);
  dom.teamWorkerModelWrap?.classList.toggle("hidden", !isHarness);
  if (isHarness) {
    dom.attachMenu.classList.add("hidden");
    pickers.closeModelMenu();
  } else {
    pickers.closeTeamModelMenus();
    quotaProc.renderHistoryList();
  }
  dom.composerCard?.classList.toggle("is-harness-mode", isHarness);
  dom.promptInput.placeholder = t(
    getUiLocale(),
    isHarness ? "composerModeHarnessPlaceholder" : "composerPlaceholder"
  );
  harnessPanel.setHarnessModeActive(isHarness);
  syncTopbarControls();
  composer.renderCheckpointDock();
  syncCliReadinessUI();
  if (isHarness) {
    dom.btnSend.disabled = harnessPanel.isRunning();
    dom.btnStop.classList.toggle("hidden", !harnessPanel.isRunning());
  } else {
    dom.btnStop.classList.toggle("hidden", !state.isStreaming);
  }
}

function setStreamingState(streaming: boolean, runningLabel?: string): void {
  state.isStreaming = streaming;
  syncCliReadinessUI();
  if (streaming) {
    dom.btnSend.classList.remove("hidden");
    dom.btnSend.classList.add("is-queue");
    dom.btnSend.title = t(getUiLocale(), "sendBtnTitle");
    dom.btnStop.classList.remove("hidden");
    dom.btnStop.title = t(getUiLocale(), "phaseCancelling");
  } else {
    dom.btnSend.classList.remove("hidden");
    dom.btnSend.classList.remove("is-queue");
    dom.btnSend.title = t(getUiLocale(), "sendBtnTitle");
    dom.btnStop.classList.toggle(
      "hidden",
      !(state.composerExecMode === "harness" && harnessPanel.isRunning())
    );
    dom.btnStop.title = t(getUiLocale(), "stopBtnTitle");
  }
  quotaProc.updateActiveModelIndicator(runningLabel);
  if (state.currentQueue.length > 0 && state.queuePaused) {
    composer.renderQueueTray();
  }
  if (state.latestRuntime) {
    quotaProc.updateProcessElapsedAndButtons(state.latestRuntime);
  }
}

function renderBootPendingBar(): void {
  if (!dom.bootPendingBar || !dom.bootPendingText || !dom.btnCancelBootPending) return;
  const loc = getUiLocale();
  if (!state.pendingPromptOnReady || state.composerExecMode === "harness") {
    dom.bootPendingBar.classList.add("hidden");
    dom.bootPendingText.textContent = "";
    return;
  }
  const preview = state.pendingPromptOnReady.text.trim().replace(/\s+/g, " ");
  const shortPreview = preview.length > 48 ? `${preview.slice(0, 48)}…` : preview;
  const attachmentCount =
    state.pendingPromptOnReady.images.length + state.pendingPromptOnReady.tags.length;
  const suffix = shortPreview
    ? `: "${shortPreview}"`
    : attachmentCount > 0
    ? ` (${attachmentCount})`
    : "";
  dom.bootPendingText.textContent = `${t(loc, "bootPendingSendLabel")}${suffix}`;
  dom.btnCancelBootPending.textContent = t(loc, "bootCancelPendingBtn");
  const sp = dom.bootPendingBar.querySelector<HTMLElement>(".boot-spinner");
  if (sp) {
    sp.classList.toggle("hidden", state.currentStatus !== "starting");
  }
  dom.bootPendingBar.classList.remove("hidden");
}

function syncCliReadinessUI(): void {
  const loc = getUiLocale();
  const isHarness = state.composerExecMode === "harness";
  const isStarting = state.currentStatus === "starting";
  const isError = state.currentStatus === "error";
  const isStopped = state.currentStatus === "stopped";
  const isReady = state.currentStatus === "ready";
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

  setBtnLocked(dom.btnNewChat, lockChatControls, t(loc, "btnNewChatTitle"));
  setBtnLocked(dom.modelPickerBtn, lockChatControls, t(loc, "modelPickerTitle"));
  setBtnLocked(dom.modePickerBtn, lockChatControls, t(loc, "modePickerTitle"));

  if (lockChatControls) {
    pickers.closeModelMenu();
    pickers.closeModeMenu();
  }

  dom.composerCard?.classList.toggle("is-cli-booting", !isHarness && isStarting);
  if (!isHarness) {
    dom.promptInput.placeholder = isStarting
      ? t(loc, "bootComposerPlaceholder")
      : t(loc, "composerPlaceholder");
  }
  dom.btnSend.disabled = isHarness ? harnessPanel.isRunning() : !(isReady || isStarting);

  if (dom.emptyReadyView && dom.emptyBootView) {
    const showBootCard = !isReady;
    dom.emptyReadyView.classList.toggle("hidden", showBootCard);
    dom.emptyBootView.classList.toggle("hidden", !showBootCard);
    dom.emptyBootView.classList.toggle("is-error", isError || isStopped);
    if (dom.bootCardSpinner) {
      dom.bootCardSpinner.classList.toggle("hidden", !isStarting);
    }
    if (dom.bootCardProgress) {
      dom.bootCardProgress.classList.toggle("hidden", !isStarting);
    }
    if (dom.bootCardTitle) {
      dom.bootCardTitle.textContent = isStarting
        ? t(loc, "bootCardTitle")
        : t(loc, "bootCardErrorTitle");
    }
    if (dom.bootCardStep) {
      dom.bootCardStep.textContent = isStarting
        ? state.lastStatusMessage || t(loc, "bootStep1")
        : state.lastStatusMessage || t(loc, isError ? "phaseError" : "phaseStopped");
    }
    if (dom.bootCardHint) {
      dom.bootCardHint.textContent = t(loc, "bootCardTeamHint");
    }
    if (dom.btnBootSwitchTeam) {
      dom.btnBootSwitchTeam.textContent = t(loc, "bootSwitchTeamBtn");
    }
    if (dom.btnBootRetry) {
      dom.btnBootRetry.textContent = t(loc, "bootRetryBtn");
      dom.btnBootRetry.classList.toggle("hidden", isStarting && !state.isBootSlow);
    }
  }

  if (isReady) {
    dom.statusBanner.className = "status-banner hidden";
    dom.statusBanner.textContent = "";
  } else {
    dom.statusBanner.className = `status-banner ${
      isStarting ? "is-starting" : isError ? "error" : "is-stopped"
    }`;
    dom.statusBanner.textContent = "";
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
      ? state.lastStatusMessage || t(loc, "phaseStarting")
      : state.lastStatusMessage || t(loc, isError ? "phaseError" : "phaseStopped");
    row.appendChild(txt);

    if (isError || isStopped || (isStarting && state.isBootSlow)) {
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "mini-btn status-banner-btn";
      retryBtn.textContent = t(loc, "bootRetryBtn");
      retryBtn.addEventListener("click", () => {
        post({ type: "restartCli" });
      });
      row.appendChild(retryBtn);
    }

    dom.statusBanner.appendChild(row);

    if (isStarting) {
      const track = document.createElement("div");
      track.className = "status-banner-progress";
      const bar = document.createElement("span");
      bar.className = "boot-progress-bar";
      track.appendChild(bar);
      dom.statusBanner.appendChild(track);
    }
  }

  renderBootPendingBar();
}

function updateConnectionStatus(status: ConnectionStatus, message?: string): void {
  state.currentStatus = status;
  state.lastStatusMessage = message || "";

  if (status === "starting") {
    if (state.bootSlowTimerId === null) {
      state.isBootSlow = false;
      state.bootSlowTimerId = window.setTimeout(() => {
        state.bootSlowTimerId = null;
        if (state.currentStatus === "starting") {
          state.isBootSlow = true;
          syncCliReadinessUI();
        }
      }, 12000);
    }
  } else {
    if (state.bootSlowTimerId !== null) {
      clearTimeout(state.bootSlowTimerId);
      state.bootSlowTimerId = null;
    }
    state.isBootSlow = false;
  }

  if (!state.latestRuntime) {
    dom.processPhaseDot.className = `process-phase-dot ${
      status === "ready" ? "ready" : status === "starting" ? "warn" : status === "error" ? "error" : "stopped"
    }`;
    dom.processPhaseText.textContent =
      status === "ready"
        ? t(getUiLocale(), "phaseChipIdle")
        : status === "starting"
        ? t(getUiLocale(), "phaseChipStarting")
        : status === "error"
        ? t(getUiLocale(), "phaseChipError")
        : t(getUiLocale(), "phaseChipStopped");
  }
  quotaProc.updateActiveModelIndicator();

  if (status === "stopped" || status === "error") {
    timelineCtrl.clearPermissionQueue();
  }
  if ((status === "stopped" || status === "error") && state.isStreaming) {
    timelineCtrl.finishAssistantTurn("error", message || t(getUiLocale(), "phaseStopped"));
  }
  if (state.currentQueue.length > 0 && state.queuePaused) {
    composer.renderQueueTray();
  }

  syncCliReadinessUI();

  if (status === "ready" && state.pendingPromptOnReady) {
    const queued = state.pendingPromptOnReady;
    state.pendingPromptOnReady = null;
    renderBootPendingBar();
    composer.recordHistory(queued.text.trim());
    post({
      type: "sendPrompt",
      text: queued.text,
      images: queued.images,
      tags: queued.tags,
    });
  }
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

  pickers.renderModePicker();
  pickers.renderModelPicker();
  pickers.renderTeamModelPickers();
  settings.renderGlobalGeminiMdUI();
  settings.renderSkillsUI();
  quotaProc.renderHistoryList();
  composer.renderQueueTray();
  composer.renderCheckpointsUI();
  if (state.latestQuota) {
    quotaProc.renderQuota(state.latestQuota);
  } else {
    const wk = t(loc, "quotaWeeklyShort");
    dom.quotaGem5hWrap.dataset.tooltip = "Gemini 5h: ...";
    dom.quotaGem1wWrap.dataset.tooltip = `Gemini ${wk}: ...`;
    dom.quotaCla5hWrap.dataset.tooltip = "Claude 5h: ...";
    dom.quotaCla1wWrap.dataset.tooltip = `Claude ${wk}: ...`;
  }
  if (state.latestRuntime) quotaProc.renderProcessStatus(state.latestRuntime);
  syncComposerExecModeUI();
  syncCliReadinessUI();
  harnessPanel.rerender();
}

// Instantiate all feature controllers
pickers = createPickersController(ctx, {
  renderReplyLanguageUI: () => settings.renderReplyLanguageUI(),
  applyUiLocaleToDom,
  closeAllOverlays: () => settings.closeAllOverlays(),
  openSettingsPanel: (tab, skipGeminiMdRefresh) => settings.openSettingsPanel(tab, skipGeminiMdRefresh),
  updateActiveModelIndicator: (runningLabel) => quotaProc.updateActiveModelIndicator(runningLabel),
  isHarnessRunning: () => harnessPanel.isRunning(),
  showHarnessNotice: (message, level) => harnessPanel.showNotice(message, level),
});

settings = createSettingsAndSkillsController(ctx, {
  getLangDisplayLabel: (mode) => pickers.getLangDisplayLabel(mode),
  renderLangPicker: () => pickers.renderLangPicker(),
  closeModeMenu: () => pickers.closeModeMenu(),
  closeModelMenu: () => pickers.closeModelMenu(),
  closeTeamModelMenus: () => pickers.closeTeamModelMenus(),
  closeLangMenu: () => pickers.closeLangMenu(),
  applyUiLocaleToDom,
  renderCheckpointsUI: () => composer.renderCheckpointsUI(),
  renderQuota: () => {
    if (state.latestQuota) quotaProc.renderQuota(state.latestQuota);
  },
  bootstrapHarnessSkills: () => harnessPanel.bootstrapSkills(),
});

attachments = createAttachmentsAndDragDropController(ctx, {
  showActiveTabNotice: (message, level) => timelineCtrl.showActiveTabNotice(message, level),
  closeModeMenu: () => pickers.closeModeMenu(),
  closeModelMenu: () => pickers.closeModelMenu(),
  closeTeamModelMenus: () => pickers.closeTeamModelMenus(),
  closeLangMenu: () => pickers.closeLangMenu(),
});

composer = createComposerAndQueueController(ctx, {
  addContextTag: (tag) => attachments.addContextTag(tag),
  renderAttachmentTray: () => attachments.renderAttachmentTray(),
  closeAllPopovers: () => settings.closeAllPopovers(),
  setChatViewMode,
  renderBootPendingBar,
  appendSystemNotice: (message, level) => timelineCtrl.appendSystemNotice(message, level),
  isHarnessRunning: () => harnessPanel.isRunning(),
  showHarnessNotice: (message, level) => harnessPanel.showNotice(message, level),
});

timelineCtrl = createTimelineController(ctx, {
  setStreamingState,
  openRevertConfirmDock: (cpId) => composer.openRevertConfirmDock(cpId),
  showSkillsNotice: (message, level) => settings.showSkillsNotice(message, level),
  rerenderHarness: () => harnessPanel.rerender(),
  showHarnessNotice: (message, level) => harnessPanel.showNotice(message, level),
});

quotaProc = createQuotaAndProcessController(ctx, {
  closeAllOverlays: () => settings.closeAllOverlays(),
  setChatViewMode,
});

// Bind topbar, tab switching, and boot action listeners
dom.btnNewChat.addEventListener("click", () => {
  settings.closeAllOverlays();
  setChatViewMode("detail");
  post({ type: "newSession" });
});

dom.btnBackToHistory?.addEventListener("click", () => {
  settings.closeAllPopovers();
  if (state.composerExecMode === "harness") {
    harnessPanel.closeRunView();
  } else {
    setChatViewMode("history");
  }
});

dom.btnTeamSubGraph?.addEventListener("click", () => harnessPanel.setSubView("graph"));
dom.btnTeamSubReport?.addEventListener("click", () => harnessPanel.setSubView("report"));
dom.btnTeamSubConsole?.addEventListener("click", () => harnessPanel.setSubView("console"));
dom.btnTeamResume?.addEventListener("click", () => harnessPanel.resumeActiveRun());
dom.btnTeamStop?.addEventListener("click", () => harnessPanel.stopAll());
dom.btnMenuTeamRefresh?.addEventListener("click", () => {
  settings.closeAllPopovers();
  harnessPanel.refresh();
});

dom.tabChat?.addEventListener("click", () => {
  settings.closeAllOverlays();
  if (state.composerExecMode !== "chat") {
    state.composerExecMode = "chat";
    syncComposerExecModeUI();
  }
  dom.promptInput.focus();
});

dom.tabTeam?.addEventListener("click", () => {
  settings.closeAllOverlays();
  if (state.composerExecMode !== "harness") {
    state.composerExecMode = "harness";
    syncComposerExecModeUI();
  }
  dom.promptInput.focus();
});

dom.btnBootSwitchTeam?.addEventListener("click", () => {
  settings.closeAllOverlays();
  if (state.composerExecMode !== "harness") {
    state.composerExecMode = "harness";
    syncComposerExecModeUI();
  }
  dom.promptInput.focus();
});

dom.btnBootRetry?.addEventListener("click", () => {
  post({ type: "restartCli" });
});

dom.btnCancelBootPending?.addEventListener("click", () => {
  if (!state.pendingPromptOnReady) return;
  dom.promptInput.value = state.pendingPromptOnReady.text;
  state.pendingImages = [...state.pendingPromptOnReady.images];
  state.pendingTags = [...state.pendingPromptOnReady.tags];
  state.pendingPromptOnReady = null;
  attachments.renderAttachmentTray();
  composer.resizeTextarea();
  renderBootPendingBar();
  dom.promptInput.focus();
});

// Bind listeners inside every UI module
timelineCtrl.bindEvents();
attachments.bindEvents();
composer.bindEvents();
pickers.bindEvents();
settings.bindEvents();
quotaProc.bindEvents();

// Extension host IPC message dispatcher
window.addEventListener("message", (event: MessageEvent<ExtensionToWebviewMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case "initState": {
      state.currentSessionId = msg.sessionId;
      state.sessions = msg.sessions;
      state.slashCommands = msg.slashCommands;
      state.maxImageSizeMB = msg.maxImageSizeMB;
      updateConnectionStatus(msg.status, msg.statusMessage);
      pickers.renderModelAndModeSelects(
        msg.models,
        msg.currentModelId,
        msg.modes,
        msg.currentModeId
      );
      quotaProc.renderQuota(msg.quota);
      quotaProc.renderProcessStatus(msg.runtime);
      state.replyLanguageState = msg.replyLanguage;
      state.globalGeminiMdState = msg.globalGeminiMd;
      state.skillsState = msg.skillsState;
      if (msg.permissionPolicy) {
        state.permissionPolicyState = msg.permissionPolicy;
        settings.renderPermissionPolicyUI();
      }
      settings.renderReplyLanguageUI();
      applyUiLocaleToDom();
      settings.renderFolderTrustBanner(msg.folderTrust);
      if (msg.orchestratorState?.leadModel) state.teamLeadModelId = msg.orchestratorState.leadModel;
      if (msg.orchestratorState?.workerModel) state.teamWorkerModelId = msg.orchestratorState.workerModel;
      pickers.renderTeamModelPickers();
      harnessPanel.applyState(msg.orchestratorState);
      quotaProc.renderHistoryList();
      syncTopbarControls();
      if (msg.promptQueue) {
        state.currentQueue = msg.promptQueue;
        state.queuePaused = Boolean(msg.queuePaused);
        composer.renderQueueTray();
      }
      if (msg.checkpoints) {
        state.checkpoints = msg.checkpoints;
        state.canRedoCheckpoint = Boolean(msg.canRedoCheckpoint);
        composer.renderCheckpointsUI();
      }
      break;
    }
    case "checkpointsUpdated": {
      state.checkpoints = msg.checkpoints;
      state.canRedoCheckpoint = msg.canRedo;
      composer.renderCheckpointsUI();
      break;
    }
    case "checkpointReverted": {
      if (msg.mode === "files_and_prompt" && msg.promptText) {
        dom.promptInput.value = msg.promptText;
        composer.resizeTextarea();
        dom.promptInput.focus();
      }
      const loc = getUiLocale();
      timelineCtrl.appendSystemNotice(
        loc === "vi"
          ? `Đã khôi phục ${msg.restored.length} file${msg.deleted.length ? `, xóa ${msg.deleted.length} file mới` : ""}.`
          : loc === "ja"
          ? `${msg.restored.length} 件を復元${msg.deleted.length ? `、新規 ${msg.deleted.length} 件を削除` : ""}しました。`
          : `Restored ${msg.restored.length} file(s)${msg.deleted.length ? `, deleted ${msg.deleted.length} new file(s)` : ""}.`
      );
      break;
    }
    case "queueUpdated": {
      state.currentQueue = msg.queue;
      state.queuePaused = Boolean(msg.paused);
      composer.renderQueueTray();
      break;
    }
    case "folderTrustUpdated": {
      settings.renderFolderTrustBanner(msg.folderTrust);
      break;
    }
    case "orchestratorStateUpdated": {
      if (msg.orchestratorState?.leadModel) state.teamLeadModelId = msg.orchestratorState.leadModel;
      if (msg.orchestratorState?.workerModel) state.teamWorkerModelId = msg.orchestratorState.workerModel;
      pickers.renderTeamModelPickers();
      harnessPanel.applyState(msg.orchestratorState);
      syncTopbarControls();
      break;
    }
    case "globalGeminiMdUpdated": {
      state.globalGeminiMdState = msg.globalGeminiMd;
      if (msg.saved) {
        state.geminiMdSavedFlag = true;
        settings.hideGeminiMdError();
      }
      settings.renderGlobalGeminiMdUI();
      break;
    }
    case "globalGeminiMdError": {
      state.geminiMdSavedFlag = false;
      dom.geminiMdSavedBanner.classList.add("hidden");
      dom.btnSaveGeminiMd.disabled = false;
      dom.btnSaveGeminiMd.textContent = state.globalGeminiMdState.synced
        ? t(getUiLocale(), "saveBtn")
        : t(getUiLocale(), "saveSyncBtn");
      settings.showGeminiMdError(msg.message);
      break;
    }
    case "replyLanguageUpdated": {
      state.replyLanguageState = msg.replyLanguage;
      settings.renderReplyLanguageUI();
      applyUiLocaleToDom();
      break;
    }
    case "permissionPolicyUpdated": {
      state.permissionPolicyState = msg.permissionPolicy;
      settings.renderPermissionPolicyUI();
      break;
    }
    case "skillsUpdated": {
      state.skillsState = msg.skillsState;
      settings.renderSkillsUI();
      if (
        state.skillEditorState.open &&
        !state.skillEditorState.isNew &&
        !state.skillsState.skills.some(
          (s) =>
            s.source === state.skillEditorState.source &&
            s.dirName === state.skillEditorState.dirName
        )
      ) {
        settings.closeSkillEditor();
      }
      break;
    }
    case "skillDetailLoaded": {
      if (msg.skill) {
        settings.openSkillEditorExisting(msg.skill);
      } else {
        timelineCtrl.appendSystemNotice(msg.error || t(getUiLocale(), "skillLoadError"));
      }
      break;
    }
    case "skillSaved": {
      state.skillsState = msg.skillsState;
      dom.btnSkillSave.disabled = false;
      dom.btnSkillSave.textContent = t(getUiLocale(), "skillEditorSaveBtn");
      settings.renderSkillsUI();
      settings.closeSkillEditor();
      break;
    }
    case "skillSaveError": {
      dom.btnSkillSave.disabled = false;
      dom.btnSkillSave.textContent = state.skillEditorState.isNew
        ? t(getUiLocale(), "skillEditorCreateBtn")
        : t(getUiLocale(), "skillEditorSaveBtn");
      settings.showSkillEditorError(msg.message);
      break;
    }
    case "connectionStatus": {
      updateConnectionStatus(msg.status, msg.message);
      if (msg.status !== "starting") {
        dom.btnRestartForGeminiMd.disabled = false;
        dom.btnRestartForGeminiMd.textContent = t(getUiLocale(), "restartBtn");
        dom.btnRestartForSkills.disabled = false;
        dom.btnRestartForSkills.textContent = t(getUiLocale(), "skillsRestartBtn");
      }
      if (msg.status === "ready" && state.geminiMdSavedFlag) {
        state.geminiMdSavedFlag = false;
        dom.geminiMdSavedBanner.classList.add("hidden");
      }
      break;
    }
    case "processStatusUpdate": {
      if (!msg.runtime.acpPid) {
        state.killingPids.clear();
      }
      quotaProc.renderProcessStatus(msg.runtime);
      break;
    }
    case "childProcessKillDone": {
      state.killingPids.delete(msg.pid);
      if (state.processDrawerOpen && state.latestRuntime) {
        quotaProc.renderProcessDrawer(state.latestRuntime);
      }
      break;
    }
    case "sessionChanged": {
      state.currentSessionId = msg.sessionId;
      state.sessions = msg.sessions;
      state.slashCommands = msg.slashCommands;
      pickers.renderModelAndModeSelects(
        msg.models,
        msg.currentModelId,
        msg.modes,
        msg.currentModeId
      );
      if (msg.resetTimeline) {
        timelineCtrl.clearTimeline();
      }
      quotaProc.renderHistoryList();
      syncTopbarControls();
      break;
    }
    case "sessionsUpdated": {
      state.sessions = msg.sessions;
      quotaProc.renderHistoryList();
      break;
    }
    case "userEcho": {
      if (state.composerExecMode === "chat" && state.chatViewMode !== "detail") {
        setChatViewMode("detail");
      }
      timelineCtrl.appendUserEcho(msg.text, msg.images, msg.tags, msg.checkpointId);
      break;
    }
    case "assistantStart": {
      timelineCtrl.startAssistantTurn(msg.modelId, msg.modelLabel);
      break;
    }
    case "thoughtChunk": {
      timelineCtrl.appendThoughtChunk(msg.text);
      break;
    }
    case "messageChunk": {
      timelineCtrl.appendMessageChunk(msg.text);
      break;
    }
    case "toolCallUpdate": {
      timelineCtrl.upsertToolCall(msg.toolCall);
      break;
    }
    case "planUpdate": {
      timelineCtrl.updatePlanCard(msg.entries);
      break;
    }
    case "commandsUpdate": {
      state.slashCommands = msg.commands;
      break;
    }
    case "modeUpdated": {
      state.currentModeIdState = msg.modeId;
      pickers.renderModePicker();
      break;
    }
    case "modelUpdated": {
      state.currentModelId = msg.modelId;
      pickers.renderModelPicker();
      quotaProc.updateActiveModelIndicator();
      break;
    }
    case "permissionRequest": {
      timelineCtrl.appendPermissionCard(msg.request);
      break;
    }
    case "turnComplete": {
      timelineCtrl.finishAssistantTurn(
        msg.stopReason,
        msg.error,
        msg.modelsUsed,
        msg.turnTokens,
        msg.changedFiles
      );
      break;
    }
    case "quotaUpdated": {
      quotaProc.renderQuota(msg.quota);
      break;
    }
    case "workspaceSearchResults": {
      if (msg.requestId !== state.latestSearchReqId || state.acState.mode !== "at") return;
      state.acState.items = msg.items.map((item) => ({ type: "workspace", item }));
      state.acState.selectedIndex = 0;
      composer.renderAutocompletePopup();
      break;
    }
    case "composerAddTag": {
      attachments.addContextTag(msg.tag);
      dom.promptInput.focus();
      break;
    }
    case "composerAddImage": {
      const isDup = state.pendingImages.some(
        (img) =>
          img.name === msg.image.name &&
          img.sizeBytes === msg.image.sizeBytes &&
          img.data === msg.image.data
      );
      if (!isDup) {
        state.pendingImages.push(msg.image);
        attachments.renderAttachmentTray();
      }
      dom.promptInput.focus();
      break;
    }
    case "insertPromptPaths": {
      const start = dom.promptInput.selectionStart ?? dom.promptInput.value.length;
      const end = dom.promptInput.selectionEnd ?? dom.promptInput.value.length;
      const { nextValue, nextCursor } = insertPathsIntoPromptText(
        dom.promptInput.value,
        start,
        end,
        msg.paths
      );
      dom.promptInput.value = nextValue;
      dom.promptInput.setSelectionRange(nextCursor, nextCursor);
      state.historyIndex = -1;
      state.draftPromptText = "";
      composer.resizeTextarea();
      composer.closeAutocomplete();
      dom.promptInput.focus();
      break;
    }
    case "notify": {
      timelineCtrl.showActiveTabNotice(msg.message, msg.level);
      break;
    }
  }
});

// Notify extension host that the webview DOM is ready
composer.resizeTextarea();
post({ type: "ready" });
