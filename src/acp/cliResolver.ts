import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface ResolvedCliCommand {
  command: string;
  args: string[];
  useShell: boolean;
  resolvedFrom: string;
}

export interface AgyCliOptions {
  skipPermissions?: boolean;
  processPerSession?: boolean;
  sandbox?: boolean;
  addDirs?: string[];
  agent?: string;
}

/**
 * Antigravity CLI (`agy acp --stdio`) を起動するための実行コマンドを解決する。
 * `agy.exe` はネイティブ Go バイナリであり Node.js ラッパーを経由せず直接起動する。
 */
export function resolveAgyCliCommand(
  configuredPath?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  _nodeExecutable: string = process.execPath,
  options: AgyCliOptions = {}
): ResolvedCliCommand {
  const args = buildAgyAcpArgs(options);
  const custom = (configuredPath || "").trim();
  if (custom) {
    return {
      command: custom,
      args,
      useShell: false,
      resolvedFrom: `setting:${custom}`,
    };
  }

  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA || "";
    if (localAppData) {
      const defaultExe = path.join(localAppData, "agy", "bin", "agy.exe");
      if (fs.existsSync(defaultExe)) {
        return {
          command: defaultExe,
          args,
          useShell: false,
          resolvedFrom: defaultExe,
        };
      }
    }

    const whereMatches = findExecutablesOnPath("agy", platform);
    if (whereMatches.length > 0) {
      const exe =
        whereMatches.find((m) => m.toLowerCase().endsWith(".exe")) ||
        whereMatches[0];
      return {
        command: exe,
        args,
        useShell: false,
        resolvedFrom: exe,
      };
    }

    return {
      command: "agy.exe",
      args,
      useShell: false,
      resolvedFrom: "PATH fallback",
    };
  }

  const unixMatches = findExecutablesOnPath("agy", platform);
  if (unixMatches.length > 0) {
    return {
      command: unixMatches[0],
      args,
      useShell: false,
      resolvedFrom: unixMatches[0],
    };
  }

  return {
    command: "agy",
    args,
    useShell: false,
    resolvedFrom: "PATH fallback",
  };
}

export function buildAgyAcpArgs(options: AgyCliOptions = {}): string[] {
  const args = ["acp", "--stdio"];
  if (options.skipPermissions) {
    args.push("--dangerously-skip-permissions");
  }
  if (options.processPerSession) {
    args.push("--process-per-session");
  }
  if (options.sandbox) {
    args.push("--sandbox");
  }
  if (options.agent && options.agent.trim()) {
    args.push("--agent", options.agent.trim());
  }
  if (Array.isArray(options.addDirs)) {
    for (const dir of options.addDirs) {
      if (dir && dir.trim()) {
        args.push("--add-dir", dir.trim());
      }
    }
  }
  return args;
}

/**
 * 既存呼び出し元との互換用エイリアス。
 * レガシー `approvalMode === "yolo"` は `skipPermissions: true` へ変換する。
 */
export function resolveGeminiCliCommand(
  configuredPath?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  nodeExecutable: string = process.execPath,
  approvalMode?: string,
  options: Omit<AgyCliOptions, "skipPermissions"> & { skipPermissions?: boolean } = {}
): ResolvedCliCommand {
  const normalizedApproval = (approvalMode || "").trim().toLowerCase();
  const legacyYolo = normalizedApproval === "yolo" || normalizedApproval === "turbo";
  return resolveAgyCliCommand(configuredPath, env, platform, nodeExecutable, {
    ...options,
    skipPermissions: options.skipPermissions ?? legacyYolo,
  });
}

function findExecutablesOnPath(
  binaryName: string,
  platform: NodeJS.Platform
): string[] {
  try {
    const tool = platform === "win32" ? "where.exe" : "which";
    const out = execFileSync(tool, [binaryName], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    });
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}
