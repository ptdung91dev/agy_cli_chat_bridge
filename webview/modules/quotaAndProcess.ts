import type { ProcessRuntimeSnapshot, QuotaState } from "../../src/shared/types.js";
import { t } from "../../src/shared/i18n.js";
import { toLocalDateKey } from "../../src/shared/formatters.js";
import { escapeHtml } from "../shared/domUtils.js";
import {
  QUOTA_PIE_CIRCUMFERENCE,
  QUOTA_RING_CIRCUMFERENCE,
  type WebviewContext,
} from "./state.js";

export interface QuotaAndProcessCallbacks {
  closeAllOverlays: () => void;
  setChatViewMode: (next: "history" | "detail") => void;
}

export function createQuotaAndProcessController(
  ctx: WebviewContext,
  callbacks: QuotaAndProcessCallbacks
) {
  const { dom, state, post, getUiLocale, formatNum, getModelDisplayLabel } = ctx;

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

  function renderQuota(q: QuotaState): void {
    state.latestQuota = q;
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

    updateIndicator(dom.quotaGem5hWrap, dom.quotaGem5hFill, true, "is-gem-5h", agy?.geminiFiveHourPct, "Gemini 5h", agy?.geminiFiveHourResetAt ?? agy?.geminiResetAt);
    updateIndicator(dom.quotaGem1wWrap, dom.quotaGem1wRing, false, "is-gem-1w", agy?.geminiWeeklyPct, `Gemini ${weeklyTipLabel}`, agy?.geminiWeeklyResetAt);
    updateIndicator(dom.quotaCla5hWrap, dom.quotaCla5hFill, true, "is-cla-5h", agy?.claudeFiveHourPct, "Claude 5h", agy?.claudeFiveHourResetAt ?? agy?.claudeResetAt);
    updateIndicator(dom.quotaCla1wWrap, dom.quotaCla1wRing, false, "is-cla-1w", agy?.claudeWeeklyPct, `Claude ${weeklyTipLabel}`, agy?.claudeWeeklyResetAt);
    dom.btnQuota.removeAttribute("title");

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

    dom.quotaBody.innerHTML = `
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

    // Apply progress bar widths via CSSOM to comply with CSP
    dom.quotaBody.querySelectorAll<HTMLElement>("[data-bar-width]").forEach((el) => {
      el.style.width = el.dataset.barWidth || "0%";
    });

    document
      .getElementById("btnOpenStatsTerminal")
      ?.addEventListener("click", () => post({ type: "openQuotaStatsTerminal" }));
  }

  function renderHistoryList(): void {
    const listEl = dom.chatHistoryList;
    if (!listEl) return;
    const loc = getUiLocale();
    const hasFilter = Boolean(state.chatHistorySearchQuery.trim() || state.chatHistoryDateFilter);
    dom.btnClearChatHistoryFilter?.classList.toggle("hidden", !hasFilter);

    const validSessions = state.sessions
      .filter((s) => typeof s?.sessionId === "string" && s.sessionId.trim().length > 0)
      .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));

    if (validSessions.length === 0) {
      if (dom.chatHistoryCount) dom.chatHistoryCount.textContent = "0";
      listEl.innerHTML = `<div class="hist-empty">${escapeHtml(t(loc, "historyEmpty"))}<div class="hist-empty-hint">${escapeHtml(t(loc, "historyEmptyHint"))}</div></div>`;
      return;
    }

    const q = state.chatHistorySearchQuery.trim().toLowerCase();
    const filtered = validSessions.filter((s) => {
      if (state.chatHistoryDateFilter && toLocalDateKey(s.updatedAt) !== state.chatHistoryDateFilter) {
        return false;
      }
      if (q) {
        const hay = `${s.title || ""} ${s.modelId || ""} ${s.sessionId || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (dom.chatHistoryCount) dom.chatHistoryCount.textContent = String(filtered.length);

    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="hist-empty">${escapeHtml(t(loc, "historyNoMatches"))}</div>`;
      return;
    }

    listEl.innerHTML = "";
    const dateLocale = loc === "vi" ? "vi-VN" : loc === "ja" ? "ja-JP" : "en-US";
    const viewLabel = t(loc, "historyViewBtn");

    for (const s of filtered) {
      const row = document.createElement("div");
      row.className = `h-recent-row hist-card-row${s.sessionId === state.currentSessionId ? " is-current" : ""}`;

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
        callbacks.closeAllOverlays();
        const hasLoadedMsgs = Boolean(
          dom.timeline.querySelector(".msg-user, .msg-assistant, .turn-error")
        );
        callbacks.setChatViewMode("detail");
        if (s.sessionId !== state.currentSessionId || !hasLoadedMsgs) {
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
      listEl.appendChild(row);
    }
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

  function updateActiveModelIndicator(runningLabel?: string): void {
    const modelLabel = runningLabel || getModelDisplayLabel(state.currentModelId);
    const showSpinner =
      state.isStreaming ||
      state.latestRuntime?.phase === "starting" ||
      state.latestRuntime?.phase === "waiting" ||
      state.latestRuntime?.phase === "thinking" ||
      state.latestRuntime?.phase === "tooling" ||
      state.latestRuntime?.phase === "answering" ||
      state.latestRuntime?.phase === "cancelling";

    dom.activeModelSpinner.classList.toggle("hidden", !showSpinner);
    dom.processPhaseDot.classList.toggle("hidden", Boolean(showSpinner));

    const detail = state.latestRuntime
      ? getPhaseDisplayText(state.latestRuntime)
      : state.currentStatus === "starting"
      ? t(getUiLocale(), "procStatusStarting")
      : state.currentStatus === "error"
      ? t(getUiLocale(), "procStatusError")
      : state.currentStatus === "stopped"
      ? t(getUiLocale(), "procStatusStopped")
      : t(getUiLocale(), "phaseIdle");
    const tip = `Antigravity CLI · ${modelLabel} · ${detail}`;
    dom.processStatusChip.dataset.tooltip = tip;
    dom.processStatusChip.setAttribute("aria-label", tip);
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
      if (state.processElapsedTimerId !== null) {
        clearInterval(state.processElapsedTimerId);
        state.processElapsedTimerId = null;
      }
      dom.processElapsed.classList.add("hidden");
      return;
    }

    const updateElapsedText = () => {
      const start = state.latestRuntime?.turnStartedAt;
      if (!start) {
        dom.processElapsed.classList.add("hidden");
        return;
      }
      const sec = ((Date.now() - start) / 1000).toFixed(1);
      dom.processElapsed.textContent = t(getUiLocale(), "elapsedUnit", { sec });
      dom.processElapsed.classList.remove("hidden");
    };

    updateElapsedText();
    if (state.processElapsedTimerId === null) {
      state.processElapsedTimerId = window.setInterval(updateElapsedText, 250);
    }
  }

  function updateProcessElapsedAndButtons(runtime: ProcessRuntimeSnapshot): void {
    const showForceStop =
      state.isStreaming ||
      runtime.phase === "waiting" ||
      runtime.phase === "thinking" ||
      runtime.phase === "tooling" ||
      runtime.phase === "answering" ||
      runtime.phase === "cancelling";
    dom.btnForceStopAll.classList.toggle("hidden", !showForceStop);

    const showRestart =
      runtime.status === "stopped" ||
      runtime.status === "error" ||
      runtime.phase === "stopped" ||
      runtime.phase === "error";
    dom.btnQuickRestart.classList.toggle("hidden", !showRestart);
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
              const isKilling = state.killingPids.has(d.pid);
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

    dom.processDrawerBody.innerHTML = `
      <div class="proc-section-title">${escapeHtml(t(loc, "procParentTitle"))}</div>
      ${mainProcessHtml}
      ${activeToolsHtml}
      ${descendantsHtml}
    `;
  }

  function renderProcessStatus(runtime: ProcessRuntimeSnapshot): void {
    const loc = getUiLocale();
    state.latestRuntime = runtime;
    dom.processPhaseDot.className = getPhaseDotClass(runtime);
    dom.processPhaseText.textContent = getCompactPhaseLabel(runtime);
    updateActiveModelIndicator();

    const subCount = runtime.descendants.length + runtime.activeTools.length;
    dom.processCountLabel.textContent =
      runtime.descendants.length > 0
        ? t(loc, "processCountSubLabel", { count: runtime.descendants.length })
        : runtime.activeTools.length > 0
        ? t(loc, "processCountToolLabel", { count: runtime.activeTools.length })
        : t(loc, "processCountLabel", { count: runtime.acpPid ? 1 : 0 });
    dom.btnToggleProcessDrawer.title =
      subCount > 0
        ? t(loc, "processToggleSubTitle", { count: subCount })
        : t(loc, "processToggleTitle");

    syncProcessElapsedTimer(runtime);
    updateProcessElapsedAndButtons(runtime);

    if (state.processDrawerOpen) {
      renderProcessDrawer(runtime);
    }
  }

  function bindEvents(): void {
    dom.chatHistorySearch?.addEventListener("input", () => {
      state.chatHistorySearchQuery = dom.chatHistorySearch!.value;
      renderHistoryList();
    });

    dom.chatHistoryDate?.addEventListener("change", () => {
      state.chatHistoryDateFilter = dom.chatHistoryDate!.value;
      renderHistoryList();
    });

    dom.btnClearChatHistoryFilter?.addEventListener("click", () => {
      state.chatHistorySearchQuery = "";
      state.chatHistoryDateFilter = "";
      if (dom.chatHistorySearch) dom.chatHistorySearch.value = "";
      if (dom.chatHistoryDate) dom.chatHistoryDate.value = "";
      renderHistoryList();
    });

    dom.btnToggleProcessDrawer.addEventListener("click", () => {
      state.processDrawerOpen = !state.processDrawerOpen;
      dom.processDrawer.classList.toggle("hidden", !state.processDrawerOpen);
      dom.processDrawerChevron.textContent = state.processDrawerOpen ? "▾" : "▴";
      post({ type: "setProcessPanelExpanded", expanded: state.processDrawerOpen });
      if (state.latestRuntime) {
        renderProcessDrawer(state.latestRuntime);
      }
    });

    dom.btnCloseProcessDrawer.addEventListener("click", () => {
      state.processDrawerOpen = false;
      dom.processDrawer.classList.add("hidden");
      dom.processDrawerChevron.textContent = "▴";
      post({ type: "setProcessPanelExpanded", expanded: false });
    });

    dom.btnRefreshProcesses.addEventListener("click", () => {
      post({ type: "refreshProcesses" });
    });

    dom.btnForceStopAll.addEventListener("click", () => {
      post({ type: "forceStopAll" });
    });

    dom.btnQuickRestart.addEventListener("click", () => {
      post({ type: "restartCli" });
    });

    dom.processDrawerBody.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-kill-pid]");
      if (!btn || btn.disabled) return;
      const pid = Number(btn.dataset.killPid);
      if (!Number.isInteger(pid) || pid <= 0 || state.killingPids.has(pid)) return;
      state.killingPids.add(pid);
      if (state.latestRuntime) {
        renderProcessDrawer(state.latestRuntime);
      }
      post({ type: "killChildProcess", pid });
    });
  }

  return {
    renderQuota,
    renderHistoryList,
    updateActiveModelIndicator,
    updateProcessElapsedAndButtons,
    renderProcessStatus,
    renderProcessDrawer,
    bindEvents,
  };
}
