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

function hashFile(filePath: string): FileHashEntry {
  const stat = fs.statSync(filePath);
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
export function auditUnleasedPaths(
  before: WorkspaceManifest,
  after: WorkspaceManifest,
  activeWaveOwnedPaths: string[],
  userDirtyPaths: Set<string> = new Set()
): { violations: string[]; changed: string[] } {
  const changed = diffManifests(before, after);
  const violations = changed.filter(
    (rel) =>
      !matchesAnyPathPattern(rel, activeWaveOwnedPaths) &&
      !userDirtyPaths.has(normalizePosix(rel))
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
  return path.join(workspaceRoot, HARNESS_RUN_DIR_NAME, runId, "snapshots", taskId);
}

/** Save pre-image backups of every existing file matching `ownedPaths` for git-less rollback. */
export function capturePreImage(
  workspaceRoot: string,
  runId: string,
  taskId: string,
  ownedPaths: string[]
): SnapshotIndex {
  const snapDir = getSnapshotDir(workspaceRoot, runId, taskId);
  const filesDir = path.join(snapDir, "files");
  fs.rmSync(snapDir, { recursive: true, force: true });
  fs.mkdirSync(filesDir, { recursive: true });

  const fullManifest = captureWorkspaceManifest(workspaceRoot);
  const matched: string[] = [];
  const manifestBefore: WorkspaceManifest = {};

  for (const [rel, entry] of Object.entries(fullManifest)) {
    if (matchesAnyPathPattern(rel, ownedPaths)) {
      matched.push(rel);
      manifestBefore[rel] = entry;
      const src = path.join(workspaceRoot, rel);
      const dst = path.join(filesDir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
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
  taskId: string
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

  for (const rel of index.existingFiles) {
    const src = path.join(filesDir, rel);
    const dst = path.join(workspaceRoot, rel);
    if (fs.existsSync(src)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      restored.push(rel);
    }
  }

  const currentManifest = captureWorkspaceManifest(workspaceRoot);
  const existedSet = new Set(index.existingFiles);
  for (const rel of Object.keys(currentManifest)) {
    if (matchesAnyPathPattern(rel, index.ownedPaths) && !existedSet.has(rel)) {
      const target = path.join(workspaceRoot, rel);
      if (fs.existsSync(target)) {
        fs.rmSync(target, { force: true });
        deleted.push(rel);
      }
    }
  }

  return { restored, deleted };
}
