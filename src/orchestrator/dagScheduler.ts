import { exec, execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  ensureHarnessHookInstalled,
  HARNESS_RUN_DIR_NAME,
  readJsonSafe,
  writeJsonAtomic,
} from "./hookManager.js";
import { GlobalBuildMutex, LeaseManager } from "./leaseManager.js";
import {
  auditUnleasedPaths,
  auditWaveDelta,
  capturePreImage,
  captureWorkspaceManifest,
  rollbackTask,
} from "./snapshotManager.js";
import {
  classifyFlowTier,
  computeSpecHash,
  filterFindingsWithEvidence,
  validateAndScheduleDag,
  validateSpec,
} from "./specValidator.js";
import { buildPermissionRuleLines, type PermissionPolicy } from "../shared/permissionPolicy.js";
import type { UiLocale } from "../shared/i18n.js";
import type {
  AcceptanceEvidence,
  EscalationItem,
  GovernorDecision,
  HarnessActivityEntry,
  HarnessAgentNode,
  HarnessMilestoneEvent,
  ReviewFinding,
  RunSpec,
  RunStage,
  RunState,
  TaskDag,
  TaskRuntimeState,
} from "./types.js";
import { WORKER_REPORT_JSON_SCHEMA, WorkerRunner } from "./workerRunner.js";

const SPEC_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    runId: { type: "string" },
    version: { type: "integer" },
    originalRequest: { type: "string" },
    interpretation: { type: "string" },
    goals: { type: "array", items: { type: "string" } },
    nonGoals: { type: "array", items: { type: "string" } },
    assumptions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          text: { type: "string" },
          risk: { type: "string", enum: ["low", "med", "high"] },
          confirmedByUser: { type: "boolean" },
        },
        required: ["id", "text", "risk", "confirmedByUser"],
      },
    },
    requirements: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          text: { type: "string" },
          priority: { type: "string", enum: ["must", "should", "could"] },
          changeLocations: {
            type: "array",
            items: {
              type: "object",
              properties: {
                path: { type: "string" },
                kind: { type: "string", enum: ["create", "modify", "delete"] },
                note: { type: "string" },
              },
              required: ["path", "kind"],
            },
          },
          acceptance: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                how: { type: "string", enum: ["command", "static", "rubric"] },
                check: { type: "string" },
                expect: { type: "string" },
              },
              required: ["id", "how", "check", "expect"],
            },
          },
        },
        required: ["id", "text", "priority", "changeLocations", "acceptance"],
      },
    },
    constraints: { type: "array", items: { type: "string" } },
    sharedFiles: { type: "array", items: { type: "string" } },
    openQuestions: { type: "array", items: { type: "string" } },
  },
  required: [
    "runId",
    "version",
    "originalRequest",
    "interpretation",
    "goals",
    "nonGoals",
    "assumptions",
    "requirements",
    "constraints",
    "sharedFiles",
    "openQuestions",
  ],
};

const DAG_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    runId: { type: "string" },
    tasks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          role: { type: "string", enum: ["contract", "worker", "integrate", "fix"] },
          requirementIds: { type: "array", items: { type: "string" } },
          dependsOn: { type: "array", items: { type: "string" } },
          ownedPaths: { type: "array", items: { type: "string" } },
          forbiddenPaths: { type: "array", items: { type: "string" } },
          doneCheck: { type: "string" },
          brief: { type: "string" },
        },
        required: ["id", "title", "role", "requirementIds", "dependsOn", "ownedPaths", "forbiddenPaths", "brief"],
      },
    },
  },
  required: ["runId", "tasks"],
};

const REVIEW_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          lens: { type: "string", enum: ["logic", "regression", "safety", "spec"] },
          severity: { type: "string", enum: ["blocker", "major", "minor"] },
          file: { type: "string" },
          line: { type: "integer" },
          evidence: { type: "string" },
          message: { type: "string" },
          fix: { type: "string" },
        },
        required: ["id", "lens", "severity", "evidence", "message", "fix"],
      },
    },
  },
  required: ["findings"],
};

const TERMINAL_OR_PAUSED_STAGES = new Set<RunStage>([
  "COMPLETED",
  "STOPPED",
  "FAILED",
  "WAITING_USER",
  "PAUSED_RESOURCE",
  "PAUSED_QUOTA",
]);

const ACCEPTANCE_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["PASS", "REVISE"] },
    intentCheck: { type: "string" },
    summary: { type: "string" },
    failedCriteria: { type: "array", items: { type: "string" } },
  },
  required: ["verdict", "intentCheck", "summary", "failedCriteria"],
};

export interface DagSchedulerCallbacks {
  onStateChanged?: (state: RunState) => void;
  onProgress?: (state: RunState) => void;
  getGovernorDecision?: () => Promise<GovernorDecision>;
  onBeforeSkillsStage?: (state: RunState) => Promise<void>;
  onRetrospective?: (state: RunState) => Promise<void>;
  getUserDirtyPaths?: () => Set<string>;
  getLocale?: () => UiLocale;
  getPermissionPolicy?: () => PermissionPolicy;
  isTurboMode?: () => boolean;
}

export interface DagSchedulerOptions {
  workspaceRoot: string;
  extensionRoot?: string;
  configuredCliPath?: string;
  workerModel?: string;
  reviewerModel?: string;
  maxParallelWorkers?: number;
  callbacks?: DagSchedulerCallbacks;
}

function runSingleShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number
): Promise<{ exitCode: number; output: string }> {
  return new Promise((resolve) => {
    const onDone = (err: Error | null, stdout: string, stderr: string) => {
      const combined = `${stdout || ""}\n${stderr || ""}`.trim().slice(-2000);
      if (!err) {
        resolve({ exitCode: 0, output: combined });
      } else {
        const code = typeof (err as unknown as { code?: number }).code === "number" ? (err as unknown as { code: number }).code : 1;
        resolve({ exitCode: code, output: combined || err.message });
      }
    };
    if (process.platform === "win32") {
      execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", command],
        { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
        onDone
      );
      return;
    }
    exec(
      command,
      { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      onDone
    );
  });
}

async function runShellCheck(
  command: string,
  cwd: string,
  timeoutMs: number = 120000
): Promise<{ exitCode: number; output: string }> {
  // Keep stateful PowerShell commands (variables/scriptblocks) intact in one invocation on Windows
  if (process.platform === "win32" && /[${}]/.test(command)) {
    return runSingleShellCommand(command, cwd, timeoutMs);
  }

  // Split `;`-chained commands outside quotes so each independent check fails fast
  const parts: string[] = [];
  let cur = "";
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      cur += ch;
    } else if (ch === '"' && !inSingle && command[i - 1] !== "\\") {
      inDouble = !inDouble;
      cur += ch;
    } else if (ch === ";" && !inSingle && !inDouble) {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());

  const outputs: string[] = [];
  for (const part of parts) {
    const res = await runSingleShellCommand(part, cwd, timeoutMs);
    if (res.output) outputs.push(res.output);
    if (res.exitCode !== 0) {
      return { exitCode: res.exitCode, output: outputs.join("\n").slice(-2000) };
    }
  }
  return { exitCode: 0, output: outputs.join("\n").slice(-2000) };
}

/**
 * Deterministic G0 -> G9 Orchestrator Scheduler (v2.1).
 * Persists all state atomically to `.agy-run/<runId>/state.json` so long-running tasks
 * survive reloads, crashes, and quota pauses.
 */
export class DagScheduler {
  private readonly runner = new WorkerRunner();
  private readonly leaseManager: LeaseManager;
  private readonly buildMutex = new GlobalBuildMutex();
  private activeState: RunState | null = null;
  private stopRequested = false;
  private isDriving = false;
  private lastProgressEmitAt = 0;
  private readonly maxRunDurationMs = 120 * 60 * 1000;
  private readonly maxRunTokens = 5_000_000;
  private activeSegmentStartedAt: number | null = null;
  private sessionBaselineActiveMs = 0;
  private sessionBaselineTokens = 0;

  private isTurboMode(): boolean {
    return Boolean(
      this.options.callbacks?.isTurboMode?.() ||
        this.options.callbacks?.getPermissionPolicy?.().turboNoQuestion
    );
  }

  private getActiveElapsedMs(state: RunState): number {
    const base = state.activeElapsedMs ?? 0;
    const delta =
      this.activeSegmentStartedAt !== null
        ? Math.max(0, Date.now() - this.activeSegmentStartedAt)
        : 0;
    return base + delta;
  }

  private flushActiveElapsed(state: RunState, keepRunning: boolean): void {
    state.activeElapsedMs = this.getActiveElapsedMs(state);
    this.activeSegmentStartedAt = keepRunning ? Date.now() : null;
  }

  private locale(): UiLocale {
    return this.options.callbacks?.getLocale?.() ?? "en";
  }

  private escCopy(en: string, vi: string, ja: string): string {
    const loc = this.locale();
    return loc === "vi" ? vi : loc === "ja" ? ja : en;
  }

  private activeRulesBlock(): string {
    const policy = this.options.callbacks?.getPermissionPolicy?.();
    if (!policy) return "Hard safety rules: Keep DB read-only (prisma generate/validate/format allowed).";
    const lines = buildPermissionRuleLines(policy, this.locale());
    return `Active permission rules:\n${lines.join("\n")}`;
  }

  private craftsmanshipRulesBlock(): string {
    return [
      "Craftsmanship & Anti-AI-Slop rules (strict for UI & copy):",
      "- Typography & copy: NEVER use em-dashes ('—' / '―') or en-dashes ('–') as prose separators; use standard punctuation (comma, colon, period, parentheses, or '·'). Keep copy concise, natural, and free of AI filler slogans or decorative emoji clutter. Before finishing, scan edited files and replace ALL remaining long-hyphens ('—', '―', '–') with natural punctuation.",
      "- UI/UX style: Avoid stereotypical AI-generated templates: no gratuitous purple/neon gradients, glowing shadows, glassmorphism blur cards, colored border-left accent stripes on boxes, or overly rounded bubble containers unless explicitly requested.",
      "- Layout discipline: Use crisp, restrained radii (2px-6px for controls/cards), subtle hairline borders, balanced information density, and avoid box-inside-box nesting. Reuse the project's existing design tokens and native patterns.",
    ].join("\n");
  }

  private recordMilestone(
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

  private upsertAgent(
    state: RunState,
    info: {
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
  ): HarnessAgentNode {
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
      node.title = info.title;
      if (info.waveLabel) node.waveLabel = info.waveLabel;
      if (info.model) node.model = info.model;
      if (info.status) node.status = info.status;
      if (info.dependsOn) node.dependsOn = info.dependsOn;
      if (info.ownedPaths) node.ownedPaths = info.ownedPaths;
      if (info.directiveSummary) node.directiveSummary = info.directiveSummary.slice(0, 180);
      if (info.status === "running" && !node.startedAt) {
        node.startedAt = new Date().toISOString();
      }
    }
    return node;
  }

  private finishAgent(
    state: RunState,
    id: string,
    status: HarnessAgentNode["status"],
    tokens?: number,
    currentActivity?: string
  ): void {
    const node = state.agents?.find((a) => a.id === id);
    if (!node) return;
    node.status = status;
    node.finishedAt = new Date().toISOString();
    node.pid = undefined;
    if (typeof tokens === "number") {
      node.tokens += tokens;
    }
    if (currentActivity !== undefined) {
      node.currentActivity = currentActivity;
      node.resultSummary = currentActivity.slice(0, 180);
    }
    const stillRunning = state.agents?.some((a) => a.status === "running");
    if (!stillRunning) {
      state.activeWorker = undefined;
    }
  }

  private failRunFromTask(
    state: RunState,
    tState: TaskRuntimeState,
    message: string,
    tokens?: number,
    taskStatus: TaskRuntimeState["status"] = "failed"
  ): false {
    tState.status = taskStatus;
    tState.lastError = message;
    tState.finishedAt = new Date().toISOString();
    this.finishAgent(state, tState.task.id, "failed", tokens, message);
    state.lastError = message;
    state.activeWorker = undefined;
    state.phaseDetail = message.slice(0, 140);
    this.recordMilestone(state, "error", message);
    this.appendLedger(state.runId, `Task '${tState.task.id}' failed: ${message}`);
    this.setStage(state, "FAILED");
    return false;
  }

  private finalizeStoppedOrFailedIfActive(state: RunState): void {
    if (TERMINAL_OR_PAUSED_STAGES.has(state.stage)) return;
    const stopped = this.isStopped(state.runId);
    const now = new Date().toISOString();
    for (const a of state.agents || []) {
      if (a.status === "running") {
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
        this.escCopy(
          "Run stopped unexpectedly.",
          "Lượt chạy dừng bất thường.",
          "実行が予期せず停止しました。"
        );
    }
    if (state.lastError) {
      state.phaseDetail = state.lastError.slice(0, 140);
    }
    this.setStage(state, stopped ? "STOPPED" : "FAILED");
  }

  private attachAgentPid(state: RunState, id: string, pid: number): void {
    const node = state.agents?.find((a) => a.id === id);
    if (node) {
      node.pid = pid;
      this.options.callbacks?.onProgress?.(state);
    }
  }

  private recordActivity(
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
    state.activeWorker = taskId;
    state.phaseDetail = summary.slice(0, 140);
    state.updatedAt = entry.ts;
    this.activeState = state;
    const now = Date.now();
    if (forceEmit || now - this.lastProgressEmitAt >= 350) {
      this.lastProgressEmitAt = now;
      this.options.callbacks?.onProgress?.(state);
    }
  }

  private createWorkerEventHandler(state: RunState, taskId: string): (ev: Record<string, unknown>) => void {
    const lastLoggedStep = new Map<string, string>();
    return (ev: Record<string, unknown>) => {
      if (this.isStopped(state.runId)) return;
      const agent = state.agents?.find((a) => a.id === taskId);
      if (ev.event === "init") {
        if (typeof ev.conversation_id === "string" && ev.conversation_id.trim()) {
          this.leaseManager.heartbeat(state.runId, taskId, ev.conversation_id.trim());
        }
        if (agent) agent.currentActivity = this.escCopy("Connected to CLI", "Đã kết nối CLI", "CLI 接続済");
        this.recordActivity(state, taskId, "info", `Started ${taskId}`, "active", true);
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
            const rel = cleaned.toLowerCase().startsWith(this.options.workspaceRoot.replace(/\\/g, "/").toLowerCase())
              ? cleaned.slice(this.options.workspaceRoot.length).replace(/^\/+/, "")
              : cleaned;
            targetLabel = rel.slice(0, 90);
          }
          const summary = targetLabel ? `${toolName}: ${targetLabel}` : toolName;
          const statusKey = `${stepIdx}:${stepState}`;
          if (lastLoggedStep.get(taskId) === statusKey) return;
          lastLoggedStep.set(taskId, statusKey);

          const mappedStatus: "active" | "done" | "error" | null =
            stepState === "ACTIVE" ? "active" : stepState === "DONE" ? "done" : stepState === "ERROR" ? "error" : null;
          if (!mappedStatus) return;

          const durSec = typeof su.duration_seconds === "number" ? Math.round(su.duration_seconds * 10) / 10 : undefined;

          if (agent) {
            agent.currentActivity = mappedStatus === "active"
              ? summary
              : mappedStatus === "done" && durSec !== undefined
              ? `${summary} (${durSec}s)`
              : summary;
            const existing = agent.tools.find((t) => t.key === stepIdx);
            if (existing) {
              existing.status = mappedStatus;
              if (durSec !== undefined) existing.durationSec = durSec;
            } else {
              agent.tools.push({
                key: stepIdx || `${toolName}-${agent.tools.length}`,
                name: toolName,
                target: targetLabel || undefined,
                status: mappedStatus,
                durationSec: durSec,
              });
              if (agent.tools.length > 20) {
                agent.tools.splice(0, agent.tools.length - 20);
              }
            }
          }

          const nowIso = new Date().toISOString();
          if (!state.activityLog) state.activityLog = [];
          const formatted = durSec !== undefined && mappedStatus === "done" ? `${summary} (${durSec}s)` : summary;
          const matchIdx = mappedStatus !== "active"
            ? state.activityLog.findIndex((e) => e.taskId === taskId && e.status === "active" && e.summary === summary)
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
          this.activeState = state;
          const now = Date.now();
          if (mappedStatus === "error" || now - this.lastProgressEmitAt >= 350) {
            this.lastProgressEmitAt = now;
            this.options.callbacks?.onProgress?.(state);
          }
        } else if (stepType === "agent_response" && stepState === "ACTIVE") {
          const key = `${stepIdx}:resp`;
          if (lastLoggedStep.get(taskId) !== key) {
            lastLoggedStep.set(taskId, key);
            const msg = this.escCopy("Generating structured output...", "Đang tạo kết quả...", "出力を生成中...");
            if (agent) agent.currentActivity = msg;
            this.recordActivity(state, taskId, "info", `${taskId}: ${msg}`, "active");
          }
        }
      }
    };
  }

  getActiveWorkers(runId?: string): Array<{ runId: string; taskId: string; pid: number }> {
    return this.runner.getActiveWorkers(runId);
  }

  async stopSingleWorker(runId: string, taskId: string): Promise<boolean> {
    const killed = await this.runner.killSingleTask(runId, taskId);
    const state =
      this.activeState?.runId === runId
        ? this.activeState
        : readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (state) {
      this.finishAgent(state, taskId, "stopped", undefined, this.escCopy("Stopped by user", "Đã dừng", "停止済"));
      this.recordMilestone(state, "warn", this.escCopy(`Stopped worker '${taskId}'.`, `Đã dừng worker '${taskId}'.`, `ワーカー '${taskId}' を停止しました。`));
      this.saveState(state);
    }
    return killed;
  }

  constructor(private readonly options: DagSchedulerOptions) {
    this.leaseManager = new LeaseManager(options.workspaceRoot);
  }

  getRunDir(runId: string): string {
    return path.join(this.options.workspaceRoot, HARNESS_RUN_DIR_NAME, runId);
  }

  getStatePath(runId: string): string {
    return path.join(this.getRunDir(runId), "state.json");
  }

  getStopFilePath(runId: string): string {
    return path.join(this.getRunDir(runId), "STOP");
  }

  getActiveState(): RunState | null {
    return this.activeState;
  }

  /** Load a saved run read-only for inspection in the Org-Flow UI (never starts execution). */
  loadRunForView(runId: string): RunState | null {
    if (this.isDriving) return this.activeState;
    const state = readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (!state) return null;
    this.activeState = state;
    return state;
  }

  /** Clear the currently inspected idle/finished run so the UI returns to Recent Runs. */
  clearActiveRunView(): void {
    if (this.isDriving) return;
    this.activeState = null;
  }

  /** Update Lead (planner/reviewer/acceptor) and Worker (BA/dev/fix) models dynamically. */
  setModels(models: { leadModel?: string; workerModel?: string }): void {
    if (models.leadModel?.trim()) {
      this.options.reviewerModel = models.leadModel.trim();
    }
    if (models.workerModel?.trim()) {
      this.options.workerModel = models.workerModel.trim();
    }
  }

  isRunDriving(): boolean {
    return this.isDriving;
  }

  /**
   * Loads the latest unfinished run from disk on startup/reload.
   * If its state was still marked active while no scheduler is driving, marks it STOPPED
   * with a clear recovery message so the user can hit Continue immediately.
   */
  hydrateLatestUnfinishedRun(): RunState | null {
    if (this.activeState) return this.activeState;
    const recent = this.listRecentRuns(5);
    const candidate = recent[0];
    if (!candidate || candidate.stage === "COMPLETED") return null;
    const state = readJsonSafe<RunState | null>(this.getStatePath(candidate.runId), null);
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
      state.lastError = this.escCopy(
        "Run was interrupted (sleep/reload/crash). Click Resume to audit progress and continue remaining work.",
        "Lượt chạy bị gián đoạn (máy sleep/reload/lỗi). Bấm Làm tiếp để Tech Lead kiểm tra tiến độ và hoàn thành phần còn lại.",
        "実行が中断されました（スリープ/リロード等）。再開すると進捗を確認して残りを続行します。"
      );
      state.phaseDetail = state.lastError.slice(0, 140);
      this.recordMilestone(state, "warn", state.lastError);
      state.updatedAt = nowIso;
      writeJsonAtomic(this.getStatePath(state.runId), state);
    }
    this.activeState = state;
    return state;
  }

  /**
   * Coordinator audit & re-coordination before continuing an interrupted/failed run:
   * verifies completed tasks still exist on disk, resets interrupted/failed tasks to pending,
   * clears stale session IDs/errors/escalations, refreshes shared briefing, and logs a summary.
   */
  reconcileStateForContinue(state: RunState): { completedCount: number; requeuedIds: string[] } {
    state.lastError = undefined;
    state.activeWorker = undefined;
    const stopFile = this.getStopFilePath(state.runId);
    if (fs.existsSync(stopFile)) {
      fs.rmSync(stopFile, { force: true });
    }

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

    for (const t of state.tasks) {
      let wasRequeued = false;
      if (t.status === "completed") {
        const files = Array.isArray(t.changedFiles) ? t.changedFiles : [];
        const stillExists =
          files.length === 0 ||
          files.some((rel) => fs.existsSync(path.join(this.options.workspaceRoot, rel)));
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
          rollbackTask(this.options.workspaceRoot, state.runId, t.task.id);
          this.appendLedger(state.runId, `Rolled back interrupted task '${t.task.id}' on continue.`);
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
          ag.status = "pending";
          ag.pid = undefined;
          ag.finishedAt = undefined;
          ag.currentActivity =
            t.task.dependsOn.length > 0
              ? undefined
              : this.escCopy("Queued to continue", "Chờ làm tiếp", "再開待ち");
        }
      }
    }

    for (const a of state.agents || []) {
      if (a.status === "running") {
        a.status = "stopped";
        a.pid = undefined;
        a.finishedAt = nowIso;
      }
    }

    if (state.reviewRound >= state.maxReviewRounds) {
      state.maxReviewRounds = state.reviewRound + 1;
    }

    this.writeSharedBriefing(state);
    const summary = this.escCopy(
      `Continue audit: ${completedCount} task(s) verified done, ${requeuedIds.length} requeued${requeuedIds.length > 0 ? ` (${requeuedIds.join(", ")})` : ""}.`,
      `Kiểm tra để làm tiếp: ${completedCount} việc đã xong, điều phối lại ${requeuedIds.length} việc${requeuedIds.length > 0 ? ` (${requeuedIds.join(", ")})` : ""}.`,
      `再開確認: ${completedCount} タスク完了済、${requeuedIds.length} タスクを再実行キューへ登録${requeuedIds.length > 0 ? ` (${requeuedIds.join(", ")})` : ""}。`
    );
    this.recordMilestone(state, "stage", summary);
    this.appendLedger(state.runId, summary);
    return { completedCount, requeuedIds };
  }

  getActiveLeasedPaths(): Array<{ taskId: string; paths: string[] }> {
    return this.leaseManager.getActiveLeases().map((l) => ({
      taskId: l.taskId,
      paths: l.ownedPaths,
    }));
  }

  dispose(): void {
    this.stopRequested = true;
    this.runner.killAllSync();
    if (this.activeState) {
      this.leaseManager.releaseAllForRun(this.activeState.runId);
    }
  }

  private saveState(state: RunState): void {
    state.updatedAt = new Date().toISOString();
    this.activeState = state;
    writeJsonAtomic(this.getStatePath(state.runId), state);
    this.options.callbacks?.onStateChanged?.(state);
  }

  private appendLedger(runId: string, line: string): void {
    const ledgerPath = path.join(this.getRunDir(runId), "ledger.md");
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
    fs.appendFileSync(ledgerPath, `- [${new Date().toISOString()}] ${line}\n`, "utf8");
  }

  private checkCircuitBreakers(state: RunState): boolean {
    if (this.isStopped(state.runId)) return false;
    if (this.isTurboMode()) return true;
    const sessionActiveMs = this.getActiveElapsedMs(state) - this.sessionBaselineActiveMs;
    const sessionTokens = state.usage.totalTokens - this.sessionBaselineTokens;
    const stopRunningAgents = () => {
      const nowIso = new Date().toISOString();
      for (const a of state.agents || []) {
        if (a.status === "running") {
          a.status = "stopped";
          a.pid = undefined;
          a.finishedAt = nowIso;
        }
      }
      state.activeWorker = undefined;
      this.flushActiveElapsed(state, false);
    };
    if (Number.isFinite(sessionActiveMs) && sessionActiveMs > this.maxRunDurationMs) {
      this.stopRequested = true;
      stopRunningAgents();
      void this.runner.killAllForRun(state.runId);
      state.lastError = this.escCopy(
        `Safety cap reached: active run exceeded ${Math.round(this.maxRunDurationMs / 60000)} minutes.`,
        `Đã tự dừng an toàn: thời gian chạy thực tế vượt quá ${Math.round(this.maxRunDurationMs / 60000)} phút.`,
        `安全上限により停止しました: 実稼働時間が ${Math.round(this.maxRunDurationMs / 60000)} 分を超えました。`
      );
      this.recordMilestone(state, "warn", state.lastError);
      this.setStage(state, "STOPPED");
      this.appendLedger(state.runId, `Circuit breaker (time cap): ${state.lastError}`);
      return false;
    }
    if (sessionTokens > this.maxRunTokens) {
      this.stopRequested = true;
      stopRunningAgents();
      void this.runner.killAllForRun(state.runId);
      state.lastError = this.escCopy(
        `Safety cap reached: session token usage exceeded ${Math.round(this.maxRunTokens / 1000)}k tokens.`,
        `Đã tự dừng an toàn: lượt chạy này vượt giới hạn ${Math.round(this.maxRunTokens / 1000)}k token.`,
        `安全上限により停止しました: 今回のトークン使用量が ${Math.round(this.maxRunTokens / 1000)}k を超えました。`
      );
      this.recordMilestone(state, "warn", state.lastError);
      this.setStage(state, "PAUSED_QUOTA");
      this.appendLedger(state.runId, `Circuit breaker (token cap): ${state.lastError}`);
      return false;
    }
    return true;
  }

  private addUsage(
    state: RunState,
    u: { inputTokens: number; outputTokens: number; cachedReadTokens: number; thoughtTokens: number; totalTokens: number }
  ): void {
    state.usage.inputTokens += u.inputTokens;
    state.usage.outputTokens += u.outputTokens;
    state.usage.cachedReadTokens += u.cachedReadTokens;
    state.usage.thoughtTokens += u.thoughtTokens;
    state.usage.totalTokens += u.totalTokens;
    const sessionTokens = state.usage.totalTokens - this.sessionBaselineTokens;
    if (!this.isTurboMode() && sessionTokens > this.maxRunTokens && !this.stopRequested) {
      this.checkCircuitBreakers(state);
    }
  }

  private setStage(state: RunState, stage: RunStage): void {
    state.stage = stage;
    this.saveState(state);
  }

  private isStopped(runId: string): boolean {
    return this.stopRequested || fs.existsSync(this.getStopFilePath(runId));
  }

  /** Create a new run and drive G0 -> G9 automatically. */
  async startNewRun(originalRequest: string): Promise<RunState> {
    this.stopRequested = false;
    const runId = `run-${Date.now()}`;
    const now = new Date().toISOString();
    const state: RunState = {
      runId,
      workspaceRoot: this.options.workspaceRoot,
      originalRequest: originalRequest.trim(),
      flowTier: classifyFlowTier(originalRequest),
      stage: "G0_INTAKE",
      activeWorker: "coordinator",
      phaseDetail: "Initializing run...",
      activityLog: [
        {
          ts: now,
          taskId: "coordinator",
          kind: "info",
          summary: `Run created (${classifyFlowTier(originalRequest)})`,
          status: "done",
        },
      ],
      agents: [],
      timeline: [
        {
          ts: now,
          kind: "stage",
          summary: this.escCopy(
            `Started run (${classifyFlowTier(originalRequest)})`,
            `Bắt đầu lượt chạy (${classifyFlowTier(originalRequest)})`,
            `実行を開始しました (${classifyFlowTier(originalRequest)})`
          ),
        },
      ],
      milestones: [],
      tasks: [],
      reviewRound: 0,
      maxReviewRounds: 3,
      specRound: 0,
      evidence: [],
      escalations: [],
      touchedFiles: [],
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cachedReadTokens: 0,
        thoughtTokens: 0,
        totalTokens: 0,
      },
      createdAt: now,
      updatedAt: now,
    };

    fs.mkdirSync(this.getRunDir(runId), { recursive: true });
    this.saveState(state);
    this.appendLedger(runId, `Started run (${state.flowTier}): ${state.originalRequest.slice(0, 120)}`);
    ensureHarnessHookInstalled(this.options.workspaceRoot, this.options.extensionRoot);

    return this.driveRun(state);
  }

  /** Resume an existing run from `.agy-run/<runId>/state.json` after reload/crash/quota pause. */
  async resumeRun(runId: string): Promise<RunState> {
    if (this.isDriving) {
      throw new Error(
        this.escCopy(
          "Another run is currently executing. Wait or stop it before resuming.",
          "Đang có lượt chạy khác hoạt động. Hãy dừng trước khi chạy tiếp.",
          "別の実行が進行中です。停止してから再開してください。"
        )
      );
    }
    const state = readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (!state) {
      throw new Error(`Run '${runId}' state.json was not found.`);
    }
    this.stopRequested = false;
    this.leaseManager.releaseAllForRun(runId);
    this.reconcileStateForContinue(state);
    this.saveState(state);
    ensureHarnessHookInstalled(this.options.workspaceRoot, this.options.extensionRoot);
    return this.driveRun(state);
  }

  /**
   * 5-step Stop All (REQ-08 / AC-08):
   * 1. Write STOP flag file (blocks PreInvocation & PreToolUse immediately)
   * 2. Kill all active worker process trees
   * 3. Release all leases for the run
   * 4. Mark state STOPPED and return list of touched files for user Keep/Rollback choice
   */
  async stopAll(runId?: string): Promise<{ stoppedRunId: string | null; touchedFiles: string[] }> {
    this.stopRequested = true;
    const targetRunId = runId || this.activeState?.runId || null;
    if (!targetRunId) {
      return { stoppedRunId: null, touchedFiles: [] };
    }
    fs.mkdirSync(this.getRunDir(targetRunId), { recursive: true });
    fs.writeFileSync(this.getStopFilePath(targetRunId), new Date().toISOString(), "utf8");

    await this.runner.killAllForRun(targetRunId);
    this.leaseManager.releaseAllForRun(targetRunId);

    const state =
      this.activeState?.runId === targetRunId
        ? this.activeState
        : readJsonSafe<RunState | null>(this.getStatePath(targetRunId), null);
    let touched: string[] = [];
    if (state) {
      for (const t of state.tasks) {
        if (t.status === "running") {
          t.status = "blocked";
          t.lastError = "Stopped by user (Stop All).";
        }
      }
      for (const a of state.agents || []) {
        if (a.status === "running") {
          a.status = "stopped";
          a.pid = undefined;
          a.finishedAt = new Date().toISOString();
        }
      }
      touched = Array.from(new Set(state.touchedFiles));
      state.stage = "STOPPED";
      state.activeWorker = undefined;
      state.phaseDetail = this.escCopy("Stopped by user.", "Đã dừng theo yêu cầu.", "ユーザーにより停止されました。");
      this.recordMilestone(state, "warn", state.phaseDetail);
      this.recordActivity(state, "coordinator", "info", state.phaseDetail, "done", true);
      this.saveState(state);
      this.appendLedger(targetRunId, `STOP ALL triggered. Touched files: ${touched.length}`);
    }
    return { stoppedRunId: targetRunId, touchedFiles: touched };
  }

  abortRun(runId: string): RunState | null {
    this.stopRequested = true;
    const state =
      this.activeState?.runId === runId
        ? this.activeState
        : readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (!state) return null;
    state.stage = "STOPPED";
    state.activeWorker = undefined;
    state.phaseDetail = this.escCopy("Aborted by user.", "Đã hủy theo yêu cầu.", "ユーザーにより中止されました。");
    this.recordActivity(state, "coordinator", "info", state.phaseDetail, "done", true);
    this.saveState(state);
    this.appendLedger(runId, "Run aborted by user.");
    return state;
  }

  rollbackRunTasks(runId: string): { restored: string[]; deleted: string[] } {
    const state = readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (!state) return { restored: [], deleted: [] };
    const restored = new Set<string>();
    const deleted = new Set<string>();
    for (const t of state.tasks) {
      const r = rollbackTask(this.options.workspaceRoot, runId, t.task.id);
      r.restored.forEach((f) => restored.add(f));
      r.deleted.forEach((f) => deleted.add(f));
      t.status = "rolled_back";
    }
    state.touchedFiles = [];
    this.saveState(state);
    this.appendLedger(runId, `Rolled back run files (restored=${restored.size}, deleted=${deleted.size}).`);
    return { restored: Array.from(restored), deleted: Array.from(deleted) };
  }

  resolveEscalation(runId: string, escalationId: string, resolution: string): RunState {
    const state =
      this.activeState?.runId === runId
        ? this.activeState
        : readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (!state) throw new Error(`Run '${runId}' が見つかりません。`);
    const item = state.escalations.find((e) => e.id === escalationId);
    if (item) {
      item.resolved = true;
      item.resolution = resolution;
    }
    this.saveState(state);
    this.appendLedger(runId, `Escalation '${escalationId}' resolved by user: ${resolution}`);
    return state;
  }

  listRecentRuns(limit: number = 10): Array<{ runId: string; originalRequest: string; stage: RunStage; updatedAt: string }> {
    const baseDir = path.join(this.options.workspaceRoot, HARNESS_RUN_DIR_NAME);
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

  private async driveRun(state: RunState): Promise<RunState> {
    const workerModel = this.options.workerModel || "gemini-helium-high";
    const reviewerModel = this.options.reviewerModel || "gemini-4-neon-medium";
    this.isDriving = true;
    this.sessionBaselineActiveMs = state.activeElapsedMs ?? 0;
    this.sessionBaselineTokens = state.usage.totalTokens;
    this.activeSegmentStartedAt = Date.now();

    try {
      // G1: Grounded Research & Executable Spec (Step 0)
      if (!state.specHash || !state.spec) {
        if (!this.checkCircuitBreakers(state)) return state;
        this.setStage(state, "G1_SPEC");
        const ok = await this.runSpecStage(state, workerModel, reviewerModel);
        if (!ok) return state;
      }
      if (!this.checkCircuitBreakers(state)) return state;

      // G2: Stack Skill Bootstrap / Refresh
      this.setStage(state, "G2_SKILLS");
      await this.options.callbacks?.onBeforeSkillsStage?.(state);
      if (!this.checkCircuitBreakers(state)) return state;

      // G3: Plan -> DAG
      if (state.tasks.length === 0) {
        this.setStage(state, "G3_PLAN");
        const ok = await this.runPlanStage(state, reviewerModel);
        if (!ok) return state;
      }
      if (!this.checkCircuitBreakers(state)) return state;

      // G4 + G5: Execute waves with Lease + Snapshot + 2-tier audit
      this.setStage(state, "G5_EXECUTE");
      const execOk = await this.runWavesStage(state, workerModel);
      if (!execOk) return state;
      if (!this.checkCircuitBreakers(state)) return state;

      // G6: Integration Verification Barrier
      this.setStage(state, "G6_INTEGRATE");
      await this.runAcceptanceChecks(state);

      // G7: Convergent Multi-Lens Code Review
      if (!this.checkCircuitBreakers(state)) return state;
      this.setStage(state, "G7_REVIEW");
      const revOk = await this.runReviewStage(state, workerModel, reviewerModel);
      if (!revOk) return state;
      if (!this.checkCircuitBreakers(state)) return state;

      // G8: 3-Tier Final Acceptance
      this.setStage(state, "G8_ACCEPT");
      const accOk = await this.runFinalAcceptanceStage(state, reviewerModel);
      if (!accOk) return state;

      // G9: Retrospective
      this.setStage(state, "G9_RETROSPECT");
      await this.options.callbacks?.onRetrospective?.(state);
      this.setStage(state, "COMPLETED");
      this.appendLedger(state.runId, "Run COMPLETED.");
      return state;
    } catch (err) {
      state.lastError = err instanceof Error ? err.message : String(err);
      this.setStage(state, this.isStopped(state.runId) ? "STOPPED" : "FAILED");
      this.appendLedger(state.runId, `Run failed: ${state.lastError}`);
      return state;
    } finally {
      this.flushActiveElapsed(state, false);
      this.finalizeStoppedOrFailedIfActive(state);
      this.isDriving = false;
      this.leaseManager.releaseAllForRun(state.runId);
    }
  }

  private getBriefingPath(runId: string): string {
    return path.join(this.getRunDir(runId), "briefing.md");
  }

  /**
   * Shared Context Briefing (reduces cross-CLI re-reading & saves tokens):
   * written deterministically after Spec, Plan, and each completed Task so subsequent
   * workers read one concise summary instead of re-exploring the whole repository.
   */
  private writeSharedBriefing(state: RunState): void {
    const lines: string[] = [
      `# Shared Briefing — ${state.runId}`,
      `Original Request: ${state.originalRequest}`,
      `Stage: ${state.stage} | Flow: ${state.flowTier}`,
      `Total Tokens: ${state.usage.totalTokens} (cache read: ${state.usage.cachedReadTokens})`,
      "",
    ];
    if (state.spec) {
      lines.push("## Locked Spec Summary");
      lines.push(state.spec.interpretation);
      lines.push("### Requirements");
      for (const r of state.spec.requirements) {
        const files = r.changeLocations.map((c) => c.path).join(", ");
        lines.push(`- [${r.priority}] ${r.id}: ${r.text} (files: ${files})`);
      }
      lines.push("");
    }
    if (state.tasks.length > 0) {
      lines.push("## Task Status & Completed Work");
      for (const t of state.tasks) {
        const changed = t.changedFiles.length > 0 ? ` | changed: ${t.changedFiles.join(", ")}` : "";
        lines.push(`- ${t.task.id} [${t.status}] (wave ${t.waveIndex + 1}) ${t.task.title}${changed}`);
      }
      lines.push("");
    }
    if (state.touchedFiles.length > 0) {
      lines.push(`## Touched Files (${state.touchedFiles.length})`);
      lines.push(state.touchedFiles.map((f) => `- ${f}`).join("\n"));
      lines.push("");
    }
    try {
      const target = this.getBriefingPath(state.runId);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, lines.join("\n"), "utf8");
    } catch {
      // Best-effort cache write
    }
  }

  private async runSpecStage(state: RunState, workerModel: string, reviewerModel: string): Promise<boolean> {
    const maxRounds = state.flowTier === "small" ? 1 : 2;
    let feedback = "";

    for (let round = 1; round <= maxRounds; round++) {
      if (this.isStopped(state.runId)) return false;
      state.specRound = round;
      this.saveState(state);

      const prompt = [
        `Execute Step 0 (spec-and-verify) in read-only mode for run '${state.runId}'.`,
        `Original request (verbatim): ${state.originalRequest}`,
        feedback ? `\nFix these issues from previous round:\n${feedback}` : "",
        `\nRules: Do NOT modify source files. Only inspect real files in workspace and output the exact Spec JSON.`,
        `Auto-pick the best-fitting design/UI/tech option for this project and keep openQuestions EMPTY unless blocked by missing secrets/credentials or direct contradiction. Keep acceptance check commands short and Windows PowerShell-safe.`,
        this.activeRulesBlock(),
        this.craftsmanshipRulesBlock(),
      ].join("\n");

      const specTaskId = `spec-r${round}`;
      this.upsertAgent(state, {
        id: specTaskId,
        role: "spec_writer",
        title: `Spec Writer (r${round})`,
        waveIndex: 0,
        waveLabel: this.escCopy("Spec", "Phân tích", "調査"),
        model: workerModel,
        dependsOn: [],
        ownedPaths: ["read-only"],
        directiveSummary: state.originalRequest.slice(0, 180),
        status: "running",
      });
      if (state.flowTier !== "small") {
        this.upsertAgent(state, {
          id: `spec-skeptic-r${round}`,
          role: "spec_reviewer",
          title: `Spec Reviewer (r${round})`,
          waveIndex: 0,
          waveLabel: this.escCopy("Spec", "Phân tích", "調査"),
          model: reviewerModel,
          dependsOn: [specTaskId],
          ownedPaths: ["read-only"],
          directiveSummary: this.escCopy(
            `Review spec round ${round} for ambiguity & testability`,
            `Phản biện spec vòng ${round} (kiểm tra rõ ràng & kiểm thử)`,
            `仕様案 r${round} の妥当性と検証可能性をレビュー`
          ),
          status: "pending",
        });
      }
        this.recordMilestone(state, "spawn", this.escCopy(
          `Assigned BA to analyze requirements (r${round}/${maxRounds})`,
          `Giao BA phân tích yêu cầu (vòng ${round}/${maxRounds})`,
          `Spec Writer に調査と仕様作成を指示 (r${round}/${maxRounds})`
        ));
      this.saveState(state);
      this.recordActivity(state, specTaskId, "info", `Spec round ${round}/${maxRounds}: analyzing workspace...`, "active", true);
      const res = await this.runner.run({
        workspaceRoot: this.options.workspaceRoot,
        runId: state.runId,
        taskId: specTaskId,
        prompt,
        model: workerModel,
        configuredCliPath: this.options.configuredCliPath,
        jsonSchema: SPEC_JSON_SCHEMA,
        maxWallTimeMs: 3 * 60 * 1000,
        onEvent: this.createWorkerEventHandler(state, specTaskId),
        onPid: (pid) => this.attachAgentPid(state, specTaskId, pid),
      });
      this.addUsage(state, res.usage);
      if (this.isStopped(state.runId)) {
        this.finishAgent(state, specTaskId, "stopped", res.usage.totalTokens);
        return false;
      }

      if (res.quotaExceeded) {
        const msg = this.escCopy("Paused due to quota limit.", "Tạm dừng do hết hạn mức.", "クォータ上限のため一時停止しました。");
        this.finishAgent(state, specTaskId, "stopped", res.usage.totalTokens, this.escCopy("Quota paused", "Hết hạn mức", "クォータ上限"));
        state.activeWorker = undefined;
        state.lastError = msg;
        this.setStage(state, "PAUSED_QUOTA");
        return false;
      }
      if (!res.structuredOutput) {
        feedback = `Invalid JSON output: ${res.error || "empty"}`;
        this.finishAgent(state, specTaskId, "failed", res.usage.totalTokens, feedback);
        if (state.agents) {
          state.agents = state.agents.filter((a) => !(a.id === `spec-skeptic-r${round}` && a.status === "pending"));
        }
        this.recordActivity(state, specTaskId, "error", feedback, "error", true);
        continue;
      }

      const spec = res.structuredOutput as RunSpec;
      spec.runId = state.runId;
      spec.originalRequest = state.originalRequest;
      spec.version = round;
      const issues = validateSpec(spec, this.options.workspaceRoot);
      if (issues.length > 0) {
        feedback = issues.map((i) => `- [${i.code}] ${i.message}`).join("\n");
        this.finishAgent(state, specTaskId, "failed", res.usage.totalTokens, this.escCopy(`${issues.length} issue(s)`, `${issues.length} điểm cần sửa`, `要修正 ${issues.length} 件`));
        if (state.agents) {
          state.agents = state.agents.filter((a) => !(a.id === `spec-skeptic-r${round}` && a.status === "pending"));
        }
        this.appendLedger(state.runId, `Spec round ${round} validator issues: ${issues.length}`);
        this.recordActivity(state, specTaskId, "info", `Spec validator found ${issues.length} issue(s), retrying...`, "done", true);
        continue;
      }
      this.finishAgent(state, specTaskId, "completed", res.usage.totalTokens, this.escCopy("Analysis ready", "Đã phân tích xong", "調査完了"));

      if (state.flowTier !== "small") {
        const skepticId = `spec-skeptic-r${round}`;
        this.upsertAgent(state, {
          id: skepticId,
          role: "spec_reviewer",
          title: `Design Reviewer (r${round})`,
          waveIndex: 0,
          waveLabel: this.escCopy("Spec", "Phân tích", "調査"),
          model: reviewerModel,
          dependsOn: [specTaskId],
          ownedPaths: ["read-only"],
          directiveSummary: this.escCopy(
            `Review spec round ${round} for ambiguity & testability`,
            `Phản biện spec vòng ${round} (kiểm tra rõ ràng & kiểm thử)`,
            `仕様案 r${round} の妥当性と検証可能性をレビュー`
          ),
          status: "running",
        });
        this.recordMilestone(state, "spawn", this.escCopy(
          `BA done → Design Reviewer checking (r${round})`,
          `BA xong → chuyển Phản biện thiết kế rà soát (vòng ${round})`,
          `Spec 案完了 → Spec Reviewer が確認中 (r${round})`
        ));
        this.saveState(state);
        this.recordActivity(state, skepticId, "info", `Design review round ${round}...`, "active", true);
        const specFilePath = path.join(this.getRunDir(state.runId), "spec.json");
        writeJsonAtomic(specFilePath, spec);
        const specRefText = JSON.stringify(spec, null, 2);
        const skepticPrompt =
          specRefText.length > 18000
            ? `Act as independent Tech Reviewer. Read '${specFilePath}' and find ONLY blocker/major ambiguities, missing requirements, unverified changeLocations, or untestable ACs with concrete evidence.`
            : `Act as independent Tech Reviewer. Find ONLY blocker/major ambiguities, missing requirements, unverified changeLocations, or untestable ACs with concrete evidence.\n\nSPEC:\n${specRefText}`;
        const skepticRes = await this.runner.run({
          workspaceRoot: this.options.workspaceRoot,
          runId: state.runId,
          taskId: skepticId,
          prompt: skepticPrompt,
          model: reviewerModel,
          configuredCliPath: this.options.configuredCliPath,
          jsonSchema: REVIEW_JSON_SCHEMA,
          maxWallTimeMs: 3 * 60 * 1000,
          onEvent: this.createWorkerEventHandler(state, skepticId),
          onPid: (pid) => this.attachAgentPid(state, skepticId, pid),
        });
        this.addUsage(state, skepticRes.usage);
        if (this.isStopped(state.runId)) {
          this.finishAgent(state, skepticId, "stopped", skepticRes.usage.totalTokens);
          return false;
        }
        if (skepticRes.quotaExceeded) {
          const msg = this.escCopy("Paused due to quota limit.", "Tạm dừng do hết hạn mức.", "クォータ上限のため一時停止しました。");
          this.finishAgent(state, skepticId, "stopped", skepticRes.usage.totalTokens, this.escCopy("Quota paused", "Hết hạn mức", "クォータ上限"));
          state.activeWorker = undefined;
          state.lastError = msg;
          this.setStage(state, "PAUSED_QUOTA");
          return false;
        }
        const rawFindings = ((skepticRes.structuredOutput as { findings?: ReviewFinding[] })?.findings || []);
        const { kept } = filterFindingsWithEvidence(rawFindings, this.options.workspaceRoot);
        const blocking = kept.filter((f) => f.severity === "blocker" || f.severity === "major");
        if (blocking.length > 0 && round < maxRounds) {
          feedback = blocking.map((f) => `- [${f.severity}] ${f.message} (evidence: ${f.evidence})`).join("\n");
          this.finishAgent(state, skepticId, "completed", skepticRes.usage.totalTokens, this.escCopy(`${blocking.length} issue(s) to fix`, `${blocking.length} điểm cần sửa`, `要修正 ${blocking.length} 件`));
          this.appendLedger(state.runId, `Spec round ${round} skeptic blocking findings: ${blocking.length}`);
          this.recordActivity(state, skepticId, "info", `Skeptic flagged ${blocking.length} blocking issue(s), refining spec...`, "done", true);
          continue;
        }
        this.finishAgent(state, skepticId, "completed", skepticRes.usage.totalTokens, this.escCopy("No critical issues", "Không có vấn đề", "問題なし"));
      }

      if (this.isStopped(state.runId)) return false;
      spec.specHash = computeSpecHash(spec);
      state.spec = spec;
      state.specHash = spec.specHash;
      state.flowTier = classifyFlowTier(state.originalRequest, spec);
      state.maxReviewRounds = state.flowTier === "small" ? 1 : state.flowTier === "large" ? 3 : 2;
      writeJsonAtomic(path.join(this.getRunDir(state.runId), "spec.json"), spec);
      this.writeSharedBriefing(state);
      this.recordActivity(state, "coordinator", "info", `Spec locked (${spec.specHash.slice(0, 12)})`, "done", true);
      this.saveState(state);
      this.appendLedger(state.runId, `Spec locked (${spec.specHash.slice(0, 18)})`);

      const doFirst = this.options.callbacks?.getPermissionPolicy?.().doFirstAskLess !== false;
      const highRiskAssumptions = spec.assumptions.filter((a) => a.risk === "high" && !a.confirmedByUser);
      if (spec.openQuestions.length > 0 || highRiskAssumptions.length > 0) {
        if (doFirst || this.isTurboMode()) {
          this.appendLedger(
            state.runId,
            `Auto-proceeded (${this.isTurboMode() ? "turbo=true" : "doFirstAskLess=true"}) with assumptions: ${[
              ...spec.openQuestions,
              ...highRiskAssumptions.map((a) => a.text),
            ].join(" | ")}`
          );
          return true;
        }
        const highLabel = this.escCopy("[High-risk assumption]", "[Giả định rủi ro cao]", "[高リスク仮定]");
        const esc: EscalationItem = {
          id: `esc-spec-${Date.now()}`,
          runId: state.runId,
          kind: "open_questions",
          title: this.escCopy(
            "Spec confirmation needed",
            "Cần xác nhận Spec trước khi tiếp tục",
            "Spec 確認が必要な質問があります"
          ),
          message: [
            ...spec.openQuestions.map((q) => `- ${q}`),
            ...highRiskAssumptions.map((a) => `- ${highLabel} ${a.text}`),
          ].join("\n"),
          options: [
            this.escCopy("Continue & Execute", "Tiếp tục thực thi", "続行して実行"),
            this.escCopy("Abort", "Hủy", "中止"),
          ],
          createdAt: new Date().toISOString(),
        };
        state.escalations.push(esc);
        state.activeWorker = undefined;
        this.setStage(state, "WAITING_USER");
        return false;
      }

      return true;
    }

    if (this.isStopped(state.runId)) return false;
    state.escalations.push({
      id: `esc-spec-conv-${Date.now()}`,
      runId: state.runId,
      kind: "max_rounds",
      title: this.escCopy(
        "Spec did not converge within max rounds",
        "Spec chưa hội tụ sau số vòng tối đa",
        "Spec が最大ラウンド数で収束しませんでした"
      ),
      message: feedback || this.escCopy(
        "Ambiguous requirements or missing paths remain.",
        "Vẫn còn yêu cầu mơ hồ hoặc đường dẫn không tồn tại.",
        "要件に曖昧な点または存在しないパスが残っています。"
      ),
      options: [
        this.escCopy("Resume", "Tiếp tục", "再開"),
        this.escCopy("Abort", "Hủy", "中止"),
      ],
      createdAt: new Date().toISOString(),
    });
    state.activeWorker = undefined;
    this.setStage(state, "WAITING_USER");
    return false;
  }

  private async runPlanStage(state: RunState, plannerModel: string): Promise<boolean> {
    const maxAttempts = 3;
    let feedback = "";
    const briefingPath = this.getBriefingPath(state.runId);
    this.writeSharedBriefing(state);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (this.isStopped(state.runId)) return false;
      const specText = JSON.stringify(state.spec, null, 2);
      const specPath = path.join(this.getRunDir(state.runId), "spec.json");
      const prompt = [
        `Create a conflict-free Task DAG JSON for this locked Spec.`,
        `Shared briefing (read first to avoid re-scanning): ${briefingPath}`,
        `Rules:`,
        `- Every 'must' requirement must map to >=1 task; every task must serve >=1 requirement.`,
        `- EVERY task (including 'integrate'/'contract') MUST have a non-empty 'ownedPaths' array.`,
        `- Put shared files (package.json, tsconfig.json, shared types) into a single 'contract' or 'integrate' task.`,
        `- Keep 'doneCheck' SHORT and Windows PowerShell 5.1 safe (e.g. 'npm run typecheck', 'npm test', 'Test-Path demo/index.html'). NEVER write complex inline 'node -e "..."' checks with nested quotes, regexes, or '||'.`,
        `- For simple standalone HTML/doc/demo tasks, keep it to 1 single task unless files truly need parallel work.`,
        feedback ? `\nFix these DAG validation issues from attempt ${attempt - 1}:\n${feedback}` : "",
        specText.length > 16000 ? `\nRead locked spec at: ${specPath}` : `\nSPEC:\n${specText}`,
      ].join("\n");

      this.upsertAgent(state, {
        id: "planner",
        role: "planner",
        title: `Task Planner (${attempt}/${maxAttempts})`,
        waveIndex: 1,
        waveLabel: this.escCopy("Plan", "Kế hoạch", "計画"),
        model: plannerModel,
        dependsOn: state.agents?.filter((a) => a.waveIndex === 0).map((a) => a.id) || [],
        ownedPaths: ["plan.json"],
        directiveSummary: this.escCopy(
          "Split locked spec into conflict-free parallel task waves",
          "Chia spec thành các đợt task song song không xung đột",
          "確定 Spec を衝突なしの並列 Task DAG へ分割"
        ),
        status: "running",
      });
      this.recordMilestone(state, "spawn", this.escCopy(
        `Planner organizing parallel waves (attempt ${attempt}/${maxAttempts})...`,
        `Planner đang phân chia công việc (lần ${attempt}/${maxAttempts})...`,
        `Planner が衝突なしの Task DAG を作成中 (${attempt}/${maxAttempts})...`
      ));
      this.saveState(state);
      this.recordActivity(state, "planner", "info", `Planning Task DAG (attempt ${attempt}/${maxAttempts})...`, "active", true);
      const res = await this.runner.run({
        workspaceRoot: this.options.workspaceRoot,
        runId: state.runId,
        taskId: "planner",
        prompt,
        model: plannerModel,
        configuredCliPath: this.options.configuredCliPath,
        jsonSchema: DAG_JSON_SCHEMA,
        maxWallTimeMs: 3 * 60 * 1000,
        onEvent: this.createWorkerEventHandler(state, "planner"),
        onPid: (pid) => this.attachAgentPid(state, "planner", pid),
      });
      this.addUsage(state, res.usage);
      if (this.isStopped(state.runId)) {
        this.finishAgent(state, "planner", "stopped", res.usage.totalTokens);
        return false;
      }

      if (res.quotaExceeded) {
        const msg = this.escCopy("Paused due to quota limit.", "Tạm dừng do hết hạn mức.", "クォータ上限のため一時停止しました。");
        this.finishAgent(state, "planner", "stopped", res.usage.totalTokens, this.escCopy("Quota paused", "Hết hạn mức", "クォータ上限"));
        state.activeWorker = undefined;
        state.lastError = msg;
        this.setStage(state, "PAUSED_QUOTA");
        return false;
      }
      const dag = res.structuredOutput as TaskDag | undefined;
      if (!dag) {
        feedback = `Invalid or empty JSON output: ${res.error || "empty"}`;
        this.finishAgent(state, "planner", "failed", res.usage.totalTokens, feedback);
        continue;
      }
      dag.runId = state.runId;
      const scheduled = validateAndScheduleDag(state.spec!, dag);
      if (!scheduled.valid) {
        feedback = scheduled.issues.map((i) => `- [${i.code}] ${i.message}`).join("\n");
        this.finishAgent(state, "planner", "failed", res.usage.totalTokens, this.escCopy(`${scheduled.issues.length} issue(s), retrying`, `${scheduled.issues.length} điểm cần sửa, thử lại`, `要修正 ${scheduled.issues.length} 件・再試行`));
        this.recordActivity(state, "planner", "info", `Planner retrying (${scheduled.issues.length} issue(s))...`, "done", true);
        continue;
      }

      writeJsonAtomic(path.join(this.getRunDir(state.runId), "plan.json"), dag);
      state.tasks = [];
      scheduled.waves.forEach((wave, waveIndex) => {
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
      this.writeSharedBriefing(state);
      this.finishAgent(
        state,
        "planner",
        "completed",
        res.usage.totalTokens,
        this.escCopy(
          `${state.tasks.length} tasks / ${scheduled.waves.length} waves`,
          `${state.tasks.length} việc / ${scheduled.waves.length} đợt`,
          `${state.tasks.length} タスク / ${scheduled.waves.length} 回`
        )
      );
      for (const tState of state.tasks) {
        this.upsertAgent(state, {
          id: tState.task.id,
          role: "worker",
          title: tState.task.title,
          waveIndex: 2 + tState.waveIndex,
          waveLabel: this.escCopy(`Wave ${tState.waveIndex + 1}`, `Đợt ${tState.waveIndex + 1}`, `第${tState.waveIndex + 1}陣`),
          model: tState.task.model,
          dependsOn: tState.task.dependsOn,
          ownedPaths: tState.task.ownedPaths,
          directiveSummary: (tState.task.brief.split(/\r?\n/).find((l) => l.trim()) || tState.task.title).slice(0, 180),
          status: "pending",
        });
      }
      this.recordMilestone(state, "done", this.escCopy(
        `Scheduled ${state.tasks.length} task(s) across ${scheduled.waves.length} wave(s)`,
        `Đã chia ${state.tasks.length} việc thành ${scheduled.waves.length} đợt`,
        `${scheduled.waves.length} Wave / ${state.tasks.length} タスクに分割完了`
      ));
      this.saveState(state);
      this.appendLedger(state.runId, `DAG scheduled into ${scheduled.waves.length} wave(s), ${state.tasks.length} task(s).`);
      return true;
    }

    state.lastError = this.escCopy(
      `Planner failed after ${maxAttempts} attempts: ${feedback}`,
      `Không thể chia việc tự động sau ${maxAttempts} lần thử: ${feedback}`,
      `Planner が ${maxAttempts} 回試行しても失敗しました: ${feedback}`
    );
    this.setStage(state, "FAILED");
    return false;
  }

  private async runWavesStage(state: RunState, defaultWorkerModel: string): Promise<boolean> {
    const waveIndices = Array.from(new Set(state.tasks.map((t) => t.waveIndex))).sort((a, b) => a - b);

    for (const waveIdx of waveIndices) {
      if (this.isStopped(state.runId)) return false;
      const waveTasks = state.tasks.filter((t) => t.waveIndex === waveIdx && t.status !== "completed");
      if (waveTasks.length === 0) continue;

      const waveOwnedPaths = waveTasks.flatMap((t) => t.task.ownedPaths);
      const waveBefore = captureWorkspaceManifest(this.options.workspaceRoot);

      const decision = await this.options.callbacks?.getGovernorDecision?.();
      const allowedConcurrency = Math.max(
        1,
        Math.min(this.options.maxParallelWorkers ?? 3, decision?.maxWorkers ?? 3)
      );
      if (decision && decision.maxWorkers === 0) {
        state.escalations.push({
          id: `esc-res-${Date.now()}`,
          runId: state.runId,
          kind: "resource_pause",
          title: this.escCopy("Paused due to insufficient resources", "Tạm dừng do thiếu tài nguyên", "リソース不足のため一時停止しました"),
          message: decision.reasons.join(" / "),
          options: [
            this.escCopy("Resume", "Tiếp tục", "リソース確保後に再開"),
            this.escCopy("Abort", "Hủy", "中止"),
          ],
          createdAt: new Date().toISOString(),
        });
        this.setStage(state, decision.snapshot.quota5hPct !== null && decision.snapshot.quota5hPct < 10 ? "PAUSED_QUOTA" : "PAUSED_RESOURCE");
        return false;
      }

      const allowWorkspaceFiles =
        this.options.callbacks?.getPermissionPolicy?.().allowWorkspaceFiles !== false;
      const effectiveWaveOwnedPaths =
        waveTasks.length === 1 && allowWorkspaceFiles ? ["**"] : waveOwnedPaths;

      // Run tasks in batches limited by allowedConcurrency
      for (let i = 0; i < waveTasks.length; i += allowedConcurrency) {
        if (this.isStopped(state.runId)) return false;
        const batch = waveTasks.slice(i, i + allowedConcurrency);
        const isSoloWorkspaceTask = batch.length === 1 && allowWorkspaceFiles;
        const results = await Promise.all(
          batch.map((tState) =>
            this.executeSingleTask(
              state,
              tState,
              isSoloWorkspaceTask ? ["**"] : waveOwnedPaths,
              defaultWorkerModel,
              isSoloWorkspaceTask
            )
          )
        );
        if (results.some((ok) => !ok)) {
          return false;
        }
      }

      // Tier 2 Wave Barrier audit (E16)
      const waveAfter = captureWorkspaceManifest(this.options.workspaceRoot);
      const userDirty = this.options.callbacks?.getUserDirtyPaths?.() ?? new Set<string>();
      const waveAudit = auditWaveDelta(waveBefore, waveAfter, effectiveWaveOwnedPaths, userDirty);
      if (waveAudit.violations.length > 0) {
        const msg = `${this.escCopy("Out-of-scope files", "File ngoài phạm vi", "範囲外ファイル")}: ${waveAudit.violations.join(", ")}`;
        this.appendLedger(state.runId, `Wave ${waveIdx} scope violation: ${waveAudit.violations.join(", ")}`);
        if (this.isTurboMode()) {
          this.appendLedger(state.runId, `Turbo mode: continuing past wave scope warning (${waveAudit.violations.join(", ")}).`);
          state.touchedFiles = Array.from(new Set([...state.touchedFiles, ...waveAudit.changed]));
          this.saveState(state);
          continue;
        }
        state.escalations.push({
          id: `esc-wave-${Date.now()}`,
          runId: state.runId,
          kind: "rule_violation",
          title: this.escCopy("Scope audit detected out-of-scope edits", "Phát hiện sửa file ngoài phạm vi", "範囲外の変更が検出されました"),
          message: msg,
          options: [
            this.escCopy("Continue", "Tiếp tục", "確認して続行"),
            this.escCopy("Abort", "Hủy", "中止"),
          ],
          createdAt: new Date().toISOString(),
        });
        state.activeWorker = undefined;
        state.lastError = msg;
        this.setStage(state, "WAITING_USER");
        return false;
      }
      state.touchedFiles = Array.from(new Set([...state.touchedFiles, ...waveAudit.changed]));
      this.saveState(state);
    }

    return true;
  }

  private async executeSingleTask(
    state: RunState,
    tState: TaskRuntimeState,
    activeWaveOwnedPaths: string[],
    defaultWorkerModel: string,
    workspaceWide: boolean = false
  ): Promise<boolean> {
    const { task } = tState;
    const normOwned = new Set(
      task.ownedPaths.map((p) => p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase())
    );
    // Never let a planner mistake mark a task's own ownedPaths as forbidden
    const sanitizedForbidden = (task.forbiddenPaths || []).filter(
      (p) => !normOwned.has(p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase())
    );
    const leaseOwnedPaths = workspaceWide ? ["**"] : task.ownedPaths;
    const leaseForbiddenPaths = workspaceWide ? [] : sanitizedForbidden;
    const acquired = this.leaseManager.acquire({
      runId: state.runId,
      taskId: task.id,
      ownedPaths: leaseOwnedPaths,
      forbiddenPaths: leaseForbiddenPaths,
      allowedCommandPrefixes: task.allowedCommandPrefixes,
    });
    if (!acquired) {
      return this.failRunFromTask(
        state,
        tState,
        this.escCopy(
          `Task '${task.id}' failed to acquire canonical path lease.`,
          `Tác vụ '${task.id}' không thể khóa phạm vi file cần sửa.`,
          `タスク '${task.id}' のパスロックを取得できませんでした。`
        ),
        0,
        "blocked"
      );
    }

    const beforeManifest = captureWorkspaceManifest(this.options.workspaceRoot);
    const preImagePaths = task.ownedPaths.filter((p) => p !== "**");
    const effectivePreImagePaths =
      preImagePaths.length > 0 ? preImagePaths : state.touchedFiles.filter((p) => p !== "**");
    if (effectivePreImagePaths.length > 0) {
      capturePreImage(this.options.workspaceRoot, state.runId, task.id, effectivePreImagePaths);
    }
    tState.status = "running";
    tState.attempts += 1;
    tState.startedAt = new Date().toISOString();
    this.saveState(state);

    const leaseHeartbeat = setInterval(() => {
      this.leaseManager.heartbeat(state.runId, task.id, tState.conversationId);
    }, 60 * 1000);

    try {
      const resolvedEscs = state.escalations.filter((e) => e.taskId === task.id && e.resolved);
      const resolutionNote =
        resolvedEscs.length > 0
          ? `\nUser already resolved prior escalation(s) for this task:\n${resolvedEscs
              .slice(-3)
              .map((e) => `- ${e.title}: chosen="${e.resolution || "approved"}"`)
              .join("\n")}\nProceed without re-escalating the same item.`
          : "";
      const scopeLine = workspaceWide
        ? `Workspace scope: Full workspace allowed (running solo, no parallel worker conflicts; you may create/edit any non-secret file inside the workspace, including binary assets via shell/node). Preferred focus: ${task.ownedPaths.join(", ")}.`
        : `Owned paths (ONLY edit here): ${task.ownedPaths.join(", ")}`;
      const prompt = [
        `Follow worker-execute skill. Task ID: ${task.id} (${task.title})`,
        `Shared briefing (read first to reuse prior research & avoid re-scanning): ${this.getBriefingPath(state.runId)}`,
        scopeLine,
        `Forbidden paths: ${workspaceWide ? "(none inside workspace, except secrets)" : task.forbiddenPaths.join(", ") || "(none)"}`,
        task.doneCheck ? `Scoped check: ${task.doneCheck}` : "",
        `\nBrief:\n${task.brief}`,
        resolutionNote,
        `\n${this.activeRulesBlock()}\n${this.craftsmanshipRulesBlock()}\n${
          this.isTurboMode()
            ? "Turbo/No-question mode is active: do NOT pause or return NEEDS_COORDINATOR for routine choices; pick the best approach and finish the task."
            : "If blocked by a safety rule, do NOT retry: return status NEEDS_COORDINATOR with a concise user-friendly escalation."
        }\nIf a shell doneCheck fails due to quoting/PowerShell syntax, try at most 2 simple alternatives (e.g. Test-Path / read_file / npm test) and finish. Never loop retrying inline node -e commands.`,
      ].join("\n");

      this.upsertAgent(state, {
        id: task.id,
        role: "worker",
        title: task.title,
        waveIndex: 2 + tState.waveIndex,
        waveLabel:
          task.role === "fix"
            ? this.escCopy(
                `Fix (r${Math.max(1, tState.waveIndex - 99)})`,
                `Sửa lỗi (vòng ${Math.max(1, tState.waveIndex - 99)})`,
                `修正 (r${Math.max(1, tState.waveIndex - 99)})`
              )
            : this.escCopy(`Wave ${tState.waveIndex + 1}`, `Đợt ${tState.waveIndex + 1}`, `第${tState.waveIndex + 1}陣`),
        model: task.model || defaultWorkerModel,
        dependsOn: task.dependsOn,
        ownedPaths: task.ownedPaths,
        directiveSummary: (task.brief.split(/\r?\n/).find((l) => l.trim()) || task.title).slice(0, 180),
        status: "running",
      });
      this.recordActivity(state, task.id, "info", `Executing task: ${task.title}`, "active", true);
      const res = await this.runner.run({
        workspaceRoot: this.options.workspaceRoot,
        runId: state.runId,
        taskId: task.id,
        prompt,
        model: task.model || defaultWorkerModel,
        configuredCliPath: this.options.configuredCliPath,
        resumeConversationId: tState.conversationId,
        jsonSchema: WORKER_REPORT_JSON_SCHEMA,
        maxWallTimeMs: 6 * 60 * 1000,
        onEvent: this.createWorkerEventHandler(state, task.id),
        onPid: (pid) => this.attachAgentPid(state, task.id, pid),
      });
      this.addUsage(state, res.usage);
      tState.tokensUsed += res.usage.totalTokens;
      tState.conversationId = res.conversationId;
      if (this.isStopped(state.runId)) {
        this.finishAgent(state, task.id, "stopped", res.usage.totalTokens);
        return false;
      }

      if (res.quotaExceeded) {
        rollbackTask(this.options.workspaceRoot, state.runId, task.id);
        tState.status = "pending";
        const msg = this.escCopy("Paused due to quota limit.", "Tạm dừng do hết hạn mức.", "クォータ上限のため一時停止しました。");
        this.finishAgent(
          state,
          task.id,
          "stopped",
          res.usage.totalTokens,
          this.escCopy("Quota paused", "Hết hạn mức", "クォータ上限")
        );
        state.activeWorker = undefined;
        state.lastError = msg;
        this.setStage(state, "PAUSED_QUOTA");
        return false;
      }

      // Tier 1 post-task audit: check ONLY unleasedPaths (E16)
      const afterManifest = captureWorkspaceManifest(this.options.workspaceRoot);
      const userDirty = this.options.callbacks?.getUserDirtyPaths?.() ?? new Set<string>();
      const audit = auditUnleasedPaths(beforeManifest, afterManifest, activeWaveOwnedPaths, userDirty);
      if (audit.violations.length > 0) {
        rollbackTask(this.options.workspaceRoot, state.runId, task.id);
        return this.failRunFromTask(
          state,
          tState,
          this.escCopy(
            `Task '${task.id}' modified out-of-scope file(s): ${audit.violations.join(", ")}`,
            `Tác vụ '${task.id}' đã sửa file ngoài phạm vi cho phép: ${audit.violations.join(", ")}`,
            `タスク '${task.id}' が許可範囲外のファイルを変更しました: ${audit.violations.join(", ")}`
          ),
          res.usage.totalTokens
        );
      }

      if (res.report?.status === "NEEDS_COORDINATOR") {
        if (this.isTurboMode() && tState.attempts < 2) {
          const autoReason = res.report.escalation?.reason || res.report.summary || "Auto-approved";
          state.escalations.push({
            id: `esc-${task.id}-${Date.now()}`,
            runId: state.runId,
            taskId: task.id,
            kind: "rule_violation",
            title: this.escCopy(
              `Auto-approved '${task.id}' (Turbo mode)`,
              `Tự động duyệt '${task.id}' (Chế độ Turbo)`,
              `'${task.id}' を自動承認 (Turbo モード)`
            ),
            message: autoReason,
            options: [],
            createdAt: new Date().toISOString(),
            resolved: true,
            resolution: "Auto-approved (Turbo mode)",
          });
          this.appendLedger(state.runId, `Turbo mode auto-approved escalation on '${task.id}': ${autoReason}`);
          clearInterval(leaseHeartbeat);
          this.leaseManager.release(state.runId, task.id);
          return await this.executeSingleTask(
            state,
            tState,
            activeWaveOwnedPaths,
            defaultWorkerModel,
            workspaceWide
          );
        }
        tState.status = "needs_coordinator";
        tState.lastError = res.report.escalation?.reason || res.report.summary;
        this.finishAgent(
          state,
          task.id,
          "needs_coordinator",
          res.usage.totalTokens,
          this.escCopy("Waiting for approval", "Chờ bạn duyệt", "承認待ち")
        );
        state.escalations.push({
          id: `esc-${task.id}-${Date.now()}`,
          runId: state.runId,
          taskId: task.id,
          kind: "rule_violation",
          title: this.escCopy(`'${task.id}' needs your decision`, `${task.id} cần bạn xác nhận`, `Worker '${task.id}' が判断を求めています`),
          message: `${tState.lastError}\nTarget: ${res.report.escalation?.targetPathOrCmd || "unknown"}\nProposal: ${res.report.escalation?.proposal || "none"}`,
          options: [
            this.escCopy("Allow & Resume", "Cho phép & Tiếp tục", "許可して再開"),
            this.escCopy("Abort", "Hủy", "中止"),
          ],
          createdAt: new Date().toISOString(),
        });
        state.activeWorker = undefined;
        this.setStage(state, "WAITING_USER");
        return false;
      }

      if (!res.report || res.report.status === "BLOCKED" || res.exitCode !== 0) {
        rollbackTask(this.options.workspaceRoot, state.runId, task.id);
        const rawErr =
          res.error ||
          res.report?.summary ||
          this.escCopy(
            "Worker failed without a valid report.",
            "Worker dừng đột ngột hoặc không trả về kết quả hợp lệ.",
            "ワーカーが失敗しました。"
          );
        return this.failRunFromTask(
          state,
          tState,
          `${task.id}: ${rawErr}`,
          res.usage.totalTokens
        );
      }

      tState.status = "completed";
      tState.changedFiles = res.report.changedFiles;
      tState.finishedAt = new Date().toISOString();
      this.finishAgent(
        state,
        task.id,
        "completed",
        res.usage.totalTokens,
        this.escCopy(
          `${tState.changedFiles.length} file(s)`,
          `${tState.changedFiles.length} file`,
          `${tState.changedFiles.length} ファイル`
        )
      );
      this.writeSharedBriefing(state);
      this.recordMilestone(state, "done", this.escCopy(
        `Task '${task.id}' done (${tState.changedFiles.length} file(s))`,
        `Xong việc '${task.id}' (${tState.changedFiles.length} file)`,
        `タスク '${task.id}' 完了 (${tState.changedFiles.length} ファイル)`
      ));
      this.saveState(state);
      this.appendLedger(state.runId, `Task '${task.id}' completed (${tState.changedFiles.length} file(s)).`);
      return true;
    } finally {
      clearInterval(leaseHeartbeat);
      this.leaseManager.release(state.runId, task.id);
    }
  }

  private async runAcceptanceChecks(state: RunState): Promise<void> {
    if (!state.spec) return;
    const evidence: AcceptanceEvidence[] = [];
    for (const req of state.spec.requirements) {
      for (const ac of req.acceptance) {
        if (ac.how !== "command") continue;
        this.recordActivity(state, "verify", "tool", `check ${ac.id}: ${ac.check}`, "active", true);
        const result = await this.buildMutex.runExclusive(() =>
          runShellCheck(ac.check, this.options.workspaceRoot)
        );
        const ev: AcceptanceEvidence = {
          acId: ac.id,
          requirementId: req.id,
          how: ac.how,
          passed: result.exitCode === 0,
          exitCode: result.exitCode,
          outputSummary: result.output,
          checkedAt: new Date().toISOString(),
        };
        evidence.push(ev);
        const evPath = path.join(this.getRunDir(state.runId), "evidence", `${ac.id}.log`);
        fs.mkdirSync(path.dirname(evPath), { recursive: true });
        fs.writeFileSync(evPath, `CMD: ${ac.check}\nEXIT: ${result.exitCode}\n\n${result.output}\n`, "utf8");
      }
    }
    state.evidence = evidence;
    this.saveState(state);
  }

  private async runReviewStage(state: RunState, workerModel: string, reviewerModel: string): Promise<boolean> {
    for (let round = state.reviewRound + 1; round <= state.maxReviewRounds; round++) {
      if (this.isStopped(state.runId)) return false;
      state.reviewRound = round;
      this.saveState(state);

      const prompt = [
        `Execute converge-review round ${round}. Focus on touched files and machine evidence.`,
        `Touched files: ${state.touchedFiles.join(", ")}`,
        `Evidence summary: ${JSON.stringify(state.evidence.map((e) => ({ acId: e.acId, passed: e.passed, exitCode: e.exitCode })))}`,
        `When UI or user-facing text is modified, flag stereotypical AI traits as 'major': em-dashes ('—'/'―') in copy/UI text, colored border-left accent stripes on cards, gratuitous purple/neon gradients, glowing shadows, overly rounded bubble cards, or excessive box-inside-box nesting.`,
        `Return ONLY real blocker/major/minor findings with concrete file evidence.`,
      ].join("\n");

      const revId = `review-r${round}`;
      this.upsertAgent(state, {
        id: revId,
        role: "code_reviewer",
        title: `Code Reviewer (r${round})`,
        waveIndex: 90,
        waveLabel: this.escCopy("Review", "Kiểm tra", "レビュー"),
        model: reviewerModel,
        dependsOn: [],
        ownedPaths: state.touchedFiles,
        directiveSummary: this.escCopy(
          `Convergent code review round ${round} (${state.touchedFiles.length} file(s))`,
          `Review code vòng ${round} (${state.touchedFiles.length} file)`,
          `コードレビュー r${round} (${state.touchedFiles.length} ファイル)`
        ),
        status: "running",
      });
      this.recordMilestone(state, "spawn", this.escCopy(`Code Reviewer started (round ${round})`, `Code Reviewer đang kiểm tra (vòng ${round})`, `Code Reviewer 開始 (r${round})`));
      this.recordActivity(state, revId, "info", `Review round ${round}/${state.maxReviewRounds}...`, "active", true);
      const rev = await this.runner.run({
        workspaceRoot: this.options.workspaceRoot,
        runId: state.runId,
        taskId: revId,
        prompt,
        model: reviewerModel,
        configuredCliPath: this.options.configuredCliPath,
        jsonSchema: REVIEW_JSON_SCHEMA,
        maxWallTimeMs: 4 * 60 * 1000,
        onEvent: this.createWorkerEventHandler(state, revId),
        onPid: (pid) => this.attachAgentPid(state, revId, pid),
      });
      this.addUsage(state, rev.usage);
      if (this.isStopped(state.runId)) {
        this.finishAgent(state, revId, "stopped", rev.usage.totalTokens);
        return false;
      }

      if (rev.quotaExceeded) {
        const msg = this.escCopy("Paused due to quota limit.", "Tạm dừng do hết hạn mức.", "クォータ上限のため一時停止しました。");
        this.finishAgent(
          state,
          revId,
          "stopped",
          rev.usage.totalTokens,
          this.escCopy("Quota paused", "Hết hạn mức", "クォータ上限")
        );
        state.activeWorker = undefined;
        state.lastError = msg;
        this.setStage(state, "PAUSED_QUOTA");
        return false;
      }
      const rawFindings = ((rev.structuredOutput as { findings?: ReviewFinding[] })?.findings || []);
      const { kept } = filterFindingsWithEvidence(rawFindings, this.options.workspaceRoot);
      const blocking = kept.filter((f) => f.severity === "blocker" || f.severity === "major");
      const machineFailed = state.evidence.some((e) => !e.passed);

      if (blocking.length === 0 && !machineFailed) {
        this.finishAgent(
          state,
          revId,
          "completed",
          rev.usage.totalTokens,
          this.escCopy("No critical issues", "Không có vấn đề", "問題なし")
        );
        this.appendLedger(state.runId, `Review converged at round ${round} (0 blocker/major, machine checks passed).`);
        return true;
      }

      if (blocking.length === 0 && machineFailed && state.flowTier === "small") {
        this.finishAgent(
          state,
          revId,
          "completed",
          rev.usage.totalTokens,
          this.escCopy("No critical issues", "Không có vấn đề", "問題なし")
        );
        this.appendLedger(state.runId, `Small-tier review converged at round ${round} with 0 blocking issues (machine check warning logged).`);
        return true;
      }

      if (round >= state.maxReviewRounds) {
        this.finishAgent(
          state,
          revId,
          "needs_coordinator",
          rev.usage.totalTokens,
          this.escCopy(`${blocking.length} issue(s)`, `${blocking.length} điểm cần sửa`, `要修正 ${blocking.length} 件`)
        );
        state.escalations.push({
          id: `esc-rev-${Date.now()}`,
          runId: state.runId,
          kind: "max_rounds",
          title: this.escCopy(
            `Code review reached limit (${state.maxReviewRounds} rounds)`,
            `Code review đạt giới hạn (${state.maxReviewRounds} vòng)`,
            `コードレビューが上限 (${state.maxReviewRounds} 回) に達しました`
          ),
          message: blocking.map((b) => `- [${b.severity}] ${b.file || ""}: ${b.message}`).join("\n") || this.escCopy("Tests/build failed.", "Test/build thất bại.", "テスト/ビルドが失敗しています。"),
          options: [
            this.escCopy("Resume", "Tiếp tục", "再開"),
            this.escCopy("Abort", "Hủy", "中止"),
          ],
          createdAt: new Date().toISOString(),
        });
        this.setStage(state, "WAITING_USER");
        return false;
      }

      if (state.touchedFiles.length === 0) {
        this.finishAgent(
          state,
          revId,
          "needs_coordinator",
          rev.usage.totalTokens,
          this.escCopy(`${blocking.length} issue(s)`, `${blocking.length} điểm cần sửa`, `要修正 ${blocking.length} 件`)
        );
        state.escalations.push({
          id: `esc-rev-scope-${Date.now()}`,
          runId: state.runId,
          kind: "requirement_conflict",
          title: this.escCopy(
            "Review found issues with no modified files",
            "Kiểm tra phát hiện lỗi nhưng chưa có file nào được sửa",
            "変更ファイルがない状態でレビュー指摘が見つかりました"
          ),
          message: blocking.map((b) => `- [${b.severity}] ${b.file || ""}: ${b.message}`).join("\n") || "Checks failed.",
          options: [
            this.escCopy("Resume", "Tiếp tục", "再開"),
            this.escCopy("Abort", "Hủy", "中止"),
          ],
          createdAt: new Date().toISOString(),
        });
        this.setStage(state, "WAITING_USER");
        return false;
      }

      this.finishAgent(
        state,
        revId,
        "completed",
        rev.usage.totalTokens,
        this.escCopy(`${blocking.length} issue(s) to fix`, `${blocking.length} điểm cần sửa`, `要修正 ${blocking.length} 件`)
      );
      // Auto-fix round: allow full workspace when workspace writes are enabled (running solo)
      const allowWorkspaceFiles =
        this.options.callbacks?.getPermissionPolicy?.().allowWorkspaceFiles !== false;
      const fixTask: TaskRuntimeState = {
        task: {
          id: `fix-r${round}`,
          title: `Fix findings from review round ${round}`,
          role: "fix",
          requirementIds: state.spec?.requirements.map((r) => r.id) || [],
          dependsOn: [],
          ownedPaths: allowWorkspaceFiles ? ["**"] : state.touchedFiles,
          forbiddenPaths: [],
          brief: [
            "Fix ONLY these blocking findings and failing checks:",
            ...blocking.map((b) => `- [${b.severity}] ${b.file || ""}:${b.line || ""} ${b.message} -> ${b.fix}`),
            ...state.evidence.filter((e) => !e.passed).map((e) => `- [FAILED ${e.acId}] ${e.outputSummary.slice(-300)}`),
          ].join("\n"),
        },
        waveIndex: 99 + round,
        status: "pending",
        attempts: 0,
        changedFiles: [],
        tokensUsed: 0,
      };
      state.tasks.push(fixTask);
      const fixed = await this.executeSingleTask(
        state,
        fixTask,
        fixTask.task.ownedPaths,
        workerModel,
        allowWorkspaceFiles
      );
      if (!fixed) return false;
      if (fixTask.changedFiles.length > 0) {
        state.touchedFiles = Array.from(new Set([...state.touchedFiles, ...fixTask.changedFiles]));
        this.saveState(state);
      }
      if (blocking.length === 0 && fixTask.changedFiles.length === 0) {
        this.appendLedger(state.runId, `Review loop stopped early at round ${round}: 0 blocking issues and 0 files changed by fixer.`);
        return true;
      }
      await this.runAcceptanceChecks(state);
    }
    return true;
  }

  private async runFinalAcceptanceStage(state: RunState, reviewerModel: string): Promise<boolean> {
    if (state.flowTier === "small" && state.touchedFiles.length > 0) {
      this.appendLedger(state.runId, "Final acceptance fast-passed for small-tier task.");
      return true;
    }
    const failedMachine = state.evidence.filter((e) => !e.passed);
    if (failedMachine.length > 0) {
      this.appendLedger(
        state.runId,
        `Warning: machine check(s) exited non-zero after review convergence: ${failedMachine.map((e) => e.acId).join(", ")}`
      );
    }

    const prompt = [
      `Execute final-accept 3-tier verification.`,
      `Original user request (verbatim): ${state.originalRequest}`,
      `Locked spec: ${JSON.stringify(state.spec, null, 2)}`,
      `Machine evidence: ${JSON.stringify(state.evidence, null, 2)}`,
      `Touched files: ${state.touchedFiles.join(", ")}`,
    ].join("\n");

    this.upsertAgent(state, {
      id: "final-acceptor",
      role: "acceptor",
      title: "Final Acceptor",
      waveIndex: 99,
      waveLabel: this.escCopy("Approve", "Nghiệm thu", "最終確認"),
      model: reviewerModel,
      dependsOn: [],
      ownedPaths: ["read-only"],
      directiveSummary: this.escCopy(
        "Final 3-tier acceptance against original request & evidence",
        "Nghiệm thu tổng thể 3 tầng theo yêu cầu gốc & bằng chứng",
        "元依頼と証跡に基づく 3 層最終受入判定"
      ),
      status: "running",
    });
    this.recordMilestone(state, "spawn", this.escCopy("Approver running final acceptance check...", "Nghiệm thu đang kiểm tra tổng thể lần cuối...", "Final Acceptor が 3 層最終受入を実行中..."));
    this.recordActivity(state, "final-acceptor", "info", "Running final 3-tier acceptance...", "active", true);
    const res = await this.runner.run({
      workspaceRoot: this.options.workspaceRoot,
      runId: state.runId,
      taskId: "final-acceptor",
      prompt,
      model: reviewerModel,
      configuredCliPath: this.options.configuredCliPath,
      jsonSchema: ACCEPTANCE_JSON_SCHEMA,
      maxWallTimeMs: 4 * 60 * 1000,
      onEvent: this.createWorkerEventHandler(state, "final-acceptor"),
      onPid: (pid) => this.attachAgentPid(state, "final-acceptor", pid),
    });
    this.addUsage(state, res.usage);
    if (this.isStopped(state.runId)) {
      this.finishAgent(state, "final-acceptor", "stopped", res.usage.totalTokens);
      return false;
    }
    if (res.quotaExceeded) {
      const msg = this.escCopy("Paused due to quota limit.", "Tạm dừng do hết hạn mức.", "クォータ上限のため一時停止しました。");
      this.finishAgent(
        state,
        "final-acceptor",
        "stopped",
        res.usage.totalTokens,
        this.escCopy("Quota paused", "Hết hạn mức", "クォータ上限")
      );
      state.activeWorker = undefined;
      state.lastError = msg;
      this.setStage(state, "PAUSED_QUOTA");
      return false;
    }

    const out = res.structuredOutput as { verdict?: string; summary?: string; failedCriteria?: string[] } | undefined;
    if (out?.verdict !== "PASS") {
      this.finishAgent(
        state,
        "final-acceptor",
        "needs_coordinator",
        res.usage.totalTokens,
        this.escCopy("Needs revision", "Cần chỉnh sửa", "要修正")
      );
      state.escalations.push({
        id: `esc-acc-${Date.now()}`,
        runId: state.runId,
        kind: "requirement_conflict",
        title: this.escCopy(
          "Final acceptance requested revisions",
          "Nghiệm thu cuối yêu cầu chỉnh sửa",
          "最終受入判定が REVISE となりました"
        ),
        message: out?.summary || res.error || this.escCopy(
          "Acceptance criteria were not met.",
          "Chưa đáp ứng đủ tiêu chí nghiệm thu.",
          "受入基準を満たしていません。"
        ),
        options: [
          this.escCopy("Resume fixes", "Tiếp tục sửa", "確認して修正再開"),
          this.escCopy("Abort", "Hủy", "中止"),
        ],
        createdAt: new Date().toISOString(),
      });
      state.activeWorker = undefined;
      this.setStage(state, "WAITING_USER");
      return false;
    }

    this.finishAgent(
      state,
      "final-acceptor",
      "completed",
      res.usage.totalTokens,
      this.escCopy("Passed", "Đạt", "合格")
    );
    this.appendLedger(state.runId, `Final acceptance PASSED: ${out.summary}`);
    return true;
  }
}
