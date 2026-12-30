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

describe("hookManager (non-destructive merge & ignore entries)", () => {
  it("merges only agy-harness-guard without clobbering existing user hooks and updates ignore files", async () => {
    const { ensureHarnessHookInstalled, HARNESS_HOOK_KEY } = await loadBundledModule(
      "src/orchestrator/hookManager.ts"
    );

    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-hookmgr-"));
    try {
      fs.mkdirSync(path.join(ws, ".agents"), { recursive: true });
      const userHooks = {
        "my-custom-linter": {
          PostToolUse: [
            { matcher: "run_command", hooks: [{ type: "command", command: "echo ok", timeout: 5 }] },
          ],
        },
      };
      fs.writeFileSync(path.join(ws, ".agents", "hooks.json"), JSON.stringify(userHooks, null, 2), "utf8");
      fs.writeFileSync(path.join(ws, ".gitignore"), "node_modules/\n", "utf8");
      fs.writeFileSync(path.join(ws, ".vscodeignore"), "src/**\n", "utf8");

      const res = ensureHarnessHookInstalled(ws, process.cwd());
      assert.equal(res.updated, true);
      assert.equal(fs.existsSync(res.scriptPath), true);

      const merged = JSON.parse(fs.readFileSync(res.hooksPath, "utf8"));
      assert.deepEqual(merged["my-custom-linter"], userHooks["my-custom-linter"]);
      assert.ok(merged[HARNESS_HOOK_KEY]);

      assert.match(fs.readFileSync(path.join(ws, ".gitignore"), "utf8"), /\.agy-run\//);
      assert.match(fs.readFileSync(path.join(ws, ".vscodeignore"), "utf8"), /\.agy-run\/\*\*/);

      // 2回目は冪等 (updated=false)
      const second = ensureHarnessHookInstalled(ws, process.cwd());
      assert.equal(second.updated, false);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("safely rejects malformed hooks.json with a clear error", async () => {
    const { ensureHarnessHookInstalled } = await loadBundledModule(
      "src/orchestrator/hookManager.ts"
    );
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-hookmgr-bad-"));
    try {
      fs.mkdirSync(path.join(ws, ".agents"), { recursive: true });
      fs.writeFileSync(path.join(ws, ".agents", "hooks.json"), "{ invalid json", "utf8");
      assert.throws(() => ensureHarnessHookInstalled(ws, process.cwd()), /Invalid JSON/);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("writeJsonAtomic overwrites cleanly across rapid writes and leaves no .tmp files", async () => {
    const { writeJsonAtomic } = await loadBundledModule("src/orchestrator/hookManager.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-atomic-"));
    try {
      const target = path.join(ws, "state.json");
      for (let i = 1; i <= 25; i++) {
        writeJsonAtomic(target, { seq: i, label: `step-${i}` });
      }
      const parsed = JSON.parse(fs.readFileSync(target, "utf8"));
      assert.deepEqual(parsed, { seq: 25, label: "step-25" });
      const leftoverTmp = fs.readdirSync(ws).filter((f) => f.endsWith(".tmp"));
      assert.deepEqual(leftoverTmp, []);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
