import { execFile } from "node:child_process";
import * as vscode from "vscode";
import type {
  AcpPermissionEvent,
  AcpSessionUpdatePayload,
  GeminiAcpClient,
} from "../../acp/acpClient.js";
import { resolveGeminiCliCommand } from "../../acp/cliResolver.js";
import { pickAutoApprovePermissionOption } from "../../shared/chatFeatures.js";
import {
  classifyChildProcessRole,
  killProcessTree,
  listDescendantProcesses,
  validateChildProcessKillTarget,
} from "../../acp/processTree.js";
import { formatError, locText } from "../../shared/formatters.js";
import type { UiLocale } from "../../shared/i18n.js";
import type {
  ActiveToolStatusItem,
  ChatProgressPhase,
  ChildProcessInfo,
  ConnectionStatus,
  ExtensionToWebviewMessage,
  ProcessRuntimeSnapshot,
} from "../../shared/types.js";

export interface HarnessWorkerRef {
  pid: number;
  runId: string;
  taskId: string;
}

export interface ProcessMonitorDeps {
  getClient: () => GeminiAcpClient | null;
  getStatus: () => { status: ConnectionStatus; message?: string };
  getLocale: () => UiLocale;
  getActiveWorkers: () => HarnessWorkerRef[];
  stopSingleWorker: (runId: string, taskId: string) => Promise<boolean>;
  isSendingPrompt: () => boolean;
  isDisposed: () => boolean;
  outputChannel: vscode.OutputChannel;
  postMessage: (msg: ExtensionToWebviewMessage) => void;
  notifyError: (message: string) => void;
  onForceStopTimeout: (notice: string) => void;
}

/**
 * Tracks active tool calls, CLI execution phase, descendant processes, polling lifecycle,
 * safe child process termination, and cancel-to-force-stop escalation timers.
 */
export class ProcessMonitor {
  private currentPhase: ChatProgressPhase = "stopped";
  private currentPhaseDetail: string | undefined;
  private turnStartedAt: number | null = null;
  private activeTools = new Map<string, ActiveToolStatusItem>();
  private baselineChildPids = new Set<number>();
  private latestDescendants: ChildProcessInfo[] = [];
  private processPanelExpanded = false;
  private isCancelling = false;
  private cancelAttempted = false;
  private cancelEscalationTimer: ReturnType<typeof setTimeout> | null = null;
  private processPollTimer: ReturnType<typeof setInterval> | null = null;
  private activePollPromise: Promise<ChildProcessInfo[]> | null = null;
  private pollEpoch = 0;
  private activePollEpoch = 0;
  private killingChildPids = new Set<number>();

  constructor(private readonly deps: ProcessMonitorDeps) {}

  get phase(): ChatProgressPhase {
    return this.currentPhase;
  }

  get cancelling(): boolean {
    return this.isCancelling;
  }

  setCancelling(val: boolean): void {
    this.isCancelling = val;
  }

  get hasCancelAttempted(): boolean {
    return this.cancelAttempted;
  }

  setCancelAttempted(val: boolean): void {
    this.cancelAttempted = val;
  }

  get activeToolCount(): number {
    return this.activeTools.size;
  }

  getFirstActiveToolTitle(): string | undefined {
    const first = this.activeTools.values().next().value;
    return first?.title;
  }

  setActiveTool(toolCallId: string, title: string, status: "pending" | "in_progress"): void {
    this.activeTools.set(toolCallId, { toolCallId, title, status });
  }

  deleteActiveTool(toolCallId: string): void {
    this.activeTools.delete(toolCallId);
  }

  clearActiveTools(): void {
    this.activeTools.clear();
  }

  beginTurn(): Set<number> {
    const preTurnPids = new Set<number>(this.baselineChildPids);
    for (const d of this.latestDescendants) {
      if (d.role === "mcp") {
        preTurnPids.add(d.pid);
      }
    }
    this.isCancelling = false;
    this.cancelAttempted = false;
    this.turnStartedAt = Date.now();
    this.activeTools.clear();
    return preTurnPids;
  }

  endTurn(): void {
    this.clearCancelTimer();
    this.isCancelling = false;
    this.cancelAttempted = false;
    this.turnStartedAt = null;
    this.activeTools.clear();
  }

  getBaselinePids(): ReadonlySet<number> {
    return this.baselineChildPids;
  }

  resetAll(): void {
    this.clearCancelTimer();
    this.stopPolling();
    this.isCancelling = false;
    this.cancelAttempted = false;
    this.activeTools.clear();
    this.turnStartedAt = null;
    this.baselineChildPids.clear();
    this.latestDescendants = [];
    this.killingChildPids.clear();
  }

  setPanelExpanded(expanded: boolean): void {
    this.processPanelExpanded = expanded;
    this.syncPolling();
    if (this.processPanelExpanded) {
      void this.refreshDescendantProcesses(true);
    }
  }

  clearCancelTimer(): void {
    if (this.cancelEscalationTimer) {
      clearTimeout(this.cancelEscalationTimer);
      this.cancelEscalationTimer = null;
    }
  }

  scheduleCancelEscalation(): void {
    this.clearCancelTimer();
    this.cancelEscalationTimer = setTimeout(() => {
      if (this.deps.isSendingPrompt() && this.isCancelling && !this.deps.isDisposed()) {
        this.deps.outputChannel.appendLine(
          "[ACP] 停止応答がタイムアウト (3.5秒) したため、全プロセスツリーを強制終了します。"
        );
        const notice = locText(
          this.deps.getLocale(),
          "Stop request timed out; force-stopped all subprocesses and restarted the CLI.",
          "Yêu cầu dừng quá thời gian; đã buộc dừng toàn bộ tiến trình con và khởi động lại CLI.",
          "停止応答がタイムアウトしたため、すべてのサブプロセスを強制終了し CLI を再起動しました。"
        );
        this.deps.onForceStopTimeout(notice);
      }
    }, 3500);
  }

  stopPolling(): void {
    if (this.processPollTimer) {
      clearInterval(this.processPollTimer);
      this.processPollTimer = null;
    }
  }

  syncPolling(): void {
    const shouldPoll =
      !this.deps.isDisposed() &&
      Boolean(this.deps.getClient()?.pid) &&
      (this.deps.isSendingPrompt() || this.isCancelling || this.processPanelExpanded);

    if (!shouldPoll) {
      this.stopPolling();
      return;
    }
    if (!this.processPollTimer) {
      this.processPollTimer = setInterval(() => {
        void this.refreshDescendantProcesses(true);
      }, 2000);
    }
  }

  buildRuntimeSnapshot(): ProcessRuntimeSnapshot {
    const client = this.deps.getClient();
    const acpPid = client?.pid ?? null;
    const { status, message } = this.deps.getStatus();
    const harnessWorkers = this.deps.getActiveWorkers();
    const harnessNodes: ChildProcessInfo[] = harnessWorkers.map((w) => ({
      pid: w.pid,
      parentPid: acpPid ?? 0,
      name: `agy worker: ${w.taskId}`,
      commandLine: `Harness ${w.runId} / ${w.taskId} (agy -p)`,
      depth: 1,
      role: "tool",
    }));
    const seenPids = new Set(harnessNodes.map((n) => n.pid));
    const mergedDescendants = [
      ...harnessNodes,
      ...this.latestDescendants.filter((d) => !seenPids.has(d.pid)),
    ];
    return {
      acpPid,
      status,
      statusMessage: message,
      startedAt: client?.processStartedAt ?? undefined,
      phase: this.currentPhase,
      phaseDetail: this.currentPhaseDetail,
      turnStartedAt: this.turnStartedAt ?? undefined,
      activeTools: Array.from(this.activeTools.values()),
      descendants: mergedDescendants,
      cancelAttempted: this.cancelAttempted,
    };
  }

  publishRuntimeSnapshot(): void {
    this.deps.postMessage({
      type: "processStatusUpdate",
      runtime: this.buildRuntimeSnapshot(),
    });
  }

  updatePhase(phase: ChatProgressPhase, detail?: string): void {
    this.currentPhase = phase;
    this.currentPhaseDetail = detail;
    this.publishRuntimeSnapshot();
  }

  async captureBaselineChildPids(): Promise<void> {
    const acpPid = this.deps.getClient()?.pid;
    if (!acpPid) return;
    const raw = await listDescendantProcesses(acpPid);
    if (this.deps.getClient()?.pid !== acpPid) return;
    this.baselineChildPids = new Set(raw.map((n) => n.pid));
  }

  async refreshDescendantProcesses(
    publish: boolean = true,
    forceRefresh: boolean = false
  ): Promise<ChildProcessInfo[]> {
    if (this.activePollPromise) {
      if (!forceRefresh) {
        return this.activePollPromise;
      }
      // Advance epoch so the in-flight stale poll result is ignored
      this.pollEpoch++;
      try {
        await this.activePollPromise;
      } catch {
        // Ignore stale poll failure and proceed to refresh
      }
    }

    const acpPid = this.deps.getClient()?.pid;
    if (!acpPid) {
      this.latestDescendants = [];
      if (publish) {
        this.publishRuntimeSnapshot();
      }
      return [];
    }

    const myEpoch = ++this.pollEpoch;
    this.activePollEpoch = myEpoch;
    const pollTask = (async () => {
      try {
        const nodes = await listDescendantProcesses(acpPid);
        if (this.deps.getClient()?.pid !== acpPid || myEpoch !== this.pollEpoch) {
          return this.latestDescendants;
        }
        this.latestDescendants = nodes.map((n) => ({
          ...n,
          role: classifyChildProcessRole(
            n.name,
            n.commandLine,
            n.pid,
            this.baselineChildPids
          ),
        }));
        if (publish) {
          this.publishRuntimeSnapshot();
        }
        return this.latestDescendants;
      } finally {
        if (this.activePollEpoch === myEpoch) {
          this.activePollPromise = null;
        }
      }
    })();

    this.activePollPromise = pollTask;
    return pollTask;
  }

  async sweepTurnChildProcesses(preTurnPids: ReadonlySet<number>): Promise<void> {
    await new Promise((r) => setTimeout(r, 250));
    const acpPid = this.deps.getClient()?.pid;
    if (!acpPid || this.deps.isDisposed()) return;

    const nodes = await listDescendantProcesses(acpPid);
    if (this.deps.getClient()?.pid !== acpPid) return;

    // Only terminate tool subprocesses spawned during the turn; keep shared MCP servers alive
    const candidates = nodes.filter((n) => {
      if (preTurnPids.has(n.pid)) return false;
      const role = classifyChildProcessRole(
        n.name,
        n.commandLine,
        n.pid,
        this.baselineChildPids
      );
      return role !== "mcp";
    });
    const candidatePidSet = new Set(candidates.map((c) => c.pid));
    const topLevelTargets = candidates.filter((c) => !candidatePidSet.has(c.parentPid));

    for (const target of topLevelTargets) {
      this.deps.outputChannel.appendLine(
        `[ACP] 停止後の残存サブプロセスツリーを終了します: PID=${target.pid} (${target.name})`
      );
      await killProcessTree(target.pid);
    }

    await this.refreshDescendantProcesses(true, true);
  }

  async handleKillChildProcess(targetPid: number): Promise<void> {
    if (this.killingChildPids.has(targetPid)) {
      return;
    }

    const locale = this.deps.getLocale();
    const harnessMatch = this.deps.getActiveWorkers().find((w) => w.pid === targetPid);
    if (harnessMatch) {
      this.killingChildPids.add(targetPid);
      try {
        const stopped = await this.deps.stopSingleWorker(
          harnessMatch.runId,
          harnessMatch.taskId
        );
        this.deps.postMessage({
          type: "childProcessKillDone",
          pid: targetPid,
          killed: stopped,
        });
      } finally {
        this.killingChildPids.delete(targetPid);
        this.publishRuntimeSnapshot();
      }
      return;
    }

    const acpPid = this.deps.getClient()?.pid ?? null;
    if (!acpPid) {
      this.deps.postMessage({
        type: "childProcessKillDone",
        pid: targetPid,
        killed: false,
        message: locText(
          locale,
          "Cannot terminate process because Antigravity CLI is not running.",
          "Không thể kết thúc tiến trình vì Antigravity CLI chưa chạy.",
          "Antigravity CLI が起動していないため終了できません。"
        ),
      });
      return;
    }

    this.killingChildPids.add(targetPid);
    let killed = false;
    let message: string | undefined;

    try {
      const currentNodes = await listDescendantProcesses(acpPid);
      if (this.deps.getClient()?.pid !== acpPid || this.deps.isDisposed()) {
        message = locText(
          locale,
          "Operation cancelled because the CLI process changed.",
          "Đã hủy thao tác vì tiến trình CLI đã thay đổi.",
          "CLI プロセスが切り替わったため操作を中断しました。"
        );
        return;
      }

      const check = validateChildProcessKillTarget(
        targetPid,
        acpPid,
        currentNodes,
        this.baselineChildPids
      );

      if (!check.allowed) {
        message =
          check.reasonCode === "invalid_pid"
            ? locText(locale, "Invalid process ID.", "ID tiến trình không hợp lệ.", "無効なプロセス ID です。")
            : check.reasonCode === "parent_protected"
            ? locText(
                locale,
                "The parent ACP process cannot be killed individually (use Stop or Force Stop).",
                "Không thể tắt lẻ tiến trình ACP cha (hãy dùng Dừng hoặc Buộc dừng).",
                "親 ACP プロセス自体は個別終了できません（停止または強制停止を使用してください）。"
              )
            : check.reasonCode === "mcp_protected"
            ? (() => {
                const mcpName = currentNodes.find((n) => n.pid === targetPid)?.name ?? "MCP";
                return locText(
                  locale,
                  `PID ${targetPid} (${mcpName}) is a shared MCP server and cannot be killed individually.`,
                  `PID ${targetPid} (${mcpName}) là MCP server dùng chung nên không thể tắt lẻ.`,
                  `PID ${targetPid} (${mcpName}) はセッション共用の MCP サーバーのため、個別終了は無効です。`
                );
              })()
            : locText(
                locale,
                `Process PID ${targetPid} has already exited or is no longer a child process.`,
                `Tiến trình PID ${targetPid} đã thoát hoặc không còn là tiến trình con.`,
                `プロセス PID ${targetPid} はすでに終了しているか、現在の配下に見つかりません。`
              );
        if (check.reasonCode !== "not_found") {
          this.deps.notifyError(message);
        }
        await this.refreshDescendantProcesses(true, true);
        return;
      }

      this.deps.outputChannel.appendLine(
        `[ACP] 個別子プロセスツリーを強制終了します: PID=${targetPid} (${check.target.name}) role=${check.role}`
      );
      await killProcessTree(targetPid);
      killed = true;
      await new Promise((r) => setTimeout(r, 150));
      await this.refreshDescendantProcesses(true, true);
    } catch (err) {
      message = locText(
        locale,
        `Failed to terminate PID ${targetPid}: ${formatError(err)}`,
        `Không thể kết thúc PID ${targetPid}: ${formatError(err)}`,
        `PID ${targetPid} の終了に失敗しました: ${formatError(err)}`
      );
      this.deps.notifyError(message);
    } finally {
      this.killingChildPids.delete(targetPid);
      this.deps.postMessage({
        type: "childProcessKillDone",
        pid: targetPid,
        killed,
        message,
      });
    }
  }

  dispose(): void {
    this.clearCancelTimer();
    this.stopPolling();
  }
}

/** Run `agy usage` directly so exact 5h/weekly quota TSV can be read even while ACP is stopped/busy. */
export async function fetchAgyUsageStdout(): Promise<string> {
  const config = vscode.workspace.getConfiguration("geminiCliChat");
  const resolved = resolveGeminiCliCommand(config.get<string>("cliPath", ""));
  return new Promise<string>((resolve, reject) => {
    execFile(
      resolved.command,
      ["usage"],
      { timeout: 10000, windowsHide: true, encoding: "utf8" },
      (err, out) => {
        if (err && !out) reject(err);
        else resolve(String(out || ""));
      }
    );
  });
}

/** Attach standard session/permission/logging/exit listeners to a newly spawned ACP client. */
export function bindAcpClientEvents(params: {
  nextClient: GeminiAcpClient;
  isCurrentClient: () => boolean;
  isTurboMode: () => boolean;
  onSessionUpdate: (sessionId: string, update: AcpSessionUpdatePayload) => void;
  onTrackPermission: (requestId: number | string) => void;
  onPhaseUpdate: (phase: ChatProgressPhase, detail: string) => void;
  onErrorStatus: (message: string) => void;
  onExit: (exitMessage: string) => void;
  getLocale: () => UiLocale;
  outputChannel: vscode.OutputChannel;
  postMessage: (msg: ExtensionToWebviewMessage) => void;
}): void {
  const { nextClient, outputChannel } = params;
  nextClient.on("sessionUpdate", (payload: { sessionId: string; update: AcpSessionUpdatePayload }) => {
    if (params.isCurrentClient()) params.onSessionUpdate(payload.sessionId, payload.update);
  });
  nextClient.on("permissionRequest", (event: AcpPermissionEvent) => {
    if (!params.isCurrentClient()) return;
    if (params.isTurboMode()) {
      const optionId = pickAutoApprovePermissionOption(event.options);
      if (optionId) {
        nextClient.respondPermission(event.requestId, { outcome: "selected", optionId });
        outputChannel.appendLine(`[Turbo] Auto-approved permission: ${event.toolCall.title} (${optionId})`);
        return;
      }
    }
    params.onTrackPermission(event.requestId);
    params.onPhaseUpdate("waiting", locText(
      params.getLocale(),
      `Waiting for approval: ${event.toolCall.title}`,
      `Chờ xác nhận: ${event.toolCall.title}`,
      `承認待ち: ${event.toolCall.title}`
    ));
    params.postMessage({
      type: "permissionRequest",
      request: { requestId: event.requestId, sessionId: event.sessionId, toolCall: event.toolCall, options: event.options },
    });
  });
  nextClient.on("stderr", (text: string) => outputChannel.appendLine(`[stderr] ${text.trim()}`));
  nextClient.on("log", (text: string) => outputChannel.appendLine(`[stdout] ${text}`));
  nextClient.on("error", (err: Error) => {
    outputChannel.appendLine(`[error] ${err.message}`);
    if (params.isCurrentClient()) params.onErrorStatus(err.message);
  });
  nextClient.on("exit", ({ code, signal }: { code: number | null; signal: string | null }) => {
    outputChannel.appendLine(`[exit] code=${code} signal=${signal}`);
    if (!params.isCurrentClient()) return;
    const exitMessage = code === 0
      ? locText(params.getLocale(), "Antigravity CLI exited.", "Antigravity CLI đã thoát.", "Antigravity CLI は終了しました。")
      : locText(
          params.getLocale(),
          `Antigravity CLI exited unexpectedly (code=${code ?? "null"}).`,
          `Antigravity CLI thoát bất thường (code=${code ?? "null"}).`,
          `Antigravity CLI が予期せず終了しました (code=${code ?? "null"})。`
        );
    params.onExit(exitMessage);
  });
}
