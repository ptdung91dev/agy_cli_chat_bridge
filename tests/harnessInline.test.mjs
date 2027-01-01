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

  it("runAcceptanceChecks creates verify tester node (waveIndex 80) and Org-Flow waveIndex order matches real CLI flow", async () => {
    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-waveorder-test-"));
    try {
      fs.mkdirSync(path.join(root, "src"), { recursive: true });
      fs.writeFileSync(path.join(root, "src", "ok.ts"), "export const ok = true;\n", "utf8");
      const sched = new DagScheduler({
        workspaceRoot: root,
        callbacks: { getLocale: () => "en" },
      });
      const now = new Date().toISOString();
      const state = {
        runId: "run-wave-order",
        workspaceRoot: root,
        originalRequest: "Verify wave ordering",
        flowTier: "medium",
        stage: "G6_INTEGRATE",
        agents: [],
        timeline: [],
        milestones: [],
        tasks: [],
        reviewRound: 0,
        maxReviewRounds: 2,
        specRound: 1,
        evidence: [],
        escalations: [],
        touchedFiles: ["src/ok.ts"],
        spec: {
          runId: "run-wave-order",
          version: 1,
          originalRequest: "Verify wave ordering",
          interpretation: "Verify wave ordering",
          goals: ["Verify"],
          nonGoals: [],
          assumptions: [],
          requirements: [
            {
              id: "R1",
              text: "Check static files",
              priority: "must",
              changeLocations: [{ path: "src/ok.ts", kind: "modify" }],
              acceptance: [
                { id: "AC1", how: "static", check: "src/ok.ts", expect: "exists" },
                { id: "AC2", how: "static", check: "src/missing.ts", expect: "exists" },
              ],
            },
          ],
          constraints: [],
          sharedFiles: ["src/ok.ts"],
          openQuestions: [],
        },
        usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
        createdAt: now,
        updatedAt: now,
      };
      fs.mkdirSync(sched.getRunDir(state.runId), { recursive: true });
      await sched.runAcceptanceChecks(state);

      const verifyNode = state.agents.find((a) => a.id === "verify");
      assert.ok(verifyNode, "runAcceptanceChecks must create verify tester node");
      assert.equal(verifyNode.role, "tester");
      assert.equal(verifyNode.waveIndex, 80);
      assert.equal(verifyNode.status, "failed", "verify node must fail when any AC fails");
      assert.equal(verifyNode.tools.length, 2);
      assert.equal(verifyNode.tools[0].status, "done");
      assert.equal(verifyNode.tools[1].status, "error");

      // Check full end-to-end waveIndex ordering produced by each stage:
      // spec-r1 (0) < spec-skeptic-r1 (1) < planner (10) < worker (20) < verify (80)
      // < review-r1 (100) < fix-r1 (101) < review-r2 (102) < final-acceptor (900)
      state.agents = [];
      state.specHash = "sha256:test";
      state.tasks = [
        {
          task: {
            id: "T1",
            title: "Task 1",
            role: "worker",
            requirementIds: ["R1"],
            dependsOn: [],
            ownedPaths: ["src/ok.ts"],
            forbiddenPaths: [],
            brief: "edit",
          },
          waveIndex: 0,
          status: "completed",
          attempts: 1,
          changedFiles: ["src/ok.ts"],
          tokensUsed: 0,
        },
      ];
      state.spec.requirements[0].acceptance = [
        { id: "AC1", how: "static", check: "src/ok.ts", expect: "exists" },
      ];
      await sched.runAcceptanceChecks(state);

      sched.runner.run = async (opts) => {
        if (opts.taskId === "spec-r1") {
          return {
            report: null,
            structuredOutput: state.spec,
            rawResponse: "",
            exitCode: 0,
            quotaExceeded: false,
            timedOut: false,
            usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
          };
        }
        if (opts.taskId === "spec-skeptic-r1" || opts.taskId === "review-r2") {
          return {
            report: null,
            structuredOutput: { findings: [] },
            rawResponse: "",
            exitCode: 0,
            quotaExceeded: false,
            timedOut: false,
            usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
          };
        }
        if (opts.taskId === "planner") {
          return {
            report: null,
            structuredOutput: {
              runId: state.runId,
              tasks: [
                {
                  id: "T1",
                  title: "Task 1",
                  role: "worker",
                  requirementIds: ["R1"],
                  dependsOn: [],
                  ownedPaths: ["src/ok.ts"],
                  forbiddenPaths: [],
                  brief: "edit",
                },
              ],
            },
            rawResponse: "",
            exitCode: 0,
            quotaExceeded: false,
            timedOut: false,
            usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
          };
        }
        if (opts.taskId === "review-r1") {
          return {
            report: null,
            structuredOutput: {
              findings: [
                {
                  id: "f1",
                  lens: "logic",
                  severity: "major",
                  file: "src/ok.ts",
                  evidence: "export const ok = true;",
                  message: "Fix check",
                  fix: "Adjust",
                },
              ],
            },
            rawResponse: "",
            exitCode: 0,
            quotaExceeded: false,
            timedOut: false,
            usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
          };
        }
        if (opts.taskId === "fix-r1") {
          return {
            report: { status: "DONE", summary: "fixed", changedFiles: [], checksRun: [], risks: [] },
            rawResponse: "",
            exitCode: 0,
            quotaExceeded: false,
            timedOut: false,
            usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
          };
        }
        return {
          report: null,
          structuredOutput: { verdict: "PASS", intentCheck: "ok", summary: "ok", failedCriteria: [] },
          rawResponse: "",
          exitCode: 0,
          quotaExceeded: false,
          timedOut: false,
          usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
        };
      };

      const specOk = await sched.runSpecStage(state, "w", "r");
      assert.equal(specOk, true);
      const planOk = await sched.runPlanStage(state, "r");
      assert.equal(planOk, true);
      await sched.runAcceptanceChecks(state);
      const revOk = await sched.runReviewStage(state, "w", "r");
      assert.equal(revOk, true);
      const accOk = await sched.runFinalAcceptanceStage(state, "r");
      assert.equal(accOk, true);

      const waveOf = (id) => state.agents.find((a) => a.id === id)?.waveIndex;
      const ordered = [
        ["spec-r1", waveOf("spec-r1")],
        ["spec-skeptic-r1", waveOf("spec-skeptic-r1")],
        ["planner", waveOf("planner")],
        ["T1", waveOf("T1")],
        ["verify", waveOf("verify")],
        ["review-r1", waveOf("review-r1")],
        ["fix-r1", waveOf("fix-r1")],
        ["review-r2", waveOf("review-r2")],
        ["final-acceptor", waveOf("final-acceptor")],
      ];
      for (let i = 0; i < ordered.length; i++) {
        assert.equal(typeof ordered[i][1], "number", `missing agent node for ${ordered[i][0]}`);
        if (i > 0) {
          assert.ok(
            ordered[i - 1][1] < ordered[i][1],
            `expected ${ordered[i - 1][0]} (${ordered[i - 1][1]}) < ${ordered[i][0]} (${ordered[i][1]})`
          );
        }
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("harnessPanel starts with no node selected and toggles inspector open/closed on click", () => {
    const src = fs.readFileSync(path.resolve("webview/harnessPanel.ts"), "utf8");
    assert.match(src, /let selectedNodeId:\s*string\s*\|\s*null\s*=\s*null;/);
    assert.match(src, /function buildInspectorHtml[\s\S]*?if\s*\(!selectedNodeId\)\s*return\s*"";/);
    assert.match(src, /selectedNodeId\s*=\s*selectedNodeId\s*===\s*id\s*\?\s*null\s*:\s*id;/);
    assert.match(src, /selectedNodeId\s*!==\s*null\s*&&\s*selectedNodeId\s*!==\s*LEAD_NODE_ID/);
  });

  it("tracks recovered node error badges, inspector error details, and bounded auto-continue rules", async () => {
    const hpSrc = fs.readFileSync(path.resolve("webview/harnessPanel.ts"), "utf8");
    assert.match(hpSrc, /h-node-err-badge/);
    assert.match(hpSrc, /h-insp-errors/);
    assert.match(hpSrc, /function getNodeErrorInfo/);

    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-recover-test-"));
    try {
      const sched = new DagScheduler({ workspaceRoot: root });
      const state = {
        runId: "run-recover-1",
        workspaceRoot: root,
        originalRequest: "test",
        flowTier: "medium",
        stage: "FAILED",
        lastError: "fix-r2: Worker returned BLOCKED status",
        autoContinueAttempts: 0,
        agents: [
          {
            id: "verify",
            role: "tester",
            title: "Verify",
            waveIndex: 80,
            status: "failed",
            dependsOn: [],
            ownedPaths: ["read-only"],
            tokens: 0,
            tools: [],
          },
          {
            id: "review-r1",
            role: "code_reviewer",
            title: "Review r1",
            waveIndex: 100,
            status: "completed",
            dependsOn: [],
            ownedPaths: ["read-only"],
            tokens: 0,
            tools: [],
          },
        ],
        milestones: [],
        tasks: [],
        reviewRound: 1,
        maxReviewRounds: 2,
        specRound: 1,
        evidence: [],
        escalations: [],
        touchedFiles: [],
        usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      sched.recordAgentError(state, "verify", "[R4-A1] (exit=1): cms_shell.tsx");
      sched.markPriorFailedNodesRecovered(state, 100);
      assert.equal(state.agents[0].errorCount, 1);
      assert.deepEqual(state.agents[0].errorDetails, ["[R4-A1] (exit=1): cms_shell.tsx"]);
      assert.equal(state.agents[0].recovered, true);

      // Re-failing the same node must clear recovered=false so UI shows it as failed again
      sched.finishAgent(state, "verify", "failed", 0, "Still failing");
      assert.equal(state.agents[0].recovered, false);
      assert.equal(state.agents[0].errorCount, 2);
      sched.markPriorFailedNodesRecovered(state, 100);
      assert.equal(state.agents[0].recovered, true);

      // Recoverable FAILED -> auto-continue allowed
      assert.equal(sched.canAutoContinueState(state), true);

      // Max 2 auto-continues reached -> stop
      state.autoContinueAttempts = 2;
      assert.equal(sched.canAutoContinueState(state), false);

      // Scope/security violation -> NEVER auto-continue
      state.autoContinueAttempts = 0;
      state.lastError = "Task 'T1' modified out-of-scope file(s): .env";
      assert.equal(sched.canAutoContinueState(state), false);

      // WAITING_USER with max_rounds -> auto-continue allowed
      state.stage = "WAITING_USER";
      state.lastError = undefined;
      state.escalations = [{ id: "esc-rev-1", runId: state.runId, kind: "max_rounds", title: "limit", message: "m", options: [], createdAt: new Date().toISOString(), resolved: false }];
      assert.equal(sched.canAutoContinueState(state), true);

      // WAITING_USER with rule_violation -> NEVER auto-continue
      state.escalations = [{ id: "esc-rule-1", runId: state.runId, kind: "rule_violation", title: "rule", message: "m", options: [], createdAt: new Date().toISOString(), resolved: false }];
      assert.equal(sched.canAutoContinueState(state), false);

      // PAUSED_QUOTA / STOPPED -> NEVER auto-continue
      state.stage = "PAUSED_QUOTA";
      assert.equal(sched.canAutoContinueState(state), false);
      state.stage = "STOPPED";
      assert.equal(sched.canAutoContinueState(state), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("uses unified single-row topbar and 2-layout searchable/date-filtered history in both Chat and Team AI", () => {
    const provSrc = fs.readFileSync(path.resolve("src/extension/chatViewProvider.ts"), "utf8");
    const mainSrc = fs.readFileSync(path.resolve("webview/main.ts"), "utf8");
    const hpSrc = fs.readFileSync(path.resolve("webview/harnessPanel.ts"), "utf8");
    const svcSrc = fs.readFileSync(path.resolve("src/orchestrator/orchestratorService.ts"), "utf8");

    // Old history button & popover and duplicate h-ctrl-bar are removed
    assert.doesNotMatch(provSrc, /id="btnHistory"/);
    assert.doesNotMatch(provSrc, /id="historyPanel"/);
    assert.doesNotMatch(hpSrc, /class="h-ctrl-bar"/);

    // Unified topbar hosts back button + tab-scoped controls (single reload button with Team refresh in menu)
    assert.match(provSrc, /id="btnBackToHistory"/);
    assert.match(provSrc, /id="teamTopControls"/);
    assert.match(provSrc, /id="btnTeamStop"/);
    assert.doesNotMatch(provSrc, /id="btnTeamSkills"/);
    assert.match(provSrc, /id="btnAutoBootstrapSkills"/);
    assert.match(provSrc, /id="skillsNoticeBanner"/);
    assert.match(mainSrc, /function showSkillsNotice\(/);
    assert.doesNotMatch(provSrc, /id="btnTeamRefresh"/);
    assert.match(provSrc, /id="btnMenuTeamRefresh"/);

    // Chat outer history view has search, date filter, descending sort, and view button
    assert.match(provSrc, /id="chatHistoryView"/);
    assert.match(provSrc, /id="chatHistorySearch"/);
    assert.match(provSrc, /id="chatHistoryDate"/);
    assert.match(mainSrc, /chatViewMode:\s*"history"\s*\|\s*"detail"\s*=\s*"history"/);
    assert.match(mainSrc, /toLocalDateKey\(s\.updatedAt\)/);

    // Team AI outer history view supports search, date filter, descending sort, and 50 runs
    assert.match(hpSrc, /data-h-hist-search/);
    assert.match(hpSrc, /data-h-hist-date/);
    assert.match(hpSrc, /toLocalDateKey\(r\.updatedAt\)/);
    assert.match(svcSrc, /listRecentRuns\(50\)/);

    // Fullview panels (Settings / Manual) must hide chat-history-view, Team AI #timeline, and banners
    const cssSrc = fs.readFileSync(path.resolve("webview/styles.css"), "utf8");
    assert.match(cssSrc, /\.app-shell\.is-fullview\s*>\s*\.chat-history-view/);
    assert.match(cssSrc, /\.app-shell\.is-fullview\s*>\s*#timeline/);
    assert.match(cssSrc, /\.app-shell\.is-team-tab:not\(\.is-fullview\)\s+#timeline/);
    assert.doesNotMatch(cssSrc, /\.app-shell\.is-team-tab\s+#timeline\s*\{/);

    // Clicking outside node boxes/inspector in Team AI timeline closes the inspector
    assert.match(hpSrc, /deps\.timeline\.addEventListener\("click"/);
    assert.match(hpSrc, /\[data-h-node\], \.h-inspector/);
    assert.match(hpSrc, /selectedNodeId = null;\s*render\(\);/);

    // Fixed-height tabbed inspector (zero layout jump on tab switch; amber/red error tabs)
    assert.match(hpSrc, /h-insp-tabbar/);
    assert.match(hpSrc, /data-h-insp-tab/);
    assert.match(hpSrc, /data-h-insp-collapse/);
    assert.match(hpSrc, /data-h-close-insp/);
    assert.match(cssSrc, /\.h-insp-tabbar\s+\.h-artifacts\s*\{[^}]*min-width:\s*0;/);
    assert.match(cssSrc, /\.h-lead-col\s*\{[^}]*max-width:\s*140px;[^}]*min-width:\s*0;/);
    assert.match(cssSrc, /\.h-node-box\.is-master\.is-square\s+\.h-node-cmd\.h-lead-cmd\s*\{[^}]*white-space:\s*normal;/);
    assert.match(hpSrc, /node\.id\s*===\s*"triage"/);
  });

  it("getNodeErrorInfo deduplicates verify errors against failed tools, ignores summary text, and keeps recovered=false while G7_REVIEW still has failed evidence", async () => {
    const { getNodeErrorInfo } = await loadBundledModule("webview/harnessPanel.ts");
    const verifyNode = {
      id: "verify",
      role: "tester",
      title: "Acceptance Checks",
      waveIndex: 80,
      status: "failed",
      dependsOn: [],
      ownedPaths: ["read-only"],
      tokens: 0,
      errorCount: 16,
      errorDetails: [
        "[R2-A1] (exit=1): MISSING_NAV_OR_VIEWS",
        "[R3-A1] (exit=1): URL_SYNC_MISSING=",
        "Đạt 16/24",
      ],
      tools: [
        { key: "t1", name: "R3-A1", target: "$u = Get-Content ...", status: "error" },
        { key: "t2", name: "R4-A2", target: "$t = Get-Content ...", status: "error" },
      ],
    };
    const fakeRun = {
      runId: "run-verify-dedup",
      workspaceRoot: "c:/tmp/ws",
      originalRequest: "test",
      flowTier: "large",
      stage: "G7_REVIEW",
      agents: [
        verifyNode,
        {
          id: "review-r1",
          role: "code_reviewer",
          title: "Review",
          waveIndex: 100,
          status: "running",
          dependsOn: [],
          ownedPaths: [],
          tokens: 0,
          tools: [],
        },
      ],
      milestones: [],
      tasks: [],
      reviewRound: 1,
      maxReviewRounds: 2,
      specRound: 1,
      evidence: [
        { acId: "R2-A1", requirementId: "R2", how: "command", passed: false, exitCode: 1, outputSummary: "MISSING_NAV_OR_VIEWS", checkedAt: "" },
        { acId: "R3-A1", requirementId: "R3", how: "command", passed: false, exitCode: 1, outputSummary: "URL_SYNC_MISSING=", checkedAt: "" },
      ],
      escalations: [],
      touchedFiles: [],
      usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
      createdAt: "",
      updatedAt: "",
    };

    const duringReview = getNodeErrorInfo(fakeRun, verifyNode);
    assert.equal(duringReview.errorCount, 2);
    assert.equal(duringReview.errorDetails.length, 2);
    assert.equal(duringReview.isRecovered, false);
    assert.doesNotMatch(duringReview.errorDetails.join("\n"), /Đạt 16\/24|\$u = Get-Content/);

    fakeRun.stage = "COMPLETED";
    const afterComplete = getNodeErrorInfo(fakeRun, verifyNode);
    assert.equal(afterComplete.isRecovered, true);

    // Completed non-verify node with only a transient read_file miss shows 0 error badge
    const acceptorNode = {
      id: "final-acceptor",
      role: "acceptor",
      title: "Final Acceptor",
      waveIndex: 900,
      status: "completed",
      dependsOn: [],
      ownedPaths: ["read-only"],
      tokens: 0,
      tools: [{ key: "rf1", name: "read_file", target: ".agy-run/run-1/evidence/R2-AC1.txt", status: "error" }],
    };
    const acceptorInfo = getNodeErrorInfo(fakeRun, acceptorNode);
    assert.equal(acceptorInfo.errorCount, 0);
    assert.deepEqual(acceptorInfo.errorDetails, []);

    // Non-read_file tool errors or failed nodes still report errors (regardless of tool order)
    acceptorNode.tools.push({ key: "rc1", name: "run_command", target: "npm test", status: "error" });
    assert.equal(getNodeErrorInfo(fakeRun, acceptorNode).errorCount, 1);

    const reversedOrderNode = {
      ...acceptorNode,
      tools: [
        { key: "rc1", name: "run_command", target: "npm test", status: "error" },
        { key: "rf1", name: "read_file", target: ".agy-run/run-1/evidence/R2-AC1.txt", status: "error" },
      ],
    };
    assert.equal(getNodeErrorInfo(fakeRun, reversedOrderNode).errorCount, 1);

    const failedReaderNode = { ...acceptorNode, status: "failed", tools: [{ key: "rf2", name: "read_file", target: "missing.ts", status: "error" }] };
    assert.equal(getNodeErrorInfo(fakeRun, failedReaderNode).errorCount, 1);

    // Long verify outputSummary (>320 chars) is preserved up to 1200 chars for full copy/inspection
    const longOut = "ERR_START " + "x".repeat(500) + " ERR_MID " + "y".repeat(200) + " ERR_END";
    const longRun = {
      ...fakeRun,
      evidence: [{ acId: "AC-LONG", requirementId: "R1", how: "command", passed: false, exitCode: 1, outputSummary: longOut, checkedAt: "" }],
    };
    const longInfo = getNodeErrorInfo(longRun, { ...verifyNode, errorDetails: [] });
    assert.equal(longInfo.errorCount, 1);
    assert.ok(longInfo.errorDetails[0].includes("ERR_MID"));
    assert.ok(longInfo.errorDetails[0].includes("ERR_END"));

    // Inspector UI: single scroll container, copy button, resize handle, and error vs finding distinction
    const hpSrc = fs.readFileSync(path.resolve("webview/harnessPanel.ts"), "utf8");
    const cssSrc = fs.readFileSync(path.resolve("webview/styles.css"), "utf8");
    const i18nSrc = fs.readFileSync(path.resolve("src/shared/i18n.ts"), "utf8");
    const schedSrc = fs.readFileSync(path.resolve("src/orchestrator/dagScheduler.ts"), "utf8");
    assert.doesNotMatch(i18nSrc, /Phản biện/);
    assert.doesNotMatch(schedSrc, /Phản biện/);
    assert.match(hpSrc, /data-h-copy-errors/);
    assert.match(hpSrc, /data-h-insp-resize/);
    assert.match(hpSrc, /h-node-err-badge is-recovered/);
    assert.match(hpSrc, /h-node-err-badge is-finding/);
    assert.doesNotMatch(hpSrc, /style="height:/);
    assert.match(cssSrc, /\.h-node-err-badge\.is-recovered/);
    assert.match(cssSrc, /\.h-node-err-badge\.is-finding/);
    assert.match(cssSrc, /\.h-insp-tab\.is-finding/);
    assert.match(cssSrc, /\.h-insp-resizer/);
    assert.match(cssSrc, /\.h-insp-copy-btn/);
    const errListBlock = cssSrc.match(/\.h-insp-err-list\s*\{([^}]*)\}/)?.[1] || "";
    assert.doesNotMatch(errListBlock, /overflow-y\s*:\s*auto/);
    assert.doesNotMatch(errListBlock, /max-height\s*:/);
    const ioValBlock = cssSrc.match(/\.h-io-val\s*\{([^}]*)\}/)?.[1] || "";
    assert.doesNotMatch(ioValBlock, /-webkit-line-clamp/);

    // Verify issueKind: review/check findings -> "finding", real CLI/tool/worker errors -> "error"
    assert.equal(duringReview.issueKind, "finding");
    assert.equal(getNodeErrorInfo(fakeRun, acceptorNode).issueKind, "error");
    const reviewFindingNode = {
      id: "review-r1",
      role: "code_reviewer",
      title: "Code Reviewer (r1)",
      waveIndex: 100,
      status: "completed",
      dependsOn: [],
      ownedPaths: ["a.ts"],
      tokens: 100,
      tools: [],
      errorDetails: ["[major] a.ts: missing null guard"],
      errorCount: 1,
    };
    assert.equal(getNodeErrorInfo(fakeRun, reviewFindingNode).issueKind, "finding");
    const workerErrNode = { ...reviewFindingNode, id: "T1", role: "worker" };
    assert.equal(getNodeErrorInfo(fakeRun, workerErrNode).issueKind, "error");

    // Transient mid-run probe/argument tool errors are suppressed; terminal real tool errors include errorMessage
    const transientToolsNode = {
      id: "task-1",
      role: "worker",
      title: "Fix",
      waveIndex: 1,
      status: "failed",
      dependsOn: [],
      ownedPaths: ["a.cs"],
      tokens: 100,
      tools: [
        { key: "1", name: "read_file", target: "Unit.cs", status: "error", errorMessage: "file does not exist" },
        { key: "2", name: "read_file", target: "PhysicsKernel.cs", status: "error", errorMessage: "invalid line range: StartLine 401 is greater than EndLine 250" },
        { key: "3", name: "run_command", target: "Select-String ...", status: "error", errorMessage: "invalid arguments: missing property 'WaitMsBeforeAsync'" },
        { key: "4", name: "run_command", target: "dotnet build", status: "error", errorMessage: "exit code 1" },
      ],
      errorDetails: ["task-1: Worker 'task-1' exceeded inactivity watchdog (600s) while running run_command: dotnet run -- selftest."],
      errorCount: 1,
    };
    const transientToolsRun = {
      ...fakeRun,
      activityLog: [
        { ts: "2026-12-31T00:00:01Z", taskId: "task-1", kind: "error", status: "error", summary: "read_file: Unit.cs (file does not exist)" },
        { ts: "2026-12-31T00:00:02Z", taskId: "task-1", kind: "error", status: "error", summary: "run_command: Select-String ... (invalid arguments: missing property 'WaitMsBeforeAsync')" },
      ],
    };
    const transientInfo = getNodeErrorInfo(transientToolsRun, transientToolsNode);
    assert.ok(transientInfo.errorDetails.some((d) => d.includes("dotnet build (exit code 1)")));
    assert.ok(!transientInfo.errorDetails.some((d) => d.includes("Unit.cs")));
    assert.ok(!transientInfo.errorDetails.some((d) => d.includes("PhysicsKernel.cs")));
    assert.ok(!transientInfo.errorDetails.some((d) => d.includes("Select-String")));

    // Errors in activityLog recorded before the current attempt's startedAt are ignored
    const restartedNode = {
      ...transientToolsNode,
      status: "running",
      startedAt: "2026-12-31T00:05:00Z",
      tools: [],
      errorDetails: [],
      errorCount: 0,
    };
    const restartedRun = {
      ...fakeRun,
      activityLog: [
        { ts: "2026-12-31T00:01:00Z", taskId: "task-1", kind: "error", status: "error", summary: "stale old attempt error" },
      ],
    };
    const restartedInfo = getNodeErrorInfo(restartedRun, restartedNode);
    assert.equal(restartedInfo.errorCount, 0);
    assert.deepEqual(restartedInfo.errorDetails, []);
  });

  it("renders Team AI Report tab, completion banner, and legacy fallback report cleanly", async () => {
    const {
      buildRunAttachmentsHtml,
      buildRunReportSummary,
      formatInlineReportMarkdown,
    } = await loadBundledModule("webview/harnessPanel.ts");
    const cvpSrc = fs.readFileSync(path.resolve("src/extension/chatViewProvider.ts"), "utf8");
    const hpSrc = fs.readFileSync(path.resolve("webview/harnessPanel.ts"), "utf8");
    const osSrc = fs.readFileSync(path.resolve("src/orchestrator/orchestratorService.ts"), "utf8");
    const cssSrc = fs.readFileSync(path.resolve("webview/styles.css"), "utf8");
    assert.match(cvpSrc, /id="btnTeamSubReport"/);
    assert.match(hpSrc, /data-h-open-report/);
    assert.match(hpSrc, /data-h-copy-report/);
    assert.match(hpSrc, /data-h-open-file="debug\.md"/);
    assert.match(cvpSrc, /exportDebugLog/);
    assert.match(hpSrc, /data-h-open-ws-file/);
    assert.match(hpSrc, /data-h-preview-img/);
    assert.match(osSrc, /hydrateRunAttachmentsForSnapshot/);
    assert.match(cssSrc, /\.h-report-callout/);
    assert.match(cssSrc, /\.h-report-excerpt/);
    assert.match(cssSrc, /\.h-att-thumb-img/);

    const legacyRun = {
      runId: "run-legacy",
      workspaceRoot: "/ws",
      originalRequest: "Fix lag in 3D viewer",
      flowTier: "medium",
      stage: "COMPLETED",
      milestones: [],
      tasks: [
        {
          task: {
            id: "T1",
            title: "Optimize render loop",
            role: "worker",
            requirementIds: ["R1"],
            dependsOn: [],
            ownedPaths: ["a.tsx"],
            forbiddenPaths: [],
            brief: "b",
          },
          waveIndex: 0,
          status: "completed",
          attempts: 1,
          changedFiles: ["a.tsx"],
          tokensUsed: 100,
        },
      ],
      agents: [{ id: "T1", role: "worker", title: "T1", waveIndex: 0, status: "completed", dependsOn: [], ownedPaths: ["a.tsx"], tokens: 100, tools: [], resultSummary: "Switched to rAF throttling" }],
      reviewRound: 1,
      maxReviewRounds: 2,
      specRound: 1,
      evidence: [{ acId: "AC-1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" }],
      escalations: [],
      touchedFiles: ["a.tsx"],
      usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
      createdAt: "2026-12-31T00:00:00Z",
      updatedAt: "2026-12-31T00:01:00Z",
    };

    const rep = buildRunReportSummary(legacyRun, "vi");
    assert.equal(rep.outcome, "completed");
    assert.equal(rep.markdownPath, undefined);
    assert.equal(rep.workDone[0].summary, "Switched to rAF throttling");
    assert.equal(rep.verification.passed, 1);

    const md = formatInlineReportMarkdown(legacyRun, "vi");
    assert.match(md, /Báo cáo tổng hợp kết quả/);
    assert.match(md, /Switched to rAF throttling/);
    assert.match(md, /a\.tsx/);

    const attHtml = buildRunAttachmentsHtml(
      {
        ...legacyRun,
        attachments: [
          {
            kind: "image",
            name: "01-image.png",
            path: ".agy-run/run-legacy/attachments/01-image.png",
            mimeType: "image/png",
            previewDataUrl: "data:image/png;base64,AAAA",
          },
          { kind: "file", name: "notes.md", path: "notes.md" },
        ],
      },
      "vi",
      false
    );
    assert.match(attHtml, /data-h-preview-img="data:image\/png;base64,AAAA"/);
    assert.match(attHtml, /<img class="h-att-thumb-img"/);
    assert.match(attHtml, /data-h-open-ws-file="notes\.md"/);
  });
});
