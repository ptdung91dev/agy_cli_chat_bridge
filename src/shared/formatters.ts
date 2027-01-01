import type { UiLocale } from "./i18n.js";

export { formatCompactTokens, formatElapsedDuration } from "./chatFeatures.js";

/**
 * Format an ISO timestamp into a local YYYY-MM-DD date key for filtering.
 * Returns an empty string when the input is not a valid date.
 */
export function toLocalDateKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Format a byte count into a short human-readable string (B, KB, MB).
 * Returns an empty string for missing, zero, or negative values.
 */
export function formatBytesBrief(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Format an ISO timestamp into local HH:MM:SS time string.
 * Returns an empty string when the input is not a valid date.
 */
export function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toTimeString().slice(0, 8);
}

/**
 * Format an ISO timestamp into a locale-aware short date/time string (MM/DD HH:MM).
 * Returns an empty string when the input is not a valid date.
 */
export function formatShortDate(iso: string, locale: UiLocale): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const tag = locale === "vi" ? "vi-VN" : locale === "ja" ? "ja-JP" : "en-US";
  return d.toLocaleString(tag, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Extract a readable message string from an unknown thrown error value.
 */
export function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Pick a localized string from inline English, Vietnamese, and Japanese variants.
 */
export function locText(locale: UiLocale, en: string, vi: string, ja: string): string {
  return locale === "vi" ? vi : locale === "ja" ? ja : en;
}
