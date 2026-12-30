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

describe("Harness inline chat integration & live events", () => {
  it("chatViewProvider HTML は独立 2 タブ (Chat / Team AI) を持ち、composer 内の切替を持たないこと", () => {
    const src = fs.readFileSync(path.resolve("src/extension/chatViewProvider.ts"), "utf8");
    assert.doesNotMatch(src, /id="harnessPanel"/);
    assert.doesNotMatch(src, /id="btnHarness"/);
    assert.doesNotMatch(src, /id="composerModeToggle"/);
    assert.match(src, /id="tabChat"/);
    assert.match(src, /id="tabTeam"/);
    assert.match(src, /id="btnCheckpoints"/);
    assert.match(src, /id="checkpointDockSlot"/);
    assert.match(src, /id="harnessDockSlot"/);
  });

  it("DagScheduler の activityLog・abortRun・stop guard・多言語 escalation が機能すること", async () => {
    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-inline-test-"));
    try {
      const sched = new DagScheduler({
        workspaceRoot: root,
        callbacks: { getLocale: () => "vi" },
      });
      const runDir = sched.getRunDir("run-test-1");
      fs.mkdirSync(runDir, { recursive: true });
      const state = {
        runId: "run-test-1",
        workspaceRoot: root,
        originalRequest: "Test inline harness",
        flowTier: "small",
        stage: "WAITING_USER",
        milestones: [],
        tasks: [],
        reviewRound: 0,
        maxReviewRounds: 3,
        specRound: 1,
        evidence: [],
        escalations: [],
        touchedFiles: [],
        usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      fs.writeFileSync(sched.getStatePath("run-test-1"), JSON.stringify(state, null, 2), "utf8");

      const aborted = sched.abortRun("run-test-1");
      assert.equal(aborted.stage, "STOPPED");
      assert.ok(Array.isArray(aborted.activityLog) && aborted.activityLog.length >= 1);
      assert.match(aborted.phaseDetail, /Đã hủy/);

      // stopSingleWorker updates agent node and records milestone cleanly (even on fresh scheduler)
      state.agents = [
        {
          id: "spec-r1",
          role: "spec_writer",
          title: "Spec Writer (r1)",
          waveIndex: 0,
          status: "running",
          dependsOn: [],
          ownedPaths: ["read-only"],
          tokens: 0,
          tools: [],
        },
      ];
      fs.writeFileSync(sched.getStatePath("run-test-1"), JSON.stringify(state, null, 2), "utf8");
      const freshSched = new DagScheduler({
        workspaceRoot: root,
        callbacks: { getLocale: () => "vi" },
      });
      await freshSched.stopSingleWorker("run-test-1", "spec-r1");
      const updated = JSON.parse(fs.readFileSync(freshSched.getStatePath("run-test-1"), "utf8"));
      assert.equal(updated.agents[0].status, "stopped");
      assert.ok(Array.isArray(updated.timeline) && updated.timeline.length >= 1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("WorkerRunner.getActiveWorkers が空から開始し安全に動作すること", async () => {
    const { WorkerRunner } = await loadBundledModule("src/orchestrator/workerRunner.ts");
    const runner = new WorkerRunner();
    assert.deepEqual(runner.getActiveWorkers(), []);
    assert.equal(await runner.killSingleTask("missing", "task"), false);
  });
});
