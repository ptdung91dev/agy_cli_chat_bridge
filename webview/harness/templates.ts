import type {
  HarnessAgentNode,
  OrchestratorDashboardSnapshot,
  RunState,
} from "../../src/orchestrator/types.js";
import { t, type UiLocale } from "../../src/shared/i18n.js";
import {
  dedupeExecutiveSummary,
  extractConciseSummary,
  formatOutcomeLabel,
  splitReportSummary,
} from "../../src/shared/runReport.js";
import { renderMarkdown } from "../markdown.js";
import { escapeHtml } from "../shared/domUtils.js";
import {
  buildConsoleLogRows,
  buildRunReportSummary,
  computeRunElapsedMs,
  filterRecentRuns,
  formatAgentDuration,
  formatCompactTokens,
  formatElapsedDuration,
  formatShortDate,
  formatShortTime,
  formatStageBadge,
  formatTaskStatusLabel,
  getCoordinatorStatusLine,
  getNodeErrorInfo,
  getPipelineStepIndex,
  getRoleLabelKey,
  isStageRunning,
  nodeStatusClass,
  summarizeEscalation,
} from "./graphModel.js";
import {
  LEAD_NODE_ID,
  type HarnessInspectorTab,
  type HarnessSubView,
} from "./types.js";

export const SVG = {
  personLead: `<svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="4.6" r="2.3"></circle><path d="M3.2 13.5c.3-2.6 2.1-4.1 4.8-4.1s4.5 1.5 4.8 4.1"></path><path d="M8 9.4l-.8 1.6.8 1.4.8-1.4-.8-1.6z" fill="currentColor" stroke="none"></path></svg>`,
  personWorker: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 4.5L2.5 8l3 3.5M10.5 4.5l3 3.5-3 3.5M9 3.5l-2 9"></path></svg>`,
  roleTriage: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.5"></circle><path d="M10.4 5.6L9.1 9.1 5.6 10.4 6.9 6.9 10.4 5.6z" fill="currentColor" fill-opacity="0.25"></path></svg>`,
  roleSpec: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 2.5h6l3 3v8a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z"></path><path d="M9.5 2.5v3h3M5.5 8h5M5.5 10.5h3.5"></path></svg>`,
  roleSpecReview: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7" cy="7" r="4"></circle><path d="M10 10l3.2 3.2M5.5 7h3M7 5.5v3"></path></svg>`,
  rolePlanner: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="4" height="3" rx="0.6"></rect><rect x="10" y="2.5" width="4" height="3" rx="0.6"></rect><rect x="10" y="10.5" width="4" height="3" rx="0.6"></rect><path d="M6 4h4M8 4v8h2"></path></svg>`,
  roleFix: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.2 3.1a3 3 0 0 0-3.5 4.2L3 11l2 2 3.7-3.7a3 3 0 0 0 4.2-3.5l-1.9 1.9-1.8-.9-.9-1.8 1.9-1.9z"></path></svg>`,
  roleTester: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2.5h4M7 2.5v3.5l-3.4 5.8a1.2 1.2 0 0 0 1 1.7h6.8a1.2 1.2 0 0 0 1-1.7L9 6V2.5"></path><path d="M5.2 10h5.6"></path></svg>`,
  roleReviewer: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.8 8S4.2 3.8 8 3.8 14.2 8 14.2 8 11.8 12.2 8 12.2 1.8 8 1.8 8z"></path><circle cx="8" cy="8" r="2"></circle></svg>`,
  roleAcceptor: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8l5 2v4.1c0 3.2-2.2 5.4-5 6.3-2.8-.9-5-3.1-5-6.3V3.8l5-2z"></path><path d="M5.8 8.1l1.5 1.5 3-3.1"></path></svg>`,
  play: `<svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4.5 3.2L12.5 8L4.5 12.8V3.2Z"></path></svg>`,
  stop: `<svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="1"></rect></svg>`,
  check: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5L6.5 11.5L12.5 4.5"></path></svg>`,
  cross: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"></path></svg>`,
  circle: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="8" cy="8" r="4.8"></circle></svg>`,
  chev: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4l4 4-4 4"></path></svg>`,
  alert: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2L14 13H2L8 2.2Z"></path><path d="M8 6.5v3M8 11.2h.01"></path></svg>`,
};

export function buildRunAttachmentsHtml(
  run: RunState,
  locale: UiLocale = "en",
  compact: boolean = false
): string {
  const list = Array.isArray(run.attachments) ? run.attachments : [];
  if (list.length === 0) return "";
  const imgHint =
    locale === "vi"
      ? "Nhấn để phóng to ảnh"
      : locale === "ja"
      ? "クリックして画像を拡大"
      : "Click to zoom image";
  const fileHint =
    locale === "vi"
      ? "Nhấn để mở tệp đính kèm"
      : locale === "ja"
      ? "クリックして添付ファイルを開く"
      : "Click to open attachment";

  const itemsHtml = list
    .map((att) => {
      const label = att.note ? `${att.name} (${att.note})` : att.name;
      if (att.previewDataUrl) {
        return `<button type="button" class="h-att-img-btn${compact ? " is-compact" : ""}" data-h-preview-img="${escapeHtml(att.previewDataUrl)}" data-h-preview-alt="${escapeHtml(att.name)}" title="${escapeHtml(`${att.name} · ${imgHint}`)}">
          <img class="h-att-thumb-img" src="${escapeHtml(att.previewDataUrl)}" alt="${escapeHtml(att.name)}" />
          ${compact ? "" : `<span class="h-att-img-name">${escapeHtml(att.name)}</span>`}
        </button>`;
      }
      const kindTag =
        att.kind === "image"
          ? locale === "vi"
            ? "Ảnh"
            : locale === "ja"
            ? "画像"
            : "IMG"
          : att.kind === "folder"
          ? locale === "vi"
            ? "Thư mục"
            : locale === "ja"
            ? "フォルダ"
            : "DIR"
          : "";
      return `<button type="button" class="h-att-chip" data-h-open-ws-file="${escapeHtml(att.path)}" title="${escapeHtml(`${att.path} · ${fileHint}`)}">
        ${kindTag ? `<span class="h-att-chip-tag">${escapeHtml(kindTag)}</span>` : ""}
        <span class="h-att-chip-name">${escapeHtml(label)}</span>
      </button>`;
    })
    .join("");
  return `<div class="h-att-strip${compact ? " is-compact" : ""}">${itemsHtml}</div>`;
}

export function buildRecentRowsHtml(
  runs: OrchestratorDashboardSnapshot["recentRuns"],
  search: string,
  dateFilter: string,
  locale: UiLocale
): string {
  if (runs.length === 0) {
    return `<div class="h-flat-empty">${escapeHtml(t(locale, "harnessNoActiveRun"))}</div>`;
  }
  const filtered = filterRecentRuns(runs, search, dateFilter);
  if (filtered.length === 0) {
    return `<div class="hist-empty">${escapeHtml(t(locale, "historyNoMatches"))}</div>`;
  }
  const viewBtnLabel = t(locale, "historyViewBtn");
  const resumeShortLabel = locale === "vi" ? "Làm tiếp" : locale === "ja" ? "再開" : "Resume";
  return filtered
    .map((r) => {
      const st = formatStageBadge(r.stage, locale);
      const dt = formatShortDate(r.updatedAt, locale);
      const reqTxt =
        r.originalRequest?.trim() ||
        (locale === "vi"
          ? "(Không có mô tả)"
          : locale === "ja"
          ? "(説明なし)"
          : "(No description)");
      const actionBtns =
        r.stage === "COMPLETED"
          ? `<button type="button" class="h-recent-btn" data-h-view-run="${escapeHtml(r.runId)}">${escapeHtml(viewBtnLabel)}</button>`
          : `<button type="button" class="h-recent-btn" data-h-view-run="${escapeHtml(r.runId)}">${escapeHtml(viewBtnLabel)}</button><button type="button" class="h-recent-btn is-primary" data-h-resume="${escapeHtml(r.runId)}">▶ ${escapeHtml(resumeShortLabel)}</button>`;
      return `
        <div class="h-recent-row">
          <div class="h-recent-body">
            <div class="h-recent-req" title="${escapeHtml(reqTxt)}">${escapeHtml(reqTxt)}</div>
            <div class="h-recent-meta">
              <span class="h-recent-badge ${st.cls}">${escapeHtml(st.label)}</span>
              ${dt ? `<span>${escapeHtml(dt)}</span>` : ""}
              <span class="h-recent-id">#${escapeHtml(r.runId.slice(-6))}</span>
            </div>
          </div>
          <div class="hist-card-actions">${actionBtns}</div>
        </div>`;
    })
    .join("");
}

export function buildIdleShellHtml(
  locale: UiLocale,
  recentTitle: string,
  historySearch: string,
  historyDate: string,
  hasFilter: boolean
): string {
  return `
    <div data-h-notice-slot></div>
    <div class="h-idle-wrap" data-h-idle-shell>
      <div class="hist-head">
        <span class="hist-title" data-h-recent-title>${escapeHtml(recentTitle)}</span>
        <span class="hist-count" data-h-recent-count>0</span>
      </div>
      <div class="hist-filter-bar" data-h-hist-filter>
        <input type="search" class="hist-search-input" data-h-hist-search placeholder="${escapeHtml(t(locale, "teamHistorySearchPlaceholder"))}" value="${escapeHtml(historySearch)}" />
        <input type="date" class="hist-date-input" data-h-hist-date title="${escapeHtml(t(locale, "historyDateFilterTitle"))}" value="${escapeHtml(historyDate)}" />
        <button type="button" class="hist-clear-btn${hasFilter ? "" : " hidden"}" data-h-hist-clear title="${escapeHtml(t(locale, "historyClearFilterTitle"))}">×</button>
      </div>
      <div class="h-recent-list" data-h-recent-list></div>
    </div>
  `;
}

export function buildDockContentHtml(
  latest: OrchestratorDashboardSnapshot | null,
  run: RunState | null,
  locale: UiLocale
): string {
  const stopRollbackHtml =
    latest && latest.stopPendingRollbackFiles.length > 0
      ? `
    <div class="h-dock-bar is-warn">
      <span class="h-dock-text">${escapeHtml(t(locale, "harnessStoppedTitle", { count: latest.stopPendingRollbackFiles.length }))}</span>
      <div class="h-dock-btns">
        <button type="button" class="mini-btn" data-h-action="keep">${escapeHtml(t(locale, "harnessKeepBtn"))}</button>
        <button type="button" class="mini-btn skills-danger-btn" data-h-action="rollback">${escapeHtml(t(locale, "harnessRollbackBtn"))}</button>
      </div>
    </div>`
      : "";

  const openEscalations = (run?.escalations || []).filter((e) => !e.resolved);
  const escalationsHtml = openEscalations
    .map(
      (esc) => `
    <div class="h-dock-bar is-esc">
      <div class="h-dock-esc-head">
        <span class="h-dock-text"><strong>⚠ ${escapeHtml(esc.title)}:</strong> ${escapeHtml(summarizeEscalation(esc.message))}</span>
      </div>
      <details class="h-dock-details">
        <summary>${escapeHtml(t(locale, "permDetailsBtn"))}</summary>
        <pre class="harness-pre">${escapeHtml(esc.message)}</pre>
      </details>
      <div class="h-dock-btns">
        ${esc.options
          .map(
            (opt, idx) =>
              `<button type="button" class="mini-btn${idx === 0 ? " settings-primary-btn" : ""}" data-h-esc-id="${escapeHtml(esc.id)}" data-h-esc-opt="${escapeHtml(opt)}">${escapeHtml(opt)}</button>`
          )
          .join("")}
      </div>
    </div>`
    )
    .join("");

  return `${stopRollbackHtml}${escalationsHtml}`;
}

export function buildPipelineStripHtml(run: RunState, locale: UiLocale): string {
  const steps = [
    t(locale, "harnessStepSpec"),
    t(locale, "harnessStepPlan"),
    t(locale, "harnessStepExec"),
    t(locale, "harnessStepAccept"),
  ];
  const activeIdx = getPipelineStepIndex(run);
  const doneAll = run.stage === "COMPLETED";
  const isErrStage = run.stage === "FAILED" || run.stage === "STOPPED";

  return `
    <div class="h-pipe-strip" title="${escapeHtml(run.stage)}">
      ${steps
        .map((label, idx) => {
          const isDone = doneAll || activeIdx > idx;
          const isActive = !doneAll && activeIdx === idx && isStageRunning(run.stage);
          const isErrHere = !doneAll && activeIdx === idx && !isStageRunning(run.stage);
          const cls = isDone
            ? "is-done"
            : isActive
            ? "is-active"
            : isErrHere
            ? isErrStage
              ? "is-err"
              : "is-paused"
            : "";
          return `<span class="h-pipe-step ${cls}">${escapeHtml(label)}</span>`;
        })
        .join(`<span class="h-pipe-sep">→</span>`)}
    </div>`;
}

export function buildLeadNodeHtml(
  run: RunState,
  locale: UiLocale,
  running: boolean,
  selectedNodeId: string | null
): string {
  const isSel = selectedNodeId === LEAD_NODE_ID;
  const st = running
    ? "running"
    : run.stage === "COMPLETED"
    ? "done"
    : run.stage === "FAILED" || run.stage === "STOPPED"
    ? "failed"
    : "pending";
  const stIco =
    st === "running"
      ? `<span class="h-spinner"></span>`
      : st === "done"
      ? SVG.check
      : st === "failed"
      ? SVG.cross
      : SVG.circle;
  const durLabel = formatElapsedDuration(computeRunElapsedMs(run, running));
  const durText = `${durLabel} · ${formatCompactTokens(run.usage.totalTokens)}`;
  const tagText = locale === "vi" ? "ĐIỀU PHỐI" : locale === "ja" ? "統括" : "LEAD";

  return `
    <button type="button" class="h-node-box is-master is-square st-${st}${isSel ? " is-selected" : ""}" data-h-node="${LEAD_NODE_ID}" aria-expanded="${isSel ? "true" : "false"}">
      <span class="h-node-st st-${st} h-lead-corner-st">${stIco}</span>
      <span class="h-person-ico h-lead-ico">${SVG.personLead}</span>
      <span class="h-lead-title-wrap">
        <span class="h-node-name">${escapeHtml(t(locale, "harnessCoordLabel"))}</span>
        <span class="h-node-tag">${escapeHtml(tagText)}</span>
      </span>
      <span class="h-node-cmd h-lead-cmd" title="${escapeHtml(getCoordinatorStatusLine(run, locale))}">${escapeHtml(getCoordinatorStatusLine(run, locale))}</span>
      <span class="h-node-dur h-lead-dur"${running ? " data-h-elapsed" : ""}>${escapeHtml(durText)}</span>
    </button>`;
}

export function buildAgentNodeHtml(
  run: RunState,
  node: HarnessAgentNode,
  locale: UiLocale,
  selectedNodeId: string | null
): string {
  const errInfo = getNodeErrorInfo(run, node);
  const displayStatus: HarnessAgentNode["status"] =
    errInfo.isRecovered && (node.status === "failed" || node.status === "needs_coordinator")
      ? "completed"
      : node.status;
  const st = nodeStatusClass(displayStatus);
  const isSel = selectedNodeId === node.id;
  const isNodeRunning = displayStatus === "running";
  const stIco = isNodeRunning
    ? `<span class="h-spinner"></span>`
    : displayStatus === "completed"
    ? SVG.check
    : displayStatus === "failed" || displayStatus === "needs_coordinator"
    ? SVG.cross
    : displayStatus === "stopped"
    ? SVG.stop
    : SVG.circle;
  const roleLabel =
    node.id === "triage"
      ? node.title || (locale === "vi" ? "Phân loại yêu cầu" : locale === "ja" ? "依頼トリアージ" : "AI Triage")
      : t(locale, getRoleLabelKey(node.role));
  const dur = formatAgentDuration(node);
  const cmdText =
    node.currentActivity ||
    (node.dependsOn.length > 0 ? t(locale, "harnessWaitsFor", { deps: node.dependsOn.join(", ") }) : node.title || "-");
  const isFindingBadge = errInfo.issueKind === "finding";
  const errBadgeTitle = isFindingBadge
    ? locale === "vi"
      ? `${errInfo.errorCount} phát hiện từ bước kiểm tra (nhấn để xem chi tiết)`
      : locale === "ja"
      ? `${errInfo.errorCount} 件のチェック指摘（クリックして詳細表示）`
      : `${errInfo.errorCount} check/review finding(s) (click for details)`
    : locale === "vi"
    ? `${errInfo.errorCount} lỗi thực thi (nhấn để xem chi tiết)`
    : locale === "ja"
    ? `${errInfo.errorCount} 件の実行エラー（クリックして詳細表示）`
    : `${errInfo.errorCount} execution error(s) (click for details)`;
  const errBadgeCls = isFindingBadge
    ? errInfo.isRecovered
      ? "h-node-err-badge is-finding is-recovered"
      : "h-node-err-badge is-finding"
    : errInfo.isRecovered
    ? "h-node-err-badge is-recovered"
    : "h-node-err-badge";
  const errBadgeHtml =
    errInfo.errorCount > 0
      ? `<span class="${errBadgeCls}" title="${escapeHtml(errBadgeTitle)}">${errInfo.errorCount}</span>`
      : "";

  const isTriageNode = node.id === "triage";
  const isFixNode = node.id.startsWith("fix-");
  const roleMeta = isTriageNode
    ? { cls: "role-triage", icon: SVG.roleTriage }
    : isFixNode
    ? { cls: "role-fix", icon: SVG.roleFix }
    : node.role === "spec_writer"
    ? { cls: "role-spec-writer", icon: SVG.roleSpec }
    : node.role === "spec_reviewer"
    ? { cls: "role-spec-reviewer", icon: SVG.roleSpecReview }
    : node.role === "planner"
    ? { cls: "role-planner", icon: SVG.rolePlanner }
    : node.role === "tester"
    ? { cls: "role-tester", icon: SVG.roleTester }
    : node.role === "code_reviewer"
    ? { cls: "role-code-reviewer", icon: SVG.roleReviewer }
    : node.role === "acceptor"
    ? { cls: "role-acceptor", icon: SVG.roleAcceptor }
    : { cls: "role-worker", icon: SVG.personWorker };

  return `
    <button type="button" class="h-node-box ${roleMeta.cls} st-${st}${isSel ? " is-selected" : ""}" data-h-node="${escapeHtml(node.id)}" aria-expanded="${isSel ? "true" : "false"}">
      ${errBadgeHtml}
      <span class="h-person-ico">${roleMeta.icon}</span>
      <span class="h-node-body">
        <span class="h-node-top">
          <span class="h-node-name">${escapeHtml(roleLabel)}</span>
          <span class="h-node-tag">${escapeHtml(node.id)}</span>
          <span class="h-node-st st-${st}">${stIco}</span>
        </span>
        <span class="h-node-bot">
          ${node.pid ? `<span class="h-node-pid">PID ${node.pid}</span>` : ""}
          <span class="h-node-cmd" title="${escapeHtml(cmdText)}">${escapeHtml(cmdText)}</span>
          ${dur ? `<span class="h-node-dur"${isNodeRunning ? ` data-h-agent-elapsed="${escapeHtml(node.id)}"` : ""}>${escapeHtml(dur)}</span>` : ""}
        </span>
      </span>
    </button>`;
}

export interface InspectorTemplateOptions {
  run: RunState;
  locale: UiLocale;
  running: boolean;
  selectedNodeId: string | null;
  inspTab: HarnessInspectorTab;
  inspUserPickedTab: boolean;
  inspBodyCollapsed: boolean;
}

export function buildInspectorHtml(opts: InspectorTemplateOptions): string {
  const {
    run,
    locale,
    running,
    selectedNodeId,
    inspTab,
    inspUserPickedTab,
    inspBodyCollapsed,
  } = opts;
  if (!selectedNodeId) return "";
  const isLead = selectedNodeId === LEAD_NODE_ID;
  const selAgent = !isLead ? run.agents?.find((a) => a.id === selectedNodeId) : undefined;
  const effectiveLead = isLead || !selAgent;

  const leadTag = locale === "vi" ? "ĐIỀU PHỐI" : locale === "ja" ? "統括" : "LEAD";
  const title = effectiveLead
    ? `${t(locale, "harnessCoordLabel")} (${leadTag})`
    : `${
        selAgent.id === "triage"
          ? selAgent.title || (locale === "vi" ? "Phân loại yêu cầu" : locale === "ja" ? "依頼トリアージ" : "AI Triage")
          : t(locale, getRoleLabelKey(selAgent.role))
      } (${selAgent.id})`;
  const shortModel = selAgent?.model ? selAgent.model.replace(/^gemini-/, "") : "";
  const taskUnit = locale === "vi" ? "việc" : locale === "ja" ? "タスク" : "tasks";
  const metaParts = effectiveLead
    ? [
        run.stage,
        `${run.tasks.filter((tk) => tk.status === "completed").length}/${run.tasks.length} ${taskUnit}`,
        `${formatCompactTokens(run.usage.totalTokens)} tok`,
      ]
    : [
        selAgent.pid ? `PID ${selAgent.pid}` : "",
        shortModel,
        selAgent.tokens > 0 ? `${formatCompactTokens(selAgent.tokens)} tok` : "",
        selAgent.ownedPaths.length > 0 ? selAgent.ownedPaths.join(", ") : "",
      ].filter(Boolean);

  const directiveText = effectiveLead
    ? run.originalRequest || "-"
    : selAgent.directiveSummary || selAgent.title || "-";
  const resultText = effectiveLead
    ? run.lastError || getCoordinatorStatusLine(run, locale)
    : selAgent.resultSummary || selAgent.currentActivity || "-";
  const selErrInfo = !effectiveLead && selAgent ? getNodeErrorInfo(run, selAgent) : null;
  const isErrResult = effectiveLead
    ? Boolean(run.lastError) || run.stage === "FAILED"
    : !selErrInfo?.isRecovered && (selAgent.status === "failed" || selAgent.status === "needs_coordinator");
  const isFindingOnly = selErrInfo?.issueKind === "finding";
  const errHeading = selErrInfo
    ? isFindingOnly
      ? locale === "vi"
        ? `Phát hiện từ bước kiểm tra (${selErrInfo.errorCount})`
        : locale === "ja"
        ? `チェックで検出した指摘 (${selErrInfo.errorCount})`
        : `Check / review findings (${selErrInfo.errorCount})`
      : locale === "vi"
      ? `Lỗi đã ghi nhận (${selErrInfo.errorCount})`
      : locale === "ja"
      ? `記録されたエラー (${selErrInfo.errorCount})`
      : `Recorded errors (${selErrInfo.errorCount})`
    : "";
  const recoveredTag = selErrInfo?.isRecovered
    ? `<span class="h-insp-err-tag">${escapeHtml(
        isFindingOnly
          ? locale === "vi" ? "Đã xử lý" : locale === "ja" ? "対応済" : "Resolved"
          : locale === "vi" ? "Đã vượt qua" : locale === "ja" ? "解消済" : "Recovered"
      )}</span>`
    : "";
  const hasErrors = Boolean(selErrInfo && selErrInfo.errorDetails.length > 0);
  const toolsCount = effectiveLead ? (run.timeline || []).length : selAgent.tools.length;
  const isActivelyFailing = Boolean(hasErrors && selErrInfo && !selErrInfo.isRecovered);

  // Choose default tab automatically per node unless user explicitly clicked a tab for this node
  let activeTab: HarnessInspectorTab = inspUserPickedTab
    ? inspTab
    : isActivelyFailing
    ? "errors"
    : "io";
  if (activeTab === "errors" && !hasErrors) activeTab = "io";
  if (activeTab === "tools" && toolsCount === 0) activeTab = "io";

  const detailLbl = locale === "vi" ? "Chi tiết" : locale === "ja" ? "詳細" : "Details";
  const errTabLbl = isFindingOnly
    ? locale === "vi"
      ? `Phát hiện (${selErrInfo?.errorCount ?? 0})`
      : locale === "ja"
      ? `指摘 (${selErrInfo?.errorCount ?? 0})`
      : `Findings (${selErrInfo?.errorCount ?? 0})`
    : locale === "vi"
    ? `Lỗi (${selErrInfo?.errorCount ?? 0})`
    : locale === "ja"
    ? `エラー (${selErrInfo?.errorCount ?? 0})`
    : `Errors (${selErrInfo?.errorCount ?? 0})`;
  const toolsTabLbl =
    locale === "vi"
      ? `Tool (${toolsCount})`
      : locale === "ja"
      ? `ツール (${toolsCount})`
      : `Tools (${toolsCount})`;
  const collapseTitle = inspBodyCollapsed
    ? locale === "vi"
      ? "Mở nội dung"
      : locale === "ja"
      ? "展開"
      : "Expand"
    : locale === "vi"
    ? "Thu gọn nội dung"
    : locale === "ja"
    ? "折りたたむ"
    : "Collapse";

  const logFilterKey = effectiveLead ? "LEAD" : selAgent.id;
  const toolsHtml = effectiveLead
    ? (run.timeline || [])
        .slice(-20)
        .reverse()
        .map(
          (ev) =>
            `<div class="h-insp-tool"><span class="t-${ev.kind === "error" ? "err" : ev.kind === "warn" ? "run" : "ok"}">${ev.kind === "error" ? "✕" : ev.kind === "warn" ? "!" : "✓"}</span> <span class="h-insp-tool-txt">${escapeHtml(ev.summary)}</span></div>`
        )
        .join("")
    : selAgent.tools.length > 0
    ? selAgent.tools
        .slice(-20)
        .reverse()
        .map((tl) => {
          const cls = tl.status === "done" ? "ok" : tl.status === "error" ? "err" : "run";
          const sym = tl.status === "done" ? "✓" : tl.status === "error" ? "✕" : "●";
          const label = `${tl.name}${tl.target ? `: ${tl.target}` : ""}${tl.durationSec !== undefined ? ` (${tl.durationSec}s)` : ""}${tl.errorMessage ? ` · ${tl.errorMessage}` : ""}`;
          return `<div class="h-insp-tool"><span class="t-${cls}">${sym}</span> <span class="h-insp-tool-txt">${escapeHtml(label)}</span></div>`;
        })
        .join("")
    : `<div class="h-insp-empty">${escapeHtml(t(locale, "harnessNoToolsYet"))}</div>`;

  const evidenceHtml =
    (effectiveLead || selAgent?.id === "verify") && run.evidence.length > 0
      ? `<div class="h-insp-evidence">${run.evidence
          .map(
            (ev) =>
              `<span class="h-ev-pill ${ev.passed ? "is-pass" : "is-fail"}" title="${escapeHtml(`${ev.acId} (${ev.how}): ${ev.outputSummary}`)}">${escapeHtml(ev.acId)} ${ev.passed ? "✓" : "✕"}</span>`
          )
          .join("")}</div>`
      : "";
  const touchedBadgeHtml =
    effectiveLead && run.touchedFiles.length > 0
      ? `<span class="h-touched-badge" title="${escapeHtml(run.touchedFiles.join("\n"))}">${escapeHtml(
          locale === "vi"
            ? `${run.touchedFiles.length} file`
            : locale === "ja"
            ? `${run.touchedFiles.length} 件`
            : `${run.touchedFiles.length} file(s)`
        )}</span>`
      : "";

  const copyErrLabel = locale === "ja" ? "コピー" : "Copy";
  const copyErrTitle =
    locale === "vi"
      ? "Sao chép toàn bộ nội dung lỗi"
      : locale === "ja"
      ? "エラー内容をすべてコピー"
      : "Copy all error details";
  const resizeTitle =
    locale === "vi"
      ? "Kéo để chỉnh chiều cao khung chi tiết"
      : locale === "ja"
      ? "ドラッグして詳細パネルの高さを調整"
      : "Drag to resize inspector height";

  const tabBodyHtml =
    activeTab === "errors" && hasErrors && selErrInfo
      ? `<div class="h-insp-errors${isFindingOnly ? " is-finding" : ""}${selErrInfo.isRecovered ? " is-recovered" : ""}">
          <div class="h-insp-err-head">
            <span>${escapeHtml(errHeading)}</span>
            ${recoveredTag}
            <button type="button" class="h-insp-btn h-insp-copy-btn" data-h-copy-errors title="${escapeHtml(copyErrTitle)}">${escapeHtml(copyErrLabel)}</button>
          </div>
          <div class="h-insp-err-list">
            ${selErrInfo.errorDetails.map((line) => `<div class="h-insp-err-item">• ${escapeHtml(line)}</div>`).join("")}
          </div>
        </div>`
      : activeTab === "tools"
      ? `<div class="h-insp-tools">${toolsHtml}</div>`
      : `<div class="h-insp-io">
          <div class="h-io-cell">
            <div class="h-io-lbl is-in">${escapeHtml(t(locale, "harnessInspDirective"))}</div>
            <div class="h-io-val" title="${escapeHtml(directiveText)}">${escapeHtml(directiveText)}</div>
            ${effectiveLead ? buildRunAttachmentsHtml(run, locale, false) : ""}
          </div>
          <div class="h-io-cell">
            <div class="h-io-lbl ${isErrResult ? "is-err" : "is-out"}">${escapeHtml(t(locale, "harnessInspResult"))}</div>
            <div class="h-io-val" title="${escapeHtml(resultText)}">${escapeHtml(resultText)}</div>
          </div>
        </div>${evidenceHtml}`;

  return `
    <div class="h-inspector${inspBodyCollapsed ? " is-collapsed" : ""}">
      ${inspBodyCollapsed ? "" : `<div class="h-insp-resizer" data-h-insp-resize title="${escapeHtml(resizeTitle)}"></div>`}
      <div class="h-insp-head">
        <span class="h-insp-title">${escapeHtml(title)}</span>
        <span class="h-insp-meta" title="${escapeHtml(metaParts.join(" · "))}">${escapeHtml(metaParts.join(" · "))}</span>
        <div class="h-insp-btns">
          <button type="button" class="h-insp-btn" data-h-open-console="${escapeHtml(logFilterKey)}" title="${escapeHtml(t(locale, "harnessOpenConsoleBtn"))}">Console</button>
          ${!effectiveLead && selAgent.id !== "verify" ? `<button type="button" class="h-insp-btn" data-h-open-file="reports/${escapeHtml(selAgent.id.replace(/[^a-zA-Z0-9._-]/g, "_"))}.ndjson" data-h-run-id="${escapeHtml(run.runId)}" title="${escapeHtml(t(locale, "harnessViewLogBtn"))}">${escapeHtml(t(locale, "harnessViewLogBtn"))}</button>` : ""}
          ${!effectiveLead && selAgent.status === "running" && running ? `<button type="button" class="h-insp-btn is-danger" data-h-stop-worker="${escapeHtml(selAgent.id)}" data-h-run-id="${escapeHtml(run.runId)}">${escapeHtml(t(locale, "harnessStopWorkerBtn"))}</button>` : ""}
          <button type="button" class="h-insp-btn h-insp-icon-btn" data-h-insp-collapse title="${escapeHtml(collapseTitle)}" aria-expanded="${!inspBodyCollapsed}">${inspBodyCollapsed ? "▴" : "▾"}</button>
          <button type="button" class="h-insp-btn h-insp-close" data-h-close-insp title="${escapeHtml(t(locale, "closeTitle"))}" aria-label="${escapeHtml(t(locale, "closeTitle"))}">×</button>
        </div>
      </div>
      <div class="h-insp-tabbar" role="tablist">
        <div class="h-insp-tabs">
          <button type="button" role="tab" aria-selected="${activeTab === "io"}" class="h-insp-tab${activeTab === "io" ? " is-active" : ""}" data-h-insp-tab="io">${escapeHtml(detailLbl)}</button>
          ${hasErrors && selErrInfo ? `<button type="button" role="tab" aria-selected="${activeTab === "errors"}" class="h-insp-tab ${isFindingOnly ? "is-finding" : "is-err"}${activeTab === "errors" ? " is-active" : ""}" data-h-insp-tab="errors">${escapeHtml(errTabLbl)}</button>` : ""}
          ${toolsCount > 0 ? `<button type="button" role="tab" aria-selected="${activeTab === "tools"}" class="h-insp-tab${activeTab === "tools" ? " is-active" : ""}" data-h-insp-tab="tools">${escapeHtml(toolsTabLbl)}</button>` : ""}
        </div>
        <div class="h-artifacts">
          ${run.specHash ? `<button type="button" class="h-chip-link" data-h-open-file="spec.json" data-h-run-id="${escapeHtml(run.runId)}">spec</button>` : ""}
          ${run.tasks.length > 0 ? `<button type="button" class="h-chip-link" data-h-open-file="plan.json" data-h-run-id="${escapeHtml(run.runId)}">plan</button>` : ""}
          ${run.specHash ? `<button type="button" class="h-chip-link" data-h-open-file="briefing.md" data-h-run-id="${escapeHtml(run.runId)}">briefing</button>` : ""}
          <button type="button" class="h-chip-link" data-h-open-file="ledger.md" data-h-run-id="${escapeHtml(run.runId)}">ledger</button>
          ${run.finalReport?.markdownPath ? `<button type="button" class="h-chip-link" data-h-open-file="report.md" data-h-run-id="${escapeHtml(run.runId)}">report</button>` : ""}
          ${run.qaReport?.markdownPath ? `<button type="button" class="h-chip-link" data-h-open-file="qa-report.md" data-h-run-id="${escapeHtml(run.runId)}">qa</button>` : ""}
          <button type="button" class="h-chip-link" data-h-open-file="debug.md" data-h-run-id="${escapeHtml(run.runId)}">debug</button>
          ${touchedBadgeHtml}
        </div>
      </div>
      ${inspBodyCollapsed ? "" : `<div class="h-insp-body">${tabBodyHtml}</div>`}
    </div>`;
}

function formatShortFilePath(rawPath: string): string {
  const clean = String(rawPath || "").trim();
  const normalized = clean.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length <= 2 && clean.length <= 36) return clean;
  if (parts.length >= 3) {
    const tail = parts.slice(-2).join("/");
    return tail.length <= 36 ? `.../${tail}` : `.../${parts[parts.length - 1]}`;
  }
  return clean.length > 40 ? `...${clean.slice(-37)}` : clean;
}

function renderReportNoteHtml(note: string): string {
  const match = String(note || "").match(/^\[([^\]]+)\]\s*(.*)$/);
  if (!match) {
    return `<div class="h-report-note"><span class="h-report-note-bullet">•</span><span class="h-report-note-text">${escapeHtml(note)}</span></div>`;
  }
  const tagText = match[1].trim();
  const bodyText = match[2].trim();
  const tagCls = /fail|lỗi|error|blocker|major|stale|unverified/i.test(tagText)
    ? "h-report-note-tag is-warn"
    : "h-report-note-tag";
  return `<div class="h-report-note"><span class="${tagCls}">${escapeHtml(tagText)}</span><span class="h-report-note-text">${escapeHtml(bodyText)}</span></div>`;
}

function renderBulletListHtml(bullets: string[]): string {
  if (bullets.length === 0) return "";
  return `<ul class="h-report-bullet-list">${bullets
    .map((b) => `<li>${escapeHtml(b)}</li>`)
    .join("")}</ul>`;
}

export function buildReportViewHtml(run: RunState, locale: UiLocale, running: boolean): string {
  const safeRun: RunState = run.qaReport
    ? {
        ...run,
        qaReport: {
          ...run.qaReport,
          testsRun: Array.isArray(run.qaReport.testsRun) ? run.qaReport.testsRun : [],
          edgeCasesChecked: Array.isArray(run.qaReport.edgeCasesChecked)
            ? run.qaReport.edgeCasesChecked
            : [],
          defects: Array.isArray(run.qaReport.defects) ? run.qaReport.defects : [],
          dismissedDefectIds: Array.isArray(run.qaReport.dismissedDefectIds)
            ? run.qaReport.dismissedDefectIds
            : undefined,
        },
      }
    : run;
  const rep = buildRunReportSummary(safeRun, locale);
  const durLabel = formatElapsedDuration(computeRunElapsedMs(run, running));
  const copyLabel = locale === "ja" ? "コピー" : "Copy";
  const openFileBtnLabel = locale === "vi" ? "Mở file" : locale === "ja" ? "開く" : "Open file";
  const statusLabel = formatOutcomeLabel(rep.outcome, locale);
  const secConclusion =
    rep.outcome === "completed"
      ? locale === "vi"
        ? "Kết luận & Kết quả chính"
        : locale === "ja"
        ? "結論・主な結果"
        : "Conclusion & Key Outcomes"
      : locale === "vi"
      ? "Nguyên nhân dừng & Kết quả hiện tại"
      : locale === "ja"
      ? "停止理由・現状"
      : "Stop Reason & Current State";
  const secRequest =
    locale === "vi" ? "Yêu cầu gốc & Đính kèm" : locale === "ja" ? "元の依頼・添付" : "Original Request & Attachments";
  const reportAttHtml = buildRunAttachmentsHtml(run, locale, false);
  const secExcerpt =
    locale === "vi" ? "Nội dung báo cáo chi tiết" : locale === "ja" ? "成果物レポート抜粋" : "Detailed Deliverable Preview";
  const secWork = locale === "vi" ? "Công việc đã thực hiện" : locale === "ja" ? "実施内容" : "Work Completed";
  const secFiles = locale === "vi" ? "File đã thay đổi" : locale === "ja" ? "変更ファイル" : "Changed Files";
  const secVerify = locale === "vi" ? "Kiểm tra máy" : locale === "ja" ? "自動検証" : "Machine Checks";
  const secQa = locale === "vi" ? "QA · Kiểm thử" : locale === "ja" ? "QA テスト" : "QA Testing";
  const secScope =
    locale === "vi" ? "Phạm vi & Mục tiêu đã phân tích" : locale === "ja" ? "分析された範囲と目標" : "Analyzed Scope & Goals";
  const secNotes = locale === "vi" ? "Lưu ý / Rủi ro / Vấn đề" : locale === "ja" ? "リスク・課題・メモ" : "Risks, Issues & Notes";
  const intentLabel =
    locale === "vi" ? "Đối chiếu yêu cầu gốc" : locale === "ja" ? "元の依頼との照合" : "Intent check";
  const moreAuditLabel =
    locale === "vi"
      ? "Xem chi tiết kiểm toán"
      : locale === "ja"
      ? "監査・詳細を見る"
      : "Show full audit details";
  const moreTaskLabel =
    locale === "vi" ? "Xem chi tiết kỹ thuật" : locale === "ja" ? "技術詳細を見る" : "Show technical details";
  const kpiTasksLabel = locale === "vi" ? "Công việc" : locale === "ja" ? "タスク" : "Tasks";
  const kpiFilesLabel = locale === "vi" ? "File thay đổi" : locale === "ja" ? "変更ファイル" : "Files Changed";
  const kpiChecksLabel = locale === "vi" ? "Kiểm tra máy" : locale === "ja" ? "自動検証" : "Machine Checks";
  const kpiQaLabel = "QA";
  const allChecksPassedLbl =
    locale === "vi" ? "Đạt tất cả" : locale === "ja" ? "全件合格" : "All passed";
  const failedCountLbl = (n: number) =>
    locale === "vi" ? `${n} trượt` : locale === "ja" ? `${n} 件失敗` : `${n} failed`;
  const noChecksLbl =
    locale === "vi" ? "Không có" : locale === "ja" ? "なし" : "None";
  const showFullReqLbl =
    locale === "vi" ? "Xem toàn bộ yêu cầu" : locale === "ja" ? "依頼全文を見る" : "Show full request";

  const completedTasks = rep.workDone.filter((w) => w.status === "completed").length;
  const qaObj = safeRun.qaReport;
  const qaTestsRun = qaObj && Array.isArray(qaObj.testsRun) ? qaObj.testsRun : [];
  const qaPassedCount = qaTestsRun.filter((tr) => tr.passed).length;
  const qaIsWarn = Boolean(qaObj && (qaObj.stale || qaObj.unverifiedExecution));
  const qaKpiCls = !qaObj
    ? ""
    : qaObj.verdict !== "PASS"
    ? "is-fail"
    : qaIsWarn
    ? "is-warn"
    : "is-pass";
  const checksKpiCls =
    rep.verification.total === 0
      ? ""
      : rep.verification.failed > 0
      ? "is-fail"
      : "is-pass";
  const tasksKpiCls =
    rep.workDone.length === 0
      ? ""
      : completedTasks === rep.workDone.length
      ? "is-pass"
      : rep.outcome === "failed"
      ? "is-fail"
      : "";

  const kpiGridHtml = `<div class="h-report-kpi-grid">
    <div class="h-report-kpi ${tasksKpiCls}">
      <span class="h-report-kpi-lbl">${escapeHtml(kpiTasksLabel)}</span>
      <span class="h-report-kpi-val">${escapeHtml(`${completedTasks}/${rep.workDone.length}`)}</span>
    </div>
    <div class="h-report-kpi">
      <span class="h-report-kpi-lbl">${escapeHtml(kpiFilesLabel)}</span>
      <span class="h-report-kpi-val">${escapeHtml(String(rep.changedFiles.length))}</span>
    </div>
    <div class="h-report-kpi ${checksKpiCls}">
      <span class="h-report-kpi-lbl">${escapeHtml(kpiChecksLabel)}</span>
      <span class="h-report-kpi-val">${escapeHtml(`${rep.verification.passed}/${rep.verification.total}`)}</span>
    </div>
    ${
      qaObj
        ? `<div class="h-report-kpi ${qaKpiCls}">
            <span class="h-report-kpi-lbl">${escapeHtml(kpiQaLabel)}</span>
            <span class="h-report-kpi-val">${escapeHtml(`${qaObj.verdict} · ${qaPassedCount}/${qaTestsRun.length}`)}</span>
          </div>`
        : ""
    }
  </div>`;

  // Always deduplicate verbatim completed task summaries from executiveSummary (including legacy state.json)
  const dedupedExec = dedupeExecutiveSummary(rep.executiveSummary, rep.workDone, rep.outcome);
  const execText = dedupedExec || (rep.outcome === "completed" ? rep.acceptanceSummary?.trim() || "" : "");
  let calloutBodyHtml = "";
  if (execText) {
    const parsedExec = splitReportSummary(execText);
    const isLongExec = execText.length > 420;
    if (parsedExec.bullets.length > 0) {
      const visibleLead = parsedExec.lead
        ? isLongExec && parsedExec.lead.length > 220
          ? extractConciseSummary(parsedExec.lead, 200)
          : parsedExec.lead
        : "";
      const visibleBullets = isLongExec
        ? parsedExec.bullets.slice(0, 4).map((b) => extractConciseSummary(b, 150))
        : parsedExec.bullets;
      const hiddenMoreContent = `${parsedExec.lead ? `<div class="h-report-text">${escapeHtml(parsedExec.lead)}</div>` : ""}${renderBulletListHtml(parsedExec.bullets)}`;
      calloutBodyHtml = `
        ${visibleLead ? `<div class="h-report-text">${escapeHtml(visibleLead)}</div>` : ""}
        ${renderBulletListHtml(visibleBullets)}
        ${
          isLongExec
            ? `<details class="h-report-more">
                <summary class="h-report-more-summary">${escapeHtml(moreAuditLabel)}</summary>
                <div class="h-report-more-body">${hiddenMoreContent}</div>
              </details>`
            : ""
        }`;
    } else if (isLongExec) {
      calloutBodyHtml = `
        <div class="h-report-text">${escapeHtml(extractConciseSummary(execText, 240))}</div>
        <details class="h-report-more">
          <summary class="h-report-more-summary">${escapeHtml(moreAuditLabel)}</summary>
          <div class="h-report-more-body"><div class="h-report-text">${escapeHtml(execText)}</div></div>
        </details>`;
    } else {
      calloutBodyHtml = `<div class="h-report-text">${escapeHtml(execText)}</div>`;
    }
  }

  const intentHtml = rep.intentCheck
    ? rep.intentCheck.length > 260
      ? `<div class="h-report-intent">
          <span class="h-report-intent-lbl">${escapeHtml(intentLabel)}:</span>
          <span class="h-report-intent-txt">${escapeHtml(extractConciseSummary(rep.intentCheck, 200))}</span>
          <details class="h-report-more">
            <summary class="h-report-more-summary">${escapeHtml(moreAuditLabel)}</summary>
            <div class="h-report-more-body"><div class="h-report-sub">${escapeHtml(rep.intentCheck)}</div></div>
          </details>
        </div>`
      : `<div class="h-report-intent">
          <span class="h-report-intent-lbl">${escapeHtml(intentLabel)}:</span>
          <span class="h-report-intent-txt">${escapeHtml(rep.intentCheck)}</span>
        </div>`
    : "";

  const renderClickableFileChips = (files: string[]) =>
    files
      .map(
        (f) =>
          `<button type="button" class="h-report-file is-link" data-h-open-ws-file="${escapeHtml(f)}" title="${escapeHtml(f)}">${escapeHtml(formatShortFilePath(f))}</button>`
      )
      .join("");

  const origReq = (run.originalRequest || "").trim();
  const isLongReq = origReq.length > 160;
  const requestSectionHtml =
    origReq || reportAttHtml
      ? `<section class="h-report-sec">
          ${
            origReq
              ? isLongReq
                ? `<details class="h-report-sec-details">
                    <summary class="h-report-sec-summary h-report-sec-title-row">
                      <span class="h-report-sec-title">${escapeHtml(secRequest)}</span>
                      <span class="h-report-summary-hint">${escapeHtml(showFullReqLbl)}</span>
                    </summary>
                    <div class="h-report-details-body">
                      <div class="h-report-text">${escapeHtml(origReq)}</div>
                    </div>
                  </details>`
                : `<div class="h-report-sec-title">${escapeHtml(secRequest)}</div>
                   <div class="h-report-text">${escapeHtml(origReq)}</div>`
              : `<div class="h-report-sec-title">${escapeHtml(secRequest)}</div>`
          }
          ${reportAttHtml}
        </section>`
      : "";

  const hasFailedChecks = rep.verification.failed > 0;
  const checksBadgeCls =
    rep.verification.total === 0
      ? "is-muted"
      : hasFailedChecks
      ? "is-fail"
      : "is-pass";
  const checksBadgeText =
    rep.verification.total === 0
      ? noChecksLbl
      : hasFailedChecks
      ? failedCountLbl(rep.verification.failed)
      : allChecksPassedLbl;

  const verifySectionHtml = `<details class="h-report-sec h-report-sec-details"${hasFailedChecks ? " open" : ""}>
    <summary class="h-report-sec-summary h-report-sec-title-row">
      <span class="h-report-sec-title">${escapeHtml(`${secVerify} (${rep.verification.passed}/${rep.verification.total})`)}</span>
      <span class="h-report-qa-flag ${checksBadgeCls}">${escapeHtml(checksBadgeText)}</span>
    </summary>
    <div class="h-report-details-body">
      ${
        rep.verification.total > 0
          ? `<div class="h-insp-evidence">${(run.evidence || [])
              .map(
                (ev) => `<span class="h-ev-pill ${ev.passed ? "is-pass" : "is-fail"}" title="${escapeHtml(`${ev.acId}: ${ev.outputSummary}`)}">${escapeHtml(ev.acId)} ${ev.passed ? "✓" : "✕"}</span>`
              )
              .join("")}</div>`
          : `<div class="h-insp-empty">-</div>`
      }
      ${
        rep.verification.failedItems.length > 0
          ? `<div class="h-report-tasks">${rep.verification.failedItems
              .map((fi) => `<div class="h-report-err">[${escapeHtml(fi.acId)}] (exit=${fi.exitCode ?? 1}): ${escapeHtml(fi.summary)}</div>`)
              .join("")}</div>`
          : ""
      }
    </div>
  </details>`;

  const renderTaskCardHtml = (w: (typeof rep.workDone)[number]) => {
    const rawSummary = (w.summary || "").trim();
    const parsedTask = splitReportSummary(rawSummary);
    const hasRichDetails = rawSummary.length > 220 || parsedTask.bullets.length >= 2;
    const conciseTaskSummary = hasRichDetails
      ? extractConciseSummary(rawSummary, 190)
      : rawSummary;
    const taskDetailsInner =
      parsedTask.bullets.length > 0
        ? `${parsedTask.lead ? `<div class="h-report-sub">${escapeHtml(parsedTask.lead)}</div>` : ""}${renderBulletListHtml(parsedTask.bullets)}`
        : `<div class="h-report-sub">${escapeHtml(rawSummary)}</div>`;
    return `<div class="h-report-task st-${escapeHtml(nodeStatusClass(w.status === "completed" ? "completed" : w.status === "failed" || w.status === "blocked" ? "failed" : w.status === "running" ? "running" : "pending"))}">
      <div class="h-report-task-head">
        <span class="h-node-tag">${escapeHtml(w.taskId)}</span>
        <span class="h-report-task-title">${escapeHtml(w.title)}</span>
        <span class="h-report-task-st">${escapeHtml(formatTaskStatusLabel(w.status, locale))}</span>
      </div>
      ${conciseTaskSummary ? `<div class="h-report-task-summary">${escapeHtml(conciseTaskSummary)}</div>` : ""}
      ${
        hasRichDetails
          ? `<details class="h-report-more">
              <summary class="h-report-more-summary">${escapeHtml(moreTaskLabel)}</summary>
              <div class="h-report-more-body">${taskDetailsInner}</div>
            </details>`
          : ""
      }
      ${w.error ? `<div class="h-report-err">${escapeHtml(w.error)}</div>` : ""}
      ${w.changedFiles.length > 0 ? `<div class="h-report-files">${renderClickableFileChips(w.changedFiles)}</div>` : ""}
    </div>`;
  };

  return `
    <div class="h-report-wrap">
      <div class="h-report-head">
        <span class="h-report-pill is-${escapeHtml(rep.outcome)}">${escapeHtml(statusLabel)}</span>
        <span class="h-report-meta">${escapeHtml(`${durLabel} · ${formatCompactTokens(run.usage.totalTokens)} tok`)}</span>
        ${rep.triageLabel ? `<span class="h-report-kind" title="${escapeHtml(rep.triageLabel)}">${escapeHtml(rep.triageLabel)}</span>` : ""}
        <div class="h-insp-btns">
          <button type="button" class="h-insp-btn" data-h-copy-report>${escapeHtml(copyLabel)}</button>
          ${rep.markdownPath ? `<button type="button" class="h-insp-btn" data-h-open-file="report.md" data-h-run-id="${escapeHtml(run.runId)}">report.md</button>` : ""}
          <button type="button" class="h-insp-btn" data-h-open-file="debug.md" data-h-run-id="${escapeHtml(run.runId)}" title="${escapeHtml(locale === "vi" ? "Mở file log debug tổng hợp (debug.md)" : locale === "ja" ? "デバッグログ (debug.md) を開く" : "Open single-file debug log (debug.md)")}">debug.md</button>
        </div>
      </div>
      <div class="h-report-body">
        ${kpiGridHtml}
        <div class="h-report-callout is-${escapeHtml(rep.outcome)}">
          <div class="h-report-sec-title">${escapeHtml(secConclusion)}</div>
          <div class="h-report-headline">${escapeHtml(rep.headline)}</div>
          ${calloutBodyHtml}
          ${intentHtml}
        </div>
        ${requestSectionHtml}
        ${
          rep.deliverableExcerpt?.preview
            ? `<section class="h-report-sec">
                <div class="h-report-sec-head">
                  <span class="h-report-sec-title">${escapeHtml(secExcerpt)} · ${escapeHtml(formatShortFilePath(rep.deliverableExcerpt.file))}</span>
                  <button type="button" class="h-insp-btn" data-h-open-ws-file="${escapeHtml(rep.deliverableExcerpt.file)}" title="${escapeHtml(rep.deliverableExcerpt.file)}">${escapeHtml(openFileBtnLabel)}</button>
                </div>
                <div class="h-report-excerpt">${renderMarkdown(rep.deliverableExcerpt.preview, copyLabel)}</div>
              </section>`
            : ""
        }
        <section class="h-report-sec">
          <div class="h-report-sec-title">${escapeHtml(`${secWork} (${rep.workDone.length})`)}</div>
          ${
            rep.workDone.length === 0
              ? `<div class="h-insp-empty">${escapeHtml(locale === "vi" ? "Không có tác vụ code nào được tạo." : locale === "ja" ? "コードタスクはありません。" : "No code tasks were scheduled.")}</div>`
              : `<div class="h-report-tasks">${rep.workDone.map(renderTaskCardHtml).join("")}</div>`
          }
        </section>
        <section class="h-report-sec">
          <div class="h-report-sec-title">${escapeHtml(`${secFiles} (${rep.changedFiles.length})`)}</div>
          ${
            rep.changedFiles.length === 0
              ? `<div class="h-insp-empty">-</div>`
              : `<div class="h-report-files">${renderClickableFileChips(rep.changedFiles)}</div>`
          }
        </section>
        ${verifySectionHtml}
        ${
          safeRun.qaReport
            ? (() => {
                const qa = safeRun.qaReport;
                const testsRun = Array.isArray(qa.testsRun) ? qa.testsRun : [];
                const edgeCasesChecked = Array.isArray(qa.edgeCasesChecked) ? qa.edgeCasesChecked : [];
                const defects = Array.isArray(qa.defects) ? qa.defects : [];
                const qaPassed = testsRun.filter((tr) => tr.passed).length;
                const dismissedIds = new Set(
                  Array.isArray(qa.dismissedDefectIds) ? qa.dismissedDefectIds : []
                );
                const unverifiedLbl =
                  locale === "vi"
                    ? "Chưa xác thực thực thi"
                    : locale === "ja"
                    ? "未検証の実行"
                    : "Unverified execution";
                const staleLbl =
                  locale === "vi"
                    ? "Chưa re-test"
                    : locale === "ja"
                    ? "未再テスト"
                    : "Stale";
                const dismissedLbl =
                  locale === "vi" ? "Đã bác bỏ" : locale === "ja" ? "却下済" : "Dismissed";
                const edgeLbl =
                  locale === "vi" ? "Edge cases" : locale === "ja" ? "エッジケース" : "Edge cases";
                const testsLbl =
                  locale === "vi" ? "Bài test" : locale === "ja" ? "テスト" : "Tests";
                const defectsLbl =
                  locale === "vi" ? "Lỗi phát hiện" : locale === "ja" ? "検出不具合" : "Defects";
                const fixLbl =
                  locale === "vi" ? "Đề xuất sửa" : locale === "ja" ? "修正案" : "Suggested fix";
                const roundLbl =
                  typeof qa.round === "number" && qa.round > 0
                    ? locale === "vi"
                      ? `Vòng ${qa.round}`
                      : locale === "ja"
                      ? `ラウンド ${qa.round}`
                      : `Round ${qa.round}`
                    : "";
                const hasUnresolvedDefect = defects.some(
                  (d) => !dismissedIds.has(d.id) && (d.severity === "blocker" || d.severity === "major")
                );
                const shouldOpenQa =
                  qa.verdict !== "PASS" ||
                  Boolean(qa.stale) ||
                  Boolean(qa.unverifiedExecution) ||
                  testsRun.some((tr) => !tr.passed) ||
                  hasUnresolvedDefect;
                return `<details class="h-report-sec h-report-sec-details h-report-qa-sec"${shouldOpenQa ? " open" : ""}>
                  <summary class="h-report-sec-head h-report-sec-summary">
                    <span class="h-report-sec-title">${escapeHtml(`${secQa} (${qaPassed}/${testsRun.length})`)}</span>
                    <div class="h-report-qa-badges">
                      <span class="h-report-qa-pill ${qa.verdict === "PASS" ? "is-pass" : "is-fail"}">${escapeHtml(qa.verdict)}</span>
                      ${roundLbl ? `<span class="h-report-qa-flag is-muted">${escapeHtml(roundLbl)}</span>` : ""}
                      ${qa.stale ? `<span class="h-report-qa-flag is-warn">${escapeHtml(staleLbl)}</span>` : ""}
                      ${qa.unverifiedExecution ? `<span class="h-report-qa-flag is-warn">${escapeHtml(unverifiedLbl)}</span>` : ""}
                    </div>
                  </summary>
                  <div class="h-report-details-body">
                    ${qa.markdownPath ? `<div class="h-report-qa-actions"><button type="button" class="h-insp-btn" data-h-open-file="qa-report.md" data-h-run-id="${escapeHtml(run.runId)}">qa-report.md</button></div>` : ""}
                    ${qa.summary ? `<div class="h-report-text">${escapeHtml(qa.summary)}</div>` : ""}
                    ${
                      testsRun.length > 0
                        ? `<div class="h-report-qa-group">
                            <div class="h-report-qa-sub">${escapeHtml(testsLbl)}</div>
                            <div class="h-report-qa-list">${testsRun
                              .map(
                                (tr) => `<div class="h-report-qa-item">
                                  <span class="h-ev-pill ${tr.passed ? "is-pass" : "is-fail"}">${tr.passed ? "PASS" : "FAIL"}</span>
                                  <span class="h-report-qa-name">${escapeHtml(tr.name)}${tr.command ? ` · ${escapeHtml(tr.command)}` : ""}</span>
                                  ${tr.details ? `<div class="h-report-sub">${escapeHtml(tr.details)}</div>` : ""}
                                </div>`
                              )
                              .join("")}</div>
                          </div>`
                        : ""
                    }
                    ${
                      edgeCasesChecked.length > 0
                        ? `<div class="h-report-qa-group">
                            <div class="h-report-qa-sub">${escapeHtml(`${edgeLbl} (${edgeCasesChecked.length})`)}</div>
                            <div class="h-report-files">${edgeCasesChecked
                              .map((ec) => `<span class="h-report-file">${escapeHtml(ec)}</span>`)
                              .join("")}</div>
                          </div>`
                        : ""
                    }
                    ${
                      defects.length > 0
                        ? `<div class="h-report-qa-group">
                            <div class="h-report-qa-sub">${escapeHtml(`${defectsLbl} (${defects.length})`)}</div>
                            <div class="h-report-tasks">${defects
                              .map((d) => {
                                const isDismissed = dismissedIds.has(d.id);
                                return `<div class="h-report-task h-report-qa-defect${isDismissed ? " is-dismissed" : ""}">
                                  <div class="h-report-task-head">
                                    <span class="h-node-tag">${escapeHtml(d.id)}</span>
                                    <span class="h-report-task-title">${escapeHtml(`[${d.severity}] ${d.area}`)}</span>
                                    ${isDismissed ? `<span class="h-report-qa-flag is-muted">${escapeHtml(dismissedLbl)}</span>` : ""}
                                  </div>
                                  ${d.actual ? `<div class="h-report-err">${escapeHtml(d.actual)}</div>` : ""}
                                  ${d.expected ? `<div class="h-report-sub">${escapeHtml(`Expected: ${d.expected}`)}</div>` : ""}
                                  ${d.reproSteps ? `<div class="h-report-sub">${escapeHtml(`Repro: ${d.reproSteps}`)}</div>` : ""}
                                  ${d.suggestedFix ? `<div class="h-report-sub">${escapeHtml(`${fixLbl}: ${d.suggestedFix}`)}</div>` : ""}
                                </div>`;
                              })
                              .join("")}</div>
                          </div>`
                        : ""
                    }
                  </div>
                </details>`;
              })()
            : ""
        }
        ${
          rep.rootCauseOrAnalysis || (rep.scopeGoals && rep.scopeGoals.length > 0)
            ? `<details class="h-report-sec h-report-sec-details h-report-scope-details">
                <summary class="h-report-sec-title h-report-sec-summary">${escapeHtml(secScope)}</summary>
                <div class="h-report-scope-body">
                  ${rep.rootCauseOrAnalysis ? `<div class="h-report-sub">${escapeHtml(rep.rootCauseOrAnalysis)}</div>` : ""}
                  ${
                    rep.scopeGoals && rep.scopeGoals.length > 0
                      ? renderBulletListHtml(rep.scopeGoals)
                      : ""
                  }
                </div>
              </details>`
            : ""
        }
        ${
          rep.issuesAndNotes.length > 0
            ? `<section class="h-report-sec">
                <div class="h-report-sec-title">${escapeHtml(`${secNotes} (${rep.issuesAndNotes.length})`)}</div>
                <div class="h-report-notes">${rep.issuesAndNotes.map(renderReportNoteHtml).join("")}</div>
              </section>`
            : ""
        }
      </div>
    </div>`;
}

export function buildConsoleHtml(
  run: RunState,
  locale: UiLocale,
  consoleFilter: string
): string {
  const agents = run.agents || [];
  const filters: Array<{ key: string; label: string; isLead?: boolean }> = [
    { key: "ALL", label: t(locale, "harnessAllFilter") },
    { key: "LEAD", label: t(locale, "harnessCoordLabel"), isLead: true },
    ...agents.map((a) => ({
      key: a.id,
      label: a.pid ? `${a.id} (${a.pid})` : a.id,
    })),
  ];

  const rows = buildConsoleLogRows(run, locale);
  const filtered = consoleFilter === "ALL" ? rows : rows.filter((r) => r.key === consoleFilter);

  return `
    <div class="h-console-wrap">
      <div class="h-console-filters">
        ${filters
          .map(
            (f) =>
              `<button type="button" class="h-c-pill${f.isLead ? " is-lead" : ""}${consoleFilter === f.key ? " is-active" : ""}" data-h-cf="${escapeHtml(f.key)}">${escapeHtml(f.label)}</button>`
          )
          .join("")}
        <button type="button" class="h-insp-btn h-insp-copy-btn" data-h-open-file="debug.md" data-h-run-id="${escapeHtml(run.runId)}">debug.md</button>
      </div>
      <div class="h-console-stream" id="hConsoleStream">
        ${
          filtered.length > 0
            ? filtered
                .map(
                  (l) =>
                    `<div class="h-log-line"><span class="h-log-ts">${escapeHtml(formatShortTime(l.ts))}</span><span class="h-log-src ${l.srcCls}">${escapeHtml(l.src)}</span><span class="h-log-txt ${l.toneCls}">${escapeHtml(l.msg)}</span></div>`
                )
                .join("")
            : `<div class="h-console-empty">${escapeHtml(t(locale, "harnessNoConsoleLogs"))}</div>`
        }
      </div>
    </div>`;
}

export interface ActiveRunBodyOptions {
  run: RunState;
  locale: UiLocale;
  running: boolean;
  canContinue: boolean;
  hasOpenEscalations: boolean;
  errReason: string;
  subView: HarnessSubView;
  promptOpen: boolean;
  tiers: HarnessAgentNode[][];
  selectedNodeId: string | null;
  inspTab: HarnessInspectorTab;
  inspUserPickedTab: boolean;
  inspBodyCollapsed: boolean;
  consoleFilter: string;
}

export function buildActiveRunBodyHtml(opts: ActiveRunBodyOptions): string {
  const {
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
  } = opts;
  const reqLabel = locale === "vi" ? "Yêu cầu" : locale === "ja" ? "依頼" : "Request";

  return `
      ${buildPipelineStripHtml(run, locale)}
      ${
        run.originalRequest || (run.attachments && run.attachments.length > 0)
          ? `<div class="h-prompt-strip${promptOpen ? " is-open" : ""}">
              ${
                run.originalRequest
                  ? `<button type="button" class="h-prompt-btn" data-h-toggle-prompt>
                      <span class="h-prompt-lbl">${escapeHtml(reqLabel)}:</span>
                      <span class="h-prompt-txt">${escapeHtml(run.originalRequest)}</span>
                      <span class="h-prompt-chev">${SVG.chev}</span>
                    </button>`
                  : ""
              }
              ${
                run.attachments && run.attachments.length > 0
                  ? `<div class="h-prompt-attachments">${buildRunAttachmentsHtml(run, locale, !promptOpen)}</div>`
                  : ""
              }
            </div>`
          : ""
      }
      ${
        canContinue && !(run.stage === "WAITING_USER" && hasOpenEscalations)
          ? `<div class="h-err-bar">
              <span class="h-err-bar-ico">${SVG.alert}</span>
              <span class="h-err-bar-msg" title="${escapeHtml(errReason)}">${escapeHtml(errReason)}</span>
              <button type="button" class="h-btn-resume" data-h-resume="${escapeHtml(run.runId)}">${SVG.play} ${escapeHtml(t(locale, "harnessResumeBtn").replace(/^▶\s*/, ""))}</button>
            </div>`
          : !running && run.stage === "COMPLETED" && subView === "graph"
          ? (() => {
              const rep = buildRunReportSummary(run, locale);
              const viewRepLbl = locale === "vi" ? "Xem báo cáo" : locale === "ja" ? "レポートを見る" : "View report";
              return `<div class="h-done-bar">
                <span class="h-done-bar-ico">${SVG.check}</span>
                <span class="h-done-bar-msg" title="${escapeHtml(rep.headline)}">${escapeHtml(rep.headline)}</span>
                <button type="button" class="h-btn-report" data-h-open-report>${escapeHtml(viewRepLbl)}</button>
                ${rep.markdownPath ? `<button type="button" class="h-insp-btn" data-h-open-file="report.md" data-h-run-id="${escapeHtml(run.runId)}">report.md</button>` : ""}
              </div>`;
            })()
          : ""
      }
      ${
        subView === "graph"
          ? `
        <div class="h-legend-bar">
          <span class="h-leg-item is-blue">${escapeHtml(t(locale, "harnessLegendDirective"))}</span>
          <span class="h-leg-item is-green">${escapeHtml(t(locale, "harnessLegendResult"))}</span>
          <span class="h-leg-item is-red">${escapeHtml(t(locale, "harnessLegendError"))}</span>
          <span class="h-leg-item is-muted">${escapeHtml(t(locale, "harnessLegendPending"))}</span>
        </div>
        <div class="h-diagram-scroll">
          <div class="h-graph-stage" id="hGraphStage">
            <svg class="h-graph-svg" id="hGraphSvg"></svg>
            <div class="h-graph-grid is-split">
              <div class="h-lead-col">${buildLeadNodeHtml(run, locale, running, selectedNodeId)}</div>
              <div class="h-flow-col">
                ${tiers
                  .map((row) => {
                    const cls = row.length === 1 ? "is-center" : row.length === 2 ? "is-two" : "is-multi";
                    const rawWaveLbl = row[0]?.waveLabel;
                    const waveLbl =
                      locale === "vi" && rawWaveLbl
                        ? rawWaveLbl.replace(/^Phản biện/i, "Kiểm tra thiết kế")
                        : rawWaveLbl;
                    return `<div class="h-tier-group">${waveLbl ? `<div class="h-tier-label">${escapeHtml(waveLbl)}</div>` : ""}<div class="h-tier-row ${cls}">${row.map((n) => buildAgentNodeHtml(run, n, locale, selectedNodeId)).join("")}</div></div>`;
                  })
                  .join("")}
              </div>
            </div>
          </div>
        </div>
        ${buildInspectorHtml({
          run,
          locale,
          running,
          selectedNodeId,
          inspTab,
          inspUserPickedTab,
          inspBodyCollapsed,
        })}`
          : subView === "report"
          ? buildReportViewHtml(run, locale, running)
          : buildConsoleHtml(run, locale, consoleFilter)
      }
    `;
}
