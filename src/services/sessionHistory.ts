import type { SessionSummary } from "../shared/types.js";

export const DEFAULT_NEW_CHAT_TITLE = "新しいチャット";
export const MAX_SAVED_SESSIONS = 30;

/**
 * 空のまま放置された既定タイトルのセッションや不正なエントリかを判定する。
 */
export function isEmptyOrInvalidSession(
  s: Partial<SessionSummary> | null | undefined
): boolean {
  if (!s || typeof s.sessionId !== "string" || !s.sessionId.trim()) {
    return true;
  }
  const title = typeof s.title === "string" ? s.title.trim() : "";
  if (!title || title === DEFAULT_NEW_CHAT_TITLE) {
    return true;
  }
  return false;
}

/**
 * workspaceState から読み込んだ履歴配列から空・破損エントリを除外する。
 */
export function sanitizeSavedSessions(raw: unknown): {
  sessions: SessionSummary[];
  changed: boolean;
} {
  if (!Array.isArray(raw)) {
    return { sessions: [], changed: raw !== undefined && raw !== null };
  }
  const seenIds = new Set<string>();
  const valid: SessionSummary[] = [];
  for (const item of raw) {
    if (isEmptyOrInvalidSession(item)) {
      continue;
    }
    const s = item as SessionSummary;
    if (seenIds.has(s.sessionId)) {
      continue;
    }
    seenIds.add(s.sessionId);
    valid.push(s);
  }
  return {
    sessions: valid,
    changed: valid.length !== raw.length,
  };
}

export function makeSessionTitle(rawPrompt: string): string {
  const trimmed = rawPrompt.trim();
  if (!trimmed) return "[Image / Attachment]";
  return trimmed.length > 48 ? `${trimmed.slice(0, 48)}...` : trimmed;
}

/**
 * 実プロンプト送信済みセッションのみを履歴先頭へ登録・更新する。
 */
export function upsertActiveSessionOnPrompt(
  list: SessionSummary[],
  sessionId: string,
  rawPrompt: string,
  modelId: string,
  maxItems: number = MAX_SAVED_SESSIONS,
  nowIso: string = new Date().toISOString()
): SessionSummary[] {
  if (typeof sessionId !== "string" || !sessionId.trim()) {
    return list;
  }
  const existing = list.find((s) => s.sessionId === sessionId);
  const nextTitle =
    existing && existing.title && existing.title.trim() !== DEFAULT_NEW_CHAT_TITLE
      ? existing.title
      : makeSessionTitle(rawPrompt);

  const rest = list.filter((s) => s.sessionId !== sessionId);
  return [
    {
      sessionId,
      title: nextTitle,
      updatedAt: nowIso,
      modelId,
    },
    ...rest,
  ].slice(0, maxItems);
}

export function removeSessionById(
  list: SessionSummary[],
  sessionId: string
): { sessions: SessionSummary[]; removed: boolean } {
  const next = list.filter((s) => s.sessionId !== sessionId);
  return {
    sessions: next,
    removed: next.length !== list.length,
  };
}

/**
 * Gemini CLI 側にセッションファイルが存在しない（期限切れ・空セッション未保存等）エラーかを判定する。
 */
export function isMissingCliSessionError(errMessage: string): boolean {
  const lower = (errMessage || "").toLowerCase();
  return (
    lower.includes("invalid session identifier") ||
    lower.includes("no sessions found") ||
    lower.includes("searched for sessions in")
  );
}
