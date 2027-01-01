import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadBundledModule } from "./helpers/loadBundledModule.mjs";

function makeBaseRunState(workspaceRoot, runId) {
  const now = new Date().toISOString();
  return {
    runId,
    workspaceRoot,
    originalRequest: "test request",
    flowTier: "medium",
    stage: "WAITING_USER",
    milestones: [],
    tasks: [],
    reviewRound: 2,
    maxReviewRounds: 2,
    specRound: 1,
    evidence: [],
    escalations: [],
    touchedFiles: [],
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cachedReadTokens: 0,
      thoughtTokens: 0,
      totalTokens: 0,
    },
    createdAt: now,
    updatedAt: now,
  };
}

describe("DagScheduler stages: spec, triage, plan, wave, review & acceptance", () => {
  it("rejects startNewRun when scheduler is already driving and does not fail-open when reviewer fails", async () => {
    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-sched-guards-"));
    try {
      const sched = new DagScheduler({ workspaceRoot: ws });

      // 1) Guard startNewRun when isDriving is true
      sched.isDriving = true;
      await assert.rejects(() => sched.startNewRun("new task"), /currently executing|hoạt động|進行中/i);
      sched.isDriving = false;

      // 2) runReviewStage must NOT fail-open when reviewer exits non-zero / returns empty output
      const stRev = makeBaseRunState(ws, "run-rev-fail");
      stRev.reviewRound = 0;
      stRev.maxReviewRounds = 1;
      stRev.touchedFiles = ["src/a.ts"];
      fs.mkdirSync(sched.getRunDir(stRev.runId), { recursive: true });
      sched.runner.run = async () => ({
        report: null,
        structuredOutput: undefined,
        rawResponse: "",
        exitCode: 1,
        quotaExceeded: false,
        timedOut: false,
        error: "reviewer crashed",
        usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
      });
      const revOk = await sched.runReviewStage(stRev, "w-model", "r-model");
      assert.equal(revOk, false);
      assert.equal(stRev.stage, "WAITING_USER");
      assert.ok(stRev.escalations.some((e) => e.id.startsWith("esc-rev-")));

      // 3) runSpecStage must NOT fail-open when spec-skeptic fails
      const stSpec = makeBaseRunState(ws, "run-spec-fail");
      stSpec.flowTier = "medium";
      stSpec.spec = undefined;
      stSpec.specHash = undefined;
      fs.mkdirSync(path.join(ws, "src"), { recursive: true });
      fs.writeFileSync(path.join(ws, "src", "index.ts"), "export {};\n", "utf8");
      fs.mkdirSync(sched.getRunDir(stSpec.runId), { recursive: true });
      sched.runner.run = async (opts) => {
        if (opts.taskId.startsWith("spec-r")) {
          return {
            report: null,
            structuredOutput: {
              runId: stSpec.runId,
              version: 1,
              originalRequest: "test",
              interpretation: "test interp",
              goals: ["g1"],
              nonGoals: [],
              assumptions: [],
              requirements: [
                {
                  id: "R1",
                  text: "Update index",
                  priority: "must",
                  changeLocations: [{ path: "src/index.ts", kind: "modify" }],
                  acceptance: [{ id: "AC1", how: "static", check: "src/index.ts", expect: "exists" }],
                },
              ],
              constraints: [],
              sharedFiles: [],
              openQuestions: [],
            },
            rawResponse: "",
            exitCode: 0,
            quotaExceeded: false,
            timedOut: false,
            usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
          };
        }
        return {
          report: null,
          structuredOutput: undefined,
          rawResponse: "",
          exitCode: 1,
          quotaExceeded: false,
          timedOut: true,
          error: "skeptic timed out",
          usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
        };
      };
      const specOk = await sched.runSpecStage(stSpec, "w-model", "r-model");
      assert.equal(specOk, false);
      assert.equal(stSpec.specHash, undefined);
      assert.equal(stSpec.stage, "WAITING_USER");

      // 4) small tier must NOT skip failing must machine check in runReviewStage
      const stSmall = makeBaseRunState(ws, "run-small-must");
      stSmall.flowTier = "small";
      stSmall.reviewRound = 0;
      stSmall.maxReviewRounds = 1;
      stSmall.touchedFiles = ["src/index.ts"];
      stSmall.spec = {
        runId: stSmall.runId,
        version: 1,
        originalRequest: "fix",
        interpretation: "fix",
        goals: [],
        nonGoals: [],
        assumptions: [],
        requirements: [
          {
            id: "R1",
            text: "Must pass test",
            priority: "must",
            changeLocations: [{ path: "src/index.ts", kind: "modify" }],
            acceptance: [{ id: "AC1", how: "command", check: "npm test", expect: "exit 0" }],
          },
        ],
        constraints: [],
        sharedFiles: [],
        openQuestions: [],
      };
      stSmall.evidence = [
        {
          acId: "AC1",
          requirementId: "R1",
          how: "command",
          passed: false,
          exitCode: 1,
          outputSummary: "test failed",
          checkedAt: new Date().toISOString(),
        },
      ];
      fs.mkdirSync(sched.getRunDir(stSmall.runId), { recursive: true });
      sched.runner.run = async () => ({
        report: null,
        structuredOutput: { findings: [] },
        rawResponse: "",
        exitCode: 0,
        quotaExceeded: false,
        timedOut: false,
        usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
      });
      const smallOk = await sched.runReviewStage(stSmall, "w-model", "r-model");
      assert.equal(smallOk, false, "small tier must not bypass failed must machine check");
      assert.equal(stSmall.stage, "WAITING_USER");

      // 5) runFinalAcceptanceStage keeps failedCriteria and intentCheck in esc-acc-*
      const stAcc = makeBaseRunState(ws, "run-acc-details");
      stAcc.flowTier = "medium";
      stAcc.touchedFiles = ["src/index.ts"];
      stAcc.spec = stSmall.spec;
      stAcc.evidence = [
        {
          acId: "AC1",
          requirementId: "R1",
          how: "command",
          passed: true,
          exitCode: 0,
          outputSummary: "ok",
          checkedAt: new Date().toISOString(),
        },
      ];
      fs.mkdirSync(sched.getRunDir(stAcc.runId), { recursive: true });
      sched.runner.run = async () => ({
        report: null,
        structuredOutput: {
          verdict: "REVISE",
          summary: "Needs polish",
          intentCheck: "Missing dark mode contrast",
          failedCriteria: ["AC2: contrast >= 4.5"],
        },
        rawResponse: "",
        exitCode: 0,
        quotaExceeded: false,
        timedOut: false,
        usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
      });
      const accOk = await sched.runFinalAcceptanceStage(stAcc, "r-model");
      assert.equal(accOk, false);
      const esc = stAcc.escalations.find((e) => e.id.startsWith("esc-acc-"));
      assert.ok(esc);
      assert.match(esc.message, /Missing dark mode contrast/);
      assert.match(esc.message, /AC2: contrast >= 4.5/);

      // 6) runSpecStage must NOT fail-open when spec-skeptic returns blocking findings on the final round
      const stSpecBlock = makeBaseRunState(ws, "run-spec-block-final");
      stSpecBlock.flowTier = "medium";
      stSpecBlock.spec = undefined;
      stSpecBlock.specHash = undefined;
      fs.mkdirSync(sched.getRunDir(stSpecBlock.runId), { recursive: true });
      sched.runner.run = async (opts) => {
        if (opts.taskId.startsWith("spec-r")) {
          return {
            report: null,
            structuredOutput: {
              runId: stSpecBlock.runId,
              version: 1,
              originalRequest: "test",
              interpretation: "test interp",
              goals: ["g1"],
              nonGoals: [],
              assumptions: [],
              requirements: [
                {
                  id: "R1",
                  text: "Update index",
                  priority: "must",
                  changeLocations: [{ path: "src/index.ts", kind: "modify" }],
                  acceptance: [{ id: "AC1", how: "static", check: "src/index.ts", expect: "exists" }],
                },
              ],
              constraints: [],
              sharedFiles: [],
              openQuestions: [],
            },
            rawResponse: "",
            exitCode: 0,
            quotaExceeded: false,
            timedOut: false,
            usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
          };
        }
        return {
          report: null,
          structuredOutput: {
            findings: [
              {
                id: "sp1",
                lens: "spec",
                severity: "blocker",
                file: "src/index.ts",
                evidence: "export {};",
                message: "Ambiguous acceptance criteria",
                fix: "Clarify AC1",
              },
            ],
          },
          rawResponse: "",
          exitCode: 0,
          quotaExceeded: false,
          timedOut: false,
          usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
        };
      };
      const specBlockOk = await sched.runSpecStage(stSpecBlock, "w-model", "r-model");
      assert.equal(specBlockOk, false, "final-round skeptic blockers must not fail-open");
      assert.equal(stSpecBlock.specHash, undefined);
      assert.equal(stSpecBlock.stage, "WAITING_USER");

      // 7) getApprovedEscalationTargets must reject secrets and DB-mutating commands even when resolved
      const stEsc = makeBaseRunState(ws, "run-esc-filter");
      stEsc.escalations = [
        {
          id: "e1",
          runId: stEsc.runId,
          taskId: "t1",
          kind: "rule_violation",
          title: "secret",
          message: "secret",
          targetPathOrCmd: ".env",
          options: ["Allow & Resume", "Abort"],
          createdAt: new Date().toISOString(),
          resolved: true,
          resolution: "Allow & Resume",
        },
        {
          id: "e2",
          runId: stEsc.runId,
          taskId: "t1",
          kind: "rule_violation",
          title: "db",
          message: "db",
          targetPathOrCmd: "npx prisma db push",
          options: ["Allow & Resume", "Abort"],
          createdAt: new Date().toISOString(),
          resolved: true,
          resolution: "Allow & Resume",
        },
      ];
      const filtered = sched.getApprovedEscalationTargets(stEsc, "t1");
      assert.deepEqual(filtered.paths, []);
      assert.deepEqual(filtered.cmds, []);

      // 8) stopSingleWorker on planner transitions run to STOPPED cleanly
      const stPlanStop = makeBaseRunState(ws, "run-plan-stop");
      stPlanStop.stage = "G3_PLAN";
      stPlanStop.spec = stSmall.spec;
      stPlanStop.specHash = "sha256:abc";
      fs.mkdirSync(sched.getRunDir(stPlanStop.runId), { recursive: true });
      sched.manuallyStoppedTasks.add(`${stPlanStop.runId}::planner`);
      sched.runner.run = async () => ({
        report: null,
        structuredOutput: undefined,
        rawResponse: "",
        exitCode: 1,
        quotaExceeded: false,
        timedOut: false,
        usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
      });
      const planOk = await sched.runPlanStage(stPlanStop, "r-model");
      assert.equal(planOk, false);
      assert.equal(stPlanStop.stage, "STOPPED");

      // 9) abortRun on a non-active run must NOT set stopRequested on the active run
      const stActive = makeBaseRunState(ws, "run-active-keep");
      stActive.stage = "G5_EXECUTE";
      sched.activeState = stActive;
      sched.stopRequested = false;
      const stOther = makeBaseRunState(ws, "run-other-abort");
      stOther.stage = "WAITING_USER";
      fs.mkdirSync(sched.getRunDir(stOther.runId), { recursive: true });
      fs.writeFileSync(sched.getStatePath(stOther.runId), JSON.stringify(stOther, null, 2), "utf8");
      sched.abortRun(stOther.runId);
      assert.equal(sched.stopRequested, false, "aborting a different run must not stop the active run");
      const otherSaved = JSON.parse(fs.readFileSync(sched.getStatePath(stOther.runId), "utf8"));
      assert.equal(otherSaved.stage, "STOPPED");

      // 10) stopSingleWorker on an inactive task must clean up manuallyStoppedTasks
      const killedMissing = await sched.stopSingleWorker(stActive.runId, "not-running");
      assert.equal(killedMissing, false);
      assert.equal(sched.manuallyStoppedTasks.has(`${stActive.runId}::not-running`), false);

      // 11) getAcceptanceCommandBlockReason blocks flagged inline writes and encoded PowerShell
      const readonlyPolicy = {
        allowWorkspaceFiles: false,
        allowOutsideWorkspaceFiles: false,
        dbAccessMode: "readonly",
      };
      const { getAcceptanceCommandBlockReason } = await loadBundledModule(
        "src/orchestrator/dagScheduler.ts"
      );
      assert.match(
        getAcceptanceCommandBlockReason(
          `powershell -EncodedCommand ZQBjAGgAbwAgAGgAaQA=`,
          ws,
          readonlyPolicy
        ) || "",
        /encoded PowerShell/i
      );
      assert.match(
        getAcceptanceCommandBlockReason(
          `node --input-type=module -e "import fs from 'node:fs'; fs.writeFileSync('a.txt','x')"`,
          ws,
          readonlyPolicy
        ) || "",
        /disabled/i
      );
      assert.match(
        getAcceptanceCommandBlockReason(
          `python -u -c "open('a.txt','w').write('x')"`,
          ws,
          readonlyPolicy
        ) || "",
        /disabled/i
      );

      // 12) stopAll and abortRun keep activeWorker undefined
      const stStop = makeBaseRunState(ws, "run-stop-clear");
      stStop.stage = "G5_EXECUTE";
      stStop.activeWorker = "t1";
      fs.mkdirSync(sched.getRunDir(stStop.runId), { recursive: true });
      fs.writeFileSync(sched.getStatePath(stStop.runId), JSON.stringify(stStop, null, 2), "utf8");
      sched.activeState = stStop;
      sched.stopRequested = false;
      await sched.stopAll(stStop.runId);
      assert.equal(stStop.activeWorker, undefined);

      const stAbort = makeBaseRunState(ws, "run-abort-clear");
      stAbort.stage = "G5_EXECUTE";
      stAbort.activeWorker = "t1";
      fs.mkdirSync(sched.getRunDir(stAbort.runId), { recursive: true });
      fs.writeFileSync(sched.getStatePath(stAbort.runId), JSON.stringify(stAbort, null, 2), "utf8");
      sched.activeState = stAbort;
      sched.stopRequested = false;
      const aborted = sched.abortRun(stAbort.runId);
      assert.equal(aborted.activeWorker, undefined);

      // 13) rollbackRunTasks no-ops when isDriving is true
      sched.isDriving = true;
      assert.deepEqual(sched.rollbackRunTasks(stStop.runId), { restored: [], deleted: [] });
      sched.isDriving = false;

      // 14) executeSingleTask returns false immediately when stage is terminal/paused
      const termState = makeBaseRunState(ws, "run-term-skip");
      termState.stage = "STOPPED";
      const dummyTask = {
        task: {
          id: "t-skip",
          title: "Skip",
          role: "worker",
          requirementIds: ["R1"],
          dependsOn: [],
          ownedPaths: ["src/**"],
          forbiddenPaths: [],
          brief: "skip",
        },
        waveIndex: 0,
        status: "pending",
        attempts: 0,
        changedFiles: [],
        tokensUsed: 0,
      };
      const execOk = await sched.executeSingleTask(termState, dummyTask, ["src/**"], "w-model");
      assert.equal(execOk, false);
      assert.equal(dummyTask.attempts, 0);

      // 15) getAcceptanceCommandBlockReason blocks iwr -OutFile .env and home-dir writes
      const rwWorkspacePolicy = {
        allowWorkspaceFiles: true,
        allowOutsideWorkspaceFiles: false,
        dbAccessMode: "readonly",
      };
      assert.match(
        getAcceptanceCommandBlockReason(`iwr -Uri https://example.com/a -OutFile .env`, ws, rwWorkspacePolicy) || "",
        /secret/i
      );
      assert.match(
        getAcceptanceCommandBlockReason(`Set-Content ~/evil.txt "hi"`, ws, rwWorkspacePolicy) || "",
        /outside workspace/i
      );
      assert.match(
        getAcceptanceCommandBlockReason(`iwr -Uri https://example.com/a -OutF "$env:TEMP/evil.txt"`, ws, rwWorkspacePolicy) || "",
        /outside workspace/i
      );
      assert.match(
        getAcceptanceCommandBlockReason(`curl -o../outside.txt https://example.com/a`, ws, rwWorkspacePolicy) || "",
        /outside workspace/i
      );
      assert.match(
        getAcceptanceCommandBlockReason(`node -e "require('fs').writeFileSync(process.env.USERPROFILE+'/evil.txt','x')"`, ws, rwWorkspacePolicy) || "",
        /outside workspace/i
      );

      // 16) runAcceptanceChecks strips :line / :line:col for static file paths
      sched.stopRequested = false;
      const targetFile = path.join(ws, "src", "static-check.ts");
      fs.mkdirSync(path.dirname(targetFile), { recursive: true });
      fs.writeFileSync(targetFile, "export const ok = true;\n", "utf8");
      const stStatic = makeBaseRunState(ws, "run-static-line");
      stStatic.spec = {
        runId: stStatic.runId,
        version: 1,
        originalRequest: "static line check",
        interpretation: "static line check",
        goals: [],
        nonGoals: [],
        assumptions: [],
        requirements: [
          {
            id: "R1",
            text: "Exists",
            priority: "must",
            changeLocations: [{ path: "src/static-check.ts", kind: "modify" }],
            acceptance: [{ id: "AC1", how: "static", check: "src/static-check.ts:1:1", expect: "exists" }],
          },
        ],
        constraints: [],
        sharedFiles: [],
        openQuestions: [],
      };
      fs.mkdirSync(sched.getRunDir(stStatic.runId), { recursive: true });
      await sched.runAcceptanceChecks(stStatic);
      assert.equal(stStatic.evidence.length, 1);
      assert.equal(stStatic.evidence[0].passed, true);

      // 17) runReviewStage rolls back reviewRound on manual stop or quota pause
      const stRevRollback = makeBaseRunState(ws, "run-rev-rb");
      stRevRollback.stage = "G7_REVIEW";
      stRevRollback.reviewRound = 0;
      stRevRollback.maxReviewRounds = 2;
      fs.mkdirSync(sched.getRunDir(stRevRollback.runId), { recursive: true });
      const origRun = sched.runner.run.bind(sched.runner);
      sched.runner.run = async () => ({
        report: null,
        rawResponse: "",
        exitCode: 1,
        quotaExceeded: true,
        timedOut: false,
        error: "RESOURCE_EXHAUSTED",
        usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
      });
      const revOkQuota = await sched.runReviewStage(stRevRollback, "w", "r");
      assert.equal(revOkQuota, false);
      assert.equal(stRevRollback.stage, "PAUSED_QUOTA");
      assert.equal(stRevRollback.reviewRound, 0, "reviewRound must roll back when paused for quota");
      sched.runner.run = origRun;

      // 18) abortRun marks running tasks as blocked and appends a milestone event
      const stAbortTasks = makeBaseRunState(ws, "run-abort-tasks");
      stAbortTasks.stage = "G5_EXECUTE";
      stAbortTasks.tasks = [
        { ...dummyTask, status: "running", attempts: 1 },
      ];
      fs.mkdirSync(sched.getRunDir(stAbortTasks.runId), { recursive: true });
      fs.writeFileSync(sched.getStatePath(stAbortTasks.runId), JSON.stringify(stAbortTasks, null, 2), "utf8");
      sched.activeState = stAbortTasks;
      sched.stopRequested = false;
      const abortedTasks = sched.abortRun(stAbortTasks.runId);
      assert.equal(abortedTasks.tasks[0].status, "blocked");
      assert.equal(abortedTasks.tasks[0].lastError, "Aborted by user.");
      assert.ok((abortedTasks.timeline || []).some((m) => m.kind === "warn"));

      // 19) runReviewStage generates unique fix task ID when fix-r<round> already exists
      const stDupFix = makeBaseRunState(ws, "run-dup-fix");
      stDupFix.stage = "G7_REVIEW";
      stDupFix.reviewRound = 0;
      stDupFix.maxReviewRounds = 2;
      stDupFix.touchedFiles = ["src/static-check.ts"];
      stDupFix.tasks = [
        { ...dummyTask, task: { ...dummyTask.task, id: "fix-r1", role: "fix" }, status: "completed" },
      ];
      fs.mkdirSync(sched.getRunDir(stDupFix.runId), { recursive: true });
      sched.stopRequested = false;
      const seenTaskIds = [];
      const origRunDup = sched.runner.run.bind(sched.runner);
      sched.runner.run = async (opts) => {
        seenTaskIds.push(opts.taskId);
        if (opts.taskId === "review-r1") {
          return {
            report: null,
            structuredOutput: {
              findings: [
                {
                  id: "f1",
                  lens: "logic",
                  severity: "major",
                  file: "src/static-check.ts",
                  evidence: "export const ok = true;",
                  message: "Needs adjustment",
                  fix: "Fix it",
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
        return {
          report: {
            status: "DONE",
            summary: "fixed",
            changedFiles: [],
            checksRun: [],
            risks: [],
          },
          rawResponse: "",
          exitCode: 0,
          quotaExceeded: false,
          timedOut: false,
          usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
        };
      };
      // Stop right after fix-r1-a2 runs by returning 0 findings on review-r2
      const origRunner2 = sched.runner.run;
      sched.runner.run = async (opts) => {
        if (opts.taskId === "review-r2") {
          seenTaskIds.push(opts.taskId);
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
        return origRunner2(opts);
      };
      const dupFixOk = await sched.runReviewStage(stDupFix, "w", "r");
      sched.runner.run = origRunDup;
      assert.equal(dupFixOk, true);
      assert.ok(seenTaskIds.includes("fix-r1-a2"), `expected unique fix-r1-a2, got ${seenTaskIds.join(", ")}`);

      // 20) runShellCheck wraps standalone Test-Path on Windows so False exits non-zero
      if (process.platform === "win32") {
        const { runShellCheck } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
        const tpMissing = await runShellCheck("Test-Path does-not-exist-xyz.txt", ws, 15000);
        assert.notEqual(tpMissing.exitCode, 0, "Test-Path on missing file must return non-zero exit code");
        const tpExists = await runShellCheck("Test-Path src/static-check.ts", ws, 15000);
        assert.equal(tpExists.exitCode, 0, "Test-Path on existing file must return exit code 0");
      }

      // 21) upsertAgent clears finishedAt/pid and refreshes startedAt when re-running a finished node
      const stRerun = makeBaseRunState(ws, "run-upsert-rerun");
      const first = sched.upsertAgent(stRerun, {
        id: "t-rerun",
        role: "worker",
        title: "Rerun task",
        waveIndex: 2,
        status: "running",
      });
      sched.finishAgent(stRerun, "t-rerun", "failed", 10, "boom");
      stRerun.agents[0].pid = 12345;
      assert.ok(first.finishedAt);
      sched.upsertAgent(stRerun, {
        id: "t-rerun",
        role: "worker",
        title: "Rerun task",
        waveIndex: 2,
        status: "running",
      });
      assert.equal(stRerun.agents[0].finishedAt, undefined);
      assert.equal(stRerun.agents[0].pid, undefined);
      assert.equal(stRerun.agents[0].status, "running");

      // 22) runWavesStage includes sibling approvedPaths in Tier 1 audit to prevent false positives
      const stWaveApproved = makeBaseRunState(ws, "run-wave-approved");
      stWaveApproved.stage = "G5_EXECUTE";
      fs.mkdirSync(path.join(ws, "src", "w1"), { recursive: true });
      fs.mkdirSync(path.join(ws, "src", "w2"), { recursive: true });
      fs.mkdirSync(path.join(ws, "src", "extra"), { recursive: true });
      fs.writeFileSync(path.join(ws, "src", "w1", "a.ts"), "a0", "utf8");
      fs.writeFileSync(path.join(ws, "src", "w2", "b.ts"), "b0", "utf8");
      fs.writeFileSync(path.join(ws, "src", "extra", "x.ts"), "x0", "utf8");
      stWaveApproved.tasks = [
        {
          ...dummyTask,
          task: {
            ...dummyTask.task,
            id: "w1",
            ownedPaths: ["src/w1/**"],
          },
          waveIndex: 0,
          status: "pending",
        },
        {
          ...dummyTask,
          task: {
            ...dummyTask.task,
            id: "w2",
            ownedPaths: ["src/w2/**"],
          },
          waveIndex: 0,
          status: "pending",
        },
      ];
      stWaveApproved.escalations = [
        {
          id: "esc-w2",
          runId: stWaveApproved.runId,
          taskId: "w2",
          kind: "rule_violation",
          title: "allow extra",
          message: "allow extra",
          targetPathOrCmd: "src/extra/x.ts",
          options: ["Allow & Resume", "Abort"],
          createdAt: new Date().toISOString(),
          resolved: true,
          resolution: "Allow & Resume",
        },
      ];
      fs.mkdirSync(sched.getRunDir(stWaveApproved.runId), { recursive: true });
      sched.stopRequested = false;
      const origRunWave = sched.runner.run.bind(sched.runner);
      sched.runner.run = async (opts) => {
        if (opts.taskId === "w1") {
          // Wait briefly so w2 writes its approved escalation file before w1 finishes Tier 1 audit
          await new Promise((r) => setTimeout(r, 30));
          fs.writeFileSync(path.join(ws, "src", "w1", "a.ts"), "a1", "utf8");
          return {
            report: { status: "DONE", summary: "ok", changedFiles: ["src/w1/a.ts"], checksRun: [], risks: [] },
            rawResponse: "",
            exitCode: 0,
            quotaExceeded: false,
            timedOut: false,
            usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
          };
        }
        fs.writeFileSync(path.join(ws, "src", "extra", "x.ts"), "x1", "utf8");
        return {
          report: { status: "DONE", summary: "ok", changedFiles: ["src/extra/x.ts"], checksRun: [], risks: [] },
          rawResponse: "",
          exitCode: 0,
          quotaExceeded: false,
          timedOut: false,
          usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
        };
      };
      const waveOk = await sched.runWavesStage(stWaveApproved, "w");
      sched.runner.run = origRunWave;
      assert.equal(waveOk, true, "sibling approved escalation path must not cause Tier 1 false positive");
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("skips spec-skeptic and planner via AI complexity assessment and reuses conversationId on refinement rounds", async () => {
    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-adaptive-"));
    try {
      fs.mkdirSync(path.join(ws, "src"), { recursive: true });
      fs.writeFileSync(path.join(ws, "src", "pdf.ts"), "export const zoom = 1;\n", "utf8");

      const sched = new DagScheduler({ workspaceRoot: ws });

      // Part A: AI says small with valid suggestedTasks -> skips skeptic & planner, removes pending skeptic node
      const callsA = [];
      sched.runner.run = async (opts) => {
        callsA.push(opts.taskId);
        return {
          report: null,
          structuredOutput: {
            runId: opts.runId,
            version: 1,
            originalRequest: "Long description of two small PDF tweaks exceeding 150 chars...",
            interpretation: "Fix PDF unfocus style and scroll zoom",
            goals: ["Fix PDF"],
            nonGoals: [],
            assumptions: [],
            requirements: [
              {
                id: "R1",
                text: "Fix unfocus & scroll zoom",
                priority: "must",
                changeLocations: [{ path: "src/pdf.ts", kind: "modify" }],
                acceptance: [{ id: "AC1", how: "static", check: "src/pdf.ts", expect: "exists" }],
              },
            ],
            constraints: [],
            sharedFiles: [],
            openQuestions: [],
            complexity: {
              tier: "small",
              score: 2,
              reason: "Isolated change in single file",
              skipSpecReview: true,
              skipPlanner: true,
              skipFinalAcceptor: true,
              suggestedMaxReviewRounds: 1,
              suggestedTasks: [
                {
                  id: "T1",
                  title: "Fix PDF",
                  role: "worker",
                  requirementIds: ["R1"],
                  dependsOn: [],
                  ownedPaths: ["src/pdf.ts"],
                  forbiddenPaths: [],
                  brief: "Fix unfocus style and zoom",
                },
              ],
            },
          },
          rawResponse: "",
          conversationId: "conv-small-1",
          exitCode: 0,
          quotaExceeded: false,
          timedOut: false,
          usage: { inputTokens: 100, outputTokens: 50, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 150 },
        };
      };

      const stA = makeBaseRunState(ws, "run-adaptive-small");
      stA.flowTier = "medium"; // simulate initial length-based guess
      fs.mkdirSync(sched.getRunDir(stA.runId), { recursive: true });
      const okA = await sched.runSpecStage(stA, "w-model", "r-model");
      assert.equal(okA, true);
      assert.deepEqual(callsA, ["spec-r1"], "spec-skeptic must be skipped");
      assert.equal(stA.flowTier, "small");
      assert.equal(stA.maxReviewRounds, 1);
      assert.equal(stA.tasks.length, 1, "suggestedTasks must be pre-scheduled so Planner is skipped");
      assert.equal(stA.tasks[0].task.id, "T1");
      assert.equal(
        stA.agents.some((a) => a.id.startsWith("spec-skeptic-")),
        false,
        "pending spec-skeptic placeholder must be removed when skipped"
      );

      // Part B: medium refinement round 2 reuses conversationId for both spec_writer and spec_reviewer
      const callsB = [];
      sched.runner.run = async (opts) => {
        callsB.push({ taskId: opts.taskId, resumeConversationId: opts.resumeConversationId });
        if (opts.taskId.startsWith("spec-skeptic-")) {
          const isR1 = opts.taskId === "spec-skeptic-r1";
          return {
            report: null,
            structuredOutput: {
              findings: isR1
                ? [
                    {
                      id: "f1",
                      lens: "spec",
                      severity: "major",
                      file: "src/pdf.ts",
                      evidence: "export const zoom = 1;",
                      message: "Clarify zoom bounds",
                      fix: "Specify min/max zoom",
                    },
                  ]
                : [],
            },
            rawResponse: "",
            conversationId: isR1 ? "conv-skep-1" : "conv-skep-2",
            exitCode: 0,
            quotaExceeded: false,
            timedOut: false,
            usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
          };
        }
        const isR1 = opts.taskId === "spec-r1";
        return {
          report: null,
          structuredOutput: {
            runId: opts.runId,
            version: isR1 ? 1 : 2,
            originalRequest: "Medium change",
            interpretation: "Medium change",
            goals: ["g1"],
            nonGoals: [],
            assumptions: [],
            requirements: [
              {
                id: "R1",
                text: "Update pdf",
                priority: "must",
                changeLocations: [{ path: "src/pdf.ts", kind: "modify" }],
                acceptance: [{ id: "AC1", how: "static", check: "src/pdf.ts", expect: "exists" }],
              },
            ],
            constraints: [],
            sharedFiles: [],
            openQuestions: [],
            complexity: {
              tier: "medium",
              score: 5,
              reason: "Needs 1 review pass",
              skipSpecReview: false,
              skipPlanner: false,
              skipFinalAcceptor: false,
              suggestedMaxReviewRounds: 2,
            },
          },
          rawResponse: "",
          conversationId: isR1 ? "conv-spec-1" : "conv-spec-2",
          exitCode: 0,
          quotaExceeded: false,
          timedOut: false,
          usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
        };
      };

      const stB = makeBaseRunState(ws, "run-adaptive-warm");
      stB.flowTier = "medium";
      fs.mkdirSync(sched.getRunDir(stB.runId), { recursive: true });
      const okB = await sched.runSpecStage(stB, "w-model", "r-model");
      assert.equal(okB, true);
      assert.deepEqual(callsB, [
        { taskId: "spec-r1", resumeConversationId: undefined },
        { taskId: "spec-skeptic-r1", resumeConversationId: undefined },
        { taskId: "spec-r2", resumeConversationId: "conv-spec-1" },
        { taskId: "spec-skeptic-r2", resumeConversationId: "conv-skep-1" },
      ]);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("handles AI triage fallback on error, direct_execute fast-path, and read-only audit final acceptance", async () => {
    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-triage-test-"));
    try {
      fs.writeFileSync(path.join(ws, "style.css"), "body { color: #fff; }\n", "utf8");
      const sched = new DagScheduler({ workspaceRoot: ws });

      // 1) Triage failure MUST fall back safely (never crash) to unknown + standard_flow
      sched.runner.run = async () => ({
        report: null,
        structuredOutput: undefined,
        rawResponse: "",
        exitCode: 1,
        error: "CLI timeout",
        quotaExceeded: false,
        timedOut: true,
        usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
      });
      const stFallback = makeBaseRunState(ws, "run-triage-fallback");
      fs.mkdirSync(sched.getRunDir(stFallback.runId), { recursive: true });
      const okFb = await sched.runTriageStage(stFallback, "lead-model");
      assert.equal(okFb, true);
      assert.equal(stFallback.triage.category, "unknown");
      assert.equal(stFallback.triage.strategy, "standard_flow");
      assert.equal(stFallback.triage.source, "fallback");
      assert.equal(stFallback.tasks.length, 0);

      // 2) micro_fix + direct_execute synthesizes spec + solo T1 task with "**" lease
      sched.runner.run = async () => ({
        report: null,
        structuredOutput: {
          category: "micro_fix",
          strategy: "direct_execute",
          shouldModifySourceCode: true,
          impactedAreas: ["style.css"],
          riskSignals: [],
          reason: "Simple style tweak",
        },
        rawResponse: "",
        exitCode: 0,
        quotaExceeded: false,
        timedOut: false,
        usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 15 },
      });
      const stDirect = makeBaseRunState(ws, "run-triage-direct");
      fs.mkdirSync(sched.getRunDir(stDirect.runId), { recursive: true });
      const okDirect = await sched.runTriageStage(stDirect, "lead-model");
      assert.equal(okDirect, true);
      assert.equal(stDirect.triage.category, "micro_fix");
      assert.equal(stDirect.triage.strategy, "direct_execute");
      assert.ok(stDirect.specHash);
      assert.equal(stDirect.tasks.length, 1);
      assert.deepEqual(stDirect.tasks[0].task.ownedPaths, ["**"]);

      // 3) Read-only qa_or_audit fast-passes Final Acceptance even with 0 touchedFiles
      const stAudit = makeBaseRunState(ws, "run-triage-audit");
      stAudit.triage = {
        category: "qa_or_audit",
        strategy: "light_flow",
        tier: "small",
        shouldModifySourceCode: false,
        impactedAreas: [],
        riskSignals: [],
        reason: "Audit only",
        source: "ai",
      };
      stAudit.touchedFiles = [];
      stAudit.evidence = [];
      fs.mkdirSync(sched.getRunDir(stAudit.runId), { recursive: true });
      const okAudit = await sched.runFinalAcceptanceStage(stAudit, "lead-model");
      assert.equal(okAudit, true);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("includes Parser::ParseInput guidance in spec prompt and narrows delete-chaining guard in waveExecution", () => {
    const specSrc = fs.readFileSync(
      path.resolve("src/orchestrator/scheduler/specAndPlanStages.ts"),
      "utf8"
    );
    const waveSrc = fs.readFileSync(
      path.resolve("src/orchestrator/scheduler/waveExecution.ts"),
      "utf8"
    );
    assert.match(specSrc, /Parser\]::ParseInput/);
    assert.match(waveSrc, /isDeleteChainingSyntaxOnly/);
    assert.match(waveSrc, /as a standalone run_command/);
    assert.match(waveSrc, /as a standalone command without chaining test commands or variables/);
  });
});
