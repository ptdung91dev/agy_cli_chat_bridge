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

describe("replyLanguage", () => {
  it("不明・空の値はデフォルトの英語 (en) に正規化すること", async () => {
    const { DEFAULT_REPLY_LANGUAGE, normalizeReplyLanguageMode } = await loadBundledModule(
      "src/services/replyLanguage.ts"
    );
    assert.equal(DEFAULT_REPLY_LANGUAGE, "en");
    assert.equal(normalizeReplyLanguageMode(undefined), "en");
    assert.equal(normalizeReplyLanguageMode(""), "en");
    assert.equal(normalizeReplyLanguageMode("unknown"), "en");
    assert.equal(normalizeReplyLanguageMode("vi"), "vi");
    assert.equal(normalizeReplyLanguageMode("ja"), "ja");
    assert.equal(normalizeReplyLanguageMode("custom"), "custom");
  });

  it("通常プロンプトには選択言語の指示を先頭付与し、スラッシュコマンドには付与しないこと", async () => {
    const { applyReplyLanguageToPromptText } = await loadBundledModule(
      "src/services/replyLanguage.ts"
    );
    const jaRes = applyReplyLanguageToPromptText("Hello", "ja");
    assert.match(jaRes, /日本語/);
    assert.ok(jaRes.endsWith("Hello"));

    const enRes = applyReplyLanguageToPromptText("こんにちは", "en");
    assert.match(enRes, /English/);
    assert.ok(enRes.endsWith("こんにちは"));

    const viRes = applyReplyLanguageToPromptText("Explain", "vi");
    assert.match(viRes, /tiếng Việt/);
    assert.ok(viRes.endsWith("Explain"));

    const customRes = applyReplyLanguageToPromptText("Hi", "custom", "韓国語で簡潔に回答");
    assert.match(customRes, /韓国語で簡潔に回答/);

    const emptyCustom = applyReplyLanguageToPromptText("Hi", "custom", "   ");
    assert.equal(emptyCustom, "Hi");

    assert.equal(applyReplyLanguageToPromptText("/about", "ja"), "/about");
    assert.equal(applyReplyLanguageToPromptText("  /help  ", "en"), "  /help  ");
    assert.equal(applyReplyLanguageToPromptText("$my-skill test", "vi"), "$my-skill test");
  });

  it("~/.gemini/GEMINI.md 内の競合する言語ルールを検出すること", async () => {
    const { detectGeminiMdLanguageConflictText } = await loadBundledModule(
      "src/services/replyLanguage.ts"
    );
    const md = "*** Luôn phản hồi bằng tiếng Việt.\n*** Other rule.";
    assert.equal(
      detectGeminiMdLanguageConflictText(md, "ja"),
      "*** Luôn phản hồi bằng tiếng Việt."
    );
    assert.equal(detectGeminiMdLanguageConflictText(md, "vi"), null);
    assert.equal(detectGeminiMdLanguageConflictText(md, "custom"), null);
  });
});
