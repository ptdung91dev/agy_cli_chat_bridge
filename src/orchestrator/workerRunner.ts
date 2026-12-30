import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { resolveAgyCliCommand } from "../acp/cliResolver.js";
import { killProcessTree, killProcessTreeSync } from "../acp/processTree.js";
import { HARNESS_RUN_DIR_NAME, writeJsonAtomic } from "./hookManager.js";
import type { WorkerReport } from "./types.js";

export interface WorkerInvocationOptions {
  workspaceRoot: string;
  runId: string;
  taskId: string;
  prompt: string;
  model?: string;
  configuredCliPath?: string;
  resumeConversationId?: string;
  jsonSchema?: Record<string, unknown>;
  inactivityTimeoutMs?: number;
  maxWallTimeMs?: number;
  printTimeoutSeconds?: number;
  onEvent?: (event: Record<string, unknown>) => void;
  onPid?: (pid: number) => void;
}

export interface WorkerExecutionResult {
  report: WorkerReport | null;
  structuredOutput?: unknown;
  rawResponse: string;
  conversationId?: string;
  exitCode: number | null;
  quotaExceeded: boolean;
  timedOut: boolean;
  error?: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cachedReadTokens: number;
    thoughtTokens: number;
    totalTokens: number;
  };
}

export const WORKER_REPORT_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["DONE", "NEEDS_COORDINATOR", "BLOCKED"] },
    summary: { type: "string" },
    changedFiles: { type: "array", items: { type: "string" } },
    checksRun: {
      type: "array",
      items: {
        type: "object",
        properties: {
          command: { type: "string" },
          exitCode: { type: "integer" },
          summary: { type: "string" },
        },
        required: ["command", "exitCode"],
      },
    },
    risks: { type: "array", items: { type: "string" } },
    escalation: {
      type: "object",
      properties: {
        reason: { type: "string" },
        targetPathOrCmd: { type: "string" },
        proposal: { type: "string" },
      },
      required: ["reason"],
    },
  },
  required: ["status", "summary", "changedFiles", "checksRun", "risks"],
};

function isQuotaErrorText(text: string): boolean {
  const lower = (text || "").toLowerCase();
  return (
    lower.includes("429") ||
    lower.includes("resource_exhausted") ||
    lower.includes("quota") ||
    lower.includes("rate limit")
  );
}

/**
 * Spawns an isolated headless `agy -p` worker with `--output-format stream-json`,
 * optional `--json-schema`, env identity (`AGY_HARNESS_RUN` / `AGY_HARNESS_TASK`),
 * inactivity watchdog, and NDJSON logging to `.agy-run/<runId>/reports/`.
 */
export class WorkerRunner {
  private activeProcs = new Map<string, ChildProcessWithoutNullStreams>();
  private exitHookBound = false;

  constructor() {
    if (!this.exitHookBound) {
      this.exitHookBound = true;
      process.once("exit", () => this.killAllSync());
    }
  }

  async run(options: WorkerInvocationOptions): Promise<WorkerExecutionResult> {
    const resolved = resolveAgyCliCommand(options.configuredCliPath);
    const args: string[] = [
      "-p",
      options.prompt,
      "--output-format",
      "stream-json",
      "--dangerously-skip-permissions",
    ];
    if (options.model && options.model.trim()) {
      args.push("--model", options.model.trim());
    }
    if (options.resumeConversationId && options.resumeConversationId.trim()) {
      args.push("--conversation", options.resumeConversationId.trim());
    }
    if (options.printTimeoutSeconds && options.printTimeoutSeconds > 0) {
      args.push("--print-timeout", `${options.printTimeoutSeconds}s`);
    }

    const reportsDir = path.join(
      options.workspaceRoot,
      HARNESS_RUN_DIR_NAME,
      options.runId,
      "reports"
    );
    fs.mkdirSync(reportsDir, { recursive: true });

    let schemaFile: string | undefined;
    if (options.jsonSchema) {
      schemaFile = path.join(reportsDir, `${options.taskId}.schema.json`);
      writeJsonAtomic(schemaFile, options.jsonSchema);
      args.push("--json-schema", schemaFile);
    }

    const logFile = path.join(reportsDir, `${options.taskId}.ndjson`);
    const logStream = fs.createWriteStream(logFile, { flags: "a" });
    const procKey = `${options.runId}::${options.taskId}`;

    const child = spawn(resolved.command, args, {
      cwd: options.workspaceRoot,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        AGY_HARNESS_RUN: options.runId,
        AGY_HARNESS_TASK: options.taskId,
      },
    });
    this.activeProcs.set(procKey, child);
    if (child.pid) {
      options.onPid?.(child.pid);
    }

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    let stderrBuf = "";
    let rawResponse = "";
    let structuredOutput: unknown;
    let conversationId: string | undefined = options.resumeConversationId;
    let errorMsg: string | undefined;
    let quotaExceeded = false;
    let timedOut = false;
    let lastActivityAt = Date.now();
    let consecutiveRunErrors = 0;
    const usage = {
      inputTokens: 0,
      outputTokens: 0,
      cachedReadTokens: 0,
      thoughtTokens: 0,
      totalTokens: 0,
    };

    const inactivityMs = options.inactivityTimeoutMs ?? 3 * 60 * 1000;
    const maxWallTimeMs = options.maxWallTimeMs ?? 8 * 60 * 1000;
    let startedAtMs = Date.now();
    let lastTickAt = Date.now();
    const watchdog = setInterval(() => {
      const now = Date.now();
      const gap = now - lastTickAt;
      lastTickAt = now;
      if (gap > 30_000) {
        // System likely slept/hibernated; shift timers so waking up doesn't kill a healthy worker
        startedAtMs += gap;
        lastActivityAt += gap;
      }
      if (now - startedAtMs > maxWallTimeMs) {
        timedOut = true;
        errorMsg = `Worker '${options.taskId}' exceeded max runtime (${Math.round(maxWallTimeMs / 1000)}s).`;
        if (child.pid) {
          void killProcessTree(child.pid);
        }
        return;
      }
      if (now - lastActivityAt > inactivityMs) {
        timedOut = true;
        errorMsg = `Worker '${options.taskId}' exceeded inactivity watchdog (${Math.round(inactivityMs / 1000)}s).`;
        if (child.pid) {
          void killProcessTree(child.pid);
        }
      }
    }, 5000);

    rl.on("line", (line) => {
      lastActivityAt = Date.now();
      logStream.write(`${line}\n`);
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const ev = JSON.parse(trimmed) as Record<string, unknown>;
        options.onEvent?.(ev);
        if (ev.event === "step_update" && ev.step_update && typeof ev.step_update === "object") {
          const su = ev.step_update as Record<string, unknown>;
          if (su.step_type === "tool") {
            if (su.state === "ERROR" && su.tool_name === "run_command") {
              consecutiveRunErrors++;
              if (consecutiveRunErrors >= 6 && !timedOut) {
                timedOut = true;
                errorMsg = "Worker stopped after 6 consecutive failed commands (loop guard).";
                if (child.pid) {
                  void killProcessTree(child.pid);
                }
              }
            } else if (su.state === "DONE") {
              consecutiveRunErrors = 0;
            }
          }
        }
        if (ev.event === "init" && typeof ev.conversation_id === "string") {
          conversationId = ev.conversation_id;
        } else if (ev.event === "result" && ev.result && typeof ev.result === "object") {
          const r = ev.result as Record<string, unknown>;
          if (typeof r.conversation_id === "string") {
            conversationId = r.conversation_id;
          }
          if (typeof r.response === "string") {
            rawResponse = r.response;
          }
          if (r.structured_output !== undefined) {
            structuredOutput = r.structured_output;
          }
          if (typeof r.error === "string" && r.error) {
            errorMsg = r.error;
            if (isQuotaErrorText(r.error)) {
              quotaExceeded = true;
            }
          }
          if (r.usage && typeof r.usage === "object") {
            const u = r.usage as Record<string, unknown>;
            usage.inputTokens += Number(u.input_tokens ?? 0);
            usage.outputTokens += Number(u.output_tokens ?? 0);
            usage.cachedReadTokens += Number(u.cache_read_tokens ?? 0);
            usage.thoughtTokens += Number(u.thinking_tokens ?? 0);
            usage.totalTokens += Number(u.total_tokens ?? 0);
          }
          if (r.status === "ERROR" && !errorMsg) {
            errorMsg = rawResponse || "Worker returned ERROR status.";
          }
        }
      } catch {
        // Non-JSON diagnostic line
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      lastActivityAt = Date.now();
      const text = chunk.toString("utf8");
      stderrBuf += text;
      if (isQuotaErrorText(text)) {
        quotaExceeded = true;
      }
    });

    const exitCode = await new Promise<number | null>((resolve) => {
      child.once("error", (err) => {
        errorMsg = err.message;
        resolve(null);
      });
      child.once("close", (code) => {
        resolve(code);
      });
    });

    clearInterval(watchdog);
    rl.close();
    logStream.end();
    this.activeProcs.delete(procKey);

    if (!errorMsg && exitCode !== 0 && !timedOut) {
      errorMsg = stderrBuf.trim().slice(0, 600) || `agy exited with code ${exitCode}`;
      if (isQuotaErrorText(errorMsg)) {
        quotaExceeded = true;
      }
    }

    let report: WorkerReport | null = null;
    if (structuredOutput && typeof structuredOutput === "object") {
      const s = structuredOutput as Partial<WorkerReport>;
      if (s.status === "DONE" || s.status === "NEEDS_COORDINATOR" || s.status === "BLOCKED") {
        report = {
          status: s.status,
          summary: String(s.summary ?? ""),
          changedFiles: Array.isArray(s.changedFiles) ? s.changedFiles.map(String) : [],
          checksRun: Array.isArray(s.checksRun) ? s.checksRun : [],
          risks: Array.isArray(s.risks) ? s.risks.map(String) : [],
          escalation: s.escalation,
          conversationId,
          usage,
        };
      }
    }

    return {
      report,
      structuredOutput,
      rawResponse,
      conversationId,
      exitCode,
      quotaExceeded,
      timedOut,
      error: errorMsg,
      usage,
    };
  }

  async killAllForRun(runId: string): Promise<number> {
    const prefix = `${runId}::`;
    const kills: Promise<void>[] = [];
    for (const [k, proc] of this.activeProcs.entries()) {
      if (k.startsWith(prefix)) {
        const pid = proc.pid;
        this.activeProcs.delete(k);
        if (pid) {
          kills.push(killProcessTree(pid));
        }
      }
    }
    await Promise.all(kills);
    return kills.length;
  }

  killAllSync(): void {
    for (const [k, proc] of this.activeProcs.entries()) {
      const pid = proc.pid;
      this.activeProcs.delete(k);
      if (pid) {
        killProcessTreeSync(pid);
      }
    }
  }

  async killSingleTask(runId: string, taskId: string): Promise<boolean> {
    const procKey = `${runId}::${taskId}`;
    const proc = this.activeProcs.get(procKey);
    if (!proc) return false;
    const pid = proc.pid;
    this.activeProcs.delete(procKey);
    if (pid) {
      await killProcessTree(pid);
    }
    return true;
  }

  getActiveWorkers(runId?: string): Array<{ runId: string; taskId: string; pid: number }> {
    const list: Array<{ runId: string; taskId: string; pid: number }> = [];
    for (const [k, proc] of this.activeProcs.entries()) {
      const idx = k.indexOf("::");
      if (idx === -1) continue;
      const rId = k.slice(0, idx);
      const tId = k.slice(idx + 2);
      if (runId && rId !== runId) continue;
      if (proc.pid) {
        list.push({ runId: rId, taskId: tId, pid: proc.pid });
      }
    }
    return list;
  }

  getActiveCount(): number {
    return this.activeProcs.size;
  }
}
