import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "../hookManager.js";
import { summarizeProjectContext } from "../projectFingerprint.js";
import {
  computeSpecHash,
  filterFindingsWithEvidence,
  normalizeTriageDecision,
  resolveEffectiveComplexity,
  validateAndScheduleDag,
  validateSpec,
} from "../specValidator.js";
import type {
  EscalationItem,
  ReviewFinding,
  RunSpec,
  RunState,
  TaskDag,
  TriageDecision,
} from "../types.js";
import type { SchedulerContext } from "./agentState.js";
import { formatRunAttachmentsBlock } from "./attachments.js";
import {
  DAG_JSON_SCHEMA,
  REVIEW_JSON_SCHEMA,
  SPEC_JSON_SCHEMA,
  TERMINAL_OR_PAUSED_STAGES,
  TRIAGE_SCHEMA,
} from "./schemas.js";
import { getAcceptanceCommandBlockReason } from "./shellRunner.js";

export async function runTriageStage(
  ctx: SchedulerContext,
  state: RunState,
  leadModel: string
): Promise<boolean> {
  if (ctx.isStopped(state.runId)) return false;
  const projectCtx = summarizeProjectContext(ctx.options.workspaceRoot);
  const attachmentsBlock = formatRunAttachmentsBlock(state.attachments);
  const triageId = "triage";

  ctx.upsertAgent(state, {
    id: triageId,
    role: "spec_reviewer",
    title: ctx.escCopy("AI Triage", "Phân loại yêu cầu", "依頼トリアージ"),
    waveIndex: -1,
    waveLabel: ctx.escCopy("Triage", "Phân loại", "トリアージ"),
    model: leadModel,
    dependsOn: [],
    ownedPaths: ["read-only"],
    directiveSummary: state.originalRequest.slice(0, 180),
    status: "running",
  });
  ctx.recordActivity(state, triageId, "info", "Classifying request against real project structure...", "active", true);
  ctx.saveState(state);

  const prompt = [
    ctx.languageRuleBlock(),
    `You are the Tech Lead performing a FAST read-only triage for run '${state.runId}'.`,
    `Do NOT modify any files. Classify the request type & optimal execution strategy relative to THIS SPECIFIC project (NOT prompt length or keywords).`,
    `If you need to inspect 1-3 relevant files briefly to gauge real blast radius, do so quickly and then output the exact JSON.`,
    `\n## Project Context (0-token scan)`,
    projectCtx,
    `\n## Original Request (verbatim)`,
    state.originalRequest,
    attachmentsBlock ? `\n${attachmentsBlock}` : "",
    `\n## Categories (pick 'unknown' if ambiguous or does not clearly fit any category):`,
    `- qa_or_audit: Q&A, codebase audit, review, research report (shouldModifySourceCode=false unless explicitly asked to edit source)`,
    `- prototype_demo: Standalone HTML demo/mockup/sandbox prototype`,
    `- docs_or_config: README/docs/comments or small routine config edit`,
    `- micro_fix: Isolated tiny bugfix or single UI tweak with very low blast radius in THIS project`,
    `- single_feature: One clear standalone feature confined to a small area`,
    `- bug_investigation: Tricky, uncertain, or cross-module bug requiring deeper investigation`,
    `- multi_change: Multiple coordinated changes (e.g. BE + FE or several modules)`,
    `- complex_system: Architecture, wide refactor, DB schema/migration, security/auth, shared core contracts`,
    `- unknown: Unclear/unrecognized request -> MUST choose strategy 'standard_flow'`,
    `\n## Strategies:`,
    `- direct_execute: Only for trivial low-risk micro_fix (1 worker -> check -> 1 fast review, skips Spec/Planner/Acceptor). Never use if unsure or touching auth/DB/migrations/shared contracts/build config.`,
    `- light_flow: Fast spec + 1 worker + verify + 1 review (skips Skeptic/Planner/Acceptor). Good for qa_or_audit, prototype_demo, docs_or_config, simple single_feature.`,
    `- standard_flow: Full Spec + Skeptic + Planner (or suggestedTasks) + parallel workers + Verify + Review (2 rounds) + Final Acceptor.`,
    `- full_rigor: Full G1->G9 with up to 3 review rounds for complex_system/high-risk changes.`,
    `\nReturn strict JSON matching the schema. Keep suggestedCheckCmd short & Windows PowerShell 5.1-safe (no raw 'git status').`,
  ].join("\n");

  let triage: TriageDecision;
  let tokensUsed = 0;
  try {
    const res = await ctx.runner.run({
      workspaceRoot: ctx.options.workspaceRoot,
      runId: state.runId,
      taskId: triageId,
      prompt,
      model: leadModel,
      configuredCliPath: ctx.options.configuredCliPath,
      jsonSchema: TRIAGE_SCHEMA,
      maxWallTimeMs: 120_000,
      printTimeoutSeconds: 120,
      onEvent: ctx.createWorkerEventHandler(state, triageId),
      onPid: (pid) => ctx.attachAgentPid(state, triageId, pid),
    });
    tokensUsed = res.usage.totalTokens;
    ctx.addUsage(state, res.usage, leadModel);

    if (ctx.manuallyStoppedTasks.delete(`${state.runId}::${triageId}`)) {
      ctx.finishAgent(state, triageId, "stopped", tokensUsed, ctx.escCopy("Stopped by user", "Đã dừng", "停止済"));
      if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
        state.activeWorker = undefined;
        ctx.setStage(state, "STOPPED");
      }
      return false;
    }
    if (ctx.isStopped(state.runId)) {
      ctx.finishAgent(state, triageId, "stopped", tokensUsed);
      return false;
    }
    if (res.quotaExceeded) {
      const msg = ctx.handleQuotaExceededNotice(res.error);
      ctx.finishAgent(state, triageId, "stopped", tokensUsed, ctx.escCopy("Quota paused", "Hết hạn mức", "クォータ上限"));
      state.activeWorker = undefined;
      state.lastError = msg;
      ctx.setStage(state, "PAUSED_QUOTA");
      return false;
    }

    if (res.timedOut || res.exitCode !== 0 || !res.structuredOutput) {
      const errMsg = res.error || "Triage returned no structured output";
      triage = normalizeTriageDecision(null, `AI triage fallback (${errMsg.slice(0, 120)}); using safe standard flow.`);
      ctx.appendLedger(state.runId, `Triage fallback triggered: ${errMsg}`);
    } else {
      triage = normalizeTriageDecision(res.structuredOutput);
      if (res.conversationId) {
        triage.conversationId = res.conversationId;
      }
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    triage = normalizeTriageDecision(null, `AI triage error fallback (${errMsg.slice(0, 120)}); using safe standard flow.`);
    ctx.appendLedger(state.runId, `Triage exception fallback: ${errMsg}`);
  }

  state.triage = triage;
  state.flowTier = triage.tier;
  state.maxReviewRounds =
    triage.strategy === "full_rigor" ? 3 : triage.strategy === "standard_flow" ? 2 : 1;

  const srcTag = triage.source === "ai" ? "AI" : "fallback";
  const summary = ctx.escCopy(
    `${triage.category} -> ${triage.strategy} (${srcTag})`,
    `${triage.category} → ${triage.strategy} (${srcTag})`,
    `${triage.category} → ${triage.strategy} (${srcTag})`
  );
  if (triage.source === "fallback") {
    ctx.recordAgentError(state, triageId, triage.reason);
  }
  ctx.finishAgent(state, triageId, "completed", tokensUsed, summary);
  ctx.recordMilestone(
    state,
    triage.source === "ai" ? "stage" : "warn",
    ctx.escCopy(
      `Triage (${srcTag}): ${triage.category} -> ${triage.strategy} · ${triage.reason}`,
      `Phân loại (${srcTag}): ${triage.category} → ${triage.strategy} · ${triage.reason}`,
      `分類 (${srcTag}): ${triage.category} → ${triage.strategy} · ${triage.reason}`
    )
  );
  ctx.appendLedger(
    state.runId,
    `Triage resolved (${srcTag}): category=${triage.category}, strategy=${triage.strategy}, tier=${triage.tier}, modifyCode=${triage.shouldModifySourceCode}, risks=[${triage.riskSignals.join(",")}], reason=${triage.reason}`
  );

  if (triage.strategy === "direct_execute" && !state.specHash && state.tasks.length === 0) {
    applyDirectExecuteFastPath(ctx, state, triage);
  }

  ctx.writeSharedBriefing(state);
  ctx.saveState(state);
  return true;
}

export function applyDirectExecuteFastPath(
  ctx: SchedulerContext,
  state: RunState,
  triage: TriageDecision
): void {
  const safeOwned = triage.impactedAreas
    .map((p) => p.trim().replace(/\\/g, "/").replace(/^\.\//, ""))
    .filter(
      (p) =>
        p.length > 0 &&
        !p.includes("..") &&
        !/^[/\\]|^[a-zA-Z]:/.test(p) &&
        fs.existsSync(path.join(ctx.options.workspaceRoot, p))
    );
  const specLocations = safeOwned.length > 0 ? Array.from(new Set(safeOwned)) : ["."];
  // Use "**" for the solo direct worker lease so companion files (e.g. .tsx + .css) aren't
  // falsely rolled back; shouldAutoEscalateFromActualDiff guards sensitive & wide edits post-run.
  const ownedPaths = ["**"];

  const specPolicy = ctx.options.callbacks?.getPermissionPolicy?.();
  const rawCmd = triage.suggestedCheckCmd?.trim() || "";
  const canUseCmd =
    rawCmd.length > 0 &&
    !/\bgit\s+status\b/i.test(rawCmd) &&
    !getAcceptanceCommandBlockReason(rawCmd, ctx.options.workspaceRoot, specPolicy);

  const spec: RunSpec = {
    runId: state.runId,
    version: 1,
    originalRequest: state.originalRequest,
    interpretation: triage.reason || state.originalRequest.slice(0, 200),
    goals: [state.originalRequest.slice(0, 240)],
    nonGoals: ["Do not modify unrelated files or refactor outside the request scope."],
    assumptions: [],
    requirements: [
      {
        id: "R1",
        text: state.originalRequest.slice(0, 300),
        priority: "must",
        changeLocations: specLocations.map((p) => ({ path: p, kind: "modify" as const })),
        acceptance: [
          canUseCmd
            ? {
                id: "R1-A1",
                how: "command" as const,
                check: rawCmd,
                expect: "Exit code 0 with requested change verified",
              }
            : {
                id: "R1-A1",
                how: "rubric" as const,
                check: triage.verificationHint || "Inspect diff against original request",
                expect: "Requested micro-fix is implemented cleanly with no unrelated edits",
              },
        ],
      },
    ],
    constraints: ["Keep changes minimal and strictly scoped to the request."],
    sharedFiles: [],
    openQuestions: [],
    complexity: {
      tier: "small",
      score: 2,
      reason: triage.reason,
      skipSpecReview: true,
      skipPlanner: true,
      skipFinalAcceptor: true,
      suggestedMaxReviewRounds: 1,
    },
  };
  spec.specHash = computeSpecHash(spec);
  state.spec = spec;
  state.specHash = spec.specHash;
  writeJsonAtomic(path.join(ctx.getRunDir(state.runId), "spec.json"), spec);

  const directTask: TaskDag = {
    runId: state.runId,
    tasks: [
      {
        id: "T1",
        title: ctx.escCopy("Direct fix", "Sửa trực tiếp", "直接修正"),
        role: "worker",
        requirementIds: ["R1"],
        dependsOn: [],
        ownedPaths,
        forbiddenPaths: [".env*", ".git/**", ".agy-run/**"],
        ...(canUseCmd ? { doneCheck: rawCmd } : {}),
        brief: [
          `Direct fast-path task (category: ${triage.category}).`,
          `Original request: ${state.originalRequest}`,
          triage.impactedAreas.length > 0 ? `Likely impacted areas: ${triage.impactedAreas.join(", ")}` : "",
          triage.verificationHint ? `Verification hint: ${triage.verificationHint}` : "",
          `Keep the edit minimal, verify your change, and do NOT modify unrelated files.`,
        ]
          .filter(Boolean)
          .join("\n"),
      },
    ],
  };
  ctx.registerScheduledDag(state, directTask, [directTask.tasks]);
  ctx.appendLedger(
    state.runId,
    `Direct-execute fast-path applied (ownedPaths=${ownedPaths.join(", ")}, cmd=${canUseCmd ? rawCmd : "manual"}).`
  );
}

export async function runSpecStage(
  ctx: SchedulerContext,
  state: RunState,
  workerModel: string,
  reviewerModel: string
): Promise<boolean> {
  if (!state.specHash && state.agents) {
    // Clear stale G1 spec/skeptic error history from any prior aborted attempt so counts don't stack across resumes
    for (const a of state.agents) {
      if (a.id.startsWith("spec-r") || a.id.startsWith("spec-skeptic-r")) {
        a.errorDetails = undefined;
        a.errorCount = undefined;
        a.recovered = false;
      }
    }
  }
  let maxRounds = 2;
  let allowFinalTurboPatch = true;
  let skipSkepticForFinalPatch = false;
  let specWriterConvId: string | undefined =
    state.triage?.conversationId && workerModel === reviewerModel
      ? state.triage.conversationId
      : undefined;
  let specReviewerConvId: string | undefined;
  const prevSpecEsc = [...(state.escalations || [])]
    .reverse()
    .find((e) => e.id.startsWith("esc-spec-conv-") && e.message?.trim());
  let feedback = prevSpecEsc ? prevSpecEsc.message.trim() : "";
  const triageHint = state.triage
    ? [
        `\nAI Triage context: category='${state.triage.category}', strategy='${state.triage.strategy}', shouldModifySourceCode=${state.triage.shouldModifySourceCode}.`,
        state.triage.reason ? `Triage reason: ${state.triage.reason}` : "",
        !state.triage.shouldModifySourceCode
          ? "IMPORTANT: This is a read-only/research/audit request. Do NOT propose edits to source code and do NOT add heavy repo-wide build/test ACs."
          : "",
        state.triage.category === "prototype_demo"
          ? "Focus acceptance criteria on verifying the demo/prototype files rather than unrelated repo-wide checks."
          : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "";

  for (let round = 1; round <= maxRounds; round++) {
    if (ctx.isStopped(state.runId)) return false;
    state.specRound = round;
    ctx.saveState(state);

    const attachmentsBlock = formatRunAttachmentsBlock(state.attachments);
    const isWarmSpecRetry = Boolean(specWriterConvId && round > 1);
    const prompt = isWarmSpecRetry
      ? [
          ctx.languageRuleBlock(),
          `Refine your previous Step 0 Spec JSON (run '${state.runId}', version ${round}) to fix these issues:`,
          feedback,
          `\nKeep already verified findings and update only the delta. Output the full updated Spec JSON.`,
        ].join("\n")
      : [
          ctx.languageRuleBlock(),
          `Execute Step 0 (spec-and-verify) in read-only mode for run '${state.runId}'.`,
          `Original request (verbatim): ${state.originalRequest}`,
          triageHint,
          attachmentsBlock ? `\n${attachmentsBlock}` : "",
          feedback ? `\nFix these issues from previous round:\n${feedback}` : "",
          `\nRules: Do NOT modify source files. Only inspect real files in workspace and output the exact Spec JSON.`,
          `Auto-pick the best-fitting design/UI/tech option for this project and keep openQuestions EMPTY unless blocked by missing secrets/credentials or direct contradiction. Keep acceptance check commands short and Windows PowerShell 5.1-safe (use ';' instead of '&&' or '||').`,
          `For workspace paths containing brackets like '[id]' or '[slug]', ALWAYS use PowerShell '-LiteralPath' (e.g. 'Test-Path -LiteralPath ...', 'Get-Content -LiteralPath ...') or Node fs so PowerShell does not parse '[...]' as a wildcard.`,
          `To syntax-check PowerShell AC commands during read-only spec stages, NEVER write temp .ps1 files or invoke nested 'powershell -Command'; use in-memory [System.Management.Automation.Language.Parser]::ParseInput('<cmd>', [ref]$null, [ref]$errs) (or a single-quoted here-string @'...'@) directly.`,
          `For monorepo/subfolder projects where package.json lives in a subdirectory (e.g. 'CPacker/package.json'), prefer 'npm --prefix <subdir> ...' or prefix commands with 'Set-Location <subdir>; ...' so tests/builds never run from the wrong root.`,
          `Every 'command' AC MUST prefer real behavioral/compiler/test checks ('tsc --noEmit', 'npm test', 'node --test', importing helpers via 'node -e' to assert return values). On PowerShell, prefer single-quoted node -e '...' (avoid double-escaped new RegExp backslashes inside node -e "..."). NEVER write brittle mega-regexes (>4 -match/-notmatch clauses on Get-Content), NEVER hardcode long localized UI copy or arbitrary CSS classes ('36px', '640px'), NEVER forbid reusing shared constants/helpers across modules (anti-DRY), and print which specific invariant failed if multiple checks are needed.`,
          `When source code will be modified, populate 'qaScenarios' with 3-6 focused behavioral test scenarios (happy path, edge/negative cases, and regression areas) for the independent QA / Test Engineer.`,
          `NEVER use raw 'git status' checks as acceptance criteria (the user may already have unrelated dirty files in the working tree); verify only files created or modified by this run.`,
          `SELF-ASSESS COMPLEXITY in 'complexity' based on the real files you inspected (NOT prompt length):`,
          `- tier 'small' (score 1-3): focused bug fix or small UI tweak touching 1-3 files with clear low risk -> set skipSpecReview=true, skipFinalAcceptor=true, suggestedMaxReviewRounds=1, and include 1-2 ready-to-run tasks in 'suggestedTasks' (with valid non-empty ownedPaths, forbiddenPaths, requirementIds, dependsOn, brief) so the separate Planner CLI can be skipped.`,
          `- tier 'medium' (score 4-6): moderate feature/multi-file change -> set skipSpecReview=false, suggestedMaxReviewRounds=2; you may still include 1-2 'suggestedTasks' with skipPlanner=true when decomposition is obvious.`,
          `- tier 'large' (score 7-10): architectural refactor, many modules, shared core contracts, or high risk -> full pipeline (skipSpecReview=false, skipPlanner=false, skipFinalAcceptor=false, suggestedMaxReviewRounds=3).`,
          ctx.activeRulesBlock(),
          ctx.craftsmanshipRulesBlock(),
        ].join("\n");

    const specTaskId = `spec-r${round}`;
    ctx.upsertAgent(state, {
      id: specTaskId,
      role: "spec_writer",
      title: `Spec Writer (r${round})`,
      waveIndex: (round - 1) * 2,
      waveLabel: ctx.escCopy(`Spec (r${round})`, `Phân tích (vòng ${round})`, `調査 (r${round})`),
      model: workerModel,
      dependsOn: [],
      ownedPaths: ["read-only"],
      directiveSummary: state.originalRequest.slice(0, 180),
      status: "running",
    });
    if (state.flowTier !== "small" && !skipSkepticForFinalPatch) {
      ctx.upsertAgent(state, {
        id: `spec-skeptic-r${round}`,
        role: "spec_reviewer",
        title: `Spec Reviewer (r${round})`,
        waveIndex: (round - 1) * 2 + 1,
        waveLabel: ctx.escCopy(`Spec Review (r${round})`, `Kiểm tra thiết kế (vòng ${round})`, `仕様レビュー (r${round})`),
        model: reviewerModel,
        dependsOn: [specTaskId],
        ownedPaths: ["read-only"],
        directiveSummary: ctx.escCopy(
          `Review spec round ${round} for ambiguity & testability`,
          `Kiểm tra thiết kế vòng ${round} (rà soát rõ ràng & kiểm thử)`,
          `仕様案 r${round} の妥当性と検証可能性をレビュー`
        ),
        status: "pending",
      });
    }
    ctx.recordMilestone(state, "spawn", ctx.escCopy(
      `Assigned BA to analyze requirements (r${round}/${maxRounds})`,
      `Giao BA phân tích yêu cầu (vòng ${round}/${maxRounds})`,
      `Spec Writer に調査と仕様作成を指示 (r${round}/${maxRounds})`
    ));
    ctx.saveState(state);
    ctx.recordActivity(state, specTaskId, "info", `Spec round ${round}/${maxRounds}: analyzing workspace...`, "active", true);
    const res = await ctx.runner.run({
      workspaceRoot: ctx.options.workspaceRoot,
      runId: state.runId,
      taskId: specTaskId,
      prompt,
      model: workerModel,
      configuredCliPath: ctx.options.configuredCliPath,
      resumeConversationId: specWriterConvId,
      jsonSchema: SPEC_JSON_SCHEMA,
      maxWallTimeMs: 5 * 60 * 1000,
      onEvent: ctx.createWorkerEventHandler(state, specTaskId),
      onPid: (pid) => ctx.attachAgentPid(state, specTaskId, pid),
    });
    if (res.conversationId && res.exitCode === 0 && !res.timedOut && !res.quotaExceeded) {
      specWriterConvId = res.conversationId;
    }
    ctx.addUsage(state, res.usage, workerModel);
    if (ctx.manuallyStoppedTasks.delete(`${state.runId}::${specTaskId}`)) {
      ctx.finishAgent(state, specTaskId, "stopped", res.usage.totalTokens, ctx.escCopy("Stopped by user", "Đã dừng", "停止済"));
      if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
        state.activeWorker = undefined;
        ctx.setStage(state, "STOPPED");
      }
      return false;
    }
    if (ctx.isStopped(state.runId)) {
      ctx.finishAgent(state, specTaskId, "stopped", res.usage.totalTokens);
      return false;
    }

    if (res.quotaExceeded) {
      const msg = ctx.handleQuotaExceededNotice(res.error);
      ctx.finishAgent(state, specTaskId, "stopped", res.usage.totalTokens, ctx.escCopy("Quota paused", "Hết hạn mức", "クォータ上限"));
      state.activeWorker = undefined;
      state.lastError = msg;
      ctx.setStage(state, "PAUSED_QUOTA");
      return false;
    }
    if (!res.structuredOutput) {
      feedback = `Invalid JSON output: ${res.error || "empty"}`;
      ctx.finishAgent(state, specTaskId, "failed", res.usage.totalTokens, feedback);
      if (state.agents) {
        state.agents = state.agents.filter((a) => !(a.id === `spec-skeptic-r${round}` && a.status === "pending"));
      }
      ctx.recordActivity(state, specTaskId, "error", feedback, "error", true);
      continue;
    }

    const spec = res.structuredOutput as RunSpec;
    spec.runId = state.runId;
    spec.originalRequest = state.originalRequest;
    spec.version = round;
    const issues = validateSpec(spec, ctx.options.workspaceRoot);
    const specPolicy = ctx.options.callbacks?.getPermissionPolicy?.();
    if (Array.isArray(spec.requirements)) {
      for (const req of spec.requirements) {
        for (const ac of req.acceptance || []) {
          if (ac.how === "command") {
            const blockReason = getAcceptanceCommandBlockReason(
              ac.check,
              ctx.options.workspaceRoot,
              specPolicy
            );
            if (blockReason) {
              issues.push({
                code: "BLOCKED_AC_COMMAND",
                message: `AC '${ac.id}' command blocked: ${blockReason}`,
                path: ac.check,
              });
            }
          }
        }
      }
    }
    if (issues.length > 0) {
      feedback = issues.map((i) => `- [${i.code}] ${i.message}`).join("\n");
      for (const iss of issues) {
        ctx.recordAgentError(state, specTaskId, `[${iss.code}] ${iss.message}`);
      }
      ctx.finishAgent(state, specTaskId, "failed", res.usage.totalTokens, ctx.escCopy(`${issues.length} issue(s)`, `${issues.length} điểm cần sửa`, `要修正 ${issues.length} 件`));
      if (state.agents) {
        state.agents = state.agents.filter((a) => !(a.id === `spec-skeptic-r${round}` && a.status === "pending"));
      }
      ctx.appendLedger(state.runId, `Spec round ${round} validator issues: ${issues.length}`);
      ctx.recordActivity(state, specTaskId, "info", `Spec validator found ${issues.length} issue(s), retrying...`, "done", true);
      continue;
    }
    ctx.finishAgent(state, specTaskId, "completed", res.usage.totalTokens, ctx.escCopy("Analysis ready", "Đã phân tích xong", "調査完了"));

    // Resolve AI self-assessed complexity with deterministic safety guardrails & triage floors (0 extra CLI spawns)
    const effective = resolveEffectiveComplexity(spec, state.flowTier);
    if (state.triage?.strategy === "full_rigor") {
      effective.tier = "large";
      effective.skipSpecReview = false;
      effective.skipPlanner = false;
      effective.skipFinalAcceptor = false;
      effective.maxSpecRounds = 2;
      effective.maxReviewRounds = 3;
    } else if (state.triage?.strategy === "standard_flow" && effective.tier === "small") {
      effective.tier = "medium";
      effective.skipSpecReview = false;
      effective.skipFinalAcceptor = false;
      effective.maxSpecRounds = 2;
      effective.maxReviewRounds = 2;
    } else if (state.triage?.strategy === "light_flow" && effective.tier === "small") {
      // Respect AI Spec Writer when it explicitly requests review/acceptance after reading real code
      effective.skipSpecReview = spec.complexity?.skipSpecReview === false ? false : true;
      effective.skipFinalAcceptor = spec.complexity?.skipFinalAcceptor === false ? false : true;
      effective.maxSpecRounds = effective.skipSpecReview ? 1 : 2;
      effective.maxReviewRounds = 1;
    }
    state.flowTier = effective.tier;
    state.maxReviewRounds = effective.maxReviewRounds;
    maxRounds = Math.max(round, effective.maxSpecRounds);
    if (round === 1) {
      const skippedParts: string[] = [];
      if (effective.skipSpecReview) skippedParts.push(ctx.escCopy("Spec Review", "Kiểm tra thiết kế", "仕様レビュー"));
      if (effective.skipPlanner) skippedParts.push(ctx.escCopy("Planner", "Planner", "Planner"));
      if (effective.skipFinalAcceptor) skippedParts.push(ctx.escCopy("Final Acceptor", "Nghiệm thu cuối", "最終検収"));
      const skipNote = skippedParts.length > 0
        ? ctx.escCopy(
            ` · fast-path skips: ${skippedParts.join(", ")}`,
            ` · luồng nhanh bỏ qua: ${skippedParts.join(", ")}`,
            ` · 高速化スキップ: ${skippedParts.join(", ")}`
          )
        : "";
      const sourceTag = effective.aiAssessed
        ? effective.overriddenByGuardrail
          ? ctx.escCopy("AI + guardrail", "AI + rào an toàn", "AI + ガード")
          : "AI"
        : "auto";
      const msg = ctx.escCopy(
        `Complexity (${sourceTag}): ${effective.tier} (${effective.score}/10)${skipNote} · ${effective.reason}`,
        `Độ phức tạp (${sourceTag}): ${effective.tier} (${effective.score}/10)${skipNote} · ${effective.reason}`,
        `複雑度 (${sourceTag}): ${effective.tier} (${effective.score}/10)${skipNote} · ${effective.reason}`
      );
      ctx.recordMilestone(state, "stage", msg);
      ctx.recordActivity(state, "coordinator", "info", msg, "done", true);
      ctx.appendLedger(state.runId, `Complexity resolved: tier=${effective.tier}, score=${effective.score}, ai=${effective.aiAssessed}, skipSpecReview=${effective.skipSpecReview}, skipPlanner=${effective.skipPlanner}, skipFinalAcceptor=${effective.skipFinalAcceptor}, reason=${effective.reason}`);
    }

    const mustRunSkepticForPriorRound = round > 1 && Boolean(specReviewerConvId);
    const shouldSkipSkeptic =
      skipSkepticForFinalPatch || (effective.skipSpecReview && !mustRunSkepticForPriorRound);
    if (skipSkepticForFinalPatch) {
      ctx.appendLedger(
        state.runId,
        `Final Turbo delta-patch round ${round}: locked validated spec without re-running spec-skeptic.`
      );
    }
    if (shouldSkipSkeptic) {
      if (state.agents) {
        state.agents = state.agents.filter((a) => !(a.id === `spec-skeptic-r${round}` && a.status === "pending"));
      }
    } else {
      const skepticId = `spec-skeptic-r${round}`;
      ctx.upsertAgent(state, {
        id: skepticId,
        role: "spec_reviewer",
        title: `Design Reviewer (r${round})`,
        waveIndex: (round - 1) * 2 + 1,
        waveLabel: ctx.escCopy(`Spec Review (r${round})`, `Kiểm tra thiết kế (vòng ${round})`, `仕様レビュー (r${round})`),
        model: reviewerModel,
        dependsOn: [specTaskId],
        ownedPaths: ["read-only"],
        directiveSummary: ctx.escCopy(
          `Review spec round ${round} for ambiguity & testability`,
          `Kiểm tra thiết kế vòng ${round} (rà soát rõ ràng & kiểm thử)`,
          `仕様案 r${round} の妥当性と検証可能性をレビュー`
        ),
        status: "running",
      });
      ctx.recordMilestone(state, "spawn", ctx.escCopy(
        `BA done → Design Reviewer checking (r${round})`,
        `BA xong → chuyển Kiểm tra thiết kế rà soát (vòng ${round})`,
        `Spec 案完了 → Spec Reviewer が確認中 (r${round})`
      ));
      ctx.saveState(state);
      ctx.recordActivity(state, skepticId, "info", `Design review round ${round}...`, "active", true);
      const specFilePath = path.join(ctx.getRunDir(state.runId), "spec.json");
      writeJsonAtomic(specFilePath, spec);
      const specRefText = JSON.stringify(spec, null, 2);
      const isWarmSkepticRetry = Boolean(specReviewerConvId && round > 1);
      const skepticPromptBase = isWarmSkepticRetry
        ? specRefText.length > 12000
          ? `Round ${round} delta re-check of updated Spec JSON. Read '${specFilePath}' via read_file. Focus ONLY on whether prior blocker/major findings are resolved and check any newly modified parts. Do NOT use shell output redirection ('>'/'>>') or write temp files to $env:TEMP; run 'git diff -- <file>' or 'read_file' directly.`
          : `Round ${round} delta re-check of updated Spec JSON. Focus ONLY on whether prior blocker/major findings are resolved and check any newly modified lines. Do NOT use shell output redirection ('>'/'>>') or write temp files to $env:TEMP; run 'git diff -- <file>' or 'read_file' directly.\n\nUPDATED SPEC:\n${specRefText}`
        : specRefText.length > 12000
          ? `Act as independent Tech Reviewer. Read '${specFilePath}' via read_file and find ONLY blocker/major ambiguities, missing requirements, unverified changeLocations, or untestable/brittle ACs (flag brittle Get-Content mega-regexes >4 clauses, hardcoded long UI copy, or anti-DRY literal checks as major) with concrete evidence. Do NOT use shell output redirection ('>'/'>>') or write temp files to $env:TEMP; run 'git diff -- <file>' or 'read_file' directly.`
          : `Act as independent Tech Reviewer. Find ONLY blocker/major ambiguities, missing requirements, unverified changeLocations, or untestable/brittle ACs (flag brittle Get-Content mega-regexes >4 clauses, hardcoded long UI copy, or anti-DRY literal checks as major) with concrete evidence. Do NOT use shell output redirection ('>'/'>>') or write temp files to $env:TEMP; run 'git diff -- <file>' or 'read_file' directly.\n\nSPEC:\n${specRefText}`;
      const skepticPrompt = [
        ctx.languageRuleBlock(),
        skepticPromptBase,
        attachmentsBlock,
      ]
        .filter(Boolean)
        .join("\n\n");
      const skepticRes = await ctx.runner.run({
        workspaceRoot: ctx.options.workspaceRoot,
        runId: state.runId,
        taskId: skepticId,
        prompt: skepticPrompt,
        model: reviewerModel,
        configuredCliPath: ctx.options.configuredCliPath,
        resumeConversationId: specReviewerConvId,
        jsonSchema: REVIEW_JSON_SCHEMA,
        maxWallTimeMs: 5 * 60 * 1000,
        onEvent: ctx.createWorkerEventHandler(state, skepticId),
        onPid: (pid) => ctx.attachAgentPid(state, skepticId, pid),
      });
      if (skepticRes.conversationId && skepticRes.exitCode === 0 && !skepticRes.timedOut && !skepticRes.quotaExceeded) {
        specReviewerConvId = skepticRes.conversationId;
      }
      ctx.addUsage(state, skepticRes.usage, reviewerModel);
      if (ctx.manuallyStoppedTasks.delete(`${state.runId}::${skepticId}`)) {
        ctx.finishAgent(state, skepticId, "stopped", skepticRes.usage.totalTokens, ctx.escCopy("Stopped by user", "Đã dừng", "停止済"));
        if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
          state.activeWorker = undefined;
          ctx.setStage(state, "STOPPED");
        }
        return false;
      }
      if (ctx.isStopped(state.runId)) {
        ctx.finishAgent(state, skepticId, "stopped", skepticRes.usage.totalTokens);
        return false;
      }
      if (skepticRes.quotaExceeded) {
        const msg = ctx.handleQuotaExceededNotice(skepticRes.error);
        ctx.finishAgent(state, skepticId, "stopped", skepticRes.usage.totalTokens, ctx.escCopy("Quota paused", "Hết hạn mức", "クォータ上限"));
        state.activeWorker = undefined;
        state.lastError = msg;
        ctx.setStage(state, "PAUSED_QUOTA");
        return false;
      }
      if (skepticRes.timedOut || skepticRes.exitCode !== 0 || !skepticRes.structuredOutput) {
        const errMsg =
          skepticRes.error ||
          ctx.escCopy(
            "Spec reviewer failed or returned invalid JSON.",
            "Spec reviewer lỗi hoặc trả về JSON không hợp lệ.",
            "Spec Reviewer が失敗したか不正な JSON を返しました。"
          );
        ctx.finishAgent(state, skepticId, "failed", skepticRes.usage.totalTokens, errMsg);
        ctx.appendLedger(state.runId, `Spec round ${round} skeptic failed: ${errMsg}`);
        ctx.recordActivity(state, skepticId, "error", errMsg, "error", true);
        feedback = `Spec reviewer error: ${errMsg}`;
        if (round < maxRounds) {
          continue;
        }
        if (!ctx.isTurboMode()) {
          break;
        }
        ctx.appendLedger(
          state.runId,
          `Turbo mode: proceeding with validated spec after skeptic error at final round ${round}: ${errMsg}`
        );
      } else {
        const rawFindings = ((skepticRes.structuredOutput as { findings?: ReviewFinding[] })?.findings || []);
        const { kept } = filterFindingsWithEvidence(rawFindings, ctx.options.workspaceRoot);
        const blocking = kept.filter((f) => f.severity === "blocker" || f.severity === "major");
        if (blocking.length > 0) {
          feedback = blocking.map((f) => `- [${f.severity}] ${f.message} (evidence: ${f.evidence})`).join("\n");
          for (const bf of blocking) {
            ctx.recordAgentError(state, skepticId, `[${bf.severity}] ${bf.file || ""}: ${bf.message}`);
          }
          ctx.finishAgent(
            state,
            skepticId,
            round < maxRounds ? "completed" : "needs_coordinator",
            skepticRes.usage.totalTokens,
            ctx.escCopy(`${blocking.length} issue(s) to fix`, `${blocking.length} điểm cần sửa`, `要修正 ${blocking.length} 件`)
          );
          ctx.appendLedger(state.runId, `Spec round ${round} skeptic blocking findings: ${blocking.length}`);
          if (round < maxRounds) {
            ctx.recordActivity(state, skepticId, "info", `Skeptic flagged ${blocking.length} blocking issue(s), refining spec...`, "done", true);
            continue;
          }
          if (!ctx.isTurboMode()) {
            break;
          }
          if (allowFinalTurboPatch) {
            allowFinalTurboPatch = false;
            maxRounds = round + 1;
            skipSkepticForFinalPatch = true;
            ctx.appendLedger(
              state.runId,
              `Turbo mode: running one final delta-patch round (spec-r${maxRounds}) to fix ${blocking.length} spec-skeptic finding(s) before locking.`
            );
            continue;
          }
          ctx.appendLedger(
            state.runId,
            `Turbo mode: proceeding past ${blocking.length} spec skeptic finding(s) at final round ${round}.`
          );
        } else {
          ctx.finishAgent(state, skepticId, "completed", skepticRes.usage.totalTokens, ctx.escCopy("No critical issues", "Không có vấn đề", "問題なし"));
        }
      }
    }

    if (ctx.isStopped(state.runId)) return false;
    spec.specHash = computeSpecHash(spec);
    state.spec = spec;
    state.specHash = spec.specHash;
    state.flowTier = effective.tier;
    state.maxReviewRounds = effective.maxReviewRounds;
    writeJsonAtomic(path.join(ctx.getRunDir(state.runId), "spec.json"), spec);

    // Fast-path: if AI provided valid suggestedTasks and effective complexity allows skipping Planner,
    // validate deterministically and schedule straight into state.tasks (saves 1 full CLI cold-start).
    if (effective.skipPlanner && effective.suggestedTasks.length > 0 && state.tasks.length === 0) {
      const candidateDag: TaskDag = { runId: state.runId, tasks: effective.suggestedTasks };
      const scheduled = validateAndScheduleDag(spec, candidateDag);
      if (scheduled.valid) {
        ctx.registerScheduledDag(state, candidateDag, scheduled.waves);
        ctx.recordMilestone(state, "done", ctx.escCopy(
          `Skipped separate Planner: scheduled ${state.tasks.length} task(s) from Spec`,
          `Bỏ qua bước Planner riêng: lên sẵn ${state.tasks.length} việc từ Spec`,
          `Planner を省略: Spec から ${state.tasks.length} タスクを即時登録`
        ));
        ctx.appendLedger(state.runId, `Planner skipped via AI suggestedTasks (${state.tasks.length} tasks / ${scheduled.waves.length} wave(s)).`);
      } else {
        ctx.appendLedger(state.runId, `suggestedTasks failed DAG validation (${scheduled.issues.length} issue(s)); falling back to Planner.`);
      }
    }

    ctx.writeSharedBriefing(state);
    ctx.recordActivity(state, "coordinator", "info", `Spec locked (${spec.specHash.slice(0, 12)})`, "done", true);
    ctx.saveState(state);
    ctx.appendLedger(state.runId, `Spec locked (${spec.specHash.slice(0, 18)})`);

    const doFirst = ctx.options.callbacks?.getPermissionPolicy?.().doFirstAskLess !== false;
    const highRiskAssumptions = spec.assumptions.filter((a) => a.risk === "high" && !a.confirmedByUser);
    if (spec.openQuestions.length > 0 || highRiskAssumptions.length > 0) {
      if (doFirst || ctx.isTurboMode()) {
        ctx.appendLedger(
          state.runId,
          `Auto-proceeded (${ctx.isTurboMode() ? "turbo=true" : "doFirstAskLess=true"}) with assumptions: ${[
            ...spec.openQuestions,
            ...highRiskAssumptions.map((a) => a.text),
          ].join(" | ")}`
        );
        return true;
      }
      const highLabel = ctx.escCopy("[High-risk assumption]", "[Giả định rủi ro cao]", "[高リスク仮定]");
      const esc: EscalationItem = {
        id: `esc-spec-${Date.now()}`,
        runId: state.runId,
        kind: "open_questions",
        title: ctx.escCopy(
          "Spec confirmation needed",
          "Cần xác nhận Spec trước khi tiếp tục",
          "Spec 確認が必要な質問があります"
        ),
        message: [
          ...spec.openQuestions.map((q) => `- ${q}`),
          ...highRiskAssumptions.map((a) => `- ${highLabel} ${a.text}`),
        ].join("\n"),
        options: [
          ctx.escCopy("Continue & Execute", "Tiếp tục thực thi", "続行して実行"),
          ctx.escCopy("Abort", "Hủy", "中止"),
        ],
        createdAt: new Date().toISOString(),
      };
      state.escalations.push(esc);
      if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
        state.activeWorker = undefined;
        state.phaseDetail = esc.title.slice(0, 140);
        ctx.setStage(state, "WAITING_USER");
      }
      return false;
    }

    return true;
  }

  if (ctx.isStopped(state.runId)) return false;
  const specConvTitle = ctx.escCopy(
    "Spec did not converge within max rounds",
    "Spec chưa hội tụ sau số vòng tối đa",
    "Spec が最大ラウンド数で収束しませんでした"
  );
  state.escalations.push({
    id: `esc-spec-conv-${Date.now()}`,
    runId: state.runId,
    kind: "max_rounds",
    title: specConvTitle,
    message: feedback || ctx.escCopy(
      "Ambiguous requirements or missing paths remain.",
      "Vẫn còn yêu cầu mơ hồ hoặc đường dẫn không tồn tại.",
      "要件に曖昧な点または存在しないパスが残っています。"
    ),
    options: [
      ctx.escCopy("Resume", "Tiếp tục", "再開"),
      ctx.escCopy("Abort", "Hủy", "中止"),
    ],
    createdAt: new Date().toISOString(),
  });
  state.activeWorker = undefined;
  state.phaseDetail = specConvTitle.slice(0, 140);
  ctx.setStage(state, "WAITING_USER");
  return false;
}

export async function runPlanStage(
  ctx: SchedulerContext,
  state: RunState,
  plannerModel: string
): Promise<boolean> {
  const maxAttempts = 3;
  let feedback = "";
  let plannerConvId: string | undefined;
  const briefingPath = ctx.getBriefingPath(state.runId);
  ctx.writeSharedBriefing(state);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (ctx.isStopped(state.runId)) return false;
    const specText = JSON.stringify(state.spec, null, 2);
    const specPath = path.join(ctx.getRunDir(state.runId), "spec.json");
    const prompt = [
      ctx.languageRuleBlock(),
      `Create a conflict-free Task DAG JSON for this locked Spec.`,
      `Shared briefing (read first to avoid re-scanning): ${briefingPath}`,
      `Rules:`,
      `- Every 'must' requirement must map to >=1 task; every task must serve >=1 requirement.`,
      `- EVERY task (including 'integrate'/'contract') MUST have a non-empty 'ownedPaths' array.`,
      `- Put shared files (package.json, tsconfig.json, shared types) into a single 'contract' or 'integrate' task.`,
      `- Keep 'doneCheck' SHORT and Windows PowerShell 5.1 safe (e.g. 'npm run typecheck', 'npm test', 'Test-Path demo/index.html'). NEVER write complex inline 'node -e "..."' checks with nested quotes, regexes, or '||'.`,
      `- For simple standalone HTML/doc/demo tasks, keep it to 1 single task unless files truly need parallel work.`,
      feedback ? `\nFix these DAG validation issues from attempt ${attempt - 1}:\n${feedback}` : "",
      specText.length > 16000 ? `\nRead locked spec at: ${specPath}` : `\nSPEC:\n${specText}`,
    ].join("\n");

    ctx.upsertAgent(state, {
      id: "planner",
      role: "planner",
      title: `Task Planner (${attempt}/${maxAttempts})`,
      waveIndex: 10,
      waveLabel: ctx.escCopy("Plan", "Kế hoạch", "計画"),
      model: plannerModel,
      dependsOn: state.agents?.filter((a) => a.waveIndex < 10).slice(-1).map((a) => a.id) || [],
      ownedPaths: ["plan.json"],
      directiveSummary: ctx.escCopy(
        "Split locked spec into conflict-free parallel task waves",
        "Chia spec thành các đợt task song song không xung đột",
        "確定 Spec を衝突なしの並列 Task DAG へ分割"
      ),
      status: "running",
    });
    ctx.recordMilestone(state, "spawn", ctx.escCopy(
      `Planner organizing parallel waves (attempt ${attempt}/${maxAttempts})...`,
      `Planner đang phân chia công việc (lần ${attempt}/${maxAttempts})...`,
      `Planner が衝突なしの Task DAG を作成中 (${attempt}/${maxAttempts})...`
    ));
    ctx.saveState(state);
    ctx.recordActivity(state, "planner", "info", `Planning Task DAG (attempt ${attempt}/${maxAttempts})...`, "active", true);
    const res = await ctx.runner.run({
      workspaceRoot: ctx.options.workspaceRoot,
      runId: state.runId,
      taskId: "planner",
      prompt,
      model: plannerModel,
      configuredCliPath: ctx.options.configuredCliPath,
      resumeConversationId: plannerConvId,
      jsonSchema: DAG_JSON_SCHEMA,
      maxWallTimeMs: 5 * 60 * 1000,
      onEvent: ctx.createWorkerEventHandler(state, "planner"),
      onPid: (pid) => ctx.attachAgentPid(state, "planner", pid),
    });
    if (res.conversationId && res.exitCode === 0 && !res.timedOut && !res.quotaExceeded) {
      plannerConvId = res.conversationId;
    }
    ctx.addUsage(state, res.usage, plannerModel);
    if (ctx.manuallyStoppedTasks.delete(`${state.runId}::planner`)) {
      ctx.finishAgent(state, "planner", "stopped", res.usage.totalTokens, ctx.escCopy("Stopped by user", "Đã dừng", "停止済"));
      if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
        state.activeWorker = undefined;
        ctx.setStage(state, "STOPPED");
      }
      return false;
    }
    if (ctx.isStopped(state.runId)) {
      ctx.finishAgent(state, "planner", "stopped", res.usage.totalTokens);
      return false;
    }

    if (res.quotaExceeded) {
      const msg = ctx.handleQuotaExceededNotice(res.error);
      ctx.finishAgent(state, "planner", "stopped", res.usage.totalTokens, ctx.escCopy("Quota paused", "Hết hạn mức", "クォータ上限"));
      state.activeWorker = undefined;
      state.lastError = msg;
      ctx.setStage(state, "PAUSED_QUOTA");
      return false;
    }
    const dag = res.structuredOutput as TaskDag | undefined;
    if (!dag) {
      feedback = `Invalid or empty JSON output: ${res.error || "empty"}`;
      ctx.finishAgent(state, "planner", "failed", res.usage.totalTokens, feedback);
      continue;
    }
    dag.runId = state.runId;
    const scheduled = validateAndScheduleDag(state.spec!, dag);
    if (!scheduled.valid) {
      feedback = scheduled.issues.map((i) => `- [${i.code}] ${i.message}`).join("\n");
      ctx.finishAgent(state, "planner", "failed", res.usage.totalTokens, ctx.escCopy(`${scheduled.issues.length} issue(s), retrying`, `${scheduled.issues.length} điểm cần sửa, thử lại`, `要修正 ${scheduled.issues.length} 件・再試行`));
      ctx.recordActivity(state, "planner", "info", `Planner retrying (${scheduled.issues.length} issue(s))...`, "done", true);
      continue;
    }

    ctx.registerScheduledDag(state, dag, scheduled.waves);
    ctx.finishAgent(
      state,
      "planner",
      "completed",
      res.usage.totalTokens,
      ctx.escCopy(
        `${state.tasks.length} tasks / ${scheduled.waves.length} waves`,
        `${state.tasks.length} việc / ${scheduled.waves.length} đợt`,
        `${state.tasks.length} タスク / ${scheduled.waves.length} 回`
      )
    );
    ctx.recordMilestone(state, "done", ctx.escCopy(
      `Scheduled ${state.tasks.length} task(s) across ${scheduled.waves.length} wave(s)`,
      `Đã chia ${state.tasks.length} việc thành ${scheduled.waves.length} đợt`,
      `${scheduled.waves.length} Wave / ${state.tasks.length} タスクに分割完了`
    ));
    ctx.saveState(state);
    ctx.appendLedger(state.runId, `DAG scheduled into ${scheduled.waves.length} wave(s), ${state.tasks.length} task(s).`);
    return true;
  }

  state.lastError = ctx.escCopy(
    `Planner failed after ${maxAttempts} attempts: ${feedback}`,
    `Không thể chia việc tự động sau ${maxAttempts} lần thử: ${feedback}`,
    `Planner が ${maxAttempts} 回試行しても失敗しました: ${feedback}`
  );
  state.activeWorker = undefined;
  state.phaseDetail = state.lastError.slice(0, 140);
  ctx.setStage(state, "FAILED");
  return false;
}
