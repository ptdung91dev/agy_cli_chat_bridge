"use strict";

const fs = require("node:fs");
const os = require("node:os");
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
  /(?:^|[\s;|&(`])(?:set-content|add-content|clear-content|out-file|new-item|remove-item|rename-item|copy-item|move-item|tee-object|rm\s+-rf|del\s+\/)\b|(?:^|[;|&(`\r\n]\s*)(?:sc|ac|ni|ri|rm|del|erase|cp|mv|ren|rd|rmdir|md|mkdir|clc|rni|tee)\s+|\b(?:invoke-webrequest|iwr|invoke-restmethod|irm)\b[^\r\n;|&]*\s+-outf(?:i(?:l(?:e)?)?)?(?:\s|:|=)|\bcurl(?:\.exe)?\b[^\r\n;|&]*\s+(?:--output(?:\s|=)|-o(?!\s|$)\S+|-o(?:\s|=))|\bwget(?:\.exe)?\b[^\r\n;|&]*\s+(?:--output-document(?:\s|=)|-O(?!\s|$)\S+|-O(?:\s|=))|\[(?:system\.)?io\.file\]::(?:write|append|delete|move|copy|create)|\bgit\s+(?:checkout\s+--|restore\b|reset\s+--hard|clean\s+-[a-z]*f|apply\b|rm\b|mv\b|stash\s+(?:pop|drop|apply)\b)|(?<![=-])>{1,2}\s*(?!\$null(?=$|[\s;|&)>])|\/dev\/null(?=$|[\s;|&)>])|nul(?=$|[\s;|&)>]))[^\s&|>]+/i;
const INLINE_NODE_WRITE_REGEX =
  /(?:\b(?:writeFile|writeFileSync|appendFile|appendFileSync|unlink|unlinkSync|rmSync|rmdir|rmdirSync|rename|renameSync|copyFile|copyFileSync|cpSync|mkdir|mkdirSync|truncate|truncateSync|chmod|chmodSync|symlink|symlinkSync|createWriteStream|writeSync|openSync)\b|(?:\b(?:fs\.promises|fs|fsp)|require\s*\(\s*['"](?:node:)?fs(?:\/promises)?['"]\s*\)(?:\.promises)?)\.(?:rm|cp|write)\s*\()/i;
const INLINE_PYTHON_WRITE_REGEX =
  /\b(?:open\s*\([^)]*['"][wax+]|os\.(?:remove|unlink|rename|replace|makedirs|mkdir|rmdir)|shutil\.(?:rmtree|move|copy\w*)|\.write_(?:text|bytes)\s*\()/i;
const NESTED_SHELL_WRAPPER_REGEX =
  /(?:^|[\s;|&(])(?:(?:powershell|pwsh)(?:\.exe)?\b[^\r\n;|&]*\s+(?:-c|-command)\b|cmd(?:\.exe)?\b[^\r\n;|&]*\s+\/[ck]\b|(?:bash|sh)(?:\.exe)?\b[^\r\n;|&]*\s+-c\b)/i;
const ENCODED_SHELL_REGEX =
  /(?:^|[\s;|&(])(?:powershell|pwsh)(?:\.exe)?(?:\s+[^\r\n;|&]*?)?\s+-(?:e|ec|enc|encodedcommand)\b/i;
const DYNAMIC_EVAL_SHELL_REGEX =
  /(?:^|[;|&(`"'\r\n]\s*)(?:invoke-expression|iex)\b/i;
const SECRET_PATH_REGEX =
  /(^|[\\/])(\.env(\.|$)|id_rsa|id_ed25519|credentials\.json|.*\.(?:pem|pfx|p12)$)/i;
const SECRET_CMD_REGEX =
  /(^|[\s'"\\/>;=])(\.env(?:\.[a-z0-9_-]+)?|id_rsa|id_ed25519|credentials\.json|[^\s'"\\/>;]+\.(?:pem|pfx|p12))(?=$|[\s'"`;|&)])/i;
const CONTROL_PLANE_PATH_REGEX = /(^|[\\/])(?:\.agy-run|\.git)(?:[\\/]|$)/i;
const CONTROL_PLANE_CMD_REGEX = /(^|[\s'"\\/>;=])(?:\.agy-run|\.git)(?:[\\/]|$|\s|['"`;|&)])/i;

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

function resolveExistingRealpath(p) {
  let current = path.resolve(p);
  const tail = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    tail.unshift(path.basename(current));
    current = parent;
  }
  try {
    const real = fs.realpathSync(current);
    return tail.length > 0 ? path.join(real, ...tail) : real;
  } catch {
    return path.resolve(p);
  }
}

function isInsideWorkspace(workspaceRoot, targetPath, baseCwd) {
  const resolvedRoot = path.resolve(workspaceRoot);
  const resolvedTarget = path.resolve(baseCwd || workspaceRoot, targetPath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel === "") return { inside: true, rel: "", realRel: "" };
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return { inside: false, rel };
  }
  const realRoot = resolveExistingRealpath(resolvedRoot);
  const realTarget = resolveExistingRealpath(resolvedTarget);
  const realRel = path.relative(realRoot, realTarget);
  if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
    return { inside: false, rel };
  }
  return { inside: true, rel: normalizePosix(rel), realRel: normalizePosix(realRel) };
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
  const cwd = ev && typeof ev.cwd === "string" && ev.cwd.trim() ? path.resolve(ev.cwd.trim()) : "";
  const wsPath =
    ev &&
    Array.isArray(ev.workspacePaths) &&
    ev.workspacePaths.length > 0 &&
    String(ev.workspacePaths[0] || "").trim()
      ? path.resolve(String(ev.workspacePaths[0]).trim())
      : "";
  const hasRunDir = (dir) => {
    try {
      return Boolean(dir && fs.existsSync(path.join(dir, ".agy-run")));
    } catch {
      return false;
    }
  };
  const isSubPath = (parent, child) => {
    const rel = path.relative(parent, child);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  };

  if (cwd) {
    if (hasRunDir(cwd)) return cwd;
    if (wsPath && isSubPath(wsPath, cwd) && hasRunDir(wsPath)) return wsPath;

    const home = path.resolve(os.homedir());
    const tmp = path.resolve(os.tmpdir());
    let cur = cwd;
    for (let depth = 0; depth < 6; depth++) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      if (parent === home || parent === tmp) break;
      if (wsPath && isSubPath(wsPath, cwd) && !isSubPath(wsPath, parent)) break;
      if (hasRunDir(parent)) return parent;
      cur = parent;
    }
    return cwd;
  }
  if (wsPath) return wsPath;
  return process.cwd();
}

function isLeaseUnexpired(lease, now) {
  return !(
    lease &&
    typeof lease.expiresAt === "number" &&
    Number.isFinite(lease.expiresAt) &&
    lease.expiresAt <= now
  );
}

function isLeaseRunnerAlive(lease, leasesDoc) {
  const pid =
    lease && lease.runnerPid !== undefined
      ? lease.runnerPid
      : leasesDoc && leasesDoc.runnerPid;
  if (pid === undefined || pid === null) return true;
  return isPidAlive(Number(pid));
}

function findActiveLease(leasesDoc, ev) {
  const now = Date.now();
  const rawLeases = leasesDoc && Array.isArray(leasesDoc.leases) ? leasesDoc.leases : [];
  const activeLeases = rawLeases.filter(
    (l) => isLeaseUnexpired(l, now) && isLeaseRunnerAlive(l, leasesDoc)
  );
  const envRun = (process.env.AGY_HARNESS_RUN || "").trim();
  const envTask = (process.env.AGY_HARNESS_TASK || "").trim();
  const convId = String(ev.conversationId || "").trim();
  const rootConvId = String(ev.rootConversationId || "").trim();

  if (envRun) {
    const byEnv = activeLeases.find(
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
      activeLeases.find(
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

function isInlineNodeWrite(cmd) {
  const nodeWrite =
    /(?:^|[\s;|&(])node(?:\.exe)?(?:\s+[^\r\n;|&]*?)?\s+(?:-[ep]|--eval|--print)\b/i.test(cmd) &&
    INLINE_NODE_WRITE_REGEX.test(cmd);
  const pythonWrite =
    /(?:^|[\s;|&(])python(?:\d+(?:\.\d+)*)?(?:\.exe)?(?:\s+[^\r\n;|&]*?)?\s+-c\b/i.test(cmd) &&
    INLINE_PYTHON_WRITE_REGEX.test(cmd);
  return nodeWrite || pythonWrite;
}

const NESTED_SHELL_WRITE_REGEX =
  /(?:^|[\s;|&('"`:])(?:set-content|add-content|clear-content|out-file|new-item|remove-item|rename-item|copy-item|move-item|tee-object|rm\s+-rf|del\s+\/)\b|(?:^|[\s;|&('"`:])(?:sc|ac|ni|ri|rm|del|erase|cp|mv|ren|rd|rmdir|md|mkdir|clc|rni|tee)\s+|\b(?:invoke-webrequest|iwr|invoke-restmethod|irm)\b[^\r\n;|&]*\s+-outf(?:i(?:l(?:e)?)?)?(?:\s|:|=)|\bcurl(?:\.exe)?\b[^\r\n;|&]*\s+(?:--output(?:\s|=)|-o(?!\s|$)\S+|-o(?:\s|=))|\bwget(?:\.exe)?\b[^\r\n;|&]*\s+(?:--output-document(?:\s|=)|-O(?!\s|$)\S+|-O(?:\s|=))|\[(?:system\.)?io\.file\]::(?:write|append|delete|move|copy|create)|\bgit\s+(?:checkout\s+--|restore\b|reset\s+--hard|clean\s+-[a-z]*f|apply\b|rm\b|mv\b|stash\s+(?:pop|drop|apply)\b)|(?<![=-])>{1,2}\s*(?!\$null(?=$|[\s;|&)>"'])|\/dev\/null(?=$|[\s;|&)>"'])|nul(?=$|[\s;|&)>"']))[^\s&|>"']+/i;

function isNestedShellWrite(cmd) {
  if (ENCODED_SHELL_REGEX.test(cmd)) return true;
  if (!NESTED_SHELL_WRAPPER_REGEX.test(cmd)) return false;
  return (
    SHELL_WRITE_REGEX.test(cmd) ||
    NESTED_SHELL_WRITE_REGEX.test(cmd) ||
    INLINE_NODE_WRITE_REGEX.test(cmd) ||
    INLINE_PYTHON_WRITE_REGEX.test(cmd)
  );
}

function isCommandAllowedByLease(cmd, lease) {
  if (!lease || !Array.isArray(lease.allowedCommandPrefixes) || lease.allowedCommandPrefixes.length === 0) {
    return false;
  }
  const raw = String(cmd || "").trim();
  const normalized = raw.toLowerCase();
  if (!normalized) return false;
  return lease.allowedCommandPrefixes.some((rawPrefix) => {
    const prefix = String(rawPrefix || "").trim().toLowerCase();
    if (!prefix) return false;
    if (normalized === prefix) return true;
    if (normalized.startsWith(prefix + " ")) {
      const rest = raw.slice(prefix.length);
      if (/[\r\n`]|\$\(/.test(rest)) return false;
      return !/[;|&>]/.test(stripQuotedStrings(rest));
    }
    return false;
  });
}

function expandHomeToken(candidate) {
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

const EXTERNAL_ENV_EXPR_REGEX =
  /\b(?:process\.env\.(?:USERPROFILE|HOME|APPDATA|LOCALAPPDATA|TEMP|TMP)|process\.env\[['"](?:USERPROFILE|HOME|APPDATA|LOCALAPPDATA|TEMP|TMP)['"]\]|(?:os\.)?homedir\s*\(\s*\)|(?:os\.)?tmpdir\s*\(\s*\)|os\.path\.expanduser\s*\()/i;

function hasOutsideWorkspacePathToken(cmd, workspaceRoot, baseCwd) {
  // Fast check for dynamic home/temp expressions in inline scripts (node -e / python -c)
  const exprMatch = cmd.match(EXTERNAL_ENV_EXPR_REGEX);
  if (exprMatch) {
    return exprMatch[0];
  }
  // Match quoted or unquoted path-like tokens that either traverse upward (../, ..\),
  // use a home/temp shorthand (~, $HOME, ${HOME}, $env:*, %*%),
  // use a Windows drive path (C:\...), or use a UNC path (\\server\share).
  // Skip URLs (e.g. https://...) explicitly.
  const tokenRegex = /"([^"]+)"|'([^']+)'|([^\s;|&<>(),]+)/g;
  let match;
  while ((match = tokenRegex.exec(cmd)) !== null) {
    const raw = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (!raw || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) continue;
    const candidates = [raw];
    // Also inspect embedded path literals inside inline node/powershell code (e.g. writeFileSync('../x.txt'))
    const innerPathRegex = /(?:\.\.[\\/][^\s'"`(),;]+|~[\\/][^\s'"`(),;]+|\$\{HOME\}(?:[\\/][^\s'"`(),;]+)?|\$HOME(?:[\\/][^\s'"`(),;]+)?|\$env:(?:USERPROFILE|HOME|APPDATA|LOCALAPPDATA|TEMP|TMP)(?:[\\/][^\s'"`(),;]+)?|%(?:USERPROFILE|HOME|APPDATA|LOCALAPPDATA|TEMP|TMP)%(?:[\\/][^\s'"`(),;]+)?|[a-zA-Z]:[\\/][^\s'"`(),;]+|\\\\[^\s'"`(),;]+)/gi;
    let inner;
    while ((inner = innerPathRegex.exec(raw)) !== null) {
      candidates.push(inner[0]);
    }
    for (const candidate of candidates) {
      const expandedHome = expandHomeToken(candidate);
      if (expandedHome !== null) {
        if (!isInsideWorkspace(workspaceRoot, expandedHome).inside) {
          return candidate;
        }
        continue;
      }
      const looksExternal =
        /(^|[\\/])\.\.(?:[\\/]|$)/.test(candidate) ||
        /^[a-zA-Z]:[\\/]/.test(candidate) ||
        /^\\\\/.test(candidate) ||
        (process.platform !== "win32" && candidate.startsWith("/"));
      if (!looksExternal) continue;
      if (!isInsideWorkspace(workspaceRoot, candidate, baseCwd).inside) {
        return candidate;
      }
    }
  }
  return null;
}

function handleCommandCheck(commandLine, policy, inHarnessLease, workspaceRoot, lease, baseCwd) {
  const cmd = String(commandLine || "").trim();
  if (!cmd) return;
  const unquoted = stripQuotedStrings(cmd);
  const nestedWrite = isNestedShellWrite(cmd);
  const hasWriteOp = SHELL_WRITE_REGEX.test(unquoted) || isInlineNodeWrite(cmd) || nestedWrite;

  // Always block encoded PowerShell and dynamic Invoke-Expression/iex regardless of DB mode or lease scope
  if (ENCODED_SHELL_REGEX.test(cmd)) {
    deny("Safety rule: Encoded PowerShell commands are blocked because they cannot be audited.");
  }
  if (DYNAMIC_EVAL_SHELL_REGEX.test(cmd)) {
    deny("Safety rule: Dynamic PowerShell execution (Invoke-Expression/iex) is blocked because it cannot be audited.");
  }

  // Enforce DB Read-only / Allow Edit across raw SQL and ORMs (Prisma generate/validate/format are allowed!)
  if (policy.dbAccessMode !== "readwrite") {
    if (ORM_MUTATING_REGEX.test(cmd)) {
      deny("Safety rule (DB Read-only): Database/ORM mutation command blocked. Switch DB mode to 'Allow Edit' in Settings if intended.");
    }
    if (SQL_MUTATING_REGEX.test(cmd)) {
      deny("Safety rule (DB Read-only): SQL write/DDL query blocked. Switch DB mode to 'Allow Edit' in Settings if intended.");
    }
  }

  // Always protect secret files and outside-workspace targets for mutating shell/node commands,
  // even when running under a solo workspace-wide lease.
  if (hasWriteOp) {
    if (SECRET_CMD_REGEX.test(cmd)) {
      deny("Protected secret/environment file cannot be modified via shell or inline script.");
    }
    if (lease && CONTROL_PLANE_CMD_REGEX.test(cmd)) {
      deny("HARNESS_GUARD: Harness control-plane files (.agy-run/ and .git/) cannot be modified via shell.");
    }
    if ((!policy.allowOutsideWorkspaceFiles || lease) && workspaceRoot) {
      const externalTarget = hasOutsideWorkspacePathToken(cmd, workspaceRoot, baseCwd);
      if (externalTarget) {
        deny(
          lease
            ? `HARNESS_GUARD: Modifying files outside the workspace ('${externalTarget}') is not allowed inside Harness task '${lease.taskId}'.`
            : `Safety rule: Modifying files outside the workspace ('${externalTarget}') is disabled in Settings.`
        );
      }
    }
  }

  // Enforce workspace file write policy when workspace writes are disabled
  if (!policy.allowWorkspaceFiles && hasWriteOp) {
    deny("Safety rule: File modifications inside the workspace are currently disabled in Settings.");
  }

  if (inHarnessLease && !isCommandAllowedByLease(cmd, lease)) {
    if (lease && lease._synthetic && hasWriteOp) {
      deny(`HARNESS_GUARD: Shell write/delete operations are blocked during read-only stage '${lease.taskId}'.`);
    }
    if (SHELL_WRITE_REGEX.test(unquoted) || nestedWrite) {
      deny("HARNESS_GUARD: Shell write/delete operations are blocked inside Harness tasks. Use write_file/edit_file inside your assigned files.");
    }
    if (isInlineNodeWrite(cmd)) {
      deny("HARNESS_GUARD: File-mutating node -e scripts are blocked inside Harness tasks. Use write_file/edit_file inside your assigned files.");
    }
  }

  // Note: Safe verification commands, PowerShell variables ($t=$LASTEXITCODE), Write-Host,
  // conditionals (`if (...) { exit ... }`), read-only `node -e` with `>`/`<div>`/regex inside quotes,
  // and `;` chains are intentionally ALLOWED.
}

function handleFileWriteCheck(toolCall, workspaceRoot, policy, lease, allActiveLeases, isWorkspaceWideLease, baseCwd) {
  const args = (toolCall && toolCall.args) || {};
  const rawPath = String(
    args.Path || args.path || args.filePath || args.file_path || args.TargetFile || args.target_file || ""
  ).trim();
  if (!rawPath) {
    deny("Missing target path for file write tool.");
  }

  const check = isInsideWorkspace(workspaceRoot, rawPath, baseCwd);

  if (
    SECRET_PATH_REGEX.test(check.inside ? check.rel : rawPath) ||
    (check.inside && check.realRel && SECRET_PATH_REGEX.test(check.realRel))
  ) {
    deny(`Protected secret/environment file '${rawPath}' cannot be modified.`);
  }

  if (
    lease &&
    check.inside &&
    (CONTROL_PLANE_PATH_REGEX.test(check.rel) ||
      (check.realRel && CONTROL_PLANE_PATH_REGEX.test(check.realRel)))
  ) {
    deny(`HARNESS_GUARD: Harness control-plane path '${check.rel}' (.agy-run/ or .git/) cannot be modified.`);
  }

  if (!check.inside) {
    if (lease) {
      if (lease._synthetic) {
        deny(`HARNESS_GUARD: File writes outside workspace ('${rawPath}') are blocked during read-only stage '${lease.taskId}'.`);
      }
      deny(`Path '${rawPath}' is outside the assigned workspace scope for '${lease.taskId}'.`);
    }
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
      const conflict = allActiveLeases.find(
        (l) =>
          matchesAnyGlob(check.rel, l.ownedPaths || []) ||
          (check.realRel && matchesAnyGlob(check.realRel, l.ownedPaths || []))
      );
      if (conflict) {
        deny(`CHAT_TEAM_CONFLICT: File '${check.rel}' is currently locked by Team AI task '${conflict.taskId}'.`);
      }
    }
    return;
  }

  // Inside Harness worker: keep parallel tasks isolated by ownedPaths (including symlink real targets)
  if (
    matchesAnyGlob(check.rel, lease.forbiddenPaths || []) ||
    (check.realRel && matchesAnyGlob(check.realRel, lease.forbiddenPaths || []))
  ) {
    deny(`Path '${check.rel}' is reserved for another task during parallel execution.`);
  }

  if (
    !matchesAnyGlob(check.rel, lease.ownedPaths || []) ||
    (check.realRel && !matchesAnyGlob(check.realRel, lease.ownedPaths || []))
  ) {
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

      const now = Date.now();
      const allActiveLeases =
        leasesDoc && Array.isArray(leasesDoc.leases)
          ? leasesDoc.leases.filter(
              (l) => isLeaseUnexpired(l, now) && isLeaseRunnerAlive(l, leasesDoc)
            )
          : [];

      const lease = envRun || leasesDoc ? findActiveLease(leasesDoc, ev) : null;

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
      const isWorkspaceWideLease = Boolean(
        lease &&
        Array.isArray(lease.ownedPaths) &&
        lease.ownedPaths.includes("**") &&
        (!Array.isArray(lease.forbiddenPaths) || lease.forbiddenPaths.length === 0)
      );
      if (toolName === "write_file" || toolName === "edit_file") {
        const baseCwd =
          ev && typeof ev.cwd === "string" && ev.cwd.trim() ? ev.cwd.trim() : workspaceRoot;
        handleFileWriteCheck(toolCall, workspaceRoot, policy, lease, allActiveLeases, isWorkspaceWideLease, baseCwd);
        emit({});
      }
      if (toolName === "run_command") {
        const args = toolCall.args || {};
        const baseCwd =
          ev && typeof ev.cwd === "string" && ev.cwd.trim() ? ev.cwd.trim() : workspaceRoot;
        handleCommandCheck(
          args.CommandLine || args.commandLine || args.command || "",
          policy,
          Boolean(lease) && !isWorkspaceWideLease,
          workspaceRoot,
          lease,
          baseCwd
        );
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
