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

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-skill-test-"));
  const workspaceRoot = path.join(root, "ws");
  const homeDir = path.join(root, "home");
  fs.mkdirSync(path.join(workspaceRoot, ".agents", "skills"), { recursive: true });
  fs.mkdirSync(path.join(homeDir, ".gemini", "skills"), { recursive: true });
  return { root, workspaceRoot, homeDir };
}

describe("skillManager (.agents/skills & .agents/skills.json)", () => {
  it("parses and re-serializes YAML frontmatter while preserving extra fields", async () => {
    const { parseSkillMarkdown, serializeSkillMarkdown } = await loadBundledModule(
      "src/services/skillManager.ts"
    );

    const raw = [
      "---",
      "name: change-app-name",
      "description: 'Đổi tên ứng dụng Electron.'",
      "argument-hint: 'Tên mới'",
      "metadata:",
      "  version: v1",
      "---",
      "",
      "## 手順",
      "1. package.json を更新",
    ].join("\r\n");

    const parsed = parseSkillMarkdown(raw, "fallback");
    assert.equal(parsed.name, "change-app-name");
    assert.equal(parsed.description, "Đổi tên ứng dụng Electron.");
    assert.equal(parsed.extras["argument-hint"], "Tên mới");
    assert.match(parsed.body, /## 手順/);

    const saved = serializeSkillMarkdown(
      parsed.name,
      "Electron アプリ名を変更する",
      parsed.body,
      parsed.rawFrontmatterLines
    );
    assert.match(saved, /argument-hint: 'Tên mới'/);
    assert.match(saved, /version: v1/);
    assert.match(saved, /description: 'Electron アプリ名を変更する'/);
  });

  it("creates, lists, edits, and deletes skills in .agents/skills/", async () => {
    const {
      saveWorkspaceSkill,
      listWorkspaceSkills,
      readWorkspaceSkillDetail,
      deleteWorkspaceSkill,
    } = await loadBundledModule("src/services/skillManager.ts");

    const { root, workspaceRoot, homeDir } = makeTempEnv();
    try {
      assert.throws(() =>
        saveWorkspaceSkill(
          workspaceRoot,
          { isNew: true, name: "../evil", description: "bad", body: "x" },
          homeDir
        )
      );
      const created = saveWorkspaceSkill(
        workspaceRoot,
        {
          isNew: true,
          name: "my-review",
          description: "コードレビュー用スキル",
          body: "## ルール\n- 厳密に確認する",
        },
        homeDir
      );
      assert.equal(created.name, "my-review");
      assert.equal(created.source, "agents");
      assert.match(created.filePath, /\.agents[\\/]+skills[\\/]+my-review[\\/]+SKILL\.md$/);

      const list = listWorkspaceSkills(workspaceRoot, homeDir);
      assert.equal(list.length, 1);
      assert.equal(list[0].enabled, true);

      saveWorkspaceSkill(
        workspaceRoot,
        {
          isNew: false,
          source: "agents",
          dirName: "my-review",
          name: "my-review",
          description: "更新後の説明",
          body: "## 更新後",
        },
        homeDir
      );
      const updated = readWorkspaceSkillDetail(workspaceRoot, "agents", "my-review", homeDir);
      assert.equal(updated.description, "更新後の説明");

      deleteWorkspaceSkill(workspaceRoot, "agents", "my-review", "my-review");
      assert.equal(listWorkspaceSkills(workspaceRoot, homeDir).length, 0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("safely updates exclude in .agents/skills.json and detects global conflicts and legacy .gemini/skills", async () => {
    const {
      saveWorkspaceSkill,
      setWorkspaceSkillEnabled,
      listWorkspaceSkills,
      getSkillsManifestPath,
    } = await loadBundledModule("src/services/skillManager.ts");

    const { root, workspaceRoot, homeDir } = makeTempEnv();
    try {
      const manifestPath = getSkillsManifestPath(workspaceRoot);
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({ entries: [{ path: ".agents/skills" }] }, null, 2),
        "utf8"
      );
      // グローバル ~/.gemini/skills/alpha を作成して競合確認
      fs.mkdirSync(path.join(homeDir, ".gemini", "skills", "alpha"), { recursive: true });
      fs.writeFileSync(
        path.join(homeDir, ".gemini", "skills", "alpha", "SKILL.md"),
        "---\nname: alpha\ndescription: global\n---\n",
        "utf8"
      );
      // レガシー .gemini/skills/old-skill
      fs.mkdirSync(path.join(workspaceRoot, ".gemini", "skills", "old-skill"), { recursive: true });
      fs.writeFileSync(
        path.join(workspaceRoot, ".gemini", "skills", "old-skill", "SKILL.md"),
        "---\nname: old-skill\ndescription: legacy\n---\n",
        "utf8"
      );

      saveWorkspaceSkill(workspaceRoot, { isNew: true, name: "alpha", description: "a", body: "a" }, homeDir);
      saveWorkspaceSkill(workspaceRoot, { isNew: true, name: "beta", description: "b", body: "b" }, homeDir);

      setWorkspaceSkillEnabled(workspaceRoot, "beta", false);
      const parsedManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      assert.deepEqual(parsedManifest.entries, [{ path: ".agents/skills" }]);
      assert.deepEqual(parsedManifest.exclude, ["beta"]);

      const list = listWorkspaceSkills(workspaceRoot, homeDir);
      const alpha = list.find((s) => s.name === "alpha");
      const beta = list.find((s) => s.name === "beta");
      const oldSkill = list.find((s) => s.name === "old-skill");
      assert.equal(alpha.shadowedByGlobal, true);
      assert.equal(beta.enabled, false);
      assert.equal(oldSkill.legacyGeminiDir, true);

      setWorkspaceSkillEnabled(workspaceRoot, "beta", true);
      const parsedAfter = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      assert.equal(parsedAfter.exclude, undefined);

      // 破損した skills.json は上書きせず例外を投げること
      fs.writeFileSync(manifestPath, "{ invalid json", "utf8");
      assert.throws(() => setWorkspaceSkillEnabled(workspaceRoot, "beta", false));
      assert.equal(fs.readFileSync(manifestPath, "utf8"), "{ invalid json");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
