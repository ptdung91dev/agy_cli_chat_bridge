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

describe("LeaseManager & SnapshotManager (Single Working Tree)", () => {
  it("supports exclusive lease acquire, conflict rejection, release, and GlobalBuildMutex serialization", async () => {
    const { LeaseManager, GlobalBuildMutex } = await loadBundledModule(
      "src/orchestrator/leaseManager.ts"
    );
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-lease-"));
    try {
      const lm = new LeaseManager(ws, process.pid);
      assert.equal(lm.acquire({ runId: "r1", taskId: "ui", ownedPaths: ["src/ui/**"] }), true);
      assert.equal(lm.acquire({ runId: "r1", taskId: "ui2", ownedPaths: ["src/ui/page.ts"] }), false);
      assert.equal(lm.acquire({ runId: "r1", taskId: "api", ownedPaths: ["src/api/**"] }), true);

      const persisted = JSON.parse(
        fs.readFileSync(path.join(ws, ".agy-run", "active-leases.json"), "utf8")
      );
      assert.equal(persisted.leases.length, 2);

      lm.release("r1", "ui");
      assert.equal(lm.acquire({ runId: "r1", taskId: "ui2", ownedPaths: ["src/ui/page.ts"] }), true);

      const mutex = new GlobalBuildMutex();
      const order = [];
      await Promise.all([
        mutex.runExclusive(async () => {
          order.push("start1");
          await new Promise((r) => setTimeout(r, 40));
          order.push("end1");
        }),
        mutex.runExclusive(async () => {
          order.push("start2");
          order.push("end2");
        }),
      ]);
      assert.deepEqual(order, ["start1", "end1", "start2", "end2"]);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("pre-image rollback and two-tier audit (unleasedPaths) avoid false positives on parallel workers", async () => {
    const {
      captureWorkspaceManifest,
      auditUnleasedPaths,
      auditWaveDelta,
      capturePreImage,
      rollbackTask,
    } = await loadBundledModule("src/orchestrator/snapshotManager.ts");

    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-snap-"));
    try {
      fs.mkdirSync(path.join(ws, "src", "ui"), { recursive: true });
      fs.mkdirSync(path.join(ws, "src", "api"), { recursive: true });
      fs.writeFileSync(path.join(ws, "src", "ui", "a.ts"), "orig-ui", "utf8");
      fs.writeFileSync(path.join(ws, "src", "api", "b.ts"), "orig-api", "utf8");
      fs.writeFileSync(path.join(ws, "package.json"), "{}", "utf8");

      const before = captureWorkspaceManifest(ws);
      capturePreImage(ws, "r1", "t-ui", ["src/ui/**"]);

      // t-ui と t-api が並列で各自の領域を変更
      fs.writeFileSync(path.join(ws, "src", "ui", "a.ts"), "edited-ui", "utf8");
      fs.writeFileSync(path.join(ws, "src", "ui", "new.ts"), "new-ui", "utf8");
      fs.writeFileSync(path.join(ws, "src", "api", "b.ts"), "edited-api", "utf8");

      const afterParallel = captureWorkspaceManifest(ws);
      const t1Audit = auditUnleasedPaths(before, afterParallel, ["src/ui/**", "src/api/**"]);
      assert.deepEqual(t1Audit.violations, [], "sibling worker edit must NOT trigger false positive");

      // t-ui のみロールバック -> api の変更は保持されること
      const rb = rollbackTask(ws, "r1", "t-ui");
      assert.deepEqual(rb.restored, ["src/ui/a.ts"]);
      assert.deepEqual(rb.deleted, ["src/ui/new.ts"]);
      assert.equal(fs.readFileSync(path.join(ws, "src", "ui", "a.ts"), "utf8"), "orig-ui");
      assert.equal(fs.existsSync(path.join(ws, "src", "ui", "new.ts")), false);
      assert.equal(fs.readFileSync(path.join(ws, "src", "api", "b.ts"), "utf8"), "edited-api");

      // 範囲外ファイル変更は Wave 監査で確実に検出
      fs.writeFileSync(path.join(ws, "package.json"), '{"bad":true}', "utf8");
      const afterLeak = captureWorkspaceManifest(ws);
      const waveAudit = auditWaveDelta(before, afterLeak, ["src/ui/**", "src/api/**"]);
      assert.deepEqual(waveAudit.violations, ["package.json"]);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
