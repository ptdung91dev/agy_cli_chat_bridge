/** 拡張ホストと Webview 双方で利用するファイル種別判定・埋め込み上限ヘルパー */

export const MAX_EMBEDDED_PDF_BYTES = 15 * 1024 * 1024;
export const MAX_EMBEDDED_TEXT_BYTES = 1 * 1024 * 1024;

const IMAGE_MIME_MAP: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
};

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".ts": "text/typescript",
  ".tsx": "text/typescript",
  ".mts": "text/typescript",
  ".cts": "text/typescript",
  ".js": "text/javascript",
  ".jsx": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".json": "application/json",
  ".md": "text/markdown",
  ".mdx": "text/markdown",
  ".css": "text/css",
  ".html": "text/html",
  ".htm": "text/html",
  ".xml": "application/xml",
  ".csv": "text/csv",
  ".py": "text/x-python",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
  ".sql": "text/plain",
  ".sh": "text/plain",
  ".ps1": "text/plain",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".env": "text/plain",
  ".ini": "text/plain",
  ".toml": "text/plain",
  ".conf": "text/plain",
};

const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".mdx",
  ".json",
  ".jsonc",
  ".jsonl",
  ".yaml",
  ".yml",
  ".xml",
  ".csv",
  ".tsv",
  ".log",
  ".env",
  ".ini",
  ".cfg",
  ".conf",
  ".toml",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".rb",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".c",
  ".cpp",
  ".h",
  ".hpp",
  ".cs",
  ".php",
  ".swift",
  ".sql",
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".bat",
  ".cmd",
  ".css",
  ".scss",
  ".less",
  ".html",
  ".htm",
  ".vue",
  ".svelte",
  ".astro",
  ".prisma",
  ".graphql",
  ".gql",
  ".dockerfile",
  ".gitignore",
]);

export type AttachmentFileKind = "image" | "pdf" | "text" | "binary_unsupported";

export function getLowerExtension(fileNameOrPath: string): string {
  const normalized = (fileNameOrPath || "").replace(/\\/g, "/");
  const base = normalized.split("/").pop() || "";
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx < 0) return "";
  return base.slice(dotIdx).toLowerCase();
}

export function guessMimeByPathOrType(
  fileNameOrPath: string,
  declaredMime?: string
): string {
  const cleanDeclared = (declaredMime || "").split(";")[0].trim().toLowerCase();
  if (cleanDeclared) return cleanDeclared;
  const ext = getLowerExtension(fileNameOrPath);
  if (IMAGE_MIME_MAP[ext]) return IMAGE_MIME_MAP[ext];
  if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  return "text/plain";
}

export function classifyAttachmentKind(
  fileNameOrPath: string,
  declaredMime?: string
): AttachmentFileKind {
  const mime = (declaredMime || "").split(";")[0].trim().toLowerCase();
  const ext = getLowerExtension(fileNameOrPath);

  if (mime.startsWith("image/") || Boolean(IMAGE_MIME_MAP[ext])) {
    return "image";
  }
  if (mime === "application/pdf" || ext === ".pdf") {
    return "pdf";
  }
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/javascript" ||
    mime === "application/typescript" ||
    TEXT_EXTENSIONS.has(ext) ||
    ext === ""
  ) {
    return "text";
  }
  return "binary_unsupported";
}

/**
 * バイナリデータ混入チェック（先頭 8KB に NUL バイトが含まれる場合はテキストではないと判定）。
 */
export function hasBinaryNullBytes(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 8192);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}
