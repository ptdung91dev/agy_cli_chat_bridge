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

describe("DagScheduler core: lifecycle, rollback, shell & policy guards", () => {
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
});
