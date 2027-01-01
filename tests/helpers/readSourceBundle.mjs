import fs from "node:fs";
import path from "node:path";

const CSS_IMPORT_RE =
  /@import\s+(?:url\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s]+))\s*\)|"([^"]+)"|'([^']+)')\s*[^;]*;/g;

const DEFAULT_CODE_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

/**
 * Remove CSS block comments while preserving line count structure where not needed for matching.
 * @param {string} css
 * @returns {string}
 */
function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * Recursively expand local `@import` rules inside a CSS file in exact cascade order.
 * External URLs (`http:`, `https:`, `data:`) and duplicate/cyclic imports are skipped.
 * @param {string} entryPath
 * @param {Set<string>} [visited]
 * @returns {string}
 */
export function readCssWithImports(entryPath, visited = new Set()) {
  const absPath = path.resolve(entryPath);
  if (visited.has(absPath)) {
    return "";
  }
  visited.add(absPath);

  const raw = fs.readFileSync(absPath, "utf8");
  const baseDir = path.dirname(absPath);
  const parts = [];
  const uncommented = stripCssComments(raw);
  let lastIndex = 0;

  CSS_IMPORT_RE.lastIndex = 0;
  let match;
  while ((match = CSS_IMPORT_RE.exec(uncommented)) !== null) {
    const importRef = (match[1] || match[2] || match[3] || match[4] || match[5] || "").trim();
    if (!importRef || /^(?:https?:|data:|\/\/)/i.test(importRef)) {
      continue;
    }

    if (match.index > lastIndex) {
      parts.push(uncommented.slice(lastIndex, match.index));
    }

    const resolved = path.resolve(baseDir, importRef);
    parts.push(readCssWithImports(resolved, visited));
    lastIndex = CSS_IMPORT_RE.lastIndex;
  }

  if (lastIndex === 0) {
    return raw;
  }
  if (lastIndex < uncommented.length) {
    parts.push(uncommented.slice(lastIndex));
  }
  return parts.join("\n");
}

/**
 * Recursively collect all files matching allowed extensions inside a directory in sorted order.
 * @param {string} dirPath
 * @param {Set<string>} [exts]
 * @returns {string[]}
 */
function listFilesSorted(dirPath, exts = DEFAULT_CODE_EXTS) {
  const absDir = path.resolve(dirPath);
  if (!fs.existsSync(absDir)) return [];

  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  const out = [];
  for (const entry of entries) {
    const full = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesSorted(full, exts));
    } else if (entry.isFile() && exts.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Read and concatenate an explicit list of files and/or directories in deterministic order.
 * Duplicate file paths are included only once.
 * @param {string[]} paths
 * @param {{ exts?: Iterable<string> }} [options]
 * @returns {string}
 */
export function readFilesBundle(paths, options = {}) {
  const exts = options.exts ? new Set(options.exts) : DEFAULT_CODE_EXTS;
  const visited = new Set();
  const chunks = [];

  const addFile = (filePath) => {
    const abs = path.resolve(filePath);
    if (visited.has(abs)) return;
    visited.add(abs);
    if (path.extname(abs).toLowerCase() === ".css") {
      chunks.push(readCssWithImports(abs));
    } else {
      chunks.push(fs.readFileSync(abs, "utf8"));
    }
  };

  for (const target of paths) {
    const abs = path.resolve(target);
    if (!fs.existsSync(abs)) {
      throw new Error(`readFilesBundle target not found: ${abs}`);
    }
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      for (const file of listFilesSorted(abs, exts)) {
        addFile(file);
      }
    } else {
      addFile(abs);
    }
  }

  return chunks.join("\n");
}

/**
 * Read a CSS entry (expanding `@import`s) or a TS/JS entry file bundled with optional companion
 * module directories or files. If `extraPaths` is omitted for a TS/JS entry, a sibling directory
 * matching the entry basename (e.g. `i18n.ts` -> `i18n/`) is automatically included when present.
 * @param {string} entryPath
 * @param {string[]} [extraPaths]
 * @param {{ exts?: Iterable<string> }} [options]
 * @returns {string}
 */
export function readSourceBundle(entryPath, extraPaths = [], options = {}) {
  const absEntry = path.resolve(entryPath);
  const ext = path.extname(absEntry).toLowerCase();

  if (ext === ".css" && extraPaths.length === 0) {
    return readCssWithImports(absEntry);
  }

  const targets = [absEntry, ...extraPaths];
  if (extraPaths.length === 0 && DEFAULT_CODE_EXTS.has(ext)) {
    const siblingDir = path.join(path.dirname(absEntry), path.basename(absEntry, ext));
    if (fs.existsSync(siblingDir) && fs.statSync(siblingDir).isDirectory()) {
      targets.push(siblingDir);
    }
  }

  return readFilesBundle(targets, options);
}
