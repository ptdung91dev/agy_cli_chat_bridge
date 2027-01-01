import fs from "node:fs";
import path from "node:path";
import type { ContextTag, ImageAttachmentInput } from "../../shared/types.js";
import type { RunAttachmentRef } from "../types.js";

const IMAGE_EXT_BY_MIME: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/bmp": ".bmp",
  "image/avif": ".avif",
  "image/svg+xml": ".svg",
  "image/x-icon": ".ico",
  "application/pdf": ".pdf",
};

function sanitizeAttachmentFileName(
  rawName: string | undefined,
  fallbackExt: string,
  preferredMimeExt?: string
): string {
  const normalized = String(rawName || "").replace(/\\/g, "/");
  const base = path.posix.basename(normalized).trim();
  const rawExt = path.posix.extname(base).toLowerCase().replace(/[^a-z0-9.]/g, "");
  const stemRaw = rawExt ? base.slice(0, -rawExt.length) : base;
  const stem = stemRaw
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 64);
  const safeStem = stem || "attachment";
  const hasValidRawExt = Boolean(rawExt && /^\.[a-z0-9]{1,8}$/.test(rawExt));
  let ext = hasValidRawExt ? rawExt : fallbackExt;
  if (preferredMimeExt) {
    const extMatchesMime =
      ext === preferredMimeExt || (preferredMimeExt === ".jpg" && ext === ".jpeg");
    if (!extMatchesMime) {
      ext = preferredMimeExt;
    }
  }
  return `${safeStem}${ext}`;
}

export function materializeRunAttachments(
  runDir: string,
  images?: ImageAttachmentInput[],
  tags?: ContextTag[]
): RunAttachmentRef[] {
  const imgList = Array.isArray(images) ? images : [];
  const tagList = Array.isArray(tags) ? tags : [];
  if (imgList.length === 0 && tagList.length === 0) return [];

  const refs: RunAttachmentRef[] = [];
  const attachDir = path.join(runDir, "attachments");
  let attachDirCreated = false;
  const ensureAttachDir = () => {
    if (!attachDirCreated) {
      fs.mkdirSync(attachDir, { recursive: true });
      attachDirCreated = true;
    }
  };

  let fileIdx = 0;
  const nextPrefixedPath = (
    rawName: string | undefined,
    fallbackExt: string,
    preferredMimeExt?: string
  ) => {
    fileIdx += 1;
    const prefix = String(fileIdx).padStart(2, "0");
    const safeName = `${prefix}-${sanitizeAttachmentFileName(rawName, fallbackExt, preferredMimeExt)}`;
    const savedAbsPath = path.resolve(attachDir, safeName);
    const relCheck = path.relative(path.resolve(attachDir), savedAbsPath);
    if (!relCheck || relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
      throw new Error(`Invalid attachment path resolved for '${rawName ?? ""}'`);
    }
    return { safeName, savedAbsPath };
  };

  for (const img of imgList) {
    if (!img || typeof img.data !== "string" || !img.data.trim()) continue;
    ensureAttachDir();
    const mime = typeof img.mimeType === "string" ? img.mimeType.trim().toLowerCase() : "";
    const mimeExt = IMAGE_EXT_BY_MIME[mime];
    const fallbackExt = mimeExt || ".png";
    const { safeName, savedAbsPath } = nextPrefixedPath(img.name, fallbackExt, mimeExt);
    const cleanBase64 = img.data.replace(/^data:[^;]+;base64,/i, "").trim();
    fs.writeFileSync(savedAbsPath, Buffer.from(cleanBase64, "base64"));
    refs.push({
      kind: "image",
      name: img.name || safeName,
      path: savedAbsPath,
      ...(img.mimeType ? { mimeType: img.mimeType } : {}),
    });
  }

  for (const tag of tagList) {
    if (!tag) continue;
    const mime = typeof tag.mimeType === "string" ? tag.mimeType.trim().toLowerCase() : "";
    if (tag.kind === "embedded" && typeof tag.blob === "string" && tag.blob.trim()) {
      ensureAttachDir();
      const mimeExt = IMAGE_EXT_BY_MIME[mime];
      const fallbackExt = mimeExt || ".bin";
      const { safeName, savedAbsPath } = nextPrefixedPath(
        tag.label || tag.relativePath || tag.absolutePath,
        fallbackExt,
        mimeExt
      );
      const cleanBase64 = tag.blob.replace(/^data:[^;]+;base64,/i, "").trim();
      fs.writeFileSync(savedAbsPath, Buffer.from(cleanBase64, "base64"));
      refs.push({
        kind: "embedded",
        name: tag.label || safeName,
        path: savedAbsPath,
        ...(tag.mimeType ? { mimeType: tag.mimeType } : {}),
      });
    } else if (tag.kind === "embedded" && typeof tag.content === "string") {
      ensureAttachDir();
      const { safeName, savedAbsPath } = nextPrefixedPath(
        tag.label || tag.relativePath || tag.absolutePath,
        ".txt"
      );
      fs.writeFileSync(savedAbsPath, tag.content, "utf8");
      refs.push({
        kind: "embedded",
        name: tag.label || safeName,
        path: savedAbsPath,
        ...(tag.mimeType ? { mimeType: tag.mimeType } : {}),
      });
    } else if (tag.kind === "selection") {
      const rangeNote =
        tag.startLine != null || tag.endLine != null
          ? `lines ${tag.startLine ?? "?"}-${tag.endLine ?? "?"}`
          : undefined;
      if (tag.absolutePath && tag.absolutePath.trim()) {
        refs.push({
          kind: "selection",
          name: tag.label || tag.relativePath || path.basename(tag.absolutePath),
          path: tag.absolutePath,
          ...(tag.mimeType ? { mimeType: tag.mimeType } : {}),
          ...(rangeNote ? { note: rangeNote } : {}),
        });
      } else if (typeof tag.content === "string") {
        ensureAttachDir();
        const { safeName, savedAbsPath } = nextPrefixedPath(
          tag.label || tag.relativePath || "selection.txt",
          ".txt"
        );
        fs.writeFileSync(savedAbsPath, tag.content, "utf8");
        refs.push({
          kind: "selection",
          name: tag.label || safeName,
          path: savedAbsPath,
          ...(tag.mimeType ? { mimeType: tag.mimeType } : {}),
          ...(rangeNote ? { note: rangeNote } : {}),
        });
      }
    } else {
      const refPath = (tag.absolutePath || tag.relativePath || "").trim();
      if (!refPath) continue;
      refs.push({
        kind: tag.kind === "folder" ? "folder" : "file",
        name: tag.label || tag.relativePath || path.basename(refPath),
        path: refPath,
        ...(tag.mimeType ? { mimeType: tag.mimeType } : {}),
      });
    }
  }

  return refs;
}

export function formatRunAttachmentsBlock(attachments?: RunAttachmentRef[]): string {
  if (!Array.isArray(attachments) || attachments.length === 0) return "";
  const lines = [
    "Attached user files/images (IMPORTANT: inspect attached images/files with read_file before analyzing or verifying):",
  ];
  for (const att of attachments) {
    const noteSuffix = att.note ? ` (${att.note})` : "";
    lines.push(`- [${att.kind}] ${att.name}${noteSuffix} -> ${att.path}`);
  }
  return lines.join("\n");
}
