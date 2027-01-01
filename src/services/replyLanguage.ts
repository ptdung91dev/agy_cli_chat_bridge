import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PermissionPolicy, ReplyLanguageMode } from "../shared/types.js";
import { buildPermissionRuleLines } from "../shared/permissionPolicy.js";

export const DEFAULT_REPLY_LANGUAGE: ReplyLanguageMode = "en";

export function normalizeReplyLanguageMode(raw: unknown): ReplyLanguageMode {
  if (raw === "en" || raw === "vi" || raw === "ja" || raw === "custom") {
    return raw;
  }
  return DEFAULT_REPLY_LANGUAGE;
}

export function buildReplyLanguageInstruction(
  mode: ReplyLanguageMode,
  customText: string = ""
): string {
  switch (mode) {
    case "ja":
      return "[回答言語指示] ユーザーの入力言語にかかわらず、回答・説明・要約は必ず自然な日本語で記述してください（コード・識別子・コマンド・ファイルパスは原文のまま）。";
    case "en":
      return "[Response Language] Always write your replies, explanations, and summaries in natural English (keep code, identifiers, commands, and file paths unchanged).";
    case "vi":
      return "[Chỉ thị ngôn ngữ] Luôn trả lời, giải thích và tóm tắt bằng tiếng Việt có dấu Unicode đầy đủ, tự nhiên và rõ ràng (TUYỆT ĐỐI không viết tiếng Việt không dấu; giữ nguyên code, định danh, lệnh và đường dẫn tệp).";
    case "custom": {
      const trimmed = customText.trim();
      if (!trimmed) return "";
      return `[Response Language / 回答言語指示] ${trimmed}`;
    }
  }
}

export function applyReplyLanguageToPromptText(
  rawText: string,
  mode: ReplyLanguageMode,
  customText: string = "",
  policy?: PermissionPolicy
): string {
  const trimmed = rawText.trim();
  // スラッシュコマンド・スキル呼び出しには指示を混入させない
  if (trimmed.startsWith("/") || trimmed.startsWith("$")) {
    return rawText;
  }
  const blocks: string[] = [];
  const instruction = buildReplyLanguageInstruction(mode, customText);
  if (instruction) {
    blocks.push(instruction);
  }
  if (policy) {
    const rules = buildPermissionRuleLines(policy, mode);
    blocks.push(`[Active Rules]\n${rules.join("\n")}`);
  }
  if (blocks.length === 0) {
    return rawText;
  }
  const prefix = blocks.join("\n");
  if (!trimmed) {
    return prefix;
  }
  return `${prefix}\n\n${rawText}`;
}

interface DetectedLangRule {
  lang: "ja" | "en" | "vi";
  line: string;
}

const LANG_CONFLICT_PATTERNS: Array<{ lang: "ja" | "en" | "vi"; regex: RegExp }> = [
  {
    lang: "vi",
    regex: /(?:phản hồi|trả lời|reply|respond)\s+(?:bằng\s+)?tiếng\s+việt|luôn\s+(?:phản hồi|trả lời).*việt/i,
  },
  {
    lang: "en",
    regex: /(?:always\s+)?(?:reply|respond|answer)\s+(?:only\s+)?in\s+english|英語で(?:回答|返答|返信)/i,
  },
  {
    lang: "ja",
    regex: /(?:always\s+)?(?:reply|respond|answer)\s+(?:only\s+)?in\s+japanese|日本語で(?:回答|返答|返信)|常に日本語/i,
  },
];

export function detectGeminiMdLanguageConflictText(
  content: string,
  selectedMode: ReplyLanguageMode
): string | null {
  if (selectedMode === "custom" || !content.trim()) {
    return null;
  }
  const lines = content.split(/\r?\n/);
  const matches: DetectedLangRule[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    for (const pattern of LANG_CONFLICT_PATTERNS) {
      if (pattern.regex.test(line)) {
        matches.push({ lang: pattern.lang, line });
        break;
      }
    }
  }
  const conflict = matches.find((m) => m.lang !== selectedMode);
  return conflict ? conflict.line : null;
}

export function getGlobalGeminiMdPath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".gemini", "GEMINI.md");
}

export function detectGeminiMdLanguageConflict(
  selectedMode: ReplyLanguageMode,
  homeDir: string = os.homedir()
): string | null {
  const filePath = getGlobalGeminiMdPath(homeDir);
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const content = fs.readFileSync(filePath, "utf8");
    return detectGeminiMdLanguageConflictText(content, selectedMode);
  } catch {
    return null;
  }
}
