export { escapeHtml } from "../markdown.js";

/**
 * Copy text to the clipboard using the async Clipboard API with a hidden textarea fallback.
 */
export function copyTextWithFallback(
  text: string,
  onSuccess?: () => void,
  onError?: () => void
): void {
  const fallbackCopy = (value: string) => {
    const ta = document.createElement("textarea");
    ta.value = value;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      const ok = document.execCommand("copy");
      if (ok === false && onError) {
        onError();
      } else {
        onSuccess?.();
      }
    } catch {
      onError?.();
    } finally {
      ta.remove();
    }
  };

  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    navigator.clipboard
      .writeText(text)
      .then(() => onSuccess?.())
      .catch(() => fallbackCopy(text));
  } else {
    fallbackCopy(text);
  }
}

/**
 * Horizontally translate a floating menu element so it remains within the viewport bounds.
 */
export function clampMenuIntoViewport(menu: HTMLElement, pad: number = 8): void {
  menu.style.transform = "";
  const rect = menu.getBoundingClientRect();
  let shiftX = 0;
  if (rect.right > window.innerWidth - pad) {
    shiftX = window.innerWidth - pad - rect.right;
  }
  if (rect.left + shiftX < pad) {
    shiftX += pad - (rect.left + shiftX);
  }
  if (shiftX !== 0) {
    menu.style.transform = `translateX(${Math.round(shiftX)}px)`;
  }
}

export interface BindCodeCopyButtonsOptions {
  getCopyLabel: () => string;
  getCopiedLabel: () => string;
  getFailedLabel: () => string;
  resetDelayMs?: number;
}

/**
 * Bind click handlers to rendered `.copy-code-btn` buttons inside a container once per element.
 */
export function bindCodeCopyButtons(
  container: HTMLElement,
  options: BindCodeCopyButtonsOptions
): void {
  const delayMs = options.resetDelayMs ?? 1200;
  container.querySelectorAll<HTMLButtonElement>(".copy-code-btn").forEach((btn) => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = "1";
    btn.addEventListener("click", () => {
      const code = btn.closest(".code-block")?.querySelector("code")?.textContent || "";
      copyTextWithFallback(
        code,
        () => {
          btn.textContent = options.getCopiedLabel();
          setTimeout(() => {
            btn.textContent = options.getCopyLabel();
          }, delayMs);
        },
        () => {
          btn.textContent = options.getFailedLabel();
          setTimeout(() => {
            btn.textContent = options.getCopyLabel();
          }, delayMs);
        }
      );
    });
  });
}
