import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FolderTrustRule, FolderTrustState } from "../shared/types.js";

export interface FolderTrustOptions {
  homeDir?: string;
  platform?: NodeJS.Platform;
  vscodeTrusted?: boolean;
  dismissed?: boolean;
}

/**
 * Antigravity CLI (`agy`) の設定ファイルパス (`~/.gemini/antigravity-cli/settings.json`)。
 */
export function getAgySettingsPath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".gemini", "antigravity-cli", "settings.json");
}

/**
 * 既存呼び出し元互換エイリアス。
 */
export function getTrustedFoldersPath(homeDir: string = os.homedir()): string {
  return getAgySettingsPath(homeDir);
}

/**
 * Antigravity CLI (`agy`) 互換のパス正規化を行う。
 * Windows ではバックスラッシュを `/` に統一し小文字化する。
 */
export function normalizeTrustPath(
  folderPath: string,
  platform: NodeJS.Platform = process.platform
): string {
  let normalized = (folderPath || "").trim().replace(/\\/g, "/");
  if (!normalized) return "";
  if (platform === "win32") {
    normalized = normalized.toLowerCase();
    if (/^[a-z]:\/+$/.test(normalized)) {
      return `${normalized[0]}:/`;
    }
    return normalized.replace(/\/+$/, "");
  }
  if (/^\/+$/.test(normalized)) {
    return "/";
  }
  return normalized.replace(/\/+$/, "");
}

export function getParentTrustPath(
  folderPath: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  const raw = (folderPath || "").trim();
  if (!raw) return null;
  const pathImpl = platform === "win32" ? path.win32 : path.posix;
  const resolved = pathImpl.resolve(raw);
  const parent = pathImpl.dirname(resolved);
  if (normalizeTrustPath(parent, platform) === normalizeTrustPath(resolved, platform)) {
    return null;
  }
  return parent;
}

export function isFolderTrustFeatureEnabled(_homeDir: string = os.homedir()): boolean {
  return true;
}

function readAgySettingsObject(homeDir: string): Record<string, unknown> {
  const filePath = getAgySettingsPath(homeDir);
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("antigravity-cli/settings.json の形式が不正です（オブジェクトではありません）。");
  }
  return parsed as Record<string, unknown>;
}

/**
 * `~/.gemini/antigravity-cli/settings.json` の `trustedWorkspaces: string[]` を読み込み、
 * 正規化パス -> FolderTrustRule マップへ変換して返す。
 */
export function readTrustedFolders(
  homeDir: string = os.homedir(),
  platform: NodeJS.Platform = process.platform
): Record<string, FolderTrustRule> {
  let obj: Record<string, unknown>;
  try {
    obj = readAgySettingsObject(homeDir);
  } catch (err) {
    throw new Error(
      `antigravity-cli/settings.json の解析に失敗しました: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const out: Record<string, FolderTrustRule> = {};
  const list = obj.trustedWorkspaces;
  if (Array.isArray(list)) {
    for (const item of list) {
      if (typeof item === "string" && item.trim()) {
        out[normalizeTrustPath(item, platform)] = "TRUST_FOLDER";
      }
    }
  }
  return out;
}

function isDescendantOf(targetNorm: string, ancestorNorm: string): boolean {
  if (!targetNorm || !ancestorNorm) return false;
  if (ancestorNorm === "/" || /^[a-z]:\/$/.test(ancestorNorm)) {
    return targetNorm.startsWith(ancestorNorm);
  }
  return targetNorm.startsWith(`${ancestorNorm}/`);
}

export function checkFolderTrust(
  workspaceRoot?: string | null,
  options: FolderTrustOptions = {}
): FolderTrustState {
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const vscodeTrusted = options.vscodeTrusted ?? true;
  const dismissed = options.dismissed ?? false;

  if (!workspaceRoot || !workspaceRoot.trim()) {
    return {
      featureEnabled: true,
      workspaceRoot: null,
      parentPath: null,
      isTrusted: true,
      matchedRule: null,
      matchedPath: null,
      vscodeTrusted,
      dismissed,
    };
  }

  const parentPath = getParentTrustPath(workspaceRoot, platform);

  let rules: Record<string, FolderTrustRule>;
  try {
    rules = readTrustedFolders(homeDir, platform);
  } catch (err) {
    return {
      featureEnabled: true,
      workspaceRoot,
      parentPath,
      isTrusted: false,
      matchedRule: null,
      matchedPath: null,
      vscodeTrusted,
      dismissed,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const targetNorm = normalizeTrustPath(workspaceRoot, platform);

  if (rules[targetNorm]) {
    return {
      featureEnabled: true,
      workspaceRoot,
      parentPath,
      isTrusted: true,
      matchedRule: "TRUST_FOLDER",
      matchedPath: targetNorm,
      vscodeTrusted,
      dismissed,
    };
  }

  // `trustedWorkspaces` に親フォルダが含まれている場合も信頼済みとみなす
  let bestAncestor: string | null = null;
  for (const key of Object.keys(rules)) {
    if (!isDescendantOf(targetNorm, key)) continue;
    if (!bestAncestor || key.length > bestAncestor.length) {
      bestAncestor = key;
    }
  }

  if (bestAncestor) {
    return {
      featureEnabled: true,
      workspaceRoot,
      parentPath,
      isTrusted: true,
      matchedRule: "TRUST_PARENT",
      matchedPath: bestAncestor,
      vscodeTrusted,
      dismissed,
    };
  }

  return {
    featureEnabled: true,
    workspaceRoot,
    parentPath,
    isTrusted: false,
    matchedRule: null,
    matchedPath: null,
    vscodeTrusted,
    dismissed,
  };
}

/**
 * ユーザーが明示的に選択したフォルダ信頼設定を `~/.gemini/antigravity-cli/settings.json` の
 * `trustedWorkspaces` 配列へ追加保存する（他の設定キーはすべて保持する）。
 * 既存ファイルが破損している場合は上書きせずエラーを投げる。
 */
export function saveFolderTrustDecision(
  targetFolder: string,
  _rule: "TRUST_FOLDER" | "TRUST_PARENT",
  options: {
    homeDir?: string;
    platform?: NodeJS.Platform;
    clearExplicitUntrustFor?: string;
  } = {}
): Record<string, FolderTrustRule> {
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const trimmed = (targetFolder || "").trim();
  if (!trimmed) {
    throw new Error("信頼対象のフォルダパスが空です。");
  }
  const normalizedKey = normalizeTrustPath(trimmed, platform);
  if (!normalizedKey) {
    throw new Error("信頼対象のフォルダパスが無効です。");
  }

  const filePath = getAgySettingsPath(homeDir);
  let settingsObj: Record<string, unknown> = {};
  if (fs.existsSync(filePath)) {
    try {
      settingsObj = readAgySettingsObject(homeDir);
    } catch (err) {
      throw new Error(
        `既存の antigravity-cli/settings.json が破損しているため更新できません: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  const existingList = Array.isArray(settingsObj.trustedWorkspaces)
    ? settingsObj.trustedWorkspaces.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    : [];

  const alreadyExists = existingList.some(
    (entry) => normalizeTrustPath(entry, platform) === normalizedKey
  );
  const nextList = alreadyExists ? existingList : [...existingList, trimmed];
  settingsObj.trustedWorkspaces = nextList;

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(settingsObj, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, filePath);

  const out: Record<string, FolderTrustRule> = {};
  for (const item of nextList) {
    out[normalizeTrustPath(item, platform)] = "TRUST_FOLDER";
  }
  return out;
}
