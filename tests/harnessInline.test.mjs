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
  it("chatViewProvider HTML has two independent tabs (Chat / Team AI) without composer mode toggle", () => {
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

  it("DagScheduler supports activityLog, abortRun, stop guard, and localized escalation", async () => {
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

  it("WorkerRunner.getActiveWorkers starts empty and handles missing tasks safely", async () => {
    const { WorkerRunner } = await loadBundledModule("src/orchestrator/workerRunner.ts");
    const runner = new WorkerRunner();
    assert.deepEqual(runner.getActiveWorkers(), []);
    assert.equal(await runner.killSingleTask("missing", "task"), false);
  });

  it("executeSingleTask sets stage=FAILED, lastError, and clears activeWorker on lease or unleased path errors", async () => {
    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-task-fail-"));
    try {
      fs.mkdirSync(path.join(root, "src"), { recursive: true });
      fs.writeFileSync(path.join(root, "src", "a.ts"), "export const a = 1;\n", "utf8");

      const makeState = (runId) => {
        const now = new Date().toISOString();
        const task = {
          id: "T1",
          title: "Edit a.ts",
          role: "worker",
          requirementIds: ["REQ-1"],
          dependsOn: [],
          ownedPaths: ["src/a.ts"],
          forbiddenPaths: [],
          brief: "Update a.ts",
        };
        const tState = {
          task,
          waveIndex: 0,
          status: "pending",
          attempts: 0,
          changedFiles: [],
          tokensUsed: 0,
        };
        const state = {
          runId,
          workspaceRoot: root,
          originalRequest: "Test failure transition",
          flowTier: "small",
          stage: "G5_EXECUTE",
          activeWorker: "T1",
          phaseDetail: "update_steps (3.5s)",
          agents: [
            {
              id: "T1",
              role: "worker",
              title: "Edit a.ts",
              waveIndex: 2,
              status: "running",
              dependsOn: [],
              ownedPaths: ["src/a.ts"],
              tokens: 0,
              tools: [],
            },
          ],
          timeline: [],
          milestones: [],
          tasks: [tState],
          reviewRound: 0,
          maxReviewRounds: 1,
          specRound: 1,
          evidence: [],
          escalations: [],
          touchedFiles: [],
          usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
          createdAt: now,
          updatedAt: now,
        };
        return { state, tState };
      };

      // Case 1: unleased path modified
      const sched = new DagScheduler({
        workspaceRoot: root,
        callbacks: { getLocale: () => "vi" },
      });
      const { state: s1, tState: t1 } = makeState("run-unleased");
      fs.mkdirSync(sched.getRunDir(s1.runId), { recursive: true });
      sched.runner.run = async () => {
        fs.writeFileSync(path.join(root, "outside.txt"), "oops", "utf8");
        return {
          report: { status: "DONE", summary: "done", changedFiles: ["src/a.ts"], checksRun: [], risks: [] },
          rawResponse: "",
          exitCode: 0,
          quotaExceeded: false,
          timedOut: false,
          usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
        };
      };
      const ok1 = await sched.executeSingleTask(s1, t1, ["src/a.ts"], "gemini-helium-high");
      assert.equal(ok1, false);
      assert.equal(s1.stage, "FAILED");
      assert.equal(s1.activeWorker, undefined);
      assert.match(s1.lastError, /outside\.txt/);
      assert.equal(t1.status, "failed");
      assert.equal(s1.agents[0].status, "failed");
      fs.rmSync(path.join(root, "outside.txt"), { force: true });

      // Case 2: lease acquisition failure
      const { state: s2, tState: t2 } = makeState("run-lease-fail");
      fs.mkdirSync(sched.getRunDir(s2.runId), { recursive: true });
      sched.leaseManager.acquire({
        runId: "other-run",
        taskId: "other-task",
        ownedPaths: ["src/a.ts"],
      });
      const ok2 = await sched.executeSingleTask(s2, t2, ["src/a.ts"], "gemini-helium-high");
      assert.equal(ok2, false);
      assert.equal(s2.stage, "FAILED");
      assert.equal(s2.activeWorker, undefined);
      assert.match(s2.lastError, /T1/);
      assert.equal(t2.status, "blocked");
      assert.equal(s2.agents[0].status, "failed");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("captureWorkspaceManifest ignores .turbo, .cache, and *.tsbuildinfo", async () => {
    const { captureWorkspaceManifest } = await loadBundledModule("src/orchestrator/snapshotManager.ts");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-snap-ignore-"));
    try {
      fs.mkdirSync(path.join(root, ".turbo"), { recursive: true });
      fs.mkdirSync(path.join(root, ".cache"), { recursive: true });
      fs.mkdirSync(path.join(root, "src"), { recursive: true });
      fs.writeFileSync(path.join(root, ".turbo", "state.json"), "{}", "utf8");
      fs.writeFileSync(path.join(root, ".cache", "data.bin"), "x", "utf8");
      fs.writeFileSync(path.join(root, "tsconfig.tsbuildinfo"), "{}", "utf8");
      fs.writeFileSync(path.join(root, "src", "index.ts"), "export {};\n", "utf8");

      const manifest = captureWorkspaceManifest(root);
      const keys = Object.keys(manifest).sort();
      assert.deepEqual(keys, ["src/index.ts"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("checkCircuitBreakers ignores paused wall time, bypasses caps in Turbo mode, and stops running agents on cap", async () => {
    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-cb-test-"));
    try {
      const makeRunState = (runId, createdAtIso, totalTokens = 0) => ({
        runId,
        workspaceRoot: root,
        originalRequest: "Test circuit breakers",
        flowTier: "medium",
        stage: "G5_EXECUTE",
        activeWorker: "T6-integrate",
        agents: [
          {
            id: "T6-integrate",
            role: "worker",
            title: "Integrate",
            waveIndex: 3,
            status: "running",
            pid: 12345,
            dependsOn: [],
            ownedPaths: ["src/index.ts"],
            tokens: 0,
            tools: [],
          },
        ],
        timeline: [],
        milestones: [],
        tasks: [],
        reviewRound: 0,
        maxReviewRounds: 2,
        specRound: 1,
        evidence: [],
        escalations: [],
        touchedFiles: [],
        usage: {
          inputTokens: totalTokens,
          outputTokens: 0,
          cachedReadTokens: 0,
          thoughtTokens: 0,
          totalTokens,
        },
        activeElapsedMs: 0,
        createdAt: createdAtIso,
        updatedAt: createdAtIso,
      });

      const oldCreatedAt = new Date(Date.now() - 40 * 60 * 1000).toISOString();

      // 1) Paused wall-clock time (createdAt 40m ago) must NOT trigger cap when active session time is small
      const normalSched = new DagScheduler({
        workspaceRoot: root,
        callbacks: { getLocale: () => "en", isTurboMode: () => false },
      });
      const sPaused = makeRunState("run-paused", oldCreatedAt, 100_000);
      fs.mkdirSync(normalSched.getRunDir(sPaused.runId), { recursive: true });
      normalSched.sessionBaselineActiveMs = 0;
      normalSched.sessionBaselineTokens = 100_000;
      normalSched.activeSegmentStartedAt = Date.now() - 60_000; // 1m active
      assert.equal(normalSched.checkCircuitBreakers(sPaused), true);
      assert.equal(sPaused.stage, "G5_EXECUTE");
      assert.equal(sPaused.agents[0].status, "running");

      // 2) Turbo mode bypasses caps even when active time and tokens exceed normal limits
      const turboSched = new DagScheduler({
        workspaceRoot: root,
        callbacks: { getLocale: () => "en", isTurboMode: () => true },
      });
      const sTurbo = makeRunState("run-turbo", oldCreatedAt, 10_000_000);
      fs.mkdirSync(turboSched.getRunDir(sTurbo.runId), { recursive: true });
      turboSched.sessionBaselineActiveMs = 0;
      turboSched.sessionBaselineTokens = 0;
      turboSched.activeSegmentStartedAt = Date.now() - 200 * 60 * 1000;
      assert.equal(turboSched.checkCircuitBreakers(sTurbo), true);
      assert.equal(sTurbo.stage, "G5_EXECUTE");
      assert.equal(sTurbo.agents[0].status, "running");

      // 3) Non-Turbo cap trigger marks running agents stopped, clears pid & activeWorker
      const sCap = makeRunState("run-cap", oldCreatedAt, 100_000);
      fs.mkdirSync(normalSched.getRunDir(sCap.runId), { recursive: true });
      normalSched.sessionBaselineActiveMs = 0;
      normalSched.sessionBaselineTokens = 0;
      normalSched.activeSegmentStartedAt = Date.now() - 125 * 60 * 1000; // 125m > 120m
      assert.equal(normalSched.checkCircuitBreakers(sCap), false);
      assert.equal(sCap.stage, "STOPPED");
      assert.equal(sCap.activeWorker, undefined);
      assert.equal(sCap.agents[0].status, "stopped");
      assert.equal(sCap.agents[0].pid, undefined);
      assert.ok(sCap.agents[0].finishedAt);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("hydrateLatestUnfinishedRun marks crashed active run as STOPPED and reconcileStateForContinue audits tasks for resume", async () => {
    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-continue-test-"));
    try {
      fs.mkdirSync(path.join(root, "src"), { recursive: true });
      fs.writeFileSync(path.join(root, "src", "done.ts"), "export const ok = true;\n", "utf8");

      const runId = "run-interrupted-1";
      const now = new Date().toISOString();
      const rawState = {
        runId,
        workspaceRoot: root,
        originalRequest: "Build PDF editor",
        flowTier: "medium",
        stage: "G5_EXECUTE",
        activeWorker: "T2",
        agents: [
          {
            id: "T1",
            role: "worker",
            title: "Task 1",
            waveIndex: 2,
            status: "completed",
            dependsOn: [],
            ownedPaths: ["src/done.ts"],
            tokens: 100,
            tools: [],
          },
          {
            id: "T2",
            role: "worker",
            title: "Task 2",
            waveIndex: 2,
            status: "running",
            pid: 99999,
            dependsOn: ["T1"],
            ownedPaths: ["src/t2.ts"],
            tokens: 200,
            tools: [],
          },
          {
            id: "T3",
            role: "worker",
            title: "Task 3",
            waveIndex: 3,
            status: "failed",
            dependsOn: ["T2"],
            ownedPaths: ["src/t3.ts"],
            tokens: 150,
            tools: [],
          },
        ],
        timeline: [],
        milestones: [],
        tasks: [
          {
            task: { id: "T1", title: "Task 1", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: ["src/done.ts"], forbiddenPaths: [], brief: "b1" },
            waveIndex: 0,
            status: "completed",
            attempts: 1,
            changedFiles: ["src/done.ts"],
            tokensUsed: 100,
          },
          {
            task: { id: "T2", title: "Task 2", role: "worker", requirementIds: ["R2"], dependsOn: ["T1"], ownedPaths: ["src/t2.ts"], forbiddenPaths: [], brief: "b2" },
            waveIndex: 0,
            status: "running",
            attempts: 1,
            conversationId: "stale-t2",
            lastError: "sleep killed",
            changedFiles: [],
            tokensUsed: 200,
          },
          {
            task: { id: "T3", title: "Task 3", role: "worker", requirementIds: ["R3"], dependsOn: ["T2"], ownedPaths: ["src/t3.ts"], forbiddenPaths: [], brief: "b3" },
            waveIndex: 1,
            status: "failed",
            attempts: 2,
            conversationId: "stale-t3",
            lastError: "err",
            changedFiles: [],
            tokensUsed: 150,
          },
        ],
        reviewRound: 2,
        maxReviewRounds: 2,
        specRound: 1,
        evidence: [],
        escalations: [
          {
            id: "esc-1",
            runId,
            kind: "rule_violation",
            title: "Confirm",
            message: "msg",
            options: ["Allow"],
            createdAt: now,
            resolved: false,
          },
        ],
        touchedFiles: ["src/done.ts"],
        usage: { inputTokens: 10, outputTokens: 10, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 20 },
        createdAt: now,
        updatedAt: now,
      };

      const sched = new DagScheduler({
        workspaceRoot: root,
        callbacks: { getLocale: () => "vi" },
      });
      const runDir = sched.getRunDir(runId);
      fs.mkdirSync(runDir, { recursive: true });
      fs.writeFileSync(sched.getStatePath(runId), JSON.stringify(rawState, null, 2), "utf8");

      // 1) Startup hydration marks interrupted active run as STOPPED
      const hydrated = sched.hydrateLatestUnfinishedRun();
      assert.ok(hydrated);
      assert.equal(hydrated.stage, "STOPPED");
      assert.equal(hydrated.activeWorker, undefined);
      assert.equal(hydrated.agents[1].status, "stopped");
      assert.equal(hydrated.agents[1].pid, undefined);
      assert.ok(hydrated.lastError);

      // 2) Reconcile verifies completed task exists, requeues failed/running tasks, resolves escalations, bumps review rounds
      const res = sched.reconcileStateForContinue(hydrated);
      assert.equal(res.completedCount, 1);
      assert.deepEqual(res.requeuedIds, ["T2", "T3"]);
      assert.equal(hydrated.tasks[0].status, "completed");
      assert.equal(hydrated.tasks[1].status, "pending");
      assert.equal(hydrated.tasks[1].attempts, 0);
      assert.equal(hydrated.tasks[1].conversationId, undefined);
      assert.equal(hydrated.tasks[1].lastError, undefined);
      assert.equal(hydrated.tasks[2].status, "pending");
      assert.equal(hydrated.tasks[2].attempts, 0);
      assert.equal(hydrated.tasks[2].conversationId, undefined);
      assert.equal(hydrated.tasks[2].lastError, undefined);
      assert.equal(hydrated.escalations[0].resolved, true);
      assert.equal(hydrated.maxReviewRounds, 4);
      assert.ok(fs.existsSync(path.join(runDir, "briefing.md")));
      assert.ok(hydrated.timeline.length >= 2);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("records directiveSummary/resultSummary on agents and retains up to 180 activityLog entries", async () => {
    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-orgflow-test-"));
    try {
      const sched = new DagScheduler({
        workspaceRoot: root,
        callbacks: { getLocale: () => "en" },
      });
      const state = {
        runId: "run-flow",
        workspaceRoot: root,
        originalRequest: "Build Org-Flow",
        flowTier: "medium",
        stage: "G5_EXECUTE",
        agents: [],
        timeline: [],
        milestones: [],
        tasks: [],
        reviewRound: 0,
        maxReviewRounds: 2,
        specRound: 1,
        evidence: [],
        escalations: [],
        touchedFiles: [],
        usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      sched.upsertAgent(state, {
        id: "T1",
        role: "worker",
        title: "Build graph",
        waveIndex: 2,
        ownedPaths: ["src/a.ts"],
        directiveSummary: "Implement dynamic SVG edges",
        status: "running",
      });
      assert.equal(state.agents[0].directiveSummary, "Implement dynamic SVG edges");
      sched.finishAgent(state, "T1", "completed", 500, "2 file(s) updated");
      assert.equal(state.agents[0].resultSummary, "2 file(s) updated");

      for (let i = 0; i < 200; i++) {
        sched.recordActivity(state, "T1", "info", `log-${i}`, "done", false);
      }
      assert.equal(state.activityLog.length, 180);
      assert.equal(state.activityLog[0].summary, "log-20");
      assert.equal(state.activityLog[179].summary, "log-199");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
