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

describe("folderTrust (agy CLI trustedWorkspaces)", () => {
  it("reads and writes trustedWorkspaces in antigravity-cli/settings.json while preserving existing keys", async () => {
    const {
      normalizeTrustPath,
      getParentTrustPath,
      getAgySettingsPath,
      checkFolderTrust,
      saveFolderTrustDecision,
    } = await loadBundledModule("src/services/folderTrust.ts");

    assert.equal(normalizeTrustPath("E:\\Code Projects\\Demo\\", "win32"), "e:/code projects/demo");
    assert.equal(normalizeTrustPath("E:\\", "win32"), "e:/");
    assert.equal(getParentTrustPath("E:\\Code Projects\\Demo", "win32"), "E:\\Code Projects");
    assert.equal(getParentTrustPath("E:\\", "win32"), null);

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "agy-trust-"));
    try {
      const settingsPath = getAgySettingsPath(tmpHome);
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      fs.writeFileSync(
        settingsPath,
        JSON.stringify({ model: "Gemini Neon (High)", toolPermission: "request-review" }, null, 2),
        "utf8"
      );

      // 未登録は untrusted
      const initial = checkFolderTrust("C:\\Apps\\AppA", {
        homeDir: tmpHome,
        platform: "win32",
      });
      assert.equal(initial.isTrusted, false);
      assert.equal(initial.matchedRule, null);

      // TRUST_FOLDER 保存で該当フォルダのみ trusted、他キーは保持
      saveFolderTrustDecision("C:\\Apps\\AppA", "TRUST_FOLDER", {
        homeDir: tmpHome,
        platform: "win32",
      });
      const saved = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      assert.equal(saved.model, "Gemini Neon (High)");
      assert.equal(saved.toolPermission, "request-review");
      assert.deepEqual(saved.trustedWorkspaces, ["C:\\Apps\\AppA"]);

      assert.equal(
        checkFolderTrust("c:/apps/appa/", { homeDir: tmpHome, platform: "win32" }).isTrusted,
        true
      );
      assert.equal(
        checkFolderTrust("C:\\Apps\\AppB", { homeDir: tmpHome, platform: "win32" }).isTrusted,
        false
      );

      // 親フォルダを trustedWorkspaces に追加すると子フォルダも TRUST_PARENT 扱い
      saveFolderTrustDecision("C:\\Apps", "TRUST_PARENT", {
        homeDir: tmpHome,
        platform: "win32",
      });
      const inherited = checkFolderTrust("C:\\Apps\\AppB", {
        homeDir: tmpHome,
        platform: "win32",
      });
      assert.equal(inherited.isTrusted, true);
      assert.equal(inherited.matchedRule, "TRUST_PARENT");

      // 重複登録されないこと
      saveFolderTrustDecision("c:\\apps\\appa", "TRUST_FOLDER", {
        homeDir: tmpHome,
        platform: "win32",
      });
      const deduped = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      assert.equal(deduped.trustedWorkspaces.length, 2);

      // 破損 JSON は上書きせず例外を投げること
      fs.writeFileSync(settingsPath, "{ broken", "utf8");
      assert.throws(() =>
        saveFolderTrustDecision("C:\\Apps\\AppC", "TRUST_FOLDER", {
          homeDir: tmpHome,
          platform: "win32",
        })
      );
      assert.equal(fs.readFileSync(settingsPath, "utf8"), "{ broken");
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
