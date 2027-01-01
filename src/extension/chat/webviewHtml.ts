import crypto from "node:crypto";
import * as vscode from "vscode";
import { t, type UiLocale } from "../../shared/i18n.js";
import type { ConnectionStatus } from "../../shared/types.js";

export interface BuildWebviewHtmlOptions {
  webview: vscode.Webview;
  extensionUri: vscode.Uri;
  extensionVersion: unknown;
  locale: UiLocale;
  status: ConnectionStatus;
}

/** Escape HTML special characters for safe interpolation inside attributes/text. */
export function escapeHtmlAttr(raw: unknown): string {
  return String(
    typeof raw === "string" && raw.trim() ? raw.trim() : "0.0.0"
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
}

/**
 * Build the complete HTML shell for the Antigravity CLI Chat Webview.
 * Preserves all DOM IDs, data-i18n attributes, nonce-based script policy, and CSP rules.
 */
export function buildWebviewHtml(options: BuildWebviewHtmlOptions): string {
  const { webview, extensionUri, extensionVersion: rawVersion, locale, status } = options;
  const nonce = crypto.randomBytes(16).toString("hex");
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "dist", "webview.js")
  );
  const styleUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "dist", "styles.css")
  );
  const extensionVersion = escapeHtmlAttr(rawVersion);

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
        <div class="empty-ready-view${status === "ready" ? "" : " hidden"}" id="emptyReadyView">
          <div class="empty-sparkle">✦</div>
          <h3>${t(locale, "appTitle")}</h3>
          <p data-i18n-html="emptyDescHtml">${t(locale, "emptyDescHtml")}</p>
          <div class="empty-chips">
            <button class="quick-chip" id="chipOverview" data-i18n="chipOverview" data-i18n-prompt="chipOverviewPrompt" data-prompt="${t(locale, "chipOverviewPrompt")}">${t(locale, "chipOverview")}</button>
            <button class="quick-chip" data-prompt="/usage" data-i18n="chipUsage">${t(locale, "chipUsage")}</button>
            <button class="quick-chip" data-prompt="/help" data-i18n="chipHelp">${t(locale, "chipHelp")}</button>
          </div>
        </div>
        <div class="empty-boot-view${status === "ready" ? " hidden" : ""}" id="emptyBootView" role="status" aria-live="polite">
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
