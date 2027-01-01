import type {
  ChatCheckpointFileDelta,
  ContextTag,
  ImageAttachmentInput,
  PermissionRequestItem,
  PlanEntryItem,
  ToolCallItem,
  TurnTokenSummary,
} from "../../src/shared/types.js";
import { t } from "../../src/shared/i18n.js";
import { partitionToolCallsForDisplay } from "../../src/shared/chatFeatures.js";
import { bindCodeCopyButtons, escapeHtml } from "../shared/domUtils.js";
import { renderMarkdown } from "../markdown.js";
import {
  MAX_THOUGHT_CHARS,
  MAX_TIMELINE_MESSAGES,
  MAX_TOOL_DETAIL_CHARS,
  STREAM_RENDER_INTERVAL_MS,
  type ActiveTurnNodes,
  type NoticeLevel,
  type WebviewContext,
} from "./state.js";

export interface TimelineCallbacks {
  setStreamingState: (streaming: boolean, runningLabel?: string) => void;
  openRevertConfirmDock: (cpId: string) => void;
  showSkillsNotice: (message: string, level?: NoticeLevel) => void;
  rerenderHarness: () => void;
  showHarnessNotice: (message: string, level: NoticeLevel) => void;
}

export function createTimelineController(ctx: WebviewContext, callbacks: TimelineCallbacks) {
  const {
    dom,
    state,
    post,
    getUiLocale,
    formatNum,
    getThoughtTruncationPrefix,
    getTagDisplayIcon,
    getModelDisplayLabel,
    openLightbox,
  } = ctx;

  function scrollToBottomIfNeeded(): void {
    if (state.autoScroll) {
      dom.timeline.scrollTop = dom.timeline.scrollHeight;
    }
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

  function clearPermissionQueue(): void {
    state.permissionQueue = [];
    renderActivePermissionCard();
  }

  function renderActivePermissionCard(): void {
    const slot = dom.permissionSlot;
    if (!slot) return;
    if (state.permissionQueue.length === 0) {
      slot.classList.add("hidden");
      slot.innerHTML = "";
      return;
    }

    const req = state.permissionQueue[0];
    slot.classList.remove("hidden");
    slot.innerHTML = "";

    const card = document.createElement("div");
    card.className = "permission-card";

    const header = document.createElement("div");
    header.className = "permission-header";

    const title = document.createElement("div");
    title.className = "permission-title";
    title.textContent = `${t(getUiLocale(), "permissionTitleFallback")}: ${req.toolCall.title}`;
    header.appendChild(title);

    if (state.permissionQueue.length > 1) {
      const queueBadge = document.createElement("span");
      queueBadge.className = "permission-queue-badge";
      queueBadge.textContent = t(getUiLocale(), "permissionMoreWaiting", {
        count: state.permissionQueue.length - 1,
      });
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

    const guardDelayMs = Math.max(0, 250 - (Date.now() - state.lastPermissionDismissedAt));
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
        state.lastPermissionDismissedAt = Date.now();
        state.permissionQueue = state.permissionQueue.filter(
          (item) => item.requestId !== req.requestId
        );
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
    slot.appendChild(card);
  }

  function appendPermissionCard(req: PermissionRequestItem): void {
    dom.emptyState.classList.add("hidden");
    if (!state.permissionQueue.some((item) => item.requestId === req.requestId)) {
      state.permissionQueue.push(req);
    }
    renderActivePermissionCard();
  }

  function clearTimeline(): void {
    cancelScheduledRender(state.activeTurn);
    for (const child of Array.from(dom.timeline.children)) {
      if (child.id !== "harnessTimelineCard") {
        child.remove();
      }
    }
    if (!dom.timeline.contains(dom.emptyState)) {
      dom.timeline.prepend(dom.emptyState);
    }
    dom.emptyState.classList.remove("hidden");
    state.activeTurn = null;
    state.turnCounter = 0;
    clearPermissionQueue();
    callbacks.setStreamingState(false);
    if (
      state.composerExecMode === "harness" &&
      !dom.timeline.querySelector("#harnessTimelineCard")
    ) {
      callbacks.rerenderHarness();
    }
  }

  function pruneTimelineIfNeeded(): void {
    const messageCards = Array.from(dom.timeline.children).filter(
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
      if (state.activeTurn && target === state.activeTurn.root) break;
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

    let firstMsg = dom.timeline.firstElementChild;
    while (
      firstMsg &&
      (firstMsg === dom.emptyState || firstMsg.classList.contains("timeline-trim-notice"))
    ) {
      firstMsg = firstMsg.nextElementSibling;
    }
    while (firstMsg && firstMsg.classList.contains("turn-divider")) {
      const next = firstMsg.nextElementSibling;
      firstMsg.remove();
      firstMsg = next;
    }

    let notice = dom.timeline.querySelector<HTMLElement>(".timeline-trim-notice");
    if (!notice) {
      notice = document.createElement("div");
      notice.className = "timeline-trim-notice";
      dom.timeline.insertBefore(notice, dom.timeline.firstChild);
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
    dom.emptyState.classList.add("hidden");

    const hasPreviousMessage = Boolean(
      dom.timeline.querySelector(".msg-user, .msg-assistant, .turn-error")
    );
    state.turnCounter++;
    if (hasPreviousMessage) {
      const divider = document.createElement("div");
      divider.className = "turn-divider";
      divider.setAttribute("role", "separator");
      const label = document.createElement("span");
      label.className = "turn-divider-label";
      label.textContent =
        getUiLocale() === "vi"
          ? `Lượt ${state.turnCounter}`
          : getUiLocale() === "ja"
            ? `ターン ${state.turnCounter}`
            : `Turn ${state.turnCounter}`;
      divider.appendChild(label);
      dom.timeline.appendChild(divider);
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
        callbacks.openRevertConfirmDock(checkpointId);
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

    dom.timeline.appendChild(card);
    pruneTimelineIfNeeded();
    state.autoScroll = true;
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
    dom.emptyState.classList.add("hidden");
    cancelScheduledRender(state.activeTurn);
    const reqId = modelId || state.currentModelId;
    const reqLabel = modelLabel || getModelDisplayLabel(reqId);
    callbacks.setStreamingState(true, reqLabel);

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
    dom.timeline.appendChild(root);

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

    state.activeTurn = turn;
    pruneTimelineIfNeeded();
    scrollToBottomIfNeeded();
  }

  function appendThoughtChunk(text: string): void {
    if (!state.activeTurn) startAssistantTurn();
    const turn = state.activeTurn!;
    turn.thoughtDetails?.classList.remove("hidden");
    turn.thoughtCharsTotal += text.length;
    turn.thoughtBuffer += text;

    if (turn.thoughtBuffer.length > MAX_THOUGHT_CHARS) {
      const prefix = getThoughtTruncationPrefix();
      const keepLen = Math.max(
        1000,
        Math.floor(MAX_THOUGHT_CHARS * 0.85) - prefix.length
      );
      turn.thoughtBuffer = prefix + turn.thoughtBuffer.slice(-keepLen);
      turn.thoughtTruncated = true;
    }

    turn.thoughtDirty = true;
    updateThoughtSummary(turn, false);
    syncThoughtBodyIfOpen(turn);
    scrollToBottomIfNeeded();
  }

  function flushAnswerRender(turn: ActiveTurnNodes): void {
    cancelScheduledRender(turn);
    if (!turn.answerBuffer) return;
    turn.answerEl.innerHTML = renderMarkdown(turn.answerBuffer, t(getUiLocale(), "copyBtn"));
    bindCodeCopyButtons(turn.answerEl, {
      getCopyLabel: () => t(getUiLocale(), "copyBtn"),
      getCopiedLabel: () => t(getUiLocale(), "copiedBtn"),
      getFailedLabel: () =>
        getUiLocale() === "vi" ? "Lỗi" : getUiLocale() === "ja" ? "失敗" : "Failed",
      resetDelayMs: 1200,
    });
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
    if (!state.activeTurn) startAssistantTurn();
    const turn = state.activeTurn!;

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
    if (!state.activeTurn) startAssistantTurn();
    const turn = state.activeTurn!;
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
    if (!state.activeTurn) startAssistantTurn();
    const turn = state.activeTurn!;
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
    callbacks.setStreamingState(false);
    const turn = state.activeTurn;
    if (turn) {
      flushAnswerRender(turn);
      turn.typingEl.remove();

      if (turn.thoughtDetails) {
        if (turn.thoughtCharsTotal === 0) {
          turn.thoughtDetails.remove();
          turn.thoughtDetails = null;
        } else {
          updateThoughtSummary(turn, true);
          syncThoughtBodyIfOpen(turn);
        }
      }

      const finalModelText = formatAnsweredModelLabel(
        turn.requestedModelId,
        turn.requestedModelLabel,
        modelsUsed
      );
      turn.modelBadgeEl.classList.add("completed");
      turn.modelBadgeEl.textContent = `✦ ${finalModelText}`;

      if (turnTokens && turnTokens.total > 0) {
        const loc = getUiLocale();
        const inLbl = loc === "vi" ? "vào" : loc === "ja" ? "入力" : "in";
        const outLbl = loc === "vi" ? "ra" : loc === "ja" ? "出力" : "out";
        turn.turnTokensEl.textContent = `${formatNum(turnTokens.input)} ${inLbl} / ${formatNum(turnTokens.output)} ${outLbl} tok`;
      }

      if (error) {
        const errBox = document.createElement("div");
        errBox.className = "turn-error";
        errBox.textContent = error;
        turn.root.appendChild(errBox);
      } else if (stopReason === "cancelled" && !turn.answerBuffer.trim()) {
        const cancelNote = document.createElement("div");
        cancelNote.className = "typing-indicator";
        cancelNote.textContent = t(getUiLocale(), "phaseStopped");
        turn.root.appendChild(cancelNote);
      }

      const elapsedLabel = t(getUiLocale(), "elapsedUnit", {
        sec: ((Date.now() - turn.startedAt) / 1000).toFixed(1),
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
      turn.root.appendChild(footerEl);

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
        turn.root.appendChild(filesDetails);
      }

      syncTurnToolsLayout(turn, true);

      turn.finished = true;
      turn.answerBuffer = "";
      turn.toolNodes.clear();
      turn.toolOrder = [];
      turn.toolStatuses.clear();
      if (turn.thoughtDetails?.open) {
        turn.thoughtBuffer = "";
      }
      state.activeTurn = null;
    } else if (error) {
      appendSystemNotice(error);
    }
    if (stopReason === "cancelled" || stopReason === "error") {
      clearPermissionQueue();
    }
    scrollToBottomIfNeeded();
  }

  function appendSystemNotice(message: string, level: NoticeLevel = "error"): void {
    dom.emptyState.classList.add("hidden");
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
    dom.timeline.appendChild(box);
    scrollToBottomIfNeeded();
  }

  function showActiveTabNotice(message: string, level: NoticeLevel = "error"): void {
    if (!dom.settingsPanel.classList.contains("hidden") && state.activeSettingsTab === "skills") {
      callbacks.showSkillsNotice(message, level);
      return;
    }
    if (state.composerExecMode === "harness") {
      callbacks.showHarnessNotice(message, level);
    } else {
      appendSystemNotice(message, level);
    }
  }

  function bindEvents(): void {
    dom.timeline.addEventListener("scroll", () => {
      const distanceFromBottom =
        dom.timeline.scrollHeight - dom.timeline.scrollTop - dom.timeline.clientHeight;
      state.autoScroll = distanceFromBottom < 48;
    });

    dom.imageLightbox.addEventListener("click", () => {
      dom.imageLightbox.classList.add("hidden");
      dom.lightboxImg.src = "";
    });
  }

  return {
    clearTimeline,
    clearPermissionQueue,
    appendUserEcho,
    startAssistantTurn,
    appendThoughtChunk,
    appendMessageChunk,
    upsertToolCall,
    updatePlanCard,
    appendPermissionCard,
    finishAssistantTurn,
    appendSystemNotice,
    showActiveTabNotice,
    bindEvents,
  };
}
