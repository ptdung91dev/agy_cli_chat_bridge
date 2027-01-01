import {
  buildQueuedPromptSummary,
  shouldAutoRunNextQueuedPrompt,
  updateQueuedPromptText,
} from "../../shared/chatFeatures.js";
import { locText } from "../../shared/formatters.js";
import type { UiLocale } from "../../shared/i18n.js";
import type {
  ContextTag,
  ExtensionToWebviewMessage,
  ImageAttachmentInput,
  QueuedPromptItem,
  QueuedPromptSummary,
} from "../../shared/types.js";

export interface PromptQueueDeps {
  getLocale: () => UiLocale;
  postMessage: (msg: ExtensionToWebviewMessage) => void;
  notifyError: (message: string) => void;
  isBusy: () => boolean;
  isClientRunning: () => boolean;
  dispatchPrompt: (text: string, images: ImageAttachmentInput[], tags: ContextTag[]) => void;
}

/**
 * Manages the pending prompt queue for the chat view, reusing shared queue helpers
 * from `src/shared/chatFeatures.ts`.
 */
export class PromptQueueController {
  private items: QueuedPromptItem[] = [];
  private paused = false;

  constructor(private readonly deps: PromptQueueDeps) {}

  get length(): number {
    return this.items.length;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  getSummaries(): QueuedPromptSummary[] {
    return this.items.map(buildQueuedPromptSummary);
  }

  postUpdated(): void {
    this.deps.postMessage({
      type: "queueUpdated",
      queue: this.getSummaries(),
      paused: this.paused,
    });
  }

  enqueue(
    text: string,
    images: ImageAttachmentInput[],
    tags: ContextTag[]
  ): void {
    const trimmed = text.trim();
    if (!trimmed && images.length === 0 && tags.length === 0) {
      return;
    }
    const queueItem: QueuedPromptItem = {
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      text,
      images,
      tags,
      createdAt: Date.now(),
    };
    this.items.push(queueItem);
    this.postUpdated();
  }

  resume(): void {
    if (this.deps.isBusy()) {
      return;
    }
    if (this.items.length === 0) {
      if (this.paused) {
        this.paused = false;
        this.postUpdated();
      }
      return;
    }
    this.paused = false;
    const next = this.items.shift()!;
    this.postUpdated();
    this.deps.dispatchPrompt(next.text, next.images, next.tags);
  }

  updateItem(id: string, nextText: string): void {
    const locale = this.deps.getLocale();
    const result = updateQueuedPromptText(this.items, id, nextText);
    if (result.status === "not_found") {
      this.postUpdated();
      this.deps.notifyError(
        locText(
          locale,
          "This message has already started sending and cannot be edited.",
          "Tin nhắn này đã bắt đầu gửi nên không thể chỉnh sửa.",
          "このメッセージはすでに送信開始されたため編集できません。"
        )
      );
      return;
    }
    if (result.status === "empty") {
      this.postUpdated();
      this.deps.notifyError(
        locText(
          locale,
          "Cannot save an empty message (click the trash icon to remove it).",
          "Tin nhắn trống nên không thể lưu (dùng biểu tượng thùng rác nếu muốn xóa).",
          "メッセージが空のため保存できません（削除する場合はゴミ箱アイコンを押してください）。"
        )
      );
      return;
    }
    this.items = result.queue;
    this.postUpdated();
  }

  removeItem(id: string): void {
    const nextQueue = this.items.filter((item) => item.id !== id);
    if (nextQueue.length === this.items.length) {
      return;
    }
    this.items = nextQueue;
    if (this.items.length === 0) {
      this.paused = false;
    }
    this.postUpdated();
  }

  clear(): void {
    if (this.items.length === 0 && !this.paused) return;
    this.items = [];
    this.paused = false;
    this.postUpdated();
  }

  tryAutoRunNext(shouldSweep: boolean, stopReason: string, sameSession: boolean): boolean {
    const canAutoRunNext = shouldAutoRunNextQueuedPrompt({
      shouldSweep,
      stopReason,
      queueLength: this.items.length,
      isClientRunning: this.deps.isClientRunning(),
      sameSession,
    });
    if (!canAutoRunNext) {
      return false;
    }
    this.paused = false;
    const next = this.items.shift()!;
    this.postUpdated();
    this.deps.dispatchPrompt(next.text, next.images, next.tags);
    return true;
  }
}
