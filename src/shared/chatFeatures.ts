import type { ModelOption, QueuedPromptItem, QueuedPromptSummary, ToolCallItem } from "./types.js";

/**
 * テキストエリア内の指定カーソル位置が先頭行（最初の改行より前）にあるか判定する。
 */
export function isCursorOnFirstLine(val: string, pos: number): boolean {
  const safePos = Math.max(0, Math.min(pos, val.length));
  return !val.slice(0, safePos).includes("\n");
}

/**
 * テキストエリア内の指定カーソル位置が末尾行（最後の改行より後）にあるか判定する。
 */
export function isCursorOnLastLine(val: string, pos: number): boolean {
  const safePos = Math.max(0, Math.min(pos, val.length));
  return !val.slice(safePos).includes("\n");
}

export interface PromptHistoryNavState {
  history: string[];
  historyIndex: number;
  draftText: string;
}

export interface PromptHistoryNavResult {
  handled: boolean;
  historyIndex: number;
  draftText: string;
  value: string;
  cursorPos: number;
}

/**
 * ArrowUp で過去の入力履歴へ遡る。
 * 複数行履歴でも連続で ArrowUp を押せるよう、カーソルは先頭 (0) に配置する。
 */
export function navigatePromptHistoryUp(
  state: PromptHistoryNavState,
  currentValue: string
): PromptHistoryNavResult {
  if (state.history.length === 0) {
    return {
      handled: false,
      historyIndex: state.historyIndex,
      draftText: state.draftText,
      value: currentValue,
      cursorPos: 0,
    };
  }

  let nextIndex = state.historyIndex;
  let nextDraft = state.draftText;

  if (nextIndex === -1) {
    nextDraft = currentValue;
    nextIndex = state.history.length - 1;
  } else if (nextIndex > 0) {
    nextIndex--;
  }

  return {
    handled: true,
    historyIndex: nextIndex,
    draftText: nextDraft,
    value: state.history[nextIndex],
    cursorPos: 0,
  };
}

/**
 * ArrowDown で新しい入力履歴へ進む。
 * 最新を超えた場合は入力前の下書き（draftText）を復元し、空ならクリアする。
 */
export function navigatePromptHistoryDown(
  state: PromptHistoryNavState,
  currentValue: string
): PromptHistoryNavResult {
  if (state.historyIndex === -1) {
    return {
      handled: false,
      historyIndex: -1,
      draftText: state.draftText,
      value: currentValue,
      cursorPos: currentValue.length,
    };
  }

  if (state.historyIndex < state.history.length - 1) {
    const nextIndex = state.historyIndex + 1;
    const nextValue = state.history[nextIndex];
    return {
      handled: true,
      historyIndex: nextIndex,
      draftText: state.draftText,
      value: nextValue,
      cursorPos: nextValue.length,
    };
  }

  const restored = state.draftText;
  return {
    handled: true,
    historyIndex: -1,
    draftText: "",
    value: restored,
    cursorPos: restored.length,
  };
}

/**
 * 拡張ホストのキュー要素を、IPC 負荷の低い UI 表示用サマリーへ変換する。
 * 画像の Base64 データや PDF バイナリは含めない。
 */
export function buildQueuedPromptSummary(item: QueuedPromptItem): QueuedPromptSummary {
  const trimmed = item.text.trim();
  const preview =
    trimmed || (item.images.length > 0 ? "[Image attachment]" : "[Attachment]");
  return {
    id: item.id,
    text: item.text,
    preview,
    imageCount: item.images.length,
    tagCount: item.tags.length,
    createdAt: item.createdAt,
  };
}

/**
 * キュー内の指定項目のテキストを、順序・画像・添付タグを保持したままインプレース更新する。
 */
export function updateQueuedPromptText(
  queue: QueuedPromptItem[],
  id: string,
  nextText: string
): { status: "updated" | "not_found" | "empty"; queue: QueuedPromptItem[] } {
  const idx = queue.findIndex((item) => item.id === id);
  if (idx === -1) {
    return { status: "not_found", queue };
  }
  const target = queue[idx];
  if (!nextText.trim() && target.images.length === 0 && target.tags.length === 0) {
    return { status: "empty", queue };
  }
  const nextQueue = [...queue];
  nextQueue[idx] = { ...target, text: nextText };
  return { status: "updated", queue: nextQueue };
}

/**
 * 応答完了後にキューの次プロンプトを自動実行してよいか判定する。
 * 手動キャンセル (shouldSweep) やエラー終了時は安全のため自動実行を止める。
 */
export function shouldAutoRunNextQueuedPrompt(params: {
  shouldSweep: boolean;
  stopReason: string;
  queueLength: number;
  isClientRunning: boolean;
  sameSession: boolean;
}): boolean {
  if (params.shouldSweep) return false;
  if (params.stopReason === "error" || params.stopReason === "cancelled") {
    return false;
  }
  if (params.queueLength <= 0) return false;
  if (!params.isClientRunning) return false;
  if (!params.sameSession) return false;
  return true;
}

/**
 * 承認モード ID の表記揺れを `agy` CLI 標準 ID (`default` / `accept-edits` / `auto` / `plan`) へ正規化する。
 * レガシー値 (`autoEdit` / `auto_edit`) は `accept-edits` へ変換する。
 */
export function normalizeApprovalModeId(modeId: string): string {
  const trimmed = modeId.trim();
  if (trimmed === "auto_edit" || trimmed === "autoEdit") return "accept-edits";
  return trimmed;
}

/**
 * Gemini CLI の `--approval-mode` CLI フラグ値へ変換する。
 * 不明・空文字の場合は既定の "yolo" を返す。
 */
export function toCliApprovalModeArg(
  modeId?: string
): "default" | "auto_edit" | "yolo" | "plan" {
  const normalized = normalizeApprovalModeId(modeId || "");
  if (normalized === "default") return "default";
  if (normalized === "accept-edits" || normalized === "autoEdit") return "auto_edit";
  if (normalized === "plan") return "plan";
  return "yolo";
}

/** Returns true when approval mode is Turbo or YOLO (auto-approve without prompting). */
export function isNoQuestionApprovalMode(modeId?: string): boolean {
  const normalized = normalizeApprovalModeId(modeId || "").toLowerCase();
  return normalized === "turbo" || normalized === "yolo";
}

/** Picks the best allow option for automatic permission approval in Turbo/YOLO mode. */
export function pickAutoApprovePermissionOption(
  options: Array<{ optionId: string; kind?: string; name?: string }>
): string | null {
  if (!Array.isArray(options) || options.length === 0) return null;
  const allowAlways = options.find((o) => o.kind === "allow_always");
  if (allowAlways) return allowAlways.optionId;
  const allowOnce = options.find((o) => o.kind === "allow_once");
  if (allowOnce) return allowOnce.optionId;
  const byName = options.find((o) => /allow|proceed|approve/i.test(`${o.optionId} ${o.name || ""}`));
  if (byName) return byName.optionId;
  return options[0]?.optionId ?? null;
}

export const YOLO_RESTORE_WINDOW_MS = 15000;
export const YOLO_RESTORE_COOLDOWN_MS = 1500;
export const YOLO_MAX_RESTORE_ATTEMPTS = 3;

/**
 * 許可確認フロー中に CLI が勝手に YOLO モードから別モード（autoEdit 等）へ
 * ダウングレードしようとしたケースを検知し、阻止すべきか判定する。
 */
export function shouldPreventYoloDowngrade(params: {
  currentModeId: string;
  incomingModeId: string;
  restoreYoloAfterPermission: boolean;
  hasPendingPermission: boolean;
  lastPermissionResponseAt: number;
  now: number;
  windowMs?: number;
}): boolean {
  const current = normalizeApprovalModeId(params.currentModeId);
  const incoming = normalizeApprovalModeId(params.incomingModeId);
  if (current !== "yolo") return false;
  if (!incoming || incoming === "yolo") return false;
  if (!params.restoreYoloAfterPermission) return false;
  if (params.hasPendingPermission) return true;
  const windowMs = params.windowMs ?? YOLO_RESTORE_WINDOW_MS;
  return (
    params.lastPermissionResponseAt > 0 &&
    params.now - params.lastPermissionResponseAt <= windowMs
  );
}

/**
 * YOLO モード復元 RPC を再送信してよいか判定する（CLI との ping-pong ループ防止）。
 */
export function shouldAttemptYoloRestore(params: {
  attempts: number;
  lastAttemptAt: number;
  now: number;
  maxAttempts?: number;
  cooldownMs?: number;
}): boolean {
  const maxAttempts = params.maxAttempts ?? YOLO_MAX_RESTORE_ATTEMPTS;
  if (params.attempts >= maxAttempts) return false;
  const cooldownMs = params.cooldownMs ?? YOLO_RESTORE_COOLDOWN_MS;
  if (params.lastAttemptAt > 0 && params.now - params.lastAttemptAt < cooldownMs) {
    return false;
  }
  return true;
}

/**
 * ツール実行一覧のうち、常時表示する 1 件（現在実行中または最新）と
 * 折りたたみ履歴へ移す ID 一覧を計算する。
 * turnFinished が true の場合はすべて履歴へ移し、回答表示を最優先にする。
 */
export function partitionToolCallsForDisplay(
  toolOrder: string[],
  statuses: ReadonlyMap<string, ToolCallItem["status"]>,
  turnFinished: boolean
): { currentToolId: string | null; historyToolIds: string[] } {
  if (toolOrder.length === 0) {
    return { currentToolId: null, historyToolIds: [] };
  }
  if (turnFinished) {
    return { currentToolId: null, historyToolIds: [...toolOrder] };
  }

  let currentToolId: string | null = null;
  for (let i = toolOrder.length - 1; i >= 0; i--) {
    const id = toolOrder[i];
    const st = statuses.get(id);
    if (st === "in_progress" || st === "pending") {
      currentToolId = id;
      break;
    }
  }
  if (!currentToolId) {
    currentToolId = toolOrder[toolOrder.length - 1];
  }

  const historyToolIds = toolOrder.filter((id) => id !== currentToolId);
  return { currentToolId, historyToolIds };
}

export interface GroupedModelVariant {
  model: ModelOption;
  shortLabel: string;
}

export interface GroupedModelFamily {
  family: string;
  variants: GroupedModelVariant[];
}

const EFFORT_SORT_ORDER = new Map<string, number>([
  ["low", 1],
  ["med", 2],
  ["medium", 2],
  ["high", 3],
  ["xhigh", 4],
]);

/**
 * Flat なモデル一覧（例: "Gemini Helium (High)", "Gemini Helium (Low)"）を
 * ファミリーごとのコンパクトな行＋バリエーションピルへ整理する。
 */
export function groupModelsByFamily(models: ModelOption[]): GroupedModelFamily[] {
  const groups = new Map<string, GroupedModelFamily>();
  for (const m of models) {
    const rawLabel = (m.displayName || m.name || m.modelId).trim();
    const match = rawLabel.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
    if (match) {
      const family = match[1].trim();
      const rawVar = match[2].trim();
      const shortLabel = /^medium$/i.test(rawVar) ? "Med" : rawVar;
      let g = groups.get(family);
      if (!g) {
        g = { family, variants: [] };
        groups.set(family, g);
      }
      g.variants.push({ model: m, shortLabel });
    } else {
      let g = groups.get(rawLabel);
      if (!g) {
        g = { family: rawLabel, variants: [] };
        groups.set(rawLabel, g);
      }
      g.variants.push({ model: m, shortLabel: "" });
    }
  }

  for (const g of groups.values()) {
    const allEffort =
      g.variants.length > 1 &&
      g.variants.every((v) => EFFORT_SORT_ORDER.has(v.shortLabel.toLowerCase()));
    if (allEffort) {
      g.variants.sort(
        (a, b) =>
          (EFFORT_SORT_ORDER.get(a.shortLabel.toLowerCase()) ?? 99) -
          (EFFORT_SORT_ORDER.get(b.shortLabel.toLowerCase()) ?? 99)
      );
    }
  }
  return Array.from(groups.values());
}

/**
 * Format token counts compactly across thousands (k), millions (M), and billions (B).
 */
export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  const roundCompact = (val: number): number => {
    const decimals = val >= 100 ? 0 : val >= 10 ? 1 : 2;
    return Number(val.toFixed(decimals));
  };
  if (tokens >= 1_000_000_000) {
    const b = roundCompact(tokens / 1_000_000_000);
    if (b >= 1000) return "1T";
    return `${b}B`;
  }
  if (tokens >= 1_000_000) {
    const m = roundCompact(tokens / 1_000_000);
    if (m >= 1000) return "1B";
    return `${m}M`;
  }
  if (tokens >= 1_000) {
    const k = Math.round(tokens / 1_000);
    if (k >= 1000) return "1M";
    return `${k}k`;
  }
  return String(Math.round(tokens));
}

/**
 * Format elapsed active milliseconds into compact human-readable duration (s, XmYYs, XhYYmZZs).
 */
export function formatElapsedDuration(ms: number): string {
  const totalSec = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
  if (totalSec < 60) return `${totalSec}s`;
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}h${String(mins).padStart(2, "0")}m${String(secs).padStart(2, "0")}s`;
  }
  return `${mins}m${String(secs).padStart(2, "0")}s`;
}
