import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HARNESS_RUN_DIR_NAME, readJsonSafe } from "./hookManager.js";
import type { GovernorDecision, ResourceSnapshot, ResourceZone, RunState } from "./types.js";

export interface GovernorOptions {
  userHardCap?: number;
  ramPerWorkerGB?: number;
  homeDir?: string;
  workspaceRoot?: string;
  quota5hPct?: number | null;
  quotaWeeklyPct?: number | null;
  quotaResetAt?: string;
}

function getDirSizeBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  const walk = (d: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(d, entry.name);
      try {
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          total += fs.statSync(full).size;
        }
      } catch {
        // Ignore locked/transient files
      }
    }
  };
  walk(dirPath);
  return total;
}

function getFreeDiskGB(targetPath: string): number {
  try {
    const stat = fs.statfsSync(targetPath);
    return Number(((stat.bavail * stat.bsize) / (1024 * 1024 * 1024)).toFixed(2));
  } catch {
    return 100;
  }
}

/** Capture a live snapshot of machine resources (RAM, CPU, C: disk, agy cache, run logs). */
export function captureResourceSnapshot(options: GovernorOptions = {}): ResourceSnapshot {
  const homeDir = options.homeDir ?? os.homedir();
  const cTarget = process.platform === "win32" ? "C:\\" : homeDir;
  const agyCacheDir = path.join(homeDir, ".gemini", "antigravity-cli");
  const runDir = options.workspaceRoot
    ? path.join(options.workspaceRoot, HARNESS_RUN_DIR_NAME)
    : "";

  const totalRamGB = Number((os.totalmem() / (1024 * 1024 * 1024)).toFixed(2));
  const freeRamGB = Number((os.freemem() / (1024 * 1024 * 1024)).toFixed(2));
  const physicalCores = Math.max(1, os.cpus().length);
  const freeDiskC_GB = getFreeDiskGB(cTarget);
  const agyCacheMB = Number((getDirSizeBytes(agyCacheDir) / (1024 * 1024)).toFixed(1));
  const runDirMB = runDir ? Number((getDirSizeBytes(runDir) / (1024 * 1024)).toFixed(1)) : 0;

  return {
    capturedAt: new Date().toISOString(),
    freeRamGB,
    totalRamGB,
    physicalCores,
    freeDiskC_GB,
    agyCacheMB,
    runDirMB,
    quota5hPct: options.quota5hPct ?? null,
    quotaWeeklyPct: options.quotaWeeklyPct ?? null,
    quotaResetAt: options.quotaResetAt,
  };
}

/**
 * Pure 3-zone (green / yellow / red) admission control formula based on
 * free C: disk space, agy cache size, free RAM, CPU threads, and quota.
 */
export function evaluateResourceGovernor(
  snapshot: ResourceSnapshot,
  userHardCap: number = 3,
  ramPerWorkerGB: number = 0.5
): GovernorDecision {
  const reasons: string[] = [];
  const safeRamPerWorker = Math.max(0.25, ramPerWorkerGB);
  const cap = Math.max(1, Math.floor(userHardCap));

  // Keep 4 GB headroom for OS + VS Code + IDE
  const byRam =
    snapshot.freeRamGB < 3
      ? 0
      : snapshot.freeRamGB < 6
      ? 1
      : Math.max(1, Math.floor((snapshot.freeRamGB - 4.0) / safeRamPerWorker));

  // Avoid saturating all CPU threads during concurrent builds
  const byCpu = Math.max(1, Math.floor(snapshot.physicalCores / 4));

  // C: drive protection (cache + logs + snapshots)
  const byDisk =
    snapshot.freeDiskC_GB < 10
      ? 0
      : snapshot.freeDiskC_GB < 20
      ? 1
      : cap;

  // agy cache size guard (MB)
  const byCache = snapshot.agyCacheMB > 5120 ? 1 : cap;

  // Quota guard (5h rolling limit)
  const byQuota =
    snapshot.quota5hPct === null
      ? cap
      : snapshot.quota5hPct < 10
      ? 0
      : snapshot.quota5hPct < 25
      ? 1
      : cap;

  let zone: ResourceZone = "green";
  if (snapshot.freeDiskC_GB < 10) {
    zone = "red";
    reasons.push(`Low C: drive free space (${snapshot.freeDiskC_GB} GB < 10 GB)`);
  } else if (snapshot.freeDiskC_GB < 20) {
    zone = "yellow";
    reasons.push(`C: drive free space running low (${snapshot.freeDiskC_GB} GB < 20 GB)`);
  }

  if (snapshot.freeRamGB < 3) {
    zone = "red";
    reasons.push(`Low free RAM (${snapshot.freeRamGB} GB < 3 GB)`);
  } else if (snapshot.freeRamGB < 6) {
    if (zone === "green") zone = "yellow";
    reasons.push(`Free RAM running low (${snapshot.freeRamGB} GB < 6 GB)`);
  }

  if (snapshot.agyCacheMB > 5120) {
    if (zone === "green") zone = "yellow";
    reasons.push(`agy cache size is high (${(snapshot.agyCacheMB / 1024).toFixed(1)} GB > 5 GB)`);
  }

  if (snapshot.quota5hPct !== null) {
    if (snapshot.quota5hPct < 10) {
      zone = "red";
      reasons.push(`Low 5h quota remaining (${snapshot.quota5hPct}% < 10%)`);
    } else if (snapshot.quota5hPct < 25) {
      if (zone === "green") zone = "yellow";
      reasons.push(`5h quota running low (${snapshot.quota5hPct}% < 25%)`);
    }
  }

  const rawMax = Math.min(cap, byRam, byCpu, byDisk, byCache, byQuota);
  const maxWorkers = Math.max(0, rawMax);

  if (reasons.length === 0) {
    reasons.push("Resources healthy (Green)");
  }

  return {
    zone,
    maxWorkers,
    ramPerWorkerGB: safeRamPerWorker,
    reasons,
    snapshot,
  };
}

/**
 * Safely prune ONLY completed/stopped/failed old runs inside `.agy-run/`.
 * NEVER touches personal conversations in `~/.gemini/antigravity-cli/conversations/`.
 */
export function pruneOldRuns(
  workspaceRoot: string,
  maxKeptRuns: number = 10,
  maxTotalBytes: number = 500 * 1024 * 1024
): { removedRunIds: string[] } {
  const baseDir = path.join(workspaceRoot, HARNESS_RUN_DIR_NAME);
  if (!fs.existsSync(baseDir)) return { removedRunIds: [] };

  const entries: Array<{ runId: string; dir: string; updatedAt: string; sizeBytes: number; deletable: boolean }> = [];
  for (const dirent of fs.readdirSync(baseDir, { withFileTypes: true })) {
    if (!dirent.isDirectory()) continue;
    if (dirent.name === "chat-checkpoints") continue;
    const dir = path.join(baseDir, dirent.name);
    const statePath = path.join(dir, "state.json");
    if (!fs.existsSync(statePath) && !dirent.name.startsWith("run-")) continue;
    const st = readJsonSafe<RunState | null>(statePath, null);
    const deletable =
      !st ||
      st.stage === "COMPLETED" ||
      st.stage === "STOPPED" ||
      st.stage === "FAILED";
    entries.push({
      runId: dirent.name,
      dir,
      updatedAt: st?.updatedAt || "1970-01-01T00:00:00.000Z",
      sizeBytes: getDirSizeBytes(dir),
      deletable,
    });
  }

  // Oldest first
  entries.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  let totalBytes = entries.reduce((sum, e) => sum + e.sizeBytes, 0);
  let remainingCount = entries.length;
  const removedRunIds: string[] = [];

  for (const e of entries) {
    if (!e.deletable) continue;
    if (remainingCount <= maxKeptRuns && totalBytes <= maxTotalBytes) break;
    fs.rmSync(e.dir, { recursive: true, force: true });
    removedRunIds.push(e.runId);
    remainingCount -= 1;
    totalBytes -= e.sizeBytes;
  }

  return { removedRunIds };
}
