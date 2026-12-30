import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyAttachmentKind,
  guessMimeByPathOrType,
  hasBinaryNullBytes,
  MAX_EMBEDDED_PDF_BYTES,
  MAX_EMBEDDED_TEXT_BYTES,
} from "../shared/fileAttachment.js";
import type { ContextTag, ImageAttachmentInput } from "../shared/types.js";
export {
  insertPathsIntoPromptText,
  parseResourceUrlsJson,
  parseUriListText,
} from "../shared/pathUtils.js";

const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
  ".svg",
  ".avif",
]);

/**
 * `file://` URI または OS パス文字列をローカルファイルシステムパスへ変換する。
 * `vscode-resource:` や `http(s):` などローカルファイル以外の URI は除外する。
 */
export function uriOrPathToFsPath(
  input: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  const trimmed = (input || "").trim().replace(/^"(.*)"$/, "$1");
  if (!trimmed) return null;

  if (/^file:\/\//i.test(trimmed)) {
    try {
      const converted = fileURLToPath(trimmed);
      if (converted) return converted;
    } catch {
      // file:///c%3A/... など特殊な URL エンコード時は手動パースへフォールバックする
    }
    try {
      const u = new URL(trimmed);
      let decoded = decodeURIComponent(u.pathname || "");
      if (platform === "win32" && /^\/[a-zA-Z]:/.test(decoded)) {
        decoded = decoded.slice(1);
      }
      if (u.host && platform === "win32") {
        return `\\\\${u.host}${decoded.replace(/\//g, "\\")}`;
      }
      return decoded || null;
    } catch {
      return null;
    }
  }

  // `http://`, `https://`, `untitled:`, `vscode-webview://` 等の非ファイル URI は無視する
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return null;
  }

  return trimmed;
}

/**
 * ファイル／フォルダの OS パスをプロンプト入力欄向けの読みやすいパス表記へ整形する。
 * - ワークスペース内の場合: `/` 区切りの相対パス
 * - ワークスペース外の場合: `/` 区切りの絶対パス
 * - パス内に空白文字を含む場合はトークン境界が崩れないよう `"..."` で囲む
 */
export function formatPromptPathToken(
  fsPath: string,
  workspaceRoot?: string
): string {
  const trimmed = (fsPath || "").trim();
  if (!trimmed) return "";

  let displayPath = trimmed;
  if (workspaceRoot) {
    const rel = path.relative(workspaceRoot, trimmed);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      displayPath = rel;
    }
  }

  const normalized = displayPath.replace(/\\/g, "/");
  if (/\s/.test(normalized)) {
    return `"${normalized}"`;
  }
  return normalized;
}

/**
 * 拡張子から画像ファイルかどうかを判定する。
 */
export function isImageFilePath(filePath: string): boolean {
  const ext = path.extname(filePath || "").toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

/**
 * 複数の URI／生パス文字列を重複なしの整形済みプロンプトパストークン配列へ解決する。
 */
export function resolvePromptPathTokens(
  uris: readonly string[],
  rawPaths: readonly string[],
  workspaceRoot?: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();

  for (const candidate of [...uris, ...rawPaths]) {
    const fsPath = uriOrPathToFsPath(candidate, platform);
    if (!fsPath) continue;
    const token = formatPromptPathToken(fsPath, workspaceRoot);
    if (!token || seen.has(token)) continue;
    seen.add(token);
    tokens.push(token);
  }
  return tokens;
}

let activeClipboardRead: Promise<string[]> | null = null;

/**
 * OS クリップボード上のファイル／フォルダドロップリスト (`CF_HDROP` 等) を読み取る。
 * テキストコピー時や取得失敗時は空配列を返す。同時呼び出しは 1 本へ集約する。
 */
export async function readOsClipboardFilePaths(): Promise<string[]> {
  if (process.platform !== "win32") {
    return [];
  }
  if (activeClipboardRead) {
    return activeClipboardRead;
  }

  activeClipboardRead = new Promise<string[]>((resolve) => {
    execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-Command",
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $list = [System.Windows.Forms.Clipboard]::GetFileDropList(); if ($list -and $list.Count -gt 0) { @($list) | ConvertTo-Json -Compress }",
      ],
      {
        encoding: "utf8",
        timeout: 2500,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout) => {
        activeClipboardRead = null;
        if (err || !stdout || !stdout.trim()) {
          resolve([]);
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim());
          const items = Array.isArray(parsed) ? parsed : [parsed];
          resolve(
            items
              .map((x) => (typeof x === "string" ? x.trim() : ""))
              .filter(Boolean)
          );
        } catch {
          resolve([]);
        }
      }
    );
  });

  return activeClipboardRead;
}

export type LocalAttachmentReadResult =
  | { kind: "image"; image: ImageAttachmentInput }
  | { kind: "tag"; tag: ContextTag }
  | { kind: "directory"; fsPath: string }
  | { kind: "skipped" }
  | { kind: "error"; message: string };

/**
 * ローカルファイルシステム上のファイルを直接読み込み、サンドボックス環境でも動作する
 * インライン添付（画像 / PDF blob / テキスト埋め込み）へ変換する。
 */
export async function readLocalFileAttachment(
  fsPath: string,
  maxImageBytes: number,
  skipFileIfBasenameIn?: Set<string>
): Promise<LocalAttachmentReadResult> {
  const fileName = path.basename(fsPath) || fsPath;
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(fsPath);
  } catch {
    return {
      kind: "error",
      message: `Unable to read file '${fileName}'.`,
    };
  }

  if (stat.isDirectory()) {
    return { kind: "directory", fsPath };
  }
  if (!stat.isFile()) {
    return {
      kind: "error",
      message: `'${fileName}' is not a regular file and cannot be attached directly.`,
    };
  }
  if (skipFileIfBasenameIn?.has(fileName.toLowerCase())) {
    return { kind: "skipped" };
  }

  const fileKind = classifyAttachmentKind(fileName);
  const idSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  const readBufferSafely = async (): Promise<Buffer | null> => {
    try {
      return await fs.promises.readFile(fsPath);
    } catch {
      return null;
    }
  };

  if (fileKind === "image") {
    if (stat.size > maxImageBytes) {
      const limitMb = Math.round((maxImageBytes / (1024 * 1024)) * 10) / 10;
      return {
        kind: "error",
        message: `Image '${fileName}' exceeds the size limit (${limitMb}MB).`,
      };
    }
    const buf = await readBufferSafely();
    if (!buf) {
      return {
        kind: "error",
        message: `Unable to read image '${fileName}' (check permissions or file lock).`,
      };
    }
    return {
      kind: "image",
      image: {
        id: `img-${idSuffix}`,
        name: fileName,
        mimeType: guessMimeByPathOrType(fileName),
        data: buf.toString("base64"),
        sizeBytes: stat.size,
      },
    };
  }

  if (fileKind === "pdf") {
    if (stat.size > MAX_EMBEDDED_PDF_BYTES) {
      return {
        kind: "error",
        message: `PDF '${fileName}' exceeds the size limit (15MB) and cannot be attached directly.`,
      };
    }
    const buf = await readBufferSafely();
    if (!buf) {
      return {
        kind: "error",
        message: `Unable to read PDF '${fileName}' (it may be open in another app).`,
      };
    }
    return {
      kind: "tag",
      tag: {
        id: `emb:${fileName}:${stat.size}:${idSuffix}`,
        kind: "embedded",
        label: fileName,
        relativePath: fsPath,
        absolutePath: fsPath,
        mimeType: "application/pdf",
        blob: buf.toString("base64"),
        sizeBytes: stat.size,
      },
    };
  }

  if (fileKind === "text") {
    if (stat.size > MAX_EMBEDDED_TEXT_BYTES) {
      return {
        kind: "error",
        message: `Text file '${fileName}' exceeds the size limit (1MB) and cannot be attached directly.`,
      };
    }
    const buf = await readBufferSafely();
    if (!buf) {
      return {
        kind: "error",
        message: `Unable to read file '${fileName}' (check permissions or file lock).`,
      };
    }
    if (hasBinaryNullBytes(buf)) {
      return {
        kind: "error",
        message: `File '${fileName}' is binary and cannot be attached directly (only images, PDFs, and text are supported).`,
      };
    }
    return {
      kind: "tag",
      tag: {
        id: `emb:${fileName}:${stat.size}:${idSuffix}`,
        kind: "embedded",
        label: fileName,
        relativePath: fsPath,
        absolutePath: fsPath,
        mimeType: guessMimeByPathOrType(fileName),
        content: buf.toString("utf8"),
        sizeBytes: stat.size,
      },
    };
  }

  return {
    kind: "error",
    message: `File '${fileName}' is not a supported format for direct attachment (images, PDFs, and text only).`,
  };
}
