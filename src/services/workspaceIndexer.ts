import path from "node:path";
import * as vscode from "vscode";
import type { WorkspaceSearchItem } from "../shared/types.js";

const DEFAULT_EXCLUDE_GLOB =
  "**/{.git,node_modules,dist,out,build,.next,.nuxt,.venv,__pycache__}/**";

/**
 * ワークスペース内のファイルおよびフォルダを索引化し、`@` メンション補完用の高速検索を提供する。
 */
export class WorkspaceIndexer implements vscode.Disposable {
  private items: WorkspaceSearchItem[] = [];
  private watcher: vscode.FileSystemWatcher | null = null;
  private watcherDisposables: vscode.Disposable[] = [];
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private indexingPromise: Promise<void> | null = null;
  private disposed = false;

  constructor(private readonly maxFiles: number = 6000) {}

  getWorkspaceRoot(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  initialize(): void {
    if (this.disposed) return;
    void this.refresh();

    if (!this.watcher && vscode.workspace.workspaceFolders?.length) {
      this.watcher = vscode.workspace.createFileSystemWatcher("**/*");
      this.watcherDisposables.push(
        this.watcher.onDidCreate(() => this.scheduleRefresh()),
        this.watcher.onDidDelete(() => this.scheduleRefresh())
      );
    }
  }

  async refresh(): Promise<void> {
    if (this.disposed) return;
    if (this.indexingPromise) {
      return this.indexingPromise;
    }

    this.indexingPromise = (async () => {
      const root = this.getWorkspaceRoot();
      if (!root) {
        this.items = [];
        return;
      }

      try {
        const uris = await vscode.workspace.findFiles(
          "**/*",
          DEFAULT_EXCLUDE_GLOB,
          this.maxFiles
        );

        const nextItems: WorkspaceSearchItem[] = [];
        const folderSet = new Set<string>();

        for (const uri of uris) {
          const absPath = uri.fsPath;
          const relPath = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, "/");
          if (!relPath || relPath.startsWith("..")) continue;

          nextItems.push({
            kind: "file",
            name: path.basename(relPath),
            relativePath: relPath,
            absolutePath: absPath,
          });

          // 検出したファイルから親ディレクトリ一覧を自動抽出する
          let currentDir = path.posix.dirname(relPath);
          while (currentDir && currentDir !== "." && !folderSet.has(currentDir)) {
            folderSet.add(currentDir);
            nextItems.push({
              kind: "folder",
              name: path.posix.basename(currentDir),
              relativePath: currentDir,
              absolutePath: path.join(root, currentDir),
            });
            currentDir = path.posix.dirname(currentDir);
          }
        }

        // パス長が短い順に安定ソートして前方候補を見やすくする
        nextItems.sort((a, b) => {
          if (a.relativePath.length !== b.relativePath.length) {
            return a.relativePath.length - b.relativePath.length;
          }
          return a.relativePath.localeCompare(b.relativePath);
        });

        this.items = nextItems;
      } catch {
        // 一時的な読み込みエラー時は既存キャッシュを維持する
      }
    })();

    try {
      await this.indexingPromise;
    } finally {
      this.indexingPromise = null;
    }
  }

  async search(query: string, limit: number = 20): Promise<WorkspaceSearchItem[]> {
    if (this.items.length === 0 && this.getWorkspaceRoot()) {
      await this.refresh();
    }

    const q = query.trim().toLowerCase();
    const activeRel = this.getActiveRelativePath()?.toLowerCase();

    if (!q) {
      const defaults = this.items.slice(0, limit);
      if (activeRel) {
        defaults.sort((a, b) => {
          if (a.relativePath.toLowerCase() === activeRel) return -1;
          if (b.relativePath.toLowerCase() === activeRel) return 1;
          return 0;
        });
      }
      return defaults;
    }

    const scored: Array<{ item: WorkspaceSearchItem; score: number }> = [];
    for (const item of this.items) {
      const score = scoreMatch(item, q, activeRel);
      if (score > 0) {
        scored.push({ item, score });
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.item.relativePath.length - b.item.relativePath.length;
    });

    return scored.slice(0, limit).map((entry) => entry.item);
  }

  dispose(): void {
    this.disposed = true;
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    for (const d of this.watcherDisposables) {
      d.dispose();
    }
    this.watcherDisposables = [];
    if (this.watcher) {
      this.watcher.dispose();
      this.watcher = null;
    }
  }

  private scheduleRefresh(): void {
    if (this.disposed) return;
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refresh();
    }, 800);
  }

  private getActiveRelativePath(): string | undefined {
    const activeUri = vscode.window.activeTextEditor?.document.uri;
    if (!activeUri || activeUri.scheme !== "file") return undefined;
    return vscode.workspace.asRelativePath(activeUri, false).replace(/\\/g, "/");
  }
}

function scoreMatch(
  item: WorkspaceSearchItem,
  query: string,
  activeRel?: string
): number {
  const nameLower = item.name.toLowerCase();
  const relLower = item.relativePath.toLowerCase();

  let score = 0;
  if (nameLower === query) {
    score = 120;
  } else if (nameLower.startsWith(query)) {
    score = 100;
  } else if (relLower.startsWith(query)) {
    score = 85;
  } else if (nameLower.includes(query)) {
    score = 70;
  } else if (relLower.includes(query)) {
    score = 55;
  } else if (isSubsequence(query, relLower)) {
    score = 30;
  }

  if (score === 0) return 0;

  if (activeRel && relLower === activeRel) {
    score += 15;
  }
  // 末尾が '/' のときはフォルダ候補を少し優先する
  if (item.kind === "folder" && query.endsWith("/")) {
    score += 10;
  }
  return score;
}

function isSubsequence(needle: string, haystack: string): boolean {
  let j = 0;
  for (let i = 0; i < haystack.length && j < needle.length; i++) {
    if (haystack[i] === needle[j]) j++;
  }
  return j === needle.length;
}
