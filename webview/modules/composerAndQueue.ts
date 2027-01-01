import type { ContextTag } from "../../src/shared/types.js";
import { t } from "../../src/shared/i18n.js";
import {
  isImeComposingEnter,
  shouldSubmitOnEnter,
  type ImeGuardState,
} from "../imeGuard.js";
import {
  isCursorOnFirstLine,
  isCursorOnLastLine,
  navigatePromptHistoryDown,
  navigatePromptHistoryUp,
} from "../../src/shared/chatFeatures.js";
import { escapeHtml } from "../shared/domUtils.js";
import {
  AUTO_GROW_MAX_LINES,
  DEFAULT_INPUT_HEIGHT_PX,
  MAX_MANUAL_INPUT_HEIGHT_PX,
  MAX_PROMPT_HISTORY,
  MIN_INPUT_HEIGHT_PX,
  type NoticeLevel,
  type WebviewContext,
} from "./state.js";

const QUEUE_ICON_EDIT = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.6 2.4a1.6 1.6 0 0 1 2.2 2.2L5.6 12.8l-3 .8.8-3 8.2-8.2Z"/></svg>`;
const QUEUE_ICON_TRASH = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.2h11M6 4.2V2.8h4v1.4M4.2 4.2l.6 9.1a1 1 0 0 0 1 .9h4.4a1 1 0 0 0 1-.9l.6-9.1M6.6 7v4.4M9.4 7v4.4"/></svg>`;
const QUEUE_ICON_CHEVRON = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>`;

export interface ComposerAndQueueCallbacks {
  addContextTag: (tag: ContextTag) => void;
  renderAttachmentTray: () => void;
  closeAllPopovers: () => void;
  setChatViewMode: (next: "history" | "detail") => void;
  renderBootPendingBar: () => void;
  appendSystemNotice: (message: string, level?: NoticeLevel) => void;
  isHarnessRunning: () => boolean;
  showHarnessNotice: (message: string, level: NoticeLevel) => void;
}

export function createComposerAndQueueController(
  ctx: WebviewContext,
  callbacks: ComposerAndQueueCallbacks
) {
  const { dom, state, post, getUiLocale } = ctx;
  let activeResizeDrag: { pointerId: number; startY: number; startHeight: number } | null = null;

  function renderCheckpointDock(): void {
    const slot = dom.checkpointDockSlot;
    if (!slot) return;
    const loc = getUiLocale();
    if (state.composerExecMode === "harness") {
      slot.classList.add("hidden");
      slot.innerHTML = "";
      return;
    }
    if (state.pendingRevertCpId) {
      const idx = state.checkpoints.findIndex((c) => c.id === state.pendingRevertCpId);
      const target = idx >= 0 ? state.checkpoints[idx] : null;
      if (!target) {
        state.pendingRevertCpId = null;
        slot.classList.add("hidden");
        slot.innerHTML = "";
        return;
      }
      const seen = new Set<string>();
      const affected: Array<{ path: string; action: "created" | "modified" | "deleted" }> = [];
      for (let i = idx; i < state.checkpoints.length; i++) {
        const c = state.checkpoints[i];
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

      slot.innerHTML = `<div class="h-dock-bar is-warn cp-dock-card">
        <div class="h-dock-text"><strong>${escapeHtml(t(loc, "revertConfirmTitle"))}</strong></div>
        <div class="cp-dock-quote">${escapeHtml(target.promptPreview)}</div>
        <div class="cp-dock-files">${filesHtml}</div>
        <div class="h-dock-btns">
          <button type="button" class="mini-btn settings-primary-btn" data-cp-do="files_and_prompt">${escapeHtml(t(loc, "revertFilesAndPromptBtn"))}</button>
          <button type="button" class="mini-btn" data-cp-do="files_only">${escapeHtml(t(loc, "revertFilesOnlyBtn"))}</button>
          <button type="button" class="mini-btn" data-cp-cancel="1">${escapeHtml(t(loc, "confirmCancelBtn"))}</button>
        </div>
      </div>`;
      slot.classList.remove("hidden");
      slot.querySelector<HTMLButtonElement>("[data-cp-do='files_and_prompt']")?.addEventListener("click", () => {
        const id = state.pendingRevertCpId;
        state.pendingRevertCpId = null;
        renderCheckpointDock();
        if (id) post({ type: "chatRevertCheckpoint", cpId: id, mode: "files_and_prompt" });
      });
      slot.querySelector<HTMLButtonElement>("[data-cp-do='files_only']")?.addEventListener("click", () => {
        const id = state.pendingRevertCpId;
        state.pendingRevertCpId = null;
        renderCheckpointDock();
        if (id) post({ type: "chatRevertCheckpoint", cpId: id, mode: "files_only" });
      });
      slot.querySelector<HTMLButtonElement>("[data-cp-cancel]")?.addEventListener("click", () => {
        state.pendingRevertCpId = null;
        renderCheckpointDock();
      });
      return;
    }

    if (state.canRedoCheckpoint) {
      slot.innerHTML = `<div class="h-dock-bar cp-redo-bar">
        <span class="h-dock-text">${escapeHtml(loc === "vi" ? "Đã khôi phục file về mốc đã chọn." : loc === "ja" ? "指定ポイントへファイルを復元しました。" : "Files restored to the selected point.")}</span>
        <button type="button" class="mini-btn settings-primary-btn" data-cp-redo="1">${escapeHtml(t(loc, "redoBtn"))}</button>
      </div>`;
      slot.classList.remove("hidden");
      slot.querySelector<HTMLButtonElement>("[data-cp-redo]")?.addEventListener("click", () => {
        post({ type: "chatRedoCheckpoint" });
      });
      return;
    }

    slot.classList.add("hidden");
    slot.innerHTML = "";
  }

  function openRevertConfirmDock(cpId: string): void {
    state.pendingRevertCpId = cpId;
    renderCheckpointDock();
  }

  function renderCheckpointsUI(): void {
    const loc = getUiLocale();
    const activeCount = state.checkpoints.filter((c) => !c.reverted).length;
    if (dom.cpCountLabel) {
      dom.cpCountLabel.textContent = t(loc, "checkpointsBtn", { count: activeCount });
    }
    if (dom.checkpointsList) {
      if (state.checkpoints.length === 0) {
        dom.checkpointsList.innerHTML = `<div class="history-empty">${escapeHtml(t(loc, "checkpointsEmpty"))}</div>`;
      } else {
        const latestActive = [...state.checkpoints].reverse().find((c) => !c.reverted)?.id;
        dom.checkpointsList.innerHTML = [...state.checkpoints]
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
        dom.checkpointsList.querySelectorAll<HTMLButtonElement>("[data-pop-revert]").forEach((b) => {
          b.addEventListener("click", () => {
            const id = b.dataset.popRevert;
            if (!id) return;
            callbacks.closeAllPopovers();
            openRevertConfirmDock(id);
          });
        });
      }
    }
    renderCheckpointDock();
  }

  function getInputLineMetrics(): {
    singleLineHeight: number;
    maxAutoGrowHeight: number;
  } {
    const cs = window.getComputedStyle(dom.promptInput);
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
    state.manualInputHeightPx = height;
  }

  function resizeTextarea(): void {
    if (state.manualInputHeightPx !== null) {
      dom.promptInput.style.height = `${clampInputHeightPx(state.manualInputHeightPx)}px`;
      return;
    }
    const { singleLineHeight, maxAutoGrowHeight } = getInputLineMetrics();
    if (dom.promptInput.value.length === 0) {
      dom.promptInput.style.height = `${singleLineHeight}px`;
      return;
    }
    dom.promptInput.style.height = "auto";
    const target = Math.min(
      Math.max(singleLineHeight, dom.promptInput.scrollHeight),
      Math.min(maxAutoGrowHeight, getMaxInputHeightPx())
    );
    dom.promptInput.style.height = `${target}px`;
  }

  function closeAutocomplete(): void {
    state.acState = { mode: null, triggerStart: -1, selectedIndex: 0, items: [] };
    dom.autocompletePopup.classList.add("hidden");
    dom.autocompletePopup.innerHTML = "";
  }

  function renderAutocompletePopup(): void {
    if (!state.acState.mode || state.acState.items.length === 0) {
      dom.autocompletePopup.classList.add("hidden");
      dom.autocompletePopup.innerHTML = "";
      return;
    }

    dom.autocompletePopup.innerHTML = state.acState.items
      .map((entry, idx) => {
        const selectedClass = idx === state.acState.selectedIndex ? "selected" : "";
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

    dom.autocompletePopup.classList.remove("hidden");

    dom.autocompletePopup.querySelectorAll<HTMLButtonElement>(".ac-item").forEach((btn) => {
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        applyAutocompleteSelection(Number(btn.dataset.idx));
      });
    });
  }

  function detectAutocompleteTrigger(): void {
    const cursor = dom.promptInput.selectionStart ?? dom.promptInput.value.length;
    const before = dom.promptInput.value.slice(0, cursor);

    if (before.startsWith("/") && !before.includes(" ") && !before.includes("\n")) {
      const query = before.slice(1).toLowerCase();
      const matched = state.slashCommands.filter((c) =>
        c.name.toLowerCase().startsWith(query)
      );
      state.acState = {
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
      const reqId = `ws-${++state.searchReqCounter}`;
      state.latestSearchReqId = reqId;

      state.acState.mode = "at";
      state.acState.triggerStart = triggerStart;
      state.acState.selectedIndex = 0;

      post({ type: "searchWorkspace", requestId: reqId, query });
      return;
    }

    closeAutocomplete();
  }

  function applyAutocompleteSelection(index: number): void {
    const chosen = state.acState.items[index];
    if (!chosen) return;

    const cursor = dom.promptInput.selectionStart ?? dom.promptInput.value.length;
    const before = dom.promptInput.value.slice(0, state.acState.triggerStart);
    const after = dom.promptInput.value.slice(cursor);

    if (chosen.type === "command") {
      dom.promptInput.value = `/${chosen.command.name} ${after}`;
      const pos = chosen.command.name.length + 2;
      dom.promptInput.setSelectionRange(pos, pos);
    } else {
      const item = chosen.item;
      callbacks.addContextTag({
        id: `${item.kind}:${item.absolutePath}`,
        kind: item.kind,
        label: item.relativePath,
        relativePath: item.relativePath,
        absolutePath: item.absolutePath,
      });
      dom.promptInput.value = `${before}${after}`;
      dom.promptInput.setSelectionRange(before.length, before.length);
    }

    resizeTextarea();
    closeAutocomplete();
    dom.promptInput.focus();
  }

  function recordHistory(trimmed: string): void {
    if (trimmed && (state.promptHistory.length === 0 || state.promptHistory[state.promptHistory.length - 1] !== trimmed)) {
      state.promptHistory.push(trimmed);
      if (state.promptHistory.length > MAX_PROMPT_HISTORY) {
        state.promptHistory.shift();
      }
    }
    state.historyIndex = -1;
    state.draftPromptText = "";
  }

  function submitPrompt(): void {
    const text = dom.promptInput.value;
    const trimmed = text.trim();
    if (state.composerExecMode === "harness") {
      if (callbacks.isHarnessRunning()) {
        const curLoc = getUiLocale();
        callbacks.showHarnessNotice(
          curLoc === "vi"
            ? "Đang có lượt chạy Team AI. Hãy dừng hoặc chờ hoàn tất trước khi gửi yêu cầu mới (nội dung đã được giữ lại)."
            : curLoc === "ja"
            ? "Team AI が実行中です。停止または完了後に送信してください（入力内容は保持されています）。"
            : "Team AI is currently running. Stop it or wait before sending a new task (your prompt was kept).",
          "warn"
        );
        return;
      }
      if (!trimmed && state.pendingImages.length === 0 && state.pendingTags.length === 0) {
        callbacks.showHarnessNotice(t(getUiLocale(), "harnessEmptyPromptHint"), "warn");
        return;
      }
      recordHistory(trimmed);
      closeAutocomplete();
      dom.timeline.querySelectorAll(".js-dismissible-notice").forEach((el) => el.remove());
      post({
        type: "orchestratorStartRun",
        prompt: trimmed,
        images: state.pendingImages,
        tags: state.pendingTags,
      });
      dom.promptInput.value = "";
      resizeTextarea();
      state.pendingImages = [];
      state.pendingTags = [];
      callbacks.renderAttachmentTray();
      return;
    }

    if (state.currentStatus === "starting") {
      if (!trimmed && state.pendingImages.length === 0 && state.pendingTags.length === 0) {
        return;
      }
      callbacks.setChatViewMode("detail");
      state.pendingPromptOnReady = state.pendingPromptOnReady
        ? {
            text: [state.pendingPromptOnReady.text.trim(), text.trim()].filter(Boolean).join("\n\n"),
            images: [...state.pendingPromptOnReady.images, ...state.pendingImages],
            tags: [...state.pendingPromptOnReady.tags, ...state.pendingTags],
          }
        : {
            text,
            images: [...state.pendingImages],
            tags: [...state.pendingTags],
          };
      closeAutocomplete();
      dom.promptInput.value = "";
      resizeTextarea();
      state.pendingImages = [];
      state.pendingTags = [];
      callbacks.renderAttachmentTray();
      callbacks.renderBootPendingBar();
      return;
    }

    if (state.currentStatus !== "ready") return;
    if (!trimmed && state.pendingImages.length === 0 && state.pendingTags.length === 0) {
      return;
    }

    callbacks.setChatViewMode("detail");
    recordHistory(trimmed);
    closeAutocomplete();
    post({
      type: "sendPrompt",
      text,
      images: state.pendingImages,
      tags: state.pendingTags,
    });

    dom.promptInput.value = "";
    resizeTextarea();
    state.pendingImages = [];
    state.pendingTags = [];
    callbacks.renderAttachmentTray();
  }

  function renderQueueTray(): void {
    const tray = dom.queueTray;
    if (!tray) return;
    if (state.currentQueue.length === 0) {
      state.editingQueueId = null;
      state.editingQueueDraft = "";
      state.queueCollapsed = false;
      tray.classList.add("hidden");
      tray.innerHTML = "";
      return;
    }

    if (state.editingQueueId && !state.currentQueue.some((q) => q.id === state.editingQueueId)) {
      state.editingQueueId = null;
      state.editingQueueDraft = "";
    }

    if (state.editingQueueId && state.queueCollapsed) {
      state.queueCollapsed = false;
    }

    const prevEditInput = state.editingQueueId
      ? tray.querySelector<HTMLTextAreaElement>(
          `[data-queue-input="${CSS.escape(state.editingQueueId)}"]`
        )
      : null;
    const hadEditFocus = Boolean(prevEditInput && document.activeElement === prevEditInput);
    const prevSelStart = prevEditInput?.selectionStart ?? state.editingQueueDraft.length;
    const prevSelEnd = prevEditInput?.selectionEnd ?? state.editingQueueDraft.length;

    tray.classList.remove("hidden");
    tray.classList.toggle("is-collapsed", state.queueCollapsed);

    const loc = getUiLocale();
    const subText = state.queuePaused ? t(loc, "queuePaused") : "";
    const resumeBtnHtml =
      state.queuePaused && !state.isStreaming && state.currentStatus === "ready"
        ? `<button type="button" class="queue-resume-btn" id="btnQueueResume">${escapeHtml(t(loc, "queueResumeBtn"))}</button>`
        : "";

    const listHtml = state.queueCollapsed
      ? ""
      : `
      <div class="queue-tray-list">
        ${state.currentQueue
          .map((item) => {
            const attachMeta: string[] = [];
            if (item.imageCount > 0) attachMeta.push(`🖼${item.imageCount}`);
            if (item.tagCount > 0) attachMeta.push(`@${item.tagCount}`);
            const metaBadge =
              attachMeta.length > 0
                ? `<span class="queue-row-meta">${escapeHtml(attachMeta.join(" · "))}</span>`
                : "";

            if (state.editingQueueId === item.id) {
              return `
                <div class="queue-row is-editing" data-queue-id="${escapeHtml(item.id)}">
                  <textarea class="queue-edit-input" rows="2" data-queue-input="${escapeHtml(item.id)}" placeholder="...">${escapeHtml(state.editingQueueDraft)}</textarea>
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

    tray.innerHTML = `
      <div class="queue-tray-header">
        <div class="queue-tray-header-left">
          <span class="queue-tray-title">${escapeHtml(t(loc, "queueTitle", { count: state.currentQueue.length }))}</span>
          ${subText ? `<span class="queue-tray-sub is-paused">${escapeHtml(subText)}</span>` : ""}
        </div>
        <div class="queue-tray-header-actions">
          ${resumeBtnHtml}
          <button type="button" class="queue-clear-btn" id="btnQueueClearAll">${escapeHtml(t(loc, "queueClearBtn"))}</button>
          <button type="button" class="queue-collapse-btn${state.queueCollapsed ? " is-collapsed" : ""}" id="btnQueueToggle" title="${escapeHtml(t(loc, "queueCollapseTitle"))}">${QUEUE_ICON_CHEVRON}</button>
        </div>
      </div>
      ${listHtml}
    `;

    document.getElementById("btnQueueToggle")?.addEventListener("click", () => {
      state.queueCollapsed = !state.queueCollapsed;
      renderQueueTray();
    });

    document.getElementById("btnQueueResume")?.addEventListener("click", () => {
      post({ type: "resumeQueue" });
    });

    document.getElementById("btnQueueClearAll")?.addEventListener("click", () => {
      state.editingQueueId = null;
      state.editingQueueDraft = "";
      post({ type: "clearQueue" });
    });

    tray.querySelectorAll<HTMLButtonElement>("[data-queue-remove]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-queue-remove");
        if (id) {
          if (state.editingQueueId === id) {
            state.editingQueueId = null;
            state.editingQueueDraft = "";
          }
          post({ type: "removeQueueItem", id });
        }
      });
    });

    tray.querySelectorAll<HTMLButtonElement>("[data-queue-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-queue-edit");
        if (!id) return;
        const target = state.currentQueue.find((q) => q.id === id);
        if (!target) return;
        state.editingQueueId = target.id;
        state.editingQueueDraft = target.text;
        state.queueCollapsed = false;
        renderQueueTray();
        const input = tray.querySelector<HTMLTextAreaElement>(
          `[data-queue-input="${CSS.escape(target.id)}"]`
        );
        if (input) {
          input.focus();
          input.setSelectionRange(input.value.length, input.value.length);
          input.scrollIntoView({ block: "nearest" });
        }
      });
    });

    if (state.editingQueueId) {
      const activeEditId = state.editingQueueId;
      const input = tray.querySelector<HTMLTextAreaElement>(
        `[data-queue-input="${CSS.escape(activeEditId)}"]`
      );
      const btnSave = tray.querySelector<HTMLButtonElement>(
        `[data-queue-save="${CSS.escape(activeEditId)}"]`
      );
      const btnCancel = tray.querySelector<HTMLButtonElement>(
        `[data-queue-cancel="${CSS.escape(activeEditId)}"]`
      );
      const editImeState: ImeGuardState = { isComposing: false, lastCompositionEndAt: 0 };

      const commitEdit = () => {
        const target = state.currentQueue.find((q) => q.id === activeEditId);
        if (!target) {
          state.editingQueueId = null;
          state.editingQueueDraft = "";
          renderQueueTray();
          return;
        }
        const nextText = input ? input.value : state.editingQueueDraft;
        if (!nextText.trim() && target.imageCount === 0 && target.tagCount === 0) {
          const curLoc = getUiLocale();
          callbacks.appendSystemNotice(
            curLoc === "vi"
              ? "Tin nhắn trống nên không thể lưu (dùng biểu tượng thùng rác nếu muốn xóa)."
              : curLoc === "ja"
                ? "メッセージが空のため保存できません（削除する場合はゴミ箱アイコンを押してください）。"
                : "Cannot save an empty message (use the trash icon to delete it)."
          );
          input?.focus();
          return;
        }
        state.editingQueueId = null;
        state.editingQueueDraft = "";
        post({ type: "updateQueueItem", id: activeEditId, text: nextText });
        dom.promptInput.focus();
      };

      const cancelEdit = () => {
        state.editingQueueId = null;
        state.editingQueueDraft = "";
        renderQueueTray();
        dom.promptInput.focus();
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
          state.editingQueueDraft = input.value;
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

  function bindEvents(): void {
    // CJK IME composition guard
    dom.promptInput.addEventListener("compositionstart", () => {
      state.imeState.isComposing = true;
    });

    dom.promptInput.addEventListener("compositionend", () => {
      state.imeState.isComposing = false;
      state.imeState.lastCompositionEndAt = Date.now();
      detectAutocompleteTrigger();
    });

    dom.promptInput.addEventListener("input", () => {
      resizeTextarea();
      if (state.historyIndex !== -1 && dom.promptInput.value !== state.promptHistory[state.historyIndex]) {
        state.historyIndex = -1;
        state.draftPromptText = "";
      }
      if (!state.imeState.isComposing) {
        detectAutocompleteTrigger();
      }
    });

    dom.promptInput.addEventListener("keydown", (e: KeyboardEvent) => {
      if (state.acState.mode && state.acState.items.length > 0) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          state.acState.selectedIndex = (state.acState.selectedIndex + 1) % state.acState.items.length;
          renderAutocompletePopup();
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          state.acState.selectedIndex =
            (state.acState.selectedIndex - 1 + state.acState.items.length) % state.acState.items.length;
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
              ? isImeComposingEnter(e, state.imeState)
              : Boolean(e.isComposing || state.imeState.isComposing || e.keyCode === 229);
          if (!isImeActive) {
            e.preventDefault();
            applyAutocompleteSelection(state.acState.selectedIndex);
            return;
          }
        }
      }

      // Prompt history navigation (skipped during IME composition, autocomplete, or text selection)
      const isImeActive = Boolean(e.isComposing || state.imeState.isComposing || e.keyCode === 229);
      if (!isImeActive && dom.promptInput.selectionStart === dom.promptInput.selectionEnd) {
        const curPos = dom.promptInput.selectionStart;
        if (e.key === "ArrowUp" && isCursorOnFirstLine(dom.promptInput.value, curPos)) {
          const next = navigatePromptHistoryUp(
            { history: state.promptHistory, historyIndex: state.historyIndex, draftText: state.draftPromptText },
            dom.promptInput.value
          );
          if (next.handled) {
            e.preventDefault();
            state.historyIndex = next.historyIndex;
            state.draftPromptText = next.draftText;
            dom.promptInput.value = next.value;
            resizeTextarea();
            dom.promptInput.setSelectionRange(next.cursorPos, next.cursorPos);
            return;
          }
        }

        if (e.key === "ArrowDown" && isCursorOnLastLine(dom.promptInput.value, curPos)) {
          const next = navigatePromptHistoryDown(
            { history: state.promptHistory, historyIndex: state.historyIndex, draftText: state.draftPromptText },
            dom.promptInput.value
          );
          if (next.handled) {
            e.preventDefault();
            state.historyIndex = next.historyIndex;
            state.draftPromptText = next.draftText;
            dom.promptInput.value = next.value;
            resizeTextarea();
            dom.promptInput.setSelectionRange(next.cursorPos, next.cursorPos);
            return;
          }
        }
      }

      if (shouldSubmitOnEnter(e, state.imeState)) {
        e.preventDefault();
        submitPrompt();
      }
    });

    // Composer top-edge resize drag
    dom.composerResizeHandle.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const rect = dom.promptInput.getBoundingClientRect();
      activeResizeDrag = {
        pointerId: e.pointerId,
        startY: e.clientY,
        startHeight: rect.height || DEFAULT_INPUT_HEIGHT_PX,
      };
      dom.composerResizeHandle.classList.add("dragging");
      document.body.classList.add("is-resizing-composer");
      try {
        dom.composerResizeHandle.setPointerCapture(e.pointerId);
      } catch {
        // Fallback to window listeners when pointer capture is unavailable
      }
    });

    const handleComposerPointerMove = (e: PointerEvent) => {
      if (!activeResizeDrag || e.pointerId !== activeResizeDrag.pointerId) return;
      const deltaY = activeResizeDrag.startY - e.clientY;
      state.manualInputHeightPx = clampInputHeightPx(activeResizeDrag.startHeight + deltaY);
      resizeTextarea();
    };

    const cleanupComposerResizeDrag = (pointerId?: number): void => {
      activeResizeDrag = null;
      dom.composerResizeHandle.classList.remove("dragging");
      document.body.classList.remove("is-resizing-composer");
      saveManualInputHeight(state.manualInputHeightPx);
      if (pointerId === undefined) return;
      try {
        if (dom.composerResizeHandle.hasPointerCapture(pointerId)) {
          dom.composerResizeHandle.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore already-released capture errors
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

    dom.composerResizeHandle.addEventListener("dblclick", () => {
      saveManualInputHeight(null);
      resizeTextarea();
    });

    window.addEventListener("resize", () => {
      resizeTextarea();
    });

    dom.btnSend.addEventListener("click", () => submitPrompt());
    dom.btnStop.addEventListener("click", () => {
      if (state.composerExecMode === "harness" && callbacks.isHarnessRunning()) {
        post({ type: "orchestratorStopAll" });
        return;
      }
      post({ type: "cancelPrompt" });
    });

    dom.emptyState.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".quick-chip");
      if (!btn) return;
      const promptText = btn.dataset.prompt || "";
      if (promptText) {
        dom.promptInput.value = promptText;
        resizeTextarea();
        submitPrompt();
      }
    });
  }

  return {
    resizeTextarea,
    closeAutocomplete,
    renderAutocompletePopup,
    renderQueueTray,
    renderCheckpointsUI,
    openRevertConfirmDock,
    renderCheckpointDock,
    recordHistory,
    bindEvents,
  };
}
