import path from "node:path";
import * as vscode from "vscode";
import {
  readLocalFileAttachment,
  readOsClipboardFilePaths,
  resolvePromptPathTokens,
} from "../../acp/pathInputHelper.js";
import { guessMimeType, toGeminiResourceUri } from "../../acp/uriHelper.js";
import { formatError, locText } from "../../shared/formatters.js";
import type { UiLocale } from "../../shared/i18n.js";
import type { ContextTag, ExtensionToWebviewMessage } from "../../shared/types.js";

export interface AttachmentHelperDeps {
  getWorkspaceRoot: () => string | undefined;
  getLocale: () => UiLocale;
  isWebviewReady: () => boolean;
  postMessage: (msg: ExtensionToWebviewMessage) => void;
  notifyError: (message: string) => void;
}

/** Convert an absolute file path to a workspace-relative POSIX path when inside the workspace. */
export function toRelativeWorkspacePath(absPath: string, root?: string): string {
  if (!root) return path.basename(absPath);
  const rel = path.relative(root, absPath).replace(/\\/g, "/");
  return rel.startsWith("..") ? absPath : rel;
}

/** Resolve mixed URI strings and raw filesystem paths into local path strings. */
export function resolveUrisToLocalPaths(uris: string[], rawPaths: string[]): string[] {
  const resolvedPaths = [...rawPaths];
  for (const u of uris) {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(u)) {
      try {
        const parsed = vscode.Uri.parse(u, true);
        if (parsed.fsPath) {
          resolvedPaths.push(parsed.fsPath);
          continue;
        }
      } catch {
        // URI parse failure falls back to the raw value
      }
    }
    resolvedPaths.push(u);
  }
  return resolvedPaths;
}

/** Open a workspace file (or reveal a directory / open binary image or PDF externally). */
export async function openWorkspaceFile(
  filePath: string,
  workspaceRoot: string | undefined,
  locale: UiLocale,
  line?: number
): Promise<void> {
  try {
    const targetPath = path.isAbsolute(filePath)
      ? filePath
      : workspaceRoot
      ? path.resolve(workspaceRoot, filePath)
      : filePath;
    const uri = vscode.Uri.file(targetPath);
    const stat = await vscode.workspace.fs.stat(uri);
    if (stat.type === vscode.FileType.Directory) {
      await vscode.commands.executeCommand("revealInExplorer", uri);
      return;
    }
    if (/\.(?:png|jpe?g|webp|gif|bmp|ico|avif|pdf)$/i.test(targetPath)) {
      await vscode.commands.executeCommand("vscode.open", uri);
      return;
    }
    const doc = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(doc, { preview: true });
    if (line && line > 0) {
      const pos = new vscode.Position(line - 1, 0);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    }
  } catch (err) {
    void vscode.window.showWarningMessage(
      locText(
        locale,
        `Failed to open file '${filePath}': ${formatError(err)}`,
        `Không thể mở tệp '${filePath}': ${formatError(err)}`,
        `ファイル '${filePath}' を開けませんでした: ${formatError(err)}`
      )
    );
  }
}

/**
 * Handles active-file / selection attachments, drag-and-drop paths, clipboard files,
 * and buffering attachments that arrive before the Webview reports ready.
 */
export class AttachmentController {
  private pendingPromptPaths: string[] = [];
  private pendingExplorerMessages: ExtensionToWebviewMessage[] = [];

  constructor(private readonly deps: AttachmentHelperDeps) {}

  flushPending(): void {
    if (this.pendingPromptPaths.length > 0) {
      const queued = [...this.pendingPromptPaths];
      this.pendingPromptPaths = [];
      this.deps.postMessage({ type: "insertPromptPaths", paths: queued });
    }
    if (this.pendingExplorerMessages.length > 0) {
      const queuedMsgs = [...this.pendingExplorerMessages];
      this.pendingExplorerMessages = [];
      for (const queuedMsg of queuedMsgs) {
        this.deps.postMessage(queuedMsg);
      }
    }
  }

  async insertExplorerPaths(uris: vscode.Uri[]): Promise<void> {
    const rawPaths = uris
      .map((u) => (u.scheme === "file" ? u.fsPath : ""))
      .filter(Boolean);
    if (rawPaths.length === 0) return;
    await this.attachFilesFromLocalPaths(rawPaths, []);
  }

  async attachActiveFileToComposer(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== "file") {
      void vscode.window.showInformationMessage(
        locText(
          this.deps.getLocale(),
          "No active file available to attach.",
          "Không có tệp đang mở nào để đính kèm.",
          "添付できるアクティブなファイルがありません。"
        )
      );
      return;
    }
    const root = this.deps.getWorkspaceRoot();
    const absPath = editor.document.uri.fsPath;
    const relPath = toRelativeWorkspacePath(absPath, root);
    const tag: ContextTag = {
      id: `file:${absPath}`,
      kind: "file",
      label: path.basename(absPath),
      relativePath: relPath,
      absolutePath: absPath,
      uri: toGeminiResourceUri(relPath, absPath, root),
      mimeType: guessMimeType(absPath, "file"),
    };
    this.deps.postMessage({ type: "composerAddTag", tag });
  }

  async attachSelectionToComposer(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.selection.isEmpty) {
      void vscode.window.showInformationMessage(
        locText(
          this.deps.getLocale(),
          "Please select a code range to attach.",
          "Vui lòng bôi đen vùng code cần đính kèm.",
          "添付するコード範囲を選択してください。"
        )
      );
      return;
    }
    const doc = editor.document;
    const absPath = doc.uri.fsPath;
    const relPath = toRelativeWorkspacePath(absPath, this.deps.getWorkspaceRoot());
    const startLine = editor.selection.start.line + 1;
    const endLine = editor.selection.end.line + 1;
    const selectedText = doc.getText(editor.selection);

    const tag: ContextTag = {
      id: `sel:${absPath}:${startLine}-${endLine}`,
      kind: "selection",
      label: `${path.basename(absPath)}:${startLine}-${endLine}`,
      relativePath: relPath,
      absolutePath: absPath,
      startLine,
      endLine,
      content: selectedText,
      mimeType: guessMimeType(absPath, "selection"),
    };
    this.deps.postMessage({ type: "composerAddTag", tag });
  }

  async handleResolveDroppedAttachments(
    uris: string[],
    rawPaths: string[],
    handledNames: string[] = []
  ): Promise<void> {
    const resolvedPaths = resolveUrisToLocalPaths(uris, rawPaths);
    await this.attachFilesFromLocalPaths(resolvedPaths, handledNames);
  }

  async handleReadClipboardAttachments(
    fallbackPaths: string[],
    fallbackUris: string[],
    handledNames: string[]
  ): Promise<void> {
    const osPaths = await readOsClipboardFilePaths();
    const resolvedFallback = resolveUrisToLocalPaths(fallbackUris, fallbackPaths);
    const mergedRawPaths = Array.from(new Set([...osPaths, ...resolvedFallback]));
    if (mergedRawPaths.length === 0) {
      return;
    }
    await this.attachFilesFromLocalPaths(mergedRawPaths, handledNames);
  }

  async attachFilesFromLocalPaths(
    rawPaths: string[],
    handledNames: string[]
  ): Promise<void> {
    const uniquePaths = Array.from(new Set(rawPaths.map((p) => p.trim()).filter(Boolean)));
    if (uniquePaths.length === 0) return;

    const handledNameSet = new Set(handledNames.map((n) => n.toLowerCase()));
    const seenNormalizedPaths = new Set<string>();
    const config = vscode.workspace.getConfiguration("geminiCliChat");
    const maxImageBytes = config.get<number>("maxImageSizeMB", 5) * 1024 * 1024;
    const directoryPaths: string[] = [];

    for (const rawPath of uniquePaths) {
      const root = this.deps.getWorkspaceRoot();
      const targetPath =
        !path.isAbsolute(rawPath) && root ? path.resolve(root, rawPath) : rawPath;
      const normalizedKey =
        process.platform === "win32"
          ? path.normalize(targetPath).toLowerCase()
          : path.normalize(targetPath);
      if (seenNormalizedPaths.has(normalizedKey)) {
        continue;
      }
      seenNormalizedPaths.add(normalizedKey);

      const res = await readLocalFileAttachment(
        targetPath,
        maxImageBytes,
        handledNameSet.size > 0 ? handledNameSet : undefined
      );
      let outbound: ExtensionToWebviewMessage | null = null;
      if (res.kind === "skipped") {
        continue;
      } else if (res.kind === "image") {
        outbound = { type: "composerAddImage", image: res.image };
      } else if (res.kind === "tag") {
        outbound = { type: "composerAddTag", tag: res.tag };
      } else if (res.kind === "directory") {
        directoryPaths.push(path.resolve(res.fsPath));
      } else {
        this.deps.notifyError(res.message);
      }
      if (outbound) {
        if (this.deps.isWebviewReady()) {
          this.deps.postMessage(outbound);
        } else {
          this.pendingExplorerMessages.push(outbound);
        }
      }
    }

    if (directoryPaths.length > 0) {
      // Keep full folder paths rather than shortening to workspace-relative names
      const tokens = resolvePromptPathTokens([], directoryPaths);
      if (tokens.length > 0) {
        if (this.deps.isWebviewReady()) {
          this.deps.postMessage({ type: "insertPromptPaths", paths: tokens });
        } else {
          this.pendingPromptPaths.push(...tokens);
        }
      }
    }
  }
}
