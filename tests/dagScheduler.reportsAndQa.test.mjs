import assert from "node:assert/strict";
import crypto from "node:crypto";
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

describe("DagScheduler reports, watchdog, requeue & QA tester", () => {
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

  it("runs independent qa-tester sub-agent only for code changes and records qaReport in state and debug.md", async () => {
    const {
      DagScheduler,
      shouldRunQaTester,
      buildDebugLogMarkdown,
    } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-qa-tester-"));
    try {
      const makeSpec = (runId) => ({
        runId,
        version: 1,
        originalRequest: "Fix crash on empty input",
        interpretation: "Add guard",
        goals: ["Prevent crash on empty input"],
        nonGoals: [],
        assumptions: [],
        requirements: [
          {
            id: "R1",
            text: "Handle empty input safely",
            priority: "must",
            changeLocations: [{ path: "src/app.ts", kind: "modify" }],
            acceptance: [{ id: "AC1", how: "command", check: "npm test", expect: "exit 0" }],
          },
        ],
        constraints: [],
        sharedFiles: [],
        openQuestions: [],
      });

      const base = makeBaseRunState(ws, "run-qa-check");
      base.spec = makeSpec(base.runId);
      // Empty touchedFiles -> skip
      assert.equal(shouldRunQaTester(base), false);

      // Docs-only -> skip
      base.touchedFiles = ["README.md", "AI/RESEARCH.txt"];
      assert.equal(shouldRunQaTester(base), false);

      // Read-only audit triage -> skip
      base.touchedFiles = ["src/app.ts"];
      base.triage = {
        category: "qa_or_audit",
        strategy: "light_flow",
        tier: "small",
        shouldModifySourceCode: false,
        riskSignals: [],
        reason: "read-only",
        source: "ai",
      };
      assert.equal(shouldRunQaTester(base), false);

      // docs_or_config / direct_execute -> skip
      base.triage = { ...base.triage, category: "docs_or_config", shouldModifySourceCode: true, strategy: "standard_flow" };
      assert.equal(shouldRunQaTester(base), false);
      base.triage = { ...base.triage, category: "micro_fix", strategy: "direct_execute" };
      assert.equal(shouldRunQaTester(base), false);

      // Normal code change -> run QA tester
      base.triage = { ...base.triage, category: "single_feature", strategy: "standard_flow", tier: "medium" };
      assert.equal(shouldRunQaTester(base), true);

      const sched = new DagScheduler({
        workspaceRoot: ws,
        callbacks: { getLocale: () => "vi" },
      });
      let calledOpts = null;
      sched.runner.run = async (opts) => {
        calledOpts = opts;
        if (typeof opts.onEvent === "function") {
          opts.onEvent({
            event: "step_update",
            step_update: {
              step_index: 1,
              step_type: "tool",
              tool_name: "run_command",
              state: "DONE",
              tool_info: { parameters: { CommandLine: "node -e 'process.exit(0)'" } },
            },
          });
        }
        return {
          report: null,
          structuredOutput: {
            verdict: "FAIL",
            summary: "Phát hiện lỗi biên khi chuỗi chỉ có khoảng trắng",
            testsRun: [
              { name: "empty string", command: "node -e ...", passed: true, details: "ok" },
              { name: "whitespace string", command: "node -e ...", passed: false, details: "threw TypeError" },
            ],
            defects: [
              {
                id: "QA-1",
                severity: "major",
                area: "src/app.ts",
                reproSteps: "Pass '   '",
                expected: "Returns empty result",
                actual: "Throws TypeError",
                suggestedFix: "Trim before parsing",
              },
            ],
            edgeCasesChecked: ["empty string", "whitespace string"],
          },
          rawResponse: "",
          exitCode: 0,
          quotaExceeded: false,
          timedOut: false,
          usage: { inputTokens: 10, outputTokens: 20, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 30 },
        };
      };

      const ok = await sched.runQaTesterStage(base, "worker-model");
      assert.equal(ok, true);
      assert.equal(calledOpts?.taskId, "qa-tester");
      assert.ok(base.qaReport);
      assert.equal(base.qaReport.verdict, "FAIL");
      assert.equal(base.qaReport.testsRun.length, 2);
      assert.equal(base.qaReport.defects.length, 1);

      const qaNode = base.agents?.find((a) => a.id === "qa-tester");
      assert.ok(qaNode);
      assert.equal(qaNode.role, "tester");
      assert.equal(qaNode.waveIndex, 85);
      assert.equal(qaNode.status, "completed");
      assert.equal(qaNode.errorCount, 1);
      assert.match(qaNode.errorDetails?.[0] || "", /\[major\] src\/app\.ts: Throws TypeError/);

      const dbg = buildDebugLogMarkdown(base);
      assert.match(dbg, /### QA Tester \(FAIL · 1\/2 tests\)/);
      assert.match(dbg, /QA-1 \(src\/app\.ts\): Throws TypeError/);
      assert.match(sched.formatQaReportSummaryForPrompt(base.qaReport), /\[QA major\] QA-1/);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("enforces QA v2 hard gate, dismissedQaDefects rules, anti-hallucination guard, delta warm re-test, tier strategy, qaScenarios compat, and qa-report.md", async () => {
    const {
      DagScheduler,
      resolveQaStrategy,
      formatQaReportMarkdown,
      buildDebugLogMarkdown,
      buildRunFinalReport,
    } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    const { validateSpec } = await loadBundledModule("src/orchestrator/specValidator.ts");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-qa-v2-"));
    try {
      const targetRel = "src/app.ts";
      fs.mkdirSync(path.join(ws, "src"), { recursive: true });
      fs.writeFileSync(path.join(ws, targetRel), "export function parse(s: string) { return s.trim(); }\n", "utf8");

      const makeSpec = (runId, withScenarios = false) => ({
        runId,
        version: 1,
        originalRequest: "Fix crash on empty input",
        interpretation: "Add guard",
        goals: ["Prevent crash"],
        nonGoals: [],
        assumptions: [],
        requirements: [
          {
            id: "R1",
            text: "Handle empty input safely",
            priority: "must",
            changeLocations: [{ path: targetRel, kind: "modify" }],
            acceptance: [{ id: "AC1", how: "command", check: "Test-Path -LiteralPath 'src/app.ts'", expect: "exists" }],
          },
        ],
        constraints: [],
        sharedFiles: [],
        openQuestions: [],
        ...(withScenarios ? { qaScenarios: ["empty string returns empty", "whitespace returns empty"] } : {}),
      });

      // P1: validateSpec backward compatibility (without & with qaScenarios)
      const oldSpecIssues = validateSpec(makeSpec("run-old-spec", false), ws);
      assert.deepEqual(oldSpecIssues, []);
      const newSpecIssues = validateSpec(makeSpec("run-new-spec", true), ws);
      assert.deepEqual(newSpecIssues, []);

      // P2: resolveQaStrategy table
      const stratBase = makeBaseRunState(ws, "run-strat");
      stratBase.spec = makeSpec(stratBase.runId, true);
      stratBase.touchedFiles = [];
      assert.deepEqual(resolveQaStrategy(stratBase).mode, "skip");

      stratBase.touchedFiles = [targetRel];
      stratBase.flowTier = "small";
      assert.deepEqual(resolveQaStrategy(stratBase), {
        mode: "smoke",
        maxQaRounds: 1,
        preferReviewerModel: false,
        maxWallTimeMs: 5 * 60 * 1000,
      });

      stratBase.flowTier = "medium";
      assert.deepEqual(resolveQaStrategy(stratBase), {
        mode: "standard",
        maxQaRounds: 2,
        preferReviewerModel: true,
        maxWallTimeMs: 15 * 60 * 1000,
      });

      stratBase.flowTier = "large";
      assert.deepEqual(resolveQaStrategy(stratBase), {
        mode: "full",
        maxQaRounds: 3,
        preferReviewerModel: true,
        maxWallTimeMs: 15 * 60 * 1000,
      });

      stratBase.flowTier = "small";
      stratBase.triage = {
        category: "single_feature",
        strategy: "standard_flow",
        tier: "medium",
        shouldModifySourceCode: true,
        riskSignals: [],
        reason: "escalated",
        source: "ai",
        autoEscalated: true,
      };
      assert.equal(resolveQaStrategy(stratBase).mode, "full");
      assert.equal(resolveQaStrategy(stratBase).maxQaRounds, 3);

      // Anti-hallucination guard: >20 run_command calls counted accurately despite 20-item tools cap
      const sched = new DagScheduler({
        workspaceRoot: ws,
        callbacks: { getLocale: () => "vi" },
      });
      const stCount = makeBaseRunState(ws, "run-qa-cmd-count");
      stCount.agents = [
        {
          id: "qa-tester",
          role: "tester",
          title: "QA",
          waveIndex: 85,
          status: "running",
          dependsOn: [],
          ownedPaths: ["read-only"],
          tokens: 0,
          tools: [],
        },
      ];
      const countHandler = sched.createWorkerEventHandler(stCount, "qa-tester");
      for (let i = 1; i <= 25; i++) {
        countHandler({
          event: "step_update",
          step_update: {
            step_index: i,
            step_type: "tool",
            tool_name: "run_command",
            state: "DONE",
            tool_info: { parameters: { CommandLine: `echo ${i}` } },
          },
        });
      }
      assert.equal(stCount.agents[0].tools.length, 20);
      assert.equal(stCount.agents[0].executedCommandCount, 25);

      // Anti-hallucination guard: testsRun with command + executedCommandCount===0 sets unverifiedExecution=true
      const stHalluc = makeBaseRunState(ws, "run-qa-halluc");
      fs.mkdirSync(sched.getRunDir(stHalluc.runId), { recursive: true });
      stHalluc.spec = makeSpec(stHalluc.runId, true);
      stHalluc.touchedFiles = [targetRel];
      stHalluc.flowTier = "medium";
      let usedModel = "";
      sched.runner.run = async (opts) => {
        usedModel = opts.model;
        return {
          report: null,
          structuredOutput: {
            verdict: "PASS",
            summary: "Claimed pass without running commands",
            testsRun: [{ name: "unit", command: "npm test", passed: true, details: "ok" }],
            defects: [],
            edgeCasesChecked: ["empty"],
          },
          rawResponse: "",
          exitCode: 0,
          quotaExceeded: false,
          timedOut: false,
          usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
        };
      };
      await sched.runQaTesterStage(stHalluc, "worker-model", "reviewer-model");
      assert.equal(usedModel, "reviewer-model");
      assert.equal(stHalluc.qaReport.unverifiedExecution, true);
      assert.equal(stHalluc.qaReport.markdownPath, "qa-report.md");
      const qaMdPath = path.join(sched.getRunDir(stHalluc.runId), "qa-report.md");
      assert.equal(fs.existsSync(qaMdPath), true);
      const qaMdText = fs.readFileSync(qaMdPath, "utf8");
      assert.match(qaMdText, /unverifiedExecution/);
      assert.doesNotMatch(qaMdText, /[—―–]/);
      const dbgHalluc = buildDebugLogMarkdown(stHalluc);
      assert.match(dbgHalluc, /unverifiedExecution/);
      const finalRepHalluc = buildRunFinalReport(stHalluc, "vi");
      assert.ok(finalRepHalluc.issuesAndNotes.some((n) => n.includes("Chưa xác thực thực thi")));

      // P0 Hard Gate + dismissedQaDefects:
      // (a) major defect NOT dismissed -> does NOT converge, injected into fix-r1 brief
      // (b) fix-r1 modifies file -> marks qaReport.stale=true (NOT undefined) and triggers delta re-test qa-tester-r2 with waveIndex 101.5 & resumeConversationId
      const stGate = makeBaseRunState(ws, "run-qa-gate");
      fs.mkdirSync(sched.getRunDir(stGate.runId), { recursive: true });
      stGate.stage = "G7_REVIEW";
      stGate.flowTier = "large";
      stGate.reviewRound = 0;
      stGate.maxReviewRounds = 2;
      stGate.touchedFiles = [targetRel];
      stGate.spec = makeSpec(stGate.runId, true);
      stGate.evidence = [
        { acId: "AC1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
      ];
      stGate.qaConversationId = "conv-qa-1";
      stGate.qaRoundsCompleted = 1;
      stGate.qaReport = {
        verdict: "FAIL",
        summary: "Found major bug",
        testsRun: [{ name: "trim", command: "node -e ...", passed: false, details: "failed" }],
        defects: [
          {
            id: "QA-1",
            severity: "major",
            area: targetRel,
            reproSteps: "Pass '   '",
            expected: "empty",
            actual: "throws",
          },
        ],
        edgeCasesChecked: ["whitespace"],
        executedAt: new Date().toISOString(),
        round: 1,
      };
      const calls = [];
      let fixBrief = "";
      let retestResumeId = "";
      sched.runner.run = async (opts) => {
        calls.push(opts.taskId);
        if (opts.taskId === "review-r1") {
          return {
            exitCode: 0,
            timedOut: false,
            quotaExceeded: false,
            usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
            structuredOutput: { findings: [] },
          };
        }
        if (opts.taskId === "fix-r1") {
          fixBrief = opts.prompt;
          fs.writeFileSync(path.join(ws, targetRel), "export function parse(s: string) { return (s || '').trim(); }\n", "utf8");
          return {
            exitCode: 0,
            timedOut: false,
            quotaExceeded: false,
            usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
            report: {
              status: "DONE",
              summary: "Fixed trim",
              changedFiles: [targetRel],
              checksRun: [],
              risks: [],
            },
          };
        }
        if (opts.taskId === "qa-tester-r2") {
          retestResumeId = opts.resumeConversationId || "";
          return {
            exitCode: 0,
            timedOut: false,
            quotaExceeded: false,
            conversationId: "conv-qa-1",
            usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
            structuredOutput: {
              verdict: "PASS",
              summary: "Re-test passed",
              testsRun: [{ name: "trim", passed: true, details: "ok" }],
              defects: [],
              edgeCasesChecked: ["whitespace"],
            },
          };
        }
        return {
          exitCode: 0,
          timedOut: false,
          quotaExceeded: false,
          usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
          structuredOutput: { findings: [] },
        };
      };
      const gateOk = await sched.runReviewStage(stGate, "worker-model", "reviewer-model");
      assert.equal(gateOk, true);
      assert.deepEqual(calls, ["review-r1", "fix-r1", "qa-tester-r2", "review-r2"]);
      assert.match(fixBrief, /\[QA major\] QA-1/);
      assert.equal(retestResumeId, "conv-qa-1");
      const retestNode = stGate.agents.find((a) => a.id === "qa-tester-r2");
      assert.ok(retestNode);
      assert.equal(retestNode.waveIndex, 101.5);
      assert.equal(stGate.qaReport.verdict, "PASS");
      assert.equal(stGate.qaReport.stale, false);
      assert.equal(stGate.qaReportHistory?.length, 1);

      // (c) dismissedQaDefects: valid existing workspace file dismisses 'major' and converges;
      //     missing file is ignored; 'blocker' CANNOT be dismissed by Reviewer
      const stDismissMajor = makeBaseRunState(ws, "run-qa-dismiss-major");
      fs.mkdirSync(sched.getRunDir(stDismissMajor.runId), { recursive: true });
      stDismissMajor.stage = "G7_REVIEW";
      stDismissMajor.reviewRound = 0;
      stDismissMajor.maxReviewRounds = 1;
      stDismissMajor.touchedFiles = [targetRel];
      stDismissMajor.spec = makeSpec(stDismissMajor.runId, true);
      stDismissMajor.evidence = [
        { acId: "AC1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
      ];
      stDismissMajor.qaReport = {
        verdict: "FAIL",
        summary: "False positive major",
        testsRun: [],
        defects: [{ id: "QA-M1", severity: "major", area: targetRel, reproSteps: "r", expected: "e", actual: "a" }],
        edgeCasesChecked: [],
        executedAt: new Date().toISOString(),
      };
      sched.runner.run = async () => ({
        exitCode: 0,
        timedOut: false,
        quotaExceeded: false,
        usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
        structuredOutput: {
          findings: [],
          dismissedQaDefects: [{ id: "QA-M1", evidence: `Verified guard directly in ${targetRel}:1` }],
        },
      });
      assert.equal(await sched.runReviewStage(stDismissMajor, "w", "r"), true);
      assert.deepEqual(stDismissMajor.qaReport.dismissedDefectIds, ["QA-M1"]);

      // Bracketed route segment (e.g. Next.js app/[id]/page.tsx) is recognized as valid workspace evidence
      const { verifyDismissedQaDefectEvidence } = await loadBundledModule(
        "src/orchestrator/scheduler/verifyAndReviewStages.ts"
      );
      const bracketDir = path.join(ws, "app", "[id]");
      fs.mkdirSync(bracketDir, { recursive: true });
      fs.writeFileSync(path.join(bracketDir, "page.tsx"), "export default function Page() { return null; }\n", "utf8");
      assert.equal(verifyDismissedQaDefectEvidence("Verified in app/[id]/page.tsx:1", ws), true);
      assert.equal(verifyDismissedQaDefectEvidence("Missing in app/[id]/nope.tsx:1", ws), false);

      // Invalid evidence (non-existent file) does NOT dismiss major
      const stDismissBad = makeBaseRunState(ws, "run-qa-dismiss-bad");
      fs.mkdirSync(sched.getRunDir(stDismissBad.runId), { recursive: true });
      stDismissBad.stage = "G7_REVIEW";
      stDismissBad.reviewRound = 0;
      stDismissBad.maxReviewRounds = 1;
      stDismissBad.touchedFiles = [targetRel];
      stDismissBad.spec = makeSpec(stDismissBad.runId, true);
      stDismissBad.evidence = [
        { acId: "AC1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
      ];
      stDismissBad.qaReport = {
        verdict: "FAIL",
        summary: "Real major",
        testsRun: [],
        defects: [{ id: "QA-M2", severity: "major", area: targetRel, reproSteps: "r", expected: "e", actual: "a" }],
        edgeCasesChecked: [],
        executedAt: new Date().toISOString(),
      };
      sched.runner.run = async () => ({
        exitCode: 0,
        timedOut: false,
        quotaExceeded: false,
        usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
        structuredOutput: {
          findings: [],
          dismissedQaDefects: [{ id: "QA-M2", evidence: "See src/does_not_exist.ts:12" }],
        },
      });
      assert.equal(await sched.runReviewStage(stDismissBad, "w", "r"), false);
      assert.equal(stDismissBad.qaReport.dismissedDefectIds, undefined);

      // Blocker CANNOT be dismissed even with valid existing file evidence
      const stDismissBlocker = makeBaseRunState(ws, "run-qa-dismiss-blocker");
      fs.mkdirSync(sched.getRunDir(stDismissBlocker.runId), { recursive: true });
      stDismissBlocker.stage = "G7_REVIEW";
      stDismissBlocker.reviewRound = 0;
      stDismissBlocker.maxReviewRounds = 1;
      stDismissBlocker.touchedFiles = [targetRel];
      stDismissBlocker.spec = makeSpec(stDismissBlocker.runId, true);
      stDismissBlocker.evidence = [
        { acId: "AC1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
      ];
      stDismissBlocker.qaReport = {
        verdict: "FAIL",
        summary: "Blocker",
        testsRun: [],
        defects: [{ id: "QA-B1", severity: "blocker", area: targetRel, reproSteps: "r", expected: "e", actual: "crash" }],
        edgeCasesChecked: [],
        executedAt: new Date().toISOString(),
      };
      sched.runner.run = async () => ({
        exitCode: 0,
        timedOut: false,
        quotaExceeded: false,
        usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
        structuredOutput: {
          findings: [],
          dismissedQaDefects: [{ id: "QA-B1", evidence: `Checked ${targetRel}:1` }],
        },
      });
      assert.equal(await sched.runReviewStage(stDismissBlocker, "w", "r"), false);
      assert.equal(stDismissBlocker.qaReport.dismissedDefectIds, undefined);

      // Medium-tier blocker defect: fix-r1 triggers qa-tester-r2 and converges (no deadlock)
      const stMedBlocker = makeBaseRunState(ws, "run-qa-med-blocker");
      fs.mkdirSync(sched.getRunDir(stMedBlocker.runId), { recursive: true });
      stMedBlocker.stage = "G7_REVIEW";
      stMedBlocker.flowTier = "medium";
      stMedBlocker.reviewRound = 0;
      stMedBlocker.maxReviewRounds = 2;
      stMedBlocker.touchedFiles = [targetRel];
      stMedBlocker.spec = makeSpec(stMedBlocker.runId, true);
      stMedBlocker.evidence = [
        { acId: "AC1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
      ];
      stMedBlocker.qaRoundsCompleted = 1;
      stMedBlocker.qaReport = {
        verdict: "FAIL",
        summary: "Blocker crash",
        testsRun: [{ name: "crash", command: "node -e ...", passed: false, details: "boom" }],
        defects: [{ id: "QA-B2", severity: "blocker", area: targetRel, reproSteps: "r", expected: "ok", actual: "crash" }],
        edgeCasesChecked: ["null"],
        executedAt: new Date().toISOString(),
        round: 1,
      };
      const medCalls = [];
      sched.runner.run = async (opts) => {
        medCalls.push(opts.taskId);
        if (opts.taskId === "fix-r1") {
          fs.writeFileSync(path.join(ws, targetRel), "export function parse(s: string) { return String(s || '').trim(); }\n", "utf8");
          return {
            exitCode: 0,
            timedOut: false,
            quotaExceeded: false,
            usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
            report: { status: "DONE", summary: "fixed blocker", changedFiles: [targetRel], checksRun: [], risks: [] },
          };
        }
        if (opts.taskId === "qa-tester-r2") {
          return {
            exitCode: 0,
            timedOut: false,
            quotaExceeded: false,
            usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
            structuredOutput: {
              verdict: "PASS",
              summary: "blocker fixed",
              testsRun: [{ name: "crash", passed: true, details: "ok" }],
              defects: [],
              edgeCasesChecked: ["null"],
            },
          };
        }
        return {
          exitCode: 0,
          timedOut: false,
          quotaExceeded: false,
          usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
          structuredOutput: { findings: [] },
        };
      };
      assert.equal(await sched.runReviewStage(stMedBlocker, "w", "r"), true);
      assert.deepEqual(medCalls, ["review-r1", "fix-r1", "qa-tester-r2", "review-r2"]);
      assert.equal(stMedBlocker.qaReport.verdict, "PASS");

      // reconcileStateForContinue resets qaRoundsCompleted to 0 and marks qaReport.stale=true
      stMedBlocker.stage = "FAILED";
      stMedBlocker.qaRoundsCompleted = 2;
      stMedBlocker.tasks = [
        {
          task: { id: "T-retry", title: "retry", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: [targetRel], forbiddenPaths: [], brief: "b" },
          waveIndex: 0,
          status: "failed",
          attempts: 1,
          changedFiles: [],
          tokensUsed: 10,
        },
      ];
      sched.reconcileStateForContinue(stMedBlocker);
      assert.equal(stMedBlocker.qaReport.stale, true);
      assert.equal(stMedBlocker.qaRoundsCompleted, 0);

      // Direct formatQaReportMarkdown check
      const md = formatQaReportMarkdown(stGate, {
        ...stGate.qaReport,
        stale: true,
        unverifiedExecution: true,
        testsRun: [{ name: "t1", command: "npm test", passed: true, details: "ok" }],
        edgeCasesChecked: ["null input"],
        defects: [{ id: "QA-9", severity: "minor", area: "ui", reproSteps: "open", expected: "a", actual: "b" }],
      }, "vi");
      assert.match(md, /Báo cáo Kiểm thử QA/);
      assert.match(md, /CHƯA RE-TEST/);
      assert.match(md, /unverifiedExecution/);
      assert.match(md, /null input/);
      assert.match(md, /QA-9/);
      assert.doesNotMatch(md, /[—―–]/);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("covers R1 hasUnresolvedQaFailure truth table, R2 stale/stagnation/G8 guards, R3 Continue node anti-collision, and R4 briefing/report sync", async () => {
    const {
      DagScheduler,
      buildDebugLogMarkdown,
      buildRunFinalReport,
      formatQaReportMarkdown,
      formatRunReportMarkdown,
    } = await loadBundledModule(
      "src/orchestrator/dagScheduler.ts"
    );
    const { hasUnresolvedQaFailure } = await loadBundledModule(
      "src/orchestrator/scheduler/verifyAndReviewStages.ts"
    );
    const { writeSharedBriefingFile, formatQaReportSummaryForPrompt } = await loadBundledModule(
      "src/orchestrator/scheduler/stagePrompts.ts"
    );

    // R1: Truth table for hasUnresolvedQaFailure
    // (a) !qaReport -> false
    assert.equal(hasUnresolvedQaFailure(undefined), false);
    assert.equal(hasUnresolvedQaFailure(null), false);

    // (b) unresolved blocker / major -> true
    assert.equal(
      hasUnresolvedQaFailure({
        verdict: "PASS",
        summary: "",
        testsRun: [{ name: "t", passed: true, details: "ok" }],
        defects: [{ id: "QA-B1", severity: "blocker", area: "a.ts", reproSteps: "r", expected: "e", actual: "a" }],
        edgeCasesChecked: [],
        executedAt: "",
      }),
      true
    );
    assert.equal(
      hasUnresolvedQaFailure({
        verdict: "PASS",
        summary: "",
        testsRun: [{ name: "t", passed: true, details: "ok" }],
        defects: [{ id: "QA-M1", severity: "major", area: "a.ts", reproSteps: "r", expected: "e", actual: "a" }],
        edgeCasesChecked: [],
        executedAt: "",
      }),
      true
    );
    assert.equal(
      hasUnresolvedQaFailure({
        verdict: "FAIL",
        summary: "",
        testsRun: [{ name: "t", passed: false, details: "bad" }],
        defects: [
          { id: "QA-M1", severity: "major", area: "a.ts", reproSteps: "r", expected: "e", actual: "a" },
          { id: "QA-M2", severity: "major", area: "a.ts", reproSteps: "r", expected: "e", actual: "b" },
        ],
        dismissedDefectIds: ["QA-M1"],
        edgeCasesChecked: [],
        executedAt: "",
      }),
      true
    );
    // Blocker stays blocking even if id is present in dismissedDefectIds
    assert.equal(
      hasUnresolvedQaFailure({
        verdict: "FAIL",
        summary: "",
        testsRun: [],
        defects: [{ id: "QA-B2", severity: "blocker", area: "a.ts", reproSteps: "r", expected: "e", actual: "crash" }],
        dismissedDefectIds: ["QA-B2"],
        edgeCasesChecked: [],
        executedAt: "",
      }),
      true
    );

    // (c) >=1 blocker/major and ALL are major dismissed -> false even with verdict=FAIL and testsRun passed=false
    assert.equal(
      hasUnresolvedQaFailure({
        verdict: "FAIL",
        summary: "false positive",
        testsRun: [{ name: "flaky", command: "npm test", passed: false, details: "false positive" }],
        defects: [{ id: "QA-M1", severity: "major", area: "a.ts", reproSteps: "r", expected: "e", actual: "a" }],
        dismissedDefectIds: ["QA-M1"],
        edgeCasesChecked: [],
        executedAt: "",
      }),
      false
    );

    // (d) no blocker/major (empty or minor only) -> true if verdict=FAIL or testsRun passed=false
    assert.equal(
      hasUnresolvedQaFailure({
        verdict: "FAIL",
        summary: "failed without defect list",
        testsRun: [],
        defects: [],
        edgeCasesChecked: [],
        executedAt: "",
      }),
      true
    );
    assert.equal(
      hasUnresolvedQaFailure({
        verdict: "FAIL",
        summary: "minor only but verdict FAIL",
        testsRun: [{ name: "t", passed: true, details: "ok" }],
        defects: [{ id: "QA-MIN", severity: "minor", area: "a.ts", reproSteps: "r", expected: "e", actual: "a" }],
        edgeCasesChecked: [],
        executedAt: "",
      }),
      true
    );
    assert.equal(
      hasUnresolvedQaFailure({
        verdict: "PASS",
        summary: "test failed despite PASS verdict",
        testsRun: [{ name: "edge-null", command: "node t.js", passed: false, details: "AssertionError" }],
        defects: [],
        edgeCasesChecked: [],
        executedAt: "",
      }),
      true
    );
    assert.equal(
      hasUnresolvedQaFailure({
        verdict: "PASS",
        summary: "all good",
        testsRun: [{ name: "ok-test", passed: true, details: "ok" }],
        defects: [{ id: "QA-MIN", severity: "minor", area: "a.ts", reproSteps: "r", expected: "e", actual: "a" }],
        edgeCasesChecked: [],
        executedAt: "",
      }),
      false
    );

    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-qa-core-fixes-"));
    try {
      const targetRel = "src/core.ts";
      fs.mkdirSync(path.join(ws, "src"), { recursive: true });
      fs.writeFileSync(path.join(ws, targetRel), "export const x = 1;\n", "utf8");

      const makeSpec = (runId, opts = {}) => ({
        runId,
        version: 1,
        originalRequest: "Fix core logic",
        interpretation: "Fix edge case",
        goals: ["Pass all QA tests"],
        nonGoals: [],
        assumptions: [],
        requirements: [
          {
            id: "R1",
            text: "Core works",
            priority: "must",
            changeLocations: [{ path: targetRel, kind: "modify" }],
            acceptance: [{ id: "AC1", how: "command", check: "Test-Path -LiteralPath 'src/core.ts'", expect: "exists" }],
          },
        ],
        constraints: [],
        sharedFiles: [],
        openQuestions: [],
        ...(opts.skipFinalAcceptor
          ? {
              complexity: {
                tier: "small",
                score: 2,
                reason: "simple",
                skipSpecReview: true,
                skipPlanner: true,
                skipFinalAcceptor: true,
              },
            }
          : {}),
      });

      const sched = new DagScheduler({
        workspaceRoot: ws,
        callbacks: { getLocale: () => "vi" },
      });

      // R1 runtime: verdict=FAIL + failed test with 0 defects blocks convergence,
      // injects failed test into fix-r1 brief AND into escalation message at round limit
      const stFailNoDefect = makeBaseRunState(ws, "run-qa-verdict-fail-nodefect");
      fs.mkdirSync(sched.getRunDir(stFailNoDefect.runId), { recursive: true });
      stFailNoDefect.stage = "G7_REVIEW";
      stFailNoDefect.flowTier = "medium";
      stFailNoDefect.reviewRound = 0;
      stFailNoDefect.maxReviewRounds = 2;
      stFailNoDefect.touchedFiles = [targetRel];
      stFailNoDefect.spec = makeSpec(stFailNoDefect.runId);
      stFailNoDefect.evidence = [
        { acId: "AC1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
      ];
      stFailNoDefect.qaRoundsCompleted = 2;
      stFailNoDefect.qaReport = {
        verdict: "FAIL",
        summary: "Smoke test failed without defect entry",
        testsRun: [{ name: "null-check", command: "node check.js", passed: false, details: "TypeError thrown" }],
        defects: [],
        edgeCasesChecked: ["null"],
        executedAt: new Date().toISOString(),
        round: 1,
      };
      let capturedFixBrief = "";
      sched.runner.run = async (opts) => {
        if (opts.taskId === "fix-r1") {
          capturedFixBrief = opts.prompt;
          return {
            exitCode: 0,
            timedOut: false,
            quotaExceeded: false,
            usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
            report: { status: "DONE", summary: "noop", changedFiles: [], checksRun: [], risks: [] },
          };
        }
        return {
          exitCode: 0,
          timedOut: false,
          quotaExceeded: false,
          usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
          structuredOutput: { findings: [] },
        };
      };
      assert.equal(await sched.runReviewStage(stFailNoDefect, "w", "r"), false);
      assert.match(capturedFixBrief, /\[QA FAILED TEST\] null-check \(node check\.js\): TypeError thrown/);
      const esc = stFailNoDefect.escalations.at(-1);
      assert.ok(esc);
      assert.match(esc.message, /\[QA FAILED TEST\] null-check/);

      // R1 runtime: dismissed major with verdict=FAIL + failed test logs clear note in ledger
      const stDismissOverride = makeBaseRunState(ws, "run-qa-dismiss-override");
      fs.mkdirSync(sched.getRunDir(stDismissOverride.runId), { recursive: true });
      stDismissOverride.stage = "G7_REVIEW";
      stDismissOverride.flowTier = "medium";
      stDismissOverride.reviewRound = 0;
      stDismissOverride.maxReviewRounds = 1;
      stDismissOverride.touchedFiles = [targetRel];
      stDismissOverride.spec = makeSpec(stDismissOverride.runId);
      stDismissOverride.evidence = [
        { acId: "AC1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
      ];
      stDismissOverride.qaReport = {
        verdict: "FAIL",
        summary: "False alarm major",
        testsRun: [{ name: "t-fp", command: "node fp.js", passed: false, details: "false positive" }],
        defects: [{ id: "QA-FP1", severity: "major", area: targetRel, reproSteps: "r", expected: "e", actual: "a" }],
        edgeCasesChecked: [],
        executedAt: new Date().toISOString(),
        round: 1,
      };
      sched.runner.run = async () => ({
        exitCode: 0,
        timedOut: false,
        quotaExceeded: false,
        usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
        structuredOutput: {
          findings: [],
          dismissedQaDefects: [{ id: "QA-FP1", evidence: `Verified directly in ${targetRel}:1` }],
        },
      });
      assert.equal(await sched.runReviewStage(stDismissOverride, "w", "r"), true);
      const overrideLedger = fs.readFileSync(path.join(sched.getRunDir(stDismissOverride.runId), "ledger.md"), "utf8");
      assert.match(overrideLedger, /QA-FP1/);
      assert.match(overrideLedger, /original verdict=FAIL/);

      // R2: Stale QA report at convergence branch calls delta re-test directly (no empty fix-r1)
      const stStaleBudget = makeBaseRunState(ws, "run-qa-stale-direct");
      fs.mkdirSync(sched.getRunDir(stStaleBudget.runId), { recursive: true });
      stStaleBudget.stage = "G7_REVIEW";
      stStaleBudget.flowTier = "medium";
      stStaleBudget.reviewRound = 0;
      stStaleBudget.maxReviewRounds = 2;
      stStaleBudget.touchedFiles = [targetRel];
      stStaleBudget.spec = makeSpec(stStaleBudget.runId);
      stStaleBudget.evidence = [
        { acId: "AC1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
      ];
      stStaleBudget.qaRoundsCompleted = 1;
      stStaleBudget.qaConversationId = "conv-stale-1";
      stStaleBudget.qaReport = {
        verdict: "PASS",
        summary: "Prior pass now stale",
        testsRun: [{ name: "smoke", passed: true, details: "ok" }],
        defects: [],
        edgeCasesChecked: [],
        executedAt: new Date().toISOString(),
        round: 1,
        stale: true,
      };
      const staleCalls = [];
      let staleResumeId = "";
      sched.runner.run = async (opts) => {
        staleCalls.push(opts.taskId);
        if (opts.taskId === "qa-tester-r2") {
          staleResumeId = opts.resumeConversationId || "";
          return {
            exitCode: 0,
            timedOut: false,
            quotaExceeded: false,
            conversationId: "conv-stale-1",
            usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
            structuredOutput: {
              verdict: "PASS",
              summary: "Delta re-test passed",
              testsRun: [{ name: "smoke", passed: true, details: "ok" }],
              defects: [],
              edgeCasesChecked: ["stale-check"],
            },
          };
        }
        return {
          exitCode: 0,
          timedOut: false,
          quotaExceeded: false,
          usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
          structuredOutput: { findings: [] },
        };
      };
      assert.equal(await sched.runReviewStage(stStaleBudget, "w", "r"), true);
      assert.deepEqual(staleCalls, ["review-r1", "qa-tester-r2"]);
      assert.equal(staleResumeId, "conv-stale-1");
      assert.equal(stStaleBudget.qaReport.stale, false);
      assert.equal(stStaleBudget.tasks.some((t) => t.task.id.startsWith("fix-")), false);

      // R2: Stale QA report in small tier with remaining budget runs delta re-test; if it fails, does NOT converge
      const stStaleSmall = makeBaseRunState(ws, "run-qa-stale-small");
      fs.mkdirSync(sched.getRunDir(stStaleSmall.runId), { recursive: true });
      stStaleSmall.stage = "G7_REVIEW";
      stStaleSmall.flowTier = "small";
      stStaleSmall.reviewRound = 0;
      stStaleSmall.maxReviewRounds = 1;
      stStaleSmall.touchedFiles = [targetRel];
      stStaleSmall.spec = makeSpec(stStaleSmall.runId);
      stStaleSmall.evidence = [
        { acId: "AC1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
      ];
      stStaleSmall.qaRoundsCompleted = 0;
      stStaleSmall.qaReport = {
        verdict: "PASS",
        summary: "Stale small run",
        testsRun: [{ name: "smoke", passed: true, details: "ok" }],
        defects: [],
        edgeCasesChecked: [],
        executedAt: new Date().toISOString(),
        round: 1,
        stale: true,
      };
      const smallStaleCalls = [];
      sched.runner.run = async (opts) => {
        smallStaleCalls.push(opts.taskId);
        if (opts.taskId === "qa-tester-r2") {
          return {
            exitCode: 0,
            timedOut: false,
            quotaExceeded: false,
            usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
            structuredOutput: {
              verdict: "FAIL",
              summary: "Regression found",
              testsRun: [{ name: "smoke", passed: false, details: "boom" }],
              defects: [{ id: "QA-REG1", severity: "major", area: targetRel, reproSteps: "r", expected: "e", actual: "boom" }],
              edgeCasesChecked: [],
            },
          };
        }
        return {
          exitCode: 0,
          timedOut: false,
          quotaExceeded: false,
          usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
          structuredOutput: { findings: [] },
        };
      };
      assert.equal(await sched.runReviewStage(stStaleSmall, "w", "r"), false);
      assert.deepEqual(smallStaleCalls, ["review-r1", "qa-tester-r2"]);
      assert.equal(stStaleSmall.stage, "WAITING_USER");

      // R2: Stale QA report when max QA rounds reached converges with [STALE - max QA rounds reached] in ledger
      const stStaleCapped = makeBaseRunState(ws, "run-qa-stale-capped");
      fs.mkdirSync(sched.getRunDir(stStaleCapped.runId), { recursive: true });
      stStaleCapped.stage = "G7_REVIEW";
      stStaleCapped.flowTier = "small";
      stStaleCapped.reviewRound = 0;
      stStaleCapped.maxReviewRounds = 1;
      stStaleCapped.touchedFiles = [targetRel];
      stStaleCapped.spec = makeSpec(stStaleCapped.runId);
      stStaleCapped.evidence = [
        { acId: "AC1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
      ];
      stStaleCapped.qaRoundsCompleted = 1; // small tier maxQaRounds = 1
      stStaleCapped.qaReport = {
        verdict: "PASS",
        summary: "Stale capped",
        testsRun: [{ name: "smoke", passed: true, details: "ok" }],
        defects: [],
        edgeCasesChecked: [],
        executedAt: new Date().toISOString(),
        round: 1,
        stale: true,
      };
      const cappedCalls = [];
      sched.runner.run = async (opts) => {
        cappedCalls.push(opts.taskId);
        return {
          exitCode: 0,
          timedOut: false,
          quotaExceeded: false,
          usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
          structuredOutput: { findings: [] },
        };
      };
      assert.equal(await sched.runReviewStage(stStaleCapped, "w", "r"), true);
      assert.deepEqual(cappedCalls, ["review-r1"]);
      const cappedLedger = fs.readFileSync(path.join(sched.getRunDir(stStaleCapped.runId), "ledger.md"), "utf8");
      assert.match(cappedLedger, /\[STALE - max QA rounds reached\]/);

      // R2: Stagnation resets when fixer modifies files (qa-tester-r3 IS called after fix-r2 edits file)
      const stStag = makeBaseRunState(ws, "run-qa-stagnation-reset");
      fs.mkdirSync(sched.getRunDir(stStag.runId), { recursive: true });
      stStag.stage = "G7_REVIEW";
      stStag.flowTier = "large";
      stStag.reviewRound = 0;
      stStag.maxReviewRounds = 3;
      stStag.touchedFiles = [targetRel];
      stStag.spec = makeSpec(stStag.runId);
      stStag.evidence = [
        { acId: "AC1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
      ];
      stStag.qaRoundsCompleted = 0;
      stStag.qaReport = {
        verdict: "FAIL",
        summary: "Repeating defect",
        testsRun: [{ name: "t1", passed: false, details: "same" }],
        defects: [{ id: "QA-S1", severity: "major", area: targetRel, reproSteps: "r", expected: "ok", actual: "still broken" }],
        edgeCasesChecked: [],
        executedAt: new Date().toISOString(),
        round: 1,
      };
      const stagCalls = [];
      let editCounter = 1;
      sched.runner.run = async (opts) => {
        stagCalls.push(opts.taskId);
        if (opts.taskId === "fix-r1" || opts.taskId === "fix-r2") {
          editCounter += 1;
          fs.writeFileSync(path.join(ws, targetRel), `export const x = ${editCounter};\n`, "utf8");
          return {
            exitCode: 0,
            timedOut: false,
            quotaExceeded: false,
            usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
            report: { status: "DONE", summary: "edited", changedFiles: [targetRel], checksRun: [], risks: [] },
          };
        }
        if (opts.taskId === "qa-tester-r2") {
          // Identical defect -> triggers stagnation flag
          return {
            exitCode: 0,
            timedOut: false,
            quotaExceeded: false,
            usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
            structuredOutput: {
              verdict: "FAIL",
              summary: "Same defect",
              testsRun: [{ name: "t1", passed: false, details: "same" }],
              defects: [{ id: "QA-S1", severity: "major", area: targetRel, reproSteps: "r", expected: "ok", actual: "still broken" }],
              edgeCasesChecked: [],
            },
          };
        }
        if (opts.taskId === "qa-tester-r3") {
          return {
            exitCode: 0,
            timedOut: false,
            quotaExceeded: false,
            usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
            structuredOutput: {
              verdict: "PASS",
              summary: "Resolved after fix-r2",
              testsRun: [{ name: "t1", passed: true, details: "ok" }],
              defects: [],
              edgeCasesChecked: [],
            },
          };
        }
        return {
          exitCode: 0,
          timedOut: false,
          quotaExceeded: false,
          usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
          structuredOutput: { findings: [] },
        };
      };
      assert.equal(await sched.runReviewStage(stStag, "w", "r"), true);
      assert.deepEqual(stagCalls, [
        "review-r1",
        "fix-r1",
        "qa-tester-r2",
        "review-r2",
        "fix-r2",
        "qa-tester-r3",
        "review-r3",
      ]);

      // R2: G8 runFinalAcceptanceStage blocks fast-pass for small, skipFinalAcceptor, and isReadOnlyAudit
      const g8Cases = [
        { name: "small-unresolved", flowTier: "small", qaReport: { verdict: "FAIL", summary: "bad", testsRun: [], defects: [], edgeCasesChecked: [], executedAt: "" } },
        { name: "skipAcceptor-unverified", flowTier: "medium", skipFinalAcceptor: true, qaReport: { verdict: "PASS", summary: "ok", testsRun: [], defects: [], edgeCasesChecked: [], executedAt: "", unverifiedExecution: true } },
        { name: "readOnlyAudit-stale", flowTier: "small", isReadOnlyAudit: true, qaReport: { verdict: "PASS", summary: "ok", testsRun: [], defects: [], edgeCasesChecked: [], executedAt: "", stale: true } },
      ];
      for (const tc of g8Cases) {
        const stG8 = makeBaseRunState(ws, `run-g8-${tc.name}`);
        fs.mkdirSync(sched.getRunDir(stG8.runId), { recursive: true });
        stG8.stage = "G8_ACCEPT";
        stG8.flowTier = tc.flowTier;
        stG8.touchedFiles = tc.isReadOnlyAudit ? [] : [targetRel];
        stG8.spec = makeSpec(stG8.runId, { skipFinalAcceptor: tc.skipFinalAcceptor });
        stG8.evidence = [
          { acId: "AC1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
        ];
        if (tc.isReadOnlyAudit) {
          stG8.triage = {
            category: "qa_or_audit",
            strategy: "light_flow",
            tier: "small",
            shouldModifySourceCode: false,
            riskSignals: [],
            reason: "audit",
            source: "ai",
          };
        }
        stG8.qaReport = tc.qaReport;
        let acceptorCalled = false;
        sched.runner.run = async (opts) => {
          if (opts.taskId === "final-acceptor") acceptorCalled = true;
          return {
            exitCode: 0,
            timedOut: false,
            quotaExceeded: false,
            usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
            structuredOutput: { verdict: "PASS", intentCheck: "ok", summary: "checked", failedCriteria: [] },
          };
        };
        assert.equal(await sched.runFinalAcceptanceStage(stG8, "r"), true);
        assert.equal(acceptorCalled, true, `Expected final-acceptor to run for case ${tc.name}`);
      }

      // R3: Continue resets qaRoundsCompleted=0 without colliding with existing qa-tester / qa-tester-r2 nodes
      const stCont = makeBaseRunState(ws, "run-qa-continue-nodes");
      fs.mkdirSync(sched.getRunDir(stCont.runId), { recursive: true });
      stCont.flowTier = "medium";
      stCont.touchedFiles = [targetRel];
      stCont.spec = makeSpec(stCont.runId);
      stCont.qaConversationId = "conv-old-qa";
      stCont.qaRoundsCompleted = 2;
      stCont.qaReportHistory = [
        {
          verdict: "FAIL",
          summary: "r1",
          testsRun: [],
          defects: [{ id: "QA-1", severity: "major", area: targetRel, reproSteps: "r", expected: "e", actual: "a1" }],
          edgeCasesChecked: [],
          executedAt: new Date().toISOString(),
          round: 1,
        },
      ];
      stCont.qaReport = {
        verdict: "FAIL",
        summary: "r2",
        testsRun: [],
        defects: [{ id: "QA-2", severity: "major", area: targetRel, reproSteps: "r", expected: "e", actual: "a2" }],
        edgeCasesChecked: [],
        executedAt: new Date().toISOString(),
        round: 2,
      };
      stCont.agents = [
        {
          id: "qa-tester",
          role: "tester",
          title: "QA · Test Engineer",
          waveIndex: 85,
          status: "completed",
          dependsOn: [],
          ownedPaths: ["read-only"],
          tokens: 100,
          tools: [],
          resultSummary: "round 1 kept",
        },
        {
          id: "qa-tester-r2",
          role: "tester",
          title: "QA · Test Engineer (r2)",
          waveIndex: 85,
          status: "completed",
          dependsOn: [],
          ownedPaths: ["read-only"],
          tokens: 150,
          tools: [],
          resultSummary: "round 2 kept",
        },
      ];
      stCont.stage = "FAILED";
      stCont.tasks = [
        {
          task: { id: "T1", title: "retry", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: [targetRel], forbiddenPaths: [], brief: "b" },
          waveIndex: 0,
          status: "failed",
          attempts: 1,
          changedFiles: [],
          tokensUsed: 1,
        },
      ];
      sched.reconcileStateForContinue(stCont);
      assert.equal(stCont.qaRoundsCompleted, 0);
      assert.equal(stCont.qaReport.stale, true);

      let contTaskId = "";
      let contResume = "";
      let contPrompt = "";
      sched.runner.run = async (opts) => {
        contTaskId = opts.taskId;
        contResume = opts.resumeConversationId || "";
        contPrompt = opts.prompt;
        return {
          exitCode: 0,
          timedOut: false,
          quotaExceeded: false,
          conversationId: "conv-old-qa",
          usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
          structuredOutput: {
            verdict: "PASS",
            summary: "r3 pass",
            testsRun: [{ name: "t", passed: true, details: "ok" }],
            defects: [],
            edgeCasesChecked: [],
          },
        };
      };
      assert.equal(await sched.runQaTesterStage(stCont, "w", "r"), true);
      assert.equal(contTaskId, "qa-tester-r3");
      assert.equal(contResume, "conv-old-qa");
      assert.match(contPrompt, /Follow the qa-tester skill\./);
      assert.match(contPrompt, /QA-2/);
      assert.equal(stCont.qaRoundsCompleted, 1);
      assert.equal(stCont.qaReport.round, 3);
      assert.equal(stCont.agents.find((a) => a.id === "qa-tester")?.resultSummary, "round 1 kept");
      assert.equal(stCont.agents.find((a) => a.id === "qa-tester-r2")?.resultSummary, "round 2 kept");
      assert.equal(stCont.agents.find((a) => a.id === "qa-tester-r3")?.status, "completed");

      // R4: briefing.md and buildRunFinalReport sync + missing-array safety
      const briefingPath = path.join(sched.getRunDir(stCont.runId), "briefing.md");
      stCont.qaReport = {
        verdict: "FAIL",
        summary: "Dismissed major case",
        testsRun: undefined,
        defects: [
          { id: "QA-D1", severity: "major", area: targetRel, reproSteps: "r", expected: "e", actual: "false alarm" },
        ],
        dismissedDefectIds: ["QA-D1"],
        edgeCasesChecked: [],
        executedAt: new Date().toISOString(),
        round: 3,
        stale: true,
        unverifiedExecution: true,
      };
      writeSharedBriefingFile(briefingPath, stCont);
      const briefingText = fs.readFileSync(briefingPath, "utf8");
      assert.match(briefingText, /round 3/);
      assert.match(briefingText, /STALE/);
      assert.match(briefingText, /unverifiedExecution/);
      assert.match(briefingText, /\[DISMISSED\]/);
      assert.doesNotMatch(briefingText, /[—―–]/);

      const promptSummary = formatQaReportSummaryForPrompt(stCont.qaReport);
      assert.match(promptSummary, /\[QA DISMISSED\] QA-D1/);

      const repVi = buildRunFinalReport(stCont, "vi");
      assert.ok(repVi.issuesAndNotes.some((n) => n.includes("QA-D1") && n.includes("verdict gốc là FAIL")));
      const repMdVi = formatRunReportMarkdown(stCont, repVi, "vi");
      assert.match(repMdVi, /verdict gốc là FAIL/);
      assert.doesNotMatch(repMdVi, /[—―–]/);

      const repEn = buildRunFinalReport(stCont, "en");
      assert.ok(repEn.issuesAndNotes.some((n) => n.includes("QA-D1") && n.includes("original verdict was FAIL")));

      // Missing-array safety for formatQaReportMarkdown and buildDebugLogMarkdown
      const partialQaReport = {
        verdict: "FAIL",
        summary: "Partial legacy QA report",
        executedAt: new Date().toISOString(),
        stale: true,
      };
      const partialQaMd = formatQaReportMarkdown(stCont, partialQaReport, "vi");
      assert.match(partialQaMd, /Báo cáo Kiểm thử QA/);
      assert.match(partialQaMd, /0\/0/);
      assert.doesNotMatch(partialQaMd, /[—―–]/);

      const partialDbg = buildDebugLogMarkdown({ ...stCont, qaReport: partialQaReport });
      assert.match(partialDbg, /### QA Tester \(FAIL · 0\/0 tests · stale\)/);

      // Failed tests with empty defects still surface on qaNode errorDetails/errorCount
      const stTestOnlyFail = makeBaseRunState(ws, "run-qa-test-only-fail");
      fs.mkdirSync(sched.getRunDir(stTestOnlyFail.runId), { recursive: true });
      stTestOnlyFail.spec = stCont.spec;
      stTestOnlyFail.touchedFiles = [targetRel];
      stTestOnlyFail.flowTier = "medium";
      sched.runner.run = async () => ({
        exitCode: 0,
        timedOut: false,
        quotaExceeded: false,
        usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
        structuredOutput: {
          verdict: "FAIL",
          summary: "Unit test failed with no defect entry",
          testsRun: [{ name: "smoke", command: "npm test", passed: false, details: "exit 1" }],
          defects: [],
          edgeCasesChecked: [],
        },
      });
      assert.equal(await sched.runQaTesterStage(stTestOnlyFail, "w", "r"), true);
      const testOnlyQaNode = stTestOnlyFail.agents?.find((a) => a.id === "qa-tester");
      assert.ok(testOnlyQaNode && (testOnlyQaNode.errorCount ?? 0) >= 1);
      assert.ok((testOnlyQaNode.errorDetails || []).some((line) => line.includes("[FAILED TEST] smoke")));
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("provides pure report helpers, dedupes executiveSummary, localizes report.md, strips long dashes, and guides acceptor/worker prompts", async () => {
    const {
      buildRunFinalReport,
      dedupeExecutiveSummary,
      extractConciseSummary,
      formatOutcomeLabel,
      formatRunReportMarkdown,
      splitReportSummary,
    } = await loadBundledModule("src/shared/runReport.ts");
    const { DagScheduler } = await loadBundledModule("src/orchestrator/dagScheduler.ts");

    // 1) formatOutcomeLabel across locales
    assert.equal(formatOutcomeLabel("completed", "vi"), "Hoàn thành");
    assert.equal(formatOutcomeLabel("completed", "ja"), "完了");
    assert.equal(formatOutcomeLabel("completed", "en"), "Completed");
    assert.equal(formatOutcomeLabel("failed", "vi"), "Thất bại");
    assert.equal(formatOutcomeLabel("stopped", "vi"), "Đã dừng");
    assert.equal(formatOutcomeLabel("waiting_user", "vi"), "Đang chờ phản hồi");
    assert.equal(formatOutcomeLabel("paused", "ja"), "一時停止");

    // 2) splitReportSummary on real-world dense text without breaking URLs or code spans
    const tierSample =
      "Nghiệm thu 3 tầng ĐẠT (PASS). Tầng 1: Toàn bộ 9/9 tiêu chí kiểm chứng đều đạt. Tầng 2: Chỉ 9 tệp được chỉnh sửa, không vi phạm ranh giới. Tầng 3: Diff thực tế khớp thiết kế (xem https://example.com/a?b=(2) và `fn(1, 2)`). Lưu ý theo R5: cần kiểm tra lại hook script cũ.";
    const tierSplit = splitReportSummary(tierSample);
    assert.equal(tierSplit.lead, "Nghiệm thu 3 tầng ĐẠT (PASS).");
    assert.equal(tierSplit.bullets.length, 4);
    assert.match(tierSplit.bullets[0], /^Tầng 1:/);
    assert.match(tierSplit.bullets[1], /^Tầng 2:/);
    assert.match(tierSplit.bullets[2], /https:\/\/example\.com\/a\?b=\(2\)/);
    assert.match(tierSplit.bullets[2], /`fn\(1, 2\)`/);
    assert.match(tierSplit.bullets[3], /^Lưu ý theo R5:/);

    const numSample =
      "Đã hoàn thành T1-qa-core: (1) Sửa hàm kiểm tra QA theo bảng chân trị. (2) Bổ sung kiểm thử lại delta khi dữ liệu cũ (xem https://example.com/docs?step=(2)). (3) Chạy `verify(1, 2)` thành công.";
    const numSplit = splitReportSummary(numSample);
    assert.equal(numSplit.lead, "Đã hoàn thành T1-qa-core");
    assert.equal(numSplit.bullets.length, 3);
    assert.match(numSplit.bullets[1], /https:\/\/example\.com\/docs\?step=\(2\)/);
    assert.match(numSplit.bullets[2], /`verify\(1, 2\)`/);

    const dashBulletSample = "Kết quả chính:\n- Thêm bộ helper dùng chung\n- Dọn báo cáo report.md";
    const dashSplit = splitReportSummary(dashBulletSample);
    assert.equal(dashSplit.lead, "Kết quả chính:");
    assert.deepEqual(dashSplit.bullets, [
      "Thêm bộ helper dùng chung",
      "Dọn báo cáo report.md",
    ]);

    // 3) extractConciseSummary preserves URLs and code spans while trimming length
    const longText =
      "Hoàn thành cải tiến giao diện báo cáo tổng kết giúp người dùng đọc nhanh hơn. " +
      "Chi tiết bổ sung rất dài tại https://example.com/reports/summary-details-page " +
      "kèm theo rất nhiều ghi chú kỹ thuật lặp lại về `buildRunFinalReport` và các biến trung gian khác.";
    const concise = extractConciseSummary(longText, 120);
    assert.ok(concise.length <= 120, `Expected <= 120 chars, got ${concise.length}: ${concise}`);
    assert.match(concise, /Hoàn thành cải tiến giao diện báo cáo/);

    // 4) dedupeExecutiveSummary cleans legacy & fresh payloads while preserving root cause
    const t1Summary = "Đã hoàn thành T1-qa-core: (1) Export helper mới (2) Sửa logic hội tụ (3) Cập nhật unit test đầy đủ.";
    const t2Summary = "Đã hoàn thành T2-guard-ui: (1) Bảo vệ guard script trong self-repo (2) Chạy typecheck thành công.";
    const legacyExec = `Báo cáo nghiệm thu đạt toàn bộ tiêu chí chính.\n\n${t1Summary}\n\n${t2Summary}`;
    const deduped = dedupeExecutiveSummary(
      legacyExec,
      [
        { taskId: "T1-qa-core", title: "T1", status: "completed", summary: t1Summary },
        { taskId: "T2-guard-ui", title: "T2", status: "completed", summary: t2Summary },
      ],
      "completed"
    );
    assert.equal(deduped, "Báo cáo nghiệm thu đạt toàn bộ tiêu chí chính.");

    const failedExec = `Nguyên nhân / Lỗi dừng: T1 gặp lỗi ENOENT package.json\n\n${t1Summary}`;
    const dedupedFail = dedupeExecutiveSummary(
      failedExec,
      [{ taskId: "T1-qa-core", title: "T1", status: "completed", summary: t1Summary }],
      "failed"
    );
    assert.match(dedupedFail, /Nguyên nhân \/ Lỗi dừng: T1 gặp lỗi ENOENT package\.json/);
    assert.doesNotMatch(dedupedFail, /Đã hoàn thành T1-qa-core/);

    // 5) buildRunFinalReport avoids repeating task summaries when acceptanceSummary exists
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-report-core-"));
    try {
      const st = makeBaseRunState(ws, "run-clean-rep");
      st.stage = "COMPLETED";
      st.originalRequest = "Cải tiến báo cáo cuối — dễ đọc hơn";
      st.acceptanceSummary =
        "Báo cáo cuối đã gọn và dễ đọc hơn — không còn lặp lại. Tầng 1: 9/9 kiểm tra đạt. Tầng 2: Chỉ sửa đúng 2 file liên quan. Tầng 3: Không còn dấu gạch dài (1–3).";
      st.acceptanceIntentCheck = "Đáp ứng đúng yêu cầu gốc — trình bày rõ ràng hơn.";
      st.triage = {
        category: "multi_change",
        strategy: "standard_flow",
        tier: "medium",
        shouldModifySourceCode: true,
        riskSignals: [],
        reason: "Cải tiến nhiều tầng",
        source: "ai",
      };
      st.spec = {
        runId: st.runId,
        version: 1,
        originalRequest: st.originalRequest,
        interpretation: "Thiết kế lại tầng dữ liệu báo cáo và giao diện hiển thị cho dễ quét hơn.",
        goals: ["Gọn gàng", "Không lặp nội dung"],
        nonGoals: [],
        assumptions: [],
        requirements: [],
        constraints: [],
        sharedFiles: [],
        openQuestions: [],
      };
      st.tasks = [
        {
          task: {
            id: "T1-qa-core",
            title: "Cập nhật lõi báo cáo",
            role: "worker",
            requirementIds: ["R1"],
            dependsOn: [],
            ownedPaths: ["src/shared/runReport.ts"],
            forbiddenPaths: [],
            brief: "b",
          },
          waveIndex: 0,
          status: "completed",
          attempts: 1,
          summary: t1Summary,
          changedFiles: ["src/shared/runReport.ts"],
          tokensUsed: 200,
        },
      ];
      st.touchedFiles = ["src/shared/runReport.ts"];

      const repWithAcc = buildRunFinalReport(st, "vi");
      assert.equal(repWithAcc.executiveSummary, st.acceptanceSummary);
      assert.doesNotMatch(repWithAcc.executiveSummary || "", /Đã hoàn thành T1-qa-core/);
      assert.equal(repWithAcc.workDone[0].summary, t1Summary);
      assert.deepEqual(repWithAcc.scopeGoals, ["Gọn gàng", "Không lặp nội dung"]);
      assert.ok(repWithAcc.triageLabel);

      // Missing acceptanceSummary produces concise fallback instead of raw full task dump
      const stNoAcc = { ...st, acceptanceSummary: undefined };
      const repNoAcc = buildRunFinalReport(stNoAcc, "vi");
      assert.ok(repNoAcc.executiveSummary);
      assert.doesNotMatch(repNoAcc.executiveSummary || "", /Export helper mới \(2\)/);
      assert.match(repNoAcc.executiveSummary || "", /Thiết kế lại tầng dữ liệu báo cáo/);

      // formatRunReportMarkdown: no COMPLETED (COMPLETED), localized Intent check, bulleted conclusion, zero long dashes
      const mdVi = formatRunReportMarkdown(st, repWithAcc, "vi");
      assert.match(mdVi, /\*\*Trạng thái\*\*: Hoàn thành\r?\n/);
      assert.doesNotMatch(mdVi, /COMPLETED \(COMPLETED\)/);
      assert.match(mdVi, /\*\*Đối chiếu yêu cầu gốc\*\*:/);
      assert.doesNotMatch(mdVi, /\*\*Intent check\*\*:/);
      assert.match(mdVi, /- Tầng 1: 9\/9 kiểm tra đạt\./);
      assert.match(mdVi, /- Tầng 2: Chỉ sửa đúng 2 file liên quan\./);
      assert.match(mdVi, /- Tầng 3: Không còn dấu gạch dài \(1-3\)\./);
      assert.doesNotMatch(mdVi, /[—―–]/);

      const mdJa = formatRunReportMarkdown(st, repWithAcc, "ja");
      assert.match(mdJa, /\*\*結果\*\*: 完了\r?\n/);
      assert.match(mdJa, /\*\*元の依頼との整合性\*\*:/);
      assert.doesNotMatch(mdJa, /[—―–]/);

      // Non-redundant stage code is kept for PAUSED_QUOTA
      const stQuota = { ...st, stage: "PAUSED_QUOTA" };
      const repQuota = buildRunFinalReport(stQuota, "vi");
      const mdQuota = formatRunReportMarkdown(stQuota, repQuota, "vi");
      assert.match(mdQuota, /\*\*Trạng thái\*\*: Tạm dừng \(PAUSED_QUOTA\)/);

      // 6) Verify Final Acceptor and Worker prompts include concise user-facing guidance
      const sched = new DagScheduler({
        workspaceRoot: ws,
        callbacks: {
          getLocale: () => "vi",
          getReplyLanguageSettings: () => ({ mode: "vi", custom: "" }),
        },
      });
      fs.mkdirSync(sched.getRunDir(st.runId), { recursive: true });
      const prompts = [];
      sched.runner.run = async (opts) => {
        prompts.push({ taskId: opts.taskId, prompt: opts.prompt });
        if (opts.taskId === "final-acceptor") {
          return {
            exitCode: 0,
            timedOut: false,
            quotaExceeded: false,
            usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
            structuredOutput: {
              verdict: "PASS",
              summary: "Đã hoàn thành.",
              intentCheck: "Đúng yêu cầu.",
              failedCriteria: [],
            },
          };
        }
        return {
          exitCode: 0,
          timedOut: false,
          quotaExceeded: false,
          usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
          report: {
            status: "DONE",
            summary: "Đã cập nhật.",
            changedFiles: [],
            checksRun: [],
            risks: [],
          },
        };
      };
      const stPrompt = makeBaseRunState(ws, "run-clean-rep");
      stPrompt.stage = "G5_EXECUTE";
      stPrompt.spec = st.spec;
      stPrompt.touchedFiles = ["src/shared/runReport.ts"];
      stPrompt.evidence = [
        { acId: "AC1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
      ];
      await sched.runFinalAcceptanceStage(stPrompt, "reviewer-m");
      const accPrompt = prompts.find((p) => p.taskId === "final-acceptor")?.prompt || "";
      assert.match(accPrompt, /1 concise conclusion sentence/);
      assert.match(accPrompt, /Do NOT dump raw AC ID lists/);
      assert.match(accPrompt, /NEVER use long dashes/);

      const wt = {
        task: {
          id: "T-prompt",
          title: "Prompt check",
          role: "worker",
          requirementIds: ["R1"],
          dependsOn: [],
          ownedPaths: ["src/shared/runReport.ts"],
          forbiddenPaths: [],
          brief: "check prompt",
        },
        waveIndex: 0,
        status: "pending",
        attempts: 0,
        changedFiles: [],
        tokensUsed: 0,
      };
      await sched.executeSingleTask(stPrompt, wt, ["src/shared/runReport.ts"], "worker-m", false);
      const workerPrompt = prompts.find((p) => p.taskId === "T-prompt")?.prompt || "";
      assert.match(workerPrompt, /1-3 short plain sentences/);
      assert.match(workerPrompt, /Do NOT dump long numbered changelogs/);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
