import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { killProcessTree, killProcessTreeSync } from "../acp/processTree.js";
import {
  ensureHarnessHookInstalled,
  HARNESS_RUN_DIR_NAME,
  readJsonSafe,
  writeJsonAtomic,
} from "./hookManager.js";
import { summarizeProjectContext } from "./projectFingerprint.js";
import { GlobalBuildMutex, LeaseManager } from "./leaseManager.js";
import {
  auditUnleasedPaths,
  auditWaveDelta,
  capturePreImage,
  captureWorkspaceManifest,
  diffManifests,
  matchesAnyPathPattern,
  rollbackTask,
  type WorkspaceManifest,
} from "./snapshotManager.js";
import {
  classifyFlowTier,
  computeSpecHash,
  filterFindingsWithEvidence,
  normalizeTriageDecision,
  parseStandaloneNodeEval,
  pathsMayOverlap,
  resolveEffectiveComplexity,
  shouldAutoEscalateFromActualDiff,
  validateAndScheduleDag,
  validateSpec,
} from "./specValidator.js";
export { parseStandaloneNodeEval };
import {
  buildPermissionRuleLines,
  DEFAULT_PERMISSION_POLICY,
  isDbMutatingCommand,
  resolveEffectiveFilePermissions,
  type PermissionPolicy,
} from "../shared/permissionPolicy.js";
import { formatCompactTokens } from "../shared/chatFeatures.js";
import type { UiLocale } from "../shared/i18n.js";
import { buildDebugLogMarkdown, buildRunFinalReport, formatRunReportMarkdown } from "../shared/runReport.js";
import { buildReplyLanguageInstruction } from "../services/replyLanguage.js";
export { buildDebugLogMarkdown, buildRunFinalReport, formatRunReportMarkdown };
import type { ContextTag, ImageAttachmentInput, ReplyLanguageMode } from "../shared/types.js";
import type {
  AcceptanceEvidence,
  EscalationItem,
  GovernorDecision,
  HarnessActivityEntry,
  HarnessAgentNode,
  HarnessMilestoneEvent,
  ReviewFinding,
  RunAttachmentRef,
  RunSpec,
  RunStage,
  RunState,
  TaskDag,
  TaskRuntimeState,
  TriageDecision,
} from "./types.js";
import { WORKER_REPORT_JSON_SCHEMA, WorkerRunner } from "./workerRunner.js";

const TRIAGE_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    category: {
      type: "string",
      enum: [
        "qa_or_audit",
        "prototype_demo",
        "docs_or_config",
        "micro_fix",
        "single_feature",
        "bug_investigation",
        "multi_change",
        "complex_system",
        "unknown",
      ],
    },
    strategy: {
      type: "string",
      enum: ["direct_execute", "light_flow", "standard_flow", "full_rigor"],
    },
    shouldModifySourceCode: { type: "boolean" },
    impactedAreas: { type: "array", items: { type: "string" } },
    riskSignals: { type: "array", items: { type: "string" } },
    reason: { type: "string" },
    verificationHint: { type: "string" },
    suggestedCheckCmd: { type: "string" },
  },
  required: ["category", "strategy", "shouldModifySourceCode", "reason"],
};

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
    complexity: {
      type: "object",
      properties: {
        tier: { type: "string", enum: ["small", "medium", "large"] },
        score: { type: "integer" },
        reason: { type: "string" },
        skipSpecReview: { type: "boolean" },
        skipPlanner: { type: "boolean" },
        skipFinalAcceptor: { type: "boolean" },
        suggestedMaxReviewRounds: { type: "integer" },
        suggestedTasks: {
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
      required: ["tier", "score", "reason"],
    },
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
    falsePositiveAcs: {
      type: "array",
      items: {
        type: "object",
        properties: {
          acId: { type: "string" },
          targetFile: { type: "string" },
          reason: { type: "string" },
          verificationEvidence: { type: "string" },
        },
        required: ["acId", "targetFile", "reason", "verificationEvidence"],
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
  onUsageRecorded?: (
    usage: { inputTokens: number; outputTokens: number; cachedReadTokens: number; thoughtTokens: number; totalTokens: number },
    model?: string
  ) => void;
  onLiveContextUpdated?: (contextTokens: number, taskId: string) => void;
  onQuotaError?: (errorMessage: string) => void;
  getGovernorDecision?: () => Promise<GovernorDecision>;
  onBeforeSkillsStage?: (state: RunState) => Promise<void>;
  onRetrospective?: (state: RunState) => Promise<void>;
  getUserDirtyPaths?: () => Set<string>;
  getLocale?: () => UiLocale;
  getReplyLanguageSettings?: () => { mode: ReplyLanguageMode; custom: string };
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

interface ShellCheckHooks {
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

const AC_SECRET_CMD_REGEX =
  /(^|[\s'"\\/>;=])(\.env(?:\.[a-z0-9_-]+)?|id_rsa|id_ed25519|credentials\.json|[^\s'"\\/>;]+\.(?:pem|pfx|p12))(?=$|[\s'"`;|&)])/i;
const AC_CONTROL_PLANE_CMD_REGEX =
  /(^|[\s'"\\/>;=])(?:\.agy-run|\.git)(?:[\\/]|$|\s|['"`;|&)])/i;
const AC_DYNAMIC_EVAL_REGEX =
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

function sanitizeArtifactId(id: string): string {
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

const IMAGE_EXT_BY_MIME: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/bmp": ".bmp",
  "image/avif": ".avif",
  "image/svg+xml": ".svg",
  "image/x-icon": ".ico",
  "application/pdf": ".pdf",
};

function sanitizeAttachmentFileName(
  rawName: string | undefined,
  fallbackExt: string,
  preferredMimeExt?: string
): string {
  const normalized = String(rawName || "").replace(/\\/g, "/");
  const base = path.posix.basename(normalized).trim();
  const rawExt = path.posix.extname(base).toLowerCase().replace(/[^a-z0-9.]/g, "");
  const stemRaw = rawExt ? base.slice(0, -rawExt.length) : base;
  const stem = stemRaw
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 64);
  const safeStem = stem || "attachment";
  const hasValidRawExt = Boolean(rawExt && /^\.[a-z0-9]{1,8}$/.test(rawExt));
  let ext = hasValidRawExt ? rawExt : fallbackExt;
  if (preferredMimeExt) {
    const extMatchesMime =
      ext === preferredMimeExt || (preferredMimeExt === ".jpg" && ext === ".jpeg");
    if (!extMatchesMime) {
      ext = preferredMimeExt;
    }
  }
  return `${safeStem}${ext}`;
}

export function materializeRunAttachments(
  runDir: string,
  images?: ImageAttachmentInput[],
  tags?: ContextTag[]
): RunAttachmentRef[] {
  const imgList = Array.isArray(images) ? images : [];
  const tagList = Array.isArray(tags) ? tags : [];
  if (imgList.length === 0 && tagList.length === 0) return [];

  const refs: RunAttachmentRef[] = [];
  const attachDir = path.join(runDir, "attachments");
  let attachDirCreated = false;
  const ensureAttachDir = () => {
    if (!attachDirCreated) {
      fs.mkdirSync(attachDir, { recursive: true });
      attachDirCreated = true;
    }
  };

  let fileIdx = 0;
  const nextPrefixedPath = (
    rawName: string | undefined,
    fallbackExt: string,
    preferredMimeExt?: string
  ) => {
    fileIdx += 1;
    const prefix = String(fileIdx).padStart(2, "0");
    const safeName = `${prefix}-${sanitizeAttachmentFileName(rawName, fallbackExt, preferredMimeExt)}`;
    const savedAbsPath = path.resolve(attachDir, safeName);
    const relCheck = path.relative(path.resolve(attachDir), savedAbsPath);
    if (!relCheck || relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
      throw new Error(`Invalid attachment path resolved for '${rawName ?? ""}'`);
    }
    return { safeName, savedAbsPath };
  };

  for (const img of imgList) {
    if (!img || typeof img.data !== "string" || !img.data.trim()) continue;
    ensureAttachDir();
    const mime = typeof img.mimeType === "string" ? img.mimeType.trim().toLowerCase() : "";
    const mimeExt = IMAGE_EXT_BY_MIME[mime];
    const fallbackExt = mimeExt || ".png";
    const { safeName, savedAbsPath } = nextPrefixedPath(img.name, fallbackExt, mimeExt);
    const cleanBase64 = img.data.replace(/^data:[^;]+;base64,/i, "").trim();
    fs.writeFileSync(savedAbsPath, Buffer.from(cleanBase64, "base64"));
    refs.push({
      kind: "image",
      name: img.name || safeName,
      path: savedAbsPath,
      ...(img.mimeType ? { mimeType: img.mimeType } : {}),
    });
  }

  for (const tag of tagList) {
    if (!tag) continue;
    const mime = typeof tag.mimeType === "string" ? tag.mimeType.trim().toLowerCase() : "";
    if (tag.kind === "embedded" && typeof tag.blob === "string" && tag.blob.trim()) {
      ensureAttachDir();
      const mimeExt = IMAGE_EXT_BY_MIME[mime];
      const fallbackExt = mimeExt || ".bin";
      const { safeName, savedAbsPath } = nextPrefixedPath(
        tag.label || tag.relativePath || tag.absolutePath,
        fallbackExt,
        mimeExt
      );
      const cleanBase64 = tag.blob.replace(/^data:[^;]+;base64,/i, "").trim();
      fs.writeFileSync(savedAbsPath, Buffer.from(cleanBase64, "base64"));
      refs.push({
        kind: "embedded",
        name: tag.label || safeName,
        path: savedAbsPath,
        ...(tag.mimeType ? { mimeType: tag.mimeType } : {}),
      });
    } else if (tag.kind === "embedded" && typeof tag.content === "string") {
      ensureAttachDir();
      const { safeName, savedAbsPath } = nextPrefixedPath(
        tag.label || tag.relativePath || tag.absolutePath,
        ".txt"
      );
      fs.writeFileSync(savedAbsPath, tag.content, "utf8");
      refs.push({
        kind: "embedded",
        name: tag.label || safeName,
        path: savedAbsPath,
        ...(tag.mimeType ? { mimeType: tag.mimeType } : {}),
      });
    } else if (tag.kind === "selection") {
      const rangeNote =
        tag.startLine != null || tag.endLine != null
          ? `lines ${tag.startLine ?? "?"}-${tag.endLine ?? "?"}`
          : undefined;
      if (tag.absolutePath && tag.absolutePath.trim()) {
        refs.push({
          kind: "selection",
          name: tag.label || tag.relativePath || path.basename(tag.absolutePath),
          path: tag.absolutePath,
          ...(tag.mimeType ? { mimeType: tag.mimeType } : {}),
          ...(rangeNote ? { note: rangeNote } : {}),
        });
      } else if (typeof tag.content === "string") {
        ensureAttachDir();
        const { safeName, savedAbsPath } = nextPrefixedPath(
          tag.label || tag.relativePath || "selection.txt",
          ".txt"
        );
        fs.writeFileSync(savedAbsPath, tag.content, "utf8");
        refs.push({
          kind: "selection",
          name: tag.label || safeName,
          path: savedAbsPath,
          ...(tag.mimeType ? { mimeType: tag.mimeType } : {}),
          ...(rangeNote ? { note: rangeNote } : {}),
        });
      }
    } else {
      const refPath = (tag.absolutePath || tag.relativePath || "").trim();
      if (!refPath) continue;
      refs.push({
        kind: tag.kind === "folder" ? "folder" : "file",
        name: tag.label || tag.relativePath || path.basename(refPath),
        path: refPath,
        ...(tag.mimeType ? { mimeType: tag.mimeType } : {}),
      });
    }
  }

  return refs;
}

export function formatRunAttachmentsBlock(attachments?: RunAttachmentRef[]): string {
  if (!Array.isArray(attachments) || attachments.length === 0) return "";
  const lines = [
    "Attached user files/images (IMPORTANT: inspect attached images/files with read_file before analyzing or verifying):",
  ];
  for (const att of attachments) {
    const noteSuffix = att.note ? ` (${att.note})` : "";
    lines.push(`- [${att.kind}] ${att.name}${noteSuffix} -> ${att.path}`);
  }
  return lines.join("\n");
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
  private drivingPromise: Promise<RunState> | null = null;
  private driveGeneration = 0;
  private lastProgressEmitAt = 0;
  private readonly maxRunDurationMs = 120 * 60 * 1000;
  private readonly maxRunTokens = 5_000_000;
  private activeSegmentStartedAt: number | null = null;
  private sessionBaselineActiveMs = 0;
  private sessionBaselineTokens = 0;
  private activeCheckPids = new Set<number>();
  private activeWaveBeforeManifest: { runId: string; manifest: WorkspaceManifest } | null = null;
  private manuallyStoppedTasks = new Set<string>();
  private siblingCancelledTasks = new Set<string>();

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
    state.activeSegmentStartedAt = this.activeSegmentStartedAt ?? undefined;
  }

  private flushAgentActiveElapsed(node: HarnessAgentNode, endIso: string): void {
    if (node.status !== "running" || !node.startedAt) return;
    const startMs = Date.parse(node.startedAt);
    const endMs = Date.parse(endIso);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      node.activeElapsedMs = (node.activeElapsedMs ?? 0) + (endMs - startMs);
    }
  }

  private recoverUnflushedActiveElapsed(state: RunState): void {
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
        this.flushAgentActiveElapsed(ag, fallbackEndIso);
        ag.status = "stopped";
        ag.pid = undefined;
        ag.finishedAt = fallbackEndIso;
      }
    }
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

  private languageRuleBlock(): string {
    const langCfg = this.options.callbacks?.getReplyLanguageSettings?.();
    const mode: ReplyLanguageMode = langCfg?.mode ?? this.locale();
    const custom = langCfg?.custom ?? "";
    const base = buildReplyLanguageInstruction(mode, custom);
    const jsonRule =
      mode === "vi"
        ? "Mọi nội dung dành cho người dùng và trường JSON (reason, interpretation, goals, title, brief, summary, risks, message, fix, intentCheck, failedCriteria, file báo cáo .md) BẮT BUỘC phải viết bằng tiếng Việt có dấu Unicode đầy đủ (TUYỆT ĐỐI không viết tiếng Việt không dấu; giữ nguyên định danh code, lệnh, đường dẫn)."
        : mode === "ja"
        ? "ユーザー向けの説明および JSON フィールド（reason, interpretation, goals, title, brief, summary, risks, message, fix, intentCheck, failedCriteria など）は必ず自然な日本語で記述してください（コード・識別子・コマンド・パスは原文のまま）。"
        : "ALL user-facing prose and JSON fields (reason, interpretation, goals, title, brief, summary, risks, message, fix, intentCheck, failedCriteria) MUST strictly follow the configured Response Language above (keep code identifiers, commands, and file paths verbatim).";
    return base ? `${base}\n${jsonRule}` : jsonRule;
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

  private recordAgentError(state: RunState, id: string, message: string): void {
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

  private markPriorFailedNodesRecovered(state: RunState, beforeWaveIndex?: number): void {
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

  private canAutoContinueState(state: RunState): boolean {
    if (this.isStopped(state.runId)) return false;
    const isTurbo = this.isTurboMode();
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

  private finishAgent(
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
      this.flushAgentActiveElapsed(node, nowIso);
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
        this.recordAgentError(state, id, currentActivity);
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
    if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
      state.lastError = message;
      state.activeWorker = undefined;
      state.phaseDetail = message.slice(0, 140);
      this.recordMilestone(state, "error", message);
      this.appendLedger(state.runId, `Task '${tState.task.id}' failed: ${message}`);
      this.setStage(state, "FAILED");
    }
    return false;
  }

  private finalizeStoppedOrFailedIfActive(state: RunState): void {
    if (TERMINAL_OR_PAUSED_STAGES.has(state.stage)) return;
    const stopped = this.isStopped(state.runId);
    const now = new Date().toISOString();
    for (const a of state.agents || []) {
      if (a.status === "running") {
        this.flushAgentActiveElapsed(a, now);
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
    if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
      state.activeWorker = taskId;
    }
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
    const handlerTag = Date.now().toString(36).slice(-5);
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
          this.activeState = state;
          const now = Date.now();
          if (mappedStatus === "error" || now - this.lastProgressEmitAt >= 350) {
            this.lastProgressEmitAt = now;
            this.options.callbacks?.onProgress?.(state);
          }
        } else if (stepType === "agent_response") {
          const u = su.usage && typeof su.usage === "object" ? (su.usage as Record<string, unknown>) : null;
          if (u) {
            const inTok = typeof u.input_tokens === "number" ? u.input_tokens : 0;
            const cacheTok = typeof u.cache_read_tokens === "number" ? u.cache_read_tokens : 0;
            const ctxTok = inTok + cacheTok;
            if (ctxTok > 0) {
              this.options.callbacks?.onLiveContextUpdated?.(ctxTok, taskId);
            }
          }
          if (stepState === "ACTIVE") {
            const key = `${stepIdx}:resp`;
            if (lastLoggedStep.get(taskId) !== key) {
              lastLoggedStep.set(taskId, key);
              const msg = this.escCopy("Generating structured output...", "Đang tạo kết quả...", "出力を生成中...");
              if (agent) agent.currentActivity = msg;
              this.recordActivity(state, taskId, "info", `${taskId}: ${msg}`, "active");
            }
          }
        }
      }
    };
  }

  getActiveWorkers(runId?: string): Array<{ runId: string; taskId: string; pid: number }> {
    return this.runner.getActiveWorkers(runId);
  }

  async stopSingleWorker(runId: string, taskId: string): Promise<boolean> {
    const key = `${runId}::${taskId}`;
    this.manuallyStoppedTasks.add(key);
    const killed = await this.runner.killSingleTask(runId, taskId);
    if (!killed) {
      this.manuallyStoppedTasks.delete(key);
    }
    const state =
      this.activeState?.runId === runId
        ? this.activeState
        : readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (state) {
      const node = state.agents?.find((a) => a.id === taskId);
      if (killed || node?.status === "running") {
        this.finishAgent(state, taskId, "stopped", undefined, this.escCopy("Stopped by user", "Đã dừng", "停止済"));
        this.recordMilestone(state, "warn", this.escCopy(`Stopped worker '${taskId}'.`, `Đã dừng worker '${taskId}'.`, `ワーカー '${taskId}' を停止しました。`));
        this.saveState(state);
      }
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

  /** Update CLI path and worker concurrency limit dynamically before starting/resuming runs. */
  updateConfig(cfg: { configuredCliPath?: string; maxParallelWorkers?: number }): void {
    if (cfg.configuredCliPath !== undefined) {
      this.options.configuredCliPath = cfg.configuredCliPath;
    }
    if (typeof cfg.maxParallelWorkers === "number" && Number.isFinite(cfg.maxParallelWorkers)) {
      this.options.maxParallelWorkers = Math.max(1, Math.floor(cfg.maxParallelWorkers));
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
    state.finalReport = undefined;
    const stopFile = this.getStopFilePath(state.runId);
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
              fs.existsSync(path.join(this.options.workspaceRoot, rel))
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
            this.options.workspaceRoot,
            state.runId,
            t.task.id,
            this.options.callbacks?.getUserDirtyPaths?.()
          );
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
          this.flushAgentActiveElapsed(ag, nowIso);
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
              : this.escCopy("Queued to continue", "Chờ làm tiếp", "再開待ち");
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
        this.flushAgentActiveElapsed(a, nowIso);
        a.status = "stopped";
        a.pid = undefined;
        a.finishedAt = nowIso;
      }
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
    for (const pid of this.activeCheckPids) {
      killProcessTreeSync(pid);
    }
    this.activeCheckPids.clear();
    this.runner.dispose();
    if (this.activeState) {
      this.leaseManager.releaseAllForRun(this.activeState.runId);
    }
  }

  private saveState(state: RunState): void {
    const nowMs = Date.now();
    if (
      this.isDriving &&
      this.activeState?.runId === state.runId &&
      this.activeSegmentStartedAt !== null
    ) {
      state.activeElapsedMs =
        (state.activeElapsedMs ?? 0) + Math.max(0, nowMs - this.activeSegmentStartedAt);
      this.activeSegmentStartedAt = nowMs;
      state.activeSegmentStartedAt = nowMs;
    }
    state.updatedAt = new Date(nowMs).toISOString();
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
          this.flushAgentActiveElapsed(a, nowIso);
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
      const capLabel = formatCompactTokens(this.maxRunTokens);
      state.lastError = this.escCopy(
        `Safety cap reached: session token usage exceeded ${capLabel} tokens.`,
        `Đã tự dừng an toàn: lượt chạy này vượt giới hạn ${capLabel} token.`,
        `安全上限により停止しました: 今回のトークン使用量が ${capLabel} を超えました。`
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
    u: { inputTokens: number; outputTokens: number; cachedReadTokens: number; thoughtTokens: number; totalTokens: number },
    model?: string
  ): void {
    state.usage.inputTokens += u.inputTokens;
    state.usage.outputTokens += u.outputTokens;
    state.usage.cachedReadTokens += u.cachedReadTokens;
    state.usage.thoughtTokens += u.thoughtTokens;
    state.usage.totalTokens += u.totalTokens;
    this.options.callbacks?.onUsageRecorded?.(u, model);
    const sessionTokens = state.usage.totalTokens - this.sessionBaselineTokens;
    if (!this.isTurboMode() && sessionTokens > this.maxRunTokens && !this.stopRequested) {
      this.checkCircuitBreakers(state);
    }
  }

  private handleQuotaExceededNotice(rawError?: string): string {
    const msg = this.escCopy("Paused due to quota limit.", "Tạm dừng do hết hạn mức.", "クォータ上限のため一時停止しました。");
    this.options.callbacks?.onQuotaError?.(rawError?.trim() || msg);
    return msg;
  }

  private setStage(state: RunState, stage: RunStage): void {
    state.stage = stage;
    if (TERMINAL_OR_PAUSED_STAGES.has(stage) && this.activeSegmentStartedAt !== null) {
      this.flushActiveElapsed(state, false);
    }
    this.saveState(state);
  }

  private isStopped(runId: string): boolean {
    return this.stopRequested || fs.existsSync(this.getStopFilePath(runId));
  }

  /** Create a new run and drive G0 -> G9 automatically. */
  async startNewRun(
    originalRequest: string,
    images?: ImageAttachmentInput[],
    tags?: ContextTag[]
  ): Promise<RunState> {
    if (this.isDriving) {
      throw new Error(
        this.escCopy(
          "Another run is currently executing. Wait or stop it before starting a new run.",
          "Đang có lượt chạy khác hoạt động. Hãy dừng trước khi tạo lượt mới.",
          "別の実行が進行中です。停止してから新規実行を開始してください。"
        )
      );
    }
    this.stopRequested = false;
    this.manuallyStoppedTasks.clear();
    this.siblingCancelledTasks.clear();
    const runId = `run-${Date.now()}`;
    const runDir = this.getRunDir(runId);
    fs.mkdirSync(runDir, { recursive: true });
    const attachments = materializeRunAttachments(runDir, images, tags);
    const trimmedRequest = originalRequest.trim();
    const effectiveRequest =
      trimmedRequest ||
      (attachments.length > 0
        ? this.escCopy(
            "Analyze and address the attached image(s)/file(s).",
            "Phân tích và xử lý các ảnh/tệp đính kèm.",
            "添付された画像・ファイルを確認して対応してください。"
          )
        : "");
    if (!effectiveRequest) {
      fs.rmSync(runDir, { recursive: true, force: true });
      throw new Error(
        this.escCopy(
          "Please enter a request or attach a valid image/file.",
          "Vui lòng nhập yêu cầu hoặc đính kèm ảnh/tệp hợp lệ.",
          "依頼内容を入力するか、有効な画像・ファイルを添付してください。"
        )
      );
    }
    const now = new Date().toISOString();
    const state: RunState = {
      runId,
      workspaceRoot: this.options.workspaceRoot,
      originalRequest: effectiveRequest,
      ...(attachments.length > 0 ? { attachments } : {}),
      flowTier: classifyFlowTier(effectiveRequest),
      stage: "G0_INTAKE",
      activeWorker: "coordinator",
      phaseDetail: "Initializing run...",
      activityLog: [
        {
          ts: now,
          taskId: "coordinator",
          kind: "info",
          summary: `Run created (${classifyFlowTier(effectiveRequest)})`,
          status: "done",
        },
      ],
      agents: [],
      timeline: [
        {
          ts: now,
          kind: "stage",
          summary: this.escCopy(
            `Started run (${classifyFlowTier(effectiveRequest)})`,
            `Bắt đầu lượt chạy (${classifyFlowTier(effectiveRequest)})`,
            `実行を開始しました (${classifyFlowTier(effectiveRequest)})`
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
    this.manuallyStoppedTasks.clear();
    this.siblingCancelledTasks.clear();
    this.leaseManager.releaseAllForRun(runId);
    this.recoverUnflushedActiveElapsed(state);
    this.reconcileStateForContinue(state);
    state.autoContinueAttempts = 0;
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
    const checkKills = Array.from(this.activeCheckPids).map((pid) => killProcessTree(pid));
    this.activeCheckPids.clear();
    if (checkKills.length > 0) {
      await Promise.all(checkKills);
    }
    if (this.drivingPromise) {
      await Promise.race([
        this.drivingPromise.catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, 3000)),
      ]);
    }
    this.manuallyStoppedTasks.clear();
    this.siblingCancelledTasks.clear();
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
      const stopNowIso = new Date().toISOString();
      for (const a of state.agents || []) {
        if (a.status === "running") {
          this.flushAgentActiveElapsed(a, stopNowIso);
          a.status = "stopped";
          a.pid = undefined;
          a.finishedAt = stopNowIso;
        }
      }
      const touchedSet = new Set<string>(state.touchedFiles);
      for (const t of state.tasks) {
        for (const f of t.changedFiles || []) {
          if (f) touchedSet.add(f);
        }
      }
      if (this.activeWaveBeforeManifest?.runId === targetRunId) {
        const currentManifest = captureWorkspaceManifest(this.options.workspaceRoot);
        for (const f of diffManifests(this.activeWaveBeforeManifest.manifest, currentManifest)) {
          touchedSet.add(f);
        }
      }
      touched = Array.from(touchedSet);
      state.touchedFiles = touched;
      state.stage = "STOPPED";
      if (this.activeState?.runId === targetRunId) {
        this.flushActiveElapsed(state, false);
      } else {
        this.recoverUnflushedActiveElapsed(state);
      }
      state.activeWorker = undefined;
      state.phaseDetail = this.escCopy("Stopped by user.", "Đã dừng theo yêu cầu.", "ユーザーにより停止されました。");
      this.recordMilestone(state, "warn", state.phaseDetail);
      this.recordActivity(state, "coordinator", "info", state.phaseDetail, "done", true);
      state.activeWorker = undefined;
      this.saveState(state);
      this.appendLedger(targetRunId, `STOP ALL triggered. Touched files: ${touched.length}`);
    }
    return { stoppedRunId: targetRunId, touchedFiles: touched };
  }

  abortRun(runId: string): RunState | null {
    const isActiveRun = this.activeState?.runId === runId;
    if (isActiveRun) {
      this.stopRequested = true;
      for (const pid of this.activeCheckPids) {
        killProcessTreeSync(pid);
      }
      this.activeCheckPids.clear();
    }
    try {
      fs.mkdirSync(this.getRunDir(runId), { recursive: true });
      fs.writeFileSync(this.getStopFilePath(runId), new Date().toISOString(), "utf8");
    } catch {
      // ignore if run dir cannot be written
    }
    void this.runner.killAllForRun(runId);
    this.leaseManager.releaseAllForRun(runId);
    const state = isActiveRun
      ? this.activeState
      : readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (!state) return null;
    for (const t of state.tasks) {
      if (t.status === "running") {
        t.status = "blocked";
        t.lastError = "Aborted by user.";
        t.finishedAt = new Date().toISOString();
      }
    }
    const abortNowIso = new Date().toISOString();
    for (const a of state.agents || []) {
      if (a.status === "running") {
        this.flushAgentActiveElapsed(a, abortNowIso);
        a.status = "stopped";
        a.pid = undefined;
        a.finishedAt = abortNowIso;
      }
    }
    state.stage = "STOPPED";
    if (isActiveRun) {
      this.flushActiveElapsed(state, false);
    } else {
      this.recoverUnflushedActiveElapsed(state);
    }
    state.activeWorker = undefined;
    state.phaseDetail = this.escCopy("Aborted by user.", "Đã hủy theo yêu cầu.", "ユーザーにより中止されました。");
    this.recordMilestone(state, "warn", state.phaseDetail);
    this.recordActivity(state, "coordinator", "info", state.phaseDetail, "done", true);
    state.activeWorker = undefined;
    this.saveState(state);
    this.appendLedger(runId, "Run aborted by user.");
    return state;
  }

  rollbackRunTasks(runId: string): { restored: string[]; deleted: string[] } {
    if (this.isDriving) return { restored: [], deleted: [] };
    const state = readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (!state) return { restored: [], deleted: [] };
    const restored = new Set<string>();
    const deleted = new Set<string>();
    const userDirty = this.options.callbacks?.getUserDirtyPaths?.();
    for (const t of [...state.tasks].reverse()) {
      const r = rollbackTask(this.options.workspaceRoot, runId, t.task.id, userDirty);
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
    if (!state) throw new Error(`Run '${runId}' was not found.`);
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
    const gen = ++this.driveGeneration;
    this.isDriving = true;
    this.recoverUnflushedActiveElapsed(state);
    this.sessionBaselineActiveMs = state.activeElapsedMs ?? 0;
    this.sessionBaselineTokens = state.usage.totalTokens;
    this.activeSegmentStartedAt = Date.now();
    state.activeSegmentStartedAt = this.activeSegmentStartedAt;

    const task = (async (): Promise<RunState> => {
      try {
        let prevAutoContinueErr = "";
        const maxAuto = this.isTurboMode() ? 4 : 2;
        for (let attempt = 0; attempt <= maxAuto; attempt++) {
          let stoppedMidway = false;

          // G0: AI Triage (classifies request category & strategy using real project context;
          // falls back safely to category="unknown", strategy="standard_flow" on any error)
          if (!stoppedMidway && !state.triage && !state.specHash && state.tasks.length === 0) {
            if (!this.checkCircuitBreakers(state)) return state;
            const ok = await this.runTriageStage(state, reviewerModel);
            if (!ok) stoppedMidway = true;
          }
          if (!stoppedMidway && !this.checkCircuitBreakers(state)) return state;

          // G1: Grounded Research & Executable Spec (Step 0)
          if (!stoppedMidway && (!state.specHash || !state.spec)) {
            if (!this.checkCircuitBreakers(state)) return state;
            this.setStage(state, "G1_SPEC");
            const ok = await this.runSpecStage(state, workerModel, reviewerModel);
            if (!ok) stoppedMidway = true;
          }
          if (!stoppedMidway && !this.checkCircuitBreakers(state)) return state;

          // G2: Stack Skill Bootstrap / Refresh
          if (!stoppedMidway) {
            this.markPriorFailedNodesRecovered(state, 10);
            this.setStage(state, "G2_SKILLS");
            await this.options.callbacks?.onBeforeSkillsStage?.(state);
            if (this.isStopped(state.runId)) return state;
            if (!this.checkCircuitBreakers(state)) return state;
          }

          // G3: Plan -> DAG
          if (!stoppedMidway && state.tasks.length === 0) {
            this.setStage(state, "G3_PLAN");
            const ok = await this.runPlanStage(state, reviewerModel);
            if (!ok) stoppedMidway = true;
          }
          if (!stoppedMidway && !this.checkCircuitBreakers(state)) return state;

          // Stale-evidence recovery: when resuming with pending fix-* tasks, re-run the 0-token machine
          // checks first. If they now pass (e.g. earlier failure was a harness/shell-quoting false negative),
          // retire the obsolete fix tasks instead of sending a worker after an unfixable finding.
          if (
            !stoppedMidway &&
            state.tasks.some((t) => t.task.role === "fix" && t.status === "pending") &&
            state.evidence.some((e) => !e.passed)
          ) {
            await this.runAcceptanceChecks(state);
            if (this.isStopped(state.runId)) return state;
            if (!state.evidence.some((e) => !e.passed)) {
              for (const t of state.tasks) {
                if (t.task.role === "fix" && t.status === "pending") {
                  t.status = "completed";
                  t.lastError = undefined;
                  const ag = state.agents?.find((a) => a.id === t.task.id);
                  if (ag) {
                    this.finishAgent(
                      state,
                      t.task.id,
                      "completed",
                      0,
                      this.escCopy("Checks now pass", "Kiểm tra đã đạt", "検証は合格済み")
                    );
                  }
                }
              }
              this.appendLedger(
                state.runId,
                "Pending fix task(s) retired: re-run machine checks all pass (stale failing evidence was a false negative)."
              );
              this.saveState(state);
            }
          }

          // G4 + G5: Execute waves with Lease + Snapshot + 2-tier audit
          if (!stoppedMidway) {
            this.markPriorFailedNodesRecovered(state, 20);
            this.setStage(state, "G5_EXECUTE");
            const execOk = await this.runWavesStage(state, workerModel);
            if (!execOk) stoppedMidway = true;
          }
          if (!stoppedMidway && !this.checkCircuitBreakers(state)) return state;

          // Real-diff 0-token safety net: if a fast-path run actually touched sensitive files,
          // >= 4 files, or source files during a read-only audit, auto-escalate to standard_flow.
          if (!stoppedMidway && state.triage) {
            const esc = shouldAutoEscalateFromActualDiff(state.triage, state.touchedFiles);
            if (esc.escalate) {
              state.triage.autoEscalated = true;
              state.triage.autoEscalateReason = esc.reason;
              state.triage.strategy = "standard_flow";
              state.triage.tier = "medium";
              state.flowTier = "medium";
              state.maxReviewRounds = Math.max(state.maxReviewRounds, 2);
              const escMsg = this.escCopy(
                `Auto-escalated to standard_flow: ${esc.reason}`,
                `Tự động nâng lên quy trình chuẩn: ${esc.reason}`,
                `標準フローへ自動昇格しました: ${esc.reason}`
              );
              this.recordMilestone(state, "warn", escMsg);
              this.recordActivity(state, "coordinator", "info", escMsg, "done", true);
              this.appendLedger(state.runId, `Triage auto-escalated from actual diff: ${esc.reason}`);
              this.saveState(state);
            }
          }

          // G6: Integration Verification Barrier
          if (!stoppedMidway) {
            this.markPriorFailedNodesRecovered(state, 80);
            this.setStage(state, "G6_INTEGRATE");
            await this.runAcceptanceChecks(state);
            if (this.isStopped(state.runId)) return state;
          }

          // G7: Convergent Multi-Lens Code Review
          if (!stoppedMidway) {
            if (!this.checkCircuitBreakers(state)) return state;
            this.setStage(state, "G7_REVIEW");
            const revOk = await this.runReviewStage(state, workerModel, reviewerModel);
            if (!revOk) stoppedMidway = true;
          }
          if (!stoppedMidway && !this.checkCircuitBreakers(state)) return state;

          // G8: 3-Tier Final Acceptance
          if (!stoppedMidway) {
            this.markPriorFailedNodesRecovered(state, 900);
            this.setStage(state, "G8_ACCEPT");
            const accOk = await this.runFinalAcceptanceStage(state, reviewerModel);
            if (!accOk) stoppedMidway = true;
          }

          if (!stoppedMidway) {
            // G9: Retrospective
            this.markPriorFailedNodesRecovered(state);
            this.setStage(state, "G9_RETROSPECT");
            await this.options.callbacks?.onRetrospective?.(state);
            this.setStage(state, "COMPLETED");
            this.persistFinalReport(state);
            this.appendLedger(state.runId, "Run COMPLETED.");
            return state;
          }

          // Auto-continue bounded recoverable stops so users don't have to click Resume manually
          // (stop immediately if the exact same deterministic error repeats to avoid useless loops)
          const curErr = String(state.lastError || "").trim();
          if (curErr && prevAutoContinueErr && curErr === prevAutoContinueErr) {
            this.appendLedger(state.runId, `Auto-continue stopped: identical error repeated (${curErr.slice(0, 120)}).`);
            return state;
          }
          if (!this.canAutoContinueState(state) || !this.checkCircuitBreakers(state)) {
            return state;
          }
          prevAutoContinueErr = curErr;
          state.autoContinueAttempts = (state.autoContinueAttempts ?? 0) + 1;
          for (const esc of state.escalations || []) {
            if (!esc.resolved && (esc.kind === "max_rounds" || (this.isTurboMode() && esc.id.startsWith("esc-acc-")))) {
              esc.resolved = true;
              esc.resolution = `Auto-continue (${state.autoContinueAttempts}/${maxAuto})`;
            }
          }
          this.markPriorFailedNodesRecovered(state);
          this.reconcileStateForContinue(state);
          state.lastError = undefined;
          // Restart active segment timer after transient FAILED/WAITING_USER pause
          if (this.activeSegmentStartedAt === null) {
            this.activeSegmentStartedAt = Date.now();
            state.activeSegmentStartedAt = this.activeSegmentStartedAt;
          }
          const autoMsg = this.escCopy(
            `Auto-continuing (${state.autoContinueAttempts}/${maxAuto}) after recoverable error...`,
            `Tự động tiếp tục (${state.autoContinueAttempts}/${maxAuto}) sau lỗi có thể khắc phục...`,
            `復旧可能なエラーのため自動続行します (${state.autoContinueAttempts}/${maxAuto})...`
          );
          this.recordMilestone(state, "warn", autoMsg);
          this.recordActivity(state, "coordinator", "info", autoMsg, "active", true);
          this.appendLedger(state.runId, `Auto-continue attempt ${state.autoContinueAttempts}/${maxAuto} triggered.`);
          this.saveState(state);
        }
        return state;
      } catch (err) {
        state.lastError = err instanceof Error ? err.message : String(err);
        this.setStage(state, this.isStopped(state.runId) ? "STOPPED" : "FAILED");
        this.appendLedger(state.runId, `Run failed: ${state.lastError}`);
        return state;
      } finally {
        if (this.driveGeneration === gen) {
          this.activeWaveBeforeManifest = null;
          this.manuallyStoppedTasks.clear();
          this.siblingCancelledTasks.clear();
          void this.runner.killAllForRun(state.runId);
          this.flushActiveElapsed(state, false);
          this.finalizeStoppedOrFailedIfActive(state);
          if (TERMINAL_OR_PAUSED_STAGES.has(state.stage) && (state.stage !== "COMPLETED" || !state.finalReport)) {
            this.persistFinalReport(state);
          }
          this.isDriving = false;
          this.drivingPromise = null;
          this.leaseManager.releaseAllForRun(state.runId);
        }
      }
    })();

    this.drivingPromise = task;
    return task;
  }

  private extractPrimaryDeliverableExcerpt(
    touchedFiles: string[]
  ): { file: string; preview: string } | undefined {
    const wsRoot = path.resolve(this.options.workspaceRoot);
    const candidates = Array.from(
      new Set(
        (touchedFiles || [])
          .map((f) => String(f || "").trim().replace(/\\/g, "/").replace(/^\.\//, ""))
          .filter((f) => f.length > 0 && /\.md$/i.test(f) && !f.startsWith(".agy-run/"))
      )
    );
    if (candidates.length === 0) return undefined;
    candidates.sort((a, b) => {
      const score = (p: string) =>
        /(?:^|\/)(?:ai\/|research|report|analysis|summary)/i.test(p) ? 0 : 1;
      return score(a) - score(b);
    });
    for (const rel of candidates) {
      const abs = path.resolve(wsRoot, rel);
      const relCheck = path.relative(wsRoot, abs);
      if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) continue;
      try {
        if (!fs.statSync(abs).isFile()) continue;
        const raw = fs.readFileSync(abs, "utf8").slice(0, 12000).replace(/\r\n/g, "\n").trim();
        if (!raw) continue;
        const cleaned = raw.replace(/\n{3,}/g, "\n\n");
        const limit = 1600;
        if (cleaned.length <= limit) {
          return { file: rel, preview: cleaned };
        }
        const cut = cleaned.slice(0, limit);
        const lastNl = cut.lastIndexOf("\n");
        const bounded = (lastNl > 400 ? cut.slice(0, lastNl) : cut).trimEnd();
        return { file: rel, preview: `${bounded}\n...` };
      } catch {
        continue;
      }
    }
    return undefined;
  }

  writeDebugLog(state: RunState): string | null {
    try {
      const runDir = this.getRunDir(state.runId);
      const ledgerPath = path.join(runDir, "ledger.md");
      let ledgerText = "";
      if (fs.existsSync(ledgerPath)) {
        ledgerText = fs.readFileSync(ledgerPath, "utf8");
      }
      const md = buildDebugLogMarkdown(state, {
        platform: process.platform,
        nodeVersion: process.version,
        locale: this.locale(),
        policy: this.options.callbacks?.getPermissionPolicy?.(),
        leadModel: this.options.reviewerModel,
        workerModel: this.options.workerModel,
        ledgerText,
      });
      const debugPath = path.join(runDir, "debug.md");
      fs.mkdirSync(runDir, { recursive: true });
      fs.writeFileSync(debugPath, md, "utf8");
      return debugPath;
    } catch {
      return null;
    }
  }

  exportDebugLog(runId: string): string | null {
    if (!runId || !runId.trim()) return null;
    const state =
      this.activeState?.runId === runId
        ? this.activeState
        : readJsonSafe<RunState | null>(this.getStatePath(runId), null);
    if (!state) return null;
    return this.writeDebugLog(state);
  }

  private persistFinalReport(state: RunState): void {
    const locale = this.options.callbacks?.getLocale?.() || "en";
    const excerpt = this.extractPrimaryDeliverableExcerpt(state.touchedFiles);
    const draft = buildRunFinalReport(state, locale, undefined, excerpt);
    try {
      const reportPath = path.join(this.getRunDir(state.runId), "report.md");
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(reportPath, formatRunReportMarkdown(state, draft, locale), "utf8");
      draft.markdownPath = "report.md";
    } catch {
      // Non-fatal: omit markdownPath so UI only links to existing report.md
    }
    state.finalReport = draft;
    this.saveState(state);
    this.writeDebugLog(state);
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
      `# Shared Briefing: ${state.runId}`,
      `Original Request: ${state.originalRequest}`,
      `Stage: ${state.stage} | Flow: ${state.flowTier}`,
      `Total Tokens: ${state.usage.totalTokens} (cache read: ${state.usage.cachedReadTokens})`,
      "",
    ];
    const attachmentsBlock = formatRunAttachmentsBlock(state.attachments);
    if (attachmentsBlock) {
      lines.push("## Attached Files/Images");
      lines.push(attachmentsBlock);
      lines.push("");
    }
    if (state.triage) {
      lines.push("## Request Triage");
      lines.push(
        `Category: ${state.triage.category} | Strategy: ${state.triage.strategy} | Source: ${state.triage.source}${state.triage.autoEscalated ? ` (auto-escalated: ${state.triage.autoEscalateReason})` : ""}`
      );
      lines.push(`Reason: ${state.triage.reason}`);
      if (state.triage.riskSignals.length > 0) {
        lines.push(`Risks: ${state.triage.riskSignals.join(", ")}`);
      }
      lines.push("");
    }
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
    const decisionItems = (state.escalations || []).filter(
      (e) => Boolean(e.resolution) || e.id.startsWith("esc-acc-")
    );
    if (decisionItems.length > 0) {
      lines.push("## User Decisions & Prior Feedback");
      for (const e of decisionItems.slice(-8)) {
        const resText = e.resolution ? ` | resolution: ${e.resolution}` : "";
        const msgText = (e.message || "").replace(/\s+/g, " ").trim().slice(0, 300);
        lines.push(`- ${e.title}${resText}${msgText ? `: ${msgText}` : ""}`);
      }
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

  private registerScheduledDag(
    state: RunState,
    dag: TaskDag,
    waves: TaskDag["tasks"][]
  ): void {
    writeJsonAtomic(path.join(this.getRunDir(state.runId), "plan.json"), dag);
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
    this.writeSharedBriefing(state);
    for (const tState of state.tasks) {
      this.upsertAgent(state, {
        id: tState.task.id,
        role: "worker",
        title: tState.task.title,
        waveIndex: 20 + tState.waveIndex,
        waveLabel: this.escCopy(`Wave ${tState.waveIndex + 1}`, `Đợt ${tState.waveIndex + 1}`, `第${tState.waveIndex + 1}陣`),
        model: tState.task.model,
        dependsOn: tState.task.dependsOn,
        ownedPaths: tState.task.ownedPaths,
        directiveSummary: (tState.task.brief.split(/\r?\n/).find((l) => l.trim()) || tState.task.title).slice(0, 180),
        status: "pending",
      });
    }
  }

  private async runTriageStage(state: RunState, leadModel: string): Promise<boolean> {
    if (this.isStopped(state.runId)) return false;
    const projectCtx = summarizeProjectContext(this.options.workspaceRoot);
    const attachmentsBlock = formatRunAttachmentsBlock(state.attachments);
    const triageId = "triage";

    this.upsertAgent(state, {
      id: triageId,
      role: "spec_reviewer",
      title: this.escCopy("AI Triage", "Phân loại yêu cầu", "依頼トリアージ"),
      waveIndex: -1,
      waveLabel: this.escCopy("Triage", "Phân loại", "トリアージ"),
      model: leadModel,
      dependsOn: [],
      ownedPaths: ["read-only"],
      directiveSummary: state.originalRequest.slice(0, 180),
      status: "running",
    });
    this.recordActivity(state, triageId, "info", "Classifying request against real project structure...", "active", true);
    this.saveState(state);

    const prompt = [
      this.languageRuleBlock(),
      `You are the Tech Lead performing a FAST read-only triage for run '${state.runId}'.`,
      `Do NOT modify any files. Classify the request type & optimal execution strategy relative to THIS SPECIFIC project (NOT prompt length or keywords).`,
      `If you need to inspect 1-3 relevant files briefly to gauge real blast radius, do so quickly and then output the exact JSON.`,
      `\n## Project Context (0-token scan)`,
      projectCtx,
      `\n## Original Request (verbatim)`,
      state.originalRequest,
      attachmentsBlock ? `\n${attachmentsBlock}` : "",
      `\n## Categories (pick 'unknown' if ambiguous or does not clearly fit any category):`,
      `- qa_or_audit: Q&A, codebase audit, review, research report (shouldModifySourceCode=false unless explicitly asked to edit source)`,
      `- prototype_demo: Standalone HTML demo/mockup/sandbox prototype`,
      `- docs_or_config: README/docs/comments or small routine config edit`,
      `- micro_fix: Isolated tiny bugfix or single UI tweak with very low blast radius in THIS project`,
      `- single_feature: One clear standalone feature confined to a small area`,
      `- bug_investigation: Tricky, uncertain, or cross-module bug requiring deeper investigation`,
      `- multi_change: Multiple coordinated changes (e.g. BE + FE or several modules)`,
      `- complex_system: Architecture, wide refactor, DB schema/migration, security/auth, shared core contracts`,
      `- unknown: Unclear/unrecognized request -> MUST choose strategy 'standard_flow'`,
      `\n## Strategies:`,
      `- direct_execute: Only for trivial low-risk micro_fix (1 worker -> check -> 1 fast review, skips Spec/Planner/Acceptor). Never use if unsure or touching auth/DB/migrations/shared contracts/build config.`,
      `- light_flow: Fast spec + 1 worker + verify + 1 review (skips Skeptic/Planner/Acceptor). Good for qa_or_audit, prototype_demo, docs_or_config, simple single_feature.`,
      `- standard_flow: Full Spec + Skeptic + Planner (or suggestedTasks) + parallel workers + Verify + Review (2 rounds) + Final Acceptor.`,
      `- full_rigor: Full G1->G9 with up to 3 review rounds for complex_system/high-risk changes.`,
      `\nReturn strict JSON matching the schema. Keep suggestedCheckCmd short & Windows PowerShell 5.1-safe (no raw 'git status').`,
    ].join("\n");

    let triage: TriageDecision;
    let tokensUsed = 0;
    try {
      const res = await this.runner.run({
        workspaceRoot: this.options.workspaceRoot,
        runId: state.runId,
        taskId: triageId,
        prompt,
        model: leadModel,
        configuredCliPath: this.options.configuredCliPath,
        jsonSchema: TRIAGE_SCHEMA,
        maxWallTimeMs: 120_000,
        printTimeoutSeconds: 120,
        onEvent: this.createWorkerEventHandler(state, triageId),
        onPid: (pid) => this.attachAgentPid(state, triageId, pid),
      });
      tokensUsed = res.usage.totalTokens;
      this.addUsage(state, res.usage, leadModel);

      if (this.manuallyStoppedTasks.delete(`${state.runId}::${triageId}`)) {
        this.finishAgent(state, triageId, "stopped", tokensUsed, this.escCopy("Stopped by user", "Đã dừng", "停止済"));
        if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
          state.activeWorker = undefined;
          this.setStage(state, "STOPPED");
        }
        return false;
      }
      if (this.isStopped(state.runId)) {
        this.finishAgent(state, triageId, "stopped", tokensUsed);
        return false;
      }
      if (res.quotaExceeded) {
        const msg = this.handleQuotaExceededNotice(res.error);
        this.finishAgent(state, triageId, "stopped", tokensUsed, this.escCopy("Quota paused", "Hết hạn mức", "クォータ上限"));
        state.activeWorker = undefined;
        state.lastError = msg;
        this.setStage(state, "PAUSED_QUOTA");
        return false;
      }

      if (res.timedOut || res.exitCode !== 0 || !res.structuredOutput) {
        const errMsg = res.error || "Triage returned no structured output";
        triage = normalizeTriageDecision(null, `AI triage fallback (${errMsg.slice(0, 120)}); using safe standard flow.`);
        this.appendLedger(state.runId, `Triage fallback triggered: ${errMsg}`);
      } else {
        triage = normalizeTriageDecision(res.structuredOutput);
        if (res.conversationId) {
          triage.conversationId = res.conversationId;
        }
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      triage = normalizeTriageDecision(null, `AI triage error fallback (${errMsg.slice(0, 120)}); using safe standard flow.`);
      this.appendLedger(state.runId, `Triage exception fallback: ${errMsg}`);
    }

    state.triage = triage;
    state.flowTier = triage.tier;
    state.maxReviewRounds =
      triage.strategy === "full_rigor" ? 3 : triage.strategy === "standard_flow" ? 2 : 1;

    const srcTag = triage.source === "ai" ? "AI" : "fallback";
    const summary = this.escCopy(
      `${triage.category} -> ${triage.strategy} (${srcTag})`,
      `${triage.category} → ${triage.strategy} (${srcTag})`,
      `${triage.category} → ${triage.strategy} (${srcTag})`
    );
    if (triage.source === "fallback") {
      this.recordAgentError(state, triageId, triage.reason);
    }
    this.finishAgent(state, triageId, "completed", tokensUsed, summary);
    this.recordMilestone(
      state,
      triage.source === "ai" ? "stage" : "warn",
      this.escCopy(
        `Triage (${srcTag}): ${triage.category} -> ${triage.strategy} · ${triage.reason}`,
        `Phân loại (${srcTag}): ${triage.category} → ${triage.strategy} · ${triage.reason}`,
        `分類 (${srcTag}): ${triage.category} → ${triage.strategy} · ${triage.reason}`
      )
    );
    this.appendLedger(
      state.runId,
      `Triage resolved (${srcTag}): category=${triage.category}, strategy=${triage.strategy}, tier=${triage.tier}, modifyCode=${triage.shouldModifySourceCode}, risks=[${triage.riskSignals.join(",")}], reason=${triage.reason}`
    );

    if (triage.strategy === "direct_execute" && !state.specHash && state.tasks.length === 0) {
      this.applyDirectExecuteFastPath(state, triage);
    }

    this.writeSharedBriefing(state);
    this.saveState(state);
    return true;
  }

  private applyDirectExecuteFastPath(state: RunState, triage: TriageDecision): void {
    const safeOwned = triage.impactedAreas
      .map((p) => p.trim().replace(/\\/g, "/").replace(/^\.\//, ""))
      .filter(
        (p) =>
          p.length > 0 &&
          !p.includes("..") &&
          !/^[/\\]|^[a-zA-Z]:/.test(p) &&
          fs.existsSync(path.join(this.options.workspaceRoot, p))
      );
    const specLocations = safeOwned.length > 0 ? Array.from(new Set(safeOwned)) : ["."];
    // Use "**" for the solo direct worker lease so companion files (e.g. .tsx + .css) aren't
    // falsely rolled back; shouldAutoEscalateFromActualDiff guards sensitive & wide edits post-run.
    const ownedPaths = ["**"];

    const specPolicy = this.options.callbacks?.getPermissionPolicy?.();
    const rawCmd = triage.suggestedCheckCmd?.trim() || "";
    const canUseCmd =
      rawCmd.length > 0 &&
      !/\bgit\s+status\b/i.test(rawCmd) &&
      !getAcceptanceCommandBlockReason(rawCmd, this.options.workspaceRoot, specPolicy);

    const spec: RunSpec = {
      runId: state.runId,
      version: 1,
      originalRequest: state.originalRequest,
      interpretation: triage.reason || state.originalRequest.slice(0, 200),
      goals: [state.originalRequest.slice(0, 240)],
      nonGoals: ["Do not modify unrelated files or refactor outside the request scope."],
      assumptions: [],
      requirements: [
        {
          id: "R1",
          text: state.originalRequest.slice(0, 300),
          priority: "must",
          changeLocations: specLocations.map((p) => ({ path: p, kind: "modify" as const })),
          acceptance: [
            canUseCmd
              ? {
                  id: "R1-A1",
                  how: "command" as const,
                  check: rawCmd,
                  expect: "Exit code 0 with requested change verified",
                }
              : {
                  id: "R1-A1",
                  how: "rubric" as const,
                  check: triage.verificationHint || "Inspect diff against original request",
                  expect: "Requested micro-fix is implemented cleanly with no unrelated edits",
                },
          ],
        },
      ],
      constraints: ["Keep changes minimal and strictly scoped to the request."],
      sharedFiles: [],
      openQuestions: [],
      complexity: {
        tier: "small",
        score: 2,
        reason: triage.reason,
        skipSpecReview: true,
        skipPlanner: true,
        skipFinalAcceptor: true,
        suggestedMaxReviewRounds: 1,
      },
    };
    spec.specHash = computeSpecHash(spec);
    state.spec = spec;
    state.specHash = spec.specHash;
    writeJsonAtomic(path.join(this.getRunDir(state.runId), "spec.json"), spec);

    const directTask: TaskDag = {
      runId: state.runId,
      tasks: [
        {
          id: "T1",
          title: this.escCopy("Direct fix", "Sửa trực tiếp", "直接修正"),
          role: "worker",
          requirementIds: ["R1"],
          dependsOn: [],
          ownedPaths,
          forbiddenPaths: [".env*", ".git/**", ".agy-run/**"],
          ...(canUseCmd ? { doneCheck: rawCmd } : {}),
          brief: [
            `Direct fast-path task (category: ${triage.category}).`,
            `Original request: ${state.originalRequest}`,
            triage.impactedAreas.length > 0 ? `Likely impacted areas: ${triage.impactedAreas.join(", ")}` : "",
            triage.verificationHint ? `Verification hint: ${triage.verificationHint}` : "",
            `Keep the edit minimal, verify your change, and do NOT modify unrelated files.`,
          ]
            .filter(Boolean)
            .join("\n"),
        },
      ],
    };
    this.registerScheduledDag(state, directTask, [directTask.tasks]);
    this.appendLedger(
      state.runId,
      `Direct-execute fast-path applied (ownedPaths=${ownedPaths.join(", ")}, cmd=${canUseCmd ? rawCmd : "manual"}).`
    );
  }

  private async runSpecStage(state: RunState, workerModel: string, reviewerModel: string): Promise<boolean> {
    if (!state.specHash && state.agents) {
      // Clear stale G1 spec/skeptic error history from any prior aborted attempt so counts don't stack across resumes
      for (const a of state.agents) {
        if (a.id.startsWith("spec-r") || a.id.startsWith("spec-skeptic-r")) {
          a.errorDetails = undefined;
          a.errorCount = undefined;
          a.recovered = false;
        }
      }
    }
    let maxRounds = 2;
    let allowFinalTurboPatch = true;
    let skipSkepticForFinalPatch = false;
    let specWriterConvId: string | undefined =
      state.triage?.conversationId && workerModel === reviewerModel
        ? state.triage.conversationId
        : undefined;
    let specReviewerConvId: string | undefined;
    const prevSpecEsc = [...(state.escalations || [])]
      .reverse()
      .find((e) => e.id.startsWith("esc-spec-conv-") && e.message?.trim());
    let feedback = prevSpecEsc ? prevSpecEsc.message.trim() : "";
    const triageHint = state.triage
      ? [
          `\nAI Triage context: category='${state.triage.category}', strategy='${state.triage.strategy}', shouldModifySourceCode=${state.triage.shouldModifySourceCode}.`,
          state.triage.reason ? `Triage reason: ${state.triage.reason}` : "",
          !state.triage.shouldModifySourceCode
            ? "IMPORTANT: This is a read-only/research/audit request. Do NOT propose edits to source code and do NOT add heavy repo-wide build/test ACs."
            : "",
          state.triage.category === "prototype_demo"
            ? "Focus acceptance criteria on verifying the demo/prototype files rather than unrelated repo-wide checks."
            : "",
        ]
          .filter(Boolean)
          .join("\n")
      : "";

    for (let round = 1; round <= maxRounds; round++) {
      if (this.isStopped(state.runId)) return false;
      state.specRound = round;
      this.saveState(state);

      const attachmentsBlock = formatRunAttachmentsBlock(state.attachments);
      const isWarmSpecRetry = Boolean(specWriterConvId && round > 1);
      const prompt = isWarmSpecRetry
        ? [
            this.languageRuleBlock(),
            `Refine your previous Step 0 Spec JSON (run '${state.runId}', version ${round}) to fix these issues:`,
            feedback,
            `\nKeep already verified findings and update only the delta. Output the full updated Spec JSON.`,
          ].join("\n")
        : [
            this.languageRuleBlock(),
            `Execute Step 0 (spec-and-verify) in read-only mode for run '${state.runId}'.`,
            `Original request (verbatim): ${state.originalRequest}`,
            triageHint,
            attachmentsBlock ? `\n${attachmentsBlock}` : "",
            feedback ? `\nFix these issues from previous round:\n${feedback}` : "",
            `\nRules: Do NOT modify source files. Only inspect real files in workspace and output the exact Spec JSON.`,
            `Auto-pick the best-fitting design/UI/tech option for this project and keep openQuestions EMPTY unless blocked by missing secrets/credentials or direct contradiction. Keep acceptance check commands short and Windows PowerShell 5.1-safe (use ';' instead of '&&' or '||').`,
            `For workspace paths containing brackets like '[id]' or '[slug]', ALWAYS use PowerShell '-LiteralPath' (e.g. 'Test-Path -LiteralPath ...', 'Get-Content -LiteralPath ...') or Node fs so PowerShell does not parse '[...]' as a wildcard.`,
            `For monorepo/subfolder projects where package.json lives in a subdirectory (e.g. 'CPacker/package.json'), prefer 'npm --prefix <subdir> ...' or prefix commands with 'Set-Location <subdir>; ...' so tests/builds never run from the wrong root.`,
            `Every 'command' AC MUST prefer real behavioral/compiler/test checks ('tsc --noEmit', 'npm test', 'node --test', importing helpers via 'node -e' to assert return values). On PowerShell, prefer single-quoted node -e '...' (avoid double-escaped new RegExp backslashes inside node -e "..."). NEVER write brittle mega-regexes (>4 -match/-notmatch clauses on Get-Content), NEVER hardcode long localized UI copy or arbitrary CSS classes ('36px', '640px'), NEVER forbid reusing shared constants/helpers across modules (anti-DRY), and print which specific invariant failed if multiple checks are needed.`,
            `NEVER use raw 'git status' checks as acceptance criteria (the user may already have unrelated dirty files in the working tree); verify only files created or modified by this run.`,
            `SELF-ASSESS COMPLEXITY in 'complexity' based on the real files you inspected (NOT prompt length):`,
            `- tier 'small' (score 1-3): focused bug fix or small UI tweak touching 1-3 files with clear low risk -> set skipSpecReview=true, skipFinalAcceptor=true, suggestedMaxReviewRounds=1, and include 1-2 ready-to-run tasks in 'suggestedTasks' (with valid non-empty ownedPaths, forbiddenPaths, requirementIds, dependsOn, brief) so the separate Planner CLI can be skipped.`,
            `- tier 'medium' (score 4-6): moderate feature/multi-file change -> set skipSpecReview=false, suggestedMaxReviewRounds=2; you may still include 1-2 'suggestedTasks' with skipPlanner=true when decomposition is obvious.`,
            `- tier 'large' (score 7-10): architectural refactor, many modules, shared core contracts, or high risk -> full pipeline (skipSpecReview=false, skipPlanner=false, skipFinalAcceptor=false, suggestedMaxReviewRounds=3).`,
            this.activeRulesBlock(),
            this.craftsmanshipRulesBlock(),
          ].join("\n");

      const specTaskId = `spec-r${round}`;
      this.upsertAgent(state, {
        id: specTaskId,
        role: "spec_writer",
        title: `Spec Writer (r${round})`,
        waveIndex: (round - 1) * 2,
        waveLabel: this.escCopy(`Spec (r${round})`, `Phân tích (vòng ${round})`, `調査 (r${round})`),
        model: workerModel,
        dependsOn: [],
        ownedPaths: ["read-only"],
        directiveSummary: state.originalRequest.slice(0, 180),
        status: "running",
      });
      if (state.flowTier !== "small" && !skipSkepticForFinalPatch) {
        this.upsertAgent(state, {
          id: `spec-skeptic-r${round}`,
          role: "spec_reviewer",
          title: `Spec Reviewer (r${round})`,
          waveIndex: (round - 1) * 2 + 1,
          waveLabel: this.escCopy(`Spec Review (r${round})`, `Kiểm tra thiết kế (vòng ${round})`, `仕様レビュー (r${round})`),
          model: reviewerModel,
          dependsOn: [specTaskId],
          ownedPaths: ["read-only"],
          directiveSummary: this.escCopy(
            `Review spec round ${round} for ambiguity & testability`,
            `Kiểm tra thiết kế vòng ${round} (rà soát rõ ràng & kiểm thử)`,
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
        resumeConversationId: specWriterConvId,
        jsonSchema: SPEC_JSON_SCHEMA,
        maxWallTimeMs: 5 * 60 * 1000,
        onEvent: this.createWorkerEventHandler(state, specTaskId),
        onPid: (pid) => this.attachAgentPid(state, specTaskId, pid),
      });
      if (res.conversationId && res.exitCode === 0 && !res.timedOut && !res.quotaExceeded) {
        specWriterConvId = res.conversationId;
      }
      this.addUsage(state, res.usage, workerModel);
      if (this.manuallyStoppedTasks.delete(`${state.runId}::${specTaskId}`)) {
        this.finishAgent(state, specTaskId, "stopped", res.usage.totalTokens, this.escCopy("Stopped by user", "Đã dừng", "停止済"));
        if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
          state.activeWorker = undefined;
          this.setStage(state, "STOPPED");
        }
        return false;
      }
      if (this.isStopped(state.runId)) {
        this.finishAgent(state, specTaskId, "stopped", res.usage.totalTokens);
        return false;
      }

      if (res.quotaExceeded) {
        const msg = this.handleQuotaExceededNotice(res.error);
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
      const specPolicy = this.options.callbacks?.getPermissionPolicy?.();
      if (Array.isArray(spec.requirements)) {
        for (const req of spec.requirements) {
          for (const ac of req.acceptance || []) {
            if (ac.how === "command") {
              const blockReason = getAcceptanceCommandBlockReason(
                ac.check,
                this.options.workspaceRoot,
                specPolicy
              );
              if (blockReason) {
                issues.push({
                  code: "BLOCKED_AC_COMMAND",
                  message: `AC '${ac.id}' command blocked: ${blockReason}`,
                  path: ac.check,
                });
              }
            }
          }
        }
      }
      if (issues.length > 0) {
        feedback = issues.map((i) => `- [${i.code}] ${i.message}`).join("\n");
        for (const iss of issues) {
          this.recordAgentError(state, specTaskId, `[${iss.code}] ${iss.message}`);
        }
        this.finishAgent(state, specTaskId, "failed", res.usage.totalTokens, this.escCopy(`${issues.length} issue(s)`, `${issues.length} điểm cần sửa`, `要修正 ${issues.length} 件`));
        if (state.agents) {
          state.agents = state.agents.filter((a) => !(a.id === `spec-skeptic-r${round}` && a.status === "pending"));
        }
        this.appendLedger(state.runId, `Spec round ${round} validator issues: ${issues.length}`);
        this.recordActivity(state, specTaskId, "info", `Spec validator found ${issues.length} issue(s), retrying...`, "done", true);
        continue;
      }
      this.finishAgent(state, specTaskId, "completed", res.usage.totalTokens, this.escCopy("Analysis ready", "Đã phân tích xong", "調査完了"));

      // Resolve AI self-assessed complexity with deterministic safety guardrails & triage floors (0 extra CLI spawns)
      const effective = resolveEffectiveComplexity(spec, state.flowTier);
      if (state.triage?.strategy === "full_rigor") {
        effective.tier = "large";
        effective.skipSpecReview = false;
        effective.skipPlanner = false;
        effective.skipFinalAcceptor = false;
        effective.maxSpecRounds = 2;
        effective.maxReviewRounds = 3;
      } else if (state.triage?.strategy === "standard_flow" && effective.tier === "small") {
        effective.tier = "medium";
        effective.skipSpecReview = false;
        effective.skipFinalAcceptor = false;
        effective.maxSpecRounds = 2;
        effective.maxReviewRounds = 2;
      } else if (state.triage?.strategy === "light_flow" && effective.tier === "small") {
        // Respect AI Spec Writer when it explicitly requests review/acceptance after reading real code
        effective.skipSpecReview = spec.complexity?.skipSpecReview === false ? false : true;
        effective.skipFinalAcceptor = spec.complexity?.skipFinalAcceptor === false ? false : true;
        effective.maxSpecRounds = effective.skipSpecReview ? 1 : 2;
        effective.maxReviewRounds = 1;
      }
      state.flowTier = effective.tier;
      state.maxReviewRounds = effective.maxReviewRounds;
      maxRounds = Math.max(round, effective.maxSpecRounds);
      if (round === 1) {
        const skippedParts: string[] = [];
        if (effective.skipSpecReview) skippedParts.push(this.escCopy("Spec Review", "Kiểm tra thiết kế", "仕様レビュー"));
        if (effective.skipPlanner) skippedParts.push(this.escCopy("Planner", "Planner", "Planner"));
        if (effective.skipFinalAcceptor) skippedParts.push(this.escCopy("Final Acceptor", "Nghiệm thu cuối", "最終検収"));
        const skipNote = skippedParts.length > 0
          ? this.escCopy(
              ` · fast-path skips: ${skippedParts.join(", ")}`,
              ` · luồng nhanh bỏ qua: ${skippedParts.join(", ")}`,
              ` · 高速化スキップ: ${skippedParts.join(", ")}`
            )
          : "";
        const sourceTag = effective.aiAssessed
          ? effective.overriddenByGuardrail
            ? this.escCopy("AI + guardrail", "AI + rào an toàn", "AI + ガード")
            : "AI"
          : "auto";
        const msg = this.escCopy(
          `Complexity (${sourceTag}): ${effective.tier} (${effective.score}/10)${skipNote} · ${effective.reason}`,
          `Độ phức tạp (${sourceTag}): ${effective.tier} (${effective.score}/10)${skipNote} · ${effective.reason}`,
          `複雑度 (${sourceTag}): ${effective.tier} (${effective.score}/10)${skipNote} · ${effective.reason}`
        );
        this.recordMilestone(state, "stage", msg);
        this.recordActivity(state, "coordinator", "info", msg, "done", true);
        this.appendLedger(state.runId, `Complexity resolved: tier=${effective.tier}, score=${effective.score}, ai=${effective.aiAssessed}, skipSpecReview=${effective.skipSpecReview}, skipPlanner=${effective.skipPlanner}, skipFinalAcceptor=${effective.skipFinalAcceptor}, reason=${effective.reason}`);
      }

      const mustRunSkepticForPriorRound = round > 1 && Boolean(specReviewerConvId);
      const shouldSkipSkeptic =
        skipSkepticForFinalPatch || (effective.skipSpecReview && !mustRunSkepticForPriorRound);
      if (skipSkepticForFinalPatch) {
        this.appendLedger(
          state.runId,
          `Final Turbo delta-patch round ${round}: locked validated spec without re-running spec-skeptic.`
        );
      }
      if (shouldSkipSkeptic) {
        if (state.agents) {
          state.agents = state.agents.filter((a) => !(a.id === `spec-skeptic-r${round}` && a.status === "pending"));
        }
      } else {
        const skepticId = `spec-skeptic-r${round}`;
        this.upsertAgent(state, {
          id: skepticId,
          role: "spec_reviewer",
          title: `Design Reviewer (r${round})`,
          waveIndex: (round - 1) * 2 + 1,
          waveLabel: this.escCopy(`Spec Review (r${round})`, `Kiểm tra thiết kế (vòng ${round})`, `仕様レビュー (r${round})`),
          model: reviewerModel,
          dependsOn: [specTaskId],
          ownedPaths: ["read-only"],
          directiveSummary: this.escCopy(
            `Review spec round ${round} for ambiguity & testability`,
            `Kiểm tra thiết kế vòng ${round} (rà soát rõ ràng & kiểm thử)`,
            `仕様案 r${round} の妥当性と検証可能性をレビュー`
          ),
          status: "running",
        });
        this.recordMilestone(state, "spawn", this.escCopy(
          `BA done → Design Reviewer checking (r${round})`,
          `BA xong → chuyển Kiểm tra thiết kế rà soát (vòng ${round})`,
          `Spec 案完了 → Spec Reviewer が確認中 (r${round})`
        ));
        this.saveState(state);
        this.recordActivity(state, skepticId, "info", `Design review round ${round}...`, "active", true);
        const specFilePath = path.join(this.getRunDir(state.runId), "spec.json");
        writeJsonAtomic(specFilePath, spec);
        const specRefText = JSON.stringify(spec, null, 2);
        const isWarmSkepticRetry = Boolean(specReviewerConvId && round > 1);
        const skepticPromptBase = isWarmSkepticRetry
          ? specRefText.length > 12000
            ? `Round ${round} delta re-check of updated Spec JSON. Read '${specFilePath}' via read_file. Focus ONLY on whether prior blocker/major findings are resolved and check any newly modified parts. Do NOT use shell output redirection ('>'/'>>') or write temp files to $env:TEMP; run 'git diff -- <file>' or 'read_file' directly.`
            : `Round ${round} delta re-check of updated Spec JSON. Focus ONLY on whether prior blocker/major findings are resolved and check any newly modified lines. Do NOT use shell output redirection ('>'/'>>') or write temp files to $env:TEMP; run 'git diff -- <file>' or 'read_file' directly.\n\nUPDATED SPEC:\n${specRefText}`
          : specRefText.length > 12000
            ? `Act as independent Tech Reviewer. Read '${specFilePath}' via read_file and find ONLY blocker/major ambiguities, missing requirements, unverified changeLocations, or untestable/brittle ACs (flag brittle Get-Content mega-regexes >4 clauses, hardcoded long UI copy, or anti-DRY literal checks as major) with concrete evidence. Do NOT use shell output redirection ('>'/'>>') or write temp files to $env:TEMP; run 'git diff -- <file>' or 'read_file' directly.`
            : `Act as independent Tech Reviewer. Find ONLY blocker/major ambiguities, missing requirements, unverified changeLocations, or untestable/brittle ACs (flag brittle Get-Content mega-regexes >4 clauses, hardcoded long UI copy, or anti-DRY literal checks as major) with concrete evidence. Do NOT use shell output redirection ('>'/'>>') or write temp files to $env:TEMP; run 'git diff -- <file>' or 'read_file' directly.\n\nSPEC:\n${specRefText}`;
        const skepticPrompt = [
          this.languageRuleBlock(),
          skepticPromptBase,
          attachmentsBlock,
        ]
          .filter(Boolean)
          .join("\n\n");
        const skepticRes = await this.runner.run({
          workspaceRoot: this.options.workspaceRoot,
          runId: state.runId,
          taskId: skepticId,
          prompt: skepticPrompt,
          model: reviewerModel,
          configuredCliPath: this.options.configuredCliPath,
          resumeConversationId: specReviewerConvId,
          jsonSchema: REVIEW_JSON_SCHEMA,
          maxWallTimeMs: 5 * 60 * 1000,
          onEvent: this.createWorkerEventHandler(state, skepticId),
          onPid: (pid) => this.attachAgentPid(state, skepticId, pid),
        });
        if (skepticRes.conversationId && skepticRes.exitCode === 0 && !skepticRes.timedOut && !skepticRes.quotaExceeded) {
          specReviewerConvId = skepticRes.conversationId;
        }
        this.addUsage(state, skepticRes.usage, reviewerModel);
        if (this.manuallyStoppedTasks.delete(`${state.runId}::${skepticId}`)) {
          this.finishAgent(state, skepticId, "stopped", skepticRes.usage.totalTokens, this.escCopy("Stopped by user", "Đã dừng", "停止済"));
          if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
            state.activeWorker = undefined;
            this.setStage(state, "STOPPED");
          }
          return false;
        }
        if (this.isStopped(state.runId)) {
          this.finishAgent(state, skepticId, "stopped", skepticRes.usage.totalTokens);
          return false;
        }
        if (skepticRes.quotaExceeded) {
          const msg = this.handleQuotaExceededNotice(skepticRes.error);
          this.finishAgent(state, skepticId, "stopped", skepticRes.usage.totalTokens, this.escCopy("Quota paused", "Hết hạn mức", "クォータ上限"));
          state.activeWorker = undefined;
          state.lastError = msg;
          this.setStage(state, "PAUSED_QUOTA");
          return false;
        }
        if (skepticRes.timedOut || skepticRes.exitCode !== 0 || !skepticRes.structuredOutput) {
          const errMsg =
            skepticRes.error ||
            this.escCopy(
              "Spec reviewer failed or returned invalid JSON.",
              "Spec reviewer lỗi hoặc trả về JSON không hợp lệ.",
              "Spec Reviewer が失敗したか不正な JSON を返しました。"
            );
          this.finishAgent(state, skepticId, "failed", skepticRes.usage.totalTokens, errMsg);
          this.appendLedger(state.runId, `Spec round ${round} skeptic failed: ${errMsg}`);
          this.recordActivity(state, skepticId, "error", errMsg, "error", true);
          feedback = `Spec reviewer error: ${errMsg}`;
          if (round < maxRounds) {
            continue;
          }
          if (!this.isTurboMode()) {
            break;
          }
          this.appendLedger(
            state.runId,
            `Turbo mode: proceeding with validated spec after skeptic error at final round ${round}: ${errMsg}`
          );
        } else {
          const rawFindings = ((skepticRes.structuredOutput as { findings?: ReviewFinding[] })?.findings || []);
          const { kept } = filterFindingsWithEvidence(rawFindings, this.options.workspaceRoot);
          const blocking = kept.filter((f) => f.severity === "blocker" || f.severity === "major");
          if (blocking.length > 0) {
            feedback = blocking.map((f) => `- [${f.severity}] ${f.message} (evidence: ${f.evidence})`).join("\n");
            for (const bf of blocking) {
              this.recordAgentError(state, skepticId, `[${bf.severity}] ${bf.file || ""}: ${bf.message}`);
            }
            this.finishAgent(
              state,
              skepticId,
              round < maxRounds ? "completed" : "needs_coordinator",
              skepticRes.usage.totalTokens,
              this.escCopy(`${blocking.length} issue(s) to fix`, `${blocking.length} điểm cần sửa`, `要修正 ${blocking.length} 件`)
            );
            this.appendLedger(state.runId, `Spec round ${round} skeptic blocking findings: ${blocking.length}`);
            if (round < maxRounds) {
              this.recordActivity(state, skepticId, "info", `Skeptic flagged ${blocking.length} blocking issue(s), refining spec...`, "done", true);
              continue;
            }
            if (!this.isTurboMode()) {
              break;
            }
            if (allowFinalTurboPatch) {
              allowFinalTurboPatch = false;
              maxRounds = round + 1;
              skipSkepticForFinalPatch = true;
              this.appendLedger(
                state.runId,
                `Turbo mode: running one final delta-patch round (spec-r${maxRounds}) to fix ${blocking.length} spec-skeptic finding(s) before locking.`
              );
              continue;
            }
            this.appendLedger(
              state.runId,
              `Turbo mode: proceeding past ${blocking.length} spec skeptic finding(s) at final round ${round}.`
            );
          } else {
            this.finishAgent(state, skepticId, "completed", skepticRes.usage.totalTokens, this.escCopy("No critical issues", "Không có vấn đề", "問題なし"));
          }
        }
      }

      if (this.isStopped(state.runId)) return false;
      spec.specHash = computeSpecHash(spec);
      state.spec = spec;
      state.specHash = spec.specHash;
      state.flowTier = effective.tier;
      state.maxReviewRounds = effective.maxReviewRounds;
      writeJsonAtomic(path.join(this.getRunDir(state.runId), "spec.json"), spec);

      // Fast-path: if AI provided valid suggestedTasks and effective complexity allows skipping Planner,
      // validate deterministically and schedule straight into state.tasks (saves 1 full CLI cold-start).
      if (effective.skipPlanner && effective.suggestedTasks.length > 0 && state.tasks.length === 0) {
        const candidateDag: TaskDag = { runId: state.runId, tasks: effective.suggestedTasks };
        const scheduled = validateAndScheduleDag(spec, candidateDag);
        if (scheduled.valid) {
          this.registerScheduledDag(state, candidateDag, scheduled.waves);
          this.recordMilestone(state, "done", this.escCopy(
            `Skipped separate Planner: scheduled ${state.tasks.length} task(s) from Spec`,
            `Bỏ qua bước Planner riêng: lên sẵn ${state.tasks.length} việc từ Spec`,
            `Planner を省略: Spec から ${state.tasks.length} タスクを即時登録`
          ));
          this.appendLedger(state.runId, `Planner skipped via AI suggestedTasks (${state.tasks.length} tasks / ${scheduled.waves.length} wave(s)).`);
        } else {
          this.appendLedger(state.runId, `suggestedTasks failed DAG validation (${scheduled.issues.length} issue(s)); falling back to Planner.`);
        }
      }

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
        if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
          state.activeWorker = undefined;
          state.phaseDetail = esc.title.slice(0, 140);
          this.setStage(state, "WAITING_USER");
        }
        return false;
      }

      return true;
    }

    if (this.isStopped(state.runId)) return false;
    const specConvTitle = this.escCopy(
      "Spec did not converge within max rounds",
      "Spec chưa hội tụ sau số vòng tối đa",
      "Spec が最大ラウンド数で収束しませんでした"
    );
    state.escalations.push({
      id: `esc-spec-conv-${Date.now()}`,
      runId: state.runId,
      kind: "max_rounds",
      title: specConvTitle,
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
    state.phaseDetail = specConvTitle.slice(0, 140);
    this.setStage(state, "WAITING_USER");
    return false;
  }

  private async runPlanStage(state: RunState, plannerModel: string): Promise<boolean> {
    const maxAttempts = 3;
    let feedback = "";
    let plannerConvId: string | undefined;
    const briefingPath = this.getBriefingPath(state.runId);
    this.writeSharedBriefing(state);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (this.isStopped(state.runId)) return false;
      const specText = JSON.stringify(state.spec, null, 2);
      const specPath = path.join(this.getRunDir(state.runId), "spec.json");
      const prompt = [
        this.languageRuleBlock(),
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
        waveIndex: 10,
        waveLabel: this.escCopy("Plan", "Kế hoạch", "計画"),
        model: plannerModel,
        dependsOn: state.agents?.filter((a) => a.waveIndex < 10).slice(-1).map((a) => a.id) || [],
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
        resumeConversationId: plannerConvId,
        jsonSchema: DAG_JSON_SCHEMA,
        maxWallTimeMs: 5 * 60 * 1000,
        onEvent: this.createWorkerEventHandler(state, "planner"),
        onPid: (pid) => this.attachAgentPid(state, "planner", pid),
      });
      if (res.conversationId && res.exitCode === 0 && !res.timedOut && !res.quotaExceeded) {
        plannerConvId = res.conversationId;
      }
      this.addUsage(state, res.usage, plannerModel);
      if (this.manuallyStoppedTasks.delete(`${state.runId}::planner`)) {
        this.finishAgent(state, "planner", "stopped", res.usage.totalTokens, this.escCopy("Stopped by user", "Đã dừng", "停止済"));
        if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
          state.activeWorker = undefined;
          this.setStage(state, "STOPPED");
        }
        return false;
      }
      if (this.isStopped(state.runId)) {
        this.finishAgent(state, "planner", "stopped", res.usage.totalTokens);
        return false;
      }

      if (res.quotaExceeded) {
        const msg = this.handleQuotaExceededNotice(res.error);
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

      this.registerScheduledDag(state, dag, scheduled.waves);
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
    state.activeWorker = undefined;
    state.phaseDetail = state.lastError.slice(0, 140);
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
      this.activeWaveBeforeManifest = { runId: state.runId, manifest: waveBefore };

      const decision = await this.options.callbacks?.getGovernorDecision?.();
      const allowedConcurrency = Math.max(
        1,
        Math.min(this.options.maxParallelWorkers ?? 3, decision?.maxWorkers ?? 3)
      );
      if (decision && decision.maxWorkers === 0) {
        this.activeWaveBeforeManifest = null;
        const reasonMsg = decision.reasons.join(" / ");
        state.escalations.push({
          id: `esc-res-${Date.now()}`,
          runId: state.runId,
          kind: "resource_pause",
          title: this.escCopy("Paused due to insufficient resources", "Tạm dừng do thiếu tài nguyên", "リソース不足のため一時停止しました"),
          message: reasonMsg,
          options: [
            this.escCopy("Resume", "Tiếp tục", "リソース確保後に再開"),
            this.escCopy("Abort", "Hủy", "中止"),
          ],
          createdAt: new Date().toISOString(),
        });
        state.activeWorker = undefined;
        state.lastError = reasonMsg;
        state.phaseDetail = reasonMsg.slice(0, 140);
        this.setStage(state, decision.snapshot.quota5hPct !== null && decision.snapshot.quota5hPct < 10 ? "PAUSED_QUOTA" : "PAUSED_RESOURCE");
        return false;
      }

      const wavePerms = resolveEffectiveFilePermissions(
        this.options.callbacks?.getPermissionPolicy?.() ?? DEFAULT_PERMISSION_POLICY
      );
      const allowWorkspaceFiles = wavePerms.workspaceEdit;
      const effectiveWaveOwnedPaths =
        waveTasks.length === 1 && allowWorkspaceFiles ? ["**"] : waveOwnedPaths;
      const waveApprovedPaths = waveTasks.flatMap(
        (tState) => this.getApprovedEscalationTargets(state, tState.task.id).paths
      );
      const effectiveWaveAuditPaths = Array.from(
        new Set([...effectiveWaveOwnedPaths, ...waveApprovedPaths])
      );

      // Partition wave tasks into conflict-free sub-batches after factoring in escalated approvedPaths
      const isSoloWorkspaceTask = waveTasks.length === 1 && allowWorkspaceFiles;
      const effectiveByTaskId = new Map<string, string[]>();
      for (const tState of waveTasks) {
        const extra = this.getApprovedEscalationTargets(state, tState.task.id).paths;
        effectiveByTaskId.set(
          tState.task.id,
          Array.from(new Set([...tState.task.ownedPaths, ...extra]))
        );
      }
      const subBatches: TaskRuntimeState[][] = [];
      for (const candidate of waveTasks) {
        const candPaths = effectiveByTaskId.get(candidate.task.id) || candidate.task.ownedPaths;
        let placed = false;
        for (const sb of subBatches) {
          if (sb.length >= allowedConcurrency) continue;
          const overlaps = sb.some((other) => {
            const otherPaths = effectiveByTaskId.get(other.task.id) || other.task.ownedPaths;
            return candPaths.some((p1) => otherPaths.some((p2) => pathsMayOverlap(p1, p2)));
          });
          if (!overlaps) {
            sb.push(candidate);
            placed = true;
            break;
          }
        }
        if (!placed) subBatches.push([candidate]);
      }

      for (const batch of subBatches) {
        if (this.isStopped(state.runId)) {
          this.activeWaveBeforeManifest = null;
          return false;
        }
        const results = await Promise.all(
          batch.map(async (tState) => {
            const ok = await this.executeSingleTask(
              state,
              tState,
              isSoloWorkspaceTask ? ["**"] : effectiveWaveAuditPaths,
              defaultWorkerModel,
              isSoloWorkspaceTask,
              subBatches[0] === batch && isSoloWorkspaceTask ? waveBefore : undefined
            );
            if (!ok && batch.length > 1) {
              for (const sibling of batch) {
                if (sibling.task.id !== tState.task.id && sibling.status !== "completed") {
                  this.siblingCancelledTasks.add(`${state.runId}::${sibling.task.id}`);
                }
              }
              void this.runner.killAllForRun(state.runId);
            }
            return ok;
          })
        );
        if (results.some((ok) => !ok)) {
          this.activeWaveBeforeManifest = null;
          return false;
        }
      }

      // Tier 2 Wave Barrier audit (E16)
      const waveAfter = captureWorkspaceManifest(this.options.workspaceRoot);
      this.activeWaveBeforeManifest = null;
      const userDirty = this.options.callbacks?.getUserDirtyPaths?.() ?? new Set<string>();
      const waveAudit = auditWaveDelta(waveBefore, waveAfter, effectiveWaveAuditPaths, userDirty);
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
        state.phaseDetail = msg.slice(0, 140);
        this.setStage(state, "WAITING_USER");
        return false;
      }
      state.touchedFiles = Array.from(new Set([...state.touchedFiles, ...waveAudit.changed]));
      this.saveState(state);
    }

    return true;
  }

  private getApprovedEscalationTargets(
    state: RunState,
    taskId: string
  ): { resolvedEscs: EscalationItem[]; paths: string[]; cmds: string[] } {
    const resolvedEscs = state.escalations.filter((e) => e.taskId === taskId && e.resolved);
    const paths: string[] = [];
    const cmds: string[] = [];
    const secretPathRe = /(^|[\\/])(\.env(\.|$)|id_rsa|id_ed25519|credentials\.json|.*\.(?:pem|pfx|p12)$)/i;
    const controlPlaneRe = /(^|[\\/])(?:\.agy-run|\.git)(?:[\\/]|$)/i;
    const dbMode = this.options.callbacks?.getPermissionPolicy?.().dbAccessMode ?? "readonly";
    for (const esc of resolvedEscs) {
      if (/abort|cancel|stop|hủy|中止/i.test(esc.resolution || "")) continue;
      const rawTarget = (esc.targetPathOrCmd || "").trim();
      if (!rawTarget) continue;
      if (secretPathRe.test(rawTarget)) continue;
      if (controlPlaneRe.test(rawTarget)) continue;
      if (dbMode !== "readwrite" && isDbMutatingCommand(rawTarget)) continue;
      const hasShellMeta = /[;|&<>(){}]/.test(rawTarget);
      if (!hasShellMeta && !rawTarget.startsWith("-")) {
        if (/[*?]/.test(rawTarget)) continue;
        const normRaw = rawTarget.replace(/\\/g, "/").replace(/\/+$/, "");
        if (!normRaw || normRaw === "." || normRaw === "./") continue;
        const resolved = path.resolve(this.options.workspaceRoot, rawTarget);
        const relToRoot = path.relative(path.resolve(this.options.workspaceRoot), resolved);
        const normRel = relToRoot.replace(/\\/g, "/");
        if (controlPlaneRe.test(normRel) || secretPathRe.test(normRel)) continue;
        const insideWorkspace = Boolean(relToRoot) && !relToRoot.startsWith("..") && !path.isAbsolute(relToRoot);
        const looksLikeFilePath =
          !/\s/.test(rawTarget) ||
          ((rawTarget.includes("/") || rawTarget.includes("\\")) && insideWorkspace) ||
          (insideWorkspace && fs.existsSync(resolved));
        if (looksLikeFilePath) {
          if (insideWorkspace) {
            paths.push(normRel);
          }
          continue;
        }
      }
      if (AC_CONTROL_PLANE_CMD_REGEX.test(rawTarget)) continue;
      if (AC_SECRET_CMD_REGEX.test(rawTarget)) continue;
      if (/(?:^|[\s;|&(])(?:powershell|pwsh)(?:\.exe)?(?:\s+[^\r\n;|&]*?)?\s+-(?:e|ec|enc|encodedcommand)\b/i.test(rawTarget)) continue;
      if (AC_DYNAMIC_EVAL_REGEX.test(rawTarget)) continue;
      cmds.push(rawTarget);
    }
    return { resolvedEscs, paths, cmds };
  }

  private async executeSingleTask(
    state: RunState,
    tState: TaskRuntimeState,
    activeWaveOwnedPaths: string[],
    defaultWorkerModel: string,
    workspaceWide: boolean = false,
    initialBeforeManifest?: WorkspaceManifest
  ): Promise<boolean> {
    if (this.isStopped(state.runId) || TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
      return false;
    }
    const { task } = tState;
    const taskKey = `${state.runId}::${task.id}`;
    if (this.siblingCancelledTasks.delete(taskKey)) {
      return false;
    }
    const { resolvedEscs, paths: approvedPaths, cmds: approvedCmds } =
      this.getApprovedEscalationTargets(state, task.id);
    const effectiveOwnedPaths = workspaceWide
      ? ["**"]
      : Array.from(new Set([...task.ownedPaths, ...approvedPaths]));
    const normOwned = new Set(
      effectiveOwnedPaths.map((p) => p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase())
    );
    // Never let a planner mistake mark a task's own ownedPaths as forbidden
    const sanitizedForbidden = (task.forbiddenPaths || []).filter(
      (p) => !normOwned.has(p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase())
    );
    const leaseOwnedPaths = effectiveOwnedPaths;
    const leaseForbiddenPaths = workspaceWide ? [] : sanitizedForbidden;
    const leaseAllowedCommandPrefixes = Array.from(
      new Set([...(task.allowedCommandPrefixes || []), ...approvedCmds])
    );
    const acquired = this.leaseManager.acquire({
      runId: state.runId,
      taskId: task.id,
      ownedPaths: leaseOwnedPaths,
      forbiddenPaths: leaseForbiddenPaths,
      allowedCommandPrefixes:
        leaseAllowedCommandPrefixes.length > 0 ? leaseAllowedCommandPrefixes : undefined,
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

    const beforeManifest = initialBeforeManifest ?? captureWorkspaceManifest(this.options.workspaceRoot);
    if (workspaceWide || effectiveOwnedPaths.includes("**")) {
      capturePreImage(this.options.workspaceRoot, state.runId, task.id, ["**"], beforeManifest, {
        preserveExisting: true,
      });
    } else {
      const preImagePaths = effectiveOwnedPaths.filter((p) => p !== "**");
      const effectivePreImagePaths =
        preImagePaths.length > 0 ? preImagePaths : state.touchedFiles.filter((p) => p !== "**");
      if (effectivePreImagePaths.length > 0) {
        capturePreImage(
          this.options.workspaceRoot,
          state.runId,
          task.id,
          effectivePreImagePaths,
          beforeManifest,
          { preserveExisting: true }
        );
      }
    }
    tState.status = "running";
    tState.attempts += 1;
    tState.startedAt = new Date().toISOString();
    this.saveState(state);

    const leaseHeartbeat = setInterval(() => {
      this.leaseManager.heartbeat(state.runId, task.id, tState.conversationId);
    }, 60 * 1000);

    try {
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
      const activePolicy = this.options.callbacks?.getPermissionPolicy?.();
      const deleteInstruction =
        activePolicy?.allowFileDelete === true
          ? "To delete files inside ownedPaths, run Remove-Item -LiteralPath 'rel/path1','rel/path2' (or rm) with explicit literal paths (never variables like $var or wildcards)."
          : "File DELETE/MOVE permission is currently disabled in Settings: do NOT delete/move/rename files via shell; if deletion is required, report NEEDS_COORDINATOR.";
      const prompt = [
        this.languageRuleBlock(),
        `Follow worker-execute skill. Task ID: ${task.id} (${task.title})`,
        `Shared briefing (read first to reuse prior research & avoid re-scanning): ${this.getBriefingPath(state.runId)}`,
        scopeLine,
        deleteInstruction,
        `Forbidden paths: ${workspaceWide ? "(none inside workspace, except secrets)" : task.forbiddenPaths.join(", ") || "(none)"}`,
        task.doneCheck ? `Scoped check: ${task.doneCheck}` : "",
        `\nBrief:\n${task.brief}`,
        resolutionNote,
        `\n${this.activeRulesBlock()}\n${this.craftsmanshipRulesBlock()}\n${
          this.isTurboMode()
            ? "Turbo/No-question mode is active: do NOT pause or return NEEDS_COORDINATOR for routine choices; pick the best approach and finish the task."
            : "If blocked by a safety rule, do NOT retry: return status NEEDS_COORDINATOR with a concise user-friendly escalation."
        }${
          task.role === "fix"
            ? "\nNOTE: If an old 'git status' check reports ONLY pre-existing dirty files NOT touched by this run, do NOT revert them and do NOT return BLOCKED solely because of them; the verifier ignores untouched pre-existing changes automatically."
            : ""
        }\nIf a shell doneCheck fails due to quoting/PowerShell syntax, try at most 2 simple alternatives (e.g. Test-Path / read_file / npm test) and finish. Never loop retrying inline node -e commands.`,
      ].join("\n");

      const fixRoundMatch = task.role === "fix" ? task.id.match(/^fix-r(\d+)/) : null;
      const fixRoundNum = fixRoundMatch ? Number(fixRoundMatch[1]) : Math.max(1, tState.waveIndex >= 1000 ? tState.waveIndex - 1000 : tState.waveIndex - 99);
      this.upsertAgent(state, {
        id: task.id,
        role: "worker",
        title: task.title,
        waveIndex: task.role === "fix" ? 100 + (fixRoundNum - 1) * 2 + 1 : 20 + tState.waveIndex,
        waveLabel:
          task.role === "fix"
            ? this.escCopy(
                `Fix (r${fixRoundNum})`,
                `Sửa lỗi (vòng ${fixRoundNum})`,
                `修正 (r${fixRoundNum})`
              )
            : this.escCopy(`Wave ${tState.waveIndex + 1}`, `Đợt ${tState.waveIndex + 1}`, `第${tState.waveIndex + 1}陣`),
        model: task.model || defaultWorkerModel,
        dependsOn: task.dependsOn,
        ownedPaths: task.ownedPaths,
        directiveSummary: (task.brief.split(/\r?\n/).find((l) => l.trim()) || task.title).slice(0, 180),
        status: "running",
      });
      if (this.siblingCancelledTasks.delete(taskKey)) {
        tState.status = "pending";
        tState.lastError = undefined;
        tState.finishedAt = new Date().toISOString();
        this.finishAgent(
          state,
          task.id,
          "stopped",
          0,
          this.escCopy("Cancelled", "Đã hủy", "中断")
        );
        this.saveState(state);
        return false;
      }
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
        activeToolTimeoutMs: 12 * 60 * 1000,
        maxWallTimeMs: 30 * 60 * 1000,
        onEvent: this.createWorkerEventHandler(state, task.id),
        onPid: (pid) => this.attachAgentPid(state, task.id, pid),
      });
      this.addUsage(state, res.usage, task.model || defaultWorkerModel);
      tState.tokensUsed += res.usage.totalTokens;
      tState.conversationId = res.conversationId;
      const userDirtyForRollback = this.options.callbacks?.getUserDirtyPaths?.();
      if (this.manuallyStoppedTasks.delete(taskKey)) {
        rollbackTask(this.options.workspaceRoot, state.runId, task.id, userDirtyForRollback);
        tState.status = "blocked";
        tState.lastError = "Stopped by user.";
        tState.finishedAt = new Date().toISOString();
        this.finishAgent(
          state,
          task.id,
          "stopped",
          res.usage.totalTokens,
          this.escCopy("Stopped by user", "Đã dừng", "停止済")
        );
        if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
          state.activeWorker = undefined;
          this.setStage(state, "STOPPED");
        }
        return false;
      }
      if (this.siblingCancelledTasks.delete(taskKey)) {
        rollbackTask(this.options.workspaceRoot, state.runId, task.id, userDirtyForRollback);
        tState.status = "pending";
        tState.lastError = undefined;
        tState.finishedAt = new Date().toISOString();
        this.finishAgent(
          state,
          task.id,
          "stopped",
          res.usage.totalTokens,
          this.escCopy("Cancelled", "Đã hủy", "中断")
        );
        this.saveState(state);
        return false;
      }
      if (this.isStopped(state.runId)) {
        this.finishAgent(state, task.id, "stopped", res.usage.totalTokens);
        return false;
      }

      if (res.quotaExceeded) {
        rollbackTask(this.options.workspaceRoot, state.runId, task.id, userDirtyForRollback);
        tState.status = "pending";
        const msg = this.handleQuotaExceededNotice(res.error);
        this.finishAgent(
          state,
          task.id,
          "stopped",
          res.usage.totalTokens,
          this.escCopy("Quota paused", "Hết hạn mức", "クォータ上限")
        );
        if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
          state.activeWorker = undefined;
          state.lastError = msg;
          this.setStage(state, "PAUSED_QUOTA");
        }
        return false;
      }

      // Tier 1 post-task audit: check ONLY unleasedPaths (E16)
      const afterManifest = captureWorkspaceManifest(this.options.workspaceRoot);
      const userDirty = this.options.callbacks?.getUserDirtyPaths?.() ?? new Set<string>();
      const effectiveTier1OwnedPaths = Array.from(
        new Set([...activeWaveOwnedPaths, ...approvedPaths])
      );
      const audit = auditUnleasedPaths(beforeManifest, afterManifest, effectiveTier1OwnedPaths, userDirty);
      if (audit.violations.length > 0) {
        rollbackTask(this.options.workspaceRoot, state.runId, task.id, userDirtyForRollback);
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
        const autoReason = res.report.escalation?.reason || res.report.summary || "Auto-approved";
        const autoTarget = String(res.report.escalation?.targetPathOrCmd || "");
        const isControlPlaneGuard = /HARNESS_GUARD|\.agy-run[\\/]|(?:^|[\s"'`])\.git[\\/]/i.test(
          `${autoReason} ${autoTarget}`
        );
        if (this.isTurboMode() && tState.attempts < 3 && !isControlPlaneGuard) {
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
            targetPathOrCmd: undefined,
            options: [],
            createdAt: new Date().toISOString(),
            resolved: true,
            resolution: "Auto-approved (Turbo mode)",
          });
          this.appendLedger(state.runId, `Turbo mode auto-approved escalation on '${task.id}': ${autoReason}`);
          const retryNode = state.agents?.find((a) => a.id === task.id);
          if (retryNode) {
            retryNode.tokens += res.usage.totalTokens;
          }
          clearInterval(leaseHeartbeat);
          this.leaseManager.release(state.runId, task.id);
          return await this.executeSingleTask(
            state,
            tState,
            activeWaveOwnedPaths,
            defaultWorkerModel,
            workspaceWide,
            beforeManifest
          );
        }
        tState.status = "needs_coordinator";
        tState.summary = res.report?.summary?.trim() || tState.summary;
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
          targetPathOrCmd: res.report.escalation?.targetPathOrCmd,
          options: [
            this.escCopy("Allow & Resume", "Cho phép & Tiếp tục", "許可して再開"),
            this.escCopy("Abort", "Hủy", "中止"),
          ],
          createdAt: new Date().toISOString(),
        });
        if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
          state.activeWorker = undefined;
          this.setStage(state, "WAITING_USER");
        }
        return false;
      }

      const actualChanged = workspaceWide
        ? audit.changed
        : audit.changed.filter((f) => matchesAnyPathPattern(f, effectiveOwnedPaths));

      const blockSummary = String(res.report?.summary || "");
      const isSpecFalsePositiveBlocked =
        task.role === "fix" &&
        res.exitCode === 0 &&
        res.report?.status === "BLOCKED" &&
        actualChanged.length > 0 &&
        /spec\.json|false[- ]?(?:positive|negative)|-Encoding\s+UTF8|shell[- ]?quoting|brittle\s+regex/i.test(blockSummary) &&
        !/HARNESS_GUARD|out-of-scope|typecheck\s+fail|tsc\s+fail/i.test(blockSummary);

      if (isSpecFalsePositiveBlocked) {
        this.appendLedger(
          state.runId,
          `Preserved ${actualChanged.length} fix edit(s) from '${task.id}' despite BLOCKED citing spec.json false-positive check: ${blockSummary.slice(0, 200)}`
        );
      } else if (!res.report || res.report.status === "BLOCKED" || res.exitCode !== 0) {
        tState.summary = res.report?.summary?.trim() || tState.summary;
        rollbackTask(this.options.workspaceRoot, state.runId, task.id, userDirtyForRollback);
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
      tState.summary = res.report?.summary?.trim() || undefined;
      tState.risks = Array.isArray(res.report?.risks)
        ? res.report.risks.map((r) => String(r || "").trim()).filter(Boolean)
        : undefined;
      tState.changedFiles = Array.from(new Set([...(res.report?.changedFiles || []), ...actualChanged]));
      tState.finishedAt = new Date().toISOString();
      if (tState.changedFiles.length > 0) {
        state.touchedFiles = Array.from(new Set([...state.touchedFiles, ...tState.changedFiles]));
      }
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

  private async runAcceptanceChecks(
    state: RunState,
    recentlyChangedFiles?: string[]
  ): Promise<void> {
    if (!state.spec) return;
    const hasMachineChecks = state.spec.requirements.some((r) =>
      (r.acceptance || []).some((ac) => ac.how === "static" || ac.how === "command")
    );
    let verifyNode: HarnessAgentNode | undefined;
    if (hasMachineChecks) {
      verifyNode = this.upsertAgent(state, {
        id: "verify",
        role: "tester",
        title: "Acceptance Checks",
        waveIndex: 80,
        waveLabel: this.escCopy("Verify", "Kiểm thử", "検証"),
        dependsOn: [],
        ownedPaths: ["read-only"],
        directiveSummary: this.escCopy(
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
      this.saveState(state);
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
      if (this.isStopped(state.runId)) return;
      for (const ac of req.acceptance) {
        if (this.isStopped(state.runId)) return;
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
            const evPath = path.join(this.getRunDir(state.runId), "evidence", `${sanitizeArtifactId(ac.id)}.log`);
            fs.mkdirSync(path.dirname(evPath), { recursive: true });
            fs.writeFileSync(evPath, `STATIC: ${rawCheck}\nEXIT: 1\n\n${ev.outputSummary}\n`, "utf8");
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
          const abs = path.resolve(this.options.workspaceRoot, cleanedPath);
          const relToRoot = path.relative(path.resolve(this.options.workspaceRoot), abs);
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
          const evPath = path.join(this.getRunDir(state.runId), "evidence", `${sanitizeArtifactId(ac.id)}.log`);
          fs.mkdirSync(path.dirname(evPath), { recursive: true });
          fs.writeFileSync(evPath, `STATIC: ${rawCheck}\nEXIT: ${ev.exitCode}\n\n${ev.outputSummary}\n`, "utf8");
          continue;
        }
        if (ac.how !== "command") continue;
        const policy = this.options.callbacks?.getPermissionPolicy?.();
        const blockReason = getAcceptanceCommandBlockReason(
          ac.check,
          this.options.workspaceRoot,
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
          const evPath = path.join(this.getRunDir(state.runId), "evidence", `${sanitizeArtifactId(ac.id)}.log`);
          fs.mkdirSync(path.dirname(evPath), { recursive: true });
          fs.writeFileSync(evPath, `CMD: ${ac.check}\nEXIT: 1\n\n${blockReason}\n`, "utf8");
          this.appendLedger(state.runId, `Acceptance check '${ac.id}' blocked: ${blockReason}`);
          continue;
        }
        this.recordActivity(state, "verify", "tool", `check ${ac.id}: ${ac.check}`, "active", true);
        const result = await this.buildMutex.runExclusive(() =>
          runShellCheck(ac.check, this.options.workspaceRoot, 120000, {
            isCancelled: () => this.isStopped(state.runId),
            onSpawn: (pid) => this.activeCheckPids.add(pid),
            onExit: (pid) => this.activeCheckPids.delete(pid),
          })
        );
        if (this.isStopped(state.runId)) return;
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
            this.appendLedger(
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
        const evPath = path.join(this.getRunDir(state.runId), "evidence", `${sanitizeArtifactId(ac.id)}.log`);
        fs.mkdirSync(path.dirname(evPath), { recursive: true });
        fs.writeFileSync(evPath, `CMD: ${ac.check}\nEXIT: ${ev.exitCode}\n\n${outputSummary}\n`, "utf8");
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
      const wsRoot = path.resolve(this.options.workspaceRoot);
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
        this.appendLedger(
          state.runId,
          `Preserved prior verified false-positive AC '${ev.acId}' (unchanged target '${targetRel}').`
        );
      }
    }
    state.evidence = evidence;
    if (verifyNode && !this.isStopped(state.runId)) {
      const failedItems = evidence.filter((e) => !e.passed);
      const failedCount = failedItems.length;
      const passedCount = evidence.length - failedCount;
      for (const fi of failedItems) {
        const snippet = (fi.outputSummary || "").trim().slice(0, 320);
        this.recordAgentError(
          state,
          "verify",
          `[${fi.acId}] (exit=${fi.exitCode ?? 1})${snippet ? `: ${snippet}` : ""}`
        );
      }
      const summary = this.escCopy(
        `${passedCount}/${evidence.length} passed`,
        `Đạt ${passedCount}/${evidence.length}`,
        `${passedCount}/${evidence.length} 合格`
      );
      verifyNode.currentActivity = summary;
      verifyNode.resultSummary = summary;
      this.finishAgent(
        state,
        "verify",
        failedCount === 0 ? "completed" : "failed",
        0
      );
      verifyNode.currentActivity = summary;
      verifyNode.resultSummary = summary;
    }
    this.saveState(state);
  }

  private async runReviewStage(state: RunState, workerModel: string, reviewerModel: string): Promise<boolean> {
    const latestAcceptorRevise = [...(state.escalations || [])]
      .reverse()
      .find((e) => e.id.startsWith("esc-acc-"));
    const acceptorNote = latestAcceptorRevise
      ? `\nPrior Final Acceptor REVISE feedback (must address):\n${latestAcceptorRevise.message.slice(0, 1200)}`
      : "";
    let reviewerConvId: string | undefined;
    for (let round = state.reviewRound + 1; round <= state.maxReviewRounds; round++) {
      if (this.isStopped(state.runId)) return false;
      state.reviewRound = round;
      this.saveState(state);

      const attachmentsBlock = formatRunAttachmentsBlock(state.attachments);
      const isWarmReview = Boolean(reviewerConvId && round > 1);
      const prompt = [
        this.languageRuleBlock(),
        isWarmReview
          ? `Execute converge-review round ${round} (delta re-check). Verify prior findings are resolved and check only newly modified lines.`
          : `Execute converge-review round ${round}. Focus on touched files and machine evidence.`,
        `Touched files: ${state.touchedFiles.join(", ")}`,
        `Evidence summary: ${JSON.stringify(state.evidence.map((e) => ({ acId: e.acId, passed: e.passed, exitCode: e.exitCode, outputSummary: e.passed ? undefined : (e.outputSummary || "").slice(-240) })))}`,
        attachmentsBlock,
        acceptorNote,
        `When UI or user-facing text is modified, flag stereotypical AI traits as 'major': em-dashes ('—'/'―') in copy/UI text, colored border-left accent stripes on cards, gratuitous purple/neon gradients, glowing shadows, overly rounded bubble cards, or excessive box-inside-box nesting.`,
        `If workspace code cleanly implements a requirement (e.g. reuses shared constants/helpers cleanly) and a failed machine AC in Evidence is strictly a false-positive brittle grep/literal check rather than a real defect, record it in 'falsePositiveAcs' with exact targetFile & verificationEvidence instead of asking the fixer to degrade code quality.`,
        `Return ONLY real blocker/major/minor findings with concrete file evidence.`,
        `Do NOT use shell output redirection ('>'/'>>') or write temp files to $env:TEMP; run 'git diff -- <file>' or 'read_file' directly so HARNESS_GUARD does not block.`,
      ].filter(Boolean).join("\n");

      const revId = `review-r${round}`;
      this.upsertAgent(state, {
        id: revId,
        role: "code_reviewer",
        title: `Code Reviewer (r${round})`,
        waveIndex: 100 + (round - 1) * 2,
        waveLabel: this.escCopy(`Review (r${round})`, `Kiểm tra (vòng ${round})`, `レビュー (r${round})`),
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
        resumeConversationId: reviewerConvId,
        jsonSchema: REVIEW_JSON_SCHEMA,
        maxWallTimeMs: 8 * 60 * 1000,
        onEvent: this.createWorkerEventHandler(state, revId),
        onPid: (pid) => this.attachAgentPid(state, revId, pid),
      });
      if (rev.conversationId && rev.exitCode === 0 && !rev.timedOut && !rev.quotaExceeded) {
        reviewerConvId = rev.conversationId;
      }
      this.addUsage(state, rev.usage, reviewerModel);
      if (this.manuallyStoppedTasks.delete(`${state.runId}::${revId}`)) {
        state.reviewRound = round - 1;
        this.finishAgent(state, revId, "stopped", rev.usage.totalTokens, this.escCopy("Stopped by user", "Đã dừng", "停止済"));
        if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
          state.activeWorker = undefined;
          this.setStage(state, "STOPPED");
        } else {
          this.saveState(state);
        }
        return false;
      }
      if (this.isStopped(state.runId)) {
        state.reviewRound = round - 1;
        this.finishAgent(state, revId, "stopped", rev.usage.totalTokens);
        this.saveState(state);
        return false;
      }

      if (rev.quotaExceeded) {
        state.reviewRound = round - 1;
        const msg = this.handleQuotaExceededNotice(rev.error);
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
      if (rev.timedOut || rev.exitCode !== 0 || !rev.structuredOutput) {
        const errMsg =
          rev.error ||
          this.escCopy(
            "Code reviewer failed or returned invalid JSON.",
            "Code reviewer lỗi hoặc trả về JSON không hợp lệ.",
            "Code Reviewer が失敗したか不正な JSON を返しました。"
          );
        this.finishAgent(state, revId, "failed", rev.usage.totalTokens, errMsg);
        this.appendLedger(state.runId, `Review round ${round} failed: ${errMsg}`);
        this.recordActivity(state, revId, "error", errMsg, "error", true);
        if (round >= state.maxReviewRounds) {
          const revFailTitle = this.escCopy(
            `Code review failed after ${state.maxReviewRounds} rounds`,
            `Code review gặp lỗi sau ${state.maxReviewRounds} vòng`,
            `コードレビューが ${state.maxReviewRounds} 回失敗しました`
          );
          state.escalations.push({
            id: `esc-rev-${Date.now()}`,
            runId: state.runId,
            taskId: revId,
            kind: "max_rounds",
            title: revFailTitle,
            message: errMsg,
            options: [
              this.escCopy("Resume", "Tiếp tục", "再開"),
              this.escCopy("Abort", "Hủy", "中止"),
            ],
            createdAt: new Date().toISOString(),
          });
          state.activeWorker = undefined;
          state.lastError = errMsg;
          state.phaseDetail = revFailTitle.slice(0, 140);
          this.setStage(state, "WAITING_USER");
          return false;
        }
        continue;
      }
      const structured = rev.structuredOutput as {
        findings?: ReviewFinding[];
        falsePositiveAcs?: Array<{
          acId?: string;
          targetFile?: string;
          reason?: string;
          verificationEvidence?: string;
        }>;
      };
      const rawFindings = structured?.findings || [];
      const { kept } = filterFindingsWithEvidence(rawFindings, this.options.workspaceRoot);
      const blocking = kept.filter((f) => f.severity === "blocker" || f.severity === "major");

      // If reviewer has 0 blocking code findings and verifies failing ACs are purely brittle regex false-positives
      // with real existing file + evidence, mark those equivalent ACs passed so review doesn't loop forever.
      const rawFalsePositives = Array.isArray(structured?.falsePositiveAcs)
        ? structured.falsePositiveAcs
        : [];
      const verifiedFpByAcId = new Map<
        string,
        { targetFile: string; reason: string; verificationEvidence: string }
      >();
      for (const fp of rawFalsePositives) {
        const acId = String(fp?.acId || "").trim();
        const targetFile = String(fp?.targetFile || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
        const reason = String(fp?.reason || "").trim();
        const verificationEvidence = String(fp?.verificationEvidence || "").trim();
        if (!acId || !targetFile || reason.length < 4 || verificationEvidence.length < 8) continue;
        const absTarget = path.resolve(this.options.workspaceRoot, targetFile);
        const relCheck = path.relative(path.resolve(this.options.workspaceRoot), absTarget);
        const insideWs = !relCheck.startsWith("..") && !path.isAbsolute(relCheck);
        if (insideWs && fs.existsSync(absTarget)) {
          verifiedFpByAcId.set(acId, { targetFile, reason, verificationEvidence });
        }
      }
      if (blocking.length === 0 && verifiedFpByAcId.size > 0) {
        let updatedAny = false;
        state.verifiedFalsePositiveAcs = state.verifiedFalsePositiveAcs || {};
        for (const ev of state.evidence) {
          if (!ev.passed && verifiedFpByAcId.has(ev.acId)) {
            const fp = verifiedFpByAcId.get(ev.acId)!;
            ev.passed = true;
            ev.exitCode = 0;
            ev.outputSummary = `[VERIFIED_EQUIVALENT_BY_REVIEW] ${fp.reason} (${fp.verificationEvidence.slice(0, 220)})`;
            let targetHash: string | undefined;
            try {
              const absFpTarget = path.resolve(this.options.workspaceRoot, fp.targetFile);
              if (fs.statSync(absFpTarget).isFile()) {
                targetHash = crypto.createHash("sha256").update(fs.readFileSync(absFpTarget)).digest("hex");
              }
            } catch {
              targetHash = undefined;
            }
            state.verifiedFalsePositiveAcs[ev.acId] = {
              targetFile: fp.targetFile,
              targetHash,
              reason: fp.reason,
              verificationEvidence: fp.verificationEvidence,
            };
            updatedAny = true;
          }
        }
        if (updatedAny) {
          this.appendLedger(
            state.runId,
            `Review round ${round} verified false-positive brittle AC(s) as equivalent: ${Array.from(verifiedFpByAcId.keys()).join(", ")}.`
          );
          this.saveState(state);
        }
      }

      const machineFailed = state.evidence.some((e) => !e.passed);
      const mustReqIds = new Set(
        (state.spec?.requirements || [])
          .filter((r) => r.priority === "must")
          .map((r) => r.id)
      );
      const mustMachineFailed = state.evidence.some(
        (e) =>
          !e.passed &&
          (e.how === "command" || e.how === "static") &&
          mustReqIds.has(e.requirementId)
      );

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

      if (blocking.length === 0 && !mustMachineFailed && state.flowTier === "small") {
        this.finishAgent(
          state,
          revId,
          "completed",
          rev.usage.totalTokens,
          this.escCopy("No critical issues", "Không có vấn đề", "問題なし")
        );
        this.appendLedger(state.runId, `Small-tier review converged at round ${round} with 0 blocking issues (non-must check warning logged).`);
        return true;
      }

      if (round >= state.maxReviewRounds) {
        const failedAcLines = state.evidence
          .filter((e) => !e.passed)
          .map(
            (e) =>
              `- [${e.acId}] (exit=${e.exitCode ?? 1}): ${(e.outputSummary || "").trim().slice(-200)}`
          );
        const revNode = state.agents?.find((a) => a.id === revId);
        if (blocking.length === 0 && failedAcLines.length > 0) {
          for (const line of failedAcLines) {
            this.recordAgentError(state, revId, line.replace(/^- /, ""));
          }
          const summary = this.escCopy(
            `${failedAcLines.length} check(s) failing`,
            `Chưa đạt ${failedAcLines.length} kiểm tra`,
            `未達チェック ${failedAcLines.length} 件`
          );
          if (revNode) {
            revNode.currentActivity = summary;
            revNode.resultSummary = summary;
          }
          this.finishAgent(state, revId, "needs_coordinator", rev.usage.totalTokens);
          if (revNode) {
            revNode.currentActivity = summary;
            revNode.resultSummary = summary;
          }
        } else {
          for (const bf of blocking) {
            this.recordAgentError(state, revId, `[${bf.severity}] ${bf.file || ""}: ${bf.message}`);
          }
          this.finishAgent(
            state,
            revId,
            "needs_coordinator",
            rev.usage.totalTokens,
            this.escCopy(`${blocking.length} issue(s)`, `${blocking.length} điểm cần sửa`, `要修正 ${blocking.length} 件`)
          );
        }
        const revLimitTitle = this.escCopy(
          `Code review reached limit (${state.maxReviewRounds} rounds)`,
          `Code review đạt giới hạn (${state.maxReviewRounds} vòng)`,
          `コードレビューが上限 (${state.maxReviewRounds} 回) に達しました`
        );
        const escalationMessage =
          blocking.length > 0
            ? blocking.map((b) => `- [${b.severity}] ${b.file || ""}: ${b.message}`).join("\n")
            : failedAcLines.length > 0
            ? failedAcLines.join("\n")
            : this.escCopy("Tests/build failed.", "Test/build thất bại.", "テスト/ビルドが失敗しています。");
        state.escalations.push({
          id: `esc-rev-${Date.now()}`,
          runId: state.runId,
          taskId: revId,
          kind: "max_rounds",
          title: revLimitTitle,
          message: escalationMessage,
          options: [
            this.escCopy("Resume", "Tiếp tục", "再開"),
            this.escCopy("Abort", "Hủy", "中止"),
          ],
          createdAt: new Date().toISOString(),
        });
        state.activeWorker = undefined;
        state.phaseDetail = revLimitTitle.slice(0, 140);
        this.setStage(state, "WAITING_USER");
        return false;
      }

      // Auto-fix round: allow full workspace when workspace EDIT is enabled (running solo)
      const fixPerms = resolveEffectiveFilePermissions(
        this.options.callbacks?.getPermissionPolicy?.() ?? DEFAULT_PERMISSION_POLICY
      );
      const allowWorkspaceFiles = fixPerms.workspaceEdit;
      if (!allowWorkspaceFiles && state.touchedFiles.length === 0) {
        this.finishAgent(
          state,
          revId,
          "needs_coordinator",
          rev.usage.totalTokens,
          this.escCopy(`${blocking.length} issue(s)`, `${blocking.length} điểm cần sửa`, `要修正 ${blocking.length} 件`)
        );
        const revScopeTitle = this.escCopy(
          "Review found issues with no modified files",
          "Kiểm tra phát hiện lỗi nhưng chưa có file nào được sửa",
          "変更ファイルがない状態でレビュー指摘が見つかりました"
        );
        const failedAcLinesScope = state.evidence
          .filter((e) => !e.passed)
          .map((e) => `- [${e.acId}] (exit=${e.exitCode ?? 1}): ${(e.outputSummary || "").trim().slice(-200)}`);
        state.escalations.push({
          id: `esc-rev-scope-${Date.now()}`,
          runId: state.runId,
          taskId: revId,
          kind: "requirement_conflict",
          title: revScopeTitle,
          message:
            blocking.map((b) => `- [${b.severity}] ${b.file || ""}: ${b.message}`).join("\n") ||
            failedAcLinesScope.join("\n") ||
            "Checks failed.",
          options: [
            this.escCopy("Resume", "Tiếp tục", "再開"),
            this.escCopy("Abort", "Hủy", "中止"),
          ],
          createdAt: new Date().toISOString(),
        });
        state.activeWorker = undefined;
        state.phaseDetail = revScopeTitle.slice(0, 140);
        this.setStage(state, "WAITING_USER");
        return false;
      }

      const failedAcCount = state.evidence.filter((e) => !e.passed).length;
      const revFixSummary =
        blocking.length > 0
          ? this.escCopy(`${blocking.length} issue(s) to fix`, `${blocking.length} điểm cần sửa`, `要修正 ${blocking.length} 件`)
          : this.escCopy(`Fixing ${failedAcCount} failing check(s)`, `Đang sửa ${failedAcCount} kiểm tra lỗi`, `失敗チェック ${failedAcCount} 件を修正中`);
      this.finishAgent(
        state,
        revId,
        "completed",
        rev.usage.totalTokens,
        revFixSummary
      );
      const baseFixId = `fix-r${round}`;
      let fixTaskId = baseFixId;
      let fixSuffix = 2;
      while (state.tasks.some((t) => t.task.id === fixTaskId)) {
        fixTaskId = `${baseFixId}-a${fixSuffix++}`;
      }
      const fixTask: TaskRuntimeState = {
        task: {
          id: fixTaskId,
          title: `Fix findings from review round ${round}`,
          role: "fix",
          requirementIds: state.spec?.requirements.map((r) => r.id) || [],
          dependsOn: [],
          ownedPaths: allowWorkspaceFiles ? ["**"] : state.touchedFiles,
          forbiddenPaths: [],
          brief: [
            "Fix ONLY these blocking findings and failing checks:",
            "NEVER edit or create files under .agy-run/ or .git/ (HARNESS_GUARD strictly blocks all control-plane writes). Fix every real code/logic defect and genuine missing requirement in workspace source files, then return status='DONE' (NOT 'BLOCKED') even if an old regex/encoding check in spec.json still fails in your shell; note any brittle/false-positive spec.json checks in 'risks' so the Orchestrator UTF-8 runner and next Code Review round can verify and resolve them without rolling back your fixes.",
            ...blocking.map((b) => `- [${b.severity}] ${b.file || ""}:${b.line || ""} ${b.message} -> ${b.fix}`),
            ...state.evidence.filter((e) => !e.passed).map((e) => `- [FAILED ${e.acId}] ${e.outputSummary.slice(-300)}`),
          ].join("\n"),
        },
        waveIndex: 1000 + round,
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
      await this.runAcceptanceChecks(state, fixTask.changedFiles);
      if (this.isStopped(state.runId)) return false;
      const stillMustFailed = state.evidence.some(
        (e) =>
          !e.passed &&
          (e.how === "command" || e.how === "static") &&
          mustReqIds.has(e.requirementId)
      );
      if (blocking.length === 0 && fixTask.changedFiles.length === 0 && !stillMustFailed) {
        this.appendLedger(state.runId, `Review loop stopped early at round ${round}: 0 blocking issues, 0 files changed by fixer, and all must checks passed.`);
        return true;
      }
    }
    const mustReqIdsEnd = new Set(
      (state.spec?.requirements || [])
        .filter((r) => r.priority === "must")
        .map((r) => r.id)
    );
    const hasFailedMustEnd = state.evidence.some(
      (e) =>
        !e.passed &&
        (e.how === "command" || e.how === "static") &&
        mustReqIdsEnd.has(e.requirementId)
    );
    if (hasFailedMustEnd || state.reviewRound >= state.maxReviewRounds) {
      const revNotConvTitle = this.escCopy(
        `Code review did not converge (${state.reviewRound}/${state.maxReviewRounds} rounds)`,
        `Code review chưa hội tụ (${state.reviewRound}/${state.maxReviewRounds} vòng)`,
        `コードレビューが収束しませんでした (${state.reviewRound}/${state.maxReviewRounds})`
      );
      state.escalations.push({
        id: `esc-rev-${Date.now()}`,
        runId: state.runId,
        taskId: `review-r${state.reviewRound}`,
        kind: "max_rounds",
        title: revNotConvTitle,
        message: hasFailedMustEnd
          ? this.escCopy("Required checks are still failing.", "Vẫn còn kiểm tra bắt buộc chưa đạt.", "必須チェックが失敗したままです。")
          : this.escCopy("Review round limit reached before convergence.", "Đã hết số vòng review trước khi hội tụ.", "収束前にレビュー上限回数へ達しました。"),
        options: [
          this.escCopy("Resume", "Tiếp tục", "再開"),
          this.escCopy("Abort", "Hủy", "中止"),
        ],
        createdAt: new Date().toISOString(),
      });
      state.activeWorker = undefined;
      state.phaseDetail = revNotConvTitle.slice(0, 140);
      this.setStage(state, "WAITING_USER");
      return false;
    }
    return true;
  }

  private async runFinalAcceptanceStage(state: RunState, reviewerModel: string): Promise<boolean> {
    if (this.isStopped(state.runId)) return false;
    const mustReqIds = new Set(
      (state.spec?.requirements || [])
        .filter((r) => r.priority === "must")
        .map((r) => r.id)
    );
    const failedMustMachine = state.evidence.filter(
      (e) =>
        !e.passed &&
        (e.how === "command" || e.how === "static") &&
        mustReqIds.has(e.requirementId)
    );
    if (failedMustMachine.length > 0) {
      const summary = failedMustMachine
        .map((e) => `- [${e.requirementId}/${e.acId}] (${e.how}, exit=${e.exitCode ?? 1}): ${e.outputSummary.slice(-240)}`)
        .join("\n");
      this.appendLedger(
        state.runId,
        `Final acceptance Tier-1 blocked due to failing must criteria: ${failedMustMachine.map((e) => e.acId).join(", ")}`
      );
      const accBlockTitle = this.escCopy(
        "Final acceptance blocked by failing must check(s)",
        "Nghiệm thu cuối bị chặn do tiêu chí bắt buộc chưa đạt",
        "必須の検証チェックが失敗したため最終受入をブロックしました"
      );
      state.escalations.push({
        id: `esc-acc-${Date.now()}`,
        runId: state.runId,
        kind: "requirement_conflict",
        title: accBlockTitle,
        message: summary,
        options: [
          this.escCopy("Resume fixes", "Tiếp tục sửa", "確認して修正再開"),
          this.escCopy("Abort", "Hủy", "中止"),
        ],
        createdAt: new Date().toISOString(),
      });
      state.activeWorker = undefined;
      state.phaseDetail = accBlockTitle.slice(0, 140);
      this.setStage(state, "WAITING_USER");
      return false;
    }

    const effectiveComplexity = state.spec
      ? resolveEffectiveComplexity(state.spec, state.flowTier)
      : null;
    const isReadOnlyAudit =
      state.triage?.category === "qa_or_audit" && !state.triage.shouldModifySourceCode;
    if (
      !state.triage?.autoEscalated &&
      (state.flowTier === "small" || effectiveComplexity?.skipFinalAcceptor || isReadOnlyAudit) &&
      (state.touchedFiles.length > 0 || isReadOnlyAudit) &&
      !state.evidence.some((e) => !e.passed)
    ) {
      this.appendLedger(state.runId, "Final acceptance fast-passed for small-tier / AI-assessed / read-only audit task.");
      return true;
    }
    const failedMachine = state.evidence.filter((e) => !e.passed);
    if (failedMachine.length > 0) {
      this.appendLedger(
        state.runId,
        `Warning: non-must machine check(s) exited non-zero after review convergence: ${failedMachine.map((e) => e.acId).join(", ")}`
      );
    }

    const specFilePath = path.join(this.getRunDir(state.runId), "spec.json");
    const evidenceSummaryPath = path.join(this.getRunDir(state.runId), "evidence", "summary.json");
    writeJsonAtomic(evidenceSummaryPath, state.evidence);
    const specText = JSON.stringify(state.spec, null, 2);
    const evidenceText = JSON.stringify(state.evidence, null, 2);
    const useFileRefs = specText.length + evidenceText.length > 14000;

    const attachmentsBlock = formatRunAttachmentsBlock(state.attachments);
    const prompt = [
      this.languageRuleBlock(),
      `Execute final-accept 3-tier verification.`,
      `Original user request (verbatim): ${state.originalRequest}`,
      attachmentsBlock ? `\n${attachmentsBlock}\n` : "",
      useFileRefs
        ? `Locked spec file (read with read_file): ${specFilePath}`
        : `Locked spec: ${specText}`,
      useFileRefs
        ? `Machine evidence file (read with read_file): ${evidenceSummaryPath}`
        : `Machine evidence: ${evidenceText}`,
      `Individual AC logs are stored under .agy-run/${state.runId}/evidence/<acId>.log (extension is .log, not .txt).`,
      `Do NOT use shell output redirection ('>'/'>>') or write temp files to $env:TEMP; run 'git diff -- <file>' or 'read_file' directly so HARNESS_GUARD does not block.`,
      `Touched files: ${state.touchedFiles.join(", ")}`,
    ].join("\n");

    this.upsertAgent(state, {
      id: "final-acceptor",
      role: "acceptor",
      title: "Final Acceptor",
      waveIndex: 900,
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
      maxWallTimeMs: 8 * 60 * 1000,
      onEvent: this.createWorkerEventHandler(state, "final-acceptor"),
      onPid: (pid) => this.attachAgentPid(state, "final-acceptor", pid),
    });
    this.addUsage(state, res.usage, reviewerModel);
    if (this.manuallyStoppedTasks.delete(`${state.runId}::final-acceptor`)) {
      this.finishAgent(state, "final-acceptor", "stopped", res.usage.totalTokens, this.escCopy("Stopped by user", "Đã dừng", "停止済"));
      if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
        state.activeWorker = undefined;
        this.setStage(state, "STOPPED");
      }
      return false;
    }
    if (this.isStopped(state.runId)) {
      this.finishAgent(state, "final-acceptor", "stopped", res.usage.totalTokens);
      return false;
    }
    if (res.quotaExceeded) {
      const msg = this.handleQuotaExceededNotice(res.error);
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

    const out = res.structuredOutput as
      | { verdict?: string; intentCheck?: string; summary?: string; failedCriteria?: string[] }
      | undefined;
    const isCliFailure = res.timedOut || res.exitCode !== 0 || !out;
    if (isCliFailure || out.verdict !== "PASS") {
      this.finishAgent(
        state,
        "final-acceptor",
        isCliFailure ? "failed" : "needs_coordinator",
        res.usage.totalTokens,
        isCliFailure
          ? this.escCopy("Acceptor error", "Lỗi nghiệm thu", "受入確認エラー")
          : this.escCopy("Needs revision", "Cần chỉnh sửa", "要修正")
      );
      const messageParts: string[] = [];
      if (out?.summary?.trim()) messageParts.push(out.summary.trim());
      if (out?.intentCheck?.trim()) messageParts.push(`Intent check: ${out.intentCheck.trim()}`);
      if (Array.isArray(out?.failedCriteria) && out.failedCriteria.length > 0) {
        messageParts.push(`Failed criteria:\n${out.failedCriteria.map((c) => `- ${c}`).join("\n")}`);
      }
      if (messageParts.length === 0) {
        messageParts.push(
          res.error ||
            this.escCopy(
              "Acceptance criteria were not met.",
              "Chưa đáp ứng đủ tiêu chí nghiệm thu.",
              "受入基準を満たしていません。"
            )
        );
      }
      const accReviseTitle = this.escCopy(
        "Final acceptance requested revisions",
        "Nghiệm thu cuối yêu cầu chỉnh sửa",
        "最終受入判定が REVISE となりました"
      );
      state.escalations.push({
        id: `esc-acc-${Date.now()}`,
        runId: state.runId,
        kind: "requirement_conflict",
        title: accReviseTitle,
        message: messageParts.join("\n"),
        options: [
          this.escCopy("Resume fixes", "Tiếp tục sửa", "確認して修正再開"),
          this.escCopy("Abort", "Hủy", "中止"),
        ],
        createdAt: new Date().toISOString(),
      });
      state.activeWorker = undefined;
      state.phaseDetail = accReviseTitle.slice(0, 140);
      this.setStage(state, "WAITING_USER");
      return false;
    }

    state.acceptanceSummary = out.summary?.trim() || undefined;
    state.acceptanceIntentCheck = out.intentCheck?.trim() || undefined;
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
