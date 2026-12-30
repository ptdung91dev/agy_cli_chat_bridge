import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { HARNESS_RUN_DIR_NAME, readJsonSafe, writeJsonAtomic } from "../orchestrator/hookManager.js";
import type { ChatCheckpointFileDelta, ChatCheckpointSummary } from "../shared/types.js";

const DEFAULT_IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  ".agy-run",
  ".vscode-test",
  "__pycache__",
  ".next",
  "bin",
  "obj",
  "demo",
]);

const MAX_BLOB_BYTES = 2 * 1024 * 1024;
const MAX_CHECKPOINTS = 20;

type ManifestMap = Record<string, string>; // relPath -> sha256

interface StoredCheckpoint {
  id: string;
  promptText: string;
  promptPreview: string;
  createdAt: string;
  beforeManifest: ManifestMap;
  afterManifest?: ManifestMap;
  files: ChatCheckpointFileDelta[];
  reverted: boolean;
}

interface RedoSnapshot {
  targetCpId: string;
  manifest: ManifestMap;
  affectedPaths: string[];
  prevRevertedIds: string[];
}

interface CheckpointIndexFile {
  checkpoints: StoredCheckpoint[];
  redoSnapshot: RedoSnapshot | null;
}

function normalizePosix(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+/g, "/");
}

function hashBuffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/**
 * Content-addressed workspace checkpoint store for normal Chat prompts.
 * Saves deduplicated SHA-256 blobs under `.agy-run/chat-checkpoints/blobs/`
 * so reverting to before any prompt works with or without Git.
 */
export class ChatCheckpointManager {
  private readonly baseDir: string;
  private readonly blobsDir: string;
  private readonly indexPath: string;
  private checkpoints: StoredCheckpoint[] = [];
  private redoSnapshot: RedoSnapshot | null = null;
  private seq = 0;

  constructor(private readonly workspaceRoot: string) {
    this.baseDir = path.join(workspaceRoot, HARNESS_RUN_DIR_NAME, "chat-checkpoints");
    this.blobsDir = path.join(this.baseDir, "blobs");
    this.indexPath = path.join(this.baseDir, "index.json");
    this.load();
  }

  private load(): void {
    const data = readJsonSafe<CheckpointIndexFile | null>(this.indexPath, null);
    if (data && Array.isArray(data.checkpoints)) {
      this.checkpoints = data.checkpoints;
      this.redoSnapshot = data.redoSnapshot ?? null;
    }
  }

  private save(): void {
    fs.mkdirSync(this.blobsDir, { recursive: true });
    writeJsonAtomic(this.indexPath, {
      checkpoints: this.checkpoints,
      redoSnapshot: this.redoSnapshot,
    } satisfies CheckpointIndexFile);
  }

  private ensureBlob(sha256: string, buf: Buffer): void {
    fs.mkdirSync(this.blobsDir, { recursive: true });
    const blobPath = path.join(this.blobsDir, sha256);
    if (!fs.existsSync(blobPath)) {
      fs.writeFileSync(blobPath, buf);
    }
  }

  private captureManifest(cacheBlobs: boolean): ManifestMap {
    const manifest: ManifestMap = {};
    const walk = (dir: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (DEFAULT_IGNORE_DIRS.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          try {
            const stat = fs.statSync(full);
            if (stat.size > MAX_BLOB_BYTES) continue;
            const buf = fs.readFileSync(full);
            const sha = hashBuffer(buf);
            const rel = normalizePosix(path.relative(this.workspaceRoot, full));
            if (rel && !rel.startsWith("..")) {
              manifest[rel] = sha;
              if (cacheBlobs) {
                this.ensureBlob(sha, buf);
              }
            }
          } catch {
            // Skip locked or transient files
          }
        }
      }
    };
    walk(this.workspaceRoot);
    return manifest;
  }

  private toSummary(cp: StoredCheckpoint): ChatCheckpointSummary {
    return {
      id: cp.id,
      promptPreview: cp.promptPreview,
      promptText: cp.promptText,
      createdAt: cp.createdAt,
      files: cp.files.map((f) => ({ ...f })),
      reverted: cp.reverted,
    };
  }

  beginPrompt(promptText: string): string {
    const cleanText = promptText.trim();
    const id = `cp-${Date.now()}-${++this.seq}`;
    const preview = cleanText.replace(/\s+/g, " ").slice(0, 120);
    const beforeManifest = this.captureManifest(true);

    // Sending a new prompt discards any previously reverted tail & redo snapshot
    this.checkpoints = this.checkpoints.filter((c) => !c.reverted);
    this.redoSnapshot = null;

    const record: StoredCheckpoint = {
      id,
      promptText: cleanText,
      promptPreview: preview,
      createdAt: new Date().toISOString(),
      beforeManifest,
      files: [],
      reverted: false,
    };
    this.checkpoints.push(record);
    if (this.checkpoints.length > MAX_CHECKPOINTS) {
      this.checkpoints.splice(0, this.checkpoints.length - MAX_CHECKPOINTS);
    }
    this.save();
    return id;
  }

  finalizePrompt(cpId: string): ChatCheckpointSummary | null {
    const cp = this.checkpoints.find((c) => c.id === cpId);
    if (!cp) return null;

    const afterManifest = this.captureManifest(true);
    cp.afterManifest = afterManifest;

    const allPaths = new Set([
      ...Object.keys(cp.beforeManifest),
      ...Object.keys(afterManifest),
    ]);
    const files: ChatCheckpointFileDelta[] = [];
    for (const rel of Array.from(allPaths).sort((a, b) => a.localeCompare(b, "en"))) {
      const beforeSha = cp.beforeManifest[rel];
      const afterSha = afterManifest[rel];
      if (beforeSha === afterSha) continue;
      if (!beforeSha && afterSha) {
        files.push({ path: rel, action: "created" });
      } else if (beforeSha && !afterSha) {
        files.push({ path: rel, action: "deleted" });
      } else {
        files.push({ path: rel, action: "modified" });
      }
    }
    cp.files = files;
    this.save();
    return this.toSummary(cp);
  }

  previewRevert(cpId: string): {
    cpId: string;
    promptPreview: string;
    files: Array<{ path: string; action: "restore" | "delete" }>;
  } | null {
    const idx = this.checkpoints.findIndex((c) => c.id === cpId);
    if (idx === -1) return null;
    const target = this.checkpoints[idx];
    const seen = new Set<string>();
    const files: Array<{ path: string; action: "restore" | "delete" }> = [];
    for (let i = idx; i < this.checkpoints.length; i++) {
      const cp = this.checkpoints[i];
      if (cp.reverted) continue;
      for (const f of cp.files) {
        if (seen.has(f.path)) continue;
        seen.add(f.path);
        files.push({
          path: f.path,
          action: target.beforeManifest[f.path] ? "restore" : "delete",
        });
      }
    }
    return {
      cpId: target.id,
      promptPreview: target.promptPreview,
      files,
    };
  }

  revertToBefore(cpId: string): { restored: string[]; deleted: string[]; promptText: string } | null {
    const idx = this.checkpoints.findIndex((c) => c.id === cpId);
    if (idx === -1) return null;
    const target = this.checkpoints[idx];

    // Collect every file touched from `target` onward
    const affectedSet = new Set<string>();
    for (let i = idx; i < this.checkpoints.length; i++) {
      const cp = this.checkpoints[i];
      if (cp.reverted) continue;
      for (const f of cp.files) {
        affectedSet.add(f.path);
      }
    }
    const affectedPaths = Array.from(affectedSet).sort((a, b) => a.localeCompare(b, "en"));

    // Save current workspace state of affected files for Redo
    const redoManifest: ManifestMap = {};
    for (const rel of affectedPaths) {
      const abs = path.join(this.workspaceRoot, rel);
      if (fs.existsSync(abs)) {
        try {
          const buf = fs.readFileSync(abs);
          const sha = hashBuffer(buf);
          this.ensureBlob(sha, buf);
          redoManifest[rel] = sha;
        } catch {
          // Skip unreadable file
        }
      }
    }
    this.redoSnapshot = {
      targetCpId: cpId,
      manifest: redoManifest,
      affectedPaths,
      prevRevertedIds: this.checkpoints.filter((c) => c.reverted).map((c) => c.id),
    };

    const restored: string[] = [];
    const deleted: string[] = [];
    for (const rel of affectedPaths) {
      const beforeSha = target.beforeManifest[rel];
      const dst = path.join(this.workspaceRoot, rel);
      if (beforeSha) {
        const blobPath = path.join(this.blobsDir, beforeSha);
        if (fs.existsSync(blobPath)) {
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(blobPath, dst);
          restored.push(rel);
        }
      } else if (fs.existsSync(dst)) {
        fs.rmSync(dst, { force: true });
        deleted.push(rel);
      }
    }

    for (let i = idx; i < this.checkpoints.length; i++) {
      this.checkpoints[i].reverted = true;
    }
    this.save();
    return { restored, deleted, promptText: target.promptText };
  }

  redoLastRevert(): { restored: string[]; deleted: string[] } | null {
    if (!this.redoSnapshot) return null;
    const snap = this.redoSnapshot;
    const restored: string[] = [];
    const deleted: string[] = [];

    for (const rel of snap.affectedPaths) {
      const sha = snap.manifest[rel];
      const dst = path.join(this.workspaceRoot, rel);
      if (sha) {
        const blobPath = path.join(this.blobsDir, sha);
        if (fs.existsSync(blobPath)) {
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(blobPath, dst);
          restored.push(rel);
        }
      } else if (fs.existsSync(dst)) {
        fs.rmSync(dst, { force: true });
        deleted.push(rel);
      }
    }

    const prevRevSet = new Set(snap.prevRevertedIds);
    for (const cp of this.checkpoints) {
      cp.reverted = prevRevSet.has(cp.id);
    }
    this.redoSnapshot = null;
    this.save();
    return { restored, deleted };
  }

  getState(): { checkpoints: ChatCheckpointSummary[]; canRedo: boolean } {
    return {
      checkpoints: this.checkpoints.map((c) => this.toSummary(c)),
      canRedo: this.redoSnapshot !== null,
    };
  }

  resetSession(): void {
    this.checkpoints = [];
    this.redoSnapshot = null;
    this.save();
  }
}
