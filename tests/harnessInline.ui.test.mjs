import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadBundledModule } from "./helpers/loadBundledModule.mjs";
import { readSourceBundle } from "./helpers/readSourceBundle.mjs";

describe("Harness inline chat integration & live events (ui)", () => {
  it("chatViewProvider HTML has two independent tabs (Chat / Team AI) without composer mode toggle", () => {
    const src = readSourceBundle("src/extension/chatViewProvider.ts", ["src/extension/chat"]);
    assert.doesNotMatch(src, /id="harnessPanel"/);
    assert.doesNotMatch(src, /id="btnHarness"/);
    assert.doesNotMatch(src, /id="composerModeToggle"/);
    assert.match(src, /id="tabChat"/);
    assert.match(src, /id="tabTeam"/);
    assert.match(src, /id="btnCheckpoints"/);
    assert.match(src, /id="checkpointDockSlot"/);
    assert.match(src, /id="harnessDockSlot"/);
  });

  it("harnessPanel starts with no node selected and toggles inspector open/closed on click", () => {
    const src = readSourceBundle("webview/harnessPanel.ts", ["webview/harness"]);
    assert.match(src, /let selectedNodeId:\s*string\s*\|\s*null\s*=\s*null;/);
    assert.match(src, /function buildInspectorHtml[\s\S]*?if\s*\(!selectedNodeId\)\s*return\s*"";/);
    assert.match(src, /selectedNodeId\s*=\s*selectedNodeId\s*===\s*id\s*\?\s*null\s*:\s*id;/);
    assert.match(src, /selectedNodeId\s*!==\s*null\s*&&\s*selectedNodeId\s*!==\s*LEAD_NODE_ID/);
  });

  it("tracks recovered node error badges, inspector error details, and bounded auto-continue rules", async () => {
    const hpSrc = readSourceBundle("webview/harnessPanel.ts", ["webview/harness"]);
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
    const provSrc = readSourceBundle("src/extension/chatViewProvider.ts", ["src/extension/chat"]);
    const mainSrc = readSourceBundle("webview/main.ts", ["webview/modules"]);
    const hpSrc = readSourceBundle("webview/harnessPanel.ts", ["webview/harness"]);
    const svcSrc = readSourceBundle("src/orchestrator/orchestratorService.ts");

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
    assert.match(mainSrc, /chatViewMode:\s*"history"\s*\|\s*"detail";/);
    assert.match(mainSrc, /chatViewMode:\s*"history",/);
    assert.match(mainSrc, /toLocalDateKey\(s\.updatedAt\)/);

    // Team AI outer history view supports search, date filter, descending sort, and 50 runs
    assert.match(hpSrc, /data-h-hist-search/);
    assert.match(hpSrc, /data-h-hist-date/);
    assert.match(hpSrc, /toLocalDateKey\(r\.updatedAt\)/);
    assert.match(svcSrc, /listRecentRuns\(50\)/);

    // Fullview panels (Settings / Manual) must hide chat-history-view, Team AI #timeline, and banners
    const cssSrc = readSourceBundle("webview/styles.css");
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
    const hpSrc = readSourceBundle("webview/harnessPanel.ts", ["webview/harness"]);
    const cssSrc = readSourceBundle("webview/styles.css");
    const i18nSrc = readSourceBundle("src/shared/i18n.ts");
    const schedSrc = readSourceBundle("src/orchestrator/dagScheduler.ts", ["src/orchestrator/scheduler"]);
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

    // qa-tester (role="tester", id!="verify") reads its own errorDetails (not run.evidence)
    // and classifies QA defects as "finding" vs CLI crashes as "error"
    const qaTesterNode = {
      id: "qa-tester",
      role: "tester",
      title: "QA · Test Engineer",
      waveIndex: 85,
      status: "completed",
      dependsOn: [],
      ownedPaths: ["read-only"],
      tokens: 30,
      tools: [],
      errorDetails: ["[major] src/app.ts: Throws TypeError (expected: Returns empty result)"],
      errorCount: 1,
    };
    const qaInfo = getNodeErrorInfo(fakeRun, qaTesterNode);
    assert.equal(qaInfo.issueKind, "finding");
    assert.equal(qaInfo.errorCount, 1);
    assert.ok(qaInfo.errorDetails[0].includes("Throws TypeError"));
    assert.ok(!qaInfo.errorDetails.some((d) => d.includes("R2-A1")));

    const qaCrashNode = { ...qaTesterNode, status: "failed" };
    assert.equal(getNodeErrorInfo(fakeRun, qaCrashNode).issueKind, "error");

    // edit_file 'no edits were applied' is suppressed when followed by another tool,
    // preserved when it is the last tool on a failed node, and deduplicated across
    // truncated activityLog path vs full node.tools path
    const midEditFailNode = {
      id: "T7",
      role: "worker",
      title: "Refactor",
      waveIndex: 2,
      status: "completed",
      dependsOn: [],
      ownedPaths: ["src/orchestrator/scheduler/verifyAndReviewStages.ts"],
      tokens: 100,
      tools: [
        {
          key: "e1",
          name: "edit_file",
          target: "src/orchestrator/scheduler/verifyAndReviewStages.ts",
          status: "error",
          errorMessage: "no edits were applied; fix these and send all the edits again: edit 4's Target is inside edit 2's Target",
        },
        {
          key: "e2",
          name: "edit_file",
          target: "src/orchestrator/scheduler/verifyAndReviewStages.ts",
          status: "done",
        },
      ],
    };
    const midEditInfo = getNodeErrorInfo(
      {
        ...fakeRun,
        activityLog: [
          {
            ts: "2027-01-01T15:30:00Z",
            taskId: "T7",
            kind: "error",
            status: "error",
            summary: "edit_file: src/orchestrator/scheduler/ve (no edits were applied; fix these and send all the edits again: - edit 4's Target is inside edit 2's Target)",
          },
        ],
      },
      midEditFailNode
    );
    assert.equal(midEditInfo.errorCount, 0);
    assert.deepEqual(midEditInfo.errorDetails, []);

    const lastEditFailNode = {
      id: "T7",
      role: "worker",
      title: "Refactor",
      waveIndex: 2,
      status: "failed",
      dependsOn: [],
      ownedPaths: ["src/orchestrator/scheduler/verifyAndReviewStages.ts"],
      tokens: 100,
      tools: [
        {
          key: "e1",
          name: "edit_file",
          target: "src/orchestrator/scheduler/verifyAndReviewStages.ts",
          status: "error",
          errorMessage: "no edits were applied; fix these and send all the edits again: - edit 4's Target is inside edit 2's Target (line 257); make edit 4's change in edit 2's Replacement and remove edit",
        },
      ],
    };
    const lastEditInfo = getNodeErrorInfo(
      {
        ...fakeRun,
        activityLog: [
          {
            ts: "2027-01-01T15:30:00Z",
            taskId: "T7",
            kind: "error",
            status: "error",
            summary: "edit_file: src/orchestrator/scheduler/ve (no edits were applied; fix these and send all the edits again: - edit 4's Target is inside edit 2's Target (line 257); make edit 4's chang",
          },
        ],
      },
      lastEditFailNode
    );
    assert.equal(lastEditInfo.errorCount, 1);
    assert.equal(lastEditInfo.errorDetails.length, 1);
    assert.ok(lastEditInfo.errorDetails[0].includes("verifyAndReviewStages.ts"));
  });

  it("renders Team AI Report tab, completion banner, and legacy fallback report cleanly", async () => {
    const {
      buildRunAttachmentsHtml,
      buildRunReportSummary,
      formatInlineReportMarkdown,
    } = await loadBundledModule("webview/harnessPanel.ts");
    const cvpSrc = readSourceBundle("src/extension/chatViewProvider.ts", ["src/extension/chat"]);
    const hpSrc = readSourceBundle("webview/harnessPanel.ts", ["webview/harness"]);
    const osSrc = readSourceBundle("src/orchestrator/orchestratorService.ts");
    const cssSrc = readSourceBundle("webview/styles.css");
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

  it("renders QA artifact chip only when markdownPath exists and dedicated QA section in Report tab", async () => {
    const { buildInspectorHtml, buildReportViewHtml } = await loadBundledModule(
      "webview/harness/templates.ts"
    );
    const baseRun = {
      runId: "run-qa-ui",
      workspaceRoot: "/ws",
      originalRequest: "Fix parser",
      flowTier: "medium",
      stage: "COMPLETED",
      milestones: [],
      tasks: [],
      agents: [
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
        },
      ],
      reviewRound: 1,
      maxReviewRounds: 2,
      specRound: 1,
      specHash: "abc123",
      evidence: [],
      escalations: [],
      touchedFiles: ["src/parser.ts"],
      usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
      createdAt: "2026-12-31T00:00:00Z",
      updatedAt: "2026-12-31T00:01:00Z",
    };

    const inspWithoutQa = buildInspectorHtml({
      run: baseRun,
      locale: "vi",
      running: false,
      selectedNodeId: "qa-tester",
      inspTab: "io",
      inspUserPickedTab: false,
      inspBodyCollapsed: false,
    });
    assert.doesNotMatch(inspWithoutQa, /data-h-open-file="qa-report\.md"/);

    const runWithQa = {
      ...baseRun,
      qaReport: {
        verdict: "FAIL",
        summary: "Edge case issue on blank input",
        testsRun: [
          { name: "blank input", command: "node -e ...", passed: false, details: "threw error" },
        ],
        defects: [
          {
            id: "QA-1",
            severity: "major",
            area: "src/parser.ts",
            reproSteps: "Pass ''",
            expected: "empty",
            actual: "TypeError",
          },
        ],
        edgeCasesChecked: ["blank string", "unicode"],
        executedAt: "2026-12-31T00:00:30Z",
        unverifiedExecution: true,
        stale: true,
        markdownPath: "qa-report.md",
      },
    };
    const inspWithQa = buildInspectorHtml({
      run: runWithQa,
      locale: "vi",
      running: false,
      selectedNodeId: "qa-tester",
      inspTab: "io",
      inspUserPickedTab: false,
      inspBodyCollapsed: false,
    });
    assert.match(inspWithQa, /data-h-open-file="qa-report\.md"/);

    const reportHtml = buildReportViewHtml(runWithQa, "vi", false);
    assert.match(reportHtml, /QA · Kiểm thử \(0\/1\)/);
    assert.match(reportHtml, /h-report-qa-pill is-fail/);
    assert.match(reportHtml, /Chưa xác thực thực thi/);
    assert.match(reportHtml, /Chưa re-test/);
    assert.match(reportHtml, /blank string/);
    assert.match(reportHtml, /QA-1/);
    assert.match(reportHtml, /data-h-open-file="qa-report\.md"/);
    assert.doesNotMatch(reportHtml, /style="/);
    assert.doesNotMatch(reportHtml, /[—―–]/);
  });

  it("renders partial qaReport safely when arrays are missing, shows round and suggestedFix, and keeps QA details full-width", async () => {
    const { buildReportViewHtml } = await loadBundledModule("webview/harness/templates.ts");
    const cssSrc = readSourceBundle("webview/styles/11-team-console-report.css");
    assert.match(
      cssSrc,
      /\.h-report-qa-item\s+\.h-report-sub\s*\{[^}]*flex-basis:\s*100%;[^}]*width:\s*100%;/
    );

    const partialRun = {
      runId: "run-qa-partial",
      workspaceRoot: "/ws",
      originalRequest: "Audit legacy state",
      flowTier: "medium",
      stage: "COMPLETED",
      milestones: [],
      tasks: [],
      agents: [],
      reviewRound: 1,
      maxReviewRounds: 2,
      specRound: 1,
      evidence: [],
      escalations: [],
      touchedFiles: [],
      usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 2 },
      createdAt: "2026-12-31T00:00:00Z",
      updatedAt: "2026-12-31T00:01:00Z",
      qaReport: {
        verdict: "PASS",
        summary: "Legacy report without arrays",
        executedAt: "2026-12-31T00:00:30Z",
      },
    };

    const partialHtml = buildReportViewHtml(partialRun, "vi", false);
    assert.match(partialHtml, /QA · Kiểm thử \(0\/0\)/);
    assert.match(partialHtml, /Legacy report without arrays/);
    assert.doesNotMatch(partialHtml, /style="/);
    assert.doesNotMatch(partialHtml, /[—―–]/);

    const richRun = {
      ...partialRun,
      qaReport: {
        verdict: "FAIL",
        round: 2,
        summary: "Retest found one remaining defect",
        testsRun: [
          { name: "empty payload", command: "node --test", passed: false, details: "exit 1" },
        ],
        defects: [
          {
            id: "QA-2",
            severity: "major",
            area: "src/parser.ts",
            reproSteps: "Pass null",
            expected: "Returns fallback",
            actual: "Throws TypeError",
            suggestedFix: "Guard null input before trim()",
          },
        ],
        edgeCasesChecked: [],
        executedAt: "2026-12-31T00:00:45Z",
      },
    };

    const richHtml = buildReportViewHtml(richRun, "vi", false);
    assert.match(richHtml, /QA · Kiểm thử \(0\/1\)/);
    assert.match(richHtml, /Vòng 2/);
    assert.match(richHtml, /Đề xuất sửa: Guard null input before trim\(\)/);
    assert.doesNotMatch(richHtml, /style="/);
    assert.doesNotMatch(richHtml, /[—―–]/);
  });

  it("renders redesigned report tab with KPI strip, legacy dedupe, safe markdown excerpt, smart collapse, short paths, and note tags", async () => {
    const { buildReportViewHtml } = await loadBundledModule("webview/harness/templates.ts");

    const t1Summary =
      "Đã hoàn thành T1-qa-core: (1) Export hasUnresolvedQaFailure trong verifyAndReviewStages.ts theo đúng bảng chân trị (a)-(d). (2) Sửa nhánh hội tụ runReviewStage gọi trực tiếp runQaTesterStage khi stale=true. (3) Tách qaRoundsCompleted khỏi bộ đếm vòng qua resolveNextQaRoundAndId để không đè node cũ.";
    const t2Summary =
      "Đã hoàn thành toàn bộ yêu cầu T2-guard-ui: (1) Sửa ensureHarnessHookInstalled trong src/orchestrator/hookManager.ts để không ghi đè guard script mới. (2) Bổ sung 3 unit test hành vi trong tests/hookManager.test.mjs.";
    const longAudit =
      "Nghiệm thu 3 tầng ĐẠT (PASS). Tầng 1: Toàn bộ 9/9 tiêu chí kiểm chứng máy trong spec.json đều đạt exit code 0 (unit tests dagScheduler 7/7, harnessInline 8/8, hookManager 6/6). Tầng 2: Chỉ 9 tệp nằm đúng trong changeLocations đã duyệt được chỉnh sửa; 0 vi phạm ranh giới hay luật an toàn. Tầng 3: Kiểm tra diff thực tế xác nhận bảng chân trị hasUnresolvedQaFailure, cơ chế gọi trực tiếp delta re-test khi stale, reset stagnation khi có thay đổi file, chặn G8 fast-pass khi QA còn rủi ro. Lưu ý theo R5: tệp .agents/scripts/agy-harness-guard.js trong working tree đang bị ghi đè lùi so với HEAD.";
    const longRequest =
      "Kiểm tra lại harness, nghiên cứu cli có vai trò tester tôi vừa thêm trong commit mới nhất. Từ đó đánh giá xem có sai, lỗi gì không. Sửa nếu cần và đảm bảo toàn bộ test cùng báo cáo cuối dễ đọc hơn trên sidebar hẹp.";

    const legacyDenseRun = {
      runId: "run-1798822150277-test",
      workspaceRoot: "/ws",
      originalRequest: longRequest,
      attachments: [
        {
          kind: "image",
          name: "01-image.png",
          path: ".agy-run/run-1798822150277-test/attachments/01-image.png",
          mimeType: "image/png",
          previewDataUrl: "data:image/png;base64,BBBB",
        },
      ],
      flowTier: "large",
      stage: "COMPLETED",
      milestones: [],
      tasks: [],
      agents: [],
      reviewRound: 1,
      maxReviewRounds: 2,
      specRound: 1,
      evidence: [
        { acId: "R1-AC1", requirementId: "R1", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
        { acId: "R2-AC1", requirementId: "R2", how: "command", passed: true, exitCode: 0, outputSummary: "ok", checkedAt: "" },
      ],
      escalations: [],
      touchedFiles: ["src/orchestrator/scheduler/verifyAndReviewStages.ts", "src/shared/runReport.ts"],
      usage: { inputTokens: 1000, outputTokens: 200, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 1200 },
      createdAt: "2027-01-01T16:49:10Z",
      updatedAt: "2027-01-01T17:01:43Z",
      finalReport: {
        generatedAt: "2027-01-01T17:01:43Z",
        outcome: "completed",
        headline: "Hoàn thành 2/2 việc · 2 file thay đổi · Kiểm thử 2/2",
        triageLabel: "Điều tra nguyên nhân lỗi (Luồng chuẩn)",
        executiveSummary: `${longAudit}\n\n${t1Summary}\n\n${t2Summary}`,
        rootCauseOrAnalysis: "Phân tích gốc của run cũ",
        scopeGoals: ["Mục tiêu 1", "Mục tiêu 2"],
        acceptanceSummary: longAudit,
        intentCheck: "Khớp hoàn toàn yêu cầu gốc",
        deliverableExcerpt: {
          file: "docs/summary/audit-result.md",
          preview: "## Tổng quan\n- Mục **quan trọng**\n- Link [xấu](javascript:alert(1))\n<script>alert(1)</script>\n```js\nconst ok = true;\n```",
        },
        workDone: [
          {
            taskId: "T1-qa-core",
            title: "Sửa lõi QA",
            role: "worker",
            status: "completed",
            summary: t1Summary,
            changedFiles: ["src/orchestrator/scheduler/verifyAndReviewStages.ts"],
          },
          {
            taskId: "T2-guard-ui",
            title: "Chống downgrade guard",
            role: "worker",
            status: "completed",
            summary: t2Summary,
            changedFiles: ["src/orchestrator/hookManager.ts"],
          },
        ],
        changedFiles: ["src/orchestrator/scheduler/verifyAndReviewStages.ts", "src/shared/runReport.ts"],
        verification: { total: 2, passed: 2, failed: 0, failedItems: [] },
        issuesAndNotes: ["[T1-qa-core] Ghi chú ngắn gọn", "Ghi chú không có tag"],
        markdownPath: "report.md",
      },
    };

    const html = buildReportViewHtml(legacyDenseRun, "vi", false);

    // 1) KPI strip renders tasks, files, checks, and omits QA when qaReport is absent
    assert.match(html, /class="h-report-kpi-grid"/);
    assert.match(html, />Công việc<[\s\S]*?>2\/2</);
    assert.match(html, />File thay đổi<[\s\S]*?>2</);
    assert.match(html, />Kiểm tra máy<[\s\S]*?>2\/2</);
    assert.doesNotMatch(html, />QA<\/span>/);

    // 2) Callout deduplicates verbatim task summaries from executiveSummary and formats bullets + details
    const calloutChunk = html.match(/<div class="h-report-callout[\s\S]*?<!--?[\s\S]*?|<div class="h-report-callout[\s\S]*?<\/div>\s*<section class="h-report-sec">/)?.[0] || "";
    assert.ok(calloutChunk.length > 0);
    assert.doesNotMatch(calloutChunk, /Export hasUnresolvedQaFailure/);
    assert.doesNotMatch(calloutChunk, /ensureHarnessHookInstalled/);
    assert.match(calloutChunk, /class="h-report-bullet-list"/);
    assert.match(calloutChunk, /<details class="h-report-more">/);
    assert.doesNotMatch(calloutChunk, /<details class="h-report-more" open/);
    assert.match(calloutChunk, /Đối chiếu yêu cầu gốc/);

    // 3) Request sits below callout, collapses when > 160 chars, and keeps attachments visible outside details
    const calloutPos = html.indexOf('class="h-report-callout');
    const reqPos = html.indexOf("Yêu cầu gốc &amp; Đính kèm");
    assert.ok(calloutPos > 0 && reqPos > calloutPos);
    const reqDetailsMatch = html.match(/<details class="h-report-sec-details">[\s\S]*?Yêu cầu gốc &amp; Đính kèm[\s\S]*?<\/details>([\s\S]*?)<\/section>/);
    assert.ok(reqDetailsMatch);
    assert.match(reqDetailsMatch[1], /data-h-preview-img="data:image\/png;base64,BBBB"/);

    // 4) Deliverable excerpt uses safe markdown rendering (XSS escaped, javascript: stripped)
    assert.match(html, /class="h-report-excerpt"><h2>Tổng quan<\/h2>/);
    assert.match(html, /<strong>quan trọng<\/strong>/);
    assert.doesNotMatch(html, /<script>/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(html, /href="javascript:/i);
    assert.match(html, /class="code-block"/);

    // 5) Long task summary collapsed in details; long file path shortened while full path kept in title & data-h-open-ws-file
    assert.match(html, /data-h-open-ws-file="src\/orchestrator\/scheduler\/verifyAndReviewStages\.ts"/);
    assert.match(html, /title="src\/orchestrator\/scheduler\/verifyAndReviewStages\.ts"/);
    assert.match(html, /\.\.\.\/scheduler\/verifyAndReviewStages\.ts/);

    // 6) Machine checks collapsed when all pass
    const verifyPassMatch = html.match(/<details class="h-report-sec h-report-sec-details"( open)?>\s*<summary[^>]*>\s*<span class="h-report-sec-title">Kiểm tra máy \(2\/2\)/);
    assert.ok(verifyPassMatch);
    assert.equal(verifyPassMatch[1], undefined);

    // 7) Scope collapsed by default & [id] note rendered as compact tag
    assert.match(html, /<details class="h-report-sec h-report-sec-details h-report-scope-details">/);
    assert.match(html, /class="h-report-note-tag">T1-qa-core<\/span>/);

    // 8) Zero inline styles & zero long dashes
    assert.doesNotMatch(html, /style="/);
    assert.doesNotMatch(html, /[—―–]/);

    // 9) When any machine check fails or QA is stale/PASS/FAIL, verify auto-open rules and QA KPI cell
    const failingRun = {
      ...legacyDenseRun,
      evidence: [
        { acId: "R1-AC1", requirementId: "R1", how: "command", passed: false, exitCode: 1, outputSummary: "boom", checkedAt: "" },
      ],
      finalReport: {
        ...legacyDenseRun.finalReport,
        verification: { total: 1, passed: 0, failed: 1, failedItems: [{ acId: "R1-AC1", exitCode: 1, summary: "boom" }] },
      },
      qaReport: {
        verdict: "PASS",
        summary: "All tests passed",
        testsRun: [{ name: "unit", command: "npm test", passed: true }],
        defects: [],
        edgeCasesChecked: [],
        executedAt: "2027-01-01T17:00:00Z",
      },
    };
    const failHtml = buildReportViewHtml(failingRun, "vi", false);
    assert.match(failHtml, />QA<\/span>\s*<span class="h-report-kpi-val">PASS · 1\/1<\/span>/);
    const verifyFailMatch = failHtml.match(/<details class="h-report-sec h-report-sec-details" open>\s*<summary[^>]*>\s*<span class="h-report-sec-title">Kiểm tra máy \(0\/1\)/);
    assert.ok(verifyFailMatch);
    const qaPassMatch = failHtml.match(/<details class="h-report-sec h-report-sec-details h-report-qa-sec"( open)?>/);
    assert.ok(qaPassMatch);
    assert.equal(qaPassMatch[1], undefined);

    const staleQaHtml = buildReportViewHtml(
      { ...failingRun, qaReport: { ...failingRun.qaReport, stale: true } },
      "vi",
      false
    );
    assert.match(staleQaHtml, /<details class="h-report-sec h-report-sec-details h-report-qa-sec" open>/);
    assert.doesNotMatch(failHtml, /style="/);
    assert.doesNotMatch(failHtml, /[—―–]/);
  });
});
