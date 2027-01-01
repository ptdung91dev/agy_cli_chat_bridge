import type {
  FolderTrustState,
  ReplyLanguageMode,
  WorkspaceSkillDetail,
  WorkspaceSkillSource,
} from "../../src/shared/types.js";
import { t } from "../../src/shared/i18n.js";
import { isImeComposingEnter } from "../imeGuard.js";
import { escapeHtml } from "../shared/domUtils.js";
import type { NoticeLevel, WebviewContext } from "./state.js";

export interface SettingsAndSkillsCallbacks {
  getLangDisplayLabel: (mode: ReplyLanguageMode) => string;
  renderLangPicker: () => void;
  closeModeMenu: () => void;
  closeModelMenu: () => void;
  closeTeamModelMenus: () => void;
  closeLangMenu: () => void;
  applyUiLocaleToDom: () => void;
  renderCheckpointsUI: () => void;
  renderQuota: () => void;
  bootstrapHarnessSkills: () => void;
}

export function createSettingsAndSkillsController(
  ctx: WebviewContext,
  callbacks: SettingsAndSkillsCallbacks
) {
  const { dom, state, post, getUiLocale } = ctx;

  function renderPermissionPolicyUI(): void {
    const turboActive = state.permissionPolicyState.turboNoQuestion === true;
    if (dom.permAllowWorkspace) {
      dom.permAllowWorkspace.checked = turboActive ? true : state.permissionPolicyState.allowWorkspaceFiles;
      dom.permAllowWorkspace.disabled = turboActive;
    }
    if (dom.permAllowOutside) {
      dom.permAllowOutside.checked = turboActive ? true : state.permissionPolicyState.allowOutsideWorkspaceFiles;
      dom.permAllowOutside.disabled = turboActive;
    }
    dom.permTurboScopeNote?.classList.toggle("hidden", !turboActive);
    if (dom.permAllowFileEdit) dom.permAllowFileEdit.checked = state.permissionPolicyState.allowFileEdit !== false;
    if (dom.permAllowFileDelete) dom.permAllowFileDelete.checked = state.permissionPolicyState.allowFileDelete === true;
    if (dom.permDoFirstAskLess) dom.permDoFirstAskLess.checked = state.permissionPolicyState.doFirstAskLess !== false;
    const isRw = state.permissionPolicyState.dbAccessMode === "readwrite";
    dom.btnDbReadonly?.classList.toggle("is-active", !isRw);
    dom.btnDbReadwrite?.classList.toggle("is-active", isRw);
  }

  function renderFolderTrustBanner(trust: FolderTrustState): void {
    const shouldShow =
      Boolean(trust.featureEnabled && trust.workspaceRoot && !trust.isTrusted && !trust.dismissed);
    dom.folderTrustBanner.classList.toggle("hidden", !shouldShow);
    dom.btnTrustFolder.disabled = false;
    dom.btnTrustParent.disabled = false;
    if (!shouldShow) {
      return;
    }

    dom.folderTrustPath.textContent = trust.workspaceRoot || "";
    dom.folderTrustVscodeNote.classList.toggle("hidden", Boolean(trust.vscodeTrusted));

    if (trust.parentPath) {
      dom.btnTrustParent.classList.remove("hidden");
      dom.btnTrustParent.title = t(getUiLocale(), "trustParentBtnTitle", { path: trust.parentPath });
    } else {
      dom.btnTrustParent.classList.add("hidden");
      dom.btnTrustParent.title = "";
    }

    if (trust.error) {
      dom.folderTrustError.textContent = trust.error;
      dom.folderTrustError.classList.remove("hidden");
    } else {
      dom.folderTrustError.textContent = "";
      dom.folderTrustError.classList.add("hidden");
    }
  }

  function showGeminiMdError(message: string): void {
    dom.geminiMdErrorBox.textContent = message;
    dom.geminiMdErrorBox.classList.remove("hidden");
  }

  function hideGeminiMdError(): void {
    dom.geminiMdErrorBox.textContent = "";
    dom.geminiMdErrorBox.classList.add("hidden");
  }

  function renderGlobalGeminiMdUI(): void {
    dom.geminiMdLangBadge.textContent = callbacks.getLangDisplayLabel(state.replyLanguageState.mode);

    const unsynced = !state.globalGeminiMdState.synced;
    dom.geminiMdUnsyncedDot.classList.toggle("hidden", !unsynced);
    dom.geminiMdSyncBadge.classList.toggle("hidden", !unsynced);

    const lockedLines: string[] = [];
    if (state.globalGeminiMdState.languageRule) {
      lockedLines.push(state.globalGeminiMdState.languageRule);
    }
    lockedLines.push(...state.globalGeminiMdState.fixedRules);
    dom.geminiMdLockedRules.innerHTML = lockedLines
      .map((line) => `<div class="geminimd-locked-line">${escapeHtml(line)}</div>`)
      .join("");

    if (document.activeElement !== dom.geminiMdCustomRulesInput) {
      dom.geminiMdCustomRulesInput.value = state.globalGeminiMdState.customRules || "";
    }

    dom.btnSaveGeminiMd.disabled = false;
    dom.btnSaveGeminiMd.textContent = state.globalGeminiMdState.synced
      ? t(getUiLocale(), "saveBtn")
      : t(getUiLocale(), "saveSyncBtn");
    dom.btnRestartForGeminiMd.disabled = false;
    dom.btnRestartForGeminiMd.textContent = t(getUiLocale(), "restartBtn");
    dom.geminiMdSavedBanner.classList.toggle("hidden", !state.geminiMdSavedFlag);

    if (state.globalGeminiMdState.error) {
      showGeminiMdError(state.globalGeminiMdState.error);
    } else {
      hideGeminiMdError();
    }
  }

  function renderReplyLanguageUI(): void {
    callbacks.renderLangPicker();
    dom.settingsLanguageSelect.value = state.replyLanguageState.mode;
    const isCustom = state.replyLanguageState.mode === "custom";
    dom.settingsCustomLangWrap.classList.toggle("hidden", !isCustom);
    if (document.activeElement !== dom.settingsCustomLangInput) {
      dom.settingsCustomLangInput.value = state.replyLanguageState.custom || "";
    }
    const conflict = state.replyLanguageState.geminiMdConflict;
    if (conflict) {
      dom.geminiMdConflictText.textContent = t(getUiLocale(), "langConflictBanner", { conflict });
      dom.geminiMdConflictBanner.classList.remove("hidden");
    } else {
      dom.geminiMdConflictBanner.classList.add("hidden");
    }
  }

  function showSkillsNotice(message: string, level: NoticeLevel = "info"): void {
    const banner = dom.skillsNoticeBanner;
    if (!banner) return;
    if (state.skillsNoticeTimerId !== null) {
      clearTimeout(state.skillsNoticeTimerId);
      state.skillsNoticeTimerId = null;
    }
    banner.textContent = message;
    banner.classList.remove("hidden", "lv-info", "lv-warn", "lv-error");
    banner.classList.add(`lv-${level}`);
    if (level === "info") {
      state.skillsNoticeTimerId = window.setTimeout(() => {
        banner.classList.add("hidden");
        state.skillsNoticeTimerId = null;
      }, 5500);
    }
  }

  function renderSkillsUI(): void {
    dom.skillsTabCount.textContent = String(state.skillsState.skills.length);
    dom.btnAddSkill.disabled = !state.skillsState.hasWorkspace;
    dom.skillsSearchInput.disabled = !state.skillsState.hasWorkspace;

    dom.btnRestartForSkills.disabled = false;
    dom.btnRestartForSkills.textContent = t(getUiLocale(), "skillsRestartBtn");
    dom.skillsRestartBanner.classList.toggle("hidden", !state.skillsState.needsRestart);

    if (state.skillsState.error) {
      dom.skillsGlobalError.textContent = state.skillsState.error;
      dom.skillsGlobalError.classList.remove("hidden");
    } else {
      dom.skillsGlobalError.classList.add("hidden");
    }

    renderSkillsList();
  }

  function renderSkillsList(): void {
    const loc = getUiLocale();
    if (!state.skillsState.hasWorkspace) {
      dom.skillsList.innerHTML = `<div class="skills-empty">${escapeHtml(t(loc, "skillsNoWorkspace"))}</div>`;
      return;
    }

    const query = dom.skillsSearchInput.value.trim().toLowerCase();
    const filtered = state.skillsState.skills.filter((s) => {
      if (!query) return true;
      return (
        s.name.toLowerCase().includes(query) ||
        s.description.toLowerCase().includes(query)
      );
    });

    if (filtered.length === 0) {
      dom.skillsList.innerHTML = query
        ? `<div class="skills-empty">${escapeHtml(t(loc, "skillsNoMatch", { query }))}</div>`
        : `<div class="skills-empty">${t(loc, "skillsEmptyHtml")}</div>`;
      return;
    }

    dom.skillsList.innerHTML = filtered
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

  function showSkillEditorError(message: string): void {
    dom.skillEditorError.textContent = message;
    dom.skillEditorError.classList.remove("hidden");
  }

  function hideSkillEditorError(): void {
    dom.skillEditorError.textContent = "";
    dom.skillEditorError.classList.add("hidden");
  }

  function openSkillEditorNew(): void {
    const loc = getUiLocale();
    state.skillEditorState = { open: true, isNew: true };
    dom.skillEditorTitle.textContent = t(loc, "skillEditorAddTitle");
    dom.skillNameInput.value = "";
    dom.skillNameInput.disabled = false;
    dom.skillNameHint.innerHTML = t(loc, "skillEditorNameHintHtml");
    dom.skillDescInput.value = "";
    dom.skillBodyInput.value = loc === "vi" ? "## Mục đích\n\n\n## Các bước\n1. \n" : loc === "ja" ? "## 目的\n\n\n## 手順\n1. \n" : "## Purpose\n\n\n## Steps\n1. \n";
    dom.btnSkillDelete.classList.add("hidden");
    dom.btnSkillOpenFile.classList.add("hidden");
    dom.btnSkillSave.disabled = false;
    dom.btnSkillSave.textContent = t(loc, "skillEditorCreateBtn");
    hideSkillEditorError();
    dom.skillsListView.classList.add("hidden");
    dom.skillsEditorView.classList.remove("hidden");
    dom.skillNameInput.focus();
  }

  function openSkillEditorExisting(skill: WorkspaceSkillDetail): void {
    const loc = getUiLocale();
    state.skillEditorState = {
      open: true,
      isNew: false,
      source: skill.source,
      dirName: skill.dirName,
      name: skill.name,
    };
    dom.skillEditorTitle.textContent = `${t(loc, "skillEditorEditTitle")}: ${skill.name}`;
    dom.skillNameInput.value = skill.name;
    dom.skillNameInput.disabled = true;
    dom.skillNameHint.innerHTML = `<code>${escapeHtml(skill.source === "agents" ? ".agents" : ".gemini")}/skills/${escapeHtml(skill.dirName)}/SKILL.md</code>`;
    dom.skillDescInput.value = skill.description;
    dom.skillBodyInput.value = skill.body;
    dom.btnSkillDelete.classList.remove("hidden");
    dom.btnSkillOpenFile.classList.remove("hidden");
    dom.btnSkillSave.disabled = false;
    dom.btnSkillSave.textContent = t(loc, "skillEditorSaveBtn");
    hideSkillEditorError();
    dom.skillsListView.classList.add("hidden");
    dom.skillsEditorView.classList.remove("hidden");
    dom.skillDescInput.focus();
  }

  function closeSkillEditor(): void {
    state.skillEditorState = { open: false, isNew: false };
    hideSkillEditorError();
    dom.skillsEditorView.classList.add("hidden");
    dom.skillsListView.classList.remove("hidden");
  }

  function openSkillDeleteConfirm(
    source: WorkspaceSkillSource,
    dirName: string,
    name: string
  ): void {
    const loc = getUiLocale();
    const folder = source === "agents" ? ".agents/skills" : ".gemini/skills";
    dom.confirmDialogTitle.textContent = t(loc, "confirmDeleteTitle");
    dom.confirmDialogMessage.innerHTML = t(loc, "confirmDeleteBodyHtml", {
      name: escapeHtml(name),
      folder: escapeHtml(folder),
      dirName: escapeHtml(dirName),
    });
    dom.btnConfirmOk.textContent = t(loc, "confirmDeleteBtn");
    state.pendingConfirmAction = () => {
      post({
        type: "deleteSkill",
        source,
        dirName,
        name,
        confirmed: true,
      });
    };
    dom.confirmDialogOverlay.classList.remove("hidden");
    dom.btnConfirmCancel.focus();
  }

  function closeConfirmDialog(): void {
    state.pendingConfirmAction = null;
    dom.confirmDialogOverlay.classList.add("hidden");
  }

  function syncPopoverBackdrop(): void {
    const anyOpen =
      !dom.quotaPanel.classList.contains("hidden") ||
      Boolean(dom.checkpointsPanel && !dom.checkpointsPanel.classList.contains("hidden"));
    dom.popoverBackdrop.classList.toggle("hidden", !anyOpen);
  }

  function syncFullViewState(): void {
    const settingsOpen = !dom.settingsPanel.classList.contains("hidden");
    const manualOpen = !dom.manualPanel.classList.contains("hidden");
    const anyFullView = settingsOpen || manualOpen;
    dom.appShell.classList.toggle("is-fullview", anyFullView);
    dom.btnSettings.classList.toggle("is-active", settingsOpen);
    dom.btnManual.classList.toggle("is-active", manualOpen);
    syncPopoverBackdrop();
  }

  function closeAllPopovers(): void {
    closeConfirmDialog();
    dom.quotaPanel.classList.add("hidden");
    dom.checkpointsPanel?.classList.add("hidden");
    dom.attachMenu.classList.add("hidden");
    callbacks.closeModeMenu();
    callbacks.closeModelMenu();
    callbacks.closeTeamModelMenus();
    callbacks.closeLangMenu();
    dom.restartMenu.classList.add("hidden");
    dom.btnRestart.setAttribute("aria-expanded", "false");
    dom.popoverBackdrop.classList.add("hidden");
  }

  function closeAllOverlays(): void {
    closeAllPopovers();
    dom.settingsPanel.classList.add("hidden");
    dom.manualPanel.classList.add("hidden");
    syncFullViewState();
  }

  function setManualTab(tabId: string): void {
    for (const btn of dom.manualTabButtons) {
      btn.classList.toggle("active", btn.dataset.manualTab === tabId);
    }
    dom.manualPanel.querySelectorAll<HTMLElement>("[data-manual-view]").forEach((view) => {
      view.classList.toggle("hidden", view.dataset.manualView !== tabId);
    });
  }

  function openManualPanel(tabId: string = "overview"): void {
    setManualTab(tabId);
    dom.manualPanel.classList.remove("hidden");
    syncFullViewState();
  }

  function setSettingsTab(tab: "general" | "skills"): void {
    state.activeSettingsTab = tab;
    dom.tabSettingsGeneral.classList.toggle("active", tab === "general");
    dom.tabSettingsSkills.classList.toggle("active", tab === "skills");
    dom.settingsGeneralView.classList.toggle("hidden", tab !== "general");
    dom.settingsSkillsView.classList.toggle("hidden", tab !== "skills");
    if (tab === "general") {
      renderGlobalGeminiMdUI();
    } else if (tab === "skills") {
      renderSkillsUI();
    }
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
    dom.settingsPanel.classList.remove("hidden");
    syncFullViewState();
    post({ type: "refreshSkills" });
    if (!skipGeminiMdRefresh) {
      post({ type: "refreshGlobalGeminiMd" });
    }
  }

  function bindEvents(): void {
    dom.permAllowWorkspace?.addEventListener("change", () => {
      state.permissionPolicyState = { ...state.permissionPolicyState, allowWorkspaceFiles: dom.permAllowWorkspace!.checked };
      post({ type: "setPermissionPolicy", policy: { allowWorkspaceFiles: dom.permAllowWorkspace!.checked } });
    });
    dom.permAllowOutside?.addEventListener("change", () => {
      state.permissionPolicyState = { ...state.permissionPolicyState, allowOutsideWorkspaceFiles: dom.permAllowOutside!.checked };
      post({ type: "setPermissionPolicy", policy: { allowOutsideWorkspaceFiles: dom.permAllowOutside!.checked } });
    });
    dom.permAllowFileEdit?.addEventListener("change", () => {
      state.permissionPolicyState = { ...state.permissionPolicyState, allowFileEdit: dom.permAllowFileEdit!.checked };
      post({ type: "setPermissionPolicy", policy: { allowFileEdit: dom.permAllowFileEdit!.checked } });
    });
    dom.permAllowFileDelete?.addEventListener("change", () => {
      state.permissionPolicyState = { ...state.permissionPolicyState, allowFileDelete: dom.permAllowFileDelete!.checked };
      post({ type: "setPermissionPolicy", policy: { allowFileDelete: dom.permAllowFileDelete!.checked } });
    });
    dom.permDoFirstAskLess?.addEventListener("change", () => {
      state.permissionPolicyState = { ...state.permissionPolicyState, doFirstAskLess: dom.permDoFirstAskLess!.checked };
      post({ type: "setPermissionPolicy", policy: { doFirstAskLess: dom.permDoFirstAskLess!.checked } });
    });
    dom.btnDbReadonly?.addEventListener("click", () => {
      state.permissionPolicyState = { ...state.permissionPolicyState, dbAccessMode: "readonly" };
      renderPermissionPolicyUI();
      post({ type: "setPermissionPolicy", policy: { dbAccessMode: "readonly" } });
    });
    dom.btnDbReadwrite?.addEventListener("click", () => {
      state.permissionPolicyState = { ...state.permissionPolicyState, dbAccessMode: "readwrite" };
      renderPermissionPolicyUI();
      post({ type: "setPermissionPolicy", policy: { dbAccessMode: "readwrite" } });
    });

    dom.btnTrustFolder.addEventListener("click", () => {
      dom.btnTrustFolder.disabled = true;
      dom.btnTrustParent.disabled = true;
      post({ type: "setFolderTrust", decision: "TRUST_FOLDER" });
    });
    dom.btnTrustParent.addEventListener("click", () => {
      dom.btnTrustFolder.disabled = true;
      dom.btnTrustParent.disabled = true;
      post({ type: "setFolderTrust", decision: "TRUST_PARENT" });
    });
    dom.btnTrustDismiss.addEventListener("click", () => {
      post({ type: "setFolderTrust", decision: "DISMISS" });
    });

    dom.btnRestart.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = dom.restartMenu.classList.contains("hidden");
      closeAllPopovers();
      if (willOpen) {
        dom.restartMenu.classList.remove("hidden");
        dom.btnRestart.setAttribute("aria-expanded", "true");
      }
    });
    dom.btnRestartCli.addEventListener("click", () => {
      closeAllPopovers();
      post({ type: "restartCli" });
    });
    dom.btnRestartExtension.addEventListener("click", () => {
      closeAllPopovers();
      post({ type: "restartExtension" });
    });
    dom.btnReloadWindow.addEventListener("click", () => {
      closeAllPopovers();
      post({ type: "reloadWindow" });
    });

    dom.btnQuota.addEventListener("click", () => {
      const willOpen = dom.quotaPanel.classList.contains("hidden");
      closeAllPopovers();
      if (willOpen) {
        dom.quotaPanel.classList.remove("hidden");
        syncPopoverBackdrop();
        if (state.latestQuota) {
          callbacks.renderQuota();
        }
        const now = Date.now();
        if (now - state.lastQuotaOpenRefreshAt > 5000) {
          state.lastQuotaOpenRefreshAt = now;
          post({ type: "refreshQuota" });
        }
      }
    });
    dom.btnCloseQuota.addEventListener("click", () => {
      dom.quotaPanel.classList.add("hidden");
      syncPopoverBackdrop();
    });
    dom.btnRefreshQuota.addEventListener("click", () => post({ type: "refreshQuota" }));

    dom.btnSettings.addEventListener("click", () => {
      const willOpen = dom.settingsPanel.classList.contains("hidden");
      closeAllOverlays();
      if (willOpen) {
        openSettingsPanel(state.activeSettingsTab);
      }
    });
    dom.btnCloseSettings.addEventListener("click", () => {
      dom.settingsPanel.classList.add("hidden");
      syncFullViewState();
    });
    dom.btnManual.addEventListener("click", () => {
      const willOpen = dom.manualPanel.classList.contains("hidden");
      closeAllOverlays();
      if (willOpen) {
        openManualPanel();
      }
    });
    dom.btnCloseManual.addEventListener("click", () => {
      dom.manualPanel.classList.add("hidden");
      syncFullViewState();
    });

    for (const tabBtn of dom.manualTabButtons) {
      tabBtn.addEventListener("click", () => {
        setManualTab(tabBtn.dataset.manualTab || "overview");
      });
    }

    dom.btnCheckpoints?.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = dom.checkpointsPanel?.classList.contains("hidden");
      closeAllPopovers();
      if (willOpen && dom.checkpointsPanel) {
        callbacks.renderCheckpointsUI();
        dom.checkpointsPanel.classList.remove("hidden");
        syncPopoverBackdrop();
      }
    });
    dom.btnCloseCheckpoints?.addEventListener("click", () => {
      dom.checkpointsPanel?.classList.add("hidden");
      syncPopoverBackdrop();
    });

    dom.settingsPanel.addEventListener("click", (e) => {
      e.stopPropagation();
    });
    dom.tabSettingsGeneral.addEventListener("click", () => {
      setSettingsTab("general");
      post({ type: "refreshGlobalGeminiMd" });
    });
    dom.tabSettingsSkills.addEventListener("click", () => {
      setSettingsTab("skills");
      post({ type: "refreshSkills" });
    });
    dom.btnRefreshGeminiMd.addEventListener("click", () => {
      state.geminiMdSavedFlag = false;
      hideGeminiMdError();
      post({ type: "refreshGlobalGeminiMd" });
    });
    dom.btnRestartForGeminiMd.addEventListener("click", () => {
      dom.btnRestartForGeminiMd.disabled = true;
      dom.btnRestartForGeminiMd.textContent = t(getUiLocale(), "restartingBtn");
      state.geminiMdSavedFlag = false;
      post({ type: "restartCli" });
    });
    dom.btnSaveGeminiMd.addEventListener("click", () => {
      hideGeminiMdError();
      state.geminiMdSavedFlag = false;
      dom.geminiMdSavedBanner.classList.add("hidden");
      dom.btnSaveGeminiMd.disabled = true;
      dom.btnSaveGeminiMd.textContent = t(getUiLocale(), "savingBtn");
      post({
        type: "saveGlobalGeminiMd",
        customRules: dom.geminiMdCustomRulesInput.value,
      });
    });

    dom.settingsLanguageSelect.addEventListener("change", () => {
      const nextMode = dom.settingsLanguageSelect.value as ReplyLanguageMode;
      state.replyLanguageState = { ...state.replyLanguageState, mode: nextMode };
      renderReplyLanguageUI();
      callbacks.applyUiLocaleToDom();
      post({ type: "setReplyLanguage", mode: nextMode });
      if (nextMode === "custom") {
        dom.settingsCustomLangInput.focus();
      }
    });
    dom.btnSaveCustomLang.addEventListener("click", () => {
      const custom = dom.settingsCustomLangInput.value.trim();
      state.replyLanguageState = { ...state.replyLanguageState, mode: "custom", custom };
      renderReplyLanguageUI();
      post({ type: "setReplyLanguage", mode: "custom", custom });
    });
    dom.settingsCustomLangInput.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter" && !isImeComposingEnter(e, state.imeState)) {
        e.preventDefault();
        dom.btnSaveCustomLang.click();
      }
    });

    dom.btnAutoBootstrapSkills?.addEventListener("click", () => callbacks.bootstrapHarnessSkills());
    dom.btnRestartForSkills.addEventListener("click", () => {
      dom.btnRestartForSkills.disabled = true;
      dom.btnRestartForSkills.textContent = t(getUiLocale(), "restartingBtn");
      post({ type: "restartCli" });
    });
    dom.skillsSearchInput.addEventListener("input", () => {
      renderSkillsList();
    });
    dom.btnRefreshSkills.addEventListener("click", () => {
      post({ type: "refreshSkills" });
    });
    dom.btnAddSkill.addEventListener("click", () => {
      if (!state.skillsState.hasWorkspace) return;
      openSkillEditorNew();
    });
    dom.btnSkillBack.addEventListener("click", () => closeSkillEditor());
    dom.btnSkillCancel.addEventListener("click", () => closeSkillEditor());
    dom.btnSkillOpenFile.addEventListener("click", () => {
      if (!state.skillEditorState.isNew && state.skillEditorState.source && state.skillEditorState.dirName) {
        post({
          type: "openSkillFile",
          source: state.skillEditorState.source,
          dirName: state.skillEditorState.dirName,
        });
      }
    });
    dom.btnSkillDelete.addEventListener("click", () => {
      if (!state.skillEditorState.isNew && state.skillEditorState.source && state.skillEditorState.dirName) {
        openSkillDeleteConfirm(
          state.skillEditorState.source,
          state.skillEditorState.dirName,
          state.skillEditorState.name || state.skillEditorState.dirName
        );
      }
    });
    dom.btnSkillSave.addEventListener("click", () => {
      const name = dom.skillNameInput.value.trim();
      const description = dom.skillDescInput.value.trim();
      const body = dom.skillBodyInput.value;
      if (state.skillEditorState.isNew && !name) {
        showSkillEditorError(t(getUiLocale(), "skillEditorNameRequired"));
        dom.skillNameInput.focus();
        return;
      }
      if (!description) {
        showSkillEditorError(t(getUiLocale(), "skillEditorDescRequired"));
        dom.skillDescInput.focus();
        return;
      }
      hideSkillEditorError();
      dom.btnSkillSave.disabled = true;
      dom.btnSkillSave.textContent = t(getUiLocale(), "savingBtn");
      post({
        type: "saveSkill",
        isNew: state.skillEditorState.isNew,
        source: state.skillEditorState.source,
        dirName: state.skillEditorState.dirName,
        name: state.skillEditorState.isNew ? name : state.skillEditorState.name || name,
        description,
        body,
      });
    });

    dom.skillsList.addEventListener("change", (e) => {
      const target = e.target as HTMLInputElement;
      if (!target.matches(".skill-toggle-checkbox")) return;
      const name = target.dataset.skillName;
      if (!name) return;
      post({ type: "setSkillEnabled", name, enabled: target.checked });
    });
    dom.skillsList.addEventListener("click", (e) => {
      const el = e.target as HTMLElement;
      if (el.closest(".skill-toggle-label")) return;

      const openBtn = el.closest<HTMLButtonElement>("[data-skill-open]");
      if (openBtn) {
        post({
          type: "openSkillFile",
          source: openBtn.dataset.source as WorkspaceSkillSource,
          dirName: openBtn.dataset.dirName || "",
        });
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
        post({
          type: "getSkillDetail",
          source: editTrigger.dataset.source as WorkspaceSkillSource,
          dirName: editTrigger.dataset.dirName || "",
        });
      }
    });

    dom.popoverBackdrop.addEventListener("click", () => {
      closeAllPopovers();
    });

    document.addEventListener("click", (e) => {
      const target = e.target as Node;
      if (!dom.attachMenu.contains(target) && !dom.btnAttachMenu.contains(target)) {
        dom.attachMenu.classList.add("hidden");
      }
      if (!dom.modePickerWrap.contains(target)) {
        callbacks.closeModeMenu();
      }
      if (!dom.modelPickerWrap.contains(target)) {
        callbacks.closeModelMenu();
      }
      if (!dom.langPickerWrap.contains(target)) {
        callbacks.closeLangMenu();
      }
      if (
        (!dom.teamLeadModelWrap || !dom.teamLeadModelWrap.contains(target)) &&
        (!dom.teamWorkerModelWrap || !dom.teamWorkerModelWrap.contains(target))
      ) {
        callbacks.closeTeamModelMenus();
      }
      if (!dom.restartMenu.contains(target) && !dom.btnRestart.contains(target)) {
        dom.restartMenu.classList.add("hidden");
        dom.btnRestart.setAttribute("aria-expanded", "false");
      }
      if (!dom.quotaPanel.contains(target) && !dom.btnQuota.contains(target)) {
        dom.quotaPanel.classList.add("hidden");
      }
      syncPopoverBackdrop();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (!dom.confirmDialogOverlay.classList.contains("hidden")) {
          e.preventDefault();
          closeConfirmDialog();
          return;
        }
        closeAllPopovers();
        if (!dom.manualPanel.classList.contains("hidden")) {
          dom.manualPanel.classList.add("hidden");
          syncFullViewState();
        } else if (!dom.settingsPanel.classList.contains("hidden")) {
          dom.settingsPanel.classList.add("hidden");
          syncFullViewState();
        }
      }
    });

    dom.btnConfirmCancel.addEventListener("click", () => {
      closeConfirmDialog();
    });
    dom.btnConfirmOk.addEventListener("click", () => {
      const action = state.pendingConfirmAction;
      closeConfirmDialog();
      if (action) {
        action();
      }
    });
    dom.confirmDialogOverlay.addEventListener("click", (e) => {
      e.stopPropagation();
      if (e.target === dom.confirmDialogOverlay) {
        closeConfirmDialog();
      }
    });
  }

  return {
    renderPermissionPolicyUI,
    renderFolderTrustBanner,
    showGeminiMdError,
    hideGeminiMdError,
    renderGlobalGeminiMdUI,
    renderReplyLanguageUI,
    showSkillsNotice,
    renderSkillsUI,
    renderSkillsList,
    showSkillEditorError,
    openSkillEditorExisting,
    closeSkillEditor,
    syncPopoverBackdrop,
    syncFullViewState,
    closeAllPopovers,
    closeAllOverlays,
    openSettingsPanel,
    bindEvents,
  };
}
