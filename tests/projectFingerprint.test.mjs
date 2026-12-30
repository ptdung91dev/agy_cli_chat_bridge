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

describe("projectFingerprint & skillBootstrap", () => {
  it("identifies Next.js and WinUI projects accurately with zero tokens", async () => {
    const { fingerprintProject } = await loadBundledModule(
      "src/orchestrator/projectFingerprint.ts"
    );

    const nextWs = fs.mkdtempSync(path.join(os.tmpdir(), "agy-fp-next-"));
    const winuiWs = fs.mkdtempSync(path.join(os.tmpdir(), "agy-fp-winui-"));
    try {
      fs.mkdirSync(path.join(nextWs, "src", "app"), { recursive: true });
      fs.writeFileSync(
        path.join(nextWs, "package.json"),
        JSON.stringify({ dependencies: { next: "15.0.0", react: "19.0.0" }, devDependencies: { typescript: "5.8.0" }, scripts: { test: "vitest" } }),
        "utf8"
      );
      fs.writeFileSync(path.join(nextWs, "src", "app", "page.tsx"), "export default function Page() { return null; }\n", "utf8");

      const fpNext = fingerprintProject(nextWs);
      assert.ok(fpNext.detectedStacks.includes("nextjs"));
      assert.ok(fpNext.detectedStacks.includes("nextjs-app-router"));
      assert.ok(fpNext.detectedStacks.includes("typescript"));
      assert.match(fpNext.stackFingerprintHash, /^sha256:/);

      fs.writeFileSync(
        path.join(winuiWs, "App.csproj"),
        "<Project><PropertyGroup><UseWinUI>true</UseWinUI></PropertyGroup></Project>",
        "utf8"
      );
      const fpWin = fingerprintProject(winuiWs);
      assert.ok(fpWin.detectedStacks.includes("dotnet"));
      assert.ok(fpWin.detectedStacks.includes("winui"));
      assert.notEqual(fpNext.stackFingerprintHash, fpWin.stackFingerprintHash);
    } finally {
      fs.rmSync(nextWs, { recursive: true, force: true });
      fs.rmSync(winuiWs, { recursive: true, force: true });
    }
  });

  it("outputs proposed skills without overwriting user skills, detects broken refs, and supports rollback", async () => {
    const { fingerprintProject } = await loadBundledModule("src/orchestrator/projectFingerprint.ts");
    const {
      bootstrapDefaultStackSkills,
      inspectSkillHealth,
      applyManagedSkillUpdate,
      rollbackManagedSkill,
    } = await loadBundledModule("src/orchestrator/skillBootstrap.ts");

    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-skillboot-"));
    try {
      fs.mkdirSync(path.join(ws, "src"), { recursive: true });
      fs.writeFileSync(path.join(ws, "package.json"), JSON.stringify({ devDependencies: { typescript: "5.8.0" }, scripts: { test: "node --test" } }), "utf8");
      const sampleFile = path.join(ws, "src", "demo.ts");
      fs.writeFileSync(sampleFile, "export const ok = 1;\n", "utf8");

      // ユーザー作成の stack-frontend を先に作成
      const userSkillPath = path.join(ws, ".agents", "skills", "stack-frontend", "SKILL.md");
      fs.mkdirSync(path.dirname(userSkillPath), { recursive: true });
      const userOriginal = "---\nname: stack-frontend\ndescription: user custom\n---\n\nKEEP ME\n";
      fs.writeFileSync(userSkillPath, userOriginal, "utf8");

      const fp = fingerprintProject(ws);
      const res = bootstrapDefaultStackSkills(ws, fp);
      assert.ok(res.proposed.includes("stack-frontend"));
      assert.ok(res.written.includes("stack-backend"));
      assert.equal(fs.readFileSync(userSkillPath, "utf8"), userOriginal);

      // 存在しない参照パスを含む更新は reject されること
      const bad = applyManagedSkillUpdate(
        ws,
        "stack-backend",
        "---\nname: stack-backend\ndescription: x\nmanaged-by: agy-harness\n---\n\nSee `src/nonexistent-file.ts`.\n"
      );
      assert.equal(bad.action, "rejected");

      // 管理スキル更新 + backup + rollback
      const v2 = `---\nname: stack-backend\ndescription: updated\nmanaged-by: agy-harness\nstack-fingerprint: '${fp.stackFingerprintHash}'\n---\n\nUpdated \`src/demo.ts\`.\n`;
      const upd = applyManagedSkillUpdate(ws, "stack-backend", v2);
      assert.equal(upd.action, "written");
      assert.ok(upd.backupPath && fs.existsSync(upd.backupPath));

      // サンプルファイル削除で broken_ref 検出
      fs.rmSync(sampleFile);
      const health = inspectSkillHealth(ws, fp);
      const be = health.find((h) => h.skillName === "stack-backend");
      assert.equal(be.status, "broken_ref");
      assert.ok(be.brokenPaths.includes("src/demo.ts"));

      const rb = rollbackManagedSkill(ws, "stack-backend");
      assert.equal(rb.restored, true);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
