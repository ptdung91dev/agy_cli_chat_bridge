import fs from "node:fs";
import path from "node:path";

export const HARNESS_HOOK_KEY = "agy-harness-guard";
export const HARNESS_RUN_DIR_NAME = ".agy-run";

/** Persist the active file/DB permission policy for `.agents/scripts/agy-harness-guard.js`. */
export function writeActivePolicyFile(workspaceRoot: string, policy: unknown): string {
  const policyPath = path.join(workspaceRoot, HARNESS_RUN_DIR_NAME, "active-policy.json");
  writeJsonAtomic(policyPath, policy);
  return policyPath;
}

let atomicSeq = 0;
const RETRYABLE_FS_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const sleepBuf = new Int32Array(new SharedArrayBuffer(4));

function sleepSyncMs(ms: number): void {
  try {
    Atomics.wait(sleepBuf, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // fallback busy-wait if SharedArrayBuffer is unavailable
    }
  }
}

/**
 * Write JSON atomically using temp file + rename to survive crashes/reloads.
 * On Windows, Defender/indexers/file watchers can transiently lock target files
 * and raise EPERM/EBUSY/EACCES on renameSync; retry briefly and fall back to a
 * direct write so runs never abort due to transient file locks.
 */
export function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const content = `${JSON.stringify(data, null, 2)}\n`;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${++atomicSeq}.tmp`;
  fs.writeFileSync(tmpPath, content, "utf8");

  const maxAttempts = 6;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (!code || !RETRYABLE_FS_CODES.has(code)) {
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {
          // ignore cleanup failure
        }
        throw err;
      }
      if (attempt < maxAttempts - 1) {
        sleepSyncMs(25 * (attempt + 1));
      }
    }
  }

  try {
    fs.writeFileSync(filePath, content, "utf8");
  } finally {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup failure
    }
  }
}

/** Read JSON file safely, returning fallback if missing. */
export function readJsonSafe<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Ensure `.agy-run/` is ignored in `.gitignore` and `.vscodeignore` when those files exist (E14). */
export function ensureIgnoreEntries(workspaceRoot: string): { updatedFiles: string[] } {
  const updatedFiles: string[] = [];
  const targets = [
    { file: ".gitignore", entry: `${HARNESS_RUN_DIR_NAME}/` },
    { file: ".vscodeignore", entry: `${HARNESS_RUN_DIR_NAME}/**` },
  ];

  for (const t of targets) {
    const fullPath = path.join(workspaceRoot, t.file);
    if (!fs.existsSync(fullPath)) continue;
    const raw = fs.readFileSync(fullPath, "utf8");
    const lines = raw.split(/\r?\n/).map((l) => l.trim());
    if (lines.includes(t.entry) || lines.includes(HARNESS_RUN_DIR_NAME) || lines.includes(`${HARNESS_RUN_DIR_NAME}/`)) {
      continue;
    }
    const separator = raw.length > 0 && !raw.endsWith("\n") ? "\n" : "";
    fs.writeFileSync(fullPath, `${raw}${separator}${t.entry}\n`, "utf8");
    updatedFiles.push(t.file);
  }
  return { updatedFiles };
}

/**
 * Copy the guard script from extension assets (if provided) and merge ONLY the
 * `agy-harness-guard` entry into `.agents/hooks.json` without destroying any user hooks (E15).
 */
export function ensureHarnessHookInstalled(
  workspaceRoot: string,
  extensionRoot?: string
): { hooksPath: string; scriptPath: string; updated: boolean } {
  const agentsDir = path.join(workspaceRoot, ".agents");
  const scriptsDir = path.join(agentsDir, "scripts");
  const scriptPath = path.join(scriptsDir, "agy-harness-guard.js");
  const hooksPath = path.join(agentsDir, "hooks.json");

  fs.mkdirSync(scriptsDir, { recursive: true });
  let updated = false;

  if (extensionRoot) {
    const srcScript = path.join(extensionRoot, ".agents", "scripts", "agy-harness-guard.js");
    const isSelfRepo = fs.existsSync(path.join(workspaceRoot, "src", "orchestrator", "hookManager.ts"));
    const dstExists = fs.existsSync(scriptPath);
    // Avoid downgrading the repo's own guard script when running from an older installed extension.
    if (
      fs.existsSync(srcScript) &&
      path.resolve(srcScript) !== path.resolve(scriptPath) &&
      !(isSelfRepo && dstExists)
    ) {
      const srcContent = fs.readFileSync(srcScript, "utf8");
      const dstContent = dstExists ? fs.readFileSync(scriptPath, "utf8") : null;
      if (srcContent !== dstContent) {
        fs.writeFileSync(scriptPath, srcContent, "utf8");
        updated = true;
      }
    }
  }

  let hooksObj: Record<string, unknown> = {};
  if (fs.existsSync(hooksPath)) {
    const raw = fs.readFileSync(hooksPath, "utf8").replace(/^\uFEFF/, "");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(
        `Invalid JSON in '${hooksPath}': ${err instanceof Error ? err.message : String(err)}. Fix or delete it before starting a Harness run.`
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Root of '${hooksPath}' must be a JSON object so hooks can be merged safely.`);
    }
    hooksObj = { ...(parsed as Record<string, unknown>) };
  }

  const expectedEntry = {
    PreToolUse: [
      {
        matcher: "write_file|edit_file|run_command",
        hooks: [
          {
            type: "command",
            command: "node ./scripts/agy-harness-guard.js",
            timeout: 10,
          },
        ],
      },
    ],
    PreInvocation: [
      {
        type: "command",
        command: "node ./scripts/agy-harness-guard.js",
        timeout: 10,
      },
    ],
  };

  if (JSON.stringify(hooksObj[HARNESS_HOOK_KEY]) !== JSON.stringify(expectedEntry)) {
    hooksObj[HARNESS_HOOK_KEY] = expectedEntry;
    writeJsonAtomic(hooksPath, hooksObj);
    updated = true;
  }

  ensureIgnoreEntries(workspaceRoot);
  return { hooksPath, scriptPath, updated };
}
