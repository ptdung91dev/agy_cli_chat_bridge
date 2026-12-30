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

describe("resourceGovernor (Green / Yellow / Red zones & safe pruning)", () => {
  it("calculates maxWorkers accurately across C: disk, RAM, cache, and quota thresholds", async () => {
    const { evaluateResourceGovernor } = await loadBundledModule(
      "src/orchestrator/resourceGovernor.ts"
    );

    const base = {
      capturedAt: new Date().toISOString(),
      freeRamGB: 15.66,
      totalRamGB: 27.69,
      physicalCores: 16,
      freeDiskC_GB: 411,
      agyCacheMB: 302,
      runDirMB: 10,
      quota5hPct: 100,
      quotaWeeklyPct: 100,
    };

    const green = evaluateResourceGovernor(base, 3, 0.5);
    assert.equal(green.zone, "green");
    assert.equal(green.maxWorkers, 3);

    const yellowDisk = evaluateResourceGovernor({ ...base, freeDiskC_GB: 15 }, 3, 0.5);
    assert.equal(yellowDisk.zone, "yellow");
    assert.equal(yellowDisk.maxWorkers, 1);

    const redDisk = evaluateResourceGovernor({ ...base, freeDiskC_GB: 8 }, 3, 0.5);
    assert.equal(redDisk.zone, "red");
    assert.equal(redDisk.maxWorkers, 0);

    const yellowRam = evaluateResourceGovernor({ ...base, freeRamGB: 4.5 }, 3, 0.5);
    assert.equal(yellowRam.zone, "yellow");
    assert.equal(yellowRam.maxWorkers, 1);

    const redRam = evaluateResourceGovernor({ ...base, freeRamGB: 2.2 }, 3, 0.5);
    assert.equal(redRam.zone, "red");
    assert.equal(redRam.maxWorkers, 0);

    const redQuota = evaluateResourceGovernor({ ...base, quota5hPct: 5 }, 3, 0.5);
    assert.equal(redQuota.zone, "red");
    assert.equal(redQuota.maxWorkers, 0);

    const multiYellow = evaluateResourceGovernor(
      { ...base, freeDiskC_GB: 15, freeRamGB: 4.5, quota5hPct: 20 },
      3,
      0.5
    );
    assert.equal(multiYellow.zone, "yellow");
    assert.equal(multiYellow.maxWorkers, 1);
    assert.ok(multiYellow.reasons.some((r) => /disk|C:/i.test(r)));
    assert.ok(multiYellow.reasons.some((r) => /RAM/i.test(r)));
    assert.ok(multiYellow.reasons.some((r) => /quota/i.test(r)));
  });

  it("pruneOldRuns deletes only completed runs and keeps active runs", async () => {
    const { pruneOldRuns } = await loadBundledModule("src/orchestrator/resourceGovernor.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-prune-"));
    try {
      const mkRun = (id, stage, updatedAt) => {
        const d = path.join(ws, ".agy-run", id);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(
          path.join(d, "state.json"),
          JSON.stringify({ runId: id, stage, updatedAt }),
          "utf8"
        );
      };
      mkRun("old-done", "COMPLETED", "2026-01-01T00:00:00Z");
      mkRun("active-run", "G5_EXECUTE", "2026-01-02T00:00:00Z");
      mkRun("new-done", "COMPLETED", "2026-01-03T00:00:00Z");
      const cpDir = path.join(ws, ".agy-run", "chat-checkpoints", "blobs");
      fs.mkdirSync(cpDir, { recursive: true });
      fs.writeFileSync(path.join(cpDir, "abc123"), "checkpoint-blob", "utf8");
      const miscDir = path.join(ws, ".agy-run", "custom-cache");
      fs.mkdirSync(miscDir, { recursive: true });
      fs.writeFileSync(path.join(miscDir, "data.bin"), "keep", "utf8");

      const res = pruneOldRuns(ws, 2, 1024 * 1024);
      assert.deepEqual(res.removedRunIds, ["old-done"]);
      assert.equal(fs.existsSync(path.join(ws, ".agy-run", "active-run")), true);
      assert.equal(fs.existsSync(path.join(ws, ".agy-run", "new-done")), true);
      assert.equal(fs.existsSync(path.join(ws, ".agy-run", "chat-checkpoints")), true);
      assert.equal(fs.existsSync(miscDir), true);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
