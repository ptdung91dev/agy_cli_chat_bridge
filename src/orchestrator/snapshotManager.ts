import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { HARNESS_RUN_DIR_NAME, readJsonSafe, writeJsonAtomic } from "./hookManager.js";

const DEFAULT_IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  ".agy-run",
  ".vscode-test",
  "__pycache__",
  ".next",
  ".turbo",
  ".cache",
  "coverage",
  "out",
  "bin",
  "obj",
]);

function normalizePosix(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+/g, "/");
}

function globToRegExp(pattern: string): RegExp {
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
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += "(?:/.*)?$";
  return new RegExp(re, process.platform === "win32" ? "i" : "");
}

export function matchesAnyPathPattern(relPath: string, patterns: string[]): boolean {
  const norm = normalizePosix(relPath);
  return patterns.some((pat) => globToRegExp(pat).test(norm));
}

export interface FileHashEntry {
  size: number;
  sha256: string;
}

export type WorkspaceManifest = Record<string, FileHashEntry>;

const MAX_HASH_FILE_BYTES = 10 * 1024 * 1024;

function hashFile(filePath: string): FileHashEntry {
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_HASH_FILE_BYTES) {
    return { size: stat.size, sha256: `stat:${stat.size}:${Math.trunc(stat.mtimeMs)}` };
  }
  const buf = fs.readFileSync(filePath);
  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  return { size: stat.size, sha256 };
}

/**
 * Capture a lightweight SHA-256 manifest of workspace files (excluding build/cache dirs).
 * Works with or without Git (E9).
 */
export function captureWorkspaceManifest(
  workspaceRoot: string,
  ignoreDirs: Set<string> = DEFAULT_IGNORE_DIRS
): WorkspaceManifest {
  const manifest: WorkspaceManifest = {};
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (ignoreDirs.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        if (entry.name.endsWith(".tsbuildinfo")) continue;
        const rel = normalizePosix(path.relative(workspaceRoot, full));
        try {
          manifest[rel] = hashFile(full);
        } catch {
          // Skip transient/locked files
        }
      }
    }
  };
  walk(workspaceRoot);
  return manifest;
}

export function diffManifests(before: WorkspaceManifest, after: WorkspaceManifest): string[] {
  const changed: string[] = [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const k of keys) {
    const b = before[k];
    const a = after[k];
    if (!b || !a || b.size !== a.size || b.sha256 !== a.sha256) {
      changed.push(k);
    }
  }
  return changed.sort((x, y) => x.localeCompare(y, "en"));
}

/**
 * Two-tier parallel manifest audit (E16):
 * Tier 1 (immediately after a single task): check ONLY `unleasedPaths` so sibling
 * workers editing their own leased paths never trigger false positives.
 */
function normKey(relPath: string): string {
  const n = normalizePosix(relPath);
  return process.platform === "win32" ? n.toLowerCase() : n;
}

export function auditUnleasedPaths(
  before: WorkspaceManifest,
  after: WorkspaceManifest,
  activeWaveOwnedPaths: string[],
  userDirtyPaths: Set<string> = new Set()
): { violations: string[]; changed: string[] } {
  const changed = diffManifests(before, after);
  const dirtyKeys = new Set(Array.from(userDirtyPaths).map((p) => normKey(p)));
  const violations = changed.filter(
    (rel) =>
      !matchesAnyPathPattern(rel, activeWaveOwnedPaths) &&
      !dirtyKeys.has(normKey(rel))
  );
  return { violations, changed };
}

/**
 * Tier 2 (at the Wave Barrier after all workers in the wave stop):
 * verify that total wave delta is strictly inside union of wave ownedPaths.
 */
export function auditWaveDelta(
  waveBefore: WorkspaceManifest,
  waveAfter: WorkspaceManifest,
  waveOwnedPaths: string[],
  userDirtyPaths: Set<string> = new Set()
): { violations: string[]; changed: string[] } {
  return auditUnleasedPaths(waveBefore, waveAfter, waveOwnedPaths, userDirtyPaths);
}

interface SnapshotIndex {
  taskId: string;
  capturedAt: string;
  ownedPaths: string[];
  existingFiles: string[];
  manifestBefore: WorkspaceManifest;
}

function getSnapshotDir(workspaceRoot: string, runId: string, taskId: string): string {
  const safeTaskId = String(taskId || "task").replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(workspaceRoot, HARNESS_RUN_DIR_NAME, runId, "snapshots", safeTaskId);
}

/** Save pre-image backups of every existing file matching `ownedPaths` for git-less rollback. */
export function capturePreImage(
  workspaceRoot: string,
  runId: string,
  taskId: string,
  ownedPaths: string[],
  existingManifest?: WorkspaceManifest,
  options?: { preserveExisting?: boolean }
): SnapshotIndex {
  const snapDir = getSnapshotDir(workspaceRoot, runId, taskId);
  const indexPath = path.join(snapDir, "index.json");
  const filesDir = path.join(snapDir, "files");
  if (options?.preserveExisting) {
    const existing = readJsonSafe<SnapshotIndex | null>(indexPath, null);
    if (existing) {
      if (existing.ownedPaths.includes("**")) {
        return existing;
      }
      const existingOwnedSet = new Set(existing.ownedPaths.map((p) => normKey(p)));
      const newPaths = ownedPaths.filter(
        (p) =>
          p &&
          !existingOwnedSet.has(normKey(p)) &&
          !matchesAnyPathPattern(p, existing.ownedPaths)
      );
      if (newPaths.length === 0) {
        return existing;
      }
      const fullManifest = existingManifest ?? captureWorkspaceManifest(workspaceRoot);
      const existingFilesSet = new Set(existing.existingFiles.map((p) => normKey(p)));
      const isWorkspaceWide = newPaths.includes("**");
      const maxSoloFileBytes = 5 * 1024 * 1024;
      for (const [rel, entry] of Object.entries(fullManifest)) {
        if (existingFilesSet.has(normKey(rel))) continue;
        if (matchesAnyPathPattern(rel, newPaths)) {
          existing.existingFiles.push(rel);
          existingFilesSet.add(normKey(rel));
          if (isWorkspaceWide && entry.size > maxSoloFileBytes) {
            continue;
          }
          const src = path.join(workspaceRoot, rel);
          const dst = path.join(filesDir, rel);
          try {
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.copyFileSync(src, dst);
            existing.manifestBefore[rel] = entry;
          } catch {
            // File vanished or transiently locked; keep in existingFiles so rollback won't delete it
          }
        }
      }
      existing.ownedPaths = Array.from(new Set([...existing.ownedPaths, ...newPaths]));
      existing.existingFiles.sort();
      writeJsonAtomic(indexPath, existing);
      return existing;
    }
  }
  fs.rmSync(snapDir, { recursive: true, force: true });
  fs.mkdirSync(filesDir, { recursive: true });

  const fullManifest = existingManifest ?? captureWorkspaceManifest(workspaceRoot);
  const matched: string[] = [];
  const manifestBefore: WorkspaceManifest = {};
  const isWorkspaceWide = ownedPaths.includes("**");
  const maxSoloFileBytes = 5 * 1024 * 1024;

  for (const [rel, entry] of Object.entries(fullManifest)) {
    if (matchesAnyPathPattern(rel, ownedPaths)) {
      // Always record pre-existing files so rollbackTask never deletes large files
      matched.push(rel);
      if (isWorkspaceWide && entry.size > maxSoloFileBytes) {
        continue;
      }
      const src = path.join(workspaceRoot, rel);
      const dst = path.join(filesDir, rel);
      try {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        manifestBefore[rel] = entry;
      } catch {
        // File vanished or transiently locked during snapshot; keep in matched so rollback won't delete it
      }
    }
  }

  const index: SnapshotIndex = {
    taskId,
    capturedAt: new Date().toISOString(),
    ownedPaths,
    existingFiles: matched.sort(),
    manifestBefore,
  };
  writeJsonAtomic(path.join(snapDir, "index.json"), index);
  return index;
}

/**
 * Restore all files in a task's `ownedPaths` to their pre-image snapshot state
 * and remove any net-new files created inside `ownedPaths` during that task.
 */
export function rollbackTask(
  workspaceRoot: string,
  runId: string,
  taskId: string,
  excludePaths?: Set<string>
): { restored: string[]; deleted: string[] } {
  const snapDir = getSnapshotDir(workspaceRoot, runId, taskId);
  const indexPath = path.join(snapDir, "index.json");
  const index = readJsonSafe<SnapshotIndex | null>(indexPath, null);
  if (!index) {
    return { restored: [], deleted: [] };
  }

  const filesDir = path.join(snapDir, "files");
  const restored: string[] = [];
  const deleted: string[] = [];
  const excludeKeys = new Set(Array.from(excludePaths || []).map((p) => normKey(p)));
  const currentManifest = captureWorkspaceManifest(workspaceRoot);

  for (const rel of index.existingFiles) {
    if (excludeKeys.has(normKey(rel))) continue;
    const cur = currentManifest[rel];
    const prev = index.manifestBefore[rel];
    if (cur && prev && cur.size === prev.size && cur.sha256 === prev.sha256) {
      continue;
    }
    const src = path.join(filesDir, rel);
    const dst = path.join(workspaceRoot, rel);
    if (fs.existsSync(src)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      restored.push(rel);
    }
  }

  const existedSet = new Set(index.existingFiles.map((p) => normKey(p)));
  for (const rel of Object.keys(currentManifest)) {
    if (excludeKeys.has(normKey(rel))) continue;
    if (matchesAnyPathPattern(rel, index.ownedPaths) && !existedSet.has(normKey(rel))) {
      const target = path.join(workspaceRoot, rel);
      if (fs.existsSync(target)) {
        fs.rmSync(target, { force: true });
        deleted.push(rel);
      }
    }
  }

  return { restored, deleted };
}
