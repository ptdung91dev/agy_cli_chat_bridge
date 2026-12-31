import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildPermissionRuleLines } from "../shared/permissionPolicy.js";
import type { GlobalGeminiMdState, PermissionPolicy, ReplyLanguageMode } from "../shared/types.js";
import { getGlobalGeminiMdPath } from "./replyLanguage.js";

/**
 * 言語別に自動切替されるハード固定の安全ルール（削除・編集不可）。
 */
export const HARD_FIXED_RULES: Record<"ja" | "en" | "vi", [string, string]> = {
  ja: [
    "*** Prisma に関連するコマンドは実行しないでください。",
    "*** SQL クエリ（特に DELETE、UPDATE 文）は実行しないでください。",
  ],
  en: [
    "*** Do not run any commands related to Prisma.",
    "*** Do not execute SQL queries, especially DELETE and UPDATE statements.",
  ],
  vi: [
    "*** Không được chạy các command liên quan đến prisma.",
    "*** Không được chạy SQL Querry, đặc biệt là các lệnh DELETE, UPDATE.",
  ],
};

const ALL_DYNAMIC_POLICY_KEYS = (() => {
  const keys: string[] = [];
  for (const mode of ["ja", "en", "vi"] as const) {
    for (const allowWs of [true, false]) {
      for (const allowOut of [true, false]) {
        for (const allowEdit of [true, false]) {
          for (const allowDel of [true, false]) {
            for (const dbMode of ["readonly", "readwrite"] as const) {
              for (const doFirst of [true, false]) {
                for (const turbo of [false, true]) {
                  keys.push(
                    ...buildPermissionRuleLines(
                      {
                        allowWorkspaceFiles: allowWs,
                        allowOutsideWorkspaceFiles: allowOut,
                        allowFileEdit: allowEdit,
                        allowFileDelete: allowDel,
                        dbAccessMode: dbMode,
                        doFirstAskLess: doFirst,
                        turboNoQuestion: turbo,
                      },
                      mode
                    )
                  );
                }
              }
            }
          }
        }
      }
    }
  }
  return keys;
})();

const FIXED_RULE_NORMALIZED_SET = new Set<string>([
  ...HARD_FIXED_RULES.ja,
  ...HARD_FIXED_RULES.en,
  ...HARD_FIXED_RULES.vi,
  ...ALL_DYNAMIC_POLICY_KEYS,
  // よくある表記揺れ（Querry / Query など）も同一固定ルールとして認識し重複を防ぐ
  "*** Không được chạy SQL Query, đặc biệt là các lệnh DELETE, UPDATE.",
].map(normalizeRuleKey));

const MANAGED_LANG_LINE_PATTERNS: RegExp[] = [
  /^\*{1,3}\s*常に日本語で回答してください。?$/,
  /^\*{1,3}\s*always respond in english\.?$/i,
  /^\*{1,3}\s*luôn phản hồi bằng tiếng việt\.?$/i,
];

function normalizeRuleKey(line: string): string {
  return line.trim().replace(/\s+/g, " ").toLowerCase();
}

export function getHardFixedRulesForLanguage(
  mode: ReplyLanguageMode,
  policy?: PermissionPolicy
): string[] {
  if (policy) {
    return [...buildPermissionRuleLines(policy, mode)];
  }
  if (mode === "en") return [...HARD_FIXED_RULES.en];
  if (mode === "vi") return [...HARD_FIXED_RULES.vi];
  return [...HARD_FIXED_RULES.ja];
}

export function getReplyLanguageGeminiMdRule(
  mode: ReplyLanguageMode,
  customLangText: string = ""
): string {
  switch (mode) {
    case "ja":
      return "*** 常に日本語で回答してください。";
    case "en":
      return "*** Always respond in English.";
    case "vi":
      return "*** Luôn phản hồi bằng tiếng Việt.";
    case "custom": {
      const cleaned = customLangText.trim().replace(/^\*+\s*/, "");
      return cleaned ? `*** ${cleaned}` : "";
    }
  }
}

export function isFixedSafetyRuleLine(line: string): boolean {
  const key = normalizeRuleKey(line);
  if (FIXED_RULE_NORMALIZED_SET.has(key)) {
    return true;
  }
  return false;
}

function isManagedLanguageLine(line: string, customLangText: string = ""): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (MANAGED_LANG_LINE_PATTERNS.some((re) => re.test(trimmed))) {
    return true;
  }
  const cleanCustom = customLangText.trim().replace(/^\*+\s*/, "");
  if (cleanCustom && normalizeRuleKey(trimmed) === normalizeRuleKey(`*** ${cleanCustom}`)) {
    return true;
  }
  return false;
}

export interface ParsedGlobalGeminiMd {
  customRules: string;
  hadLanguageRule: boolean;
  hadFixedRules: boolean;
}

/**
 * 既存の `~/.gemini/GEMINI.md` から管理対象の言語ルールと 2 つの固定ルールを分離し、
 * ユーザーが追加したカスタムルール部分だけを抽出する。
 */
export function parseGlobalGeminiMd(
  rawContent: string,
  customLangText: string = ""
): ParsedGlobalGeminiMd {
  const lines = rawContent.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n");
  const customLines: string[] = [];
  let hadLanguageRule = false;
  let hadFixedRules = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && isManagedLanguageLine(trimmed, customLangText)) {
      hadLanguageRule = true;
      continue;
    }
    if (trimmed && isFixedSafetyRuleLine(trimmed)) {
      hadFixedRules = true;
      continue;
    }
    customLines.push(line);
  }

  return {
    customRules: customLines.join("\n").trim(),
    hadLanguageRule,
    hadFixedRules,
  };
}

/**
 * 言語ルール + 2 つのハード固定ルール + 任意のカスタムルールを合成して
 * `~/.gemini/GEMINI.md` の最終内容を構築する。
 */
export function composeGlobalGeminiMd(
  mode: ReplyLanguageMode,
  customLangText: string = "",
  rawCustomRules: string = "",
  policy?: PermissionPolicy
): string {
  const languageRule = getReplyLanguageGeminiMdRule(mode, customLangText);
  const fixedRules = getHardFixedRulesForLanguage(mode, policy);

  // カスタム側に固定ルールや既知言語ルールが重複入力されても 1 回だけ出力する
  const cleanedCustom = parseGlobalGeminiMd(rawCustomRules, customLangText).customRules;

  const headerLines: string[] = [];
  if (languageRule) {
    headerLines.push(languageRule);
  }
  headerLines.push(...fixedRules);

  if (cleanedCustom) {
    return `${headerLines.join("\n")}\n${cleanedCustom}\n`;
  }
  return `${headerLines.join("\n")}\n`;
}

export function readGlobalGeminiMdState(
  mode: ReplyLanguageMode,
  customLangText: string = "",
  homeDir: string = os.homedir(),
  policy?: PermissionPolicy
): GlobalGeminiMdState {
  const filePath = getGlobalGeminiMdPath(homeDir);
  const languageRule = getReplyLanguageGeminiMdRule(mode, customLangText);
  const fixedRules = getHardFixedRulesForLanguage(mode, policy);

  if (!fs.existsSync(filePath)) {
    return {
      filePath,
      exists: false,
      languageRule,
      fixedRules,
      customRules: "",
      synced: false,
    };
  }

  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = parseGlobalGeminiMd(raw, customLangText);
    const expected = composeGlobalGeminiMd(mode, customLangText, parsed.customRules, policy);
    const normalizedRaw = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trimEnd();
    const normalizedExpected = expected.replace(/\r\n/g, "\n").trimEnd();
    return {
      filePath,
      exists: true,
      languageRule,
      fixedRules,
      customRules: parsed.customRules,
      synced: normalizedRaw === normalizedExpected,
    };
  } catch (err) {
    return {
      filePath,
      exists: true,
      languageRule,
      fixedRules,
      customRules: "",
      synced: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function writeGlobalGeminiMd(
  mode: ReplyLanguageMode,
  customLangText: string = "",
  customRules: string = "",
  homeDir: string = os.homedir(),
  policy?: PermissionPolicy
): GlobalGeminiMdState {
  const filePath = getGlobalGeminiMdPath(homeDir);
  const content = composeGlobalGeminiMd(mode, customLangText, customRules, policy);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
  return readGlobalGeminiMdState(mode, customLangText, homeDir, policy);
}

/**
 * 既存のカスタムルールを保持したまま、`~/.gemini/GEMINI.md` の言語ルールと
 * 固定ルールだけを現在の言語・権限設定に合わせて更新する。
 */
export function syncGlobalGeminiMdLanguage(
  mode: ReplyLanguageMode,
  customLangText: string = "",
  homeDir: string = os.homedir(),
  previousCustomLangText: string = "",
  policy?: PermissionPolicy
): GlobalGeminiMdState {
  const filePath = getGlobalGeminiMdPath(homeDir);
  let preservedCustom = "";
  if (fs.existsSync(filePath)) {
    const raw = fs.readFileSync(filePath, "utf8");
    // 変更前のカスタム言語ルールも剥がして重複を残さない
    const withoutPrev = previousCustomLangText
      ? parseGlobalGeminiMd(raw, previousCustomLangText).customRules
      : raw;
    preservedCustom = parseGlobalGeminiMd(withoutPrev, customLangText).customRules;
  }
  return writeGlobalGeminiMd(mode, customLangText, preservedCustom, homeDir, policy);
}
