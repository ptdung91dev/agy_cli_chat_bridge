import path from "node:path";
import { guessMimeByPathOrType } from "../shared/fileAttachment.js";
import type {
  AcpContentBlock,
  ContextTag,
  ImageAttachmentInput,
} from "../shared/types.js";

/**
 * ワークスペース内のファイル／フォルダパスを、Gemini CLI の `#resolvePrompt`
 * （`part.uri.slice("file://".length)`）互換の `file://` URI へ変換する。
 *
 * Windows では `file:///E:/foo` を送ると先頭スラッシュが残る（`/E:/foo`）ため、
 * 相対パス `file://relative/path` または `file://E:/foo` 形式を使用する。
 */
export function toGeminiResourceUri(
  relativePath: string,
  absolutePath: string,
  workspaceRoot?: string
): string {
  if (relativePath && !relativePath.startsWith("..") && !path.isAbsolute(relativePath)) {
    const posixRel = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
    return `file://${posixRel}`;
  }

  if (workspaceRoot && absolutePath) {
    const rel = path.relative(workspaceRoot, absolutePath);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return `file://${rel.replace(/\\/g, "/")}`;
    }
  }

  const normalizedAbs = (absolutePath || relativePath || "").replace(/\\/g, "/");
  // POSIX パスは '/' 始まり（file:///...）、Windows ドライブパスは 'E:/...' 始まり（file://E:/...）
  return `file://${normalizedAbs}`;
}

export function guessMimeType(
  filePath: string,
  kind: "file" | "folder" | "selection" | "embedded"
): string {
  if (kind === "folder") {
    return "inode/directory";
  }
  return guessMimeByPathOrType(filePath);
}

export function buildPromptBlocks(
  text: string,
  images: ImageAttachmentInput[],
  tags: ContextTag[],
  workspaceRoot?: string
): AcpContentBlock[] {
  const blocks: AcpContentBlock[] = [];
  const trimmed = text.trim();

  for (const tag of tags) {
    if (tag.kind === "embedded") {
      // サンドボックス／プロジェクト外でも動作するようファイル内容（PDF Base64 またはテキスト）を直接埋め込む
      const resourceUri = (tag.uri || tag.label || tag.relativePath || "file").replace(/\\/g, "/");
      if (tag.blob !== undefined) {
        blocks.push({
          type: "resource",
          resource: {
            uri: resourceUri,
            mimeType: tag.mimeType || "application/pdf",
            blob: tag.blob,
          },
        });
      } else if (tag.content !== undefined) {
        blocks.push({
          type: "resource",
          resource: {
            uri: resourceUri,
            mimeType: tag.mimeType || guessMimeType(tag.absolutePath || tag.label, "embedded"),
            text: tag.content,
          },
        });
      }
    } else if (tag.kind === "selection" && tag.content !== undefined) {
      const uri = toGeminiResourceUri(tag.relativePath, tag.absolutePath, workspaceRoot);
      const lineSuffix =
        tag.startLine !== undefined && tag.endLine !== undefined
          ? `#L${tag.startLine}-L${tag.endLine}`
          : "";
      blocks.push({
        type: "resource",
        resource: {
          uri: `${uri}${lineSuffix}`,
          mimeType: tag.mimeType || guessMimeType(tag.absolutePath, "selection"),
          text: tag.content,
        },
      });
    } else {
      const uri =
        tag.uri || toGeminiResourceUri(tag.relativePath, tag.absolutePath, workspaceRoot);
      blocks.push({
        type: "resource_link",
        uri,
        name: tag.label || tag.relativePath || "file",
        mimeType: tag.mimeType || guessMimeType(tag.absolutePath || tag.relativePath || "", tag.kind),
      });
    }
  }

  for (const img of images) {
    if (!img.data) continue;
    blocks.push({
      type: "image",
      mimeType: img.mimeType || "image/png",
      data: img.data,
    });
  }

  if (trimmed || blocks.length === 0) {
    blocks.push({
      type: "text",
      text: trimmed || text,
    });
  }

  return blocks;
}
