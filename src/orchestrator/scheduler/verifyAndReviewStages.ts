import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_PERMISSION_POLICY,
  resolveEffectiveFilePermissions,
} from "../../shared/permissionPolicy.js";
import { writeJsonAtomic } from "../hookManager.js";
import {
  filterFindingsWithEvidence,
  resolveEffectiveComplexity,
} from "../specValidator.js";
import type {
  QaTestDefect,
  QaTestExecution,
  QaTestReport,
  ReviewFinding,
  RunState,
  TaskRuntimeState,
} from "../types.js";
import type { SchedulerContext } from "./agentState.js";
import { formatRunAttachmentsBlock } from "./attachments.js";
import {
  ACCEPTANCE_JSON_SCHEMA,
  QA_TESTER_JSON_SCHEMA,
  REVIEW_JSON_SCHEMA,
  TERMINAL_OR_PAUSED_STAGES,
  shouldRunQaTester,
} from "./schemas.js";

export async function runQaTesterStage(
  ctx: SchedulerContext,
  state: RunState,
  testerModel: string
): Promise<boolean> {
  if (!shouldRunQaTester(state) || state.qaReport) {
    return true;
  }
  const qaId = "qa-tester";
  ctx.upsertAgent(state, {
    id: qaId,
    role: "tester",
    title: "QA · Test Engineer",
    waveIndex: 85,
    waveLabel: ctx.escCopy("QA Testing", "QA · Kiểm thử", "QA テスト"),
    model: testerModel,
    dependsOn: [],
    ownedPaths: ["read-only"],
    directiveSummary: ctx.escCopy(
      `Independent QA testing & edge-case verification (${state.touchedFiles.length} file(s))`,
      `Kiểm thử QA độc lập & dò edge-case (${state.touchedFiles.length} file)`,
      `独立 QA テスト・エッジケース検証 (${state.touchedFiles.length} ファイル)`
    ),
    status: "running",
  });
  ctx.recordMilestone(
    state,
    "spawn",
    ctx.escCopy(
      "QA Test Engineer started independent testing...",
      "QA · Kiểm thử đang chạy kiểm thử độc lập...",
      "QA テスト担当が独立テストを開始しました..."
    )
  );
  ctx.recordActivity(state, qaId, "info", "Running independent QA testing...", "active", true);

  const attachmentsBlock = formatRunAttachmentsBlock(state.attachments);
  const goalsList = (state.spec?.goals || []).map((g) => `- ${g}`).join("\n");
  const evSummary = JSON.stringify(
    (state.evidence || []).map((e) => ({
      acId: e.acId,
      passed: e.passed,
      exitCode: e.exitCode,
      outputSummary: e.passed ? undefined : (e.outputSummary || "").slice(-240),
    }))
  );
  const prompt = [
    ctx.languageRuleBlock(),
    `Act as an independent QA / Test Engineer (read-only on source code).`,
    `Original user request (verbatim): ${state.originalRequest}`,
    attachmentsBlock,
    goalsList ? `Spec goals:\n${goalsList}` : "",
    `Touched files: ${state.touchedFiles.join(", ")}`,
    `Machine verification evidence: ${evSummary}`,
    `Your mission:`,
    `1. Verify the original user request / bug reproduction end-to-end against actual behavior (not just static grep).`,
    `2. Run real build/unit/integration tests or quick read-only repro scripts (e.g. node -e, dotnet test, pytest, npm test) without editing workspace source files or leaving temp files in the repository.`,
    `3. Probe edge cases, negative inputs, boundary conditions, and potential regressions across the modified modules.`,
    `4. Return structured JSON matching the schema (verdict, summary, testsRun, defects, edgeCasesChecked). Set verdict="FAIL" whenever any real test fails or any blocker/major defect is found.`,
    `STRICT RULES: Do NOT edit/create/delete any workspace files. Do NOT write under .agy-run/ or .git/. Do NOT use shell output redirection ('>'/'>>') to $env:TEMP.`,
  ]
    .filter(Boolean)
    .join("\n");

  const res = await ctx.runner.run({
    workspaceRoot: ctx.options.workspaceRoot,
    runId: state.runId,
    taskId: qaId,
    prompt,
    model: testerModel,
    configuredCliPath: ctx.options.configuredCliPath,
    jsonSchema: QA_TESTER_JSON_SCHEMA,
    activeToolTimeoutMs: 10 * 60 * 1000,
    maxWallTimeMs: 15 * 60 * 1000,
    onEvent: ctx.createWorkerEventHandler(state, qaId),
    onPid: (pid) => ctx.attachAgentPid(state, qaId, pid),
  });
  ctx.addUsage(state, res.usage, testerModel);

  if (ctx.manuallyStoppedTasks.delete(`${state.runId}::${qaId}`)) {
    ctx.finishAgent(
      state,
      qaId,
      "stopped",
      res.usage.totalTokens,
      ctx.escCopy("Stopped by user", "Đã dừng", "停止済")
    );
    if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
      state.activeWorker = undefined;
      ctx.setStage(state, "STOPPED");
    } else {
      ctx.saveState(state);
    }
    return false;
  }
  if (ctx.isStopped(state.runId)) {
    ctx.finishAgent(state, qaId, "stopped", res.usage.totalTokens);
    ctx.saveState(state);
    return false;
  }
  if (res.quotaExceeded) {
    const msg = ctx.handleQuotaExceededNotice(res.error);
    ctx.finishAgent(
      state,
      qaId,
      "stopped",
      res.usage.totalTokens,
      ctx.escCopy("Quota paused", "Hết hạn mức", "クォータ上限")
    );
    state.activeWorker = undefined;
    state.lastError = msg;
    ctx.setStage(state, "PAUSED_QUOTA");
    return false;
  }
  if (res.timedOut || res.exitCode !== 0 || !res.structuredOutput) {
    const errMsg =
      res.error ||
      ctx.escCopy(
        "QA tester failed or returned invalid JSON.",
        "QA tester gặp lỗi hoặc trả về JSON không hợp lệ.",
        "QA テスト担当が失敗したか不正な JSON を返しました。"
      );
    ctx.recordAgentError(state, qaId, errMsg);
    ctx.finishAgent(state, qaId, "failed", res.usage.totalTokens, errMsg.slice(0, 120));
    ctx.appendLedger(state.runId, `QA tester did not complete (continuing to review): ${errMsg}`);
    ctx.saveState(state);
    return true;
  }

  const raw = res.structuredOutput as Partial<QaTestReport>;
  const testsRun: QaTestExecution[] = Array.isArray(raw.testsRun)
    ? raw.testsRun.map((tr) => ({
        name: String(tr?.name || "test"),
        command: tr?.command ? String(tr.command) : undefined,
        passed: Boolean(tr?.passed),
        details: String(tr?.details || ""),
      }))
    : [];
  const defects: QaTestDefect[] = Array.isArray(raw.defects)
    ? raw.defects.map((d, idx) => ({
        id: String(d?.id || `QA-${idx + 1}`),
        severity:
          d?.severity === "blocker" || d?.severity === "major" || d?.severity === "minor"
            ? d.severity
            : "major",
        area: String(d?.area || "general"),
        reproSteps: String(d?.reproSteps || ""),
        expected: String(d?.expected || ""),
        actual: String(d?.actual || ""),
        suggestedFix: d?.suggestedFix ? String(d.suggestedFix) : undefined,
      }))
    : [];
  const edgeCasesChecked = Array.isArray(raw.edgeCasesChecked)
    ? raw.edgeCasesChecked.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  const qaReport: QaTestReport = {
    verdict: raw.verdict === "FAIL" ? "FAIL" : "PASS",
    summary: String(raw.summary || "").trim(),
    testsRun,
    defects,
    edgeCasesChecked,
    executedAt: new Date().toISOString(),
  };
  state.qaReport = qaReport;

  const blockingDefects = defects.filter(
    (d) => d.severity === "blocker" || d.severity === "major"
  );
  for (const d of blockingDefects) {
    ctx.recordAgentError(
      state,
      qaId,
      `[${d.severity}] ${d.area}: ${d.actual}${d.expected ? ` (expected: ${d.expected})` : ""}`
    );
  }
  const passedCount = testsRun.filter((t) => t.passed).length;
  const summaryLabel =
    blockingDefects.length > 0
      ? ctx.escCopy(
          `${blockingDefects.length} defect(s) found`,
          `${blockingDefects.length} lỗi cần sửa`,
          `要修正 ${blockingDefects.length} 件`
        )
      : qaReport.verdict === "FAIL"
      ? ctx.escCopy(
          `QA failed (${passedCount}/${testsRun.length} test(s))`,
          `Chưa đạt (${passedCount}/${testsRun.length} test)`,
          `不合格 (${passedCount}/${testsRun.length} テスト)`
        )
      : ctx.escCopy(
          `Passed (${passedCount}/${testsRun.length} test(s))`,
          `Đạt (${passedCount}/${testsRun.length} test)`,
          `合格 (${passedCount}/${testsRun.length} テスト)`
        );
  ctx.finishAgent(state, qaId, "completed", res.usage.totalTokens, summaryLabel);
  ctx.writeSharedBriefing(state);
  ctx.appendLedger(
    state.runId,
    `QA tester completed: verdict=${qaReport.verdict}, tests=${passedCount}/${testsRun.length}, blockingDefects=${blockingDefects.length}.`
  );
  ctx.saveState(state);
  return true;
}

export async function runReviewStage(
  ctx: SchedulerContext,
  state: RunState,
  workerModel: string,
  reviewerModel: string
): Promise<boolean> {
  const latestAcceptorRevise = [...(state.escalations || [])]
    .reverse()
    .find((e) => e.id.startsWith("esc-acc-"));
  const acceptorNote = latestAcceptorRevise
    ? `\nPrior Final Acceptor REVISE feedback (must address):\n${latestAcceptorRevise.message.slice(0, 1200)}`
    : "";
  let reviewerConvId: string | undefined;
  for (let round = state.reviewRound + 1; round <= state.maxReviewRounds; round++) {
    if (ctx.isStopped(state.runId)) return false;
    state.reviewRound = round;
    ctx.saveState(state);

    const attachmentsBlock = formatRunAttachmentsBlock(state.attachments);
    const isWarmReview = Boolean(reviewerConvId && round > 1);
    const qaSummaryBlock = ctx.formatQaReportSummaryForPrompt(state.qaReport);
    const prompt = [
      ctx.languageRuleBlock(),
      isWarmReview
        ? `Execute converge-review round ${round} (delta re-check). Verify prior findings are resolved and check only newly modified lines.`
        : `Execute converge-review round ${round}. Focus on touched files and machine evidence.`,
      `Touched files: ${state.touchedFiles.join(", ")}`,
      `Evidence summary: ${JSON.stringify(state.evidence.map((e) => ({ acId: e.acId, passed: e.passed, exitCode: e.exitCode, outputSummary: e.passed ? undefined : (e.outputSummary || "").slice(-240) })))}`,
      qaSummaryBlock,
      attachmentsBlock,
      acceptorNote,
      qaSummaryBlock
        ? `If the QA Test Engineer reported any failing tests or blocker/major defects above, verify each one against the current code and include unresolved defects in 'findings' so the fixer resolves them.`
        : "",
      `When UI or user-facing text is modified, flag stereotypical AI traits as 'major': em-dashes ('—'/'―') in copy/UI text, colored border-left accent stripes on cards, gratuitous purple/neon gradients, glowing shadows, overly rounded bubble cards, or excessive box-inside-box nesting.`,
      `If workspace code cleanly implements a requirement (e.g. reuses shared constants/helpers cleanly) and a failed machine AC in Evidence is strictly a false-positive brittle grep/literal check rather than a real defect, record it in 'falsePositiveAcs' with exact targetFile & verificationEvidence instead of asking the fixer to degrade code quality.`,
      `Return ONLY real blocker/major/minor findings with concrete file evidence.`,
      `Do NOT use shell output redirection ('>'/'>>') or write temp files to $env:TEMP; run 'git diff -- <file>' or 'read_file' directly so HARNESS_GUARD does not block.`,
    ].filter(Boolean).join("\n");

    const revId = `review-r${round}`;
    ctx.upsertAgent(state, {
      id: revId,
      role: "code_reviewer",
      title: `Code Reviewer (r${round})`,
      waveIndex: 100 + (round - 1) * 2,
      waveLabel: ctx.escCopy(`Review (r${round})`, `Kiểm tra (vòng ${round})`, `レビュー (r${round})`),
      model: reviewerModel,
      dependsOn: [],
      ownedPaths: state.touchedFiles,
      directiveSummary: ctx.escCopy(
        `Convergent code review round ${round} (${state.touchedFiles.length} file(s))`,
        `Review code vòng ${round} (${state.touchedFiles.length} file)`,
        `コードレビュー r${round} (${state.touchedFiles.length} ファイル)`
      ),
      status: "running",
    });
    ctx.recordMilestone(state, "spawn", ctx.escCopy(`Code Reviewer started (round ${round})`, `Code Reviewer đang kiểm tra (vòng ${round})`, `Code Reviewer 開始 (r${round})`));
    ctx.recordActivity(state, revId, "info", `Review round ${round}/${state.maxReviewRounds}...`, "active", true);
    const rev = await ctx.runner.run({
      workspaceRoot: ctx.options.workspaceRoot,
      runId: state.runId,
      taskId: revId,
      prompt,
      model: reviewerModel,
      configuredCliPath: ctx.options.configuredCliPath,
      resumeConversationId: reviewerConvId,
      jsonSchema: REVIEW_JSON_SCHEMA,
      maxWallTimeMs: 8 * 60 * 1000,
      onEvent: ctx.createWorkerEventHandler(state, revId),
      onPid: (pid) => ctx.attachAgentPid(state, revId, pid),
    });
    if (rev.conversationId && rev.exitCode === 0 && !rev.timedOut && !rev.quotaExceeded) {
      reviewerConvId = rev.conversationId;
    }
    ctx.addUsage(state, rev.usage, reviewerModel);
    if (ctx.manuallyStoppedTasks.delete(`${state.runId}::${revId}`)) {
      state.reviewRound = round - 1;
      ctx.finishAgent(state, revId, "stopped", rev.usage.totalTokens, ctx.escCopy("Stopped by user", "Đã dừng", "停止済"));
      if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
        state.activeWorker = undefined;
        ctx.setStage(state, "STOPPED");
      } else {
        ctx.saveState(state);
      }
      return false;
    }
    if (ctx.isStopped(state.runId)) {
      state.reviewRound = round - 1;
      ctx.finishAgent(state, revId, "stopped", rev.usage.totalTokens);
      ctx.saveState(state);
      return false;
    }

    if (rev.quotaExceeded) {
      state.reviewRound = round - 1;
      const msg = ctx.handleQuotaExceededNotice(rev.error);
      ctx.finishAgent(
        state,
        revId,
        "stopped",
        rev.usage.totalTokens,
        ctx.escCopy("Quota paused", "Hết hạn mức", "クォータ上限")
      );
      state.activeWorker = undefined;
      state.lastError = msg;
      ctx.setStage(state, "PAUSED_QUOTA");
      return false;
    }
    if (rev.timedOut || rev.exitCode !== 0 || !rev.structuredOutput) {
      const errMsg =
        rev.error ||
        ctx.escCopy(
          "Code reviewer failed or returned invalid JSON.",
          "Code reviewer lỗi hoặc trả về JSON không hợp lệ.",
          "Code Reviewer が失敗したか不正な JSON を返しました。"
        );
      ctx.finishAgent(state, revId, "failed", rev.usage.totalTokens, errMsg);
      ctx.appendLedger(state.runId, `Review round ${round} failed: ${errMsg}`);
      ctx.recordActivity(state, revId, "error", errMsg, "error", true);
      if (round >= state.maxReviewRounds) {
        const revFailTitle = ctx.escCopy(
          `Code review failed after ${state.maxReviewRounds} rounds`,
          `Code review gặp lỗi sau ${state.maxReviewRounds} vòng`,
          `コードレビューが ${state.maxReviewRounds} 回失敗しました`
        );
        state.escalations.push({
          id: `esc-rev-${Date.now()}`,
          runId: state.runId,
          taskId: revId,
          kind: "max_rounds",
          title: revFailTitle,
          message: errMsg,
          options: [
            ctx.escCopy("Resume", "Tiếp tục", "再開"),
            ctx.escCopy("Abort", "Hủy", "中止"),
          ],
          createdAt: new Date().toISOString(),
        });
        state.activeWorker = undefined;
        state.lastError = errMsg;
        state.phaseDetail = revFailTitle.slice(0, 140);
        ctx.setStage(state, "WAITING_USER");
        return false;
      }
      continue;
    }
    const structured = rev.structuredOutput as {
      findings?: ReviewFinding[];
      falsePositiveAcs?: Array<{
        acId?: string;
        targetFile?: string;
        reason?: string;
        verificationEvidence?: string;
      }>;
    };
    const rawFindings = structured?.findings || [];
    const { kept } = filterFindingsWithEvidence(rawFindings, ctx.options.workspaceRoot);
    const blocking = kept.filter((f) => f.severity === "blocker" || f.severity === "major");

    // If reviewer has 0 blocking code findings and verifies failing ACs are purely brittle regex false-positives
    // with real existing file + evidence, mark those equivalent ACs passed so review doesn't loop forever.
    const rawFalsePositives = Array.isArray(structured?.falsePositiveAcs)
      ? structured.falsePositiveAcs
      : [];
    const verifiedFpByAcId = new Map<
      string,
      { targetFile: string; reason: string; verificationEvidence: string }
    >();
    for (const fp of rawFalsePositives) {
      const acId = String(fp?.acId || "").trim();
      const targetFile = String(fp?.targetFile || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
      const reason = String(fp?.reason || "").trim();
      const verificationEvidence = String(fp?.verificationEvidence || "").trim();
      if (!acId || !targetFile || reason.length < 4 || verificationEvidence.length < 8) continue;
      const absTarget = path.resolve(ctx.options.workspaceRoot, targetFile);
      const relCheck = path.relative(path.resolve(ctx.options.workspaceRoot), absTarget);
      const insideWs = !relCheck.startsWith("..") && !path.isAbsolute(relCheck);
      if (insideWs && fs.existsSync(absTarget)) {
        verifiedFpByAcId.set(acId, { targetFile, reason, verificationEvidence });
      }
    }
    if (blocking.length === 0 && verifiedFpByAcId.size > 0) {
      let updatedAny = false;
      state.verifiedFalsePositiveAcs = state.verifiedFalsePositiveAcs || {};
      for (const ev of state.evidence) {
        if (!ev.passed && verifiedFpByAcId.has(ev.acId)) {
          const fp = verifiedFpByAcId.get(ev.acId)!;
          ev.passed = true;
          ev.exitCode = 0;
          ev.outputSummary = `[VERIFIED_EQUIVALENT_BY_REVIEW] ${fp.reason} (${fp.verificationEvidence.slice(0, 220)})`;
          let targetHash: string | undefined;
          try {
            const absFpTarget = path.resolve(ctx.options.workspaceRoot, fp.targetFile);
            if (fs.statSync(absFpTarget).isFile()) {
              targetHash = crypto.createHash("sha256").update(fs.readFileSync(absFpTarget)).digest("hex");
            }
          } catch {
            targetHash = undefined;
          }
          state.verifiedFalsePositiveAcs[ev.acId] = {
            targetFile: fp.targetFile,
            targetHash,
            reason: fp.reason,
            verificationEvidence: fp.verificationEvidence,
          };
          updatedAny = true;
        }
      }
      if (updatedAny) {
        ctx.appendLedger(
          state.runId,
          `Review round ${round} verified false-positive brittle AC(s) as equivalent: ${Array.from(verifiedFpByAcId.keys()).join(", ")}.`
        );
        ctx.saveState(state);
      }
    }

    const machineFailed = state.evidence.some((e) => !e.passed);
    const mustReqIds = new Set(
      (state.spec?.requirements || [])
        .filter((r) => r.priority === "must")
        .map((r) => r.id)
    );
    const mustMachineFailed = state.evidence.some(
      (e) =>
        !e.passed &&
        (e.how === "command" || e.how === "static") &&
        mustReqIds.has(e.requirementId)
    );

    if (blocking.length === 0 && !machineFailed) {
      ctx.finishAgent(
        state,
        revId,
        "completed",
        rev.usage.totalTokens,
        ctx.escCopy("No critical issues", "Không có vấn đề", "問題なし")
      );
      ctx.appendLedger(state.runId, `Review converged at round ${round} (0 blocker/major, machine checks passed).`);
      return true;
    }

    if (blocking.length === 0 && !mustMachineFailed && state.flowTier === "small") {
      ctx.finishAgent(
        state,
        revId,
        "completed",
        rev.usage.totalTokens,
        ctx.escCopy("No critical issues", "Không có vấn đề", "問題なし")
      );
      ctx.appendLedger(state.runId, `Small-tier review converged at round ${round} with 0 blocking issues (non-must check warning logged).`);
      return true;
    }

    if (round >= state.maxReviewRounds) {
      const failedAcLines = state.evidence
        .filter((e) => !e.passed)
        .map(
          (e) =>
            `- [${e.acId}] (exit=${e.exitCode ?? 1}): ${(e.outputSummary || "").trim().slice(-200)}`
        );
      const revNode = state.agents?.find((a) => a.id === revId);
      if (blocking.length === 0 && failedAcLines.length > 0) {
        for (const line of failedAcLines) {
          ctx.recordAgentError(state, revId, line.replace(/^- /, ""));
        }
        const summary = ctx.escCopy(
          `${failedAcLines.length} check(s) failing`,
          `Chưa đạt ${failedAcLines.length} kiểm tra`,
          `未達チェック ${failedAcLines.length} 件`
        );
        if (revNode) {
          revNode.currentActivity = summary;
          revNode.resultSummary = summary;
        }
        ctx.finishAgent(state, revId, "needs_coordinator", rev.usage.totalTokens);
        if (revNode) {
          revNode.currentActivity = summary;
          revNode.resultSummary = summary;
        }
      } else {
        for (const bf of blocking) {
          ctx.recordAgentError(state, revId, `[${bf.severity}] ${bf.file || ""}: ${bf.message}`);
        }
        ctx.finishAgent(
          state,
          revId,
          "needs_coordinator",
          rev.usage.totalTokens,
          ctx.escCopy(`${blocking.length} issue(s)`, `${blocking.length} điểm cần sửa`, `要修正 ${blocking.length} 件`)
        );
      }
      const revLimitTitle = ctx.escCopy(
        `Code review reached limit (${state.maxReviewRounds} rounds)`,
        `Code review đạt giới hạn (${state.maxReviewRounds} vòng)`,
        `コードレビューが上限 (${state.maxReviewRounds} 回) に達しました`
      );
      const escalationMessage =
        blocking.length > 0
          ? blocking.map((b) => `- [${b.severity}] ${b.file || ""}: ${b.message}`).join("\n")
          : failedAcLines.length > 0
          ? failedAcLines.join("\n")
          : ctx.escCopy("Tests/build failed.", "Test/build thất bại.", "テスト/ビルドが失敗しています。");
      state.escalations.push({
        id: `esc-rev-${Date.now()}`,
        runId: state.runId,
        taskId: revId,
        kind: "max_rounds",
        title: revLimitTitle,
        message: escalationMessage,
        options: [
          ctx.escCopy("Resume", "Tiếp tục", "再開"),
          ctx.escCopy("Abort", "Hủy", "中止"),
        ],
        createdAt: new Date().toISOString(),
      });
      state.activeWorker = undefined;
      state.phaseDetail = revLimitTitle.slice(0, 140);
      ctx.setStage(state, "WAITING_USER");
      return false;
    }

    // Auto-fix round: allow full workspace when workspace EDIT is enabled (running solo)
    const fixPerms = resolveEffectiveFilePermissions(
      ctx.options.callbacks?.getPermissionPolicy?.() ?? DEFAULT_PERMISSION_POLICY
    );
    const allowWorkspaceFiles = fixPerms.workspaceEdit;
    if (!allowWorkspaceFiles && state.touchedFiles.length === 0) {
      ctx.finishAgent(
        state,
        revId,
        "needs_coordinator",
        rev.usage.totalTokens,
        ctx.escCopy(`${blocking.length} issue(s)`, `${blocking.length} điểm cần sửa`, `要修正 ${blocking.length} 件`)
      );
      const revScopeTitle = ctx.escCopy(
        "Review found issues with no modified files",
        "Kiểm tra phát hiện lỗi nhưng chưa có file nào được sửa",
        "変更ファイルがない状態でレビュー指摘が見つかりました"
      );
      const failedAcLinesScope = state.evidence
        .filter((e) => !e.passed)
        .map((e) => `- [${e.acId}] (exit=${e.exitCode ?? 1}): ${(e.outputSummary || "").trim().slice(-200)}`);
      state.escalations.push({
        id: `esc-rev-scope-${Date.now()}`,
        runId: state.runId,
        taskId: revId,
        kind: "requirement_conflict",
        title: revScopeTitle,
        message:
          blocking.map((b) => `- [${b.severity}] ${b.file || ""}: ${b.message}`).join("\n") ||
          failedAcLinesScope.join("\n") ||
          "Checks failed.",
        options: [
          ctx.escCopy("Resume", "Tiếp tục", "再開"),
          ctx.escCopy("Abort", "Hủy", "中止"),
        ],
        createdAt: new Date().toISOString(),
      });
      state.activeWorker = undefined;
      state.phaseDetail = revScopeTitle.slice(0, 140);
      ctx.setStage(state, "WAITING_USER");
      return false;
    }

    const failedAcCount = state.evidence.filter((e) => !e.passed).length;
    const revFixSummary =
      blocking.length > 0
        ? ctx.escCopy(`${blocking.length} issue(s) to fix`, `${blocking.length} điểm cần sửa`, `要修正 ${blocking.length} 件`)
        : ctx.escCopy(`Fixing ${failedAcCount} failing check(s)`, `Đang sửa ${failedAcCount} kiểm tra lỗi`, `失敗チェック ${failedAcCount} 件を修正中`);
    ctx.finishAgent(
      state,
      revId,
      "completed",
      rev.usage.totalTokens,
      revFixSummary
    );
    const baseFixId = `fix-r${round}`;
    let fixTaskId = baseFixId;
    let fixSuffix = 2;
    while (state.tasks.some((t) => t.task.id === fixTaskId)) {
      fixTaskId = `${baseFixId}-a${fixSuffix++}`;
    }
    const fixTask: TaskRuntimeState = {
      task: {
        id: fixTaskId,
        title: `Fix findings from review round ${round}`,
        role: "fix",
        requirementIds: state.spec?.requirements.map((r) => r.id) || [],
        dependsOn: [],
        ownedPaths: allowWorkspaceFiles ? ["**"] : state.touchedFiles,
        forbiddenPaths: [],
        brief: [
          "Fix ONLY these blocking findings and failing checks:",
          "NEVER edit or create files under .agy-run/ or .git/ (HARNESS_GUARD strictly blocks all control-plane writes). Fix every real code/logic defect and genuine missing requirement in workspace source files, then return status='DONE' (NOT 'BLOCKED') even if an old regex/encoding check in spec.json still fails in your shell; note any brittle/false-positive spec.json checks in 'risks' so the Orchestrator UTF-8 runner and next Code Review round can verify and resolve them without rolling back your fixes.",
          ...blocking.map((b) => `- [${b.severity}] ${b.file || ""}:${b.line || ""} ${b.message} -> ${b.fix}`),
          ...state.evidence.filter((e) => !e.passed).map((e) => `- [FAILED ${e.acId}] ${e.outputSummary.slice(-300)}`),
        ].join("\n"),
      },
      waveIndex: 1000 + round,
      status: "pending",
      attempts: 0,
      changedFiles: [],
      tokensUsed: 0,
    };
    state.tasks.push(fixTask);
    const fixed = await ctx.executeSingleTask(
      state,
      fixTask,
      fixTask.task.ownedPaths,
      workerModel,
      allowWorkspaceFiles
    );
    if (!fixed) return false;
    if (fixTask.changedFiles.length > 0) {
      state.touchedFiles = Array.from(new Set([...state.touchedFiles, ...fixTask.changedFiles]));
      state.qaReport = undefined;
      ctx.saveState(state);
    }
    await ctx.runAcceptanceChecks(state, fixTask.changedFiles);
    if (ctx.isStopped(state.runId)) return false;
    const stillMustFailed = state.evidence.some(
      (e) =>
        !e.passed &&
        (e.how === "command" || e.how === "static") &&
        mustReqIds.has(e.requirementId)
    );
    if (blocking.length === 0 && fixTask.changedFiles.length === 0 && !stillMustFailed) {
      ctx.appendLedger(state.runId, `Review loop stopped early at round ${round}: 0 blocking issues, 0 files changed by fixer, and all must checks passed.`);
      return true;
    }
  }
  const mustReqIdsEnd = new Set(
    (state.spec?.requirements || [])
      .filter((r) => r.priority === "must")
      .map((r) => r.id)
  );
  const hasFailedMustEnd = state.evidence.some(
    (e) =>
      !e.passed &&
      (e.how === "command" || e.how === "static") &&
      mustReqIdsEnd.has(e.requirementId)
  );
  if (hasFailedMustEnd || state.reviewRound >= state.maxReviewRounds) {
    const revNotConvTitle = ctx.escCopy(
      `Code review did not converge (${state.reviewRound}/${state.maxReviewRounds} rounds)`,
      `Code review chưa hội tụ (${state.reviewRound}/${state.maxReviewRounds} vòng)`,
      `コードレビューが収束しませんでした (${state.reviewRound}/${state.maxReviewRounds})`
    );
    state.escalations.push({
      id: `esc-rev-${Date.now()}`,
      runId: state.runId,
      taskId: `review-r${state.reviewRound}`,
      kind: "max_rounds",
      title: revNotConvTitle,
      message: hasFailedMustEnd
        ? ctx.escCopy("Required checks are still failing.", "Vẫn còn kiểm tra bắt buộc chưa đạt.", "必須チェックが失敗したままです。")
        : ctx.escCopy("Review round limit reached before convergence.", "Đã hết số vòng review trước khi hội tụ.", "収束前にレビュー上限回数へ達しました。"),
      options: [
        ctx.escCopy("Resume", "Tiếp tục", "再開"),
        ctx.escCopy("Abort", "Hủy", "中止"),
      ],
      createdAt: new Date().toISOString(),
    });
    state.activeWorker = undefined;
    state.phaseDetail = revNotConvTitle.slice(0, 140);
    ctx.setStage(state, "WAITING_USER");
    return false;
  }
  return true;
}

export async function runFinalAcceptanceStage(
  ctx: SchedulerContext,
  state: RunState,
  reviewerModel: string
): Promise<boolean> {
  if (ctx.isStopped(state.runId)) return false;
  const mustReqIds = new Set(
    (state.spec?.requirements || [])
      .filter((r) => r.priority === "must")
      .map((r) => r.id)
  );
  const failedMustMachine = state.evidence.filter(
    (e) =>
      !e.passed &&
      (e.how === "command" || e.how === "static") &&
      mustReqIds.has(e.requirementId)
  );
  if (failedMustMachine.length > 0) {
    const summary = failedMustMachine
      .map((e) => `- [${e.requirementId}/${e.acId}] (${e.how}, exit=${e.exitCode ?? 1}): ${e.outputSummary.slice(-240)}`)
      .join("\n");
    ctx.appendLedger(
      state.runId,
      `Final acceptance Tier-1 blocked due to failing must criteria: ${failedMustMachine.map((e) => e.acId).join(", ")}`
    );
    const accBlockTitle = ctx.escCopy(
      "Final acceptance blocked by failing must check(s)",
      "Nghiệm thu cuối bị chặn do tiêu chí bắt buộc chưa đạt",
      "必須の検証チェックが失敗したため最終受入をブロックしました"
    );
    state.escalations.push({
      id: `esc-acc-${Date.now()}`,
      runId: state.runId,
      kind: "requirement_conflict",
      title: accBlockTitle,
      message: summary,
      options: [
        ctx.escCopy("Resume fixes", "Tiếp tục sửa", "確認して修正再開"),
        ctx.escCopy("Abort", "Hủy", "中止"),
      ],
      createdAt: new Date().toISOString(),
    });
    state.activeWorker = undefined;
    state.phaseDetail = accBlockTitle.slice(0, 140);
    ctx.setStage(state, "WAITING_USER");
    return false;
  }

  const effectiveComplexity = state.spec
    ? resolveEffectiveComplexity(state.spec, state.flowTier)
    : null;
  const isReadOnlyAudit =
    state.triage?.category === "qa_or_audit" && !state.triage.shouldModifySourceCode;
  if (
    !state.triage?.autoEscalated &&
    (state.flowTier === "small" || effectiveComplexity?.skipFinalAcceptor || isReadOnlyAudit) &&
    (state.touchedFiles.length > 0 || isReadOnlyAudit) &&
    !state.evidence.some((e) => !e.passed)
  ) {
    ctx.appendLedger(state.runId, "Final acceptance fast-passed for small-tier / AI-assessed / read-only audit task.");
    return true;
  }
  const failedMachine = state.evidence.filter((e) => !e.passed);
  if (failedMachine.length > 0) {
    ctx.appendLedger(
      state.runId,
      `Warning: non-must machine check(s) exited non-zero after review convergence: ${failedMachine.map((e) => e.acId).join(", ")}`
    );
  }

  const specFilePath = path.join(ctx.getRunDir(state.runId), "spec.json");
  const evidenceSummaryPath = path.join(ctx.getRunDir(state.runId), "evidence", "summary.json");
  writeJsonAtomic(evidenceSummaryPath, state.evidence);
  const specText = JSON.stringify(state.spec, null, 2);
  const evidenceText = JSON.stringify(state.evidence, null, 2);
  const useFileRefs = specText.length + evidenceText.length > 14000;

  const attachmentsBlock = formatRunAttachmentsBlock(state.attachments);
  const qaSummaryBlock = ctx.formatQaReportSummaryForPrompt(state.qaReport);
  const prompt = [
    ctx.languageRuleBlock(),
    `Execute final-accept 3-tier verification.`,
    `Original user request (verbatim): ${state.originalRequest}`,
    attachmentsBlock ? `\n${attachmentsBlock}\n` : "",
    qaSummaryBlock ? `\n${qaSummaryBlock}\n` : "",
    useFileRefs
      ? `Locked spec file (read with read_file): ${specFilePath}`
      : `Locked spec: ${specText}`,
    useFileRefs
      ? `Machine evidence file (read with read_file): ${evidenceSummaryPath}`
      : `Machine evidence: ${evidenceText}`,
    `Individual AC logs are stored under .agy-run/${state.runId}/evidence/<acId>.log (extension is .log, not .txt).`,
    `Do NOT use shell output redirection ('>'/'>>') or write temp files to $env:TEMP; run 'git diff -- <file>' or 'read_file' directly so HARNESS_GUARD does not block.`,
    `Touched files: ${state.touchedFiles.join(", ")}`,
  ].join("\n");

  ctx.upsertAgent(state, {
    id: "final-acceptor",
    role: "acceptor",
    title: "Final Acceptor",
    waveIndex: 900,
    waveLabel: ctx.escCopy("Approve", "Nghiệm thu", "最終確認"),
    model: reviewerModel,
    dependsOn: [],
    ownedPaths: ["read-only"],
    directiveSummary: ctx.escCopy(
      "Final 3-tier acceptance against original request & evidence",
      "Nghiệm thu tổng thể 3 tầng theo yêu cầu gốc & bằng chứng",
      "元依頼と証跡に基づく 3 層最終受入判定"
    ),
    status: "running",
  });
  ctx.recordMilestone(state, "spawn", ctx.escCopy("Approver running final acceptance check...", "Nghiệm thu đang kiểm tra tổng thể lần cuối...", "Final Acceptor が 3 層最終受入を実行中..."));
  ctx.recordActivity(state, "final-acceptor", "info", "Running final 3-tier acceptance...", "active", true);
  const res = await ctx.runner.run({
    workspaceRoot: ctx.options.workspaceRoot,
    runId: state.runId,
    taskId: "final-acceptor",
    prompt,
    model: reviewerModel,
    configuredCliPath: ctx.options.configuredCliPath,
    jsonSchema: ACCEPTANCE_JSON_SCHEMA,
    maxWallTimeMs: 8 * 60 * 1000,
    onEvent: ctx.createWorkerEventHandler(state, "final-acceptor"),
    onPid: (pid) => ctx.attachAgentPid(state, "final-acceptor", pid),
  });
  ctx.addUsage(state, res.usage, reviewerModel);
  if (ctx.manuallyStoppedTasks.delete(`${state.runId}::final-acceptor`)) {
    ctx.finishAgent(state, "final-acceptor", "stopped", res.usage.totalTokens, ctx.escCopy("Stopped by user", "Đã dừng", "停止済"));
    if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
      state.activeWorker = undefined;
      ctx.setStage(state, "STOPPED");
    }
    return false;
  }
  if (ctx.isStopped(state.runId)) {
    ctx.finishAgent(state, "final-acceptor", "stopped", res.usage.totalTokens);
    return false;
  }
  if (res.quotaExceeded) {
    const msg = ctx.handleQuotaExceededNotice(res.error);
    ctx.finishAgent(
      state,
      "final-acceptor",
      "stopped",
      res.usage.totalTokens,
      ctx.escCopy("Quota paused", "Hết hạn mức", "クォータ上限")
    );
    state.activeWorker = undefined;
    state.lastError = msg;
    ctx.setStage(state, "PAUSED_QUOTA");
    return false;
  }

  const out = res.structuredOutput as
    | { verdict?: string; intentCheck?: string; summary?: string; failedCriteria?: string[] }
    | undefined;
  const isCliFailure = res.timedOut || res.exitCode !== 0 || !out;
  if (isCliFailure || out.verdict !== "PASS") {
    ctx.finishAgent(
      state,
      "final-acceptor",
      isCliFailure ? "failed" : "needs_coordinator",
      res.usage.totalTokens,
      isCliFailure
        ? ctx.escCopy("Acceptor error", "Lỗi nghiệm thu", "受入確認エラー")
        : ctx.escCopy("Needs revision", "Cần chỉnh sửa", "要修正")
    );
    const messageParts: string[] = [];
    if (out?.summary?.trim()) messageParts.push(out.summary.trim());
    if (out?.intentCheck?.trim()) messageParts.push(`Intent check: ${out.intentCheck.trim()}`);
    if (Array.isArray(out?.failedCriteria) && out.failedCriteria.length > 0) {
      messageParts.push(`Failed criteria:\n${out.failedCriteria.map((c) => `- ${c}`).join("\n")}`);
    }
    if (messageParts.length === 0) {
      messageParts.push(
        res.error ||
          ctx.escCopy(
            "Acceptance criteria were not met.",
            "Chưa đáp ứng đủ tiêu chí nghiệm thu.",
            "受入基準を満たしていません。"
          )
      );
    }
    const accReviseTitle = ctx.escCopy(
      "Final acceptance requested revisions",
      "Nghiệm thu cuối yêu cầu chỉnh sửa",
      "最終受入判定が REVISE となりました"
    );
    state.escalations.push({
      id: `esc-acc-${Date.now()}`,
      runId: state.runId,
      kind: "requirement_conflict",
      title: accReviseTitle,
      message: messageParts.join("\n"),
      options: [
        ctx.escCopy("Resume fixes", "Tiếp tục sửa", "確認して修正再開"),
        ctx.escCopy("Abort", "Hủy", "中止"),
      ],
      createdAt: new Date().toISOString(),
    });
    state.activeWorker = undefined;
    state.phaseDetail = accReviseTitle.slice(0, 140);
    ctx.setStage(state, "WAITING_USER");
    return false;
  }

  state.acceptanceSummary = out.summary?.trim() || undefined;
  state.acceptanceIntentCheck = out.intentCheck?.trim() || undefined;
  ctx.finishAgent(
    state,
    "final-acceptor",
    "completed",
    res.usage.totalTokens,
    ctx.escCopy("Passed", "Đạt", "合格")
  );
  ctx.appendLedger(state.runId, `Final acceptance PASSED: ${out.summary}`);
  return true;
}
