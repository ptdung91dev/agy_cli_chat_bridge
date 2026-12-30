"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_POLICY = {
  allowWorkspaceFiles: true,
  allowOutsideWorkspaceFiles: false,
  dbAccessMode: "readonly",
};

// Mutating ORM commands (Prisma push/migrate/execute/seed, Drizzle, TypeORM, Sequelize, etc.)
// Explicitly does NOT match non-mutating commands like `prisma generate`, `prisma validate`, `prisma format`, `prisma migrate status`.
const ORM_MUTATING_REGEX =
  /\b(?:prisma\s+(?:db\s+(?:push|execute|seed)|migrate\s+(?:dev|deploy|reset|resolve))|drizzle-kit\s+(?:push|drop|migrate)|typeorm\s+(?:migration:run|migration:revert|schema:sync|schema:drop)|sequelize(?:-cli)?\s+(?:db:migrate|db:seed|db:drop)|knex\s+(?:migrate:latest|migrate:rollback|seed:run)|alembic\s+(?:upgrade|downgrade)|dotnet\s+ef\s+database\s+(?:update|drop)|manage\.py\s+migrate)\b/i;

// Raw SQL data / schema mutations
const SQL_MUTATING_REGEX =
  /\b(?:delete\s+from|insert\s+into|update\s+(?!set\b)\S+\s+set|drop\s+(?:table|database|schema|index|view)|truncate\s+(?:table\s+)?\S+|alter\s+(?:table|database|schema)|create\s+(?:table|database|schema|index))\b/i;

const SHELL_WRITE_REGEX =
  /(?:^|[\s;|&])(set-content|add-content|out-file|new-item|remove-item|rm\s+-rf|del\s+\/|copy-item|move-item)\b|(?<![=-])>{1,2}\s*(?!\$null\b)[^\s&|>]+/i;
const INLINE_NODE_WRITE_REGEX =
  /\b(writeFile|writeFileSync|appendFile|appendFileSync|unlink|unlinkSync|rmSync|rmdir|rmdirSync|rename|renameSync|copyFile|copyFileSync|mkdir|mkdirSync)\b/i;
const SECRET_PATH_REGEX =
  /(^|[\\/])(\.env(\.|$)|id_rsa|credentials\.json|.*\.pem$|.*\.pfx$)/i;

function emit(obj) {
  process.stdout.write(JSON.stringify(obj));
  process.exit(0);
}

function deny(reason) {
  emit({ decision: "deny", reason });
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === "EPERM";
  }
}

function normalizePosix(p) {
  return String(p || "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+/g, "/");
}

function globToRegExp(pattern) {
  const norm = normalizePosix(pattern).replace(/\/+$/, "");
  let re = "^";
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (ch === "*") {
      if (norm[i + 1] === "*") {
        if (norm[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if (".+^${}()|[]\\".includes(ch)) {
      re += "\\" + ch;
    } else {
      re += ch;
    }
  }
  re += "(?:/.*)?$";
  return new RegExp(re, process.platform === "win32" ? "i" : "");
}

function matchesAnyGlob(relPath, globs) {
  if (!Array.isArray(globs) || globs.length === 0) return false;
  const norm = normalizePosix(relPath);
  return globs.some((g) => globToRegExp(g).test(norm));
}

function isInsideWorkspace(workspaceRoot, targetPath) {
  const resolvedRoot = path.resolve(workspaceRoot);
  const resolvedTarget = path.resolve(workspaceRoot, targetPath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel === "") return { inside: true, rel: "" };
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return { inside: false, rel };
  }
  return { inside: true, rel: normalizePosix(rel) };
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function loadPolicy(workspaceRoot) {
  const policyPath = path.join(workspaceRoot, ".agy-run", "active-policy.json");
  const raw = readJsonSafe(policyPath);
  if (!raw || typeof raw !== "object") return { ...DEFAULT_POLICY };
  return {
    allowWorkspaceFiles:
      typeof raw.allowWorkspaceFiles === "boolean"
        ? raw.allowWorkspaceFiles
        : DEFAULT_POLICY.allowWorkspaceFiles,
    allowOutsideWorkspaceFiles:
      typeof raw.allowOutsideWorkspaceFiles === "boolean"
        ? raw.allowOutsideWorkspaceFiles
        : DEFAULT_POLICY.allowOutsideWorkspaceFiles,
    dbAccessMode: raw.dbAccessMode === "readwrite" ? "readwrite" : "readonly",
  };
}

function resolveWorkspaceRoot(ev) {
  if (ev && typeof ev.cwd === "string" && ev.cwd.trim()) {
    return ev.cwd.trim();
  }
  if (ev && Array.isArray(ev.workspacePaths) && ev.workspacePaths.length > 0) {
    return String(ev.workspacePaths[0] || "").trim();
  }
  return process.cwd();
}

function findActiveLease(leasesDoc, ev) {
  if (!leasesDoc || !Array.isArray(leasesDoc.leases)) return null;
  const envRun = (process.env.AGY_HARNESS_RUN || "").trim();
  const envTask = (process.env.AGY_HARNESS_TASK || "").trim();
  const convId = String(ev.conversationId || "").trim();
  const rootConvId = String(ev.rootConversationId || "").trim();

  if (envRun) {
    const byEnv = leasesDoc.leases.find(
      (l) => l.runId === envRun && (!envTask || l.taskId === envTask)
    );
    if (byEnv) return byEnv;
    return {
      runId: envRun,
      taskId: envTask || "unregistered",
      ownedPaths: [],
      forbiddenPaths: ["**"],
      _synthetic: true,
    };
  }

  if (convId || rootConvId) {
    return (
      leasesDoc.leases.find(
        (l) =>
          (convId && l.conversationId === convId) ||
          (rootConvId && l.conversationId === rootConvId)
      ) || null
    );
  }

  return null;
}

/** Strip PowerShell here-strings (`@'...'@`, `@"..."@`) and quoted string contents so JS `>`/`=>`/`<script>` inside `node -e` or piped here-strings never trigger shell redirection false positives. */
function stripQuotedStrings(cmd) {
  // 1) Replace PowerShell here-strings first (before single/double quote scan)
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
        if (bs % 2 === 1 || withoutHereStrings[i - 1] === "`") {
          continue;
        }
      }
      inDouble = !inDouble;
      out += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      out += ch;
    }
  }
  return out;
}

function handleCommandCheck(commandLine, policy, inHarnessLease) {
  const cmd = String(commandLine || "").trim();
  if (!cmd) return;
  const unquoted = stripQuotedStrings(cmd);

  // Enforce DB Read-only / Allow Edit across raw SQL and ORMs (Prisma generate/validate/format are allowed!)
  if (policy.dbAccessMode !== "readwrite") {
    if (ORM_MUTATING_REGEX.test(cmd)) {
      deny("Safety rule (DB Read-only): Database/ORM mutation command blocked. Switch DB mode to 'Allow Edit' in Settings if intended.");
    }
    if (SQL_MUTATING_REGEX.test(cmd)) {
      deny("Safety rule (DB Read-only): SQL write/DDL query blocked. Switch DB mode to 'Allow Edit' in Settings if intended.");
    }
  }

  // Enforce workspace file write policy when workspace writes are disabled
  if (!policy.allowWorkspaceFiles && SHELL_WRITE_REGEX.test(unquoted)) {
    deny("Safety rule: File modifications inside the workspace are currently disabled in Settings.");
  }

  if (inHarnessLease) {
    if (SHELL_WRITE_REGEX.test(unquoted)) {
      deny("HARNESS_GUARD: Shell write/delete operations are blocked inside Harness tasks. Use write_file/edit_file inside your assigned files.");
    }
    if (/^\s*node\s+-e\b/i.test(cmd) && INLINE_NODE_WRITE_REGEX.test(cmd)) {
      deny("HARNESS_GUARD: File-mutating node -e scripts are blocked inside Harness tasks. Use write_file/edit_file inside your assigned files.");
    }
  }

  // Note: Safe verification commands, PowerShell variables ($t=$LASTEXITCODE), Write-Host,
  // conditionals (`if (...) { exit ... }`), read-only `node -e` with `>`/`<div>`/regex inside quotes,
  // and `;` chains are intentionally ALLOWED.
}

function handleFileWriteCheck(toolCall, workspaceRoot, policy, lease, allActiveLeases) {
  const args = (toolCall && toolCall.args) || {};
  const rawPath = String(args.Path || args.path || args.filePath || "").trim();
  if (!rawPath) {
    deny("Missing target path for file write tool.");
  }

  const check = isInsideWorkspace(workspaceRoot, rawPath);

  if (SECRET_PATH_REGEX.test(check.inside ? check.rel : rawPath)) {
    deny(`Protected secret/environment file '${rawPath}' cannot be modified.`);
  }

  if (!check.inside) {
    if (!policy.allowOutsideWorkspaceFiles) {
      deny(`Safety rule: Modifying files outside the workspace ('${rawPath}') is disabled in Settings.`);
    }
    return;
  }

  if (!policy.allowWorkspaceFiles) {
    deny("Safety rule: Modifying files inside the workspace is disabled in Settings.");
  }

  if (!lease) {
    // Normal Chat tab CLI: block edits overlapping any file currently locked by an active Team AI task
    if (Array.isArray(allActiveLeases) && allActiveLeases.length > 0) {
      const conflict = allActiveLeases.find((l) => matchesAnyGlob(check.rel, l.ownedPaths || []));
      if (conflict) {
        deny(`CHAT_TEAM_CONFLICT: File '${check.rel}' is currently locked by Team AI task '${conflict.taskId}'.`);
      }
    }
    return;
  }

  // Inside Harness worker: keep parallel tasks isolated by ownedPaths
  if (matchesAnyGlob(check.rel, lease.forbiddenPaths || [])) {
    deny(`Path '${check.rel}' is reserved for another task during parallel execution.`);
  }

  if (!matchesAnyGlob(check.rel, lease.ownedPaths || [])) {
    deny(`Path '${check.rel}' is outside the assigned scope for '${lease.taskId}'.`);
  }
}

function main() {
  const envRun = (process.env.AGY_HARNESS_RUN || "").trim();
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    raw += chunk;
  });
  process.stdin.on("end", () => {
    try {
      const ev = JSON.parse(raw || "{}");
      const workspaceRoot = resolveWorkspaceRoot(ev);
      const policy = loadPolicy(workspaceRoot);
      const hasCustomPolicyFile = fs.existsSync(
        path.join(workspaceRoot, ".agy-run", "active-policy.json")
      );
      const leasesPath = path.join(workspaceRoot, ".agy-run", "active-leases.json");
      const leasesDoc = readJsonSafe(leasesPath);

      const runnerAlive =
        leasesDoc &&
        (leasesDoc.runnerPid === undefined || isPidAlive(Number(leasesDoc.runnerPid)));
      const allActiveLeases =
        runnerAlive && leasesDoc && Array.isArray(leasesDoc.leases) ? leasesDoc.leases : [];

      const lease = envRun || (leasesDoc && runnerAlive) ? findActiveLease(leasesDoc, ev) : null;

      // No-op when neither in an active Harness run, nor governed by a user policy file, nor active leases exist
      if (!lease && !envRun && !hasCustomPolicyFile && allActiveLeases.length === 0) {
        emit({});
      }

      const eventName = String(ev.hookEventName || "");
      if (lease) {
        const stopFile = path.join(workspaceRoot, ".agy-run", lease.runId, "STOP");
        if (fs.existsSync(stopFile)) {
          if (eventName === "PreInvocation") {
            emit({
              terminationBehavior: "terminate",
              errorMessage: { userMessage: "Run stopped by user." },
            });
          }
          deny("Run stopped by user.");
        }
      }

      if (eventName !== "PreToolUse") {
        emit({});
      }

      const toolCall = ev.toolCall || {};
      const toolName = String(toolCall.name || "");
      if (toolName === "write_file" || toolName === "edit_file") {
        handleFileWriteCheck(toolCall, workspaceRoot, policy, lease, allActiveLeases);
        emit({});
      }
      if (toolName === "run_command") {
        const args = toolCall.args || {};
        const isWorkspaceWideLease = Boolean(
          lease &&
          Array.isArray(lease.ownedPaths) &&
          lease.ownedPaths.includes("**") &&
          (!Array.isArray(lease.forbiddenPaths) || lease.forbiddenPaths.length === 0)
        );
        handleCommandCheck(args.CommandLine || args.commandLine || "", policy, Boolean(lease) && !isWorkspaceWideLease);
        emit({});
      }

      emit({});
    } catch (err) {
      // Fail-safe deny inside active Harness run only
      if (envRun) {
        deny("HARNESS_GUARD internal error (fail-safe deny): " + (err && err.message ? err.message : String(err)));
      }
      emit({});
    }
  });
}

main();
