export interface ImeGuardState {
  isComposing: boolean;
  lastCompositionEndAt: number;
}

export interface KeyLikeEvent {
  key: string;
  keyCode?: number;
  shiftKey?: boolean;
  isComposing?: boolean;
}

/**
 * Enter キーの押下が日本語・CJK IME の変換確定によるものかを判定する。
 * 変換確定時の Enter で誤ってプロンプトが送信されないように保護する。
 *
 * Windows / Chromium 環境では `compositionend` 直後に `keydown(Enter)` が
 * 発火するケースがあるため、確定後 50ms 以内も変換確定操作とみなす。
 */
export function isImeComposingEnter(
  event: KeyLikeEvent,
  state: ImeGuardState,
  nowMs: number = Date.now()
): boolean {
  if (event.key !== "Enter" && event.keyCode !== 229) {
    return false;
  }
  if (event.isComposing || event.keyCode === 229 || state.isComposing) {
    return true;
  }
  if (state.lastCompositionEndAt > 0 && nowMs - state.lastCompositionEndAt <= 50) {
    return true;
  }
  return false;
}

/** Enter キー押下時にチャット送信を実行すべきか判定する（Shift+Enter は改行） */
export function shouldSubmitOnEnter(
  event: KeyLikeEvent,
  state: ImeGuardState,
  nowMs: number = Date.now()
): boolean {
  if (event.key !== "Enter" || event.shiftKey) {
    return false;
  }
  return !isImeComposingEnter(event, state, nowMs);
}
