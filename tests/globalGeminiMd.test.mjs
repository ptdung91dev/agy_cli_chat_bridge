import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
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

describe("globalGeminiMd", () => {
  it("switches language rules and two hard-locked rules for each locale", async () => {
    const { composeGlobalGeminiMd } = await loadBundledModule(
      "src/services/globalGeminiMd.ts"
    );

    const ja = composeGlobalGeminiMd("ja", "", "");
    assert.match(ja, /常に日本語で回答してください。/);
    assert.match(ja, /Prisma に関連するコマンドは実行しないでください。/);
    assert.match(ja, /SQL クエリ（特に DELETE、UPDATE 文）は実行しないでください。/);

    const en = composeGlobalGeminiMd("en", "", "");
    assert.match(en, /Always respond in English\./);
    assert.match(en, /Do not run any commands related to Prisma\./);
    assert.match(en, /Do not execute SQL queries, especially DELETE and UPDATE statements\./);

    const vi = composeGlobalGeminiMd("vi", "", "");
    assert.match(vi, /Luôn phản hồi bằng tiếng Việt\./);
    assert.match(vi, /Không được chạy các command liên quan đến prisma\./);
    assert.match(vi, /Không được chạy SQL Querry, đặc biệt là các lệnh DELETE, UPDATE\./);

    const custom = composeGlobalGeminiMd("custom", "韓国語で簡潔に回答", "");
    assert.match(custom, /\*\*\* 韓国語で簡潔に回答/);
    assert.match(custom, /Prisma に関連するコマンドは実行しないでください。/);
    assert.match(custom, /SQL クエリ（特に DELETE、UPDATE 文）は実行しないでください。/);
  });

  it("preserves custom rules without duplicating existing language or locked rules", async () => {
    const { parseGlobalGeminiMd, composeGlobalGeminiMd } = await loadBundledModule(
      "src/services/globalGeminiMd.ts"
    );

    const existing = [
      "*** Luôn phản hồi bằng tiếng Việt.",
      "*** Không được chạy các command liên quan đến prisma.",
      "*** Không được chạy SQL Querry, đặc biệt là các lệnh DELETE, UPDATE.",
      "*** Always keep explanations concise.",
    ].join("\r\n");

    const parsed = parseGlobalGeminiMd(existing);
    assert.equal(parsed.hadLanguageRule, true);
    assert.equal(parsed.hadFixedRules, true);
    assert.equal(parsed.customRules, "*** Always keep explanations concise.");

    const updated = composeGlobalGeminiMd("ja", "", existing);
    const lines = updated.trim().split("\n");
    assert.equal(lines.length, 4);
    assert.equal(lines[0], "*** 常に日本語で回答してください。");
    assert.equal(lines[1], "*** Prisma に関連するコマンドは実行しないでください。");
    assert.equal(lines[2], "*** SQL クエリ（特に DELETE、UPDATE 文）は実行しないでください。");
    assert.equal(lines[3], "*** Always keep explanations concise.");
  });

  it("keeps the two hard-locked rules on empty save and syncs automatically on locale switch", async () => {
    const {
      readGlobalGeminiMdState,
      writeGlobalGeminiMd,
      syncGlobalGeminiMdLanguage,
    } = await loadBundledModule("src/services/globalGeminiMd.ts");

    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-md-test-"));
    try {
      const initial = readGlobalGeminiMdState("ja", "", root);
      assert.equal(initial.exists, false);
      assert.equal(initial.synced, false);

      // カスタムルールありで保存
      const saved = writeGlobalGeminiMd("vi", "", "*** Custom rule A", root);
      assert.equal(saved.exists, true);
      assert.equal(saved.synced, true);
      assert.equal(saved.customRules, "*** Custom rule A");

      // カスタムを空で保存しても固定 2 ルール + 言語ルールは必須で残る
      const cleared = writeGlobalGeminiMd("vi", "", "   ", root);
      assert.equal(cleared.customRules, "");
      const rawCleared = fs.readFileSync(cleared.filePath, "utf8");
      assert.match(rawCleared, /Không được chạy các command liên quan đến prisma\./);
      assert.match(rawCleared, /Không được chạy SQL Querry, đặc biệt là các lệnh DELETE, UPDATE\./);

      // カスタムルールを追加後に言語を切り替えるとカスタムが保持され固定ルールが翻訳される
      writeGlobalGeminiMd("vi", "", "*** Keep this rule", root);
      const syncedEn = syncGlobalGeminiMdLanguage("en", "", root);
      assert.equal(syncedEn.synced, true);
      assert.equal(syncedEn.customRules, "*** Keep this rule");
      const rawEn = fs.readFileSync(syncedEn.filePath, "utf8");
      assert.match(rawEn, /Always respond in English\./);
      assert.match(rawEn, /Do not run any commands related to Prisma\./);
      assert.match(rawEn, /Keep this rule/);

      // カスタム言語ルール切替時に旧カスタム言語行が残らないこと
      syncGlobalGeminiMdLanguage("custom", "タイ語で回答", root, "");
      const switchedCustom = syncGlobalGeminiMdLanguage(
        "custom",
        "韓国語で回答",
        root,
        "タイ語で回答"
      );
      assert.equal(switchedCustom.customRules, "*** Keep this rule");
      const rawCustom = fs.readFileSync(switchedCustom.filePath, "utf8");
      assert.doesNotMatch(rawCustom, /タイ語で回答/);
      assert.match(rawCustom, /韓国語で回答/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
