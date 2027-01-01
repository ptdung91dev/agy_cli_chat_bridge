import type {
  HarnessAgentNode,
  OrchestratorDashboardSnapshot,
  RunFinalReport,
  RunStage,
  RunState,
} from "../src/orchestrator/types.js";
import { formatCompactTokens, formatElapsedDuration } from "../src/shared/chatFeatures.js";
import { t, type UiLocale, type UiMessageKey } from "../src/shared/i18n.js";
import { buildRunFinalReport, formatRunReportMarkdown } from "../src/shared/runReport.js";
import type { WebviewToExtensionMessage } from "../src/shared/types.js";
import { escapeHtml } from "./markdown.js";

export interface HarnessTopBarState {
  hasRun: boolean;
  running: boolean;
  canContinue: boolean;
  showBack: boolean;
  subView: "graph" | "report" | "console";
  govZone: string;
  govTooltip: string;
  slotBarsHtml: string;
  usedSlots: number;
  maxSlots: number;
}

export interface HarnessInlineDeps {
  timeline: HTMLElement;
  emptyState: HTMLElement;
  post: (msg: WebviewToExtensionMessage) => void;
  getLocale: () => UiLocale;
  onOpenImage?: (src: string, alt?: string) => void;
  onRunningChange?: (running: boolean) => void;
  onHeaderStateChange?: (state: HarnessTopBarState) => void;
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

const LEAD_NODE_ID = "__lead__";

const SVG = {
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
  graph: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><rect x="5.5" y="1.8" width="5" height="3.2" rx="0.8"></rect><rect x="1.5" y="11" width="5" height="3.2" rx="0.8"></rect><rect x="9.5" y="11" width="5" height="3.2" rx="0.8"></rect><path d="M8 5v3M4 11V8h8v3"></path></svg>`,
  term: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5L6.5 8L3 11.5M8 11.5h5"></path></svg>`,
  play: `<svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4.5 3.2L12.5 8L4.5 12.8V3.2Z"></path></svg>`,
  stop: `<svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="1"></rect></svg>`,
  star: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2l1.8 3.6 4 .6-2.9 2.8.7 4L8 11.3 4.4 13.2l.7-4-2.9-2.8 4-.6L8 2.2z"></path></svg>`,
  refresh: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.4-3.5L13.5 6"></path><path d="M13.5 3v3h-3"></path></svg>`,
  arrowLeft: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5L5.5 8L10 12.5"></path><path d="M6 8h7"></path></svg>`,
  check: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5L6.5 11.5L12.5 4.5"></path></svg>`,
  cross: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"></path></svg>`,
  circle: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="8" cy="8" r="4.8"></circle></svg>`,
  chev: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4l4 4-4 4"></path></svg>`,
  alert: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2L14 13H2L8 2.2Z"></path><path d="M8 6.5v3M8 11.2h.01"></path></svg>`,
};

function isStageRunning(stage: RunStage | undefined): boolean {
  return Boolean(stage) && !TERMINAL_OR_PAUSED_STAGES.has(stage!);
}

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

function formatElapsedMs(ms: number): string {
  return formatElapsedDuration(ms);
}

function computeAgentElapsedMs(node: HarnessAgentNode, isRunning: boolean): number | null {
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

function formatAgentDuration(node: HarnessAgentNode): string {
  const elapsed = computeAgentElapsedMs(node, node.status === "running");
  return elapsed !== null ? formatElapsedMs(elapsed) : "";
}

function computeRunElapsedMs(run: RunState, running: boolean): number {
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

function formatShortTokens(tokens: number): string {
  return formatCompactTokens(tokens);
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

function nodeStatusClass(status: HarnessAgentNode["status"]): string {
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

interface GraphEdge {
  from: string;
  to: string;
  type: "directive" | "result" | "flow" | "error" | "pending";
  lane?: "left" | "right" | "left-in" | "right-in";
  label?: string;
  anim?: boolean;
}

export type NodeIssueKind = "error" | "finding";

export function getNodeErrorInfo(
  run: RunState,
  node: HarnessAgentNode
): { errorCount: number; errorDetails: string[]; isRecovered: boolean; issueKind: NodeIssueKind } {
  const details: string[] = [];
  const pushUnique = (raw?: string) => {
    const clean = String(raw || "").trim();
    if (!clean) return;
    if (!details.includes(clean)) details.push(clean);
  };

  const isVerifyNode = node.id === "verify" || node.role === "tester";
  const isCheckRole =
    isVerifyNode ||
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
        /file does not exist|invalid line range|invalid arguments:/i.test(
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
      if (
        transientToolTextKeys.has(actClean) ||
        transientToolTextKeys.has(actPrefix) ||
        (toolsList.length > 0 &&
          (actClean.startsWith("read_file: ") ||
            /\((?:file does not exist|invalid line range|invalid arguments:)/i.test(actClean)) &&
          !remainingToolErrors.some((tl) => actClean.startsWith(`${tl.name}${tl.target ? `: ${tl.target}` : ""}`.slice(0, 140))))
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

function buildDynamicEdges(run: RunState, tiers: HarnessAgentNode[][], locale: UiLocale): GraphEdge[] {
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

export function buildRunReportSummary(run: RunState, locale: UiLocale = "en"): RunFinalReport {
  return run.finalReport ?? buildRunFinalReport(run, locale);
}

export function formatInlineReportMarkdown(run: RunState, locale: UiLocale = "en"): string {
  return formatRunReportMarkdown(run, buildRunReportSummary(run, locale), locale);
}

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

function copyTextWithFallback(
  text: string,
  onSuccess: () => void
): void {
  const fallbackCopy = (value: string) => {
    const ta = document.createElement("textarea");
    ta.value = value;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      onSuccess();
    } finally {
      ta.remove();
    }
  };
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    navigator.clipboard.writeText(text).then(onSuccess).catch(() => fallbackCopy(text));
  } else {
    fallbackCopy(text);
  }
}

export function createHarnessPanelController(deps: HarnessInlineDeps) {
  const topBadge = document.getElementById("harnessStatusDot");
  const dockSlot = document.getElementById("harnessDockSlot");
  let latest: OrchestratorDashboardSnapshot | null = null;
  let cardEl: HTMLElement | null = null;
  let subView: "graph" | "report" | "console" = "graph";
  let consoleFilter = "ALL";
  let promptOpen = false;
  let selectedNodeId: string | null = null;
  let inspTab: "io" | "errors" | "tools" = "io";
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
  let noticeLevel: "info" | "warn" | "error" = "info";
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

  function toLocalDateKey(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function getFilteredRecentRuns(runs: OrchestratorDashboardSnapshot["recentRuns"]) {
    const q = historySearch.trim().toLowerCase();
    const sorted = [...runs].sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
    return sorted.filter((r) => {
      if (historyDate && toLocalDateKey(r.updatedAt) !== historyDate) {
        return false;
      }
      if (q) {
        const hay = `${r.originalRequest || ""} ${r.runId || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function buildRecentRowsHtml(locale: UiLocale): string {
    const allRuns = latest?.recentRuns || [];
    if (allRuns.length === 0) {
      return `<div class="h-flat-empty">${escapeHtml(t(locale, "harnessNoActiveRun"))}</div>`;
    }
    const filtered = getFilteredRecentRuns(allRuns);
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

  function showNotice(message: string, level: "info" | "warn" | "error" = "info"): void {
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

  function formatStageBadge(stage: RunStage, locale: UiLocale): { label: string; cls: string } {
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

  function formatShortDate(iso: string, locale: UiLocale): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const tag = locale === "vi" ? "vi-VN" : locale === "ja" ? "ja-JP" : "en-US";
    return d.toLocaleString(tag, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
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
          elapsedEl.textContent = `${formatElapsedMs(computeRunElapsedMs(activeRun, true))} · ${formatShortTokens(activeRun.usage.totalTokens)}`;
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

    const stRect = stage.getBoundingClientRect();
    const W = stRect.width;
    const H = stRect.height;
    if (W <= 0 || H <= 0) return;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

    const safeCssEscape = (value: string): string =>
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(value)
        : value.replace(/["\\]/g, "\\$&");

    const rectOf = (id: string) => {
      const el = stage.querySelector<HTMLElement>(`[data-h-node="${safeCssEscape(id)}"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        l: r.left - stRect.left,
        r: r.right - stRect.left,
        t: r.top - stRect.top,
        b: r.bottom - stRect.top,
        cx: r.left - stRect.left + r.width / 2,
        cy: r.top - stRect.top + r.height / 2,
      };
    };

    const COLORS: Record<GraphEdge["type"], string> = {
      directive: "#4da3ff",
      result: "#6ec890",
      flow: "#6ec890",
      error: "#f07864",
      pending: "#71717d",
    };

    let defs = `<defs>`;
    (Object.entries(COLORS) as Array<[GraphEdge["type"], string]>).forEach(([k, col]) => {
      defs += `<marker id="h-arr-${k}" viewBox="0 0 8 8" refX="6.5" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse"><path d="M1 1.2L7 4L1 6.8z" fill="${col}"></path></marker>`;
    });
    defs += `</defs>`;

    let out = defs;
    const laneOffsetLeft = new Map<string, number>();
    const laneOffsetRight = new Map<string, number>();
    const placedLabels: Array<{ l: number; r: number; t: number; b: number }> = [];
    const seenGroupLabels = new Set<string>();

    const allObstacles: Array<{ l: number; r: number; t: number; b: number }> = [];
    stage.querySelectorAll<HTMLElement>("[data-h-node], .h-tier-label").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      allObstacles.push({
        l: r.left - stRect.left - 3,
        r: r.right - stRect.left + 3,
        t: r.top - stRect.top - 2,
        b: r.bottom - stRect.top + 2,
      });
    });

    const overlaps = (
      a: { l: number; r: number; t: number; b: number },
      b: { l: number; r: number; t: number; b: number }
    ) => !(a.r < b.l || a.l > b.r || a.b < b.t || a.t > b.b);

    const isClearRect = (rect: { l: number; r: number; t: number; b: number }) => {
      if (rect.l < 1 || rect.r > W - 1 || rect.t < 0 || rect.b > H) return false;
      for (const obs of allObstacles) {
        if (overlaps(rect, obs)) return false;
      }
      for (const placed of placedLabels) {
        if (overlaps(rect, placed)) return false;
      }
      return true;
    };

    const getTierRowBounds = (id: string) => {
      const el = stage.querySelector<HTMLElement>(`[data-h-node="${safeCssEscape(id)}"]`);
      const group = el?.closest<HTMLElement>(".h-tier-group");
      const labelEl = group?.querySelector<HTMLElement>(".h-tier-label");
      const rowEl = group?.querySelector<HTMLElement>(".h-tier-row");
      const labelRect = labelEl?.getBoundingClientRect();
      const rowRect = rowEl?.getBoundingClientRect();
      return {
        labelTop: labelRect ? labelRect.top - stRect.top : null,
        rowTop: rowRect ? rowRect.top - stRect.top : null,
      };
    };

    const tryPlaceLabel = (
      cx: number,
      cy: number,
      text: string,
      col: string,
      candidates?: Array<{ x: number; y: number }>
    ) => {
      const padW = Math.max(36, text.length * 6.2 + 12);
      const h = 15;
      const tries = candidates || [{ x: cx, y: cy }];
      for (const pt of tries) {
        const rect = {
          l: pt.x - padW / 2,
          r: pt.x + padW / 2,
          t: pt.y - h / 2,
          b: pt.y + h / 2,
        };
        if (isClearRect(rect)) {
          placedLabels.push(rect);
          out += `<rect x="${rect.l}" y="${rect.t}" width="${padW}" height="${h}" rx="3" fill="var(--vscode-editor-background, #141416)" stroke="${col}" stroke-width="0.9"></rect>`;
          out += `<text x="${pt.x}" y="${pt.y + 3.5}" text-anchor="middle" fill="${col}" font-size="10" font-family="var(--ag-mono, monospace)" font-weight="600">${escapeHtml(text)}</text>`;
          return true;
        }
      }
      return false;
    };

    // Track horizontal fan-out/fan-in offsets per target node so multiple edges never overlap
    const dirTargetOffsets = new Map<string, number>();
    const flowColEl = stage.querySelector<HTMLElement>(".h-flow-col");
    const flowColRect = flowColEl?.getBoundingClientRect();
    const flowColLeft = flowColRect ? flowColRect.left - stRect.left : null;
    const leadNodeRect = rectOf(LEAD_NODE_ID);
    const hasSideBySideLead = Boolean(
      leadNodeRect && flowColLeft !== null && flowColLeft > leadNodeRect.r + 12
    );
    const spineGutterX =
      hasSideBySideLead && leadNodeRect && flowColLeft !== null
        ? (leadNodeRect.r + flowColLeft) / 2
        : null;

    lastRenderedEdges.forEach((e) => {
      const a = rectOf(e.from);
      const b = rectOf(e.to);
      if (!a || !b) return;

      const col = COLORS[e.type];
      const isRelated = !selectedNodeId || e.from === selectedNodeId || e.to === selectedNodeId;
      const cls = isRelated ? "h-edge-group is-hi" : "h-edge-group is-dim";
      let d = "";
      let lx = 0;
      let ly = 0;
      let labelCandidates: Array<{ x: number; y: number }> | undefined;
      let labelDedupKey: string | null = null;

      if (hasSideBySideLead && spineGutterX !== null && (e.from === LEAD_NODE_ID || e.to === LEAD_NODE_ID)) {
        const isFromLead = e.from === LEAD_NODE_ID;
        const workerRect = isFromLead ? b : a;
        const workerId = isFromLead ? e.to : e.from;
        const workerEl = stage.querySelector<HTMLElement>(`[data-h-node="${safeCssEscape(workerId)}"]`);
        const rowEl = workerEl?.closest(".h-tier-row");
        let isLeftmostInRow = true;
        if (rowEl && workerEl) {
          for (const sib of Array.from(rowEl.querySelectorAll<HTMLElement>("[data-h-node]"))) {
            if (sib === workerEl) continue;
            const sibRect = sib.getBoundingClientRect();
            const sameVisualRow = Math.abs(sibRect.top - (workerRect.t + stRect.top)) < 16;
            if (sameVisualRow && sibRect.left < workerRect.l + stRect.left - 4) {
              isLeftmostInRow = false;
              break;
            }
          }
        }
        const { labelTop } = getTierRowBounds(workerId);
        const slotKey = `${workerId}:${isFromLead ? "in" : "out"}`;
        const idx = (isFromLead ? laneOffsetLeft : laneOffsetRight).size;
        (isFromLead ? laneOffsetLeft : laneOffsetRight).set(slotKey, idx);
        const xBus = isFromLead
          ? Math.max((leadNodeRect?.r ?? 0) + 6, spineGutterX - 4 - (idx % 2) * 3)
          : Math.min((flowColLeft ?? W) - 6, spineGutterX + 4 + (idx % 2) * 3);
        const leadY = a.cy + (isFromLead ? -8 : 8) + ((idx % 3) - 1) * 4;
        const padW = e.label ? Math.max(36, e.label.length * 6.2 + 12) : 40;

        if (isFromLead) {
          if (isLeftmostInRow) {
            const targetY = workerRect.cy - 6;
            d = `M ${a.r} ${leadY} L ${xBus} ${leadY} L ${xBus} ${targetY} L ${workerRect.l - 2} ${targetY}`;
            lx = workerRect.l - padW / 2 - 4;
            ly = targetY - 9;
            labelCandidates = [
              { x: xBus, y: targetY - 11 },
              { x: xBus, y: leadY - 11 },
            ];
          } else {
            const turnY = Math.max(12, (labelTop ?? workerRect.t) - 16);
            const slotIdx = dirTargetOffsets.get(workerId) ?? 0;
            dirTargetOffsets.set(workerId, slotIdx + 1);
            const targetX = workerRect.cx - 12 + slotIdx * 5;
            d = `M ${a.r} ${leadY} L ${xBus} ${leadY} L ${xBus} ${turnY} L ${targetX} ${turnY} L ${targetX} ${workerRect.t - 2}`;
            lx = (xBus + targetX) / 2;
            ly = turnY - 9;
            labelDedupKey = `dir:side:${Math.round(turnY / 16)}:${e.label || ""}`;
            labelCandidates = [
              { x: targetX, y: turnY - 10 },
              { x: xBus, y: turnY - 10 },
            ];
          }
        } else {
          if (isLeftmostInRow) {
            const exitY = workerRect.cy + 6;
            const bLeadY = b.cy + 8 + ((idx % 3) - 1) * 4;
            d = `M ${workerRect.l} ${exitY} L ${xBus} ${exitY} L ${xBus} ${bLeadY} L ${b.r + 2} ${bLeadY}`;
            lx = xBus;
            ly = exitY - 10;
            labelCandidates = [
              { x: xBus, y: exitY - 11 },
              { x: xBus, y: exitY + 11 },
            ];
          } else {
            const turnY = Math.max(12, (labelTop ?? workerRect.t) - 10);
            const bLeadY = b.cy + 8 + ((idx % 3) - 1) * 4;
            d = `M ${workerRect.cx + 12} ${workerRect.t} L ${workerRect.cx + 12} ${turnY} L ${xBus} ${turnY} L ${xBus} ${bLeadY} L ${b.r + 2} ${bLeadY}`;
            lx = (xBus + workerRect.cx) / 2;
            ly = turnY - 9;
            labelDedupKey = `res:side:${Math.round(turnY / 16)}:${e.label || ""}`;
            labelCandidates = [
              { x: workerRect.cx, y: turnY - 10 },
              { x: xBus, y: turnY - 10 },
            ];
          }
        }
      } else if (e.lane === "left") {
        const idx = laneOffsetLeft.size;
        laneOffsetLeft.set(`${e.from}->${e.to}`, idx);
        const xBus = Math.max(5, 7 + (idx % 2) * 3);
        const { labelTop } = getTierRowBounds(e.from);
        const exitY = a.cy;
        d = `M ${a.l} ${exitY} L ${xBus} ${exitY} L ${xBus} ${b.cy} L ${b.l - 2} ${b.cy}`;
        const padW = e.label ? Math.max(36, e.label.length * 6.2 + 12) : 40;
        lx = xBus + padW / 2 + 5;
        ly = exitY - 10;
        labelCandidates = [
          { x: lx, y: exitY - 10 },
          { x: lx, y: exitY + 10 },
          ...(labelTop !== null ? [{ x: lx, y: labelTop - 9 }] : []),
        ];
      } else if (e.lane === "right") {
        const idx = laneOffsetRight.size;
        laneOffsetRight.set(`${e.from}->${e.to}`, idx);
        const xBus = Math.min(W - 5, W - 7 - (idx % 2) * 3);
        const { labelTop } = getTierRowBounds(e.from);
        const exitY = a.cy;
        d = `M ${a.r} ${exitY} L ${xBus} ${exitY} L ${xBus} ${b.cy} L ${b.r + 2} ${b.cy}`;
        const padW = e.label ? Math.max(36, e.label.length * 6.2 + 12) : 40;
        lx = xBus - padW / 2 - 5;
        ly = exitY - 10;
        labelCandidates = [
          { x: lx, y: exitY - 10 },
          { x: lx, y: exitY + 10 },
          ...(labelTop !== null ? [{ x: lx, y: labelTop - 9 }] : []),
        ];
      } else if (e.lane === "left-in" || e.lane === "right-in") {
        // Route strictly in the side gutter and across the empty gap ABOVE the target tier label,
        // then drop vertically into the target card top edge so sibling cards are NEVER crossed.
        const isLeft = e.lane === "left-in";
        const xBus = isLeft ? 15 : W - 15;
        const startX = isLeft ? a.l + 10 : a.r - 10;
        const { labelTop, rowTop } = getTierRowBounds(e.to);
        const safeAnchorTop = Math.min(labelTop ?? b.t, rowTop ?? b.t, b.t);
        const turnY = Math.max(a.b + 8, safeAnchorTop - 24);
        const slotIdx = dirTargetOffsets.get(e.to) ?? 0;
        dirTargetOffsets.set(e.to, slotIdx + 1);
        const targetX = b.cx + (isLeft ? -18 : 18) + slotIdx * 5;
        d = `M ${startX} ${a.b} L ${startX} ${a.b + 7} L ${xBus} ${a.b + 7} L ${xBus} ${turnY} L ${targetX} ${turnY} L ${targetX} ${b.t - 2}`;
        const padW = e.label ? Math.max(36, e.label.length * 6.2 + 12) : 44;
        lx = isLeft ? xBus + padW / 2 + 6 : xBus - padW / 2 - 6;
        ly = turnY - 9;
        labelDedupKey = `dir:${e.lane}:${Math.round(turnY / 16)}:${e.label || ""}`;
        labelCandidates = [
          { x: lx, y: turnY },
          { x: isLeft ? b.l + padW / 2 : b.r - padW / 2, y: turnY },
        ];
      } else if (Math.abs(a.cy - b.cy) < 12) {
        if (a.cx < b.cx) {
          d = `M ${a.r} ${a.cy} L ${b.l - 2} ${b.cy}`;
          lx = (a.r + b.l) / 2;
        } else {
          d = `M ${a.l} ${a.cy} L ${b.r + 2} ${b.cy}`;
          lx = (a.l + b.r) / 2;
        }
        ly = a.cy - 10;
      } else {
        // Place the horizontal fan-out/fan-in bus cleanly ABOVE the target tier label (never across it).
        // For multi-tier skip edges (e.g. T1 -> T5), hug the gap just above the target tier so the
        // horizontal bend never cuts across an intermediate row.
        const { labelTop } = getTierRowBounds(e.to);
        const gapTop = a.b + 10;
        const gapBottom = labelTop !== null ? labelTop - 6 : b.t - 8;
        const isMultiTier = b.t - a.b > 110;
        const busY =
          gapBottom > gapTop
            ? isMultiTier
              ? Math.max(gapTop, gapBottom - 6)
              : (gapTop + gapBottom) / 2
            : labelTop !== null
            ? Math.max(a.b + 4, labelTop - 6)
            : (a.b + b.t) / 2;
        d = `M ${a.cx} ${a.b} L ${a.cx} ${busY} L ${b.cx} ${busY} L ${b.cx} ${b.t - 2}`;
        lx = (a.cx + b.cx) / 2;
        ly = busY;
        labelDedupKey = `flow:${e.to}:${e.type}:${e.label || ""}`;
        labelCandidates = [
          { x: lx, y: busY },
          { x: b.cx, y: busY },
          { x: a.cx, y: busY },
        ];
      }

      const dashed = e.type === "pending" || e.type === "error";
      const sw = e.type === "directive" || e.type === "error" ? 1.5 : 1.25;
      out += `<g class="${cls}">`;
      out += `<path d="${d}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linejoin="round"${dashed ? ' stroke-dasharray="4 3"' : ""}${e.anim ? ' class="h-edge-anim"' : ""} marker-end="url(#h-arr-${e.type})"></path>`;
      const isBusLane =
        e.lane === "left" ||
        e.lane === "right" ||
        e.lane === "left-in" ||
        e.lane === "right-in";
      const allowLabel =
        Boolean(e.label) &&
        (!isBusLane || W >= 340) &&
        (isRelated || e.type === "directive" || e.type === "error" || e.type === "pending") &&
        (!labelDedupKey || !seenGroupLabels.has(labelDedupKey));
      if (allowLabel && e.label) {
        const placed = tryPlaceLabel(lx, ly, e.label, col, labelCandidates);
        if (placed && labelDedupKey) {
          seenGroupLabels.add(labelDedupKey);
        }
      }
      out += `</g>`;
    });

    svg.innerHTML = out;
  }

  function attachResizeObserver(): void {
    if (resizeObs) {
      resizeObs.disconnect();
      resizeObs = null;
    }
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

  function buildPipelineStripHtml(run: RunState, locale: UiLocale): string {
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

  function buildLeadNodeHtml(run: RunState, locale: UiLocale, running: boolean): string {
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
    const durLabel = formatElapsedMs(computeRunElapsedMs(run, running));
    const durText = `${durLabel} · ${formatShortTokens(run.usage.totalTokens)}`;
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

  function buildAgentNodeHtml(run: RunState, node: HarnessAgentNode, locale: UiLocale): string {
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

  function buildInspectorHtml(run: RunState, locale: UiLocale, running: boolean): string {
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
          `${formatShortTokens(run.usage.totalTokens)} tok`,
        ]
      : [
          selAgent.pid ? `PID ${selAgent.pid}` : "",
          shortModel,
          selAgent.tokens > 0 ? `${formatShortTokens(selAgent.tokens)} tok` : "",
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
    let activeTab: "io" | "errors" | "tools" = inspUserPickedTab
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
            const label = `${tl.name}${tl.target ? `: ${tl.target}` : ""}${tl.durationSec !== undefined ? ` (${tl.durationSec}s)` : ""}${tl.errorMessage ? ` — ${tl.errorMessage}` : ""}`;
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
            <button type="button" class="h-chip-link" data-h-open-file="debug.md" data-h-run-id="${escapeHtml(run.runId)}">debug</button>
            ${touchedBadgeHtml}
          </div>
        </div>
        ${inspBodyCollapsed ? "" : `<div class="h-insp-body">${tabBodyHtml}</div>`}
      </div>`;
  }

  function formatTaskStatusLabel(status: string, locale: UiLocale): string {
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

  function buildReportViewHtml(run: RunState, locale: UiLocale, running: boolean): string {
    const rep = buildRunReportSummary(run, locale);
    const durLabel = formatElapsedMs(computeRunElapsedMs(run, running));
    const copyLabel = locale === "ja" ? "コピー" : "Copy";
    const openFileBtnLabel = locale === "vi" ? "Mở file" : locale === "ja" ? "開く" : "Open file";
    const statusLabel =
      rep.outcome === "completed"
        ? locale === "vi" ? "Hoàn thành" : locale === "ja" ? "完了" : "Completed"
        : rep.outcome === "failed"
        ? locale === "vi" ? "Thất bại" : locale === "ja" ? "失敗" : "Failed"
        : rep.outcome === "stopped"
        ? locale === "vi" ? "Đã dừng" : locale === "ja" ? "停止" : "Stopped"
        : rep.outcome === "waiting_user"
        ? locale === "vi" ? "Chờ xác nhận" : locale === "ja" ? "確認待ち" : "Waiting"
        : locale === "vi" ? "Tạm dừng" : locale === "ja" ? "一時停止" : "Paused";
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
    const secRequest = locale === "vi" ? "Yêu cầu & Đính kèm" : locale === "ja" ? "依頼・添付" : "Request & Attachments";
    const reportAttHtml = buildRunAttachmentsHtml(run, locale, false);
    const secExcerpt = locale === "vi" ? "Nội dung báo cáo chi tiết" : locale === "ja" ? "成果物レポート抜粋" : "Detailed Deliverable Preview";
    const secWork = locale === "vi" ? "Công việc đã thực hiện" : locale === "ja" ? "実施内容" : "Work Completed";
    const secFiles = locale === "vi" ? "File đã thay đổi" : locale === "ja" ? "変更ファイル" : "Changed Files";
    const secVerify = locale === "vi" ? "Kết quả kiểm chứng" : locale === "ja" ? "検証結果" : "Verification";
    const secScope = locale === "vi" ? "Phạm vi & Yêu cầu đã phân tích" : locale === "ja" ? "分析された範囲と目標" : "Analyzed Scope & Goals";
    const secNotes = locale === "vi" ? "Lưu ý / Rủi ro / Vấn đề" : locale === "ja" ? "リスク・課題・メモ" : "Risks, Issues & Notes";

    const renderClickableFileChips = (files: string[]) =>
      files
        .map(
          (f) =>
            `<button type="button" class="h-report-file is-link" data-h-open-ws-file="${escapeHtml(f)}" title="${escapeHtml(f)}">${escapeHtml(f)}</button>`
        )
        .join("");

    return `
      <div class="h-report-wrap">
        <div class="h-report-head">
          <span class="h-report-pill is-${escapeHtml(rep.outcome)}">${escapeHtml(statusLabel)}</span>
          <span class="h-report-meta">${escapeHtml(`${durLabel} · ${formatShortTokens(run.usage.totalTokens)} tok`)}</span>
          ${rep.triageLabel ? `<span class="h-report-kind" title="${escapeHtml(rep.triageLabel)}">${escapeHtml(rep.triageLabel)}</span>` : ""}
          <div class="h-insp-btns">
            <button type="button" class="h-insp-btn" data-h-copy-report>${escapeHtml(copyLabel)}</button>
            ${rep.markdownPath ? `<button type="button" class="h-insp-btn" data-h-open-file="report.md" data-h-run-id="${escapeHtml(run.runId)}">report.md</button>` : ""}
            <button type="button" class="h-insp-btn" data-h-open-file="debug.md" data-h-run-id="${escapeHtml(run.runId)}" title="${escapeHtml(locale === "vi" ? "Mở file log debug tổng hợp (debug.md)" : locale === "ja" ? "デバッグログ (debug.md) を開く" : "Open single-file debug log (debug.md)")}">debug.md</button>
          </div>
        </div>
        <div class="h-report-body">
          <div class="h-report-callout is-${escapeHtml(rep.outcome)}">
            <div class="h-report-sec-title">${escapeHtml(secConclusion)}</div>
            <div class="h-report-headline">${escapeHtml(rep.headline)}</div>
            ${rep.executiveSummary ? `<div class="h-report-text">${escapeHtml(rep.executiveSummary)}</div>` : ""}
            ${rep.intentCheck ? `<div class="h-report-sub">${escapeHtml(`Intent: ${rep.intentCheck}`)}</div>` : ""}
          </div>
          ${
            run.originalRequest || reportAttHtml
              ? `<section class="h-report-sec">
                  <div class="h-report-sec-title">${escapeHtml(secRequest)}</div>
                  ${run.originalRequest ? `<div class="h-report-text">${escapeHtml(run.originalRequest)}</div>` : ""}
                  ${reportAttHtml}
                </section>`
              : ""
          }
          ${
            rep.deliverableExcerpt?.preview
              ? `<section class="h-report-sec">
                  <div class="h-report-sec-head">
                    <span class="h-report-sec-title">${escapeHtml(secExcerpt)} · ${escapeHtml(rep.deliverableExcerpt.file)}</span>
                    <button type="button" class="h-insp-btn" data-h-open-ws-file="${escapeHtml(rep.deliverableExcerpt.file)}">${escapeHtml(openFileBtnLabel)}</button>
                  </div>
                  <div class="h-report-excerpt">${escapeHtml(rep.deliverableExcerpt.preview)}</div>
                </section>`
              : ""
          }
          <section class="h-report-sec">
            <div class="h-report-sec-title">${escapeHtml(`${secWork} (${rep.workDone.length})`)}</div>
            ${
              rep.workDone.length === 0
                ? `<div class="h-insp-empty">${escapeHtml(locale === "vi" ? "Không có tác vụ code nào được tạo." : locale === "ja" ? "コードタスクはありません。" : "No code tasks were scheduled.")}</div>`
                : `<div class="h-report-tasks">${rep.workDone
                    .map(
                      (w) => `<div class="h-report-task st-${escapeHtml(nodeStatusClass(w.status === "completed" ? "completed" : w.status === "failed" || w.status === "blocked" ? "failed" : w.status === "running" ? "running" : "pending"))}">
                        <div class="h-report-task-head">
                          <span class="h-node-tag">${escapeHtml(w.taskId)}</span>
                          <span class="h-report-task-title">${escapeHtml(w.title)}</span>
                          <span class="h-report-task-st">${escapeHtml(formatTaskStatusLabel(w.status, locale))}</span>
                        </div>
                        ${w.summary ? `<div class="h-report-text">${escapeHtml(w.summary)}</div>` : ""}
                        ${w.error ? `<div class="h-report-err">${escapeHtml(w.error)}</div>` : ""}
                        ${w.changedFiles.length > 0 ? `<div class="h-report-files">${renderClickableFileChips(w.changedFiles)}</div>` : ""}
                      </div>`
                    )
                    .join("")}</div>`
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
          <section class="h-report-sec">
            <div class="h-report-sec-title">${escapeHtml(`${secVerify} (${rep.verification.passed}/${rep.verification.total})`)}</div>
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
          </section>
          ${
            rep.rootCauseOrAnalysis || (rep.scopeGoals && rep.scopeGoals.length > 0)
              ? `<details class="h-report-sec h-report-scope-details">
                  <summary class="h-report-sec-title h-report-sec-summary">${escapeHtml(secScope)}</summary>
                  <div class="h-report-scope-body">
                    ${rep.rootCauseOrAnalysis ? `<div class="h-report-sub">${escapeHtml(rep.rootCauseOrAnalysis)}</div>` : ""}
                    ${
                      rep.scopeGoals && rep.scopeGoals.length > 0
                        ? `<div class="h-report-notes">${rep.scopeGoals.map((g) => `<div class="h-report-sub">• ${escapeHtml(g)}</div>`).join("")}</div>`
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
                  <div class="h-report-notes">${rep.issuesAndNotes.map((n) => `<div class="h-report-note">• ${escapeHtml(n)}</div>`).join("")}</div>
                </section>`
              : ""
          }
        </div>
      </div>`;
  }

  function buildConsoleHtml(run: RunState, locale: UiLocale): string {
    const agents = run.agents || [];
    const filters: Array<{ key: string; label: string; isLead?: boolean }> = [
      { key: "ALL", label: t(locale, "harnessAllFilter") },
      { key: "LEAD", label: t(locale, "harnessCoordLabel"), isLead: true },
      ...agents.map((a) => ({
        key: a.id,
        label: a.pid ? `${a.id} (${a.pid})` : a.id,
      })),
    ];

    type LogRow = { ts: string; key: string; src: string; srcCls: string; msg: string; toneCls: string };
    const rows: LogRow[] = [];

    for (const ev of run.timeline || []) {
      rows.push({
        ts: ev.ts,
        key: "LEAD",
        src: `[${t(locale, "harnessCoordLabel")}]`,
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
        src: `[${isLeadAct ? t(locale, "harnessCoordLabel") : act.taskId}]`,
        srcCls: isLeadAct ? "src-lead" : act.status === "error" ? "src-err" : act.status === "done" ? "src-res" : "src-w",
        msg: act.summary,
        toneCls: act.status === "error" ? "is-err" : act.status === "done" ? "is-ok" : "",
      });
    }

    rows.sort((a, b) => a.ts.localeCompare(b.ts));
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
      if (resizeObs) {
        resizeObs.disconnect();
        resizeObs = null;
      }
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

    // Dock slot (stop-rollback & escalations)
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
      } else {
        dockSlot.classList.add("hidden");
        dockSlot.innerHTML = "";
      }
    }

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

    const doneTasks = run ? run.tasks.filter((tk) => tk.status === "completed").length : 0;
    const progressPrefix =
      run && run.tasks.length > 0
        ? locale === "vi"
          ? `Đã xong ${doneTasks}/${run.tasks.length} việc · `
          : locale === "ja"
          ? `${doneTasks}/${run.tasks.length} タスク完了 · `
          : `${doneTasks}/${run.tasks.length} task(s) done · `
        : "";
    const errReason =
      canContinue && run
        ? `${progressPrefix}${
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
              : "Paused due to an error. Click Resume to retry.")
          }`
        : "";

    // Group agents into wave tiers dynamically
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

    lastRenderedEdges = run ? buildDynamicEdges(run, tiers, locale) : [];

    const reqLabel = locale === "vi" ? "Yêu cầu" : locale === "ja" ? "依頼" : "Request";
    const noticeHtml = noticeText
      ? `<div class="h-inline-notice lv-${escapeHtml(noticeLevel)}"><span>${escapeHtml(noticeText)}</span><button type="button" class="h-notice-close" data-h-dismiss-notice title="${escapeHtml(t(locale, "closeTitle"))}">×</button></div>`
      : "";
    const recentTitle = t(locale, "harnessRecentRunsTitle");
    const hasFilter = Boolean(historySearch.trim() || historyDate);
    const totalRuns = latest?.recentRuns.length ?? 0;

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
      lastRunIdRendered = null;
      selectedNodeId = null;
      // Reuse persistent filter bar DOM so typing in search/date inputs never loses focus
      let idleWrap = host.querySelector<HTMLElement>("[data-h-idle-shell]");
      if (!idleWrap) {
        host.innerHTML = `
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
        idleWrap = host.querySelector<HTMLElement>("[data-h-idle-shell]");
        const searchEl = host.querySelector<HTMLInputElement>("[data-h-hist-search]");
        const dateEl = host.querySelector<HTMLInputElement>("[data-h-hist-date]");
        const clearEl = host.querySelector<HTMLButtonElement>("[data-h-hist-clear]");
        const syncIdleList = () => {
          const listEl = host.querySelector<HTMLElement>("[data-h-recent-list]");
          const curLocale = deps.getLocale();
          if (listEl) {
            listEl.innerHTML = buildRecentRowsHtml(curLocale);
            bindRecentListEvents(listEl);
          }
          clearEl?.classList.toggle("hidden", !(historySearch.trim() || historyDate));
          const cntEl = host.querySelector<HTMLElement>("[data-h-recent-count]");
          if (cntEl) {
            const matched = getFilteredRecentRuns(latest?.recentRuns || []).length;
            cntEl.textContent = String(matched);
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
        noticeSlot.querySelector<HTMLButtonElement>("[data-h-dismiss-notice]")?.addEventListener("click", () => {
          noticeText = "";
          if (noticeTimerId !== null) {
            clearTimeout(noticeTimerId);
            noticeTimerId = null;
          }
          render();
        });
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
      const countEl = host.querySelector<HTMLElement>("[data-h-recent-count]");
      if (countEl) {
        countEl.textContent = String(totalRuns > 0 ? getFilteredRecentRuns(latest?.recentRuns || []).length : 0);
      }
      const listEl = host.querySelector<HTMLElement>("[data-h-recent-list]");
      if (listEl) {
        listEl.innerHTML = buildRecentRowsHtml(locale);
        bindRecentListEvents(listEl);
      }
      if (resizeObs) {
        resizeObs.disconnect();
        resizeObs = null;
      }
      syncElapsedTimer();
      return;
    }

    const bodyHtml = `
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
          canContinue && !(run.stage === "WAITING_USER" && openEscalations.length > 0)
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
                <div class="h-lead-col">${buildLeadNodeHtml(run, locale, running)}</div>
                <div class="h-flow-col">
                  ${tiers
                    .map((row) => {
                      const cls = row.length === 1 ? "is-center" : row.length === 2 ? "is-two" : "is-multi";
                      const rawWaveLbl = row[0]?.waveLabel;
                      const waveLbl =
                        locale === "vi" && rawWaveLbl
                          ? rawWaveLbl.replace(/^Phản biện/i, "Kiểm tra thiết kế")
                          : rawWaveLbl;
                      return `<div class="h-tier-group">${waveLbl ? `<div class="h-tier-label">${escapeHtml(waveLbl)}</div>` : ""}<div class="h-tier-row ${cls}">${row.map((n) => buildAgentNodeHtml(run, n, locale)).join("")}</div></div>`;
                    })
                    .join("")}
                </div>
              </div>
            </div>
          </div>
          ${buildInspectorHtml(run, locale, running)}`
            : subView === "report"
            ? buildReportViewHtml(run, locale, running)
            : buildConsoleHtml(run, locale)
        }
      `;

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

    host.innerHTML = `
      ${noticeHtml}
      ${bodyHtml}
    `;

    // Always apply dynamic inspector height via CSSStyleDeclaration (strict CSP forbids inline style="" attributes)
    const renderedInspBodyEl = host.querySelector<HTMLElement>(".h-insp-body");
    if (renderedInspBodyEl) {
      renderedInspBodyEl.style.height = `${inspBodyHeight}px`;
    }

    // Bind all events (strict CSP, zero inline handlers)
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
      copyTextWithFallback(text, () => {
        const curLocale = deps.getLocale();
        const resetLabel = curLocale === "ja" ? "コピー" : "Copy";
        btn.textContent = curLocale === "vi" ? "Đã copy" : curLocale === "ja" ? "コピー済" : "Copied";
        window.setTimeout(() => {
          if (btn.isConnected) btn.textContent = resetLabel;
        }, 1200);
      });
    });
    host.querySelector<HTMLButtonElement>("[data-h-open-report]")?.addEventListener("click", () => {
      subView = "report";
      render();
    });
    host.querySelector<HTMLButtonElement>("[data-h-copy-report]")?.addEventListener("click", (ev) => {
      const btn = ev.currentTarget as HTMLButtonElement;
      if (!run) return;
      const md = formatInlineReportMarkdown(run, deps.getLocale());
      copyTextWithFallback(md, () => {
        const curLocale = deps.getLocale();
        const resetLabel = curLocale === "ja" ? "コピー" : "Copy";
        btn.textContent = curLocale === "vi" ? "Đã copy" : curLocale === "ja" ? "コピー済" : "Copied";
        window.setTimeout(() => {
          if (btn.isConnected) btn.textContent = resetLabel;
        }, 1200);
      });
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
    host.querySelector<HTMLButtonElement>("[data-h-dismiss-notice]")?.addEventListener("click", () => {
      noticeText = "";
      if (noticeTimerId !== null) {
        clearTimeout(noticeTimerId);
        noticeTimerId = null;
      }
      render();
    });
    host.querySelectorAll<HTMLButtonElement>("[data-h-resume]").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.hResume;
        if (id) deps.post({ type: "orchestratorResumeRun", runId: id });
      })
    );

    if (run && subView === "graph") {
      requestAnimationFrame(() => {
        drawEdges();
        attachResizeObserver();
      });
    } else if (resizeObs) {
      resizeObs.disconnect();
      resizeObs = null;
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
    setSubView: (next: "graph" | "report" | "console") => {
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
