import fs from "node:fs";
import path from "node:path";
import { formatCompactTokens } from "../../shared/formatters.js";
import type { UiLocale } from "../../shared/i18n.js";
import {
  HARNESS_RUN_DIR_NAME,
  readJsonSafe,
  writeJsonAtomic,
} from "../hookManager.js";
import type { GlobalBuildMutex, LeaseManager } from "../leaseManager.js";
import { rollbackTask, type WorkspaceManifest } from "../snapshotManager.js";
import type {
  EscalationItem,
  HarnessActivityEntry,
  HarnessAgentNode,
  HarnessMilestoneEvent,
  QaTestReport,
  RunStage,
  RunState,
  TaskDag,
  TaskRuntimeState,
} from "../types.js";
import type { WorkerRunner } from "../workerRunner.js";
import { TERMINAL_OR_PAUSED_STAGES, type DagSchedulerOptions } from "./schemas.js";

export interface AgentUpsertInfo {
  id: string;
  role: HarnessAgentNode["role"];
  title: string;
  waveIndex: number;
  waveLabel?: string;
  model?: string;
  dependsOn?: string[];
  ownedPaths?: string[];
  directiveSummary?: string;
  status?: HarnessAgentNode["status"];
}

export interface SchedulerContext {
  readonly options: DagSchedulerOptions;
  readonly runner: WorkerRunner;
  readonly leaseManager: LeaseManager;
  readonly buildMutex: GlobalBuildMutex;
  readonly maxRunDurationMs: number;
  readonly maxRunTokens: number;
  readonly activeCheckPids: Set<number>;
  readonly manuallyStoppedTasks: Set<string>;
  readonly siblingCancelledTasks: Set<string>;
  activeState: RunState | null;
  stopRequested: boolean;
  isDriving: boolean;
  lastProgressEmitAt: number;
  activeSegmentStartedAt: number | null;
  sessionBaselineActiveMs: number;
  sessionBaselineTokens: number;
  activeWaveBeforeManifest: { runId: string; manifest: WorkspaceManifest } | null;

  getRunDir(runId: string): string;
  getStatePath(runId: string): string;
  getStopFilePath(runId: string): string;
  getBriefingPath(runId: string): string;
  isStopped(runId: string): boolean;
  isTurboMode(): boolean;
  locale(): UiLocale;
  escCopy(en: string, vi: string, ja: string): string;
  activeRulesBlock(): string;
  languageRuleBlock(): string;
  craftsmanshipRulesBlock(): string;
  saveState(state: RunState): void;
  setStage(state: RunState, stage: RunStage): void;
  appendLedger(runId: string, line: string): void;
  addUsage(
    state: RunState,
    u: { inputTokens: number; outputTokens: number; cachedReadTokens: number; thoughtTokens: number; totalTokens: number },
    model?: string
  ): void;
  handleQuotaExceededNotice(rawError?: string): string;
  writeSharedBriefing(state: RunState): void;
  registerScheduledDag(state: RunState, dag: TaskDag, waves: TaskDag["tasks"][]): void;
  recordMilestone(state: RunState, kind: HarnessMilestoneEvent["kind"], summary: string): void;
  upsertAgent(state: RunState, info: AgentUpsertInfo): HarnessAgentNode;
  recordAgentError(state: RunState, id: string, message: string): void;
  markPriorFailedNodesRecovered(state: RunState, beforeWaveIndex?: number): void;
  finishAgent(
    state: RunState,
    id: string,
    status: HarnessAgentNode["status"],
    tokens?: number,
    currentActivity?: string
  ): void;
  failRunFromTask(
    state: RunState,
    tState: TaskRuntimeState,
    message: string,
    tokens?: number,
    taskStatus?: TaskRuntimeState["status"]
  ): false;
  attachAgentPid(state: RunState, id: string, pid: number): void;
  recordActivity(
    state: RunState,
    taskId: string,
    kind: HarnessActivityEntry["kind"],
    summary: string,
    status?: HarnessActivityEntry["status"],
    forceEmit?: boolean
  ): void;
  createWorkerEventHandler(state: RunState, taskId: string): (ev: Record<string, unknown>) => void;
  formatQaReportSummaryForPrompt(qa?: QaTestReport): string;
  getApprovedEscalationTargets(
    state: RunState,
    taskId: string
  ): { resolvedEscs: EscalationItem[]; paths: string[]; cmds: string[] };
  executeSingleTask(
    state: RunState,
    tState: TaskRuntimeState,
    activeWaveOwnedPaths: string[],
    defaultWorkerModel: string,
    workspaceWide?: boolean,
    initialBeforeManifest?: WorkspaceManifest
  ): Promise<boolean>;
  runAcceptanceChecks(state: RunState, recentlyChangedFiles?: string[]): Promise<void>;
}

export function isSchedulerTurboMode(options: DagSchedulerOptions): boolean {
  return Boolean(
    options.callbacks?.isTurboMode?.() ||
      options.callbacks?.getPermissionPolicy?.().turboNoQuestion
  );
}

export function getActiveElapsedMs(ctx: SchedulerContext, state: RunState): number {
  const base = state.activeElapsedMs ?? 0;
  const delta =
    ctx.activeSegmentStartedAt !== null
      ? Math.max(0, Date.now() - ctx.activeSegmentStartedAt)
      : 0;
  return base + delta;
}

export function flushActiveElapsed(
  ctx: SchedulerContext,
  state: RunState,
  keepRunning: boolean
): void {
  state.activeElapsedMs = getActiveElapsedMs(ctx, state);
  ctx.activeSegmentStartedAt = keepRunning ? Date.now() : null;
  state.activeSegmentStartedAt = ctx.activeSegmentStartedAt ?? undefined;
}

export function flushAgentActiveElapsed(node: HarnessAgentNode, endIso: string): void {
  if (node.status !== "running" || !node.startedAt) return;
  const startMs = Date.parse(node.startedAt);
  const endMs = Date.parse(endIso);
  if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
    node.activeElapsedMs = (node.activeElapsedMs ?? 0) + (endMs - startMs);
  }
}

export function recoverUnflushedActiveElapsed(state: RunState): void {
  if (typeof state.activeSegmentStartedAt === "number") {
    const endMs = Date.parse(state.updatedAt || "");
    if (Number.isFinite(endMs) && endMs > state.activeSegmentStartedAt) {
      state.activeElapsedMs =
        (state.activeElapsedMs ?? 0) + (endMs - state.activeSegmentStartedAt);
    }
    state.activeSegmentStartedAt = undefined;
  }
  const fallbackEndIso = state.updatedAt || new Date().toISOString();
  for (const ag of state.agents || []) {
    if (ag.status === "running") {
      flushAgentActiveElapsed(ag, fallbackEndIso);
      ag.status = "stopped";
      ag.pid = undefined;
      ag.finishedAt = fallbackEndIso;
    }
  }
}

export function recordMilestone(
  state: RunState,
  kind: HarnessMilestoneEvent["kind"],
  summary: string
): void {
  if (!state.timeline) state.timeline = [];
  state.timeline.push({
    ts: new Date().toISOString(),
    kind,
    summary: summary.slice(0, 180),
  });
  if (state.timeline.length > 30) {
    state.timeline.splice(0, state.timeline.length - 30);
  }
}

export function upsertAgent(state: RunState, info: AgentUpsertInfo): HarnessAgentNode {
  if (!state.agents) state.agents = [];
  let node = state.agents.find((a) => a.id === info.id);
  if (!node) {
    node = {
      id: info.id,
      role: info.role,
      title: info.title,
      waveIndex: info.waveIndex,
      waveLabel: info.waveLabel,
      model: info.model,
      status: info.status ?? "running",
      dependsOn: info.dependsOn ?? [],
      ownedPaths: info.ownedPaths ?? [],
      directiveSummary: info.directiveSummary?.slice(0, 180),
      tokens: 0,
      startedAt: (info.status ?? "running") === "running" ? new Date().toISOString() : undefined,
      tools: [],
    };
    state.agents.push(node);
  } else {
    const prevStatus = node.status;
    node.title = info.title;
    if (info.waveLabel) node.waveLabel = info.waveLabel;
    if (info.model) node.model = info.model;
    if (info.status) node.status = info.status;
    if (info.dependsOn) node.dependsOn = info.dependsOn;
    if (info.ownedPaths) node.ownedPaths = info.ownedPaths;
    if (info.directiveSummary) node.directiveSummary = info.directiveSummary.slice(0, 180);
    if (info.status === "running") {
      if (
        prevStatus !== "running" &&
        node.activeElapsedMs === undefined &&
        node.startedAt &&
        node.finishedAt
      ) {
        const prevStart = Date.parse(node.startedAt);
        const prevEnd = Date.parse(node.finishedAt);
        if (Number.isFinite(prevStart) && Number.isFinite(prevEnd) && prevEnd >= prevStart) {
          node.activeElapsedMs = prevEnd - prevStart;
        }
      }
      node.finishedAt = undefined;
      node.pid = undefined;
      node.recovered = false;
      if (prevStatus !== "running") {
        node.errorDetails = undefined;
        node.errorCount = undefined;
      }
      if (prevStatus !== "running" || !node.startedAt) {
        node.startedAt = new Date().toISOString();
      }
    }
  }
  return node;
}

export function recordAgentError(state: RunState, id: string, message: string): void {
  const clean = String(message || "").trim();
  if (!clean) return;
  const node = state.agents?.find((a) => a.id === id);
  if (!node) return;
  node.errorDetails = Array.isArray(node.errorDetails) ? node.errorDetails : [];
  const clipped = clean.slice(0, 600);
  if (!node.errorDetails.includes(clipped)) {
    node.errorDetails.push(clipped);
    if (node.errorDetails.length > 10) {
      node.errorDetails.splice(0, node.errorDetails.length - 10);
    }
  }
  node.errorCount = Math.max(node.errorCount ?? 0, node.errorDetails.length);
}

export function markPriorFailedNodesRecovered(
  state: RunState,
  beforeWaveIndex?: number
): void {
  for (const node of state.agents || []) {
    if (beforeWaveIndex !== undefined && node.waveIndex >= beforeWaveIndex) continue;
    if (node.status === "failed" || node.status === "needs_coordinator") {
      node.recovered = true;
      if (!node.errorCount) {
        node.errorCount = Math.max(1, node.errorDetails?.length ?? 1);
      }
    }
  }
}

export function canAutoContinueState(ctx: SchedulerContext, state: RunState): boolean {
  if (ctx.isStopped(state.runId)) return false;
  const isTurbo = ctx.isTurboMode();
  const maxAuto = isTurbo ? 4 : 2;
  if ((state.autoContinueAttempts ?? 0) >= maxAuto) return false;
  if (state.stage === "FAILED") {
    const err = String(state.lastError || "");
    // Never auto-continue past scope/security/lease/control-plane guard violations
    if (/out-of-scope|ngoài phạm vi|許可範囲外|acquire canonical path lease|khóa phạm vi|パスロック|HARNESS_GUARD/i.test(err)) {
      return false;
    }
    return true;
  }
  if (state.stage === "WAITING_USER") {
    const unresolved = (state.escalations || []).filter((e) => !e.resolved);
    if (unresolved.length === 0) return false;
    // Never auto-continue past hard safety rules or explicit user questions
    if (unresolved.some((e) => e.kind === "rule_violation" || e.kind === "open_questions")) {
      return false;
    }
    if (unresolved.every((e) => e.kind === "max_rounds")) {
      return true;
    }
    // In Turbo mode, also auto-continue review/acceptance revision loops (esc-acc-*)
    if (
      isTurbo &&
      unresolved.every((e) => e.kind === "max_rounds" || e.id.startsWith("esc-acc-"))
    ) {
      return true;
    }
    return false;
  }
  return false;
}

export function finishAgent(
  state: RunState,
  id: string,
  status: HarnessAgentNode["status"],
  tokens?: number,
  currentActivity?: string
): void {
  const node = state.agents?.find((a) => a.id === id);
  if (!node) return;
  const nowIso = new Date().toISOString();
  if (status !== "running") {
    flushAgentActiveElapsed(node, nowIso);
  }
  node.status = status;
  node.finishedAt = nowIso;
  node.pid = undefined;
  if (typeof tokens === "number") {
    node.tokens += tokens;
  }
  if (currentActivity !== undefined) {
    node.currentActivity = currentActivity;
    node.resultSummary = currentActivity.slice(0, 180);
  }
  if (status === "failed" || status === "needs_coordinator") {
    node.recovered = false;
    if (currentActivity) {
      recordAgentError(state, id, currentActivity);
    }
  }
  if (status === "completed") {
    node.recovered = (node.errorCount ?? 0) > 0 ? true : node.recovered;
  }
  const stillRunning = state.agents?.some((a) => a.status === "running");
  if (!stillRunning) {
    state.activeWorker = undefined;
  }
}

export function failRunFromTask(
  ctx: SchedulerContext,
  state: RunState,
  tState: TaskRuntimeState,
  message: string,
  tokens?: number,
  taskStatus: TaskRuntimeState["status"] = "failed"
): false {
  tState.status = taskStatus;
  tState.lastError = message;
  tState.finishedAt = new Date().toISOString();
  finishAgent(state, tState.task.id, "failed", tokens, message);
  if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
    state.lastError = message;
    state.activeWorker = undefined;
    state.phaseDetail = message.slice(0, 140);
    recordMilestone(state, "error", message);
    ctx.appendLedger(state.runId, `Task '${tState.task.id}' failed: ${message}`);
    ctx.setStage(state, "FAILED");
  }
  return false;
}

export function finalizeStoppedOrFailedIfActive(
  ctx: SchedulerContext,
  state: RunState
): void {
  if (TERMINAL_OR_PAUSED_STAGES.has(state.stage)) return;
  const stopped = ctx.isStopped(state.runId);
  const now = new Date().toISOString();
  for (const a of state.agents || []) {
    if (a.status === "running") {
      flushAgentActiveElapsed(a, now);
      a.status = stopped ? "stopped" : "failed";
      a.pid = undefined;
      a.finishedAt = now;
    }
  }
  state.activeWorker = undefined;
  if (!stopped && !state.lastError) {
    const lastFailedTask = [...state.tasks]
      .reverse()
      .find((t) => (t.status === "failed" || t.status === "blocked") && t.lastError);
    const lastFailedAgent = [...(state.agents || [])]
      .reverse()
      .find((a) => a.status === "failed" && a.currentActivity);
    state.lastError =
      lastFailedTask?.lastError ||
      lastFailedAgent?.currentActivity ||
      ctx.escCopy(
        "Run stopped unexpectedly.",
        "Lượt chạy dừng bất thường.",
        "実行が予期せず停止しました。"
      );
  }
  if (state.lastError) {
    state.phaseDetail = state.lastError.slice(0, 140);
  }
  ctx.setStage(state, stopped ? "STOPPED" : "FAILED");
}

export function attachAgentPid(
  ctx: SchedulerContext,
  state: RunState,
  id: string,
  pid: number
): void {
  const node = state.agents?.find((a) => a.id === id);
  if (node) {
    node.pid = pid;
    ctx.options.callbacks?.onProgress?.(state);
  }
}

export function recordActivity(
  ctx: SchedulerContext,
  state: RunState,
  taskId: string,
  kind: HarnessActivityEntry["kind"],
  summary: string,
  status?: HarnessActivityEntry["status"],
  forceEmit: boolean = false
): void {
  if (!state.activityLog) state.activityLog = [];
  const entry: HarnessActivityEntry = {
    ts: new Date().toISOString(),
    taskId,
    kind,
    summary: summary.slice(0, 180),
    status,
  };
  state.activityLog.push(entry);
  if (state.activityLog.length > 180) {
    state.activityLog.splice(0, state.activityLog.length - 180);
  }
  if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
    state.activeWorker = taskId;
  }
  state.phaseDetail = summary.slice(0, 140);
  state.updatedAt = entry.ts;
  ctx.activeState = state;
  const now = Date.now();
  if (forceEmit || now - ctx.lastProgressEmitAt >= 350) {
    ctx.lastProgressEmitAt = now;
    ctx.options.callbacks?.onProgress?.(state);
  }
}

export function createWorkerEventHandler(
  ctx: SchedulerContext,
  state: RunState,
  taskId: string
): (ev: Record<string, unknown>) => void {
  const lastLoggedStep = new Map<string, string>();
  const handlerTag = Date.now().toString(36).slice(-5);
  return (ev: Record<string, unknown>) => {
    if (ctx.isStopped(state.runId)) return;
    const agent = state.agents?.find((a) => a.id === taskId);
    if (ev.event === "init") {
      if (typeof ev.conversation_id === "string" && ev.conversation_id.trim()) {
        ctx.leaseManager.heartbeat(state.runId, taskId, ev.conversation_id.trim());
      }
      if (agent) agent.currentActivity = ctx.escCopy("Connected to CLI", "Đã kết nối CLI", "CLI 接続済");
      recordActivity(ctx, state, taskId, "info", `Started ${taskId}`, "active", true);
      return;
    }
    if (ev.event === "step_update" && ev.step_update && typeof ev.step_update === "object") {
      const su = ev.step_update as Record<string, unknown>;
      const stepType = String(su.step_type ?? "");
      const stepState = String(su.state ?? "");
      const stepIdx = String(su.step_index ?? "");
      if (stepType === "tool") {
        const toolName = String(su.tool_name ?? "tool");
        const toolInfo = (su.tool_info && typeof su.tool_info === "object"
          ? (su.tool_info as Record<string, unknown>)
          : {}) as Record<string, unknown>;
        const params = (toolInfo.parameters && typeof toolInfo.parameters === "object"
          ? (toolInfo.parameters as Record<string, unknown>)
          : {}) as Record<string, unknown>;
        const rawTarget =
          params.Path ?? params.path ?? params.CommandLine ?? params.command ?? params.query ?? "";
        let targetLabel = "";
        if (typeof rawTarget === "string" && rawTarget.trim()) {
          const cleaned = rawTarget.replace(/\\/g, "/");
          const rel = cleaned.toLowerCase().startsWith(ctx.options.workspaceRoot.replace(/\\/g, "/").toLowerCase())
            ? cleaned.slice(ctx.options.workspaceRoot.length).replace(/^\/+/, "")
            : cleaned;
          targetLabel = rel.slice(0, 600);
        }
        const summary = targetLabel ? `${toolName}: ${targetLabel}` : toolName;
        const shortSummary = summary.slice(0, 120);
        const statusKey = `${stepIdx}:${stepState}`;
        if (lastLoggedStep.get(taskId) === statusKey) return;
        lastLoggedStep.set(taskId, statusKey);

        const mappedStatus: "active" | "done" | "error" | null =
          stepState === "ACTIVE" ? "active" : stepState === "DONE" ? "done" : stepState === "ERROR" ? "error" : null;
        if (!mappedStatus) return;

        const errObj =
          toolInfo.error && typeof toolInfo.error === "object"
            ? (toolInfo.error as Record<string, unknown>)
            : null;
        const toolErrMsg =
          mappedStatus === "error" && typeof errObj?.message === "string"
            ? errObj.message.replace(/\s+/g, " ").trim().slice(0, 180)
            : undefined;

        const durSec = typeof su.duration_seconds === "number" ? Math.round(su.duration_seconds * 10) / 10 : undefined;

        if (agent) {
          if (toolName === "run_command" && mappedStatus === "done") {
            agent.executedCommandCount = (agent.executedCommandCount ?? 0) + 1;
          }
          agent.currentActivity = mappedStatus === "active"
            ? shortSummary
            : mappedStatus === "done" && durSec !== undefined
            ? `${shortSummary} (${durSec}s)`
            : shortSummary;
          const toolEntryKey = stepIdx ? `${handlerTag}:${stepIdx}` : `${handlerTag}:${toolName}-${agent.tools.length}`;
          const existing = agent.tools.find(
            (t) =>
              t.key === toolEntryKey ||
              (stepIdx && t.key === stepIdx && t.name === toolName && t.target === (targetLabel || undefined))
          );
          if (existing) {
            existing.status = mappedStatus;
            if (durSec !== undefined) existing.durationSec = durSec;
            if (toolErrMsg) existing.errorMessage = toolErrMsg;
          } else {
            agent.tools.push({
              key: toolEntryKey,
              name: toolName,
              target: targetLabel || undefined,
              status: mappedStatus,
              durationSec: durSec,
              ...(toolErrMsg ? { errorMessage: toolErrMsg } : {}),
            });
            if (agent.tools.length > 20) {
              agent.tools.splice(0, agent.tools.length - 20);
            }
          }
        }

        const nowIso = new Date().toISOString();
        if (!state.activityLog) state.activityLog = [];
        const activePrefix = summary.slice(0, 180);
        let formatted = summary;
        if (durSec !== undefined && mappedStatus === "done") {
          const suffix = ` (${durSec}s)`;
          formatted =
            summary.length + suffix.length <= 180
              ? `${summary}${suffix}`
              : `${summary.slice(0, Math.max(40, 180 - suffix.length))}${suffix}`;
        } else if (mappedStatus === "error" && toolErrMsg) {
          const suffix = ` (${toolErrMsg})`;
          formatted =
            summary.length + suffix.length <= 180
              ? `${summary}${suffix}`
              : `${summary.slice(0, Math.max(40, 180 - suffix.length))}${suffix}`;
        }
        const matchIdx = mappedStatus !== "active"
          ? state.activityLog.findIndex((e) => e.taskId === taskId && e.status === "active" && e.summary === activePrefix)
          : -1;
        if (matchIdx >= 0) {
          state.activityLog[matchIdx] = {
            ts: nowIso,
            taskId,
            kind: mappedStatus === "error" ? "error" : "tool",
            summary: formatted.slice(0, 180),
            status: mappedStatus,
          };
        } else {
          state.activityLog.push({
            ts: nowIso,
            taskId,
            kind: mappedStatus === "error" ? "error" : "tool",
            summary: formatted.slice(0, 180),
            status: mappedStatus,
          });
          if (state.activityLog.length > 180) {
            state.activityLog.splice(0, state.activityLog.length - 180);
          }
        }
        state.activeWorker = taskId;
        state.phaseDetail = formatted.slice(0, 140);
        state.updatedAt = nowIso;
        ctx.activeState = state;
        const now = Date.now();
        if (mappedStatus === "error" || now - ctx.lastProgressEmitAt >= 350) {
          ctx.lastProgressEmitAt = now;
          ctx.options.callbacks?.onProgress?.(state);
        }
      } else if (stepType === "agent_response") {
        const u = su.usage && typeof su.usage === "object" ? (su.usage as Record<string, unknown>) : null;
        if (u) {
          const inTok = typeof u.input_tokens === "number" ? u.input_tokens : 0;
          const cacheTok = typeof u.cache_read_tokens === "number" ? u.cache_read_tokens : 0;
          const ctxTok = inTok + cacheTok;
          if (ctxTok > 0) {
            ctx.options.callbacks?.onLiveContextUpdated?.(ctxTok, taskId);
          }
        }
        if (stepState === "ACTIVE") {
          const key = `${stepIdx}:resp`;
          if (lastLoggedStep.get(taskId) !== key) {
            lastLoggedStep.set(taskId, key);
            const msg = ctx.escCopy("Generating structured output...", "Đang tạo kết quả...", "出力を生成中...");
            if (agent) agent.currentActivity = msg;
            recordActivity(ctx, state, taskId, "info", `${taskId}: ${msg}`, "active");
          }
        }
      }
    }
  };
}

export function checkCircuitBreakers(ctx: SchedulerContext, state: RunState): boolean {
  if (ctx.isStopped(state.runId)) return false;
  if (ctx.isTurboMode()) return true;
  const sessionActiveMs = getActiveElapsedMs(ctx, state) - ctx.sessionBaselineActiveMs;
  const sessionTokens = state.usage.totalTokens - ctx.sessionBaselineTokens;
  const stopRunningAgents = () => {
    const nowIso = new Date().toISOString();
    for (const a of state.agents || []) {
      if (a.status === "running") {
        flushAgentActiveElapsed(a, nowIso);
        a.status = "stopped";
        a.pid = undefined;
        a.finishedAt = nowIso;
      }
    }
    state.activeWorker = undefined;
    flushActiveElapsed(ctx, state, false);
  };
  if (Number.isFinite(sessionActiveMs) && sessionActiveMs > ctx.maxRunDurationMs) {
    ctx.stopRequested = true;
    stopRunningAgents();
    void ctx.runner.killAllForRun(state.runId);
    state.lastError = ctx.escCopy(
      `Safety cap reached: active run exceeded ${Math.round(ctx.maxRunDurationMs / 60000)} minutes.`,
      `Đã tự dừng an toàn: thời gian chạy thực tế vượt quá ${Math.round(ctx.maxRunDurationMs / 60000)} phút.`,
      `安全上限により停止しました: 実稼働時間が ${Math.round(ctx.maxRunDurationMs / 60000)} 分を超えました。`
    );
    recordMilestone(state, "warn", state.lastError);
    ctx.setStage(state, "STOPPED");
    ctx.appendLedger(state.runId, `Circuit breaker (time cap): ${state.lastError}`);
    return false;
  }
  if (sessionTokens > ctx.maxRunTokens) {
    ctx.stopRequested = true;
    stopRunningAgents();
    void ctx.runner.killAllForRun(state.runId);
    const capLabel = formatCompactTokens(ctx.maxRunTokens);
    state.lastError = ctx.escCopy(
      `Safety cap reached: session token usage exceeded ${capLabel} tokens.`,
      `Đã tự dừng an toàn: lượt chạy này vượt giới hạn ${capLabel} token.`,
      `安全上限により停止しました: 今回のトークン使用量が ${capLabel} を超えました。`
    );
    recordMilestone(state, "warn", state.lastError);
    ctx.setStage(state, "PAUSED_QUOTA");
    ctx.appendLedger(state.runId, `Circuit breaker (token cap): ${state.lastError}`);
    return false;
  }
  return true;
}

/**
 * Coordinator audit & re-coordination before continuing an interrupted/failed run:
 * verifies completed tasks still exist on disk, resets interrupted/failed tasks to pending,
 * clears stale session IDs/errors/escalations, refreshes shared briefing, and logs a summary.
 */
export function reconcileStateForContinue(
  ctx: SchedulerContext,
  state: RunState
): { completedCount: number; requeuedIds: string[] } {
  state.lastError = undefined;
  state.activeWorker = undefined;
  state.finalReport = undefined;
  const stopFile = ctx.getStopFilePath(state.runId);
  if (fs.existsSync(stopFile)) {
    fs.rmSync(stopFile, { force: true });
  }

  const latestEsc = (state.escalations || [])[state.escalations.length - 1];
  const resumingFromAcceptorRevise = Boolean(
    (state.escalations || []).some((e) => !e.resolved && e.id.startsWith("esc-acc-")) ||
      (latestEsc &&
        latestEsc.id.startsWith("esc-acc-") &&
        !/abort|cancel|stop|hủy|中止/i.test(latestEsc.resolution || ""))
  );
  for (const esc of state.escalations || []) {
    if (!esc.resolved) {
      esc.resolved = true;
      if (!esc.resolution) {
        esc.resolution = "Continued by user";
      }
    }
  }

  let completedCount = 0;
  const requeuedIds: string[] = [];
  const nowIso = new Date().toISOString();
  const deletedTargets = new Set<string>();
  for (const req of state.spec?.requirements || []) {
    for (const loc of req.changeLocations || []) {
      if (loc.kind === "delete" && loc.path) {
        deletedTargets.add(loc.path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase());
      }
    }
  }

  for (const t of state.tasks) {
    let wasRequeued = false;
    if (t.status === "completed") {
      const files = Array.isArray(t.changedFiles) ? t.changedFiles : [];
      const stillExists =
        files.length === 0 ||
        files.every((rel) => {
          const normRel = rel.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
          return (
            deletedTargets.has(normRel) ||
            fs.existsSync(path.join(ctx.options.workspaceRoot, rel))
          );
        });
      if (stillExists) {
        completedCount++;
        continue;
      }
      // Output files were deleted externally; re-run this task
      t.status = "pending";
      t.lastError = undefined;
      t.attempts = 0;
      t.conversationId = undefined;
      requeuedIds.push(t.task.id);
      wasRequeued = true;
    } else if (
      t.status === "running" ||
      t.status === "failed" ||
      t.status === "blocked" ||
      t.status === "needs_coordinator" ||
      t.status === "rolled_back"
    ) {
      if (t.status === "running") {
        rollbackTask(
          ctx.options.workspaceRoot,
          state.runId,
          t.task.id,
          ctx.options.callbacks?.getUserDirtyPaths?.()
        );
        ctx.appendLedger(state.runId, `Rolled back interrupted task '${t.task.id}' on continue.`);
      }
      t.status = "pending";
      t.lastError = undefined;
      t.attempts = 0;
      t.conversationId = undefined;
      requeuedIds.push(t.task.id);
      wasRequeued = true;
    }

    if (wasRequeued) {
      const ag = state.agents?.find((a) => a.id === t.task.id);
      if (ag) {
        flushAgentActiveElapsed(ag, nowIso);
        if (ag.activeElapsedMs === undefined && ag.startedAt && ag.finishedAt) {
          const s = Date.parse(ag.startedAt);
          const e = Date.parse(ag.finishedAt);
          if (Number.isFinite(s) && Number.isFinite(e) && e >= s) {
            ag.activeElapsedMs = e - s;
          }
        }
        ag.status = "pending";
        ag.pid = undefined;
        ag.finishedAt = undefined;
        ag.errorDetails = undefined;
        ag.errorCount = undefined;
        ag.recovered = false;
        ag.currentActivity =
          t.task.dependsOn.length > 0
            ? undefined
            : ctx.escCopy("Queued to continue", "Chờ làm tiếp", "再開待ち");
      }
      if (Array.isArray(state.activityLog)) {
        state.activityLog = state.activityLog.filter(
          (e) => !(e.taskId === t.task.id && (e.kind === "error" || e.status === "error"))
        );
      }
    }
  }

  for (const a of state.agents || []) {
    if (a.status === "running") {
      flushAgentActiveElapsed(a, nowIso);
      a.status = "stopped";
      a.pid = undefined;
      a.finishedAt = nowIso;
    }
  }

  if (requeuedIds.length > 0 && state.qaReport) {
    state.qaReport.stale = true;
  }
  if (requeuedIds.length > 0 || resumingFromAcceptorRevise || state.qaReport?.stale) {
    state.qaRoundsCompleted = 0;
  }

  if (TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
    state.stage =
      state.tasks.length > 0 ? "G5_EXECUTE" : state.specHash ? "G3_PLAN" : "G1_SPEC";
  }

  if (
    state.reviewRound >= state.maxReviewRounds ||
    (resumingFromAcceptorRevise && state.maxReviewRounds < state.reviewRound + 2)
  ) {
    state.maxReviewRounds = Math.max(state.maxReviewRounds, state.reviewRound + 2);
  }

  ctx.writeSharedBriefing(state);
  const summary = ctx.escCopy(
    `Continue audit: ${completedCount} task(s) verified done, ${requeuedIds.length} requeued${requeuedIds.length > 0 ? ` (${requeuedIds.join(", ")})` : ""}.`,
    `Kiểm tra để làm tiếp: ${completedCount} việc đã xong, điều phối lại ${requeuedIds.length} việc${requeuedIds.length > 0 ? ` (${requeuedIds.join(", ")})` : ""}.`,
    `再開確認: ${completedCount} タスク完了済、${requeuedIds.length} タスクを再実行キューへ登録${requeuedIds.length > 0 ? ` (${requeuedIds.join(", ")})` : ""}。`
  );
  recordMilestone(state, "stage", summary);
  ctx.appendLedger(state.runId, summary);
  return { completedCount, requeuedIds };
}

export function listRecentRunsFromDisk(
  workspaceRoot: string,
  limit: number = 10
): Array<{ runId: string; originalRequest: string; stage: RunStage; updatedAt: string }> {
  const baseDir = path.join(workspaceRoot, HARNESS_RUN_DIR_NAME);
  if (!fs.existsSync(baseDir)) return [];
  const results: Array<{ runId: string; originalRequest: string; stage: RunStage; updatedAt: string }> = [];
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const st = readJsonSafe<RunState | null>(path.join(baseDir, entry.name, "state.json"), null);
    if (st) {
      results.push({
        runId: st.runId,
        originalRequest: st.originalRequest,
        stage: st.stage,
        updatedAt: st.updatedAt,
      });
    }
  }
  return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
}

/**
 * Loads the latest unfinished run from disk on startup/reload.
 * If its state was still marked active while no scheduler is driving, marks it STOPPED
 * with a clear recovery message so the user can hit Continue immediately.
 */
export function hydrateLatestUnfinishedRun(ctx: SchedulerContext): RunState | null {
  if (ctx.activeState) return ctx.activeState;
  const recent = listRecentRunsFromDisk(ctx.options.workspaceRoot, 5);
  const candidate = recent[0];
  if (!candidate || candidate.stage === "COMPLETED") return null;
  const state = readJsonSafe<RunState | null>(ctx.getStatePath(candidate.runId), null);
  if (!state) return null;
  if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
    const nowIso = new Date().toISOString();
    for (const a of state.agents || []) {
      if (a.status === "running") {
        a.status = "stopped";
        a.pid = undefined;
        a.finishedAt = nowIso;
      }
    }
    state.activeWorker = undefined;
    state.stage = "STOPPED";
    state.lastError = ctx.escCopy(
      "Run was interrupted (sleep/reload/crash). Click Resume to audit progress and continue remaining work.",
      "Lượt chạy bị gián đoạn (máy sleep/reload/lỗi). Bấm Làm tiếp để Tech Lead kiểm tra tiến độ và hoàn thành phần còn lại.",
      "実行が中断されました（スリープ/リロード等）。再開すると進捗を確認して残りを続行します。"
    );
    state.phaseDetail = state.lastError.slice(0, 140);
    recordMilestone(state, "warn", state.lastError);
    state.updatedAt = nowIso;
    writeJsonAtomic(ctx.getStatePath(state.runId), state);
  }
  ctx.activeState = state;
  return state;
}

export function registerScheduledDag(
  ctx: SchedulerContext,
  state: RunState,
  dag: TaskDag,
  waves: TaskDag["tasks"][]
): void {
  writeJsonAtomic(path.join(ctx.getRunDir(state.runId), "plan.json"), dag);
  state.tasks = [];
  waves.forEach((wave, waveIndex) => {
    for (const task of wave) {
      state.tasks.push({
        task,
        waveIndex,
        status: "pending",
        attempts: 0,
        changedFiles: [],
        tokensUsed: 0,
      });
    }
  });
  ctx.writeSharedBriefing(state);
  for (const tState of state.tasks) {
    ctx.upsertAgent(state, {
      id: tState.task.id,
      role: "worker",
      title: tState.task.title,
      waveIndex: 20 + tState.waveIndex,
      waveLabel: ctx.escCopy(`Wave ${tState.waveIndex + 1}`, `Đợt ${tState.waveIndex + 1}`, `第${tState.waveIndex + 1}陣`),
      model: tState.task.model,
      dependsOn: tState.task.dependsOn,
      ownedPaths: tState.task.ownedPaths,
      directiveSummary: (tState.task.brief.split(/\r?\n/).find((l) => l.trim()) || tState.task.title).slice(0, 180),
      status: "pending",
    });
  }
}
