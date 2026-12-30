import { execFile, execFileSync } from "node:child_process";
import type { ChildProcessInfo } from "../shared/types.js";

export interface RawOsProcess {
  pid: number;
  parentPid: number;
  name: string;
  commandLine: string;
}

export type DescendantNode = Omit<ChildProcessInfo, "role">;

/**
 * Windows の `Get-CimInstance Win32_Process | ConvertTo-Json` 出力をプロセス配列へ変換する。
 */
export function parseWindowsProcessListJson(rawJson: string): RawOsProcess[] {
  const trimmed = rawJson.trim();
  if (!trimmed) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }

  const list = Array.isArray(parsed) ? parsed : [parsed];
  const result: RawOsProcess[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const pid = Number(obj.ProcessId);
    const parentPid = Number(obj.ParentProcessId);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(parentPid)) {
      continue;
    }
    const name = typeof obj.Name === "string" ? obj.Name : String(obj.Name ?? "process");
    const commandLine = typeof obj.CommandLine === "string" ? obj.CommandLine : "";
    result.push({ pid, parentPid, name, commandLine });
  }
  return result;
}

/**
 * POSIX (`ps -eo pid=,ppid=,comm=,args=`) の各行をプロセス配列へ変換する。
 */
export function parsePosixPsOutput(rawText: string): RawOsProcess[] {
  const lines = rawText.split(/\r?\n/);
  const result: RawOsProcess[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^(\d+)\s+(\d+)\s+(\S+)(?:\s+(.*))?$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const parentPid = Number(match[2]);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(parentPid)) {
      continue;
    }
    result.push({
      pid,
      parentPid,
      name: match[3],
      commandLine: (match[4] || "").trim(),
    });
  }
  return result;
}

/**
 * 指定された親 PID (`rootPid`) を起点に全子孫プロセスを幅優先で抽出する（循環参照保護あり）。
 */
export function buildDescendantTree(
  rootPid: number,
  processes: RawOsProcess[]
): DescendantNode[] {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return [];

  const byParent = new Map<number, RawOsProcess[]>();
  for (const proc of processes) {
    const list = byParent.get(proc.parentPid);
    if (list) {
      list.push(proc);
    } else {
      byParent.set(proc.parentPid, [proc]);
    }
  }

  const visited = new Set<number>([rootPid]);
  const queue: Array<{ pid: number; depth: number }> = [{ pid: rootPid, depth: 0 }];
  const descendants: DescendantNode[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = byParent.get(current.pid);
    if (!children) continue;

    for (const child of children) {
      if (visited.has(child.pid)) continue;
      visited.add(child.pid);
      const depth = current.depth + 1;
      descendants.push({
        pid: child.pid,
        parentPid: child.parentPid,
        name: child.name,
        commandLine: child.commandLine,
        depth,
      });
      queue.push({ pid: child.pid, depth });
    }
  }

  return descendants;
}

/**
 * 起動時スナップショットやコマンドライン文字列から子プロセスの役割を推定する。
 */
export function classifyChildProcessRole(
  name: string,
  commandLine: string,
  pid: number,
  baselinePids?: ReadonlySet<number>
): ChildProcessInfo["role"] {
  if (baselinePids?.has(pid)) {
    const lowerCmd = `${name} ${commandLine}`.toLowerCase();
    if (lowerCmd.includes("mcp") || lowerCmd.includes("npx") || lowerCmd.includes("node")) {
      return "mcp";
    }
    return "other";
  }
  const lower = commandLine.toLowerCase();
  if (lower.includes("mcp-server") || lower.includes("modelcontextprotocol")) {
    return "mcp";
  }
  return "tool";
}

export type KillTargetValidationResult =
  | {
      allowed: true;
      target: DescendantNode;
      role: ChildProcessInfo["role"];
    }
  | {
      allowed: false;
      reasonCode: "invalid_pid" | "parent_protected" | "not_found" | "mcp_protected";
      reason: string;
    };

/**
 * 個別子プロセス終了要求の対象 PID が、現在稼働中の親 ACP (`acpPid`) の正当かつ安全な子孫かを検証する。
 */
export function validateChildProcessKillTarget(
  targetPid: number,
  acpPid: number | null,
  descendants: readonly DescendantNode[],
  baselinePids?: ReadonlySet<number>
): KillTargetValidationResult {
  if (!Number.isInteger(targetPid) || targetPid <= 0) {
    return {
      allowed: false,
      reasonCode: "invalid_pid",
      reason: "Invalid process ID.",
    };
  }
  if (!acpPid || targetPid === acpPid) {
    return {
      allowed: false,
      reasonCode: "parent_protected",
      reason: "The parent ACP process cannot be killed individually (use Stop or Force Stop).",
    };
  }
  const target = descendants.find((d) => d.pid === targetPid);
  if (!target) {
    return {
      allowed: false,
      reasonCode: "not_found",
      reason: `Process PID ${targetPid} has already exited or is not a descendant process.`,
    };
  }
  const role = classifyChildProcessRole(
    target.name,
    target.commandLine,
    target.pid,
    baselinePids
  );
  if (role === "mcp") {
    return {
      allowed: false,
      reasonCode: "mcp_protected",
      reason: `PID ${targetPid} (${target.name}) is a shared MCP server and cannot be killed individually.`,
    };
  }
  return { allowed: true, target, role };
}

function execFileText(
  file: string,
  args: string[],
  timeoutMs: number
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(stdout || "");
      }
    );
  });
}

/**
 * 指定 PID 配下で稼働中の子孫プロセス一覧を取得する（取得失敗時は空配列を返す）。
 */
export async function listDescendantProcesses(
  rootPid: number
): Promise<DescendantNode[]> {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return [];
  try {
    if (process.platform === "win32") {
      const stdout = await execFileText(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress",
        ],
        3000
      );
      return buildDescendantTree(rootPid, parseWindowsProcessListJson(stdout));
    }

    const stdout = await execFileText(
      "ps",
      ["-eo", "pid=,ppid=,comm=,args="],
      2500
    );
    return buildDescendantTree(rootPid, parsePosixPsOutput(stdout));
  } catch {
    return [];
  }
}

function safeProcessKill(pid: number, signal?: NodeJS.Signals | number): void {
  try {
    process.kill(pid, signal);
  } catch {
    // すでに終了済みまたは権限不足の場合は無視する
  }
}

/**
 * 指定 PID とその全子孫プロセスを非同期で確実に終了させる。
 */
export async function killProcessTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return;

  if (process.platform === "win32") {
    try {
      await execFileText(
        "taskkill.exe",
        ["/PID", String(pid), "/T", "/F"],
        4000
      );
      return;
    } catch {
      safeProcessKill(pid, "SIGKILL");
      return;
    }
  }

  const descendants = await listDescendantProcesses(pid);
  // 子プロセスを末端（深い階層）から順に終了させる
  const orderedPids = [
    ...descendants.sort((a, b) => b.depth - a.depth).map((d) => d.pid),
    pid,
  ];
  for (const targetPid of orderedPids) {
    safeProcessKill(targetPid, "SIGTERM");
  }
  await new Promise((r) => setTimeout(r, 150));
  for (const targetPid of orderedPids) {
    safeProcessKill(targetPid, "SIGKILL");
  }
}

/**
 * `dispose()` / `deactivate()` 向けの同期版プロセスツリー強制終了。
 */
export function killProcessTreeSync(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) return;

  if (process.platform === "win32") {
    try {
      execFileSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        timeout: 3000,
        windowsHide: true,
      });
      return;
    } catch {
      safeProcessKill(pid, "SIGKILL");
      return;
    }
  }

  try {
    const stdout = execFileSync("ps", ["-eo", "pid=,ppid=,comm=,args="], {
      encoding: "utf8",
      timeout: 2000,
    });
    const descendants = buildDescendantTree(pid, parsePosixPsOutput(stdout));
    for (const d of descendants.sort((a, b) => b.depth - a.depth)) {
      safeProcessKill(d.pid, "SIGKILL");
    }
  } catch {
    // 取得失敗時は親 PID のみ終了する
  }
  safeProcessKill(pid, "SIGKILL");
}
