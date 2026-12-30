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

describe("ChatCheckpointManager (prompt checkpoint, restore & redo)", () => {
  it("restores modified files, deletes newly created files, and redoes cleanly", async () => {
    const { ChatCheckpointManager } = await loadBundledModule("src/services/chatCheckpointManager.ts");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-cp-test-"));
    try {
      const existingFile = path.join(root, "app.ts");
      fs.writeFileSync(existingFile, "const v = 1;\n", "utf8");

      const mgr = new ChatCheckpointManager(root);
      const cpId = mgr.beginPrompt("Update app and create helper");
      assert.ok(cpId.startsWith("cp-"));

      fs.writeFileSync(existingFile, "const v = 2;\n", "utf8");
      const newFile = path.join(root, "helper.ts");
      fs.writeFileSync(newFile, "export const ok = true;\n", "utf8");

      const summary = mgr.finalizePrompt(cpId);
      assert.ok(summary);
      assert.deepEqual(summary.files, [
        { path: "app.ts", action: "modified" },
        { path: "helper.ts", action: "created" },
      ]);

      const preview = mgr.previewRevert(cpId);
      assert.equal(preview?.files.length, 2);

      const reverted = mgr.revertToBefore(cpId);
      assert.ok(reverted);
      assert.equal(fs.readFileSync(existingFile, "utf8"), "const v = 1;\n");
      assert.equal(fs.existsSync(newFile), false);
      assert.equal(reverted.promptText, "Update app and create helper");
      assert.equal(mgr.getState().canRedo, true);
      assert.equal(mgr.getState().checkpoints[0].reverted, true);

      const redone = mgr.redoLastRevert();
      assert.ok(redone);
      assert.equal(fs.readFileSync(existingFile, "utf8"), "const v = 2;\n");
      assert.equal(fs.readFileSync(newFile, "utf8"), "export const ok = true;\n");
      assert.equal(mgr.getState().canRedo, false);
      assert.equal(mgr.getState().checkpoints[0].reverted, false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
