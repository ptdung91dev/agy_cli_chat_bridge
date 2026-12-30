import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import readline from "node:readline";
import { killProcessTree, killProcessTreeSync } from "./processTree.js";
import type {
  AcpContentBlock,
  ModeOption,
  ModelOption,
  PermissionOptionItem,
  PlanEntryItem,
  SlashCommandInfo,
  ToolCallItem,
} from "../shared/types.js";

export interface AcpSpawnConfig {
  command: string;
  args: string[];
  cwd: string;
  useShell?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface AcpInitializeResult {
  protocolVersion: number;
  agentInfo?: { name?: string; title?: string; version?: string };
  agentCapabilities?: {
    loadSession?: boolean;
    sessionCapabilities?: Record<string, unknown>;
    promptCapabilities?: {
      image?: boolean;
      audio?: boolean;
      embeddedContext?: boolean;
    };
  };
}

export interface AcpConfigOptionValue {
  value: string;
  name: string;
  description?: string;
}

export interface AcpConfigOption {
  id: string;
  name: string;
  category?: string;
  type: string;
  currentValue?: string;
  options?: AcpConfigOptionValue[];
}

export interface AcpSessionMetaTier {
  name?: string;
  id?: string;
  upgradeUri?: string;
}

export interface AcpSessionResult {
  sessionId: string;
  modes?: {
    availableModes: ModeOption[];
    currentModeId: string;
  };
  models?: {
    availableModels: ModelOption[];
    currentModelId: string;
  };
  configOptions?: AcpConfigOption[];
  _meta?: {
    antigravity?: {
      tier?: AcpSessionMetaTier;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
}

export interface AcpSessionListEntry {
  sessionId: string;
  title?: string;
  cwd?: string;
  updatedAt?: string;
}

export interface AcpSessionListResult {
  sessions: AcpSessionListEntry[];
}

export interface AcpPromptResponse {
  stopReason: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedReadTokens?: number;
    thoughtTokens?: number;
    totalTokens?: number;
  };
  _meta?: {
    quota?: {
      token_count?: { input_tokens?: number; output_tokens?: number };
      model_usage?: Array<{
        model: string;
        token_count?: { input_tokens?: number; output_tokens?: number };
      }>;
    };
  };
}

export interface AcpPermissionEvent {
  requestId: number | string;
  sessionId: string;
  toolCall: ToolCallItem;
  options: PermissionOptionItem[];
}

export type AcpSessionUpdatePayload =
  | { sessionUpdate: "agent_message_chunk"; content?: { type?: string; text?: string } }
  | { sessionUpdate: "agent_thought_chunk"; content?: { type?: string; text?: string } }
  | {
      sessionUpdate: "tool_call" | "tool_call_update";
      toolCallId: string;
      status?: "pending" | "in_progress" | "completed" | "failed";
      title?: string;
      kind?: string;
      content?: unknown;
      locations?: Array<{ path: string; line?: number }>;
    }
  | { sessionUpdate: "plan"; entries?: PlanEntryItem[] }
  | {
      sessionUpdate: "usage_update";
      used: number;
      size: number;
      _meta?: {
        antigravity?: {
          turnUsage?: {
            inputTokens?: number;
            outputTokens?: number;
            cachedReadTokens?: number;
            cachedWriteTokens?: number;
            thoughtTokens?: number;
            totalTokens?: number;
          };
        };
      };
    }
  | { sessionUpdate: "config_option_update"; configOptions?: AcpConfigOption[] }
  | { sessionUpdate: "available_commands_update"; availableCommands?: SlashCommandInfo[] }
  | { sessionUpdate: "current_mode_update"; currentModeId?: string }
  | { sessionUpdate: string; [key: string]: unknown };

interface PendingRequest {
  method: string;
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * Gemini CLI (`gemini --acp`) と標準入出力の NDJSON (JSON-RPC 2.0) で通信するクライアント。
 */
export class GeminiAcpClient extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private nextId = 1;
  private pending = new Map<number | string, PendingRequest>();
  private disposed = false;
  private startedAt: number | null = null;

  constructor(private readonly spawnConfig: AcpSpawnConfig) {
    super();
  }

  get isRunning(): boolean {
    return this.proc !== null && !this.proc.killed && this.proc.exitCode === null;
  }

  get pid(): number | null {
    return this.proc?.pid ?? null;
  }

  get processStartedAt(): number | null {
    return this.startedAt;
  }

  async start(): Promise<void> {
    if (this.disposed) {
      throw new Error("AcpClient はすでに破棄されています。");
    }
    if (this.proc && this.proc.exitCode === null) {
      return;
    }

    const { command, args, cwd, useShell = false, env } = this.spawnConfig;
    const child = spawn(command, args, {
      cwd,
      shell: useShell,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    this.proc = child;
    this.startedAt = Date.now();
    this.rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });

    this.rl.on("line", (line) => {
      this.handleStdoutLine(line);
    });

    child.stdin.on("error", (err) => {
      this.emit("stderr", `stdin エラー: ${err.message}`);
    });

    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (text.trim()) {
        this.emit("stderr", text);
      }
    });

    child.on("error", (err) => {
      this.rejectAllPending(err);
      this.emit("error", err);
    });

    child.on("exit", (code, signal) => {
      const reason = new Error(
        `Gemini CLI exited (code=${code ?? "null"}, signal=${signal ?? "null"})`
      );
      this.rejectAllPending(reason);
      this.cleanupStreams();
      this.proc = null;
      this.startedAt = null;
      this.emit("exit", { code, signal });
    });
  }

  async initialize(): Promise<AcpInitializeResult> {
    return this.request<AcpInitializeResult>(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: {
          name: "agy-cli-chat-bridge",
          title: "Antigravity CLI Chat Bridge",
          version: "0.1.1",
        },
      },
      30000
    );
  }

  async newSession(cwd: string): Promise<AcpSessionResult> {
    return this.request<AcpSessionResult>(
      "session/new",
      {
        cwd,
        mcpServers: [],
      },
      45000
    );
  }

  async loadSession(sessionId: string, cwd: string): Promise<AcpSessionResult> {
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      throw new Error("読み込むセッション ID が無効です。");
    }
    const res = await this.request<Partial<AcpSessionResult>>(
      "session/load",
      {
        sessionId,
        cwd,
        mcpServers: [],
      },
      45000
    );
    return {
      ...res,
      // Gemini CLI の session/load 応答には sessionId が含まれないため呼び出し時の値を補完する
      sessionId:
        typeof res?.sessionId === "string" && res.sessionId.trim()
          ? res.sessionId
          : sessionId,
    };
  }

  async closeSession(sessionId: string): Promise<void> {
    await this.request("session/close", { sessionId }, 15000);
  }

  async listSessions(cwd: string): Promise<AcpSessionListResult> {
    const res = await this.request<Partial<AcpSessionListResult>>(
      "session/list",
      { cwd },
      15000
    );
    return {
      sessions: Array.isArray(res?.sessions) ? res.sessions : [],
    };
  }

  async forkSession(sessionId: string, cwd: string): Promise<AcpSessionResult> {
    return this.request<AcpSessionResult>(
      "session/fork",
      { sessionId, cwd },
      30000
    );
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string
  ): Promise<void> {
    await this.request(
      "session/set_config_option",
      { sessionId, configId, value },
      15000
    );
  }

  async prompt(
    sessionId: string,
    prompt: AcpContentBlock[],
    timeoutMs: number = 0
  ): Promise<AcpPromptResponse> {
    // 通常プロンプトは長時間ツール実行を考慮して既定 0ms だが、/about 等は上限時間を指定できる
    return this.request<AcpPromptResponse>(
      "session/prompt",
      {
        sessionId,
        prompt,
      },
      timeoutMs
    );
  }

  cancel(sessionId: string): void {
    if (!this.isRunning) return;
    // ACP 仕様上 session/cancel は id を持たない Notification として送信する
    this.sendRaw({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId },
    });
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    await this.request("session/set_mode", { sessionId, modeId }, 15000);
  }

  async setModel(sessionId: string, modelId: string): Promise<void> {
    await this.request("session/set_model", { sessionId, modelId }, 15000);
  }

  respondPermission(
    requestId: number | string,
    outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" }
  ): void {
    if (!this.isRunning) return;
    this.sendRaw({
      jsonrpc: "2.0",
      id: requestId,
      result: { outcome },
    });
  }

  /**
   * 進行中の全リクエストを拒否し、ACP プロセスと配下の全子孫プロセスを非同期で強制終了する。
   */
  async forceKillTree(): Promise<void> {
    this.disposed = true;
    const pid = this.proc?.pid;
    this.rejectAllPending(new Error("Gemini CLI とサブプロセスを強制終了しました。"));
    this.cleanupStreams();
    if (pid) {
      await killProcessTree(pid);
    }
    this.proc = null;
    this.startedAt = null;
    this.removeAllListeners();
  }

  dispose(): void {
    this.disposed = true;
    const proc = this.proc;
    const pid = proc?.pid;
    this.rejectAllPending(new Error("AcpClient が破棄されました。"));
    this.cleanupStreams();
    if (proc && proc.exitCode === null) {
      if (pid) {
        killProcessTreeSync(pid);
      } else {
        try {
          proc.kill();
        } catch {
          // 終了時の kill エラーは無視する
        }
      }
    }
    this.proc = null;
    this.startedAt = null;
    this.removeAllListeners();
  }

  private request<T>(
    method: string,
    params: unknown,
    timeoutMs: number
  ): Promise<T> {
    if (!this.isRunning || !this.proc) {
      return Promise.reject(new Error(`'${method}' を送信できません: Gemini CLI が起動していません。`));
    }

    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`ACP リクエスト '${method}' が ${timeoutMs}ms でタイムアウトしました。`));
        }, timeoutMs);
      }

      this.pending.set(id, {
        method,
        resolve: (val) => resolve(val as T),
        reject,
        timer,
      });

      this.sendRaw({
        jsonrpc: "2.0",
        id,
        method,
        params,
      });
    });
  }

  private sendRaw(payload: unknown): void {
    if (!this.proc || !this.proc.stdin.writable) {
      return;
    }
    try {
      this.proc.stdin.write(`${JSON.stringify(payload)}\n`, "utf8");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.emit("stderr", `stdin 書き込みエラー: ${msg}`);
    }
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      this.emit("log", trimmed);
      return;
    }

    if (
      msg.id !== undefined &&
      msg.id !== null &&
      ("result" in msg || "error" in msg)
    ) {
      const id = msg.id as number | string;
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);

      if ("error" in msg && msg.error) {
        const errObj = msg.error as { code?: number; message?: string; data?: unknown };
        const detail = errObj.data ? ` (${JSON.stringify(errObj.data)})` : "";
        entry.reject(
          new Error(`ACP エラー ${errObj.code ?? -32000}: ${errObj.message ?? "不明なエラー"}${detail}`)
        );
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    const method = typeof msg.method === "string" ? msg.method : "";
    const params = (msg.params || {}) as Record<string, unknown>;

    if (method === "session/update") {
      const update = params.update as AcpSessionUpdatePayload | undefined;
      if (update) {
        this.emit("sessionUpdate", {
          sessionId: String(params.sessionId ?? ""),
          update,
        });
      }
      return;
    }

    if (method === "session/request_permission" && msg.id !== undefined && msg.id !== null) {
      const rawToolCall = (params.toolCall || {}) as Record<string, unknown>;
      const contentText = extractToolCallText(rawToolCall.content);
      const toolCall: ToolCallItem = {
        toolCallId: String(rawToolCall.toolCallId ?? `perm-${msg.id}`),
        title: String(rawToolCall.title ?? "権限の確認が必要です"),
        kind: typeof rawToolCall.kind === "string" ? rawToolCall.kind : undefined,
        status: normalizeToolStatus(rawToolCall.status),
        contentText,
        locations: Array.isArray(rawToolCall.locations)
          ? (rawToolCall.locations as Array<{ path: string; line?: number }>)
          : undefined,
      };
      const options = Array.isArray(params.options)
        ? (params.options as PermissionOptionItem[])
        : [];
      const event: AcpPermissionEvent = {
        requestId: msg.id as number | string,
        sessionId: String(params.sessionId ?? ""),
        toolCall,
        options,
      };
      this.emit("permissionRequest", event);
      return;
    }

    // 未対応のサーバー発リクエストを受信した場合は JSON-RPC 仕様通り -32601 を返す
    if (msg.id !== undefined && msg.id !== null && method) {
      this.sendRaw({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: `Unsupported client method: ${method}` },
      });
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  private cleanupStreams(): void {
    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }
  }
}

export function extractToolCallText(content: unknown): string | undefined {
  if (!Array.isArray(content)) {
    return typeof content === "string" ? content : undefined;
  }
  const chunks: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (obj.type === "content" && obj.content && typeof obj.content === "object") {
      const inner = obj.content as Record<string, unknown>;
      if (typeof inner.text === "string") chunks.push(inner.text);
    } else if (obj.type === "diff") {
      const p = typeof obj.path === "string" ? obj.path : "";
      chunks.push(`差分: ${p}`);
    } else if (typeof obj.text === "string") {
      chunks.push(obj.text);
    }
  }
  return chunks.length > 0 ? chunks.join("\n") : undefined;
}

function normalizeToolStatus(raw: unknown): ToolCallItem["status"] {
  if (
    raw === "pending" ||
    raw === "in_progress" ||
    raw === "completed" ||
    raw === "failed"
  ) {
    return raw;
  }
  return "pending";
}

/**
 * Gemini CLI が承認モード変更時に送信する `[MODE_UPDATE] <modeId>` 通知チャンクを判別する。
 */
export function parseModeUpdateChunk(text: string): string | null {
  const match = text.match(/^\[MODE_UPDATE\]\s*([a-zA-Z0-9_-]+)\s*$/);
  return match ? match[1] : null;
}
