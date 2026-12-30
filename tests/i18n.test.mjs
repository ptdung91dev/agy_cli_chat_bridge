import assert from "node:assert/strict";
import fs from "node:fs";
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

describe("i18n", () => {
  it("resolveUiLocale resolves en, vi, ja, and custom correctly", async () => {
    const { resolveUiLocale, t } = await loadBundledModule("src/shared/i18n.ts");
    assert.equal(resolveUiLocale("en"), "en");
    assert.equal(resolveUiLocale("vi"), "vi");
    assert.equal(resolveUiLocale("ja"), "ja");
    assert.equal(resolveUiLocale("custom"), "en");
    assert.equal(resolveUiLocale(undefined), "en");
    assert.equal(t("en", "queueTitle", { count: 3 }), "Queued (3)");
    assert.equal(t("vi", "queueTitle", { count: 3 }), "Đang chờ (3)");
    assert.equal(t("ja", "queueTitle", { count: 3 }), "送信待ち (3)");
  });

  it("all keys match across en, vi, and ja with no empty values", async () => {
    const { UI_MESSAGES } = await loadBundledModule("src/shared/i18n.ts");
    const enKeys = Object.keys(UI_MESSAGES.en).sort();
    for (const loc of ["vi", "ja"]) {
      const keys = Object.keys(UI_MESSAGES[loc]).sort();
      assert.deepEqual(keys, enKeys, `Locale '${loc}' keys mismatch`);
      for (const k of keys) {
        assert.ok(String(UI_MESSAGES[loc][k]).trim().length > 0, `Empty value for ${loc}.${k}`);
      }
    }
  });

  it("package.json uses English consistently with replyLanguage defaulting to en in order en -> vi -> ja -> custom", () => {
    const raw = fs.readFileSync(path.resolve("package.json"), "utf8");
    assert.doesNotMatch(raw, /[\u3040-\u30ff\u4e00-\u9faf]/);
    const pkg = JSON.parse(raw);
    assert.equal(pkg.name, "agy-cli-chat-bridge");
    assert.equal(pkg.displayName, "Antigravity CLI Chat Bridge");
    const replyLang = pkg.contributes.configuration.properties["geminiCliChat.replyLanguage"];
    assert.equal(replyLang.default, "en");
    assert.deepEqual(replyLang.enum, ["en", "vi", "ja", "custom"]);
    assert.equal(pkg.contributes.configuration.properties["geminiCliChat.defaultApprovalMode"].default, "auto");
  });
});
