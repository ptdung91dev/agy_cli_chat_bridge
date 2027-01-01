import type { ReplyLanguageMode } from "./types.js";
import { EN, type UiMessageKey } from "./i18n/en.js";
import { VI } from "./i18n/vi.js";
import { JA } from "./i18n/ja.js";

export type { UiMessageKey };

export type UiLocale = "en" | "vi" | "ja";

export function resolveUiLocale(mode: ReplyLanguageMode | string | undefined): UiLocale {
  if (mode === "vi") return "vi";
  if (mode === "ja") return "ja";
  return "en";
}

export const UI_MESSAGES: Record<UiLocale, Record<UiMessageKey, string>> = {
  en: EN,
  vi: VI,
  ja: JA,
};

export function t(
  locale: UiLocale,
  key: UiMessageKey,
  params?: Record<string, string | number>
): string {
  const dict = UI_MESSAGES[locale] || EN;
  let text = dict[key] ?? EN[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}
