import { spawn, type ChildProcess } from "node:child_process";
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
  activeToolTimeoutMs?: number;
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
  return /\b(?:resource_exhausted|quota\s*(?:exceeded|limit|exhausted|reached)|rate\s*limit(?:\s*exceeded)?|too\s+many\s+requests|http\s*429|status(?:\s*code)?\s*[:=]?\s*429|error\s*429)\b/i.test(
    text || ""
  );
}

export function isTransientApiErrorText(text: string): boolean {
  return /\b(?:not_found|requested\s+entity\s+was\s+not\s+found|code\s*404|http\s*404|unavailable|code\s*503|http\s*503|bad\s+gateway|code\s*502|http\s*502|gateway\s+timeout|code\s*504|http\s*504|internal\s+error|code\s*500|http\s*500|deadline_exceeded|econnreset|etimedout|connection\s+reset|stream\s+(?:interrupted|error|closed)|temporarily\s+unavailable)\b/i.test(
    text || ""
  );
}

/**
 * Safely parse a raw JSON object or a fenced ```json ... ``` block returned in plain text
 * when a CLI exits 0 with --json-schema but omits `structured_output`.
 */
export function tryParseJsonFallback(rawResponse: string): Record<string, unknown> | undefined {
  const trimmed = String(rawResponse || "").trim();
  if (!trimmed) return undefined;

  const parsePlainObject = (text: string): Record<string, unknown> | undefined => {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // ignore parse failure
    }
    return undefined;
  };

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    const direct = parsePlainObject(trimmed);
    if (direct) return direct;
  }

  const fenceMatch = trimmed.match(/```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i);
  if (fenceMatch && fenceMatch[1]) {
    const fenced = parsePlainObject(fenceMatch[1].trim());
    if (fenced) return fenced;
  }

  return undefined;
}

export function prepareCliPromptArg(
  prompt: string,
  reportsDir: string,
  safeTaskId: string,
  maxInlineChars: number = process.platform === "win32" ? 6000 : 32000
): string {
  if (prompt.length <= maxInlineChars) return prompt;
  fs.mkdirSync(reportsDir, { recursive: true });
  const promptFile = path.join(reportsDir, `${safeTaskId}.prompt.md`);
  fs.writeFileSync(promptFile, prompt, "utf8");
  return `Read and execute the complete task instructions in '${promptFile}' using read_file immediately (do NOT summarize them back). Execute the task directly and return the requested output.`;
}

export interface ActiveToolInfo {
  name: string;
  label: string;
}

export function computeEffectiveInactivityTimeoutMs(
  inactivityMs: number,
  activeToolTimeoutMs: number,
  activeTools: ReadonlyMap<string, ActiveToolInfo>
): number {
  for (const tool of activeTools.values()) {
    if (tool.name === "run_command") {
      return Math.max(inactivityMs, activeToolTimeoutMs);
    }
  }
  return inactivityMs;
}

export function formatWatchdogTimeoutMessage(
  taskId: string,
  kind: "inactivity" | "max_runtime",
  timeoutSec: number,
  activeTools: ReadonlyMap<string, ActiveToolInfo>
): string {
  const base =
    kind === "max_runtime"
      ? `Worker '${taskId}' exceeded max runtime (${timeoutSec}s).`
      : `Worker '${taskId}' exceeded inactivity watchdog (${timeoutSec}s).`;
  if (activeTools.size === 0) return base;
  const latest = Array.from(activeTools.values())[activeTools.size - 1];
  const detail = latest.label ? `${latest.name}: ${latest.label}` : latest.name;
  return `${base.slice(0, -1)} while running ${detail}.`;
}

/**
 * Spawns an isolated headless `agy -p` worker with `--output-format stream-json`,
 * optional `--json-schema`, env identity (`AGY_HARNESS_RUN` / `AGY_HARNESS_TASK`),
 * inactivity watchdog, and NDJSON logging to `.agy-run/<runId>/reports/`.
 */
export class WorkerRunner {
  private activeProcs = new Map<string, ChildProcess>();
  private pendingKeys = new Set<string>();
  private cancelledKeys = new Set<string>();
  private disposed = false;
  private exitHookBound = false;
  private readonly onProcessExit = () => this.killAllSync();

  constructor() {
    if (!this.exitHookBound) {
      this.exitHookBound = true;
      process.once("exit", this.onProcessExit);
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.exitHookBound) {
      process.off("exit", this.onProcessExit);
      this.exitHookBound = false;
    }
    this.killAllSync();
  }

  async run(options: WorkerInvocationOptions): Promise<WorkerExecutionResult> {
    const procKey = `${options.runId}::${options.taskId}`;
    this.cancelledKeys.delete(procKey);
    this.pendingKeys.add(procKey);
    try {
      const first = await this.runOnce(options);
      const shouldRetry =
        !this.disposed &&
        !this.cancelledKeys.has(procKey) &&
        !first.quotaExceeded &&
        !first.timedOut &&
        !first.structuredOutput &&
        (first.exitCode !== 0 || Boolean(first.error)) &&
        isTransientApiErrorText(first.error || "");

      if (!shouldRetry) {
        return first;
      }

      await new Promise((r) => setTimeout(r, 1500));
      if (this.disposed || this.cancelledKeys.has(procKey)) {
        return first;
      }

      // Retry once on a fresh conversation (avoids re-hitting stale/404 server-side session state)
      const second = await this.runOnce({
        ...options,
        resumeConversationId: undefined,
      });
      return {
        ...second,
        usage: {
          inputTokens: first.usage.inputTokens + second.usage.inputTokens,
          outputTokens: first.usage.outputTokens + second.usage.outputTokens,
          cachedReadTokens: first.usage.cachedReadTokens + second.usage.cachedReadTokens,
          thoughtTokens: first.usage.thoughtTokens + second.usage.thoughtTokens,
          totalTokens: first.usage.totalTokens + second.usage.totalTokens,
        },
      };
    } finally {
      this.pendingKeys.delete(procKey);
      this.cancelledKeys.delete(procKey);
    }
  }

  private async runOnce(options: WorkerInvocationOptions): Promise<WorkerExecutionResult> {
    const resolved = resolveAgyCliCommand(options.configuredCliPath);
    const reportsDir = path.join(
      options.workspaceRoot,
      HARNESS_RUN_DIR_NAME,
      options.runId,
      "reports"
    );
    fs.mkdirSync(reportsDir, { recursive: true });

    const safeTaskId = String(options.taskId || "worker").replace(/[^a-zA-Z0-9._-]/g, "_");
    // Spill oversized prompts to a report file to avoid Windows CreateProcess 32KB argv ENAMETOOLONG
    const cliPrompt = prepareCliPromptArg(options.prompt, reportsDir, safeTaskId);

    const args: string[] = [
      "-p",
      cliPrompt,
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

    let schemaFile: string | undefined;
    if (options.jsonSchema) {
      schemaFile = path.join(reportsDir, `${safeTaskId}.schema.json`);
      writeJsonAtomic(schemaFile, options.jsonSchema);
      args.push("--json-schema", schemaFile);
    }

    const logFile = path.join(reportsDir, `${safeTaskId}.ndjson`);
    const logStream = fs.createWriteStream(logFile, { flags: "a" });
    logStream.on("error", () => {
      // Avoid crashing the extension host on transient log write failures
    });
    const procKey = `${options.runId}::${options.taskId}`;

    let child: ChildProcess;
    try {
      child = spawn(resolved.command, args, {
        cwd: options.workspaceRoot,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          AGY_HARNESS_RUN: options.runId,
          AGY_HARNESS_TASK: options.taskId,
        },
      });
    } catch (err) {
      logStream.end();
      throw err;
    }
    this.activeProcs.set(procKey, child);
    if (child.pid) {
      options.onPid?.(child.pid);
    }

    const rl = readline.createInterface({ input: child.stdout!, crlfDelay: Infinity });
    let stderrBuf = "";
    let rawResponse = "";
    let structuredOutput: unknown;
    let conversationId: string | undefined = options.resumeConversationId;
    let errorMsg: string | undefined;
    let quotaExceeded = false;
    let resultStatusError = false;
    let timedOut = false;
    let lastActivityAt = Date.now();
    let consecutiveRunErrors = 0;
    const countedErrorSteps = new Set<string>();
    const usage = {
      inputTokens: 0,
      outputTokens: 0,
      cachedReadTokens: 0,
      thoughtTokens: 0,
      totalTokens: 0,
    };

    const inactivityMs = options.inactivityTimeoutMs ?? 3 * 60 * 1000;
    const maxWallTimeMs = options.maxWallTimeMs ?? 8 * 60 * 1000;
    const activeToolTimeoutMs =
      options.activeToolTimeoutMs ?? Math.min(maxWallTimeMs, Math.max(inactivityMs, 10 * 60 * 1000));
    const activeTools = new Map<string, ActiveToolInfo>();
    let startedAtMs = Date.now();
    let lastTickAt = Date.now();
    const watchdog = setInterval(() => {
      if (timedOut) return;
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
        errorMsg = formatWatchdogTimeoutMessage(
          options.taskId,
          "max_runtime",
          Math.round(maxWallTimeMs / 1000),
          activeTools
        );
        if (child.pid) {
          void killProcessTree(child.pid);
        }
        return;
      }
      const effectiveInactivityMs = computeEffectiveInactivityTimeoutMs(
        inactivityMs,
        activeToolTimeoutMs,
        activeTools
      );
      if (now - lastActivityAt > effectiveInactivityMs) {
        timedOut = true;
        errorMsg = formatWatchdogTimeoutMessage(
          options.taskId,
          "inactivity",
          Math.round(effectiveInactivityMs / 1000),
          activeTools
        );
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
            const toolInfo =
              su.tool_info && typeof su.tool_info === "object"
                ? (su.tool_info as Record<string, unknown>)
                : null;
            const stepKey =
              su.step_index !== undefined ? String(su.step_index) : String(su.tool_name || "tool");
            if (su.state === "ACTIVE") {
              const params =
                toolInfo?.parameters && typeof toolInfo.parameters === "object"
                  ? (toolInfo.parameters as Record<string, unknown>)
                  : null;
              const rawLabel =
                params?.CommandLine ?? params?.command ?? params?.Path ?? params?.path ?? "";
              const label =
                typeof rawLabel === "string"
                  ? rawLabel.replace(/\s+/g, " ").trim().slice(0, 140)
                  : "";
              activeTools.set(stepKey, {
                name: String(su.tool_name || "tool"),
                label,
              });
            } else if (su.state === "DONE" || su.state === "ERROR") {
              activeTools.delete(stepKey);
            }
            const isGuardedTool =
              su.tool_name === "run_command" ||
              su.tool_name === "write_file" ||
              su.tool_name === "edit_file";
            if (isGuardedTool) {
              const outputText = typeof toolInfo?.output === "string" ? toolInfo.output : "";
              const exitedNonZero =
                su.tool_name === "run_command" &&
                su.state === "DONE" &&
                /Command exited with code (?!0\b)-?\d+/i.test(outputText);
              if (su.state === "ERROR" || exitedNonZero) {
                if (!stepKey || !countedErrorSteps.has(stepKey)) {
                  if (stepKey) countedErrorSteps.add(stepKey);
                  consecutiveRunErrors++;
                  if (consecutiveRunErrors >= 6 && !timedOut) {
                    timedOut = true;
                    errorMsg = "Worker stopped after 6 consecutive failed tool calls (loop guard).";
                    if (child.pid) {
                      void killProcessTree(child.pid);
                    }
                  }
                }
              } else if (su.state === "DONE") {
                consecutiveRunErrors = 0;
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
            const safeNum = (v: unknown): number => {
              const n = Number(v);
              return Number.isFinite(n) && n > 0 ? n : 0;
            };
            const inTok = safeNum(u.input_tokens);
            const outTok = safeNum(u.output_tokens);
            const cacheTok = safeNum(u.cache_read_tokens);
            const thoughtTok = safeNum(u.thinking_tokens);
            const totalTok = safeNum(u.total_tokens);
            usage.inputTokens += inTok;
            usage.outputTokens += outTok;
            usage.cachedReadTokens += cacheTok;
            usage.thoughtTokens += thoughtTok;
            usage.totalTokens += totalTok > 0 ? totalTok : inTok + outTok + thoughtTok;
          }
          if (r.status === "ERROR") {
            resultStatusError = true;
            if (!errorMsg) {
              errorMsg = rawResponse || "Worker returned ERROR status.";
            }
            if (isQuotaErrorText(errorMsg || "")) {
              quotaExceeded = true;
            }
          }
        }
      } catch {
        // Non-JSON diagnostic line
      }
    });

    const MAX_STDERR_BYTES = 64 * 1024;
    child.stderr?.on("data", (chunk: Buffer) => {
      lastActivityAt = Date.now();
      stderrBuf += chunk.toString("utf8");
      if (stderrBuf.length > MAX_STDERR_BYTES) {
        stderrBuf = stderrBuf.slice(-MAX_STDERR_BYTES);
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
    }
    if ((exitCode !== 0 || resultStatusError) && (isQuotaErrorText(errorMsg || "") || isQuotaErrorText(stderrBuf))) {
      quotaExceeded = true;
    }

    if (
      options.jsonSchema &&
      structuredOutput === undefined &&
      exitCode === 0 &&
      !resultStatusError &&
      rawResponse.trim()
    ) {
      const fallback = tryParseJsonFallback(rawResponse);
      if (fallback !== undefined) {
        structuredOutput = fallback;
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
    for (const pk of this.pendingKeys) {
      if (pk.startsWith(prefix)) {
        this.cancelledKeys.add(pk);
      }
    }
    const kills: Promise<void>[] = [];
    for (const [k, proc] of this.activeProcs.entries()) {
      if (k.startsWith(prefix)) {
        this.cancelledKeys.add(k);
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
      this.cancelledKeys.add(k);
      const pid = proc.pid;
      this.activeProcs.delete(k);
      if (pid) {
        killProcessTreeSync(pid);
      }
    }
  }

  async killSingleTask(runId: string, taskId: string): Promise<boolean> {
    const procKey = `${runId}::${taskId}`;
    this.cancelledKeys.add(procKey);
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
