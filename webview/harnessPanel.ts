import type { OrchestratorDashboardSnapshot, RunState } from "../src/orchestrator/types.js";
import { t, type UiLocale } from "../src/shared/i18n.js";
import {
  buildDynamicEdges,
  buildRunReportSummary,
  computeRunElapsedMs,
  filterRecentRuns,
  formatAgentDuration,
  formatCompactTokens,
  formatElapsedDuration,
  formatInlineReportMarkdown,
  getNodeErrorInfo,
  groupAgentsIntoTiers,
  isStageRunning,
} from "./harness/graphModel.js";
import { drawGraphEdges } from "./harness/svgEdges.js";
import {
  buildActiveRunBodyHtml,
  buildDockContentHtml,
  buildIdleShellHtml,
  buildRecentRowsHtml,
  buildRunAttachmentsHtml,
} from "./harness/templates.js";
import {
  LEAD_NODE_ID,
  type GraphEdge,
  type HarnessInlineDeps,
  type HarnessInspectorTab,
  type HarnessNoticeLevel,
  type HarnessSubView,
  type HarnessTopBarState,
  type NodeIssueKind,
} from "./harness/types.js";
import { copyTextWithFallback, escapeHtml } from "./shared/domUtils.js";

export type { HarnessInlineDeps, HarnessTopBarState, NodeIssueKind };
export { buildRunAttachmentsHtml, buildRunReportSummary, formatInlineReportMarkdown, getNodeErrorInfo };

function buildContinueReason(run: RunState, locale: UiLocale): string {
  const doneTasks = run.tasks.filter((tk) => tk.status === "completed").length;
  const progressPrefix =
    run.tasks.length > 0
      ? locale === "vi"
        ? `Đã xong ${doneTasks}/${run.tasks.length} việc · `
        : locale === "ja"
        ? `${doneTasks}/${run.tasks.length} タスク完了 · `
        : `${doneTasks}/${run.tasks.length} task(s) done · `
      : "";
  const detail =
    run.lastError ||
    (run.stage === "STOPPED"
      ? locale === "vi"
        ? "Đang dừng. Bấm Làm tiếp để chạy nốt phần còn lại."
        : locale === "ja"
        ? "停止中です。再開で残りを続行します。"
        : "Stopped. Click Resume to continue remaining work."
      : run.stage === "PAUSED_QUOTA"
      ? locale === "vi"
        ? "Tạm dừng do hết hạn mức."
        : locale === "ja"
        ? "クォータ上限で一時停止中です。"
        : "Paused due to quota limit."
      : run.stage === "PAUSED_RESOURCE"
      ? locale === "vi"
        ? "Tạm dừng do thiếu RAM/ổ C."
        : locale === "ja"
        ? "リソース不足で一時停止中です。"
        : "Paused due to low RAM/disk."
      : locale === "vi"
      ? "Tạm dừng do gặp lỗi. Bấm để làm tiếp."
      : locale === "ja"
      ? "エラーで停止しました。再開できます。"
      : "Paused due to an error. Click Resume to retry.");
  return `${progressPrefix}${detail}`;
}

export function createHarnessPanelController(deps: HarnessInlineDeps) {
  const topBadge = document.getElementById("harnessStatusDot");
  const dockSlot = document.getElementById("harnessDockSlot");
  let latest: OrchestratorDashboardSnapshot | null = null;
  let cardEl: HTMLElement | null = null;
  let subView: HarnessSubView = "graph";
  let consoleFilter = "ALL";
  let promptOpen = false;
  let selectedNodeId: string | null = null;
  let inspTab: HarnessInspectorTab = "io";
  let inspUserPickedTab = false;
  let inspBodyCollapsed = false;
  let inspBodyHeight = 148;
  let inspResizingJustFinished = false;
  let elapsedTimerId: number | null = null;
  let resizeObs: ResizeObserver | null = null;
  let lastRunIdRendered: string | null = null;
  let forceShowWhenIdle = false;
  let lastRenderedEdges: GraphEdge[] = [];
  let noticeText = "";
  let noticeLevel: HarnessNoticeLevel = "info";
  let noticeTimerId: number | null = null;
  let historySearch = "";
  let historyDate = "";

  // Close node inspector when clicking blank space outside node boxes within the Team AI view
  deps.timeline.addEventListener("click", (ev) => {
    if (!forceShowWhenIdle || !latest?.activeRun || subView !== "graph" || !selectedNodeId) {
      return;
    }
    if (inspResizingJustFinished) {
      inspResizingJustFinished = false;
      return;
    }
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (
      target.closest(
        "[data-h-node], .h-inspector, .h-prompt-strip, .h-err-bar, .h-inline-notice, .h-dock-bar, button, a, input, textarea, select, summary"
      )
    ) {
      return;
    }
    selectedNodeId = null;
    render();
  });

  let lastTopBarState: HarnessTopBarState = {
    hasRun: false,
    running: false,
    canContinue: false,
    showBack: false,
    subView: "graph",
    govZone: "green",
    govTooltip: "",
    slotBarsHtml: "",
    usedSlots: 0,
    maxSlots: 3,
  };

  function bindRecentListEvents(container: HTMLElement): void {
    container.querySelectorAll<HTMLButtonElement>("[data-h-view-run]").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.hViewRun;
        if (id) deps.post({ type: "orchestratorViewRun", runId: id });
      })
    );
    container.querySelectorAll<HTMLButtonElement>("[data-h-resume]").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.hResume;
        if (id) deps.post({ type: "orchestratorResumeRun", runId: id });
      })
    );
  }

  function emitTopBarState(next: HarnessTopBarState): void {
    lastTopBarState = next;
    deps.onHeaderStateChange?.(next);
  }

  function dismissNotice(): void {
    noticeText = "";
    if (noticeTimerId !== null) {
      clearTimeout(noticeTimerId);
      noticeTimerId = null;
    }
    render();
  }

  function showNotice(message: string, level: HarnessNoticeLevel = "info"): void {
    noticeText = message;
    noticeLevel = level;
    if (noticeTimerId !== null) {
      clearTimeout(noticeTimerId);
    }
    noticeTimerId = window.setTimeout(() => {
      noticeText = "";
      noticeTimerId = null;
      render();
    }, 4500);
    render();
  }

  function ensureCardMounted(): HTMLElement {
    if (!cardEl || !deps.timeline.contains(cardEl)) {
      cardEl = document.createElement("section");
      cardEl.id = "harnessTimelineCard";
      cardEl.className = "h-flat-root h-flow-root";
      cardEl.setAttribute("aria-label", "Team AI");
      deps.timeline.appendChild(cardEl);
    }
    return cardEl;
  }

  function disconnectResizeObserver(): void {
    if (resizeObs) {
      resizeObs.disconnect();
      resizeObs = null;
    }
  }

  function syncElapsedTimer(): void {
    const run = latest?.activeRun;
    const running = isStageRunning(run?.stage);
    if (!running) {
      if (elapsedTimerId !== null) {
        clearInterval(elapsedTimerId);
        elapsedTimerId = null;
      }
      return;
    }
    if (elapsedTimerId === null) {
      elapsedTimerId = window.setInterval(() => {
        const activeRun = latest?.activeRun;
        if (!activeRun || !isStageRunning(activeRun.stage)) {
          if (elapsedTimerId !== null) {
            clearInterval(elapsedTimerId);
            elapsedTimerId = null;
          }
          return;
        }
        const elapsedEl = cardEl?.querySelector<HTMLElement>("[data-h-elapsed]");
        if (elapsedEl) {
          elapsedEl.textContent = `${formatElapsedDuration(computeRunElapsedMs(activeRun, true))} · ${formatCompactTokens(activeRun.usage.totalTokens)}`;
        }
        cardEl?.querySelectorAll<HTMLElement>("[data-h-agent-elapsed]").forEach((el) => {
          const agentId = el.dataset.hAgentElapsed;
          const ag = activeRun.agents?.find((a) => a.id === agentId);
          if (ag && ag.status === "running") {
            el.textContent = formatAgentDuration(ag);
          }
        });
      }, 1000);
    }
  }

  function isRunning(): boolean {
    return isStageRunning(latest?.activeRun?.stage);
  }

  function setHarnessModeActive(active: boolean): void {
    forceShowWhenIdle = active;
    if (active) {
      deps.post({ type: "orchestratorRefresh" });
    }
    render();
  }

  function drawEdges(): void {
    const stage = cardEl?.querySelector<HTMLElement>("#hGraphStage");
    const svg = cardEl?.querySelector<SVGSVGElement>("#hGraphSvg");
    if (!stage || !svg) return;
    drawGraphEdges({ stage, svg, edges: lastRenderedEdges, selectedNodeId });
  }

  function attachResizeObserver(): void {
    disconnectResizeObserver();
    const stage = cardEl?.querySelector<HTMLElement>("#hGraphStage");
    if (!stage || typeof ResizeObserver === "undefined") return;
    resizeObs = new ResizeObserver(() => drawEdges());
    resizeObs.observe(stage);
    const scroller = cardEl?.querySelector<HTMLElement>(".h-diagram-scroll");
    if (scroller && !scroller.dataset.hScrollBound) {
      scroller.dataset.hScrollBound = "1";
      let rafId: number | null = null;
      scroller.addEventListener(
        "scroll",
        () => {
          if (rafId !== null) return;
          rafId = requestAnimationFrame(() => {
            rafId = null;
            drawEdges();
          });
        },
        { passive: true }
      );
    }
  }

  function renderDockSlot(run: RunState | null, locale: UiLocale): void {
    if (!dockSlot) return;
    const dockContent = buildDockContentHtml(latest, run, locale);
    if (!dockContent) {
      dockSlot.classList.add("hidden");
      dockSlot.innerHTML = "";
      return;
    }
    dockSlot.innerHTML = dockContent;
    dockSlot.classList.remove("hidden");
    dockSlot.querySelectorAll<HTMLButtonElement>("[data-h-action='keep']").forEach((b) =>
      b.addEventListener("click", () => deps.post({ type: "orchestratorKeepStoppedFiles" }))
    );
    dockSlot.querySelectorAll<HTMLButtonElement>("[data-h-action='rollback']").forEach((b) =>
      b.addEventListener("click", () => deps.post({ type: "orchestratorRollbackRun" }))
    );
    dockSlot.querySelectorAll<HTMLButtonElement>("[data-h-esc-id]").forEach((b) =>
      b.addEventListener("click", () => {
        const escId = b.dataset.hEscId;
        const opt = b.dataset.hEscOpt || "";
        if (escId && run) {
          deps.post({
            type: "orchestratorResolveEscalation",
            runId: run.runId,
            escalationId: escId,
            resolution: opt,
          });
        }
      })
    );
  }

  function renderIdleView(host: HTMLElement, locale: UiLocale, noticeHtml: string): void {
    lastRunIdRendered = null;
    selectedNodeId = null;
    const recentTitle = t(locale, "harnessRecentRunsTitle");
    const hasFilter = Boolean(historySearch.trim() || historyDate);
    const totalRuns = latest?.recentRuns.length ?? 0;

    // Reuse persistent filter bar DOM so typing in search/date inputs never loses focus
    if (!host.querySelector<HTMLElement>("[data-h-idle-shell]")) {
      host.innerHTML = buildIdleShellHtml(locale, recentTitle, historySearch, historyDate, hasFilter);
      const searchEl = host.querySelector<HTMLInputElement>("[data-h-hist-search]");
      const dateEl = host.querySelector<HTMLInputElement>("[data-h-hist-date]");
      const clearEl = host.querySelector<HTMLButtonElement>("[data-h-hist-clear]");
      const syncIdleList = () => {
        const listEl = host.querySelector<HTMLElement>("[data-h-recent-list]");
        const curLocale = deps.getLocale();
        const runs = latest?.recentRuns || [];
        if (listEl) {
          listEl.innerHTML = buildRecentRowsHtml(runs, historySearch, historyDate, curLocale);
          bindRecentListEvents(listEl);
        }
        clearEl?.classList.toggle("hidden", !(historySearch.trim() || historyDate));
        const cntEl = host.querySelector<HTMLElement>("[data-h-recent-count]");
        if (cntEl) {
          cntEl.textContent = String(filterRecentRuns(runs, historySearch, historyDate).length);
        }
      };
      searchEl?.addEventListener("input", () => {
        historySearch = searchEl.value;
        syncIdleList();
      });
      dateEl?.addEventListener("change", () => {
        historyDate = dateEl.value;
        syncIdleList();
      });
      clearEl?.addEventListener("click", () => {
        historySearch = "";
        historyDate = "";
        if (searchEl) searchEl.value = "";
        if (dateEl) dateEl.value = "";
        syncIdleList();
      });
    }

    const noticeSlot = host.querySelector<HTMLElement>("[data-h-notice-slot]");
    if (noticeSlot) {
      noticeSlot.innerHTML = noticeHtml;
      noticeSlot.querySelector<HTMLButtonElement>("[data-h-dismiss-notice]")?.addEventListener("click", dismissNotice);
    }
    const titleEl = host.querySelector<HTMLElement>("[data-h-recent-title]");
    if (titleEl) titleEl.textContent = recentTitle;
    const searchEl = host.querySelector<HTMLInputElement>("[data-h-hist-search]");
    if (searchEl) {
      searchEl.placeholder = t(locale, "teamHistorySearchPlaceholder");
      if (document.activeElement !== searchEl && searchEl.value !== historySearch) {
        searchEl.value = historySearch;
      }
    }
    const dateEl = host.querySelector<HTMLInputElement>("[data-h-hist-date]");
    if (dateEl) {
      dateEl.title = t(locale, "historyDateFilterTitle");
      if (document.activeElement !== dateEl && dateEl.value !== historyDate) {
        dateEl.value = historyDate;
      }
    }
    const clearEl = host.querySelector<HTMLButtonElement>("[data-h-hist-clear]");
    if (clearEl) {
      clearEl.title = t(locale, "historyClearFilterTitle");
      clearEl.classList.toggle("hidden", !hasFilter);
    }
    const runs = latest?.recentRuns || [];
    const countEl = host.querySelector<HTMLElement>("[data-h-recent-count]");
    if (countEl) {
      countEl.textContent = String(totalRuns > 0 ? filterRecentRuns(runs, historySearch, historyDate).length : 0);
    }
    const listEl = host.querySelector<HTMLElement>("[data-h-recent-list]");
    if (listEl) {
      listEl.innerHTML = buildRecentRowsHtml(runs, historySearch, historyDate, locale);
      bindRecentListEvents(listEl);
    }
    disconnectResizeObserver();
    syncElapsedTimer();
  }

  function bindActiveRunEvents(host: HTMLElement, run: RunState): void {
    const showCopiedFeedback = (btn: HTMLButtonElement) => {
      const curLocale = deps.getLocale();
      const resetLabel = curLocale === "ja" ? "コピー" : "Copy";
      btn.textContent = curLocale === "vi" ? "Đã copy" : curLocale === "ja" ? "コピー済" : "Copied";
      window.setTimeout(() => {
        if (btn.isConnected) btn.textContent = resetLabel;
      }, 1200);
    };

    host.querySelector<HTMLButtonElement>("[data-h-toggle-prompt]")?.addEventListener("click", () => {
      promptOpen = !promptOpen;
      render();
    });
    host.querySelectorAll<HTMLButtonElement>("[data-h-node]").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.hNode;
        if (!id) return;
        if (selectedNodeId !== id) {
          inspUserPickedTab = false;
          inspBodyCollapsed = false;
        }
        selectedNodeId = selectedNodeId === id ? null : id;
        render();
      })
    );
    host.querySelector<HTMLButtonElement>("[data-h-close-insp]")?.addEventListener("click", () => {
      selectedNodeId = null;
      render();
    });
    host.querySelector<HTMLButtonElement>("[data-h-insp-collapse]")?.addEventListener("click", () => {
      inspBodyCollapsed = !inspBodyCollapsed;
      render();
    });
    host.querySelector<HTMLButtonElement>("[data-h-copy-errors]")?.addEventListener("click", (ev) => {
      const btn = ev.currentTarget as HTMLButtonElement;
      const errItems = Array.from(host.querySelectorAll<HTMLElement>(".h-insp-err-item"));
      const text = errItems.map((el) => (el.textContent || "").replace(/^•\s*/, "")).join("\n");
      if (!text) return;
      copyTextWithFallback(text, () => showCopiedFeedback(btn));
    });
    host.querySelector<HTMLButtonElement>("[data-h-open-report]")?.addEventListener("click", () => {
      subView = "report";
      render();
    });
    host.querySelector<HTMLButtonElement>("[data-h-copy-report]")?.addEventListener("click", (ev) => {
      const btn = ev.currentTarget as HTMLButtonElement;
      const md = formatInlineReportMarkdown(run, deps.getLocale());
      copyTextWithFallback(md, () => showCopiedFeedback(btn));
    });
    host.querySelector<HTMLElement>("[data-h-insp-resize]")?.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const startY = ev.clientY;
      const startH = inspBodyHeight;
      let moved = false;
      const onMove = (moveEv: MouseEvent) => {
        moved = true;
        const nextH = Math.max(96, Math.min(380, startH + (startY - moveEv.clientY)));
        inspBodyHeight = nextH;
        const liveBodyEl = host.querySelector<HTMLElement>(".h-insp-body");
        if (liveBodyEl) liveBodyEl.style.height = `${nextH}px`;
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        if (moved) {
          inspResizingJustFinished = true;
          window.setTimeout(() => {
            inspResizingJustFinished = false;
          }, 0);
        }
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
    host.querySelectorAll<HTMLButtonElement>("[data-h-insp-tab]").forEach((b) =>
      b.addEventListener("click", () => {
        const tab = b.dataset.hInspTab;
        if (tab === "io" || tab === "errors" || tab === "tools") {
          inspTab = tab;
          inspUserPickedTab = true;
          inspBodyCollapsed = false;
          render();
        }
      })
    );
    host.querySelectorAll<HTMLButtonElement>("[data-h-open-console]").forEach((b) =>
      b.addEventListener("click", () => {
        consoleFilter = b.dataset.hOpenConsole || "ALL";
        subView = "console";
        render();
        const st = host.querySelector<HTMLElement>("#hConsoleStream");
        if (st) st.scrollTop = st.scrollHeight;
      })
    );
    host.querySelectorAll<HTMLButtonElement>("[data-h-cf]").forEach((b) =>
      b.addEventListener("click", () => {
        consoleFilter = b.dataset.hCf || "ALL";
        render();
        const st = host.querySelector<HTMLElement>("#hConsoleStream");
        if (st) st.scrollTop = st.scrollHeight;
      })
    );
    host.querySelectorAll<HTMLButtonElement>("[data-h-stop-worker]").forEach((b) =>
      b.addEventListener("click", () => {
        const taskId = b.dataset.hStopWorker;
        const runId = b.dataset.hRunId;
        if (taskId && runId) {
          deps.post({ type: "orchestratorStopWorker", runId, taskId });
        }
      })
    );
    host.querySelectorAll<HTMLButtonElement>("[data-h-open-file]").forEach((b) =>
      b.addEventListener("click", () => {
        const file = b.dataset.hOpenFile;
        const runId = b.dataset.hRunId;
        if (file && runId) {
          deps.post({ type: "orchestratorOpenArtifact", runId, file });
        }
      })
    );
    host.querySelectorAll<HTMLButtonElement>("[data-h-open-ws-file]").forEach((b) =>
      b.addEventListener("click", () => {
        const wsFile = b.dataset.hOpenWsFile;
        if (wsFile) {
          deps.post({ type: "openFile", path: wsFile });
        }
      })
    );
    host.querySelectorAll<HTMLButtonElement>("[data-h-preview-img]").forEach((b) =>
      b.addEventListener("click", () => {
        const src = b.dataset.hPreviewImg;
        if (src) {
          deps.onOpenImage?.(src, b.dataset.hPreviewAlt);
        }
      })
    );
    host.querySelector<HTMLButtonElement>("[data-h-dismiss-notice]")?.addEventListener("click", dismissNotice);
    host.querySelectorAll<HTMLButtonElement>("[data-h-resume]").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.hResume;
        if (id) deps.post({ type: "orchestratorResumeRun", runId: id });
      })
    );
  }

  function render(): void {
    const locale = deps.getLocale();
    const run = latest?.activeRun ?? null;
    const running = isStageRunning(run?.stage);

    if (topBadge) {
      topBadge.classList.toggle("hidden", !run);
      topBadge.classList.toggle("is-running", running);
      topBadge.classList.toggle("is-waiting", run?.stage === "WAITING_USER");
    }
    deps.onRunningChange?.(running);

    const hasPendingRollback = Boolean(latest && latest.stopPendingRollbackFiles.length > 0);
    if (!run && !hasPendingRollback && !forceShowWhenIdle) {
      disconnectResizeObserver();
      if (cardEl && deps.timeline.contains(cardEl)) {
        cardEl.remove();
        cardEl = null;
      }
      if (dockSlot) {
        dockSlot.classList.add("hidden");
        dockSlot.innerHTML = "";
      }
      syncElapsedTimer();
      return;
    }

    const host = ensureCardMounted();
    const isNewRun = Boolean(run && run.runId !== lastRunIdRendered);
    if (!run) {
      subView = "graph";
    } else if (isNewRun) {
      lastRunIdRendered = run.runId;
      subView = "graph";
      selectedNodeId = null;
      consoleFilter = "ALL";
    }
    if (run && selectedNodeId !== null && selectedNodeId !== LEAD_NODE_ID && !run.agents?.some((a) => a.id === selectedNodeId)) {
      selectedNodeId = null;
    }

    renderDockSlot(run, locale);

    const gov = latest?.governor ?? null;
    const govZone = gov?.zone ?? "green";
    const maxSlots = gov?.maxWorkers ?? 3;
    const usedSlots = run?.agents?.filter((a) => a.status === "running").length ?? 0;
    const isErrRun = Boolean(run && (run.stage === "FAILED" || run.stage === "STOPPED"));
    const canContinue = Boolean(run && !running && run.stage !== "COMPLETED");

    const slotBars =
      maxSlots === 0
        ? `<span class="h-slot-bar is-err"></span>`
        : Array.from({ length: maxSlots })
            .map((_, i) => {
              const cls = i < usedSlots ? "is-used" : isErrRun && i === 0 ? "is-err" : "";
              return `<span class="h-slot-bar ${cls}"></span>`;
            })
            .join("");
    const govTooltip = gov
      ? `[${govZone.toUpperCase()}] C: ${gov.snapshot.freeDiskC_GB} GB · RAM: ${gov.snapshot.freeRamGB} GB · Cache: ${gov.snapshot.agyCacheMB} MB`
      : "";

    const noticeHtml = noticeText
      ? `<div class="h-inline-notice lv-${escapeHtml(noticeLevel)}"><span>${escapeHtml(noticeText)}</span><button type="button" class="h-notice-close" data-h-dismiss-notice title="${escapeHtml(t(locale, "closeTitle"))}">×</button></div>`
      : "";

    emitTopBarState({
      hasRun: Boolean(run),
      running,
      canContinue,
      showBack: Boolean(run) && !running,
      subView,
      govZone,
      govTooltip,
      slotBarsHtml: slotBars,
      usedSlots,
      maxSlots,
    });

    if (!run) {
      renderIdleView(host, locale, noticeHtml);
      return;
    }

    const tiers = groupAgentsIntoTiers(run);
    lastRenderedEdges = buildDynamicEdges(run, tiers, locale);
    const hasOpenEscalations = (run.escalations || []).some((e) => !e.resolved);
    const errReason = canContinue ? buildContinueReason(run, locale) : "";

    const bodyHtml = buildActiveRunBodyHtml({
      run,
      locale,
      running,
      canContinue,
      hasOpenEscalations,
      errReason,
      subView,
      promptOpen,
      tiers,
      selectedNodeId,
      inspTab,
      inspUserPickedTab,
      inspBodyCollapsed,
      consoleFilter,
    });

    // Preserve scroll positions across live state updates so views never jump back to top
    const prevDiagramEl = host.querySelector<HTMLElement>(".h-diagram-scroll");
    const prevDiagramScrollTop = prevDiagramEl ? prevDiagramEl.scrollTop : 0;
    const prevConsoleEl = host.querySelector<HTMLElement>("#hConsoleStream");
    const prevConsoleScrollTop = prevConsoleEl ? prevConsoleEl.scrollTop : 0;
    const wasConsoleAtBottom = prevConsoleEl
      ? prevConsoleEl.scrollHeight - prevConsoleEl.scrollTop - prevConsoleEl.clientHeight < 32
      : true;
    const prevInspBodyEl = host.querySelector<HTMLElement>(".h-insp-body");
    const prevInspBodyScrollTop = prevInspBodyEl ? prevInspBodyEl.scrollTop : 0;
    const prevReportBodyEl = host.querySelector<HTMLElement>(".h-report-body");
    const prevReportBodyScrollTop = prevReportBodyEl ? prevReportBodyEl.scrollTop : 0;
    const prevTimelineScrollTop = deps.timeline.scrollTop;

    host.innerHTML = `${noticeHtml}${bodyHtml}`;

    // Always apply dynamic inspector height via CSSStyleDeclaration (strict CSP forbids inline style="" attributes)
    const renderedInspBodyEl = host.querySelector<HTMLElement>(".h-insp-body");
    if (renderedInspBodyEl) {
      renderedInspBodyEl.style.height = `${inspBodyHeight}px`;
    }

    if (!isNewRun) {
      const nextDiagramEl = host.querySelector<HTMLElement>(".h-diagram-scroll");
      if (nextDiagramEl) nextDiagramEl.scrollTop = prevDiagramScrollTop;
      const nextConsoleEl = host.querySelector<HTMLElement>("#hConsoleStream");
      if (nextConsoleEl) {
        nextConsoleEl.scrollTop = wasConsoleAtBottom
          ? nextConsoleEl.scrollHeight
          : prevConsoleScrollTop;
      }
      if (renderedInspBodyEl) renderedInspBodyEl.scrollTop = prevInspBodyScrollTop;
      const nextReportBodyEl = host.querySelector<HTMLElement>(".h-report-body");
      if (nextReportBodyEl) nextReportBodyEl.scrollTop = prevReportBodyScrollTop;
      deps.timeline.scrollTop = prevTimelineScrollTop;
    } else {
      inspUserPickedTab = false;
      inspBodyCollapsed = false;
    }

    bindActiveRunEvents(host, run);

    if (subView === "graph") {
      requestAnimationFrame(() => {
        drawEdges();
        attachResizeObserver();
      });
    } else {
      disconnectResizeObserver();
    }

    syncElapsedTimer();
    if (isNewRun) {
      deps.scrollToBottom();
    }
  }

  function applyState(snapshot: OrchestratorDashboardSnapshot | undefined): void {
    if (!snapshot) return;
    latest = snapshot;
    render();
  }

  return {
    isPanelOpen: () => false,
    openPanel: () => setHarnessModeActive(true),
    hidePanel: () => setHarnessModeActive(false),
    setHarnessModeActive,
    isRunning,
    applyState,
    showNotice,
    rerender: render,
    getTopBarState: () => lastTopBarState,
    setSubView: (next: HarnessSubView) => {
      subView = next;
      render();
      if (next === "console") {
        const st = cardEl?.querySelector<HTMLElement>("#hConsoleStream");
        if (st) st.scrollTop = st.scrollHeight;
      }
    },
    closeRunView: () => deps.post({ type: "orchestratorCloseRunView" }),
    resumeActiveRun: () => {
      const r = latest?.activeRun;
      if (r) deps.post({ type: "orchestratorResumeRun", runId: r.runId });
    },
    stopAll: () => deps.post({ type: "orchestratorStopAll" }),
    bootstrapSkills: () => deps.post({ type: "orchestratorBootstrapSkills" }),
    refresh: () => deps.post({ type: "orchestratorRefresh" }),
  };
}
