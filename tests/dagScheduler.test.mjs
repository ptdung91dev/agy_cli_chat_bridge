import assert from "node:assert/strict";
import crypto from "node:crypto";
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

describe("DagScheduler fixes (resume review rounds & reverse rollback)", () => {
  it("reconcileStateForContinue raises maxReviewRounds to at least reviewRound + 2 when limit reached or after esc-acc-* REVISE", async () => {
    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-sched-resume-"));
    try {
      const sched = new DagScheduler({ workspaceRoot: ws });

      // Case 1: reviewRound already reached maxReviewRounds
      const stLimit = makeBaseRunState(ws, "run-limit");
      stLimit.reviewRound = 2;
      stLimit.maxReviewRounds = 2;
      fs.mkdirSync(sched.getRunDir(stLimit.runId), { recursive: true });
      sched.reconcileStateForContinue(stLimit);
      assert.equal(stLimit.maxReviewRounds, 4, "must allow review + fix + re-review after hitting limit");

      // Case 2: Final Acceptor REVISE escalation when maxReviewRounds is only reviewRound + 1
      const stAcc = makeBaseRunState(ws, "run-acc");
      stAcc.reviewRound = 1;
      stAcc.maxReviewRounds = 2;
      stAcc.escalations.push({
        id: "esc-acc-12345",
        runId: stAcc.runId,
        kind: "requirement_conflict",
        title: "Final acceptance requested revisions",
        message: "Missing requirement detail",
        options: ["Resume fixes", "Abort"],
        createdAt: new Date().toISOString(),
      });
      fs.mkdirSync(sched.getRunDir(stAcc.runId), { recursive: true });
      sched.reconcileStateForContinue(stAcc);
      assert.equal(stAcc.maxReviewRounds, 3, "must raise maxReviewRounds to reviewRound + 2 after esc-acc-* REVISE");

      // Case 3: UI flow where resolveEscalation runs right before resumeRun -> reconcileStateForContinue
      const stResolvedAcc = makeBaseRunState(ws, "run-acc-resolved");
      stResolvedAcc.reviewRound = 1;
      stResolvedAcc.maxReviewRounds = 2;
      stResolvedAcc.escalations.push({
        id: "esc-acc-67890",
        runId: stResolvedAcc.runId,
        kind: "requirement_conflict",
        title: "Final acceptance requested revisions",
        message: "Missing requirement detail",
        options: ["Resume fixes", "Abort"],
        createdAt: new Date().toISOString(),
      });
      fs.mkdirSync(sched.getRunDir(stResolvedAcc.runId), { recursive: true });
      fs.writeFileSync(sched.getStatePath(stResolvedAcc.runId), JSON.stringify(stResolvedAcc, null, 2), "utf8");
      const resolvedState = sched.resolveEscalation(stResolvedAcc.runId, "esc-acc-67890", "Resume fixes");
      sched.reconcileStateForContinue(resolvedState);
      assert.equal(
        resolvedState.maxReviewRounds,
        3,
        "must still raise maxReviewRounds when resolveEscalation marks esc-acc-* resolved before resumeRun"
      );
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("rollbackRunTasks restores tasks in reverse order so original file state is recovered and created files stay deleted", async () => {
    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const { capturePreImage } = await loadBundledModule("src/orchestrator/snapshotManager.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-sched-rb-"));
    try {
      const runId = "run-rb";
      const fileA = path.join(ws, "src", "a.ts");
      const fileNew = path.join(ws, "src", "new.ts");
      fs.mkdirSync(path.dirname(fileA), { recursive: true });
      fs.writeFileSync(fileA, "v0", "utf8");

      // Task 1: captures v0, edits a.ts -> v1, creates new.ts
      capturePreImage(ws, runId, "t1", ["src/**"]);
      fs.writeFileSync(fileA, "v1", "utf8");
      fs.writeFileSync(fileNew, "created-by-t1", "utf8");

      // Fix 1 (workspace-wide): captures v1 + new.ts, edits a.ts -> v2
      capturePreImage(ws, runId, "fix-r1", ["**"]);
      fs.writeFileSync(fileA, "v2", "utf8");

      const sched = new DagScheduler({ workspaceRoot: ws });
      const st = makeBaseRunState(ws, runId);
      st.stage = "STOPPED";
      st.touchedFiles = ["src/a.ts", "src/new.ts"];
      st.tasks = [
        {
          task: {
            id: "t1",
            title: "Task 1",
            role: "worker",
            requirementIds: ["R1"],
            dependsOn: [],
            ownedPaths: ["src/**"],
            forbiddenPaths: [],
            brief: "task 1",
          },
          waveIndex: 0,
          status: "completed",
          attempts: 1,
          changedFiles: ["src/a.ts", "src/new.ts"],
          tokensUsed: 10,
        },
        {
          task: {
            id: "fix-r1",
            title: "Fix 1",
            role: "fix",
            requirementIds: ["R1"],
            dependsOn: [],
            ownedPaths: ["**"],
            forbiddenPaths: [],
            brief: "fix 1",
          },
          waveIndex: 100,
          status: "completed",
          attempts: 1,
          changedFiles: ["src/a.ts"],
          tokensUsed: 10,
        },
      ];
      fs.mkdirSync(sched.getRunDir(runId), { recursive: true });
      fs.writeFileSync(sched.getStatePath(runId), JSON.stringify(st, null, 2), "utf8");

      const rb = sched.rollbackRunTasks(runId);
      assert.equal(fs.readFileSync(fileA, "utf8"), "v0", "a.ts must be restored back to v0");
      assert.equal(fs.existsSync(fileNew), false, "new.ts created by t1 must remain deleted");
      assert.ok(rb.restored.includes("src/a.ts"));
      assert.ok(rb.deleted.includes("src/new.ts"));
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("capturePreImage with preserveExisting keeps original v0 snapshot on task retry", async () => {
    const { capturePreImage, rollbackTask } = await loadBundledModule("src/orchestrator/snapshotManager.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-snap-preserve-"));
    try {
      const fileA = path.join(ws, "src", "a.ts");
      fs.mkdirSync(path.dirname(fileA), { recursive: true });
      fs.writeFileSync(fileA, "v0", "utf8");

      capturePreImage(ws, "run-p", "T1", ["src/**"]);
      fs.writeFileSync(fileA, "v1-dirty", "utf8");

      // Retrying T1 with preserveExisting must NOT overwrite v0 with v1-dirty
      capturePreImage(ws, "run-p", "T1", ["src/**"], undefined, { preserveExisting: true });
      rollbackTask(ws, "run-p", "T1");
      assert.equal(fs.readFileSync(fileA, "utf8"), "v0");
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("filterFindingsWithEvidence keeps findings whose file path includes :line or :line:col", async () => {
    const { filterFindingsWithEvidence } = await loadBundledModule("src/orchestrator/specValidator.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-filter-line-"));
    try {
      const fileA = path.join(ws, "src", "foo.ts");
      fs.mkdirSync(path.dirname(fileA), { recursive: true });
      fs.writeFileSync(fileA, "export const x = 1;\n", "utf8");

      const { kept, dropped } = filterFindingsWithEvidence(
        [
          {
            id: "f1",
            lens: "logic",
            severity: "major",
            file: "src/foo.ts:1:8",
            evidence: "export const x = 1",
            message: "Example finding",
            fix: "Adjust x",
          },
          {
            id: "f2",
            lens: "logic",
            severity: "major",
            file: "src/missing.ts:10",
            evidence: "non-existent line",
            message: "Should be dropped",
            fix: "None",
          },
        ],
        ws
      );
      assert.equal(kept.length, 1);
      assert.equal(kept[0].id, "f1");
      assert.equal(dropped.length, 1);
      assert.equal(dropped[0].id, "f2");
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("splitShellCheckCommands splits && and ; outside quotes/braces and runShellCheck fails fast", async () => {
    const { splitShellCheckCommands, runShellCheck } = await loadBundledModule(
      "src/orchestrator/dagScheduler.ts"
    );
    assert.deepEqual(
      splitShellCheckCommands("npm run typecheck && npm run build; npm test"),
      ["npm run typecheck", "npm run build", "npm test"]
    );
    assert.deepEqual(
      splitShellCheckCommands(`node -e "if (a && b) console.log('x;y')" && npm test`),
      [`node -e "if (a && b) console.log('x;y')"`, "npm test"]
    );
    assert.deepEqual(
      splitShellCheckCommands("if ($true) { echo a; echo b } && echo done"),
      ["if ($true) { echo a; echo b }", "echo done"]
    );

    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-shellcheck-"));
    try {
      const ok = await runShellCheck(
        `node -e "console.log('one')" && node -e "console.log('two')"`,
        ws,
        15000
      );
      assert.equal(ok.exitCode, 0);
      assert.match(ok.output, /one/);
      assert.match(ok.output, /two/);

      const failFast = await runShellCheck(
        `node -e "console.log('first'); process.exit(2)" && node -e "console.log('should-not-run')"`,
        ws,
        15000
      );
      assert.notEqual(failFast.exitCode, 0);
      assert.doesNotMatch(failFast.output, /should-not-run/);

      if (process.platform === "win32") {
        const stateful = await runShellCheck(
          `$x = 'ps-var-ok'; Write-Output $x && node -e "console.log('after-and')"`,
          ws,
          15000
        );
        assert.equal(stateful.exitCode, 0);
        assert.match(stateful.output, /ps-var-ok/);
        assert.match(stateful.output, /after-and/);
      }
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("getAcceptanceCommandBlockReason blocks DB mutations in readonly mode, secret writes, and outside writes", async () => {
    const { getAcceptanceCommandBlockReason } = await loadBundledModule(
      "src/orchestrator/dagScheduler.ts"
    );
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-ac-policy-"));
    try {
      const readonlyPolicy = {
        allowWorkspaceFiles: true,
        allowOutsideWorkspaceFiles: false,
        dbAccessMode: "readonly",
      };
      assert.match(
        getAcceptanceCommandBlockReason("npx prisma db push", ws, readonlyPolicy) || "",
        /DB Read-only/i
      );
      assert.equal(
        getAcceptanceCommandBlockReason("npx prisma validate", ws, readonlyPolicy),
        null
      );
      assert.equal(
        getAcceptanceCommandBlockReason("npx prisma db push", ws, {
          ...readonlyPolicy,
          dbAccessMode: "readwrite",
        }),
        null
      );
      assert.match(
        getAcceptanceCommandBlockReason("echo x > .env", ws, readonlyPolicy) || "",
        /secret/i
      );
      assert.match(
        getAcceptanceCommandBlockReason("echo x > ../outside.txt", ws, readonlyPolicy) || "",
        /outside workspace/i
      );
      assert.match(
        getAcceptanceCommandBlockReason("Set-Content a.txt hi", ws, {
          ...readonlyPolicy,
          allowWorkspaceFiles: false,
        }) || "",
        /disabled/i
      );
      assert.match(
        getAcceptanceCommandBlockReason(`powershell -Command "Set-Content .env x"`, ws, readonlyPolicy) || "",
        /secret/i
      );
      assert.match(
        getAcceptanceCommandBlockReason(`cmd /c "del foo.txt"`, ws, {
          ...readonlyPolicy,
          allowWorkspaceFiles: false,
        }) || "",
        /disabled/i
      );
      assert.equal(getAcceptanceCommandBlockReason("npm test", ws, readonlyPolicy), null);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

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

  it("blocks control-plane AC commands & escalations, serializes overlapping escalated siblings, and preserves user-dirty files on rollback", async () => {
    const { DagScheduler, getAcceptanceCommandBlockReason } = await loadBundledModule(
      "src/orchestrator/dagScheduler.ts"
    );
    const { capturePreImage } = await loadBundledModule("src/orchestrator/snapshotManager.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-sched-harden-"));
    try {
      const policy = {
        allowWorkspaceFiles: true,
        allowOutsideWorkspaceFiles: false,
        dbAccessMode: "readonly",
      };
      assert.match(
        getAcceptanceCommandBlockReason("echo x > .agy-run/state.json", ws, policy) || "",
        /control-plane/i
      );
      assert.match(
        getAcceptanceCommandBlockReason("git rm -f README.md", ws, {
          ...policy,
          allowWorkspaceFiles: false,
        }) || "",
        /disabled/i
      );
      assert.match(
        getAcceptanceCommandBlockReason("echo x > .git/config", ws, policy) || "",
        /control-plane/i
      );
      assert.equal(
        getAcceptanceCommandBlockReason("npm test 2>/dev/null", ws, policy),
        null
      );
      assert.match(
        getAcceptanceCommandBlockReason("echo hi > nul.txt", ws, {
          ...policy,
          allowWorkspaceFiles: false,
        }) || "",
        /disabled/i
      );
      assert.match(
        getAcceptanceCommandBlockReason("git stash apply", ws, {
          ...policy,
          allowWorkspaceFiles: false,
        }) || "",
        /disabled/i
      );

      const userDirty = new Set(["src/user-edit.ts"]);
      const sched = new DagScheduler({
        workspaceRoot: ws,
        maxParallelWorkers: 3,
        callbacks: {
          getUserDirtyPaths: () => new Set(userDirty),
        },
      });

      // Escalation target sanitization: reject .agy-run/, .git/, and wildcards
      const stEsc = makeBaseRunState(ws, "run-esc-san");
      stEsc.escalations = [
        {
          id: "e1",
          runId: stEsc.runId,
          taskId: "t1",
          kind: "rule_violation",
          title: "bad control plane",
          message: "bad",
          targetPathOrCmd: ".agy-run/active-leases.json",
          options: ["Allow & Resume"],
          createdAt: new Date().toISOString(),
          resolved: true,
          resolution: "Allow & Resume",
        },
        {
          id: "e2",
          runId: stEsc.runId,
          taskId: "t1",
          kind: "rule_violation",
          title: "bad git",
          message: "bad",
          targetPathOrCmd: ".git/config",
          options: ["Allow & Resume"],
          createdAt: new Date().toISOString(),
          resolved: true,
          resolution: "Allow & Resume",
        },
        {
          id: "e3",
          runId: stEsc.runId,
          taskId: "t1",
          kind: "rule_violation",
          title: "wildcard",
          message: "bad",
          targetPathOrCmd: "**",
          options: ["Allow & Resume"],
          createdAt: new Date().toISOString(),
          resolved: true,
          resolution: "Allow & Resume",
        },
        {
          id: "e3b",
          runId: stEsc.runId,
          taskId: "t1",
          kind: "rule_violation",
          title: "secret cmd",
          message: "bad",
          targetPathOrCmd: "Set-Content .env foo",
          options: ["Allow & Resume"],
          createdAt: new Date().toISOString(),
          resolved: true,
          resolution: "Allow & Resume",
        },
        {
          id: "e3c",
          runId: stEsc.runId,
          taskId: "t1",
          kind: "rule_violation",
          title: "encoded ps",
          message: "bad",
          targetPathOrCmd: "powershell -EncodedCommand ZQBjAGgAbwAgAGgAaQA=",
          options: ["Allow & Resume"],
          createdAt: new Date().toISOString(),
          resolved: true,
          resolution: "Allow & Resume",
        },
        {
          id: "e4",
          runId: stEsc.runId,
          taskId: "t1",
          kind: "rule_violation",
          title: "valid file",
          message: "ok",
          targetPathOrCmd: "src/shared.ts",
          options: ["Allow & Resume"],
          createdAt: new Date().toISOString(),
          resolved: true,
          resolution: "Allow & Resume",
        },
      ];
      const targets = sched.getApprovedEscalationTargets(stEsc, "t1");
      assert.deepEqual(targets.paths, ["src/shared.ts"]);
      assert.deepEqual(targets.cmds, []);

      // Overlapping escalated siblings must be serialized into separate sub-batches instead of failing lease acquire
      fs.mkdirSync(path.join(ws, "src", "a"), { recursive: true });
      fs.mkdirSync(path.join(ws, "src", "b"), { recursive: true });
      fs.writeFileSync(path.join(ws, "src", "shared.ts"), "s0", "utf8");
      const stOverlap = makeBaseRunState(ws, "run-wave-overlap");
      stOverlap.stage = "G5_EXECUTE";
      stOverlap.tasks = [
        {
          task: {
            id: "ta",
            title: "Task A",
            role: "worker",
            requirementIds: ["R1"],
            dependsOn: [],
            ownedPaths: ["src/a/**"],
            forbiddenPaths: [],
            brief: "a",
          },
          waveIndex: 0,
          status: "pending",
          attempts: 0,
          changedFiles: [],
          tokensUsed: 0,
        },
        {
          task: {
            id: "tb",
            title: "Task B",
            role: "worker",
            requirementIds: ["R2"],
            dependsOn: [],
            ownedPaths: ["src/b/**"],
            forbiddenPaths: [],
            brief: "b",
          },
          waveIndex: 0,
          status: "pending",
          attempts: 0,
          changedFiles: [],
          tokensUsed: 0,
        },
      ];
      stOverlap.escalations = [
        {
          id: "ea",
          runId: stOverlap.runId,
          taskId: "ta",
          kind: "rule_violation",
          title: "shared",
          message: "shared",
          targetPathOrCmd: "src/shared.ts",
          options: ["Allow & Resume"],
          createdAt: new Date().toISOString(),
          resolved: true,
          resolution: "Allow & Resume",
        },
        {
          id: "eb",
          runId: stOverlap.runId,
          taskId: "tb",
          kind: "rule_violation",
          title: "shared",
          message: "shared",
          targetPathOrCmd: "src/shared.ts",
          options: ["Allow & Resume"],
          createdAt: new Date().toISOString(),
          resolved: true,
          resolution: "Allow & Resume",
        },
      ];
      fs.mkdirSync(sched.getRunDir(stOverlap.runId), { recursive: true });
      const activeAtSameTime = new Set();
      let maxConcurrent = 0;
      sched.runner.run = async (opts) => {
        activeAtSameTime.add(opts.taskId);
        maxConcurrent = Math.max(maxConcurrent, activeAtSameTime.size);
        await new Promise((r) => setTimeout(r, 30));
        activeAtSameTime.delete(opts.taskId);
        return {
          report: { status: "DONE", summary: "ok", changedFiles: [], checksRun: [], risks: [] },
          rawResponse: "",
          exitCode: 0,
          quotaExceeded: false,
          timedOut: false,
          usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 },
        };
      };
      const overlapOk = await sched.runWavesStage(stOverlap, "w");
      assert.equal(overlapOk, true, "overlapping escalated siblings must succeed via sub-batch serialization");
      assert.equal(maxConcurrent, 1, "overlapping escalated siblings must not execute concurrently");

      // rollbackRunTasks preserves user-dirty files
      const userFile = path.join(ws, "src", "user-edit.ts");
      const taskFile = path.join(ws, "src", "a", "work.ts");
      fs.writeFileSync(userFile, "u0", "utf8");
      fs.writeFileSync(taskFile, "w0", "utf8");
      const rbRunId = "run-rb-dirty";
      capturePreImage(ws, rbRunId, "t1", ["**"]);
      fs.writeFileSync(userFile, "u-user-modified", "utf8");
      fs.writeFileSync(taskFile, "w-task-modified", "utf8");
      const stRb = makeBaseRunState(ws, rbRunId);
      stRb.stage = "STOPPED";
      stRb.tasks = [
        {
          task: {
            id: "t1",
            title: "t1",
            role: "worker",
            requirementIds: ["R1"],
            dependsOn: [],
            ownedPaths: ["**"],
            forbiddenPaths: [],
            brief: "t1",
          },
          waveIndex: 0,
          status: "completed",
          attempts: 1,
          changedFiles: ["src/a/work.ts"],
          tokensUsed: 0,
        },
      ];
      fs.mkdirSync(sched.getRunDir(rbRunId), { recursive: true });
      fs.writeFileSync(sched.getStatePath(rbRunId), JSON.stringify(stRb, null, 2), "utf8");
      const rb = sched.rollbackRunTasks(rbRunId);
      assert.equal(fs.readFileSync(taskFile, "utf8"), "w0");
      assert.equal(fs.readFileSync(userFile, "utf8"), "u-user-modified");
      assert.ok(rb.restored.includes("src/a/work.ts"));
      assert.ok(!rb.restored.includes("src/user-edit.ts"));
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("rejects policy-violating command ACs in runSpecStage, cancels pre-started siblings cleanly, and parses JSON fallback", async () => {
    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const { tryParseJsonFallback } = await loadBundledModule("src/orchestrator/workerRunner.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-sched-p2-"));
    try {
      // 1) tryParseJsonFallback handles raw JSON, fenced JSON, arrays, and invalid text
      assert.deepEqual(tryParseJsonFallback('{"status":"DONE","summary":"ok"}'), {
        status: "DONE",
        summary: "ok",
      });
      assert.deepEqual(
        tryParseJsonFallback('Here is the result:\n```json\n{"verdict":"PASS","summary":"good"}\n```'),
        { verdict: "PASS", summary: "good" }
      );
      assert.equal(tryParseJsonFallback('["not","an","object"]'), undefined);
      assert.equal(tryParseJsonFallback("plain text without json"), undefined);
      assert.equal(tryParseJsonFallback("```json\n{invalid json}\n```"), undefined);

      // 2) runSpecStage blocks policy-violating command AC before locking spec
      fs.mkdirSync(path.join(ws, "src"), { recursive: true });
      fs.writeFileSync(path.join(ws, "src", "index.ts"), "export {};\n", "utf8");
      const schedSpec = new DagScheduler({
        workspaceRoot: ws,
        callbacks: {
          getPermissionPolicy: () => ({
            allowWorkspaceFiles: true,
            allowOutsideWorkspaceFiles: false,
            dbAccessMode: "readonly",
            doFirstAskLess: true,
            turboNoQuestion: false,
          }),
        },
      });
      const stSpec = makeBaseRunState(ws, "run-spec-blocked-ac");
      stSpec.flowTier = "small";
      stSpec.spec = undefined;
      stSpec.specHash = undefined;
      fs.mkdirSync(schedSpec.getRunDir(stSpec.runId), { recursive: true });
      schedSpec.runner.run = async () => ({
        report: null,
        structuredOutput: {
          runId: stSpec.runId,
          version: 1,
          originalRequest: "test",
          interpretation: "test",
          goals: ["g1"],
          nonGoals: [],
          assumptions: [],
          requirements: [
            {
              id: "R1",
              text: "Check DB",
              priority: "must",
              changeLocations: [{ path: "src/index.ts", kind: "modify" }],
              acceptance: [
                { id: "AC1", how: "command", check: "npx prisma db push", expect: "exit 0" },
              ],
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
      });
      const specOk = await schedSpec.runSpecStage(stSpec, "w", "r");
      assert.equal(specOk, false);
      assert.equal(stSpec.specHash, undefined, "spec with blocked AC command must not lock");
      assert.equal(stSpec.stage, "WAITING_USER");
      assert.match(stSpec.escalations[0].message, /BLOCKED_AC_COMMAND/);
      assert.ok(stSpec.phaseDetail && stSpec.phaseDetail.length > 0);

      // 3) Parallel sibling cancelled before entering running state exits cleanly without corrupting stage
      const sched = new DagScheduler({ workspaceRoot: ws });
      const stSib = makeBaseRunState(ws, "run-sib-cancel");
      stSib.stage = "G5_EXECUTE";
      const sibTask = {
        task: {
          id: "tb",
          title: "Sibling B",
          role: "worker",
          requirementIds: ["R1"],
          dependsOn: [],
          ownedPaths: ["src/b/**"],
          forbiddenPaths: [],
          brief: "b",
        },
        waveIndex: 0,
        status: "pending",
        attempts: 0,
        changedFiles: [],
        tokensUsed: 0,
      };
      stSib.tasks = [sibTask];
      fs.mkdirSync(sched.getRunDir(stSib.runId), { recursive: true });
      sched.siblingCancelledTasks.add(`${stSib.runId}::tb`);
      const sibOk = await sched.executeSingleTask(stSib, sibTask, ["src/b/**"], "w");
      assert.equal(sibOk, false);
      assert.equal(sibTask.attempts, 0, "pre-cancelled sibling must not start");
      assert.equal(sibTask.status, "pending");
      assert.equal(stSib.stage, "G5_EXECUTE", "pre-cancelled sibling must not overwrite run stage");
      assert.equal(sched.siblingCancelledTasks.has(`${stSib.runId}::tb`), false);

      // 4) Dynamic PowerShell Invoke-Expression / iex blocked in AC command & escalations
      const { getAcceptanceCommandBlockReason } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
      const rwPolicy = {
        allowWorkspaceFiles: true,
        allowOutsideWorkspaceFiles: false,
        dbAccessMode: "readwrite",
      };
      assert.match(
        getAcceptanceCommandBlockReason(`Invoke-Expression "Get-Date"`, ws, rwPolicy) || "",
        /dynamic PowerShell/i
      );
      assert.match(
        getAcceptanceCommandBlockReason(`iex "echo hi"`, ws, rwPolicy) || "",
        /dynamic PowerShell/i
      );
      assert.match(
        getAcceptanceCommandBlockReason(`powershell -Command "iex $payload"`, ws, rwPolicy) || "",
        /dynamic PowerShell/i
      );
      const stDynEsc = makeBaseRunState(ws, "run-dyn-esc");
      stDynEsc.escalations = [
        {
          id: "e-dyn-1",
          runId: stDynEsc.runId,
          taskId: "t1",
          kind: "rule_violation",
          title: "iex",
          message: "iex",
          targetPathOrCmd: `iex "echo hi"`,
          options: ["Allow & Resume"],
          createdAt: new Date().toISOString(),
          resolved: true,
          resolution: "Allow & Resume",
        },
        {
          id: "e-dyn-2",
          runId: stDynEsc.runId,
          taskId: "t1",
          kind: "rule_violation",
          title: "Invoke-Expression",
          message: "Invoke-Expression",
          targetPathOrCmd: `Invoke-Expression "echo hi"`,
          options: ["Allow & Resume"],
          createdAt: new Date().toISOString(),
          resolved: true,
          resolution: "Allow & Resume",
        },
      ];
      assert.deepEqual(sched.getApprovedEscalationTargets(stDynEsc, "t1").cmds, []);

      // 5) runAcceptanceChecks marks escaping static paths as failed while keeping descriptive checks passed
      const stStaticEsc = makeBaseRunState(ws, "run-static-escape");
      stStaticEsc.spec = {
        runId: stStaticEsc.runId,
        version: 1,
        originalRequest: "static escape",
        interpretation: "static escape",
        goals: [],
        nonGoals: [],
        assumptions: [],
        requirements: [
          {
            id: "R1",
            text: "Static checks",
            priority: "must",
            changeLocations: [{ path: "src/index.ts", kind: "modify" }],
            acceptance: [
              { id: "AC1", how: "static", check: "../outside.txt", expect: "exists" },
              { id: "AC2", how: "static", check: "C:\\Windows\\win.ini", expect: "exists" },
              { id: "AC3", how: "static", check: "Verify no em-dashes in UI copy", expect: "clean" },
            ],
          },
        ],
        constraints: [],
        sharedFiles: [],
        openQuestions: [],
      };
      fs.mkdirSync(sched.getRunDir(stStaticEsc.runId), { recursive: true });
      await sched.runAcceptanceChecks(stStaticEsc);
      const evById = new Map(stStaticEsc.evidence.map((e) => [e.acId, e]));
      assert.equal(evById.get("AC1")?.passed, false, "../outside.txt must fail instead of fail-open");
      assert.match(evById.get("AC1")?.outputSummary || "", /escapes workspace/i);
      assert.equal(evById.get("AC2")?.passed, false, "absolute path must fail instead of fail-open");
      assert.match(evById.get("AC2")?.outputSummary || "", /escapes workspace/i);
      assert.equal(evById.get("AC3")?.passed, true, "descriptive static check must stay passed for reviewer");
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

  it("executes standalone node -e commands with POSIX escaping safely on Windows and stops auto-continue on HARNESS_GUARD", async () => {
    const {
      DagScheduler,
      parseStandaloneNodeEval,
      runShellCheck,
    } = await loadBundledModule("src/orchestrator/dagScheduler.ts");

    // Standalone parsing preserves regex escapes & unescapes \" without breaking on trailing chains
    const sample = String.raw`node -e "const m=\"id=\\\"abc\\\"\".match(/id=\\\"([^\"]+)\\\"/)||[];if(m[1]!=='abc')process.exit(1);console.log('NODE_EVAL_OK',m[1]);"`;
    assert.ok(parseStandaloneNodeEval(sample));
    assert.equal(parseStandaloneNodeEval(`node -e "console.log(1)" && echo ok`), null);
    assert.equal(parseStandaloneNodeEval(`node -e "console.log(1)" | cat`), null);

    // End-to-end execution of escaped quotes, ||, regexes, and semicolons (fails in raw PS 5.1, passes here)
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-node-eval-"));
    try {
      const cmd = `node -e "const s='<div id=\\"x\\"></div>';const m=s.match(/\\bid=\\"([^\\"]+)\\"/g)||[];if(m.length!==1)process.exit(1);console.log('EVAL_PASS='+m.length);"`;
      const res = await runShellCheck(cmd, ws, 15000);
      assert.equal(res.exitCode, 0, res.output);
      assert.match(res.output, /EVAL_PASS=1/);

      // HARNESS_GUARD failures must NOT auto-continue in a loop
      const sched = new DagScheduler({ workspaceRoot: ws });
      const st = makeBaseRunState(ws, "run-guard-stop");
      st.stage = "FAILED";
      st.lastError = "fix-r1: Bị chặn bởi HARNESS_GUARD khi cố sửa .agy-run/spec.json";
      st.autoContinueAttempts = 0;
      assert.equal(sched.canAutoContinueState(st), false);

      // Turbo mode must NOT auto-approve NEEDS_COORDINATOR escalations targeting .agy-run/ or HARNESS_GUARD
      const schedTurbo = new DagScheduler({ workspaceRoot: ws, callbacks: { isTurboMode: () => true } });
      schedTurbo.runner.run = async () => ({
        report: {
          status: "NEEDS_COORDINATOR",
          summary: "Blocked by HARNESS_GUARD on .agy-run/spec.json",
          changedFiles: [],
          checksRun: [],
          risks: [],
          escalation: { reason: "HARNESS_GUARD denied write", targetPathOrCmd: ".agy-run/run-1/spec.json" },
        },
        rawResponse: "",
        exitCode: 0,
        quotaExceeded: false,
        timedOut: false,
        usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
      });
      const stEsc = makeBaseRunState(ws, "run-turbo-guard");
      stEsc.stage = "G5_EXECUTE";
      stEsc.tasks = [
        {
          task: {
            id: "fix-r1",
            title: "fix",
            role: "fix",
            requirementIds: ["R1"],
            dependsOn: [],
            ownedPaths: ["**"],
            forbiddenPaths: [],
            brief: "fix",
          },
          waveIndex: 1001,
          status: "pending",
          attempts: 0,
          changedFiles: [],
          tokensUsed: 0,
        },
      ];
      fs.mkdirSync(schedTurbo.getRunDir(stEsc.runId), { recursive: true });
      const escOk = await schedTurbo.executeSingleTask(stEsc, stEsc.tasks[0], ["**"], "worker-model", true);
      assert.equal(escOk, false);
      assert.equal(stEsc.tasks[0].status, "needs_coordinator");
      assert.equal(stEsc.tasks[0].attempts, 1);

      // Cumulative activeElapsedMs: pauses stop counting, reloads recover unflushed segments, and resume continues accumulating
      const segStart = Date.now() - 45_000;
      const stTimer = makeBaseRunState(ws, "run-timer-cumul");
      stTimer.stage = "WAITING_USER";
      stTimer.activeElapsedMs = 120_000;
      stTimer.activeSegmentStartedAt = segStart;
      stTimer.updatedAt = new Date(segStart + 30_000).toISOString();
      stTimer.agents = [
        {
          id: "fix-r1",
          role: "worker",
          title: "fix",
          waveIndex: 1001,
          status: "running",
          dependsOn: [],
          ownedPaths: ["**"],
          tokens: 10,
          activeElapsedMs: 60_000,
          startedAt: new Date(segStart).toISOString(),
          tools: [],
        },
      ];
      sched.recoverUnflushedActiveElapsed(stTimer);
      assert.equal(stTimer.activeElapsedMs, 150_000);
      assert.equal(stTimer.activeSegmentStartedAt, undefined);
      assert.equal(stTimer.agents[0].activeElapsedMs, 90_000);
      assert.equal(stTimer.agents[0].status, "stopped");
      // Calling reconcileStateForContinue must not double-count the flushed agent duration
      sched.reconcileStateForContinue(stTimer);
      assert.equal(stTimer.stage, "G1_SPEC");
      assert.equal(stTimer.activeElapsedMs, 150_000);
      assert.equal(stTimer.agents[0].activeElapsedMs, 90_000);
      sched.setStage(stTimer, "PAUSED_QUOTA");
      assert.equal(stTimer.stage, "PAUSED_QUOTA");
      assert.equal(stTimer.activeElapsedMs, 150_000);

      // Oversized prompts (> 6KB) spill to .prompt.md so Windows CreateProcess never throws spawn ENAMETOOLONG
      const { prepareCliPromptArg } = await loadBundledModule("src/orchestrator/workerRunner.ts");
      const reportsDir = path.join(ws, ".agy-run", "run-big-prompt", "reports");
      const hugePrompt = "X".repeat(60_000);
      const cliArg = prepareCliPromptArg(hugePrompt, reportsDir, "spec-skeptic-r2", 6000);
      assert.ok(cliArg.length < 400, `CLI prompt arg must stay short (got ${cliArg.length})`);
      const spilledFile = path.join(reportsDir, "spec-skeptic-r2.prompt.md");
      assert.equal(fs.existsSync(spilledFile), true);
      assert.equal(fs.readFileSync(spilledFile, "utf8").length, 60_000);
      assert.equal(prepareCliPromptArg("short prompt", reportsDir, "t1", 6000), "short prompt");
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("preserves UTF-8 Vietnamese text in PowerShell runShellCheck, keeps verify summary out of errorDetails, and handles falsePositiveAcs in review", async () => {
    const { DagScheduler, runShellCheck } = await loadBundledModule(
      "src/orchestrator/dagScheduler.ts"
    );
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-verify-utf8-"));
    try {
      // 1) UTF-8 Vietnamese matching without BOM on Windows PowerShell + exit code fidelity
      const uiFile = path.join(ws, "ui_vi.tsx");
      fs.writeFileSync(uiFile, "export const NAV = ['Thiết kế & Thử nghiệm', 'Mở So sánh', 'Reset tất cả'];\n", "utf8");
      const viCmd = `$s = Get-Content -LiteralPath 'ui_vi.tsx' -Raw; if ($s -notmatch 'Thiết kế\\s*&\\s*Thử nghiệm' -or $s -notmatch 'Reset tất cả') { Write-Output 'MOJIBAKE_OR_MISSING'; exit 1 }; Write-Output 'VI_UTF8_OK'`;
      const viRes = await runShellCheck(viCmd, ws, 20_000);
      assert.equal(viRes.exitCode, 0, `Expected UTF-8 Vietnamese check pass, got: ${viRes.output}`);
      assert.match(viRes.output, /VI_UTF8_OK/);

      const failRes = await runShellCheck(`node -e "process.exit(2)"`, ws, 20_000);
      assert.equal(failRes.exitCode, 2);

      // 2) runAcceptanceChecks resets verify errors per round & never records summary ("1/2 passed") as an error
      const sched = new DagScheduler({ workspaceRoot: ws });
      const stVerify = makeBaseRunState(ws, "run-verify-clean");
      fs.mkdirSync(sched.getRunDir(stVerify.runId), { recursive: true });
      stVerify.spec = {
        runId: stVerify.runId,
        version: 1,
        originalRequest: "test verify",
        interpretation: "test verify",
        goals: ["g"],
        nonGoals: [],
        assumptions: [],
        requirements: [
          {
            id: "R1",
            text: "r1",
            priority: "must",
            changeLocations: [{ path: "ui_vi.tsx", kind: "modify" }],
            acceptance: [
              { id: "R1-A1", how: "command", check: "Test-Path -LiteralPath 'ui_vi.tsx'", expect: "exists" },
              { id: "R1-A2", how: "command", check: "Test-Path -LiteralPath 'missing_file.tsx'", expect: "exists" },
            ],
          },
        ],
        constraints: [],
        sharedFiles: [],
        openQuestions: [],
      };
      await sched.runAcceptanceChecks(stVerify);
      const verifyNode = stVerify.agents.find((a) => a.id === "verify");
      assert.equal(verifyNode.status, "failed");
      assert.equal(verifyNode.errorDetails.length, 1);
      assert.match(verifyNode.errorDetails[0], /^\[R1-A2\]/);
      assert.doesNotMatch(verifyNode.errorDetails.join("\n"), /passed|Đạt|合格/);
      assert.match(verifyNode.resultSummary, /1\/2/);

      // Running verify again after fixing missing_file.tsx must clear prior verify errors cleanly
      fs.writeFileSync(path.join(ws, "missing_file.tsx"), "export {};\n", "utf8");
      await sched.runAcceptanceChecks(stVerify);
      assert.equal(verifyNode.status, "completed");
      assert.deepEqual(verifyNode.errorDetails, []);
      assert.equal(verifyNode.errorCount, 0);

      // 3) runReviewStage resolves verified falsePositiveAcs without spawning fix-r1
      let fixCalled = false;
      sched.runner.run = async (opts) => {
        if (String(opts.taskId || "").startsWith("fix-")) fixCalled = true;
        return {
          exitCode: 0,
          timedOut: false,
          quotaExceeded: false,
          usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 15 },
          structuredOutput: {
            findings: [],
            falsePositiveAcs: [
              {
                acId: "R5-A1",
                targetFile: "ui_vi.tsx",
                reason: "Code imports shared constants cleanly instead of duplicating literals.",
                verificationEvidence: "ui_vi.tsx exports NAV with all required labels.",
              },
            ],
          },
        };
      };
      const revState = makeBaseRunState(ws, "run-fp-review");
      fs.mkdirSync(sched.getRunDir(revState.runId), { recursive: true });
      revState.stage = "G7_REVIEW";
      revState.reviewRound = 0;
      revState.maxReviewRounds = 2;
      revState.touchedFiles = ["ui_vi.tsx"];
      revState.spec = stVerify.spec;
      revState.evidence = [
        { acId: "R5-A1", requirementId: "R1", how: "command", passed: false, exitCode: 1, outputSummary: "FACTOR_BAR_INCOMPLETE", checkedAt: new Date().toISOString() },
      ];
      const converged = await sched.runReviewStage(revState, "worker-m", "rev-m");
      assert.equal(converged, true);
      assert.equal(fixCalled, false);
      assert.equal(revState.evidence[0].passed, true);
      assert.match(revState.evidence[0].outputSummary, /VERIFIED_EQUIVALENT_BY_REVIEW/);

      // 4) executeSingleTask preserves fix edits when exitCode=0 & BLOCKED cites spec.json false-positive,
      //    while rolling back on real defects or when no files changed.
      const fixFile = path.join(ws, "fix_target.ts");
      fs.writeFileSync(fixFile, "export const v = 1;\n", "utf8");
      const makeFixTask = (id) => ({
        task: {
          id,
          title: "fix",
          role: "fix",
          requirementIds: ["R1"],
          dependsOn: [],
          ownedPaths: ["**"],
          forbiddenPaths: [],
          brief: "fix",
        },
        waveIndex: 1001,
        status: "pending",
        attempts: 0,
        changedFiles: [],
        tokensUsed: 0,
      });

      // 4a) spec.json / -Encoding UTF8 false-positive BLOCKED with real edit -> preserve & return true
      const stKeep = makeBaseRunState(ws, "run-fix-preserve");
      stKeep.stage = "G5_EXECUTE";
      fs.mkdirSync(sched.getRunDir(stKeep.runId), { recursive: true });
      const tKeep = makeFixTask("fix-r1");
      stKeep.tasks = [tKeep];
      sched.runner.run = async () => {
        fs.writeFileSync(fixFile, "export const v = 2;\n", "utf8");
        return {
          exitCode: 0,
          timedOut: false,
          quotaExceeded: false,
          usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
          report: {
            status: "BLOCKED",
            summary: "Fixed both major issues; raw spec.json check fails due to missing -Encoding UTF8.",
            changedFiles: ["fix_target.ts"],
            checksRun: [],
            risks: [],
          },
        };
      };
      const keptOk = await sched.executeSingleTask(stKeep, tKeep, ["**"], "worker-m", true);
      assert.equal(keptOk, true);
      assert.equal(tKeep.status, "completed");
      assert.equal(fs.readFileSync(fixFile, "utf8"), "export const v = 2;\n");

      // 4b) Real defect BLOCKED (no false-positive reason) -> rollback & return false
      const stRollbackReal = makeBaseRunState(ws, "run-fix-rollback-real");
      stRollbackReal.stage = "G5_EXECUTE";
      fs.mkdirSync(sched.getRunDir(stRollbackReal.runId), { recursive: true });
      const tReal = makeFixTask("fix-r1");
      stRollbackReal.tasks = [tReal];
      sched.runner.run = async () => {
        fs.writeFileSync(fixFile, "export const v = 3;\n", "utf8");
        return {
          exitCode: 0,
          timedOut: false,
          quotaExceeded: false,
          usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
          report: {
            status: "BLOCKED",
            summary: "Cannot resolve circular dependency in module.",
            changedFiles: ["fix_target.ts"],
            checksRun: [],
            risks: [],
          },
        };
      };
      const realOk = await sched.executeSingleTask(stRollbackReal, tReal, ["**"], "worker-m", true);
      assert.equal(realOk, false);
      assert.equal(fs.readFileSync(fixFile, "utf8"), "export const v = 2;\n");

      // 4c) spec.json false-positive BLOCKED with NO actual changed files -> rollback & return false
      const stRollbackEmpty = makeBaseRunState(ws, "run-fix-rollback-empty");
      stRollbackEmpty.stage = "G5_EXECUTE";
      fs.mkdirSync(sched.getRunDir(stRollbackEmpty.runId), { recursive: true });
      const tEmpty = makeFixTask("fix-r1");
      stRollbackEmpty.tasks = [tEmpty];
      sched.runner.run = async () => ({
        exitCode: 0,
        timedOut: false,
        quotaExceeded: false,
        usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
        report: {
          status: "BLOCKED",
          summary: "spec.json check fails due to missing -Encoding UTF8.",
          changedFiles: [],
          checksRun: [],
          risks: [],
        },
      });
      const emptyOk = await sched.executeSingleTask(stRollbackEmpty, tEmpty, ["**"], "worker-m", true);
      assert.equal(emptyOk, false);

      // 5) verifiedFalsePositiveAcs survives runAcceptanceChecks when targetFile wasn't touched,
      //    and is re-evaluated (fails again) when targetFile IS in recentlyChangedFiles.
      const stFpCache = makeBaseRunState(ws, "run-fp-cache");
      fs.mkdirSync(sched.getRunDir(stFpCache.runId), { recursive: true });
      stFpCache.stage = "G6_INTEGRATE";
      stFpCache.spec = {
        runId: stFpCache.runId,
        version: 1,
        originalRequest: "fp cache",
        interpretation: "fp cache",
        goals: ["g"],
        nonGoals: [],
        assumptions: [],
        requirements: [
          {
            id: "R1",
            text: "r1",
            priority: "must",
            changeLocations: [{ path: "ui_vi.tsx", kind: "modify" }],
            acceptance: [
              { id: "R5-AC1", how: "command", check: "Test-Path -LiteralPath 'still_missing.tsx'", expect: "exists" },
            ],
          },
        ],
        constraints: [],
        sharedFiles: [],
        openQuestions: [],
      };
      stFpCache.verifiedFalsePositiveAcs = {
        "R5-AC1": {
          targetFile: "ui_vi.tsx",
          reason: "Regex escaping bug in AC",
          verificationEvidence: "ui_vi.tsx exports NAV correctly.",
        },
      };
      await sched.runAcceptanceChecks(stFpCache, ["unrelated.ts"]);
      assert.equal(stFpCache.evidence[0].passed, true);
      assert.match(stFpCache.evidence[0].outputSummary, /VERIFIED_EQUIVALENT_BY_REVIEW/);

      await sched.runAcceptanceChecks(stFpCache, ["ui_vi.tsx"]);
      assert.equal(stFpCache.evidence[0].passed, false);

      // Once targetFile was modified and invalidated, subsequent unrelated fixes must NOT resurrect stale cache
      await sched.runAcceptanceChecks(stFpCache, ["unrelated.ts"]);
      assert.equal(stFpCache.evidence[0].passed, false);

      // Content-hash invalidation: even without recentlyChangedFiles, modifying targetFile on disk invalidates cache
      const origContent = fs.readFileSync(path.join(ws, "ui_vi.tsx"), "utf8");
      const origHash = crypto.createHash("sha256").update(origContent).digest("hex");
      stFpCache.verifiedFalsePositiveAcs = {
        "R5-AC1": {
          targetFile: "ui_vi.tsx",
          targetHash: origHash,
          reason: "Regex escaping bug in AC",
          verificationEvidence: "ui_vi.tsx exports NAV correctly.",
        },
      };
      await sched.runAcceptanceChecks(stFpCache);
      assert.equal(stFpCache.evidence[0].passed, true);
      fs.writeFileSync(path.join(ws, "ui_vi.tsx"), `${origContent}\n// edited`, "utf8");
      await sched.runAcceptanceChecks(stFpCache);
      assert.equal(stFpCache.evidence[0].passed, false);

      // 6) In Turbo mode, blocking findings from spec-skeptic-r2 trigger one final delta-patch spec-r3 (skipping spec-skeptic-r3)
      const turboCalls = [];
      const schedSpecTurbo = new DagScheduler({
        workspaceRoot: ws,
        callbacks: {
          isTurboMode: () => true,
        },
      });
      const makeValidSpec = (version) => ({
        runId: "run-spec-r3",
        version,
        originalRequest: "spec r3 test",
        interpretation: "spec r3 test",
        goals: ["g"],
        nonGoals: [],
        assumptions: [],
        requirements: [
          {
            id: "R1",
            text: "r1",
            priority: "must",
            changeLocations: [{ path: "ui_vi.tsx", kind: "modify" }],
            acceptance: [
              { id: "R1-A1", how: "command", check: "Test-Path -LiteralPath 'ui_vi.tsx'", expect: "exists" },
            ],
          },
        ],
        constraints: [],
        sharedFiles: [],
        openQuestions: [],
        complexity: { tier: "medium", score: 5, reason: "multi-file", skipSpecReview: false, skipPlanner: false, skipFinalAcceptor: false },
      });
      schedSpecTurbo.runner.run = async (opts) => {
        turboCalls.push(opts.taskId);
        if (String(opts.taskId).startsWith("spec-r")) {
          const roundNum = Number(String(opts.taskId).replace("spec-r", ""));
          return {
            exitCode: 0,
            timedOut: false,
            quotaExceeded: false,
            conversationId: `conv-spec-${roundNum}`,
            usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
            structuredOutput: makeValidSpec(roundNum),
          };
        }
        return {
          exitCode: 0,
          timedOut: false,
          quotaExceeded: false,
          conversationId: "conv-skeptic",
          usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
          structuredOutput: {
            findings: [
              {
                id: "F1",
                lens: "spec",
                severity: "major",
                file: "ui_vi.tsx",
                evidence: "ui_vi.tsx:1 missing test",
                message: "Fix AC",
                fix: "Update AC",
              },
            ],
          },
        };
      };
      const stSpecR3 = makeBaseRunState(ws, "run-spec-r3");
      stSpecR3.stage = "G1_SPEC";
      fs.mkdirSync(schedSpecTurbo.getRunDir(stSpecR3.runId), { recursive: true });
      const specOk = await schedSpecTurbo.runSpecStage(stSpecR3, "worker-m", "rev-m");
      assert.equal(specOk, true);
      assert.deepEqual(turboCalls, ["spec-r1", "spec-skeptic-r1", "spec-r2", "spec-skeptic-r2", "spec-r3"]);
      assert.equal(stSpecR3.spec.version, 3);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("preserves cwd across cd, Set-Location, Push-Location, and Pop-Location in runShellCheck", async () => {
    const { runShellCheck } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-shell-cwd-"));
    const subDir = path.join(root, "CPacker");
    fs.mkdirSync(subDir, { recursive: true });
    try {
      const cdRes = await runShellCheck(
        `cd CPacker; node -e "console.log('CWD=' + process.cwd())"`,
        root,
        15000
      );
      assert.equal(cdRes.exitCode, 0, cdRes.output);
      assert.match(cdRes.output.toLowerCase(), new RegExp(subDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").toLowerCase()));

      const setLocRes = await runShellCheck(
        `Set-Location -LiteralPath 'CPacker'; node -e "console.log('CWD=' + process.cwd())"`,
        root,
        15000
      );
      assert.equal(setLocRes.exitCode, 0, setLocRes.output);
      assert.match(setLocRes.output.toLowerCase(), new RegExp(subDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").toLowerCase()));

      const pushPopRes = await runShellCheck(
        `Push-Location CPacker; node -e "console.log('IN=' + process.cwd())"; Pop-Location; node -e "console.log('OUT=' + process.cwd())"`,
        root,
        15000
      );
      assert.equal(pushPopRes.exitCode, 0, pushPopRes.output);
      const lines = pushPopRes.output.split(/\r?\n/);
      const inLine = lines.find((l) => l.includes("IN=")) || "";
      const outLine = lines.find((l) => l.includes("OUT=")) || "";
      assert.ok(inLine.toLowerCase().includes("cpacker"), pushPopRes.output);
      assert.ok(!outLine.toLowerCase().includes("cpacker"), pushPopRes.output);

      const badDirRes = await runShellCheck(`cd nonexistent_dir_xyz; echo ok`, root, 15000);
      assert.notEqual(badDirRes.exitCode, 0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("builds and persists final RunFinalReport and report.md for completed and failed runs", async () => {
    const {
      DagScheduler,
      buildRunFinalReport,
      formatRunReportMarkdown,
    } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-final-report-"));
    try {
      const sched = new DagScheduler({
        workspaceRoot: ws,
        callbacks: {
          getLocale: () => "vi",
          getReplyLanguageSettings: () => ({ mode: "vi", custom: "" }),
        },
      });
      assert.match(sched.languageRuleBlock(), /tiếng Việt có dấu Unicode đầy đủ/);
      const stOk = makeBaseRunState(ws, "run-rep-ok");
      stOk.stage = "COMPLETED";
      stOk.originalRequest = "Toi uu 3D viewer";
      stOk.triage = {
        category: "feature_multi_file",
        strategy: "standard_flow",
        tier: "medium",
        shouldModifySourceCode: true,
        confidence: 0.9,
        source: "ai",
        riskSignals: [],
        reason: "Cham nhieu file renderer",
      };
      stOk.spec = {
        runId: stOk.runId,
        version: 1,
        originalRequest: stOk.originalRequest,
        interpretation: "Chuyen box meshes sang InstancedMesh va toi uu shadow",
        goals: ["Giam draw calls"],
        nonGoals: [],
        assumptions: [],
        requirements: [],
        constraints: [],
        sharedFiles: [],
        openQuestions: [],
      };
      const aiDocRel = "AI/RESEARCH_PALLET.md";
      fs.mkdirSync(path.join(ws, "AI"), { recursive: true });
      fs.writeFileSync(path.join(ws, aiDocRel), "# Kết quả phân tích\n\n- Nguyên nhân chính do `Fragile=true`.\n", "utf8");
      stOk.touchedFiles = ["CPacker/app/components/load_viewer_3d.tsx", aiDocRel];
      stOk.acceptanceSummary = "Tat ca tieu chi hieu nang da dat";
      stOk.acceptanceIntentCheck = "Dung yeu cau toi uu lag";
      stOk.tasks = [
        {
          task: {
            id: "T1",
            title: "Convert to InstancedMesh",
            role: "worker",
            requirementIds: ["R1"],
            dependsOn: [],
            ownedPaths: ["CPacker/app/components/load_viewer_3d.tsx"],
            forbiddenPaths: [],
            brief: "b",
          },
          waveIndex: 0,
          status: "completed",
          attempts: 1,
          summary: "Da thay 500 Mesh bang InstancedMesh",
          risks: ["Can theo doi bo nho GPU tren mobile"],
          changedFiles: ["CPacker/app/components/load_viewer_3d.tsx"],
          tokensUsed: 1200,
        },
      ];
      stOk.evidence = [
        { acId: "AC-1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
      ];

      const repOk = buildRunFinalReport(stOk, "vi");
      assert.equal(repOk.outcome, "completed");
      assert.equal(repOk.changedFiles.length, 2);
      assert.equal(repOk.verification.passed, 1);
      assert.equal(repOk.workDone[0].summary, "Da thay 500 Mesh bang InstancedMesh");
      assert.ok(repOk.rootCauseOrAnalysis.includes("InstancedMesh"));
      assert.ok(repOk.triageLabel && !repOk.triageLabel.includes("standard_flow"));
      assert.match(repOk.executiveSummary || "", /Tat ca tieu chi hieu nang da dat/);
      assert.deepEqual(repOk.scopeGoals, ["Giam draw calls"]);
      assert.ok(repOk.issuesAndNotes.some((n) => n.includes("GPU")));
      assert.equal(repOk.markdownPath, undefined);

      const mdOk = formatRunReportMarkdown(stOk, repOk, "vi");
      assert.match(mdOk, /Báo cáo tổng hợp kết quả/);
      assert.match(mdOk, /Da thay 500 Mesh bang InstancedMesh/);
      assert.match(mdOk, /Tat ca tieu chi hieu nang da dat/);

      sched.persistFinalReport(stOk);
      const savedMdPath = path.join(sched.getRunDir(stOk.runId), "report.md");
      assert.equal(fs.existsSync(savedMdPath), true);
      assert.ok(stOk.finalReport);
      assert.equal(stOk.finalReport.markdownPath, "report.md");
      assert.equal(stOk.finalReport.deliverableExcerpt?.file, aiDocRel);
      assert.match(stOk.finalReport.deliverableExcerpt?.preview || "", /Fragile=true/);
      assert.match(fs.readFileSync(savedMdPath, "utf8"), /CPacker\/app\/components\/load_viewer_3d\.tsx/);
      sched.reconcileStateForContinue(stOk);
      assert.equal(stOk.finalReport, undefined);

      // Failed run captures root cause in headline and executiveSummary
      const stFail = makeBaseRunState(ws, "run-rep-fail");
      stFail.stage = "FAILED";
      stFail.lastError = "T1: ENOENT package.json";
      const repFail = buildRunFinalReport(stFail, "vi");
      assert.equal(repFail.outcome, "failed");
      assert.match(repFail.headline, /ENOENT/);
      assert.match(repFail.executiveSummary || "", /ENOENT/);

      // Single-file debug.md export captures metadata, failed AC cmd, escalations, ledger, and excludes base64 images
      const { buildDebugLogMarkdown } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
      stFail.attachments = [
        {
          kind: "image",
          name: "shot.png",
          path: ".agy-run/run-rep-fail/attachments/01-shot.png",
          previewDataUrl: "data:image/png;base64,SUPER_SECRET_BASE64_BLOB",
        },
      ];
      stFail.spec = {
        ...stOk.spec,
        runId: stFail.runId,
        requirements: [
          {
            id: "R1",
            text: "Build passes",
            priority: "must",
            changeLocations: [{ path: "a.ts", kind: "modify" }],
            acceptance: [{ id: "AC-FAIL", how: "command", check: "npm run build", expect: "exit 0" }],
          },
        ],
      };
      stFail.evidence = [
        { acId: "AC-FAIL", requirementId: "R1", how: "command", passed: false, exitCode: 1, outputSummary: "BUILD_ERR_TOKEN", checkedAt: "" },
      ];
      stFail.agents = [
        {
          id: "T1",
          role: "worker",
          title: "Fix",
          waveIndex: 0,
          status: "failed",
          dependsOn: [],
          ownedPaths: ["a.ts"],
          tokens: 555,
          tools: [{ key: "k1", name: "run_command", target: "npm run build", status: "error" }],
          errorDetails: ["ENOENT package.json"],
          errorCount: 1,
        },
      ];
      stFail.escalations = [
        {
          id: "esc-1",
          runId: stFail.runId,
          taskId: "T1",
          kind: "rule_violation",
          title: "Blocked",
          message: "Missing file",
          options: ["Resume"],
          createdAt: new Date().toISOString(),
        },
      ];
      const failDir = sched.getRunDir(stFail.runId);
      fs.mkdirSync(failDir, { recursive: true });
      fs.writeFileSync(path.join(failDir, "ledger.md"), "- [2026-12-31] LEDGER_SAMPLE_LINE\n", "utf8");
      fs.writeFileSync(sched.getStatePath(stFail.runId), JSON.stringify(stFail, null, 2), "utf8");

      const exportedPath = sched.exportDebugLog(stFail.runId);
      assert.ok(exportedPath && fs.existsSync(exportedPath));
      const debugText = fs.readFileSync(exportedPath, "utf8");
      assert.match(debugText, /## 1\. Environment & Run Metadata/);
      assert.match(debugText, /\| T1 \| worker \| failed \|/);
      assert.match(debugText, /npm run build/);
      assert.match(debugText, /BUILD_ERR_TOKEN/);
      assert.match(debugText, /esc-1/);
      assert.match(debugText, /LEDGER_SAMPLE_LINE/);
      assert.doesNotMatch(debugText, /SUPER_SECRET_BASE64_BLOB/);

      const directMd = buildDebugLogMarkdown(stFail, { extensionVersion: "0.1.1", ledgerText: "L1" });
      assert.match(directMd, /extensionVersion: `0\.1\.1`/);
      assert.doesNotMatch(directMd, /SUPER_SECRET_BASE64_BLOB/);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("extends inactivity watchdog while run_command is active and names active tool on timeout", async () => {
    const {
      computeEffectiveInactivityTimeoutMs,
      formatWatchdogTimeoutMessage,
    } = await loadBundledModule("src/orchestrator/workerRunner.ts");

    const baseMs = 180_000;
    const activeToolMs = 600_000;
    assert.equal(computeEffectiveInactivityTimeoutMs(baseMs, activeToolMs, new Map()), baseMs);

    const readMap = new Map([["1", { name: "read_file", label: "a.ts" }]]);
    assert.equal(computeEffectiveInactivityTimeoutMs(baseMs, activeToolMs, readMap), baseMs);

    const cmdMap = new Map([
      ["2", { name: "run_command", label: "dotnet run -- selftest" }],
    ]);
    assert.equal(computeEffectiveInactivityTimeoutMs(baseMs, activeToolMs, cmdMap), activeToolMs);
    // Never shrinks below base inactivityMs even if activeToolMs is smaller
    assert.equal(computeEffectiveInactivityTimeoutMs(baseMs, 60_000, cmdMap), baseMs);

    assert.equal(
      formatWatchdogTimeoutMessage("task-1", "inactivity", 180, new Map()),
      "Worker 'task-1' exceeded inactivity watchdog (180s)."
    );
    assert.equal(
      formatWatchdogTimeoutMessage("task-1", "inactivity", 600, cmdMap),
      "Worker 'task-1' exceeded inactivity watchdog (600s) while running run_command: dotnet run -- selftest."
    );
    assert.equal(
      formatWatchdogTimeoutMessage("task-1", "max_runtime", 900, readMap),
      "Worker 'task-1' exceeded max runtime (900s) while running read_file: a.ts."
    );
  });

  it("clears stale node errors on requeue and preserves tool error suffix in activityLog", async () => {
    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-requeue-err-"));
    try {
      const sched = new DagScheduler({ workspaceRoot: ws });
      const st = makeBaseRunState(ws, "run-requeue-err");
      st.stage = "FAILED";
      st.tasks = [
        {
          task: {
            id: "task-1",
            title: "Fix",
            role: "worker",
            requirementIds: ["R1"],
            dependsOn: [],
            ownedPaths: ["a.cs"],
            forbiddenPaths: [],
            brief: "fix",
          },
          waveIndex: 0,
          status: "failed",
          attempts: 2,
          lastError: "exceeded inactivity watchdog (180s)",
          changedFiles: [],
          tokensUsed: 100,
        },
      ];
      st.agents = [
        {
          id: "task-1",
          role: "worker",
          title: "Fix",
          waveIndex: 0,
          status: "failed",
          dependsOn: [],
          ownedPaths: ["a.cs"],
          tokens: 100,
          tools: [],
          errorCount: 2,
          errorDetails: ["exceeded inactivity watchdog (180s)"],
        },
      ];
      st.activityLog = [
        { ts: "2026-12-31T09:00:00Z", taskId: "task-1", kind: "error", status: "error", summary: "old error" },
        { ts: "2026-12-31T09:01:00Z", taskId: "task-2", kind: "tool", status: "done", summary: "keep other task" },
      ];

      // Preserve errorMessage suffix when summary is >160 chars
      const handler = sched.createWorkerEventHandler(st, "task-1");
      handler({
        event: "step_update",
        step_update: {
          step_index: 99,
          step_type: "tool",
          tool_name: "run_command",
          state: "ERROR",
          tool_info: {
            parameters: { CommandLine: "Select-String " + "x".repeat(160) },
            error: { message: "invalid arguments: missing property WaitMsBeforeAsync" },
          },
        },
      });
      const errLog = st.activityLog.find((e) => e.taskId === "task-1" && e.summary.includes("Select-String"));
      assert.ok(errLog && errLog.summary.includes("(invalid arguments: missing property WaitMsBeforeAsync)"));

      // Requeue clears prior errorDetails/errorCount and task-1 error entries in activityLog
      sched.reconcileStateForContinue(st);
      assert.equal(st.agents[0].errorDetails, undefined);
      assert.equal(st.agents[0].errorCount, undefined);
      assert.equal(st.activityLog.some((e) => e.taskId === "task-1" && e.kind === "error"), false);
      assert.equal(st.activityLog.some((e) => e.taskId === "task-2"), true);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
