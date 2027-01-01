import type {
  HarnessAgentNode,
  OrchestratorDashboardSnapshot,
  RunFinalReport,
  RunStage,
  RunState,
} from "../../src/orchestrator/types.js";
import {
  formatCompactTokens,
  formatElapsedDuration,
  formatShortDate,
  formatShortTime,
  toLocalDateKey,
} from "../../src/shared/formatters.js";
import { t, type UiLocale, type UiMessageKey } from "../../src/shared/i18n.js";
import { buildRunFinalReport, formatRunReportMarkdown } from "../../src/shared/runReport.js";
import {
  LEAD_NODE_ID,
  TERMINAL_OR_PAUSED_STAGES,
  type ConsoleLogRow,
  type GraphEdge,
  type NodeErrorInfo,
  type NodeIssueKind,
  type StageBadgeInfo,
} from "./types.js";

export {
  formatCompactTokens,
  formatElapsedDuration,
  formatShortDate,
  formatShortTime,
  toLocalDateKey,
};

export function isStageRunning(stage: RunStage | undefined): boolean {
  return Boolean(stage) && !TERMINAL_OR_PAUSED_STAGES.has(stage!);
}

export function getPipelineStepIndex(run: RunState): number {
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

export function getRoleLabelKey(role: HarnessAgentNode["role"]): UiMessageKey {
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

export function computeAgentElapsedMs(node: HarnessAgentNode, isRunning: boolean): number | null {
  const base = typeof node.activeElapsedMs === "number" ? node.activeElapsedMs : 0;
  if (isRunning && node.startedAt) {
    const startMs = Date.parse(node.startedAt);
    if (Number.isFinite(startMs)) {
      return base + Math.max(0, Date.now() - startMs);
    }
  }
  if (typeof node.activeElapsedMs === "number") {
    return node.activeElapsedMs;
  }
  if (node.startedAt) {
    const startMs = Date.parse(node.startedAt);
    const endMs = node.finishedAt ? Date.parse(node.finishedAt) : isRunning ? Date.now() : NaN;
    if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
      return Math.max(0, endMs - startMs);
    }
  }
  return null;
}

export function formatAgentDuration(node: HarnessAgentNode): string {
  const elapsed = computeAgentElapsedMs(node, node.status === "running");
  return elapsed !== null ? formatElapsedDuration(elapsed) : "";
}

export function computeRunElapsedMs(run: RunState, running: boolean): number {
  if (running && typeof run.activeSegmentStartedAt === "number") {
    return (run.activeElapsedMs ?? 0) + Math.max(0, Date.now() - run.activeSegmentStartedAt);
  }
  if (!running && typeof run.activeElapsedMs === "number") {
    return run.activeElapsedMs;
  }
  if (typeof run.activeElapsedMs === "number") {
    return run.activeElapsedMs;
  }
  const end = running ? Date.now() : Date.parse(run.updatedAt);
  return Math.max(0, end - Date.parse(run.createdAt));
}

export function getCoordinatorStatusLine(run: RunState, locale: UiLocale): string {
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

export function summarizeEscalation(message: string): string {
  const firstLine = (message || "").split(/\r?\n/).find((l) => l.trim()) || "";
  const cleaned = firstLine.replace(/`[^`]*`/g, "...").trim();
  return cleaned.length > 120 ? `${cleaned.slice(0, 120)}…` : cleaned;
}

export function nodeStatusClass(status: HarnessAgentNode["status"]): string {
  switch (status) {
    case "completed":
      return "done";
    case "running":
      return "running";
    case "failed":
    case "needs_coordinator":
      return "failed";
    case "stopped":
      return "stopped";
    case "pending":
    default:
      return "pending";
  }
}

export function formatStageBadge(stage: RunStage, locale: UiLocale): StageBadgeInfo {
  if (stage === "COMPLETED") {
    return { label: locale === "vi" ? "Hoàn thành" : locale === "ja" ? "完了" : "Completed", cls: "is-done" };
  }
  if (stage === "FAILED") {
    return { label: locale === "vi" ? "Gặp lỗi" : locale === "ja" ? "失敗" : "Failed", cls: "is-err" };
  }
  if (stage === "STOPPED") {
    return { label: locale === "vi" ? "Đã dừng" : locale === "ja" ? "停止" : "Stopped", cls: "is-warn" };
  }
  if (stage === "WAITING_USER") {
    return { label: locale === "vi" ? "Chờ duyệt" : locale === "ja" ? "承認待ち" : "Waiting", cls: "is-warn" };
  }
  if (stage === "PAUSED_QUOTA") {
    return { label: locale === "vi" ? "Hết hạn mức" : locale === "ja" ? "上限停止" : "Quota", cls: "is-warn" };
  }
  if (stage === "PAUSED_RESOURCE") {
    return { label: locale === "vi" ? "Thiếu tài nguyên" : locale === "ja" ? "リソース待ち" : "Resource", cls: "is-warn" };
  }
  return { label: locale === "vi" ? "Đang dở" : locale === "ja" ? "途中" : "Paused", cls: "is-warn" };
}

export function formatTaskStatusLabel(status: string, locale: UiLocale): string {
  if (locale === "vi") {
    switch (status) {
      case "completed":
        return "Hoàn thành";
      case "failed":
      case "blocked":
        return "Thất bại";
      case "running":
        return "Đang chạy";
      case "needs_coordinator":
        return "Chờ điều phối";
      case "rolled_back":
        return "Đã hoàn tác";
      default:
        return "Chờ xử lý";
    }
  }
  if (locale === "ja") {
    switch (status) {
      case "completed":
        return "完了";
      case "failed":
      case "blocked":
        return "失敗";
      case "running":
        return "実行中";
      case "needs_coordinator":
        return "調整待ち";
      case "rolled_back":
        return "ロールバック済";
      default:
        return "待機中";
    }
  }
  return status;
}

export function filterRecentRuns(
  runs: OrchestratorDashboardSnapshot["recentRuns"],
  search: string,
  dateFilter: string
): OrchestratorDashboardSnapshot["recentRuns"] {
  const q = search.trim().toLowerCase();
  const sorted = [...runs].sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  return sorted.filter((r) => {
    if (dateFilter && toLocalDateKey(r.updatedAt) !== dateFilter) {
      return false;
    }
    if (q) {
      const hay = `${r.originalRequest || ""} ${r.runId || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function groupAgentsIntoTiers(run: RunState | null): HarnessAgentNode[][] {
  const tiers: HarnessAgentNode[][] = [];
  if (run && (run.agents?.length ?? 0) > 0) {
    const byWave = new Map<number, HarnessAgentNode[]>();
    for (const a of run.agents!) {
      const list = byWave.get(a.waveIndex) || [];
      list.push(a);
      byWave.set(a.waveIndex, list);
    }
    for (const key of Array.from(byWave.keys()).sort((a, b) => a - b)) {
      tiers.push(byWave.get(key)!);
    }
  }
  return tiers;
}

export function getNodeErrorInfo(run: RunState, node: HarnessAgentNode): NodeErrorInfo {
  const details: string[] = [];
  const pushUnique = (raw?: string) => {
    const clean = String(raw || "").trim();
    if (!clean) return;
    if (!details.includes(clean)) details.push(clean);
  };

  const isVerifyNode = node.id === "verify";
  const isCheckRole =
    isVerifyNode ||
    node.role === "tester" ||
    node.role === "spec_reviewer" ||
    node.role === "code_reviewer" ||
    node.role === "acceptor";
  const isVerifySummaryNoise = (line: string) =>
    /^(?:Đạt\s+\d+\/\d+|\d+\/\d+\s+(?:passed|合格))$/.test(line.trim());

  if (isVerifyNode) {
    const evidenceList = Array.isArray(run.evidence) ? run.evidence : [];
    const failedEvidence = evidenceList.filter((ev) => !ev.passed);
    if (evidenceList.length > 0) {
      for (const ev of failedEvidence) {
        const snippet = (ev.outputSummary || "").trim().slice(0, 1200);
        pushUnique(`[${ev.acId}] (exit=${ev.exitCode ?? 1})${snippet ? `: ${snippet}` : ""}`);
      }
      // Preserve non-summary scheduler error details only when they aren't duplicates of an existing [acId] entry
      for (const d of node.errorDetails || []) {
        const clean = String(d || "").trim();
        if (!clean || isVerifySummaryNoise(clean)) continue;
        const acPrefix = clean.match(/^\[([^\]]+)\]/)?.[1];
        if (acPrefix && failedEvidence.some((ev) => ev.acId === acPrefix)) continue;
        pushUnique(clean);
      }
    } else {
      for (const d of node.errorDetails || []) {
        if (!isVerifySummaryNoise(d)) pushUnique(d);
      }
    }

    if (details.length === 0 && (node.status === "failed" || node.status === "needs_coordinator")) {
      pushUnique(node.resultSummary || node.currentActivity);
    }

    const hadError =
      details.length > 0 ||
      (node.errorCount ?? 0) > 0 ||
      node.status === "failed" ||
      node.status === "needs_coordinator";
    const hasFailedEvidence = failedEvidence.length > 0;
    const isRecovered =
      hadError &&
      (run.stage === "COMPLETED" ||
        node.status === "completed" ||
        Boolean(node.recovered) ||
        (evidenceList.length > 0 && !hasFailedEvidence));
    const count =
      evidenceList.length > 0
        ? details.length
        : Math.max(node.errorCount ?? 0, details.length);
    const issueKind: NodeIssueKind =
      evidenceList.length === 0 && node.status === "failed" ? "error" : "finding";

    return {
      errorCount: hadError ? Math.max(1, count) : 0,
      errorDetails: details.slice(0, 30),
      isRecovered,
      issueKind,
    };
  }

  // 1) Explicit recorded details from scheduler (new runs)
  for (const d of node.errorDetails || []) pushUnique(d);

  // 2) Escalations targeting this node (avoid leaking old esc-rev-* errors onto healthy review nodes)
  for (const esc of run.escalations || []) {
    if (esc.taskId === node.id) {
      pushUnique(esc.message || esc.title);
    } else if (
      !esc.taskId &&
      node.id.startsWith("review-") &&
      esc.id.startsWith("esc-rev-") &&
      (node.status === "failed" || node.status === "needs_coordinator")
    ) {
      pushUnique(esc.message || esc.title);
    }
  }

  // 3) Error entries in activityLog & 4) Failed tools summary
  //    (skip harmless transient read_file probes and mid-run probe/argument errors when agent continued)
  const toolsList = node.tools || [];
  const transientToolTextKeys = new Set<string>();
  const remainingToolErrors: typeof toolsList = [];
  for (let idx = 0; idx < toolsList.length; idx++) {
    const tl = toolsList[idx];
    if (tl.status !== "error") continue;
    const baseText = `${tl.name}${tl.target ? `: ${tl.target}` : ""}`;
    const fullText = `${baseText}${tl.errorMessage ? ` (${tl.errorMessage})` : ""}`;
    const isCompletedRead = node.status === "completed" && tl.name === "read_file";
    const isTransientSelfRecovered =
      idx < toolsList.length - 1 &&
      (tl.name === "read_file" ||
        /file does not exist|invalid line range|invalid arguments:|no edits were applied/i.test(
          tl.errorMessage || ""
        ));
    if (isCompletedRead || isTransientSelfRecovered) {
      transientToolTextKeys.add(baseText.slice(0, 180));
      transientToolTextKeys.add(fullText.slice(0, 180));
      continue;
    }
    remainingToolErrors.push(tl);
  }

  const nodeStartedMs = node.startedAt ? Date.parse(node.startedAt) : NaN;
  let hasActivityError = false;
  for (const act of run.activityLog || []) {
    if (act.taskId === node.id && (act.kind === "error" || act.status === "error")) {
      const actMs = act.ts ? Date.parse(act.ts) : NaN;
      if (Number.isFinite(nodeStartedMs) && Number.isFinite(actMs) && actMs < nodeStartedMs) {
        continue;
      }
      const actClean = String(act.summary || "").trim();
      const actPrefix = actClean.replace(/\s*\([^()]*\)$/, "");
      const truncMatch = actClean.match(/^([a-z_]+):\s*(.+?)\s*\((.{8,})$/i);
      const isTruncatedDupOfTool = Boolean(
        truncMatch &&
          remainingToolErrors.some((tl) => {
            if (tl.name.toLowerCase() !== truncMatch[1].toLowerCase()) return false;
            const pathPart = truncMatch[2].trim();
            const errPart = truncMatch[3].replace(/\)$/, "").trim().slice(0, 32).toLowerCase();
            const fullTarget = String(tl.target || "").trim();
            const fullErr = String(tl.errorMessage || "").trim().toLowerCase();
            return fullTarget.startsWith(pathPart) && fullErr.startsWith(errPart);
          })
      );
      if (
        isTruncatedDupOfTool ||
        transientToolTextKeys.has(actClean) ||
        transientToolTextKeys.has(actPrefix) ||
        (toolsList.length > 0 &&
          (actClean.startsWith("read_file: ") ||
            /\((?:file does not exist|invalid line range|invalid arguments:|no edits were applied)/i.test(
              actClean
            )) &&
          !remainingToolErrors.some((tl) =>
            actClean.startsWith(`${tl.name}${tl.target ? `: ${tl.target}` : ""}`.slice(0, 140))
          ))
      ) {
        continue;
      }
      hasActivityError = true;
      pushUnique(act.summary);
    }
  }

  let hasToolError = false;
  for (const tl of remainingToolErrors) {
    hasToolError = true;
    pushUnique(
      `${tl.name}${tl.target ? `: ${tl.target}` : ""}${tl.errorMessage ? ` (${tl.errorMessage})` : ""}`
    );
  }

  // 5) Fallback to node resultSummary/currentActivity when node ended failed/needs_coordinator
  if (details.length === 0 && (node.status === "failed" || node.status === "needs_coordinator")) {
    pushUnique(node.resultSummary || node.currentActivity);
  }

  const rawCount = Math.max(node.errorCount ?? 0, details.length);
  const hadError =
    rawCount > 0 || node.status === "failed" || node.status === "needs_coordinator";

  const hasDownstreamActiveOrDone = (run.agents || []).some(
    (other) =>
      other.id !== node.id &&
      (other.waveIndex > node.waveIndex ||
        (node.id === "spec-r1" && other.id === "spec-r2") ||
        (node.id === "spec-skeptic-r1" && other.id === "spec-skeptic-r2")) &&
      (other.status === "running" ||
        other.status === "completed" ||
        other.status === "failed" ||
        other.status === "needs_coordinator")
  );
  const isRecovered =
    hadError &&
    (Boolean(node.recovered) ||
      run.stage === "COMPLETED" ||
      (node.status === "completed" && rawCount > 0) ||
      ((node.status === "failed" || node.status === "needs_coordinator") &&
        hasDownstreamActiveOrDone));

  const hasExecutionFailure =
    node.status === "failed" || hasActivityError || hasToolError;
  const issueKind: NodeIssueKind =
    isCheckRole && !hasExecutionFailure ? "finding" : "error";

  return {
    errorCount: hadError ? Math.max(1, rawCount) : 0,
    errorDetails: details.slice(0, 30),
    isRecovered,
    issueKind,
  };
}

export function buildDynamicEdges(
  run: RunState,
  tiers: HarnessAgentNode[][],
  locale: UiLocale
): GraphEdge[] {
  const agents = run.agents || [];
  const byId = new Map(agents.map((a) => [a.id, a]));
  const errInfoMap = new Map(agents.map((a) => [a.id, getNodeErrorInfo(run, a)]));
  const effectiveStatus = (node: HarnessAgentNode): HarnessAgentNode["status"] => {
    const info = errInfoMap.get(node.id);
    if (info?.isRecovered && (node.status === "failed" || node.status === "needs_coordinator")) {
      return "completed";
    }
    return node.status;
  };
  const edges: GraphEdge[] = [];
  const posInTier = new Map<string, { tierIdx: number; colIdx: number; totalCols: number }>();

  tiers.forEach((row, tierIdx) => {
    row.forEach((node, colIdx) => {
      posInTier.set(node.id, { tierIdx, colIdx, totalCols: row.length });
    });
  });

  const laneFor = (id: string, isIn: boolean): "left" | "right" | "left-in" | "right-in" => {
    const pos = posInTier.get(id);
    const rightSide = pos ? pos.colIdx >= Math.ceil(pos.totalCols / 2) : false;
    if (isIn) return rightSide ? "right-in" : "left-in";
    return rightSide ? "right" : "left";
  };

  const addedFlow = new Set<string>();
  const addFlow = (from: string, to: string, type: GraphEdge["type"], label?: string) => {
    const key = `${from}->${to}`;
    if (addedFlow.has(key)) return;
    addedFlow.add(key);
    edges.push({ from, to, type, label });
  };

  // Vertical dependency edges (dependsOn, or link adjacent waves when none exist)
  tiers.forEach((row, tierIdx) => {
    const prevRow = tierIdx > 0 ? tiers[tierIdx - 1] : null;
    for (const node of row) {
      const realDeps = (node.dependsOn || []).filter((depId) => byId.has(depId));
      if (realDeps.length > 0) {
        for (const depId of realDeps) {
          const depNode = byId.get(depId)!;
          const depEff = effectiveStatus(depNode);
          const type: GraphEdge["type"] =
            depEff === "completed"
              ? "flow"
              : depEff === "failed" || depEff === "needs_coordinator"
              ? "error"
              : "pending";
          const label =
            type === "pending"
              ? locale === "vi"
                ? "Chờ"
                : locale === "ja"
                ? "待機"
                : "Wait"
              : type === "error"
              ? locale === "vi"
                ? "Lỗi"
                : locale === "ja"
                ? "失敗"
                : "Fail"
              : "";
          addFlow(depId, node.id, type, label);
        }
      } else if (prevRow && prevRow.length > 0) {
        for (const src of prevRow.slice(0, 4)) {
          const srcEff = effectiveStatus(src);
          const type: GraphEdge["type"] =
            srcEff === "completed"
              ? "flow"
              : srcEff === "failed" || srcEff === "needs_coordinator"
              ? "error"
              : "pending";
          addFlow(src.id, node.id, type);
        }
      }
    }
  });

  // Hub edges between Tech Lead and active / failed / needs_coordinator / last-tier completed nodes
  for (const node of agents) {
    const nodeEff = effectiveStatus(node);
    if (nodeEff === "running") {
      edges.push({
        from: LEAD_NODE_ID,
        to: node.id,
        type: "directive",
        lane: laneFor(node.id, true),
        label: locale === "vi" ? "↓ Chỉ thị" : locale === "ja" ? "↓ 指示" : "↓ Run",
        anim: true,
      });
    } else if (nodeEff === "failed" || nodeEff === "needs_coordinator") {
      edges.push({
        from: node.id,
        to: LEAD_NODE_ID,
        type: "error",
        lane: laneFor(node.id, false),
        label:
          nodeEff === "needs_coordinator"
            ? locale === "vi"
              ? "! Duyệt"
              : locale === "ja"
              ? "! 承認"
              : "! Ask"
            : locale === "vi"
            ? "✕ Lỗi"
            : locale === "ja"
            ? "✕ 失敗"
            : "✕ Err",
      });
    } else if (nodeEff === "completed") {
      const pos = posInTier.get(node.id);
      const isKeyMilestone =
        node.role === "spec_writer" ||
        node.role === "spec_reviewer" ||
        (node.role === "tester" && node.id !== "verify") ||
        node.role === "acceptor" ||
        node.role === "code_reviewer" ||
        (pos && pos.tierIdx === tiers.length - 1);
      if (isKeyMilestone) {
        edges.push({
          from: node.id,
          to: LEAD_NODE_ID,
          type: "result",
          lane: laneFor(node.id, false),
          label: locale === "vi" ? "↑ KQ" : locale === "ja" ? "↑ 結果" : "↑ Done",
        });
      }
    }
  }

  return edges;
}

export function buildConsoleLogRows(run: RunState, locale: UiLocale): ConsoleLogRow[] {
  const rows: ConsoleLogRow[] = [];
  const coordLabel = t(locale, "harnessCoordLabel");

  for (const ev of run.timeline || []) {
    rows.push({
      ts: ev.ts,
      key: "LEAD",
      src: `[${coordLabel}]`,
      srcCls: "src-lead",
      msg: ev.summary,
      toneCls: ev.kind === "error" ? "is-err" : ev.kind === "done" ? "is-ok" : "is-dim",
    });
  }
  for (const act of run.activityLog || []) {
    const isLeadAct = act.taskId === "coordinator";
    rows.push({
      ts: act.ts,
      key: isLeadAct ? "LEAD" : act.taskId,
      src: `[${isLeadAct ? coordLabel : act.taskId}]`,
      srcCls: isLeadAct
        ? "src-lead"
        : act.status === "error"
        ? "src-err"
        : act.status === "done"
        ? "src-res"
        : "src-w",
      msg: act.summary,
      toneCls: act.status === "error" ? "is-err" : act.status === "done" ? "is-ok" : "",
    });
  }

  rows.sort((a, b) => a.ts.localeCompare(b.ts));
  return rows;
}

export function buildRunReportSummary(run: RunState, locale: UiLocale = "en"): RunFinalReport {
  return run.finalReport ?? buildRunFinalReport(run, locale);
}

export function formatInlineReportMarkdown(run: RunState, locale: UiLocale = "en"): string {
  return formatRunReportMarkdown(run, buildRunReportSummary(run, locale), locale);
}
