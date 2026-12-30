import path from "node:path";
import { HARNESS_RUN_DIR_NAME, writeJsonAtomic } from "./hookManager.js";
import { pathsMayOverlap } from "./specValidator.js";
import type { ActiveLeasesFile, LeaseEntry } from "./types.js";

const DEFAULT_LEASE_TTL_MS = 15 * 60 * 1000;

/**
 * Manages canonical path leases persisted atomically to `.agy-run/active-leases.json`
 * so `.agents/scripts/agy-harness-guard.js` can enforce ownership across concurrent workers.
 */
export class LeaseManager {
  private leases = new Map<string, LeaseEntry>();
  private readonly leasesFilePath: string;

  constructor(
    workspaceRoot: string,
    private readonly runnerPid: number = process.pid,
    private readonly defaultTtlMs: number = DEFAULT_LEASE_TTL_MS
  ) {
    this.leasesFilePath = path.join(workspaceRoot, HARNESS_RUN_DIR_NAME, "active-leases.json");
  }

  private key(runId: string, taskId: string): string {
    return `${runId}::${taskId}`;
  }

  private purgeExpired(now: number = Date.now()): boolean {
    let changed = false;
    for (const [k, lease] of this.leases.entries()) {
      if (lease.expiresAt <= now) {
        this.leases.delete(k);
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Acquire all requested paths canonically in one atomic check (deadlock-free).
   * Returns `false` if any active lease overlaps.
   */
  acquire(params: {
    runId: string;
    taskId: string;
    conversationId?: string;
    ownedPaths: string[];
    forbiddenPaths?: string[];
    allowedCommandPrefixes?: string[];
    ttlMs?: number;
  }): boolean {
    const now = Date.now();
    this.purgeExpired(now);

    const canonicalOwned = Array.from(new Set(params.ownedPaths.map((p) => p.trim()).filter(Boolean))).sort(
      (a, b) => a.localeCompare(b, "en")
    );
    const k = this.key(params.runId, params.taskId);

    for (const [existingKey, existing] of this.leases.entries()) {
      if (existingKey === k) continue;
      for (const reqPath of canonicalOwned) {
        for (const heldPath of existing.ownedPaths) {
          if (pathsMayOverlap(reqPath, heldPath)) {
            return false;
          }
        }
      }
    }

    const entry: LeaseEntry = {
      runId: params.runId,
      taskId: params.taskId,
      conversationId: params.conversationId,
      ownedPaths: canonicalOwned,
      forbiddenPaths: params.forbiddenPaths ?? [],
      allowedCommandPrefixes: params.allowedCommandPrefixes,
      acquiredAt: now,
      heartbeatAt: now,
      expiresAt: now + (params.ttlMs ?? this.defaultTtlMs),
    };
    this.leases.set(k, entry);
    this.flush();
    return true;
  }

  heartbeat(runId: string, taskId: string, conversationId?: string): void {
    const entry = this.leases.get(this.key(runId, taskId));
    if (!entry) return;
    const now = Date.now();
    entry.heartbeatAt = now;
    entry.expiresAt = now + this.defaultTtlMs;
    if (conversationId) {
      entry.conversationId = conversationId;
    }
    this.flush();
  }

  release(runId: string, taskId: string): void {
    if (this.leases.delete(this.key(runId, taskId))) {
      this.flush();
    }
  }

  releaseAllForRun(runId: string): void {
    let changed = false;
    for (const [k, lease] of this.leases.entries()) {
      if (lease.runId === runId) {
        this.leases.delete(k);
        changed = true;
      }
    }
    if (changed) {
      this.flush();
    }
  }

  getActiveLeases(runId?: string): LeaseEntry[] {
    this.purgeExpired();
    const all = Array.from(this.leases.values());
    return runId ? all.filter((l) => l.runId === runId) : all;
  }

  flush(): void {
    const doc: ActiveLeasesFile = {
      runnerPid: this.runnerPid,
      updatedAt: new Date().toISOString(),
      leases: Array.from(this.leases.values()),
    };
    writeJsonAtomic(this.leasesFilePath, doc);
  }
}

/**
 * Serializes global build/test/typecheck operations across concurrent workers so
 * two toolchains never collide on shared output directories or locks.
 */
export class GlobalBuildMutex {
  private chain: Promise<void> = Promise.resolve();

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.chain;
    this.chain = prev.then(() => next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}
