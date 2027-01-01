import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { killProcessTree } from "../../acp/processTree.js";
import {
  DEFAULT_PERMISSION_POLICY,
  isDbMutatingCommand,
  resolveEffectiveFilePermissions,
  type PermissionPolicy,
} from "../../shared/permissionPolicy.js";
import { parseStandaloneNodeEval } from "../specValidator.js";
import type { AcceptanceEvidence, HarnessAgentNode, RunState } from "../types.js";
import type { SchedulerContext } from "./agentState.js";

export interface ShellCheckHooks {
  onSpawn?: (pid: number) => void;
  onExit?: (pid: number) => void;
}

function runSingleShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  hooks?: ShellCheckHooks
): Promise<{ exitCode: number; output: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const maxLen = 4 * 1024 * 1024;
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    const nodeEvalCode =
      process.platform === "win32" ? parseStandaloneNodeEval(command) : null;
    const psCommand =
      process.platform === "win32" &&
      /^\s*Test-Path\b/i.test(command) &&
      !/[;|&`\r\n]/.test(command)
        ? `if (-not (${command.trim()})) { exit 1 }`
        : command;

    let tempPs1Path: string | null = null;
    const cleanupTempPs1 = () => {
      if (!tempPs1Path) return;
      const p = tempPs1Path;
      tempPs1Path = null;
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // Ignore cleanup EBUSY
      }
    };

    if (process.platform === "win32" && nodeEvalCode === null) {
      try {
        const candidate = path.join(
          os.tmpdir(),
          `agy-check-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.ps1`
        );
        const psScript = [
          "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)",
          "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
          "$OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
          "$PSDefaultParameterValues['Get-Content:Encoding'] = 'UTF8'",
          "$PSDefaultParameterValues['Select-String:Encoding'] = 'UTF8'",
          "$global:LASTEXITCODE = 0",
          psCommand,
          "if (-not $?) { exit $(if ($LASTEXITCODE) { $LASTEXITCODE } else { 1 }) }",
          "if ($LASTEXITCODE) { exit $LASTEXITCODE }",
        ].join("\r\n");
        // Write UTF-8 with BOM so Windows PowerShell 5.1 preserves Vietnamese/CJK literals & Get-Content UTF-8
        fs.writeFileSync(candidate, `\uFEFF${psScript}\r\n`, "utf8");
        tempPs1Path = candidate;
      } catch {
        tempPs1Path = null;
      }
    }

    const child =
      nodeEvalCode !== null
        ? spawn("node", ["-e", nodeEvalCode], {
            cwd,
            windowsHide: true,
            shell: false,
            stdio: ["ignore", "pipe", "pipe"],
          })
        : process.platform === "win32"
        ? tempPs1Path
          ? spawn(
              "powershell.exe",
              ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", tempPs1Path],
              {
                cwd,
                windowsHide: true,
                stdio: ["ignore", "pipe", "pipe"],
              }
            )
          : spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", psCommand], {
              cwd,
              windowsHide: true,
              stdio: ["ignore", "pipe", "pipe"],
            })
        : spawn(command, {
            cwd,
            shell: true,
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          });

    const pid = child.pid;
    if (pid) {
      hooks?.onSpawn?.(pid);
    }

    const timer = setTimeout(() => {
      if (settled) return;
      if (pid) {
        void killProcessTree(pid);
      } else {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
      finish(1, `${stdout}\n${stderr}\nCommand timed out after ${Math.round(timeoutMs / 1000)}s.`);
    }, timeoutMs);

    const finish = (exitCode: number, fallbackMsg?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stdout += stdoutDecoder.end();
      stderr += stderrDecoder.end();
      if (pid) {
        hooks?.onExit?.(pid);
      }
      const combined = (fallbackMsg ?? `${stdout || ""}\n${stderr || ""}`).trim().slice(-2000);
      resolve({ exitCode, output: combined });
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < maxLen) stdout += stdoutDecoder.write(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < maxLen) stderr += stderrDecoder.write(chunk);
    });
    child.once("error", (err) => {
      cleanupTempPs1();
      finish(1, `${stdout || ""}\n${stderr || ""}\n${err.message}`);
    });
    child.once("close", (code) => {
      cleanupTempPs1();
      finish(typeof code === "number" ? code : 1);
    });
  });
}

export const AC_SECRET_CMD_REGEX =
  /(^|[\s'"\\/>;=])(\.env(?:\.[a-z0-9_-]+)?|id_rsa|id_ed25519|credentials\.json|[^\s'"\\/>;]+\.(?:pem|pfx|p12))(?=$|[\s'"`;|&)])/i;
export const AC_CONTROL_PLANE_CMD_REGEX =
  /(^|[\s'"\\/>;=])(?:\.agy-run|\.git)(?:[\\/]|$|\s|['"`;|&)])/i;
export const AC_DYNAMIC_EVAL_REGEX =
  /(?:^|[;|&(`"'\r\n]\s*)(?:invoke-expression|iex)\b/i;
const AC_SHELL_DELETE_REGEX =
  /(?:^|[\s;|&(`{])(?:remove-item|rename-item|move-item|rm\s+-rf|del\s+\/)\b|(?:^|[;|&(`{\r\n]\s*)(?:ri|rm|del|erase|mv|ren|rd|rmdir|rni)\s+|\[(?:system\.)?io\.file\]::(?:delete|move)|\bgit\s+(?:checkout\s+--|restore\b|reset\s+--hard|clean\s+-[a-z]*f|rm\b|mv\b|stash\s+drop\b)/i;
const AC_SHELL_EDIT_REGEX =
  /(?:^|[\s;|&(`{])(?:set-content|add-content|clear-content|out-file|new-item|copy-item|tee-object)\b|(?:^|[;|&(`{\r\n]\s*)(?:sc|ac|ni|cp|md|mkdir|clc|tee)\s+|\b(?:invoke-webrequest|iwr|invoke-restmethod|irm)\b[^\r\n;|&]*\s+-outf(?:i(?:l(?:e)?)?)?(?:\s|:|=)|\bcurl(?:\.exe)?\b[^\r\n;|&]*\s+(?:--output(?:\s|=)|-o(?!\s|$)\S+|-o(?:\s|=))|\bwget(?:\.exe)?\b[^\r\n;|&]*\s+(?:--output-document(?:\s|=)|-O(?!\s|$)\S+|-O(?:\s|=))|\[(?:system\.)?io\.file\]::(?:write|append|copy|create)|\bgit\s+(?:apply\b|stash\s+(?:pop|apply)\b)|(?<![=-])>{1,2}\s*(?!\$null(?=$|[\s;|&)>])|\/dev\/null(?=$|[\s;|&)>])|nul(?=$|[\s;|&)>]))[^\s&|>]+/i;
const AC_INLINE_DELETE_REGEX =
  /(?:\b(?:unlink|unlinkSync|rmSync|rmdir|rmdirSync|rename|renameSync)\b|(?:\b(?:fs\.promises|fs|fsp)|require\s*\(\s*['"](?:node:)?fs(?:\/promises)?['"]\s*\)(?:\.promises)?)\.rm\s*\()/i;
const AC_INLINE_EDIT_REGEX =
  /(?:\b(?:writeFile|writeFileSync|appendFile|appendFileSync|copyFile|copyFileSync|cpSync|mkdir|mkdirSync|truncate|truncateSync|chmod|chmodSync|symlink|symlinkSync|createWriteStream|writeSync|openSync)\b|(?:\b(?:fs\.promises|fs|fsp)|require\s*\(\s*['"](?:node:)?fs(?:\/promises)?['"]\s*\)(?:\.promises)?)\.(?:cp|write)\s*\()/i;
const AC_INLINE_PYTHON_DELETE_REGEX =
  /\b(?:os\.(?:remove|unlink|rename|replace|rmdir)|shutil\.(?:rmtree|move))\b/i;
const AC_INLINE_PYTHON_EDIT_REGEX =
  /\b(?:open\s*\([^)]*['"][wax+]|os\.makedirs|os\.mkdir|shutil\.copy\w*|\.write_(?:text|bytes)\s*\()/i;
const AC_NESTED_SHELL_DELETE_REGEX =
  /(?:^|[\s;|&('"`:])(?:remove-item|rename-item|move-item|rm\s+-rf|del\s+\/)\b|(?:^|[\s;|&('"`:])(?:ri|rm|del|erase|mv|ren|rd|rmdir|rni)\s+|\[(?:system\.)?io\.file\]::(?:delete|move)|\bgit\s+(?:checkout\s+--|restore\b|reset\s+--hard|clean\s+-[a-z]*f|rm\b|mv\b|stash\s+drop\b)/i;
const AC_NESTED_SHELL_EDIT_REGEX =
  /(?:^|[\s;|&('"`:])(?:set-content|add-content|clear-content|out-file|new-item|copy-item|tee-object)\b|(?:^|[\s;|&('"`:])(?:sc|ac|ni|cp|md|mkdir|clc|tee)\s+|\b(?:invoke-webrequest|iwr|invoke-restmethod|irm)\b[^\r\n;|&]*\s+-outf(?:i(?:l(?:e)?)?)?(?:\s|:|=)|\bcurl(?:\.exe)?\b[^\r\n;|&]*\s+(?:--output(?:\s|=)|-o(?!\s|$)\S+|-o(?:\s|=))|\bwget(?:\.exe)?\b[^\r\n;|&]*\s+(?:--output-document(?:\s|=)|-O(?!\s|$)\S+|-O(?:\s|=))|\[(?:system\.)?io\.file\]::(?:write|append|copy|create)|\bgit\s+(?:apply\b|stash\s+(?:pop|apply)\b)|(?<![=-])>{1,2}\s*(?!\$null(?=$|[\s;|&)>"'])|\/dev\/null(?=$|[\s;|&)>"'])|nul(?=$|[\s;|&)>"']))[^\s&|>"']+/i;

export function sanitizeArtifactId(id: string): string {
  return String(id || "item").replace(/[^a-zA-Z0-9._-]/g, "_");
}

function stripQuotedForPolicy(cmd: string): string {
  const withoutHereStrings = cmd
    .replace(/@'\r?\n[\s\S]*?\r?\n'@/g, "''")
    .replace(/@"\r?\n[\s\S]*?\r?\n"@/g, '""');
  let out = "";
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < withoutHereStrings.length; i++) {
    const ch = withoutHereStrings[i];
    if (ch === "'" && !inDouble) {
      if (inSingle && withoutHereStrings[i + 1] === "'") {
        i++;
        continue;
      }
      inSingle = !inSingle;
      out += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      if (inDouble) {
        let bs = 0;
        for (let j = i - 1; j >= 0 && withoutHereStrings[j] === "\\"; j--) bs++;
        if (bs % 2 === 1 || withoutHereStrings[i - 1] === "`") continue;
      }
      inDouble = !inDouble;
      out += ch;
      continue;
    }
    if (!inSingle && !inDouble) out += ch;
  }
  return out;
}

function expandHomeToken(candidate: string): string | null {
  const home = os.homedir();
  const temp = os.tmpdir();
  if (candidate === "~" || /^~[\\/]/.test(candidate)) {
    return path.join(home, candidate.slice(1));
  }
  const mBrace = candidate.match(/^\$\{HOME\}(?:([\\/].*))?$/i);
  if (mBrace) return path.join(home, mBrace[1] || "");
  if (/^\$HOME(?:[\\/]|$)/i.test(candidate)) {
    return path.join(home, candidate.slice(5));
  }
  const mPsEnv = candidate.match(/^\$env:(USERPROFILE|HOME|APPDATA|LOCALAPPDATA|TEMP|TMP)(?:([\\/].*))?$/i);
  if (mPsEnv) {
    const key = mPsEnv[1].toUpperCase();
    const base = process.env[key] || (key === "TEMP" || key === "TMP" ? temp : home);
    return path.join(base, mPsEnv[2] || "");
  }
  const mCmdEnv = candidate.match(/^%(USERPROFILE|HOME|APPDATA|LOCALAPPDATA|TEMP|TMP)%(?:([\\/].*))?$/i);
  if (mCmdEnv) {
    const key = mCmdEnv[1].toUpperCase();
    const base = process.env[key] || (key === "TEMP" || key === "TMP" ? temp : home);
    return path.join(base, mCmdEnv[2] || "");
  }
  return null;
}

const AC_EXTERNAL_ENV_EXPR_REGEX =
  /\b(?:process\.env\.(?:USERPROFILE|HOME|APPDATA|LOCALAPPDATA|TEMP|TMP)|process\.env\[['"](?:USERPROFILE|HOME|APPDATA|LOCALAPPDATA|TEMP|TMP)['"]\]|(?:os\.)?homedir\s*\(\s*\)|(?:os\.)?tmpdir\s*\(\s*\)|os\.path\.expanduser\s*\()/i;

function findOutsidePathToken(cmd: string, workspaceRoot: string): string | null {
  const exprMatch = cmd.match(AC_EXTERNAL_ENV_EXPR_REGEX);
  if (exprMatch) {
    return exprMatch[0];
  }
  const tokenRegex = /"([^"]+)"|'([^']+)'|([^\s;|&<>(),]+)/g;
  const resolvedRoot = path.resolve(workspaceRoot);
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(cmd)) !== null) {
    const raw = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (!raw || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) continue;
    const candidates = [raw];
    const innerRegex = /(?:\.\.[\\/][^\s'"`(),;]+|~[\\/][^\s'"`(),;]+|\$\{HOME\}(?:[\\/][^\s'"`(),;]+)?|\$HOME(?:[\\/][^\s'"`(),;]+)?|\$env:(?:USERPROFILE|HOME|APPDATA|LOCALAPPDATA|TEMP|TMP)(?:[\\/][^\s'"`(),;]+)?|%(?:USERPROFILE|HOME|APPDATA|LOCALAPPDATA|TEMP|TMP)%(?:[\\/][^\s'"`(),;]+)?|[a-zA-Z]:[\\/][^\s'"`(),;]+|\\\\[^\s'"`(),;]+)/gi;
    let inner: RegExpExecArray | null;
    while ((inner = innerRegex.exec(raw)) !== null) {
      candidates.push(inner[0]);
    }
    for (const c of candidates) {
      const expandedHome = expandHomeToken(c);
      if (expandedHome !== null) {
        const relHome = path.relative(resolvedRoot, path.resolve(expandedHome));
        if (relHome.startsWith("..") || path.isAbsolute(relHome)) return c;
        continue;
      }
      const looksExternal =
        /(^|[\\/])\.\.(?:[\\/]|$)/.test(c) ||
        /^[a-zA-Z]:[\\/]/.test(c) ||
        /^\\\\/.test(c) ||
        (process.platform !== "win32" && c.startsWith("/"));
      if (!looksExternal) continue;
      const rel = path.relative(resolvedRoot, path.resolve(workspaceRoot, c));
      if (rel.startsWith("..") || path.isAbsolute(rel)) return c;
    }
  }
  return null;
}

/** Validate an LLM-generated acceptance command against the active permission policy. */
export function getAcceptanceCommandBlockReason(
  command: string,
  workspaceRoot: string,
  policy?: PermissionPolicy
): string | null {
  const cmd = String(command || "").trim();
  if (!cmd) return null;
  const effPolicy = policy ?? DEFAULT_PERMISSION_POLICY;
  const dbMode = effPolicy.dbAccessMode ?? "readonly";
  const eff = resolveEffectiveFilePermissions(effPolicy);

  if (/(?:^|[\s;|&(])(?:powershell|pwsh)(?:\.exe)?(?:\s+[^\r\n;|&]*?)?\s+-(?:e|ec|enc|encodedcommand)\b/i.test(cmd)) {
    return "Blocked by safety rule: encoded PowerShell acceptance commands are not allowed.";
  }
  if (AC_DYNAMIC_EVAL_REGEX.test(cmd)) {
    return "Blocked by safety rule: dynamic PowerShell execution (Invoke-Expression/iex) is not allowed.";
  }

  if (dbMode !== "readwrite" && isDbMutatingCommand(cmd)) {
    return "Blocked by DB Read-only policy: mutating SQL/ORM acceptance check is not allowed.";
  }

  const unquoted = stripQuotedForPolicy(cmd);
  const nodePrefix =
    /(?:^|[\s;|&(])node(?:\.exe)?(?:\s+[^\r\n;|&]*?)?\s+(?:-[ep]|--eval|--print)\b/i.test(cmd);
  const pyPrefix =
    /(?:^|[\s;|&(])python(?:\d+(?:\.\d+)*)?(?:\.exe)?(?:\s+[^\r\n;|&]*?)?\s+-c\b/i.test(cmd);
  const nestedWrapper =
    /(?:^|[\s;|&(])(?:(?:powershell|pwsh)(?:\.exe)?\b[^\r\n;|&]*\s+(?:-c|-command)\b|cmd(?:\.exe)?\b[^\r\n;|&]*\s+\/[ck]\b|(?:bash|sh)(?:\.exe)?\b[^\r\n;|&]*\s+-c\b)/i.test(cmd);

  const hasEditOp =
    AC_SHELL_EDIT_REGEX.test(unquoted) ||
    (nodePrefix && AC_INLINE_EDIT_REGEX.test(cmd)) ||
    (pyPrefix && AC_INLINE_PYTHON_EDIT_REGEX.test(cmd)) ||
    (nestedWrapper &&
      (AC_SHELL_EDIT_REGEX.test(cmd) ||
        AC_NESTED_SHELL_EDIT_REGEX.test(cmd) ||
        AC_INLINE_EDIT_REGEX.test(cmd) ||
        AC_INLINE_PYTHON_EDIT_REGEX.test(cmd)));
  const hasDeleteOp =
    AC_SHELL_DELETE_REGEX.test(unquoted) ||
    (nodePrefix && AC_INLINE_DELETE_REGEX.test(cmd)) ||
    (pyPrefix && AC_INLINE_PYTHON_DELETE_REGEX.test(cmd)) ||
    (nestedWrapper &&
      (AC_SHELL_DELETE_REGEX.test(cmd) ||
        AC_NESTED_SHELL_DELETE_REGEX.test(cmd) ||
        AC_INLINE_DELETE_REGEX.test(cmd) ||
        AC_INLINE_PYTHON_DELETE_REGEX.test(cmd)));

  if (hasEditOp || hasDeleteOp) {
    if (AC_SECRET_CMD_REGEX.test(cmd)) {
      return "Blocked by safety rule: acceptance check cannot modify secret/environment files.";
    }
    if (AC_CONTROL_PLANE_CMD_REGEX.test(cmd)) {
      return "Blocked by safety rule: acceptance check cannot modify harness control-plane directories (.agy-run/ or .git/).";
    }
    if (!eff.outsideScope) {
      const externalTarget = findOutsidePathToken(cmd, workspaceRoot);
      if (externalTarget) {
        return `Blocked by safety rule: acceptance check cannot modify path outside workspace ('${externalTarget}').`;
      }
    }
    if (!eff.workspaceScope) {
      return "Blocked by safety rule: workspace file writes are currently disabled in Settings.";
    }
    if (hasEditOp && !eff.allowEdit) {
      return "Blocked by safety rule: file editing/creation (EDIT) is disabled in Settings.";
    }
    if (hasDeleteOp && !eff.allowDelete) {
      return "Blocked by safety rule: file deletion/move (DELETE) is disabled in Settings.";
    }
  }
  return null;
}

/**
 * Split `;` and `&&` chained commands outside single/double quotes and `{...}` blocks
 * so Windows PowerShell 5.1 can run `cmd1 && cmd2` sequentially with fail-fast semantics.
 */
export function splitShellCheckCommands(
  command: string,
  options?: { splitSemicolon?: boolean }
): string[] {
  const splitSemicolon = options?.splitSemicolon ?? true;
  const parts: string[] = [];
  let cur = "";
  let inSingle = false;
  let inDouble = false;
  let braceDepth = 0;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (ch === "'" && !inDouble) {
      if (inSingle && command[i + 1] === "'") {
        cur += "''";
        i++;
        continue;
      }
      inSingle = !inSingle;
      cur += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      let bs = 0;
      for (let j = i - 1; j >= 0 && command[j] === "\\"; j--) bs++;
      if (!(inDouble && (bs % 2 === 1 || command[i - 1] === "`"))) {
        inDouble = !inDouble;
      }
      cur += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === "{") {
        braceDepth++;
        cur += ch;
        continue;
      }
      if (ch === "}" && braceDepth > 0) {
        braceDepth--;
        cur += ch;
        continue;
      }
      if (braceDepth === 0) {
        if (splitSemicolon && ch === ";") {
          if (cur.trim()) parts.push(cur.trim());
          cur = "";
          continue;
        }
        if (ch === "&" && command[i + 1] === "&") {
          if (cur.trim()) parts.push(cur.trim());
          cur = "";
          i++;
          continue;
        }
      }
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function tryApplyShellDirChange(
  part: string,
  currentCwd: string,
  cwdStack: string[]
): { handled: true; nextCwd: string } | { handled: false } {
  const trimmed = part.trim();
  if (!trimmed) return { handled: false };

  if (/^(?:pop-location|popd)\s*$/i.test(trimmed)) {
    const popped = cwdStack.pop();
    if (!popped) return { handled: false };
    return { handled: true, nextCwd: popped };
  }

  const pushMatch = trimmed.match(/^(?:push-location|pushd)\s+(?:(?:-literalpath|-path)\s+)*(.+)$/i);
  const cdMatch = pushMatch
    ? null
    : trimmed.match(/^(?:cd|chdir|set-location|sl)\s+(?:(?:-literalpath|-path|\/d)\s+)*(.+)$/i);
  const match = pushMatch || cdMatch;
  if (!match) return { handled: false };

  let rawTarget = match[1].trim();
  if (!rawTarget || /[|&><`$\r\n;]/.test(rawTarget)) {
    return { handled: false };
  }
  if (rawTarget.startsWith("'") && rawTarget.endsWith("'") && rawTarget.length >= 2) {
    rawTarget = rawTarget.slice(1, -1).replace(/''/g, "'");
  } else if (rawTarget.startsWith('"') && rawTarget.endsWith('"') && rawTarget.length >= 2) {
    rawTarget = rawTarget.slice(1, -1);
  }
  if (!rawTarget) return { handled: false };

  const nextDir = path.resolve(currentCwd, rawTarget);
  try {
    if (!fs.existsSync(nextDir) || !fs.statSync(nextDir).isDirectory()) {
      return { handled: false };
    }
  } catch {
    return { handled: false };
  }
  if (pushMatch) {
    cwdStack.push(currentCwd);
  }
  return { handled: true, nextCwd: nextDir };
}

export async function runShellCheck(
  command: string,
  cwd: string,
  timeoutMs: number = 120000,
  hooks?: ShellCheckHooks & { isCancelled?: () => boolean }
): Promise<{ exitCode: number; output: string }> {
  // On Windows, execute standalone `node -e "..."` directly via node without PowerShell 5.1 quote mangling
  if (process.platform === "win32" && parseStandaloneNodeEval(command) !== null) {
    return runSingleShellCommand(command, cwd, timeoutMs, hooks);
  }
  // On Windows PowerShell 5.1, preserve `;` inside stateful commands using `$vars`
  // while still splitting top-level `&&` chains so fail-fast works.
  const hasPsVar = process.platform === "win32" && /\$/.test(command);
  const parts = splitShellCheckCommands(command, { splitSemicolon: !hasPsVar });
  if (parts.length === 0) {
    return { exitCode: 0, output: "" };
  }

  // Keep single stateful PowerShell commands (variables/scriptblocks) intact on Windows
  if (parts.length === 1) {
    return runSingleShellCommand(parts[0], cwd, timeoutMs, hooks);
  }

  const outputs: string[] = [];
  let currentCwd = cwd;
  const cwdStack: string[] = [];
  for (const part of parts) {
    if (hooks?.isCancelled?.()) {
      return { exitCode: 130, output: outputs.join("\n").slice(-2000) || "Cancelled by user." };
    }
    const dirChange = tryApplyShellDirChange(part, currentCwd, cwdStack);
    if (dirChange.handled) {
      currentCwd = dirChange.nextCwd;
      continue;
    }
    const res = await runSingleShellCommand(part, currentCwd, timeoutMs, hooks);
    if (res.output) outputs.push(res.output);
    if (res.exitCode !== 0) {
      return { exitCode: res.exitCode, output: outputs.join("\n").slice(-2000) };
    }
  }
  return { exitCode: 0, output: outputs.join("\n").slice(-2000) };
}

/**
 * Returns true if a failing `git status` command AC reported ONLY files that were
 * NOT touched by this run (i.e. pre-existing user changes in the working tree).
 */
export function isGitStatusOnlyPreExistingDirty(
  acCheck: string,
  output: string,
  touchedFiles: string[]
): { onlyPreExisting: boolean; reportedFiles: string[] } {
  if (!/\bgit\s+status\b[^;&|]*(?:--porcelain|--short|\s-s\b)/i.test(acCheck)) {
    return { onlyPreExisting: false, reportedFiles: [] };
  }
  const lines = String(output || "")
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0 && !l.startsWith("warning:"));
  const reportedFiles: string[] = [];
  for (const line of lines) {
    const m = line.match(/^\s*[MADRCU?!]{1,2}\s+(.+)$/);
    if (!m) {
      return { onlyPreExisting: false, reportedFiles: [] };
    }
    const parts = m[1].includes(" -> ") ? m[1].split(" -> ") : [m[1]];
    for (const part of parts) {
      const trimmed = part.trim();
      const isQuoted = /^".*"$/.test(trimmed);
      const cleaned = trimmed.replace(/^"|"$/g, "").replace(/\\/g, "/").replace(/^\.\//, "");
      if (!cleaned) continue;
      // Reject unquoted multi-word non-path text (e.g. "A test failed" from a chained command)
      if (!isQuoted && /\s/.test(cleaned) && !/[/.]/.test(cleaned)) {
        return { onlyPreExisting: false, reportedFiles: [] };
      }
      reportedFiles.push(cleaned);
    }
  }
  if (reportedFiles.length === 0) {
    return { onlyPreExisting: false, reportedFiles: [] };
  }
  const touchedSet = new Set(
    touchedFiles.map((f) => f.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase())
  );
  const touchesAnyRunFile = reportedFiles.some((f) => {
    const lower = f.toLowerCase();
    if (touchedSet.has(lower)) return true;
    const dirPrefix = lower.endsWith("/") ? lower : `${lower}/`;
    for (const t of touchedSet) {
      if (t.startsWith(dirPrefix)) return true;
    }
    return false;
  });
  return { onlyPreExisting: !touchesAnyRunFile, reportedFiles };
}

function writeEvidenceLog(
  runDir: string,
  acId: string,
  label: string,
  exitCode: number,
  body: string
): void {
  const evPath = path.join(runDir, "evidence", `${sanitizeArtifactId(acId)}.log`);
  fs.mkdirSync(path.dirname(evPath), { recursive: true });
  fs.writeFileSync(evPath, `${label}\nEXIT: ${exitCode}\n\n${body}\n`, "utf8");
}

export async function runAcceptanceChecks(
  ctx: SchedulerContext,
  state: RunState,
  recentlyChangedFiles?: string[]
): Promise<void> {
  if (!state.spec) return;
  const runDir = ctx.getRunDir(state.runId);
  const hasMachineChecks = state.spec.requirements.some((r) =>
    (r.acceptance || []).some((ac) => ac.how === "static" || ac.how === "command")
  );
  let verifyNode: HarnessAgentNode | undefined;
  if (hasMachineChecks) {
    verifyNode = ctx.upsertAgent(state, {
      id: "verify",
      role: "tester",
      title: "Acceptance Checks",
      waveIndex: 80,
      waveLabel: ctx.escCopy("Verify", "Kiểm thử", "検証"),
      dependsOn: [],
      ownedPaths: ["read-only"],
      directiveSummary: ctx.escCopy(
        "Run static and command acceptance checks",
        "Chạy kiểm tra nghiệm thu static và command",
        "static / command の受入検証を実行"
      ),
      status: "running",
    });
    verifyNode.tools = [];
    verifyNode.errorDetails = [];
    verifyNode.errorCount = 0;
    verifyNode.recovered = false;
    ctx.saveState(state);
  }
  const pushVerifyTool = (acId: string, target: string, passed: boolean) => {
    if (!verifyNode) return;
    verifyNode.tools.push({
      key: `verify-${acId}-${verifyNode.tools.length}`,
      name: acId,
      target: target.slice(0, 600),
      status: passed ? "done" : "error",
    });
    if (verifyNode.tools.length > 100) {
      verifyNode.tools.splice(0, verifyNode.tools.length - 100);
    }
  };
  const evidence: AcceptanceEvidence[] = [];
  for (const req of state.spec.requirements) {
    if (ctx.isStopped(state.runId)) return;
    for (const ac of req.acceptance) {
      if (ctx.isStopped(state.runId)) return;
      if (ac.how === "static") {
        const rawCheck = ac.check.trim();
        const cleanedPath = rawCheck.replace(/:\d+(?::\d+)?$/, "");
        const isEscapingPath =
          cleanedPath.length > 0 &&
          !/[\s;|&<>(){}]/.test(cleanedPath) &&
          (cleanedPath.startsWith("..") ||
            /(^|[\\/])\.\.(?:[\\/]|$)/.test(cleanedPath) ||
            path.isAbsolute(cleanedPath) ||
            /^[a-zA-Z]:/.test(cleanedPath) ||
            cleanedPath.startsWith("\\\\"));
        if (isEscapingPath) {
          const ev: AcceptanceEvidence = {
            acId: ac.id,
            requirementId: req.id,
            how: ac.how,
            passed: false,
            exitCode: 1,
            outputSummary: `Static path escapes workspace: ${rawCheck}`,
            checkedAt: new Date().toISOString(),
          };
          evidence.push(ev);
          pushVerifyTool(ac.id, rawCheck, false);
          writeEvidenceLog(runDir, ac.id, `STATIC: ${rawCheck}`, 1, ev.outputSummary);
          continue;
        }
        const isRelPath =
          cleanedPath.length > 0 &&
          !/[\s;|&<>(){}]/.test(cleanedPath) &&
          !path.isAbsolute(cleanedPath) &&
          !cleanedPath.startsWith("..");
        if (!isRelPath) {
          const ev: AcceptanceEvidence = {
            acId: ac.id,
            requirementId: req.id,
            how: ac.how,
            passed: true,
            exitCode: 0,
            outputSummary: `Static descriptive check (requires reviewer/acceptor verification): ${rawCheck}`,
            checkedAt: new Date().toISOString(),
          };
          evidence.push(ev);
          pushVerifyTool(ac.id, rawCheck, true);
          continue;
        }
        const abs = path.resolve(ctx.options.workspaceRoot, cleanedPath);
        const relToRoot = path.relative(path.resolve(ctx.options.workspaceRoot), abs);
        const exists = !relToRoot.startsWith("..") && !path.isAbsolute(relToRoot) && fs.existsSync(abs);
        const ev: AcceptanceEvidence = {
          acId: ac.id,
          requirementId: req.id,
          how: ac.how,
          passed: exists,
          exitCode: exists ? 0 : 1,
          outputSummary: exists
            ? `Static path exists: ${rawCheck}`
            : `Static path missing: ${rawCheck}`,
          checkedAt: new Date().toISOString(),
        };
        evidence.push(ev);
        pushVerifyTool(ac.id, rawCheck, exists);
        writeEvidenceLog(runDir, ac.id, `STATIC: ${rawCheck}`, ev.exitCode ?? 1, ev.outputSummary);
        continue;
      }
      if (ac.how !== "command") continue;
      const policy = ctx.options.callbacks?.getPermissionPolicy?.();
      const blockReason = getAcceptanceCommandBlockReason(
        ac.check,
        ctx.options.workspaceRoot,
        policy
      );
      if (blockReason) {
        const ev: AcceptanceEvidence = {
          acId: ac.id,
          requirementId: req.id,
          how: ac.how,
          passed: false,
          exitCode: 1,
          outputSummary: blockReason,
          checkedAt: new Date().toISOString(),
        };
        evidence.push(ev);
        pushVerifyTool(ac.id, ac.check, false);
        writeEvidenceLog(runDir, ac.id, `CMD: ${ac.check}`, 1, blockReason);
        ctx.appendLedger(state.runId, `Acceptance check '${ac.id}' blocked: ${blockReason}`);
        continue;
      }
      ctx.recordActivity(state, "verify", "tool", `check ${ac.id}: ${ac.check}`, "active", true);
      const result = await ctx.buildMutex.runExclusive(() =>
        runShellCheck(ac.check, ctx.options.workspaceRoot, 120000, {
          isCancelled: () => ctx.isStopped(state.runId),
          onSpawn: (pid) => ctx.activeCheckPids.add(pid),
          onExit: (pid) => ctx.activeCheckPids.delete(pid),
        })
      );
      if (ctx.isStopped(state.runId)) return;
      let passed = result.exitCode === 0;
      let outputSummary = result.output;
      if (!passed) {
        const gitCheck = isGitStatusOnlyPreExistingDirty(
          ac.check,
          result.output,
          state.touchedFiles
        );
        if (gitCheck.onlyPreExisting) {
          passed = true;
          outputSummary = `PASS (ignored pre-existing user-dirty file(s) not touched by this run: ${gitCheck.reportedFiles.join(", ")})`;
          ctx.appendLedger(
            state.runId,
            `AC '${ac.id}' passed after ignoring pre-existing dirty file(s): ${gitCheck.reportedFiles.join(", ")}`
          );
        }
      }
      const ev: AcceptanceEvidence = {
        acId: ac.id,
        requirementId: req.id,
        how: ac.how,
        passed,
        exitCode: passed ? 0 : result.exitCode,
        outputSummary,
        checkedAt: new Date().toISOString(),
      };
      evidence.push(ev);
      pushVerifyTool(ac.id, ac.check, ev.passed);
      writeEvidenceLog(runDir, ac.id, `CMD: ${ac.check}`, ev.exitCode ?? 1, outputSummary);
    }
  }
  const savedFpMap = state.verifiedFalsePositiveAcs;
  if (savedFpMap && Object.keys(savedFpMap).length > 0) {
    const normRel = (p: string) => {
      const clean = p.replace(/\\/g, "/").replace(/^\.\//, "");
      return process.platform === "win32" ? clean.toLowerCase() : clean;
    };
    const changedSet = Array.isArray(recentlyChangedFiles)
      ? new Set(recentlyChangedFiles.map(normRel))
      : null;
    const wsRoot = path.resolve(ctx.options.workspaceRoot);
    const hashFile = (absPath: string): string | undefined => {
      try {
        if (!fs.statSync(absPath).isFile()) return undefined;
        return crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
      } catch {
        return undefined;
      }
    };
    for (const ev of evidence) {
      if (ev.passed) {
        delete savedFpMap[ev.acId];
        continue;
      }
      const savedFp = savedFpMap[ev.acId];
      if (!savedFp) continue;
      const targetRel = normRel(savedFp.targetFile);
      if (changedSet && changedSet.has(targetRel)) {
        delete savedFpMap[ev.acId];
        continue;
      }
      const absTarget = path.resolve(wsRoot, savedFp.targetFile.replace(/\\/g, "/").replace(/^\.\//, ""));
      const relCheck = path.relative(wsRoot, absTarget);
      const insideWs = !relCheck.startsWith("..") && !path.isAbsolute(relCheck);
      if (!insideWs || !fs.existsSync(absTarget)) {
        delete savedFpMap[ev.acId];
        continue;
      }
      if (savedFp.targetHash) {
        const currentHash = hashFile(absTarget);
        if (!currentHash || currentHash !== savedFp.targetHash) {
          delete savedFpMap[ev.acId];
          continue;
        }
      }
      ev.passed = true;
      ev.exitCode = 0;
      ev.outputSummary = `[VERIFIED_EQUIVALENT_BY_REVIEW] ${savedFp.reason} (${savedFp.verificationEvidence.slice(0, 220)})`;
      ctx.appendLedger(
        state.runId,
        `Preserved prior verified false-positive AC '${ev.acId}' (unchanged target '${targetRel}').`
      );
    }
  }
  state.evidence = evidence;
  if (verifyNode && !ctx.isStopped(state.runId)) {
    const failedItems = evidence.filter((e) => !e.passed);
    const failedCount = failedItems.length;
    const passedCount = evidence.length - failedCount;
    for (const fi of failedItems) {
      const snippet = (fi.outputSummary || "").trim().slice(0, 320);
      ctx.recordAgentError(
        state,
        "verify",
        `[${fi.acId}] (exit=${fi.exitCode ?? 1})${snippet ? `: ${snippet}` : ""}`
      );
    }
    const summary = ctx.escCopy(
      `${passedCount}/${evidence.length} passed`,
      `Đạt ${passedCount}/${evidence.length}`,
      `${passedCount}/${evidence.length} 合格`
    );
    verifyNode.currentActivity = summary;
    verifyNode.resultSummary = summary;
    ctx.finishAgent(
      state,
      "verify",
      failedCount === 0 ? "completed" : "failed",
      0
    );
    verifyNode.currentActivity = summary;
    verifyNode.resultSummary = summary;
  }
  ctx.saveState(state);
}
