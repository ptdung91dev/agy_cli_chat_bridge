import type {
  HarnessAgentNode,
  OrchestratorDashboardSnapshot,
  RunStage,
  RunState,
} from "../src/orchestrator/types.js";
import { t, type UiLocale, type UiMessageKey } from "../src/shared/i18n.js";
import type { WebviewToExtensionMessage } from "../src/shared/types.js";
import { escapeHtml } from "./markdown.js";

export interface HarnessInlineDeps {
  timeline: HTMLElement;
  emptyState: HTMLElement;
  post: (msg: WebviewToExtensionMessage) => void;
  getLocale: () => UiLocale;
  onRunningChange?: (running: boolean) => void;
  scrollToBottom: () => void;
}

const TERMINAL_OR_PAUSED_STAGES = new Set<RunStage>([
  "COMPLETED",
  "STOPPED",
  "FAILED",
  "WAITING_USER",
  "PAUSED_RESOURCE",
  "PAUSED_QUOTA",
]);

function isStageRunning(stage: RunStage | undefined): boolean {
  return Boolean(stage) && !TERMINAL_OR_PAUSED_STAGES.has(stage!);
}

/** Derive active pipeline step index accurately even when paused/waiting/stopped. */
function getPipelineStepIndex(run: RunState): number {
  switch (run.stage) {
    case "G0_INTAKE":
    case "G1_SPEC":
      return 0;
    case "G2_SKILLS":
    case "G3_PLAN":
    case "G4_CONTRACT":
      return 1;
    case "G5_EXECUTE":
    case "G6_INTEGRATE":
    case "G7_REVIEW":
      return 2;
    case "G8_ACCEPT":
    case "G9_RETROSPECT":
    case "COMPLETED":
      return 3;
    default: {
      if (run.evidence.length > 0 && run.reviewRound > 0) return 3;
      if (run.tasks.length > 0) return 2;
      if (run.specHash || run.spec) return 1;
      return 0;
    }
  }
}

function getRoleAvatar(role: HarnessAgentNode["role"]): string {
  switch (role) {
    case "spec_writer":
      return "📋";
    case "spec_reviewer":
      return "🔎";
    case "planner":
      return "🗂";
    case "tester":
      return "🧪";
    case "code_reviewer":
      return "👀";
    case "acceptor":
      return "✅";
    case "worker":
    default:
      return "💻";
  }
}

function getRoleLabelKey(role: HarnessAgentNode["role"]): UiMessageKey {
  switch (role) {
    case "spec_writer":
      return "harnessRoleSpecWriter";
    case "spec_reviewer":
      return "harnessRoleSpecReviewer";
    case "planner":
      return "harnessRolePlanner";
    case "tester":
      return "harnessRoleTester";
    case "code_reviewer":
      return "harnessRoleCodeReviewer";
    case "acceptor":
      return "harnessRoleAcceptor";
    case "worker":
    default:
      return "harnessRoleWorker";
  }
}

function getStatusLabelKey(status: HarnessAgentNode["status"]): UiMessageKey {
  switch (status) {
    case "running":
      return "harnessStatusRunning";
    case "completed":
      return "harnessStatusDone";
    case "failed":
      return "harnessStatusFailed";
    case "stopped":
      return "harnessStatusStopped";
    case "needs_coordinator":
      return "harnessStatusNeedsCoord";
    case "pending":
    default:
      return "harnessStatusPending";
  }
}

function formatDuration(startIso?: string, endIso?: string): string {
  if (!startIso) return "";
  const end = endIso ? Date.parse(endIso) : Date.now();
  const ms = Math.max(0, end - Date.parse(startIso));
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m${String(secs).padStart(2, "0")}s`;
}

function formatShortTokens(tokens: number): string {
  if (!tokens) return "0";
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
  return String(tokens);
}

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toTimeString().slice(0, 8);
}

function getCoordinatorStatusLine(run: RunState, locale: UiLocale): string {
  if (run.stage === "COMPLETED") return t(locale, "harnessCoordDone");
  if (run.stage === "STOPPED") return t(locale, "harnessCoordStopped");
  if (run.stage === "FAILED") return t(locale, "harnessCoordFailed");
  if (run.stage === "WAITING_USER") return t(locale, "harnessCoordWaitingUser");
  if (run.stage === "PAUSED_RESOURCE" || run.stage === "PAUSED_QUOTA") {
    return run.lastError || t(locale, "harnessCoordWaitingUser");
  }
  const runningAgents = (run.agents || []).filter((a) => a.status === "running");
  if (runningAgents.length > 0) {
    const list = runningAgents
      .map((a) => {
        const shortModel = a.model ? a.model.replace(/^gemini-/, "") : "";
        const meta = [a.id, shortModel, a.pid ? `PID ${a.pid}` : ""].filter(Boolean).join(" · ");
        return `${t(locale, getRoleLabelKey(a.role))} (${meta})`;
      })
      .join(", ");
    if (locale === "vi") return `Đang chạy ${runningAgents.length} CLI: ${list}`;
    if (locale === "ja") return `CLI ${runningAgents.length} 件実行中: ${list}`;
    return `Running ${runningAgents.length} CLI(s): ${list}`;
  }
  const detail =
    run.activeWorker === "verify" && run.phaseDetail ? run.phaseDetail : run.stage;
  return t(locale, "harnessCoordWorking", { detail });
}

function summarizeEscalation(message: string): string {
  const firstLine = (message || "").split(/\r?\n/).find((l) => l.trim()) || "";
  const cleaned = firstLine.replace(/`[^`]*`/g, "...").trim();
  return cleaned.length > 120 ? `${cleaned.slice(0, 120)}…` : cleaned;
}

export function createHarnessPanelController(deps: HarnessInlineDeps) {
  const topBadge = document.getElementById("harnessStatusDot");
  const dockSlot = document.getElementById("harnessDockSlot");
  let latest: OrchestratorDashboardSnapshot | null = null;
  let cardEl: HTMLElement | null = null;
  let milestonesExpanded = false;
  const expandedDeskIds = new Set<string>();
  let elapsedTimerId: number | null = null;
  let lastRunIdRendered: string | null = null;
  let forceShowWhenIdle = false;

  function ensureCardMounted(): HTMLElement {
    if (!cardEl || !deps.timeline.contains(cardEl)) {
      cardEl = document.createElement("section");
      cardEl.id = "harnessTimelineCard";
      cardEl.className = "h-flat-root";
      cardEl.setAttribute("aria-label", "Team AI");
      deps.timeline.appendChild(cardEl);
    }
    deps.emptyState.classList.add("hidden");
    return cardEl;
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
          elapsedEl.textContent = formatDuration(activeRun.createdAt);
        }
        cardEl?.querySelectorAll<HTMLElement>("[data-h-agent-elapsed]").forEach((el) => {
          const agentId = el.dataset.hAgentElapsed;
          const ag = activeRun.agents?.find((a) => a.id === agentId);
          if (ag && ag.status === "running" && ag.startedAt) {
            el.textContent = formatDuration(ag.startedAt);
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

  function buildPipelineHtml(run: RunState, locale: UiLocale): string {
    const steps = [
      t(locale, "harnessStepSpec"),
      t(locale, "harnessStepPlan"),
      t(locale, "harnessStepExec"),
      t(locale, "harnessStepAccept"),
    ];
    const activeIdx = getPipelineStepIndex(run);
    const doneAll = run.stage === "COMPLETED";

    return `
      <div class="h-flat-pipe" title="${escapeHtml(run.stage)}">
        ${steps
          .map((label, idx) => {
            const isDone = doneAll || activeIdx > idx;
            const isActive = !doneAll && activeIdx === idx && isStageRunning(run.stage);
            const isPausedHere = !doneAll && activeIdx === idx && !isStageRunning(run.stage);
            const cls = isDone ? "is-done" : isActive ? "is-active" : isPausedHere ? "is-paused" : "";
            const marker = isDone ? "✓" : isActive ? "●" : isPausedHere ? "◐" : "○";
            return `<span class="h-fp-step ${cls}">${marker} ${escapeHtml(label)}</span>`;
          })
          .join(`<span class="h-fp-sep">›</span>`)}
      </div>`;
  }

  function buildDeskTileHtml(
    node: HarnessAgentNode,
    runId: string,
    locale: UiLocale
  ): string {
    const roleLabel = t(locale, getRoleLabelKey(node.role));
    const statusLabel = t(locale, getStatusLabelKey(node.status));
    const dur = formatDuration(node.startedAt, node.finishedAt);
    const shortModel = node.model ? node.model.replace(/^gemini-/, "") : "";
    const isNodeRunning = node.status === "running";
    const isExpanded = expandedDeskIds.has(node.id);
    const subHint = node.currentActivity || (node.dependsOn.length > 0 ? t(locale, "harnessWaitsFor", { deps: node.dependsOn.join(", ") }) : "");

    return `
      <div class="org-tile st-${escapeHtml(node.status)}${isExpanded ? " is-open" : ""}" data-h-tile-id="${escapeHtml(node.id)}">
        <button type="button" class="org-tile-main" data-h-toggle-desk="${escapeHtml(node.id)}" title="${escapeHtml(`${roleLabel} (${node.id})${subHint ? `: ${subHint}` : ""}`)}">
          <span class="org-tile-ico">${isNodeRunning ? `<span class="active-model-spinner"></span>` : getRoleAvatar(node.role)}</span>
          <span class="org-tile-body">
            <span class="org-tile-row1">
              <span class="org-tile-name">${escapeHtml(roleLabel)}</span>
              <span class="org-tile-id">${escapeHtml(node.id)}</span>
              ${
                isNodeRunning && (shortModel || node.pid)
                  ? `<span class="org-tile-cli">${escapeHtml([shortModel, node.pid ? `PID ${node.pid}` : ""].filter(Boolean).join(" · "))}</span>`
                  : ""
              }
              <span class="h-agent-status st-${escapeHtml(node.status)}">${escapeHtml(statusLabel)}</span>
            </span>
            <span class="org-tile-row2">
              <span class="org-tile-act">${escapeHtml(subHint || "-")}</span>
              ${dur ? `<span class="org-tile-dur"${isNodeRunning ? ` data-h-agent-elapsed="${escapeHtml(node.id)}"` : ""}>${escapeHtml(dur)}</span>` : ""}
            </span>
          </span>
        </button>
        ${
          isExpanded
            ? `
          <div class="org-tile-detail">
            <div class="h-agent-meta">
              ${node.pid ? `<span>PID ${node.pid}</span>` : ""}
              ${shortModel ? `<span>${escapeHtml(shortModel)}</span>` : ""}
              ${node.tokens > 0 ? `<span>${escapeHtml(formatShortTokens(node.tokens))} tok</span>` : ""}
              ${node.ownedPaths.length > 0 ? `<span>🔒 ${escapeHtml(node.ownedPaths.join(", "))}</span>` : ""}
            </div>
            <div class="h-agent-actions">
              <button type="button" class="h-mini-link" data-h-open-file="reports/${escapeHtml(node.id)}.ndjson" data-h-run-id="${escapeHtml(runId)}">${escapeHtml(t(locale, "harnessViewLogBtn"))}</button>
              ${isNodeRunning ? `<button type="button" class="h-mini-link is-danger" data-h-stop-worker="${escapeHtml(node.id)}" data-h-run-id="${escapeHtml(runId)}">${escapeHtml(t(locale, "harnessStopWorkerBtn"))}</button>` : ""}
            </div>
            ${
              node.tools.length > 0
                ? `<div class="h-tool-list">${node.tools
                    .slice(-8)
                    .reverse()
                    .map((tl) => {
                      const icon = tl.status === "done" ? "✓" : tl.status === "error" ? "✕" : "⠋";
                      const targetTxt = tl.target ? `: ${tl.target}` : "";
                      const durTxt = tl.durationSec !== undefined ? ` (${tl.durationSec}s)` : "";
                      return `<div class="h-tool-row st-${escapeHtml(tl.status)}"><span class="h-tool-icon">${icon}</span><span class="h-tool-text">${escapeHtml(`${tl.name}${targetTxt}${durTxt}`)}</span></div>`;
                    })
                    .join("")}</div>`
                : ""
            }
          </div>`
            : ""
        }
      </div>`;
  }

  function buildOrgGridHtml(run: RunState, locale: UiLocale): string {
    const agents = run.agents || [];
    if (agents.length === 0) return "";

    const byWave = new Map<number, HarnessAgentNode[]>();
    for (const a of agents) {
      const list = byWave.get(a.waveIndex) || [];
      list.push(a);
      byWave.set(a.waveIndex, list);
    }

    const waveKeys = Array.from(byWave.keys()).sort((a, b) => a - b);
    return `
      <div class="org-flat-grid">
        ${waveKeys
          .map((wIdx) => {
            const nodes = byWave.get(wIdx)!;
            const waveTitle =
              nodes[0]?.waveLabel ||
              (locale === "vi" ? `Đợt ${wIdx + 1}` : locale === "ja" ? `第${wIdx + 1}陣` : `Wave ${wIdx + 1}`);
            const isParallel = nodes.length > 1;
            return `
              <div class="org-row">
                <div class="org-row-tag">${escapeHtml(waveTitle)}${isParallel ? " ∥" : ""}</div>
                <div class="org-row-tiles${isParallel ? " is-multi" : ""}">
                  ${nodes.map((n) => buildDeskTileHtml(n, run.runId, locale)).join("")}
                </div>
              </div>`;
          })
          .join("")}
      </div>`;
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
    const shouldShowCard = Boolean(run || hasPendingRollback || forceShowWhenIdle);
    if (!shouldShowCard) {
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
    if (run) lastRunIdRendered = run.runId;

    const gov = latest?.governor ?? null;
    const govTooltip = gov
      ? `C: ${gov.snapshot.freeDiskC_GB} GB · RAM: ${gov.snapshot.freeRamGB} GB · Cache: ${gov.snapshot.agyCacheMB} MB`
      : "";
    const govBadgeHtml = gov
      ? `<span class="h-gov-dot-wrap zone-${escapeHtml(gov.zone)}" title="${escapeHtml(govTooltip)}"><span class="harness-zone-dot"></span>${gov.maxWorkers}</span>`
      : "";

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

    const dockContent = `${stopRollbackHtml}${escalationsHtml}`;
    if (dockSlot) {
      if (dockContent) {
        dockSlot.innerHTML = dockContent;
        dockSlot.classList.remove("hidden");
        dockSlot.querySelectorAll<HTMLButtonElement>("[data-h-action='keep']").forEach((b) =>
          b.addEventListener("click", () => deps.post({ type: "orchestratorKeepStoppedFiles" }))
        );
        dockSlot.querySelectorAll<HTMLButtonElement>("[data-h-action='rollback']").forEach((b) =>
          b.addEventListener("click", () => deps.post({ type: "orchestratorRollbackRun", runId: run?.runId }))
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
      } else {
        dockSlot.classList.add("hidden");
        dockSlot.innerHTML = "";
      }
    }

    const milestones = run?.timeline || [];
    const canContinue = Boolean(run && !running && run.stage !== "COMPLETED");
    const doneTasks = run ? run.tasks.filter((tk) => tk.status === "completed").length : 0;
    const progressPrefix =
      run && run.tasks.length > 0
        ? locale === "vi"
          ? `Đã xong ${doneTasks}/${run.tasks.length} việc · `
          : locale === "ja"
          ? `${doneTasks}/${run.tasks.length} タスク完了 · `
          : `${doneTasks}/${run.tasks.length} task(s) done · `
        : "";
    const resumeReason =
      canContinue && run
        ? `${progressPrefix}${
            run.lastError ||
            (run.stage === "STOPPED"
              ? (locale === "vi" ? "Đang dừng theo yêu cầu. Bấm nếu muốn chạy tiếp từ bước hiện tại." : locale === "ja" ? "停止中です。続きから再開するには押してください。" : "Stopped. Click Resume to continue from this step.")
              : run.stage === "PAUSED_QUOTA"
              ? (locale === "vi" ? "Tạm dừng do hết hạn mức. Bấm khi hạn mức được làm mới." : locale === "ja" ? "クォータ上限で一時停止中です。" : "Paused due to quota. Click Resume after reset.")
              : run.stage === "PAUSED_RESOURCE"
              ? (locale === "vi" ? "Tạm dừng do thiếu RAM/dung lượng ổ C." : locale === "ja" ? "リソース不足で一時停止中です。" : "Paused due to low RAM/disk.")
              : (locale === "vi" ? "Tạm dừng do gặp lỗi. Bấm để thử lại." : locale === "ja" ? "エラーで停止しました。再試行できます。" : "Stopped due to an error. Click Resume to retry."))
          }`
        : "";

    const footerHtml = run
      ? `
      ${
        resumeReason
          ? `<div class="h-resume-bar">
              <span class="h-resume-reason">${escapeHtml(resumeReason)}</span>
              <button type="button" class="h-chip-link is-primary" data-h-resume="${escapeHtml(run.runId)}">${escapeHtml(t(locale, "harnessResumeBtn"))}</button>
            </div>`
          : ""
      }
      <div class="h-flat-foot">
        <div class="h-artifacts">
          ${run.specHash ? `<button type="button" class="h-chip-link" data-h-open-file="spec.json" data-h-run-id="${escapeHtml(run.runId)}">spec</button>` : ""}
          ${run.tasks.length > 0 ? `<button type="button" class="h-chip-link" data-h-open-file="plan.json" data-h-run-id="${escapeHtml(run.runId)}">plan</button>` : ""}
          ${run.specHash ? `<button type="button" class="h-chip-link" data-h-open-file="briefing.md" data-h-run-id="${escapeHtml(run.runId)}">briefing</button>` : ""}
          <button type="button" class="h-chip-link" data-h-open-file="ledger.md" data-h-run-id="${escapeHtml(run.runId)}">ledger</button>
        </div>
        ${
          milestones.length > 0
            ? `<details class="h-flat-milestones" ${milestonesExpanded ? "open" : ""} data-h-milestones-details>
                <summary>${escapeHtml(t(locale, "harnessMilestonesTitle", { count: milestones.length }))}</summary>
                <div class="harness-log-list">${milestones
                  .slice(-8)
                  .reverse()
                  .map(
                    (ev) => `<div class="harness-log-row st-${escapeHtml(ev.kind)}"><span class="harness-log-worker">${escapeHtml(formatShortTime(ev.ts))}</span><span class="harness-log-msg">${escapeHtml(ev.summary)}</span></div>`
                  )
                  .join("")}</div>
              </details>`
            : ""
        }
      </div>`
      : "";

    const reqLabel = locale === "vi" ? "Yêu cầu" : locale === "ja" ? "依頼" : "Request";
    const activeRunHtml = run
      ? `
      ${
        run.originalRequest
          ? `<div class="h-req-line" title="${escapeHtml(run.originalRequest)}"><span class="h-req-label">${escapeHtml(reqLabel)}:</span> <span class="h-req-text">${escapeHtml(run.originalRequest)}</span></div>`
          : ""
      }
      <div class="h-lead-line">
        <span class="h-lead-ico">${running ? `<span class="active-model-spinner"></span>` : "👔"}</span>
        <span class="h-lead-msg" title="${escapeHtml(run.originalRequest)}"><strong>${escapeHtml(t(locale, "harnessCoordLabel"))}:</strong> ${escapeHtml(getCoordinatorStatusLine(run, locale))}</span>
        <span class="h-lead-meta"><span ${running ? "data-h-elapsed" : ""}>${escapeHtml(formatDuration(run.createdAt, running ? undefined : run.updatedAt))}</span>·${escapeHtml(formatShortTokens(run.usage.totalTokens))}</span>
      </div>
      ${run.lastError ? `<div class="h-flat-err">${escapeHtml(run.lastError)}</div>` : ""}
      ${buildOrgGridHtml(run, locale)}
      ${footerHtml}`
      : `<div class="h-flat-empty">${escapeHtml(t(locale, "harnessNoActiveRun"))}</div>`;

    const recentHtml =
      !run && latest && latest.recentRuns.length > 0
        ? `<div class="h-flat-recent">${latest.recentRuns
            .slice(0, 3)
            .map(
              (r) =>
                `<button type="button" class="h-chip-link" data-h-resume="${escapeHtml(r.runId)}" title="${escapeHtml(r.originalRequest)}">${escapeHtml(r.runId.slice(-6))}·${escapeHtml(r.stage)}</button>`
            )
            .join("")}</div>`
        : "";

    host.innerHTML = `
      <div class="h-flat-sticky">
        <span class="h-flat-title">${escapeHtml(t(locale, "harnessTitle"))}</span>
        ${govBadgeHtml}
        ${run ? buildPipelineHtml(run, locale) : ""}
        <span class="h-flat-spacer"></span>
        ${
          canContinue && run
            ? `<button type="button" class="h-icon-act is-resume" data-h-resume="${escapeHtml(run.runId)}" title="${escapeHtml(t(locale, "harnessResumeBtn"))}">▶</button>`
            : ""
        }
        <button type="button" class="h-icon-act is-stop" data-h-stop-all ${running ? "" : "disabled"} title="${escapeHtml(t(locale, "harnessStopAllTitle"))}">■</button>
        <button type="button" class="h-icon-act" data-h-bootstrap-skills title="${escapeHtml(t(locale, "harnessBootstrapSkillsTitle"))}">★</button>
        <button type="button" class="h-icon-act" data-h-refresh title="${escapeHtml(t(locale, "harnessRefreshTitle"))}">↻</button>
      </div>
      ${activeRunHtml}
      ${recentHtml}
    `;

    host.querySelectorAll<HTMLButtonElement>("[data-h-toggle-desk]").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.hToggleDesk;
        if (!id) return;
        if (expandedDeskIds.has(id)) expandedDeskIds.delete(id);
        else expandedDeskIds.add(id);
        render();
      })
    );
    host.querySelector<HTMLDetailsElement>("[data-h-milestones-details]")?.addEventListener("toggle", (e) => {
      milestonesExpanded = (e.currentTarget as HTMLDetailsElement).open;
    });
    host.querySelector<HTMLButtonElement>("[data-h-stop-all]")?.addEventListener("click", () => {
      deps.post({ type: "orchestratorStopAll" });
    });
    host.querySelector<HTMLButtonElement>("[data-h-bootstrap-skills]")?.addEventListener("click", () => {
      deps.post({ type: "orchestratorBootstrapSkills" });
    });
    host.querySelector<HTMLButtonElement>("[data-h-refresh]")?.addEventListener("click", () => {
      deps.post({ type: "orchestratorRefresh" });
    });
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
    host.querySelectorAll<HTMLButtonElement>("[data-h-resume]").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.hResume;
        if (id) deps.post({ type: "orchestratorResumeRun", runId: id });
      })
    );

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
    rerender: render,
  };
}
