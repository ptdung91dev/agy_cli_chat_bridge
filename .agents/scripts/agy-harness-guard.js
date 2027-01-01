"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DEFAULT_POLICY = {
  allowWorkspaceFiles: true,
  allowOutsideWorkspaceFiles: false,
  allowFileEdit: true,
  allowFileDelete: false,
  dbAccessMode: "readonly",
  turboNoQuestion: false,
};

// Mutating ORM commands (Prisma push/migrate/execute/seed, Drizzle, TypeORM, Sequelize, etc.)
// Explicitly does NOT match non-mutating commands like `prisma generate`, `prisma validate`, `prisma format`, `prisma migrate status`.
const ORM_MUTATING_REGEX =
  /\b(?:prisma\s+(?:db\s+(?:push|execute|seed)|migrate\s+(?:dev|deploy|reset|resolve))|drizzle-kit\s+(?:push|drop|migrate)|typeorm\s+(?:migration:run|migration:revert|schema:sync|schema:drop)|sequelize(?:-cli)?\s+(?:db:migrate|db:seed|db:drop)|knex\s+(?:migrate:latest|migrate:rollback|seed:run)|alembic\s+(?:upgrade|downgrade)|dotnet\s+ef\s+database\s+(?:update|drop)|manage\.py\s+migrate)\b/i;

// Raw SQL data / schema mutations
const SQL_MUTATING_REGEX =
  /\b(?:delete\s+from|insert\s+into|update\s+(?!set\b)\S+\s+set|drop\s+(?:table|database|schema|index|view)|truncate\s+(?:table\s+)?\S+|alter\s+(?:table|database|schema)|create\s+(?:table|database|schema|index))\b/i;

// Action-classified shell/inline mutation patterns (EDIT vs DELETE; READ is always allowed)
const SHELL_DELETE_REGEX =
  /(?:^|[\s;|&(`{])(?:remove-item|rename-item|move-item|rm\s+-rf|del\s+\/)\b|(?:^|[;|&(`{\r\n]\s*)(?:ri|rm|del|erase|mv|ren|rd|rmdir|rni)\s+|\[(?:system\.)?io\.file\]::(?:delete|move)|\bgit\s+(?:checkout\s+--|restore\b|reset\s+--hard|clean\s+-[a-z]*f|rm\b|mv\b|stash\s+drop\b)/i;
const SHELL_EDIT_REGEX =
  /(?:^|[\s;|&(`{])(?:set-content|add-content|clear-content|out-file|new-item|copy-item|tee-object)\b|(?:^|[;|&(`{\r\n]\s*)(?:sc|ac|ni|cp|md|mkdir|clc|tee)\s+|\b(?:invoke-webrequest|iwr|invoke-restmethod|irm)\b[^\r\n;|&]*\s+-outf(?:i(?:l(?:e)?)?)?(?:\s|:|=)|\bcurl(?:\.exe)?\b[^\r\n;|&]*\s+(?:--output(?:\s|=)|-o(?!\s|$)\S+|-o(?:\s|=))|\bwget(?:\.exe)?\b[^\r\n;|&]*\s+(?:--output-document(?:\s|=)|-O(?!\s|$)\S+|-O(?:\s|=))|\[(?:system\.)?io\.file\]::(?:write|append|copy|create)|\bgit\s+(?:apply\b|stash\s+(?:pop|apply)\b)|(?<![=-])>{1,2}\s*(?!\$null(?=$|[\s;|&)>])|\/dev\/null(?=$|[\s;|&)>])|nul(?=$|[\s;|&)>]))[^\s&|>]+/i;

const INLINE_NODE_DELETE_REGEX =
  /(?:\b(?:unlink|unlinkSync|rmSync|rmdir|rmdirSync|rename|renameSync)\b|(?:\b(?:fs\.promises|fs|fsp)|require\s*\(\s*['"](?:node:)?fs(?:\/promises)?['"]\s*\)(?:\.promises)?)\.rm\s*\()/i;
const INLINE_NODE_EDIT_REGEX =
  /(?:\b(?:writeFile|writeFileSync|appendFile|appendFileSync|copyFile|copyFileSync|cpSync|mkdir|mkdirSync|truncate|truncateSync|chmod|chmodSync|symlink|symlinkSync|createWriteStream|writeSync|openSync)\b|(?:\b(?:fs\.promises|fs|fsp)|require\s*\(\s*['"](?:node:)?fs(?:\/promises)?['"]\s*\)(?:\.promises)?)\.(?:cp|write)\s*\()/i;

const INLINE_PYTHON_DELETE_REGEX =
  /\b(?:os\.(?:remove|unlink|rename|replace|rmdir)|shutil\.(?:rmtree|move))\b/i;
const INLINE_PYTHON_EDIT_REGEX =
  /\b(?:open\s*\([^)]*['"][wax+]|os\.makedirs|os\.mkdir|shutil\.copy\w*|\.write_(?:text|bytes)\s*\()/i;

const NESTED_SHELL_DELETE_REGEX =
  /(?:^|[\s;|&('"`:])(?:remove-item|rename-item|move-item|rm\s+-rf|del\s+\/)\b|(?:^|[\s;|&('"`:])(?:ri|rm|del|erase|mv|ren|rd|rmdir|rni)\s+|\[(?:system\.)?io\.file\]::(?:delete|move)|\bgit\s+(?:checkout\s+--|restore\b|reset\s+--hard|clean\s+-[a-z]*f|rm\b|mv\b|stash\s+drop\b)/i;
const NESTED_SHELL_EDIT_REGEX =
  /(?:^|[\s;|&('"`:])(?:set-content|add-content|clear-content|out-file|new-item|copy-item|tee-object)\b|(?:^|[\s;|&('"`:])(?:sc|ac|ni|cp|md|mkdir|clc|tee)\s+|\b(?:invoke-webrequest|iwr|invoke-restmethod|irm)\b[^\r\n;|&]*\s+-outf(?:i(?:l(?:e)?)?)?(?:\s|:|=)|\bcurl(?:\.exe)?\b[^\r\n;|&]*\s+(?:--output(?:\s|=)|-o(?!\s|$)\S+|-o(?:\s|=))|\bwget(?:\.exe)?\b[^\r\n;|&]*\s+(?:--output-document(?:\s|=)|-O(?!\s|$)\S+|-O(?:\s|=))|\[(?:system\.)?io\.file\]::(?:write|append|copy|create)|\bgit\s+(?:apply\b|stash\s+(?:pop|apply)\b)|(?<![=-])>{1,2}\s*(?!\$null(?=$|[\s;|&)>"'])|\/dev\/null(?=$|[\s;|&)>"'])|nul(?=$|[\s;|&)>"']))[^\s&|>"']+/i;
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
    allowFileEdit:
      typeof raw.allowFileEdit === "boolean"
        ? raw.allowFileEdit
        : DEFAULT_POLICY.allowFileEdit,
    allowFileDelete:
      typeof raw.allowFileDelete === "boolean"
        ? raw.allowFileDelete
        : DEFAULT_POLICY.allowFileDelete,
    dbAccessMode: raw.dbAccessMode === "readwrite" ? "readwrite" : "readonly",
    turboNoQuestion:
      typeof raw.turboNoQuestion === "boolean"
        ? raw.turboNoQuestion
        : DEFAULT_POLICY.turboNoQuestion,
  };
}

function resolveEffectivePolicy(policy) {
  const turbo = policy && policy.turboNoQuestion === true;
  const workspaceScope = turbo ? true : policy.allowWorkspaceFiles !== false;
  const outsideScope = turbo ? true : policy.allowOutsideWorkspaceFiles === true;
  const allowEdit = policy.allowFileEdit !== false;
  const allowDelete = policy.allowFileDelete === true;
  return {
    read: true,
    workspaceScope,
    outsideScope,
    allowEdit,
    allowDelete,
    workspaceEdit: workspaceScope && allowEdit,
    workspaceDelete: workspaceScope && allowDelete,
    outsideEdit: outsideScope && allowEdit,
    outsideDelete: outsideScope && allowDelete,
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

function classifyCommandOps(cmd) {
  const unquoted = stripQuotedStrings(cmd);
  const nodePrefix =
    /(?:^|[\s;|&(])node(?:\.exe)?(?:\s+[^\r\n;|&]*?)?\s+(?:-[ep]|--eval|--print)\b/i.test(cmd);
  const pyPrefix =
    /(?:^|[\s;|&(])python(?:\d+(?:\.\d+)*)?(?:\.exe)?(?:\s+[^\r\n;|&]*?)?\s+-c\b/i.test(cmd);
  const hasNestedWrapper = NESTED_SHELL_WRAPPER_REGEX.test(cmd);

  const inlineEdit =
    (nodePrefix && INLINE_NODE_EDIT_REGEX.test(cmd)) ||
    (pyPrefix && INLINE_PYTHON_EDIT_REGEX.test(cmd));
  const inlineDelete =
    (nodePrefix && INLINE_NODE_DELETE_REGEX.test(cmd)) ||
    (pyPrefix && INLINE_PYTHON_DELETE_REGEX.test(cmd));

  const nestedEdit =
    ENCODED_SHELL_REGEX.test(cmd) ||
    (hasNestedWrapper &&
      (SHELL_EDIT_REGEX.test(cmd) ||
        NESTED_SHELL_EDIT_REGEX.test(cmd) ||
        INLINE_NODE_EDIT_REGEX.test(cmd) ||
        INLINE_PYTHON_EDIT_REGEX.test(cmd)));
  const nestedDelete =
    hasNestedWrapper &&
    (SHELL_DELETE_REGEX.test(cmd) ||
      NESTED_SHELL_DELETE_REGEX.test(cmd) ||
      INLINE_NODE_DELETE_REGEX.test(cmd) ||
      INLINE_PYTHON_DELETE_REGEX.test(cmd));

  const shellEdit = SHELL_EDIT_REGEX.test(unquoted);
  const shellDelete = SHELL_DELETE_REGEX.test(unquoted);

  const hasEditOp = shellEdit || inlineEdit || nestedEdit;
  const hasDeleteOp = shellDelete || inlineDelete || nestedDelete;

  return {
    unquoted,
    shellEdit,
    shellDelete,
    inlineEdit,
    inlineDelete,
    nestedEdit,
    nestedDelete,
    hasEditOp,
    hasDeleteOp,
    hasAnyMutatingOp: hasEditOp || hasDeleteOp,
  };
}

const DIR_CHANGE_CMD_REGEX =
  /(?:^|[\s;|&(`{])(?:cd|sl|set-location|push-location|pushd|pop-location|popd|chdir)\b/i;

const UNQUOTED_FILE_REDIRECT_REGEX =
  /(?<![=-])>{1,2}\s*(?!\$null(?=$|[\s;|&)>])|\/dev\/null(?=$|[\s;|&)>])|nul(?=$|[\s;|&)>]))[^\s&|>]+/i;

const DIR_CHANGE_CMD_REGEX =
  /(?:^|[\s;|&(`{])(?:cd|sl|set-location|push-location|pushd|pop-location|popd|chdir)\b/i;

const UNQUOTED_FILE_REDIRECT_REGEX =
  /(?<![=-])>{1,2}\s*(?!\$null(?=$|[\s;|&)>])|\/dev\/null(?=$|[\s;|&)>])|nul(?=$|[\s;|&)>]))[^\s&|>]+/i;

/**
 * Split top-level command segments on `;` and `&&` while respecting PowerShell single quotes
 * (`'...'`, including escaped `''`), double quotes (`"..."`, including backtick and backslash escapes),
 * here-strings (`@'\n...\n'@`, `@"\n...\n"@`), `{}` brace depth, and `()` paren depth.
 */
function splitTopLevelCommandSegments(cmd) {
  const segments = [];
  let cur = "";
  let inS = false;
  let inD = false;
  let braceDepth = 0;
  let parenDepth = 0;
  let i = 0;

  while (i < cmd.length) {
    // PowerShell here-strings at line boundary when outside quotes
    if (!inS && !inD && cmd[i] === "@" && (cmd[i + 1] === "'" || cmd[i + 1] === '"')) {
      const q = cmd[i + 1];
      const nlAfter = cmd.slice(i + 2).match(/^\r?\n/);
      if (nlAfter) {
        const startBody = i + 2 + nlAfter[0].length;
        const endRe = new RegExp(`\\r?\\n${q}@`);
        const endMatch = endRe.exec(cmd.slice(startBody));
        if (endMatch) {
          const endPos = startBody + endMatch.index + endMatch[0].length;
          cur += cmd.slice(i, endPos);
          i = endPos;
          continue;
        }
      }
    }

    const ch = cmd[i];
    if (ch === "'" && !inD) {
      if (inS && cmd[i + 1] === "'") {
        cur += "''";
        i += 2;
        continue;
      }
      inS = !inS;
      cur += ch;
      i++;
      continue;
    }
    if (ch === '"' && !inS) {
      if (inD) {
        let bs = 0;
        for (let j = i - 1; j >= 0 && cmd[j] === "\\"; j--) bs++;
        if (bs % 2 === 1 || cmd[i - 1] === "`") {
          cur += ch;
          i++;
          continue;
        }
      }
      inD = !inD;
      cur += ch;
      i++;
      continue;
    }

    if (!inS && !inD) {
      if (ch === "`" && i + 1 < cmd.length) {
        cur += ch + cmd[i + 1];
        i += 2;
        continue;
      }
      if (ch === "{") {
        braceDepth++;
      } else if (ch === "}" && braceDepth > 0) {
        braceDepth--;
      } else if (ch === "(") {
        parenDepth++;
      } else if (ch === ")" && parenDepth > 0) {
        parenDepth--;
      } else if (braceDepth === 0 && parenDepth === 0) {
        if (ch === ";") {
          if (cur.trim()) segments.push(cur.trim());
          cur = "";
          i++;
          continue;
        }
        if (ch === "&" && cmd[i + 1] === "&") {
          if (cur.trim()) segments.push(cur.trim());
          cur = "";
          i += 2;
          continue;
        }
      }
    }

    cur += ch;
    i++;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

/**
 * Split literal top-level command segments (`;`, `&&`) outside quotes/braces/parens and extract
 * explicit literal file paths for Harness delete commands (`Remove-Item`, `ri`, `rm`, `del`, `erase`, `git rm`).
 * Allows accompanying non-mutating read/test segments (e.g. `node --test`, `Write-Host`, `foreach`)
 * while strictly blocking directory changes (`cd`/`Set-Location`/`Push-Location`) and enforcing
 * literal paths without variables, wildcards, recursive flags, pipes, redirections, or subexpressions
 * on every delete segment so delete scope is 100% auditable against `lease.ownedPaths`.
 */
function validateHarnessLiteralDeleteCommand(cmd, workspaceRoot, baseCwd, lease, effectiveOutside) {
  const segments = splitTopLevelCommandSegments(cmd);
  if (segments.length === 0) {
    return {
      ok: false,
      reason: "HARNESS_GUARD: Delete command in Harness task has no verifiable target paths.",
    };
  }

  const targets = [];
  for (const seg of segments) {
    if (!seg) continue;
    const segOps = classifyCommandOps(seg);
    const segUnquoted = segOps.unquoted.trim();

    if (DIR_CHANGE_CMD_REGEX.test(segUnquoted)) {
      return {
        ok: false,
        reason:
          "HARNESS_GUARD: Directory-changing commands (cd/Set-Location/Push-Location) cannot be chained with delete commands in Harness tasks. Run Remove-Item -LiteralPath '<path>' as a standalone command.",
      };
    }

    if (!segOps.hasDeleteOp) {
      if (
        segOps.hasAnyMutatingOp ||
        ENCODED_SHELL_REGEX.test(seg) ||
        DYNAMIC_EVAL_SHELL_REGEX.test(seg) ||
        UNQUOTED_FILE_REDIRECT_REGEX.test(segUnquoted)
      ) {
        return {
          ok: false,
          reason:
            "HARNESS_GUARD: Chained segment alongside delete performs unsupported mutations or redirection. Run Remove-Item -LiteralPath '<path>' as a standalone command.",
        };
      }
      continue;
    }

    if (/[\r\n`|><]|\$\(/.test(segUnquoted)) {
      return {
        ok: false,
        reason:
          "HARNESS_GUARD: Delete inside Harness tasks must use simple literal paths without pipelines, redirection, or subexpressions. Run Remove-Item -LiteralPath 'path/a' as a standalone command.",
      };
    }

    // Parse tokens respecting quotes and comma-separated PowerShell path lists
    const rawTokens = [];
    const tokRe = /"([^"]*)"|'([^']*)'|([^\s,]+)/g;
    let m;
    while ((m = tokRe.exec(seg)) !== null) {
      rawTokens.push({
        value: m[1] ?? m[2] ?? m[3] ?? "",
        quoted: m[1] !== undefined || m[2] !== undefined,
      });
    }
    if (rawTokens.length < 2) {
      return {
        ok: false,
        reason: "HARNESS_GUARD: Delete command in Harness task must specify explicit file paths.",
      };
    }

    let head = rawTokens[0].value.toLowerCase();
    let startIdx = 1;
    if (head === "git" && rawTokens[1] && rawTokens[1].value.toLowerCase() === "rm") {
      head = "git rm";
      startIdx = 2;
    }
    if (!["remove-item", "ri", "rm", "del", "erase", "git rm"].includes(head)) {
      return {
        ok: false,
        reason:
          "HARNESS_GUARD: Shell write/delete in Harness tasks only permits explicit literal Remove-Item/rm/del/git rm on assigned ownedPaths.",
      };
    }

    const segTargets = [];
    for (let idx = startIdx; idx < rawTokens.length; idx++) {
      const tok = rawTokens[idx];
      const val = tok.value.trim();
      if (!val || val === ",") continue;

      if (!tok.quoted && (val.startsWith("-") || /^\/[a-z]+$/i.test(val))) {
        const lowerFlag = val.toLowerCase();
        if (
          lowerFlag === "-r" ||
          lowerFlag === "-rf" ||
          lowerFlag === "-fr" ||
          lowerFlag === "-recurse" ||
          lowerFlag === "/s"
        ) {
          return {
            ok: false,
            reason:
              "HARNESS_GUARD: Recursive delete flags (-Recurse / -r / /s) are blocked in Harness tasks. List explicit file paths instead.",
          };
        }
        if (lowerFlag.startsWith("-erroraction:") || lowerFlag.startsWith("-ea:")) {
          continue;
        }
        if (lowerFlag === "-erroraction" || lowerFlag === "-ea") {
          idx++; // skip enum value
          continue;
        }
        if (
          [
            "-literalpath",
            "-path",
            "-force",
            "-force:$true",
            "-force:$false",
            "-f",
            "-v",
            "-verbose",
            "-confirm:$false",
            "-whatif:$false",
            "--force",
            "--",
            "/f",
            "/q",
          ].includes(lowerFlag)
        ) {
          continue;
        }
        return {
          ok: false,
          reason: `HARNESS_GUARD: Unsupported delete flag '${val}' in Harness task.`,
        };
      }

      if (/[*?`]|\$[a-z_{(:]|%[a-z0-9_]+%/i.test(val)) {
        return {
          ok: false,
          reason:
            "HARNESS_GUARD: Wildcards and shell variables ($var) are blocked in Harness delete commands. Specify explicit literal paths matching ownedPaths.",
        };
      }

      segTargets.push(val);
    }

    if (segTargets.length === 0) {
      return {
        ok: false,
        reason: "HARNESS_GUARD: Delete command in Harness task must include at least one explicit file path.",
      };
    }
    targets.push(...segTargets);
  }

  if (targets.length === 0) {
    return {
      ok: false,
      reason: "HARNESS_GUARD: Delete command in Harness task has no verifiable target paths.",
    };
  }

  for (const target of targets) {
    if (SECRET_PATH_REGEX.test(target)) {
      return {
        ok: false,
        reason: `Protected secret/environment file '${target}' cannot be deleted.`,
      };
    }
    const check = isInsideWorkspace(workspaceRoot, target, baseCwd);
    if (!check.inside) {
      return {
        ok: false,
        reason: `HARNESS_GUARD: Deleting outside workspace ('${target}') is outside the assigned scope for '${lease.taskId}'.`,
      };
    }
    if (!check.rel || check.rel === ".") {
      return {
        ok: false,
        reason: "HARNESS_GUARD: Deleting the workspace root directory is never allowed.",
      };
    }
    if (
      CONTROL_PLANE_PATH_REGEX.test(check.rel) ||
      (check.realRel && CONTROL_PLANE_PATH_REGEX.test(check.realRel)) ||
      SECRET_PATH_REGEX.test(check.rel) ||
      (check.realRel && SECRET_PATH_REGEX.test(check.realRel))
    ) {
      return {
        ok: false,
        reason: `HARNESS_GUARD: Protected/control-plane path '${check.rel}' cannot be deleted.`,
      };
    }
    if (
      matchesAnyGlob(check.rel, lease.forbiddenPaths || []) ||
      (check.realRel && matchesAnyGlob(check.realRel, lease.forbiddenPaths || []))
    ) {
      return {
        ok: false,
        reason: `Path '${check.rel}' is reserved for another task during parallel execution.`,
      };
    }
    if (
      !matchesAnyGlob(check.rel, lease.ownedPaths || []) ||
      (check.realRel && !matchesAnyGlob(check.realRel, lease.ownedPaths || []))
    ) {
      return {
        ok: false,
        reason: `Path '${check.rel}' is outside the assigned delete scope for '${lease.taskId}'.`,
      };
    }
  }

  return { ok: true, targets };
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
  const eff = resolveEffectivePolicy(policy);
  const ops = classifyCommandOps(cmd);
  const hasMutatingOp = ops.hasAnyMutatingOp;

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

  // Enforce independent EDIT and DELETE permissions + scope rules whenever the shell command mutates files
  if (hasMutatingOp) {
    if (SECRET_CMD_REGEX.test(cmd)) {
      deny("Protected secret/environment file cannot be modified via shell or inline script.");
    }
    if (lease && CONTROL_PLANE_CMD_REGEX.test(cmd)) {
      deny("HARNESS_GUARD: Harness control-plane files (.agy-run/ and .git/) cannot be modified via shell.");
    }

    const externalTarget =
      workspaceRoot ? hasOutsideWorkspacePathToken(cmd, workspaceRoot, baseCwd) : null;
    if (externalTarget) {
      if (lease || !eff.outsideScope) {
        deny(
          lease
            ? `HARNESS_GUARD: Modifying files outside the workspace ('${externalTarget}') is not allowed inside Harness task '${lease.taskId}'.`
            : `Safety rule: Modifying files outside the workspace ('${externalTarget}') is disabled in Settings.`
        );
      }
    } else if (!eff.workspaceScope) {
      deny("Safety rule: File modifications inside the workspace are currently disabled in Settings.");
    }

    if (ops.hasEditOp && !eff.allowEdit) {
      deny("Safety rule: File editing/creation (EDIT) is disabled in Settings. Enable EDIT in Permission Rules if intended.");
    }
    if (ops.hasDeleteOp && !eff.allowDelete) {
      deny("Safety rule: File deletion/move (DELETE) is disabled in Settings. Enable DELETE in Permission Rules if intended.");
    }
  }

  if (inHarnessLease && !isCommandAllowedByLease(cmd, lease)) {
    if (lease && lease._synthetic && hasMutatingOp) {
      deny(`HARNESS_GUARD: Shell write/delete operations are blocked during read-only stage '${lease.taskId}'.`);
    }
    if (ops.hasDeleteOp && !ops.hasEditOp && eff.allowDelete && lease && !lease._synthetic) {
      const literalDelete = validateHarnessLiteralDeleteCommand(
        cmd,
        workspaceRoot,
        baseCwd,
        lease,
        eff.outsideScope
      );
      if (literalDelete.ok) {
        return;
      }
      deny(literalDelete.reason);
    }
    if (ops.shellEdit || ops.shellDelete || ops.nestedEdit || ops.nestedDelete) {
      deny("HARNESS_GUARD: Shell write/delete operations are blocked inside Harness tasks. Use write_file/edit_file inside your assigned files.");
    }
    if (ops.inlineEdit || ops.inlineDelete) {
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

  const eff = resolveEffectivePolicy(policy);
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

  if (!eff.allowEdit) {
    deny("Safety rule: File editing/creation (EDIT) is disabled in Settings. Enable EDIT in Permission Rules if intended.");
  }

  if (!check.inside) {
    if (lease) {
      if (lease._synthetic) {
        deny(`HARNESS_GUARD: File writes outside workspace ('${rawPath}') are blocked during read-only stage '${lease.taskId}'.`);
      }
      deny(`Path '${rawPath}' is outside the assigned workspace scope for '${lease.taskId}'.`);
    }
    if (!eff.outsideEdit) {
      deny(`Safety rule: Modifying files outside the workspace ('${rawPath}') is disabled in Settings.`);
    }
    return;
  }

  if (!eff.workspaceEdit) {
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
