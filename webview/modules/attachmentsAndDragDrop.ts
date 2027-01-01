import type { ContextTag, ImageAttachmentInput } from "../../src/shared/types.js";
import { t } from "../../src/shared/i18n.js";
import {
  parseResourceUrlsJson,
  parseUriListText,
} from "../../src/shared/pathUtils.js";
import {
  classifyAttachmentKind,
  guessMimeByPathOrType,
  hasBinaryNullBytes,
  MAX_EMBEDDED_PDF_BYTES,
  MAX_EMBEDDED_TEXT_BYTES,
} from "../../src/shared/fileAttachment.js";
import { formatBytesBrief } from "../../src/shared/formatters.js";
import type { NoticeLevel, WebviewContext } from "./state.js";

export interface AttachmentsCallbacks {
  showActiveTabNotice: (message: string, level?: NoticeLevel) => void;
  closeModeMenu: () => void;
  closeModelMenu: () => void;
  closeTeamModelMenus: () => void;
  closeLangMenu: () => void;
}

export function createAttachmentsAndDragDropController(
  ctx: WebviewContext,
  callbacks: AttachmentsCallbacks
) {
  const { dom, state, post, getUiLocale, getTagDisplayIcon, openLightbox } = ctx;

  function extractTransferFiles(dt: DataTransfer | null): {
    files: File[];
    rawPaths: string[];
    uris: string[];
    hasDirectoryEntry: boolean;
    types: string[];
    textPlain: string;
  } {
    if (!dt) {
      return {
        files: [],
        rawPaths: [],
        uris: [],
        hasDirectoryEntry: false,
        types: [],
        textPlain: "",
      };
    }

    const files: File[] = [];
    const rawPaths: string[] = [];
    const seenFile = new Set<File>();
    let hasDirectoryEntry = false;

    const pushFile = (file: File) => {
      if (seenFile.has(file)) return;
      seenFile.add(file);
      files.push(file);
      const localPath = (file as File & { path?: string }).path;
      if (typeof localPath === "string" && localPath.trim()) {
        rawPaths.push(localPath.trim());
      }
    };

    if (dt.items) {
      for (let i = 0; i < dt.items.length; i++) {
        const item = dt.items[i] as DataTransferItem & {
          webkitGetAsEntry?: () => { isDirectory?: boolean } | null;
        };
        if (item.kind === "file") {
          const entry = item.webkitGetAsEntry?.();
          const f = item.getAsFile();
          if (entry?.isDirectory) {
            hasDirectoryEntry = true;
            const dirPath = (f as (File & { path?: string }) | null)?.path;
            if (typeof dirPath === "string" && dirPath.trim()) {
              rawPaths.push(dirPath.trim());
            }
            continue;
          }
          if (f) pushFile(f);
        }
      }
    }
    if (dt.files && !hasDirectoryEntry && files.length === 0) {
      for (let i = 0; i < dt.files.length; i++) {
        pushFile(dt.files[i]);
      }
    }

    const safeGetData = (format: string): string => {
      try {
        return dt.getData(format) || "";
      } catch {
        return "";
      }
    };

    const uris = Array.from(
      new Set([
        ...parseUriListText(safeGetData("application/vnd.code.uri-list")),
        ...parseUriListText(safeGetData("text/uri-list")),
        ...parseResourceUrlsJson(safeGetData("resourceurls")),
      ])
    );
    for (const codeFilePath of parseResourceUrlsJson(safeGetData("codefiles"))) {
      if (!rawPaths.includes(codeFilePath)) {
        rawPaths.push(codeFilePath);
      }
    }

    const types = Array.from(dt.types || []);
    const textPlain = safeGetData("text/plain");

    const hasVsCodeDragType = types.some((raw) => {
      const lower = raw.toLowerCase();
      return (
        lower === "application/vnd.code.uri-list" ||
        lower === "application/vnd.code.tree.explorer" ||
        lower === "resourceurls" ||
        lower === "codefiles" ||
        lower === "codeeditors"
      );
    });
    if (uris.length === 0 && rawPaths.length === 0 && hasVsCodeDragType && textPlain.trim()) {
      for (const line of parseUriListText(textPlain)) {
        if (/^(file|vscode-remote|vscode-vfs):/i.test(line)) {
          uris.push(line);
        } else {
          rawPaths.push(line);
        }
      }
    }

    return {
      files,
      rawPaths,
      uris,
      hasDirectoryEntry,
      types,
      textPlain,
    };
  }

  function setDropOverlayVisible(visible: boolean): void {
    dom.dropOverlay.classList.toggle("hidden", !visible);
    dom.appShell.classList.toggle("drag-over", visible);
  }

  function clearDropState(): void {
    state.dragCounter = 0;
    setDropOverlayVisible(false);
  }

  function hasDraggedFiles(e: DragEvent): boolean {
    const dt = e.dataTransfer;
    if (!dt) return false;
    const hasMatchingType = Array.from(dt.types || []).some((raw) => {
      const lower = raw.toLowerCase();
      return (
        lower === "files" ||
        lower === "application/vnd.code.uri-list" ||
        lower === "text/uri-list" ||
        lower === "resourceurls" ||
        lower === "codefiles" ||
        lower === "application/vnd.code.tree.explorer"
      );
    });
    if (hasMatchingType) return true;
    return Array.from(dt.items || []).some((item) => item.kind === "file");
  }

  function readFileAsBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => {
        const loc = getUiLocale();
        reject(
          new Error(
            loc === "vi"
              ? `Không đọc được file '${file.name}'.`
              : loc === "ja"
              ? `ファイル '${file.name}' を読み込めませんでした。`
              : `Failed to read file '${file.name}'.`
          )
        );
      };
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        const idx = dataUrl.indexOf(",");
        resolve(idx >= 0 ? dataUrl.slice(idx + 1) : "");
      };
      reader.readAsDataURL(file);
    });
  }

  async function addFileAttachments(files: File[]): Promise<void> {
    const imageFiles: File[] = [];

    for (const file of files) {
      const kind = classifyAttachmentKind(file.name, file.type);
      if (kind === "image") {
        imageFiles.push(file);
        continue;
      }

      const localPath = (file as File & { path?: string }).path?.trim() || file.name;
      const idSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      if (kind === "pdf") {
        if (file.size > MAX_EMBEDDED_PDF_BYTES) {
          const loc = getUiLocale();
          callbacks.showActiveTabNotice(
            loc === "vi"
              ? `PDF '${file.name}' vượt giới hạn 15MB nên không thể đính kèm.`
              : loc === "ja"
              ? `PDF '${file.name}' は上限 (15MB) を超えているため添付できません。`
              : `PDF '${file.name}' exceeds the 15MB limit and cannot be attached.`
          );
          continue;
        }
        try {
          const blob = await readFileAsBase64(file);
          addContextTag({
            id: `emb:${file.name}:${file.size}:${idSuffix}`,
            kind: "embedded",
            label: file.name || "document.pdf",
            relativePath: localPath || "document.pdf",
            absolutePath: localPath || "document.pdf",
            mimeType: "application/pdf",
            blob,
            sizeBytes: file.size,
          });
        } catch (err) {
          const loc = getUiLocale();
          callbacks.showActiveTabNotice(
            err instanceof Error
              ? err.message
              : loc === "vi"
                ? `Không đọc được PDF '${file.name}'.`
                : loc === "ja"
                  ? `PDF '${file.name}' を読み込めませんでした。`
                  : `Failed to read PDF '${file.name}'.`
          );
        }
        continue;
      }

      if (kind === "text") {
        if (file.size > MAX_EMBEDDED_TEXT_BYTES) {
          const loc = getUiLocale();
          callbacks.showActiveTabNotice(
            loc === "vi"
              ? `File văn bản '${file.name}' vượt giới hạn 1MB nên không thể đính kèm.`
              : loc === "ja"
              ? `テキストファイル '${file.name}' は上限 (1MB) を超えているため添付できません。`
              : `Text file '${file.name}' exceeds the 1MB limit and cannot be attached.`
          );
          continue;
        }
        try {
          const headBytes = new Uint8Array(await file.slice(0, 8192).arrayBuffer());
          if (hasBinaryNullBytes(headBytes)) {
            const loc = getUiLocale();
            callbacks.showActiveTabNotice(
              loc === "vi"
                ? `File '${file.name}' là file nhị phân nên không hỗ trợ đính kèm trực tiếp.`
                : loc === "ja"
                  ? `ファイル '${file.name}' はバイナリ形式のため直接添付に対応していません。`
                  : `File '${file.name}' is binary and cannot be attached directly.`
            );
            continue;
          }
          const content = await file.text();
          addContextTag({
            id: `emb:${file.name}:${file.size}:${idSuffix}`,
            kind: "embedded",
            label: file.name || "file.txt",
            relativePath: localPath || "file.txt",
            absolutePath: localPath || "file.txt",
            mimeType: guessMimeByPathOrType(file.name, file.type),
            content,
            sizeBytes: file.size,
          });
        } catch (err) {
          const loc = getUiLocale();
          callbacks.showActiveTabNotice(
            err instanceof Error
              ? err.message
              : loc === "vi"
                ? `Không đọc được file '${file.name}'.`
                : loc === "ja"
                  ? `ファイル '${file.name}' を読み込めませんでした。`
                  : `Failed to read file '${file.name}'.`
          );
        }
        continue;
      }

      {
        const loc = getUiLocale();
        callbacks.showActiveTabNotice(
          loc === "vi"
            ? `File '${file.name}' không thuộc định dạng hỗ trợ đính kèm trực tiếp (ảnh, PDF, văn bản).`
            : loc === "ja"
              ? `ファイル '${file.name}' は直接添付（画像・PDF・テキスト）に対応していない形式です。`
              : `File '${file.name}' is not supported for direct attachment (images, PDF, text).`
        );
      }
    }

    if (imageFiles.length > 0) {
      await addImageFiles(imageFiles);
    }
  }

  async function addImageFiles(files: File[]): Promise<void> {
    const maxBytes = state.maxImageSizeMB * 1024 * 1024;
    for (const file of files) {
      try {
        const processed = await readAndOptimizeImage(file, maxBytes);
        state.pendingImages.push(processed);
      } catch (err) {
        const loc = getUiLocale();
        callbacks.showActiveTabNotice(
          err instanceof Error
            ? err.message
            : loc === "vi"
            ? "Không đọc được file ảnh."
            : loc === "ja"
            ? "画像ファイルを読み込めませんでした。"
            : "Failed to read image file."
        );
      }
    }
    renderAttachmentTray();
  }

  function readAndOptimizeImage(
    file: File,
    maxBytes: number
  ): Promise<ImageAttachmentInput> {
    return new Promise((resolve, reject) => {
      const loc = getUiLocale();
      const reader = new FileReader();
      reader.onerror = () =>
        reject(
          new Error(
            loc === "vi"
              ? `Không đọc được ảnh '${file.name}'.`
              : loc === "ja"
              ? `画像 ${file.name} を読み込めませんでした。`
              : `Failed to read image '${file.name}'.`
          )
        );
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        const base64Part = dataUrl.split(",")[1] || "";
        const approxBytes = Math.floor((base64Part.length * 3) / 4);

        if (approxBytes <= maxBytes) {
          resolve({
            id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            name: file.name || "pasted-image.png",
            mimeType: guessMimeByPathOrType(file.name || "pasted-image.png", file.type),
            data: base64Part,
            sizeBytes: approxBytes,
          });
          return;
        }

        // Resize and JPEG-compress via Canvas when exceeding the size limit
        const img = new Image();
        img.onerror = () =>
          reject(
            new Error(
              loc === "vi"
                ? `Ảnh '${file.name}' vượt giới hạn ${state.maxImageSizeMB}MB.`
                : loc === "ja"
                ? `画像 ${file.name} は上限 ${state.maxImageSizeMB}MB を超えています。`
                : `Image '${file.name}' exceeds the ${state.maxImageSizeMB}MB limit.`
            )
          );
        img.onload = () => {
          const maxDim = 1920;
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const canvasCtx = canvas.getContext("2d");
          if (!canvasCtx) {
            reject(
              new Error(
                loc === "vi"
                  ? "Không khởi tạo được Canvas để nén ảnh."
                  : loc === "ja"
                  ? "画像圧縮用の Canvas を初期化できませんでした。"
                  : "Failed to initialize Canvas for image compression."
              )
            );
            return;
          }
          canvasCtx.drawImage(img, 0, 0, w, h);
          const compressedUrl = canvas.toDataURL("image/jpeg", 0.85);
          const compressedBase64 = compressedUrl.split(",")[1] || "";
          const compressedBytes = Math.floor((compressedBase64.length * 3) / 4);
          if (compressedBytes > maxBytes) {
            reject(
              new Error(
                loc === "vi"
                  ? `Ảnh '${file.name}' sau khi nén vẫn vượt ${state.maxImageSizeMB}MB.`
                  : loc === "ja"
                  ? `画像 ${file.name} は圧縮後も上限 ${state.maxImageSizeMB}MB を超えています。`
                  : `Image '${file.name}' still exceeds ${state.maxImageSizeMB}MB after compression.`
              )
            );
            return;
          }
          resolve({
            id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            name: file.name || "pasted-image.jpg",
            mimeType: "image/jpeg",
            data: compressedBase64,
            sizeBytes: compressedBytes,
          });
        };
        img.src = dataUrl;
      };
      reader.readAsDataURL(file);
    });
  }

  function addContextTag(tag: ContextTag): void {
    if (state.pendingTags.some((item) => item.id === tag.id)) return;
    if (
      tag.kind === "embedded" &&
      /^([a-zA-Z]:[\\/]|\/)/.test(tag.absolutePath)
    ) {
      const existingIdx = state.pendingTags.findIndex(
        (item) => item.kind === "embedded" && item.absolutePath === tag.absolutePath
      );
      if (existingIdx >= 0) {
        state.pendingTags[existingIdx] = tag;
        renderAttachmentTray();
        return;
      }
    }
    state.pendingTags.push(tag);
    renderAttachmentTray();
  }

  function renderAttachmentTray(): void {
    if (state.pendingImages.length === 0 && state.pendingTags.length === 0) {
      dom.attachmentTray.classList.add("hidden");
      dom.attachmentTray.innerHTML = "";
      return;
    }

    dom.attachmentTray.innerHTML = "";
    dom.attachmentTray.classList.remove("hidden");

    for (const img of state.pendingImages) {
      const wrap = document.createElement("div");
      wrap.className = "tray-thumb-wrap";
      const imageEl = document.createElement("img");
      imageEl.className = "tray-thumb";
      imageEl.src = `data:${img.mimeType};base64,${img.data}`;
      imageEl.title = img.name;
      imageEl.addEventListener("click", () => openLightbox(imageEl.src));

      const rm = document.createElement("button");
      rm.className = "tray-remove";
      rm.type = "button";
      rm.textContent = "×";
      rm.addEventListener("click", () => {
        state.pendingImages = state.pendingImages.filter((i) => i.id !== img.id);
        renderAttachmentTray();
      });

      wrap.append(imageEl, rm);
      dom.attachmentTray.appendChild(wrap);
    }

    for (const tag of state.pendingTags) {
      const pill = document.createElement("span");
      pill.className = "tray-pill";
      const icon = getTagDisplayIcon(tag);
      const sizeNote = tag.kind === "embedded" ? formatBytesBrief(tag.sizeBytes) : "";
      const label = document.createElement("span");
      label.className = "tray-pill-label";
      label.textContent = sizeNote
        ? `${icon} ${tag.label} (${sizeNote})`
        : `${icon} ${tag.label}`;
      label.title =
        tag.kind === "embedded"
          ? `${getUiLocale() === "vi" ? "Đính kèm trực tiếp" : getUiLocale() === "ja" ? "直接添付" : "Attached"}: ${tag.relativePath}${sizeNote ? ` (${sizeNote})` : ""}`
          : tag.relativePath;

      const rm = document.createElement("button");
      rm.className = "tray-remove";
      rm.type = "button";
      rm.textContent = "×";
      rm.addEventListener("click", () => {
        state.pendingTags = state.pendingTags.filter((item) => item.id !== tag.id);
        renderAttachmentTray();
      });

      pill.append(label, rm);
      dom.attachmentTray.appendChild(pill);
    }
  }

  function bindEvents(): void {
    dom.promptInput.addEventListener("paste", (e: ClipboardEvent) => {
      const data = extractTransferFiles(e.clipboardData);

      const handledNames: string[] = [];
      if (data.files.length > 0) {
        e.preventDefault();
        for (const f of data.files) {
          if (f.name) handledNames.push(f.name);
        }
        void addFileAttachments(data.files);
      }

      const localUris = data.uris.filter((u) =>
        /^(file|vscode-remote|vscode-vfs):/i.test(u)
      );
      const hasFileSignal =
        data.files.length > 0 ||
        localUris.length > 0 ||
        data.types.some((raw) => {
          const lower = raw.toLowerCase();
          return (
            lower === "files" ||
            lower === "codefiles" ||
            lower === "application/vnd.code.uri-list" ||
            lower === "resourceurls"
          );
        });
      if (hasFileSignal) {
        e.preventDefault();
      }

      if (hasFileSignal || data.textPlain === "") {
        post({
          type: "readClipboardAttachments",
          fallbackPaths: data.rawPaths,
          fallbackUris: localUris,
          handledNames,
        });
      }
    });

    window.addEventListener("dragenter", (e) => {
      if (hasDraggedFiles(e)) {
        e.preventDefault();
        state.dragCounter++;
        setDropOverlayVisible(true);
      }
    });

    window.addEventListener("dragover", (e) => {
      if (hasDraggedFiles(e)) {
        e.preventDefault();
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = "copy";
        }
        setDropOverlayVisible(true);
      }
    });

    window.addEventListener("dragleave", (e) => {
      if (!hasDraggedFiles(e)) return;
      state.dragCounter = Math.max(0, state.dragCounter - 1);
      if (e.relatedTarget === null || !document.documentElement.contains(e.relatedTarget as Node)) {
        clearDropState();
        return;
      }
      if (state.dragCounter === 0) {
        setDropOverlayVisible(false);
      }
    });

    window.addEventListener("drop", (e) => {
      clearDropState();
      if (!hasDraggedFiles(e)) return;

      e.preventDefault();
      e.stopPropagation();
      const data = extractTransferFiles(e.dataTransfer);
      const handledNames: string[] = [];
      if (data.files.length > 0) {
        for (const f of data.files) {
          if (f.name) handledNames.push(f.name);
        }
        void addFileAttachments(data.files);
      }

      const hasUnhandledTargets =
        data.files.length === 0
          ? data.uris.length > 0 || data.rawPaths.length > 0
          : data.hasDirectoryEntry ||
            data.uris.length > 0 ||
            data.rawPaths.length > data.files.length;

      if (hasUnhandledTargets && (data.uris.length > 0 || data.rawPaths.length > 0)) {
        post({
          type: "resolveDroppedAttachments",
          uris: data.uris,
          rawPaths: data.rawPaths,
          handledNames,
        });
      } else if (data.hasDirectoryEntry && data.uris.length === 0 && data.rawPaths.length === 0) {
        callbacks.showActiveTabNotice(t(getUiLocale(), "folderEmbedError"));
      }
    });

    window.addEventListener("dragend", clearDropState);
    window.addEventListener("blur", clearDropState);

    dom.btnAttachMenu.addEventListener("click", (e) => {
      e.stopPropagation();
      callbacks.closeModeMenu();
      callbacks.closeModelMenu();
      callbacks.closeTeamModelMenus();
      callbacks.closeLangMenu();
      dom.attachMenu.classList.toggle("hidden");
    });

    dom.btnPickImage.addEventListener("click", () => {
      dom.attachMenu.classList.add("hidden");
      dom.imageFileInput.click();
    });

    dom.btnAttachActive.addEventListener("click", () => {
      dom.attachMenu.classList.add("hidden");
      post({ type: "attachActiveFile" });
    });

    dom.btnAttachSelection.addEventListener("click", () => {
      dom.attachMenu.classList.add("hidden");
      post({ type: "attachSelection" });
    });

    dom.imageFileInput.addEventListener("change", () => {
      const files = Array.from(dom.imageFileInput.files || []);
      if (files.length > 0) {
        void addFileAttachments(files);
      }
      dom.imageFileInput.value = "";
    });
  }

  return {
    addContextTag,
    renderAttachmentTray,
    bindEvents,
  };
}
