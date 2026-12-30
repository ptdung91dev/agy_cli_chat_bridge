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

describe("sessionHistory", () => {
  it("cleans up empty default titles, undefined IDs, and duplicate entries automatically", async () => {
    const { sanitizeSavedSessions } = await loadBundledModule(
      "src/services/sessionHistory.ts"
    );

    const raw = [
      { sessionId: undefined, title: "復元されたセッション", updatedAt: "2026-01-01T00:00:00Z" },
      { sessionId: "empty-1", title: "新しいチャット", updatedAt: "2026-01-01T00:00:00Z" },
      { sessionId: "empty-2", title: "   ", updatedAt: "2026-01-01T00:00:00Z" },
      { sessionId: "ok-1", title: "バグ修正について", updatedAt: "2026-01-02T00:00:00Z" },
      { sessionId: "ok-1", title: "重複エントリ", updatedAt: "2026-01-01T00:00:00Z" },
    ];

    const res = sanitizeSavedSessions(raw);
    assert.equal(res.changed, true);
    assert.equal(res.sessions.length, 1);
    assert.equal(res.sessions[0].sessionId, "ok-1");
    assert.equal(res.sessions[0].title, "バグ修正について");
  });

  it("registers executed prompts at the top of history and preserves manually renamed titles", async () => {
    const { upsertActiveSessionOnPrompt, removeSessionById, isMissingCliSessionError } =
      await loadBundledModule("src/services/sessionHistory.ts");

    const step1 = upsertActiveSessionOnPrompt(
      [],
      "sess-1",
      "テスト仕様を整理してください",
      "auto",
      30,
      "2026-12-18T10:00:00Z"
    );
    assert.equal(step1.length, 1);
    assert.equal(step1[0].title, "テスト仕様を整理してください");

    // ユーザーが手動で付けたタイトルは追加プロンプト後も維持する
    const renamed = [{ ...step1[0], title: "カスタム名" }];
    const step2 = upsertActiveSessionOnPrompt(
      renamed,
      "sess-1",
      "次の質問です",
      "gemini-2.5-pro",
      30,
      "2026-12-18T10:05:00Z"
    );
    assert.equal(step2[0].title, "カスタム名");
    assert.equal(step2[0].modelId, "gemini-2.5-pro");

    const removed = removeSessionById(step2, "sess-1");
    assert.equal(removed.removed, true);
    assert.equal(removed.sessions.length, 0);

    assert.equal(
      isMissingCliSessionError(
        'ACP エラー -32603: Internal error ({"details":"Invalid session identifier \\"abc\\". Searched for sessions in ..."})'
      ),
      true
    );
    assert.equal(isMissingCliSessionError("Network timeout"), false);
  });
});
