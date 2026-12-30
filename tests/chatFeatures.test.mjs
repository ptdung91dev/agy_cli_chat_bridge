import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import * as esbuild from "esbuild";

async function loadBundledModule(entryRelPath) {
  const result = await esbuild.build({
    entryPoints: [path.resolve(entryRelPath)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "node20",
  });
  const code = result.outputFiles[0].text;
  const encoded = Buffer.from(code, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${encoded}`);
}

describe("chatFeatures", async () => {
  const {
    groupModelsByFamily,
    isCursorOnFirstLine,
    isCursorOnLastLine,
    navigatePromptHistoryUp,
    navigatePromptHistoryDown,
    buildQueuedPromptSummary,
    updateQueuedPromptText,
    shouldAutoRunNextQueuedPrompt,
    normalizeApprovalModeId,
    toCliApprovalModeArg,
    isNoQuestionApprovalMode,
    pickAutoApprovePermissionOption,
    shouldAttemptYoloRestore,
    shouldPreventYoloDowngrade,
    partitionToolCallsForDisplay,
    formatCompactTokens,
    formatElapsedDuration,
  } = await loadBundledModule("src/shared/chatFeatures.ts");

  describe("Cursor position detection for multi-line inputs", () => {
    it("treats any cursor position in single-line text as both first and last line", () => {
      const text = "こんにちは世界";
      assert.equal(isCursorOnFirstLine(text, 0), true);
      assert.equal(isCursorOnLastLine(text, 0), true);
      assert.equal(isCursorOnFirstLine(text, 3), true);
      assert.equal(isCursorOnLastLine(text, 3), true);
      assert.equal(isCursorOnFirstLine(text, text.length), true);
      assert.equal(isCursorOnLastLine(text, text.length), true);
    });

    it("detects first, middle, and last lines accurately in multi-line text", () => {
      const text = "line1\nline2\nline3";
      assert.equal(isCursorOnFirstLine(text, 0), true);
      assert.equal(isCursorOnLastLine(text, 0), false);
      assert.equal(isCursorOnFirstLine(text, 5), true);
      assert.equal(isCursorOnLastLine(text, 5), false);

      assert.equal(isCursorOnFirstLine(text, 6), false);
      assert.equal(isCursorOnLastLine(text, 6), false);
      assert.equal(isCursorOnFirstLine(text, 11), false);
      assert.equal(isCursorOnLastLine(text, 11), false);

      assert.equal(isCursorOnFirstLine(text, 12), false);
      assert.equal(isCursorOnLastLine(text, 12), true);
      assert.equal(isCursorOnFirstLine(text, text.length), false);
      assert.equal(isCursorOnLastLine(text, text.length), true);
    });

    it("handles empty text and out-of-range cursor positions safely", () => {
      assert.equal(isCursorOnFirstLine("", 0), true);
      assert.equal(isCursorOnLastLine("", 0), true);
      assert.equal(isCursorOnFirstLine("a\nb", -5), true);
      assert.equal(isCursorOnLastLine("a\nb", 999), true);
    });
  });

  describe("Prompt history navigation", () => {
    it("navigates multi-line history continuously with ArrowUp and restores draft text", () => {
      const history = ["1件目", "2件目\n2行目", "最新のメッセージ"];
      let state = { history, historyIndex: -1, draftText: "" };
      let currentValue = "作成中の草案";

      // ArrowUp -> 最新
      let res = navigatePromptHistoryUp(state, currentValue);
      assert.equal(res.handled, true);
      assert.equal(res.historyIndex, 2);
      assert.equal(res.value, "最新のメッセージ");
      assert.equal(res.cursorPos, 0);
      assert.equal(res.draftText, "作成中の草案");
      state = { history, historyIndex: res.historyIndex, draftText: res.draftText };
      currentValue = res.value;

      // ArrowUp -> 複数行の2件目（cursorPos === 0 なので連続 ArrowUp 可能）
      res = navigatePromptHistoryUp(state, currentValue);
      assert.equal(res.historyIndex, 1);
      assert.equal(res.value, "2件目\n2行目");
      assert.equal(res.cursorPos, 0);
      assert.equal(isCursorOnFirstLine(res.value, res.cursorPos), true);
      state = { history, historyIndex: res.historyIndex, draftText: res.draftText };
      currentValue = res.value;

      // ArrowUp -> 1件目
      res = navigatePromptHistoryUp(state, currentValue);
      assert.equal(res.historyIndex, 0);
      assert.equal(res.value, "1件目");
      state = { history, historyIndex: res.historyIndex, draftText: res.draftText };
      currentValue = res.value;

      // ArrowDown -> 2件目 -> 最新 -> 下書き復元
      res = navigatePromptHistoryDown(state, currentValue);
      assert.equal(res.historyIndex, 1);
      assert.equal(res.value, "2件目\n2行目");
      assert.equal(res.cursorPos, res.value.length);
      state = { history, historyIndex: res.historyIndex, draftText: res.draftText };
      currentValue = res.value;

      res = navigatePromptHistoryDown(state, currentValue);
      assert.equal(res.historyIndex, 2);
      assert.equal(res.value, "最新のメッセージ");
      state = { history, historyIndex: res.historyIndex, draftText: res.draftText };
      currentValue = res.value;

      res = navigatePromptHistoryDown(state, currentValue);
      assert.equal(res.historyIndex, -1);
      assert.equal(res.value, "作成中の草案");
      assert.equal(res.draftText, "");
    });

    it("clears input when pressing ArrowDown past the end with an empty draft", () => {
      const history = ["最初の質問"];
      const up = navigatePromptHistoryUp({ history, historyIndex: -1, draftText: "" }, "");
      const down = navigatePromptHistoryDown(
        { history, historyIndex: up.historyIndex, draftText: up.draftText },
        up.value
      );
      assert.equal(down.handled, true);
      assert.equal(down.historyIndex, -1);
      assert.equal(down.value, "");
    });
  });

  describe("Queue helpers", () => {
    it("buildQueuedPromptSummary excludes Base64 image and PDF binary payloads", () => {
      const summary = buildQueuedPromptSummary({
        id: "q1",
        text: "  画像を解析して  ",
        images: [
          {
            id: "img1",
            name: "a.png",
            mimeType: "image/png",
            sizeBytes: 123,
            data: "BASE64_HEAVY_DATA",
          },
        ],
        tags: [
          {
            id: "tag1",
            kind: "embedded",
            label: "doc.pdf",
            relativePath: "doc.pdf",
            absolutePath: "/tmp/doc.pdf",
            mimeType: "application/pdf",
            blob: "PDF_HEAVY_BLOB",
          },
        ],
        createdAt: 1000,
      });

      assert.deepEqual(summary, {
        id: "q1",
        text: "  画像を解析して  ",
        preview: "画像を解析して",
        imageCount: 1,
        tagCount: 1,
        createdAt: 1000,
      });
      assert.equal("images" in summary, false);
      assert.equal("tags" in summary, false);
    });

    it("updateQueuedPromptText updates text in place while preserving order, images, and attachments", () => {
      const queue = [
        { id: "q1", text: "1つ目", images: [], tags: [], createdAt: 1 },
        {
          id: "q2",
          text: "2つ目",
          images: [{ id: "i1", name: "a.png", mimeType: "image/png", data: "AAA" }],
          tags: [],
          createdAt: 2,
        },
        { id: "q3", text: "3つ目", images: [], tags: [], createdAt: 3 },
      ];

      // 2番目を編集してもインデックス1のまま維持される
      const updated = updateQueuedPromptText(queue, "q2", "2つ目（修正済み）");
      assert.equal(updated.status, "updated");
      assert.deepEqual(
        updated.queue.map((q) => q.id),
        ["q1", "q2", "q3"]
      );
      assert.equal(updated.queue[1].text, "2つ目（修正済み）");
      assert.equal(updated.queue[1].images.length, 1);

      // 添付がある場合は空テキストでも許可
      const emptyWithImg = updateQueuedPromptText(queue, "q2", "   ");
      assert.equal(emptyWithImg.status, "updated");

      // 添付がない場合は空テキストを拒否
      const emptyNoAttach = updateQueuedPromptText(queue, "q1", "   ");
      assert.equal(emptyNoAttach.status, "empty");

      // 存在しない ID は not_found
      const missing = updateQueuedPromptText(queue, "q999", "x");
      assert.equal(missing.status, "not_found");
    });

    it("shouldAutoRunNextQueuedPrompt stops auto-run on error exit or manual cancel", () => {
      const base = {
        shouldSweep: false,
        stopReason: "end_turn",
        queueLength: 2,
        isClientRunning: true,
        sameSession: true,
      };
      assert.equal(shouldAutoRunNextQueuedPrompt(base), true);
      assert.equal(shouldAutoRunNextQueuedPrompt({ ...base, stopReason: "error" }), false);
      assert.equal(shouldAutoRunNextQueuedPrompt({ ...base, stopReason: "cancelled" }), false);
      assert.equal(shouldAutoRunNextQueuedPrompt({ ...base, shouldSweep: true }), false);
      assert.equal(shouldAutoRunNextQueuedPrompt({ ...base, queueLength: 0 }), false);
      assert.equal(shouldAutoRunNextQueuedPrompt({ ...base, isClientRunning: false }), false);
      assert.equal(shouldAutoRunNextQueuedPrompt({ ...base, sameSession: false }), false);
    });
  });

  describe("YOLO downgrade guard", () => {
    it("blocks CLI downgrades to autoEdit during permission prompts and right after response", () => {
      assert.equal(normalizeApprovalModeId("auto_edit"), "accept-edits");
      assert.equal(normalizeApprovalModeId("autoEdit"), "accept-edits");
      assert.equal(normalizeApprovalModeId("accept-edits"), "accept-edits");
      assert.equal(normalizeApprovalModeId("auto"), "auto");
      assert.equal(normalizeApprovalModeId("yolo"), "yolo");
      assert.equal(toCliApprovalModeArg("yolo"), "yolo");
      assert.equal(toCliApprovalModeArg("autoEdit"), "auto_edit");
      assert.equal(toCliApprovalModeArg("auto_edit"), "auto_edit");
      assert.equal(toCliApprovalModeArg("accept-edits"), "auto_edit");
      assert.equal(toCliApprovalModeArg("default"), "default");
      assert.equal(toCliApprovalModeArg("plan"), "plan");
      assert.equal(toCliApprovalModeArg(""), "yolo");
      assert.equal(toCliApprovalModeArg("unknown"), "yolo");

      // 承認待ち中
      assert.equal(
        shouldPreventYoloDowngrade({
          currentModeId: "yolo",
          incomingModeId: "auto_edit",
          restoreYoloAfterPermission: true,
          hasPendingPermission: true,
          lastPermissionResponseAt: 0,
          now: 10000,
        }),
        true
      );

      // 承認直後 (ウィンドウ内)
      assert.equal(
        shouldPreventYoloDowngrade({
          currentModeId: "yolo",
          incomingModeId: "autoEdit",
          restoreYoloAfterPermission: true,
          hasPendingPermission: false,
          lastPermissionResponseAt: 10000,
          now: 15000,
        }),
        true
      );

      // ウィンドウ経過後はブロックしない
      assert.equal(
        shouldPreventYoloDowngrade({
          currentModeId: "yolo",
          incomingModeId: "autoEdit",
          restoreYoloAfterPermission: true,
          hasPendingPermission: false,
          lastPermissionResponseAt: 10000,
          now: 30000,
        }),
        false
      );

      // 許可フロー以外（ユーザー操作等）はブロックしない
      assert.equal(
        shouldPreventYoloDowngrade({
          currentModeId: "yolo",
          incomingModeId: "autoEdit",
          restoreYoloAfterPermission: false,
          hasPendingPermission: false,
          lastPermissionResponseAt: 0,
          now: 10000,
        }),
        false
      );
    });

    it("shouldAttemptYoloRestore prevents ping-pong loops via cooldown and max attempts", () => {
      assert.equal(
        shouldAttemptYoloRestore({ attempts: 0, lastAttemptAt: 0, now: 10000 }),
        true
      );
      // クールダウン中 (1500ms 未満) は再送信しない
      assert.equal(
        shouldAttemptYoloRestore({ attempts: 1, lastAttemptAt: 10000, now: 11000 }),
        false
      );
      // クールダウン経過後は許可
      assert.equal(
        shouldAttemptYoloRestore({ attempts: 1, lastAttemptAt: 10000, now: 12000 }),
        true
      );
      // 最大試行回数 (3回) 到達後は打ち切り
      assert.equal(
        shouldAttemptYoloRestore({ attempts: 3, lastAttemptAt: 10000, now: 99999 }),
        false
      );
    });
  });

  describe("Tool call display partitioning", () => {
    it("shows only the latest or active tool call while running and collapses all when done", () => {
      const order = ["t1", "t2", "t3"];
      const statuses = new Map([
        ["t1", "completed"],
        ["t2", "in_progress"],
        ["t3", "completed"],
      ]);

      // 実行中: in_progress の t2 を現在タスクとして優先表示
      const active = partitionToolCallsForDisplay(order, statuses, false);
      assert.equal(active.currentToolId, "t2");
      assert.deepEqual(active.historyToolIds, ["t1", "t3"]);

      // 全件完了＆まだターン継続中: 最新の t3 を表示
      statuses.set("t2", "completed");
      const latest = partitionToolCallsForDisplay(order, statuses, false);
      assert.equal(latest.currentToolId, "t3");
      assert.deepEqual(latest.historyToolIds, ["t1", "t2"]);

      // ターン完了: 回答表示優先のため全件を履歴へ移動
      const done = partitionToolCallsForDisplay(order, statuses, true);
      assert.equal(done.currentToolId, null);
      assert.deepEqual(done.historyToolIds, ["t1", "t2", "t3"]);
    });
  });

  describe("groupModelsByFamily", () => {
    it("groups flat model list into families and pills sorted by effort", () => {
      const grouped = groupModelsByFamily([
        { modelId: "h-high", displayName: "Gemini Helium (High)" },
        { modelId: "h-low", displayName: "Gemini Helium (Low)" },
        { modelId: "h-med", displayName: "Gemini Helium (Medium)" },
        { modelId: "h-xhigh", displayName: "Gemini Helium (XHigh)" },
        { modelId: "o-neon", displayName: "Orchestrator (Neon)" },
        { modelId: "o-carbon", displayName: "Orchestrator (Carbon)" },
        { modelId: "auto", displayName: "Auto" },
      ]);
      assert.equal(grouped.length, 3);
      assert.equal(grouped[0].family, "Gemini Helium");
      assert.deepEqual(
        grouped[0].variants.map((v) => v.shortLabel),
        ["Low", "Med", "High", "XHigh"]
      );
      assert.equal(grouped[1].family, "Orchestrator");
      assert.deepEqual(
        grouped[1].variants.map((v) => v.shortLabel),
        ["Neon", "Carbon"]
      );
      assert.equal(grouped[2].family, "Auto");
      assert.equal(grouped[2].variants[0].shortLabel, "");
    });
  });

  describe("Turbo / No-question approval helpers", () => {
    it("isNoQuestionApprovalMode matches turbo and yolo only", () => {
      assert.equal(isNoQuestionApprovalMode("turbo"), true);
      assert.equal(isNoQuestionApprovalMode("TURBO"), true);
      assert.equal(isNoQuestionApprovalMode("yolo"), true);
      assert.equal(isNoQuestionApprovalMode("auto"), false);
      assert.equal(isNoQuestionApprovalMode("accept-edits"), false);
      assert.equal(isNoQuestionApprovalMode("default"), false);
      assert.equal(isNoQuestionApprovalMode("plan"), false);
      assert.equal(isNoQuestionApprovalMode(undefined), false);
    });

    it("pickAutoApprovePermissionOption prefers allow_always, then allow_once, then name/fallback", () => {
      assert.equal(
        pickAutoApprovePermissionOption([
          { optionId: "once", kind: "allow_once", name: "Allow once" },
          { optionId: "always", kind: "allow_always", name: "Allow always" },
        ]),
        "always"
      );
      assert.equal(
        pickAutoApprovePermissionOption([
          { optionId: "deny", kind: "reject_once", name: "Reject" },
          { optionId: "once", kind: "allow_once", name: "Allow once" },
        ]),
        "once"
      );
      assert.equal(
        pickAutoApprovePermissionOption([
          { optionId: "cancel", name: "Cancel" },
          { optionId: "proceed_custom", name: "Proceed" },
        ]),
        "proceed_custom"
      );
      assert.equal(
        pickAutoApprovePermissionOption([{ optionId: "fallback_opt", name: "OK" }]),
        "fallback_opt"
      );
      assert.equal(pickAutoApprovePermissionOption([]), null);
    });
  });

  describe("Compact token & cumulative duration formatting", () => {
    it("formats tokens across raw, thousands (k), millions (M), and billions (B) cleanly", () => {
      assert.equal(formatCompactTokens(0), "0");
      assert.equal(formatCompactTokens(-5), "0");
      assert.equal(formatCompactTokens(850), "850");
      assert.equal(formatCompactTokens(30939), "31k");
      assert.equal(formatCompactTokens(999600), "1M");
      assert.equal(formatCompactTokens(1891000), "1.89M");
      assert.equal(formatCompactTokens(12340000), "12.3M");
      assert.equal(formatCompactTokens(150200000), "150M");
      assert.equal(formatCompactTokens(999600000), "1B");
      assert.equal(formatCompactTokens(1250000000), "1.25B");
      assert.equal(formatCompactTokens(25600000000), "25.6B");
    });

    it("formats elapsed duration across seconds, minutes, and hours", () => {
      assert.equal(formatElapsedDuration(0), "0s");
      assert.equal(formatElapsedDuration(45_000), "45s");
      assert.equal(formatElapsedDuration(157_000), "2m37s");
      assert.equal(formatElapsedDuration(3_903_000), "1h05m03s");
    });
  });
});
