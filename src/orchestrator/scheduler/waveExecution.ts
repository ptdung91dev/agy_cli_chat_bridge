import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_PERMISSION_POLICY,
  isDbMutatingCommand,
  resolveEffectiveFilePermissions,
} from "../../shared/permissionPolicy.js";
import {
  auditUnleasedPaths,
  auditWaveDelta,
  capturePreImage,
  captureWorkspaceManifest,
  matchesAnyPathPattern,
  rollbackTask,
  type WorkspaceManifest,
} from "../snapshotManager.js";
import { pathsMayOverlap } from "../specValidator.js";
import type { EscalationItem, RunState, TaskRuntimeState } from "../types.js";
import { WORKER_REPORT_JSON_SCHEMA } from "../workerRunner.js";
import type { SchedulerContext } from "./agentState.js";
import { TERMINAL_OR_PAUSED_STAGES } from "./schemas.js";
import {
  AC_CONTROL_PLANE_CMD_REGEX,
  AC_DYNAMIC_EVAL_REGEX,
  AC_SECRET_CMD_REGEX,
} from "./shellRunner.js";

export async function runWavesStage(
  ctx: SchedulerContext,
  state: RunState,
  defaultWorkerModel: string
): Promise<boolean> {
  const waveIndices = Array.from(new Set(state.tasks.map((t) => t.waveIndex))).sort((a, b) => a - b);

  for (const waveIdx of waveIndices) {
    if (ctx.isStopped(state.runId)) return false;
    const waveTasks = state.tasks.filter((t) => t.waveIndex === waveIdx && t.status !== "completed");
    if (waveTasks.length === 0) continue;

    const waveOwnedPaths = waveTasks.flatMap((t) => t.task.ownedPaths);
    const waveBefore = captureWorkspaceManifest(ctx.options.workspaceRoot);
    ctx.activeWaveBeforeManifest = { runId: state.runId, manifest: waveBefore };

    const decision = await ctx.options.callbacks?.getGovernorDecision?.();
    const allowedConcurrency = Math.max(
      1,
      Math.min(ctx.options.maxParallelWorkers ?? 3, decision?.maxWorkers ?? 3)
    );
    if (decision && decision.maxWorkers === 0) {
      ctx.activeWaveBeforeManifest = null;
      const reasonMsg = decision.reasons.join(" / ");
      state.escalations.push({
        id: `esc-res-${Date.now()}`,
        runId: state.runId,
        kind: "resource_pause",
        title: ctx.escCopy("Paused due to insufficient resources", "Tạm dừng do thiếu tài nguyên", "リソース不足のため一時停止しました"),
        message: reasonMsg,
        options: [
          ctx.escCopy("Resume", "Tiếp tục", "リソース確保後に再開"),
          ctx.escCopy("Abort", "Hủy", "中止"),
        ],
        createdAt: new Date().toISOString(),
      });
      state.activeWorker = undefined;
      state.lastError = reasonMsg;
      state.phaseDetail = reasonMsg.slice(0, 140);
      ctx.setStage(state, decision.snapshot.quota5hPct !== null && decision.snapshot.quota5hPct < 10 ? "PAUSED_QUOTA" : "PAUSED_RESOURCE");
      return false;
    }

    const wavePerms = resolveEffectiveFilePermissions(
      ctx.options.callbacks?.getPermissionPolicy?.() ?? DEFAULT_PERMISSION_POLICY
    );
    const allowWorkspaceFiles = wavePerms.workspaceEdit;
    const effectiveWaveOwnedPaths =
      waveTasks.length === 1 && allowWorkspaceFiles ? ["**"] : waveOwnedPaths;
    const waveApprovedPaths = waveTasks.flatMap(
      (tState) => getApprovedEscalationTargets(ctx, state, tState.task.id).paths
    );
    const effectiveWaveAuditPaths = Array.from(
      new Set([...effectiveWaveOwnedPaths, ...waveApprovedPaths])
    );

    // Partition wave tasks into conflict-free sub-batches after factoring in escalated approvedPaths
    const isSoloWorkspaceTask = waveTasks.length === 1 && allowWorkspaceFiles;
    const effectiveByTaskId = new Map<string, string[]>();
    for (const tState of waveTasks) {
      const extra = getApprovedEscalationTargets(ctx, state, tState.task.id).paths;
      effectiveByTaskId.set(
        tState.task.id,
        Array.from(new Set([...tState.task.ownedPaths, ...extra]))
      );
    }
    const subBatches: TaskRuntimeState[][] = [];
    for (const candidate of waveTasks) {
      const candPaths = effectiveByTaskId.get(candidate.task.id) || candidate.task.ownedPaths;
      let placed = false;
      for (const sb of subBatches) {
        if (sb.length >= allowedConcurrency) continue;
        const overlaps = sb.some((other) => {
          const otherPaths = effectiveByTaskId.get(other.task.id) || other.task.ownedPaths;
          return candPaths.some((p1) => otherPaths.some((p2) => pathsMayOverlap(p1, p2)));
        });
        if (!overlaps) {
          sb.push(candidate);
          placed = true;
          break;
        }
      }
      if (!placed) subBatches.push([candidate]);
    }

    for (const batch of subBatches) {
      if (ctx.isStopped(state.runId)) {
        ctx.activeWaveBeforeManifest = null;
        return false;
      }
      const results = await Promise.all(
        batch.map(async (tState) => {
          const ok = await executeSingleTask(
            ctx,
            state,
            tState,
            isSoloWorkspaceTask ? ["**"] : effectiveWaveAuditPaths,
            defaultWorkerModel,
            isSoloWorkspaceTask,
            subBatches[0] === batch && isSoloWorkspaceTask ? waveBefore : undefined
          );
          if (!ok && batch.length > 1) {
            for (const sibling of batch) {
              if (sibling.task.id !== tState.task.id && sibling.status !== "completed") {
                ctx.siblingCancelledTasks.add(`${state.runId}::${sibling.task.id}`);
              }
            }
            void ctx.runner.killAllForRun(state.runId);
          }
          return ok;
        })
      );
      if (results.some((ok) => !ok)) {
        ctx.activeWaveBeforeManifest = null;
        return false;
      }
    }

    // Tier 2 Wave Barrier audit (E16)
    const waveAfter = captureWorkspaceManifest(ctx.options.workspaceRoot);
    ctx.activeWaveBeforeManifest = null;
    const userDirty = ctx.options.callbacks?.getUserDirtyPaths?.() ?? new Set<string>();
    const waveAudit = auditWaveDelta(waveBefore, waveAfter, effectiveWaveAuditPaths, userDirty);
    if (waveAudit.violations.length > 0) {
      const msg = `${ctx.escCopy("Out-of-scope files", "File ngoài phạm vi", "範囲外ファイル")}: ${waveAudit.violations.join(", ")}`;
      ctx.appendLedger(state.runId, `Wave ${waveIdx} scope violation: ${waveAudit.violations.join(", ")}`);
      if (ctx.isTurboMode()) {
        ctx.appendLedger(state.runId, `Turbo mode: continuing past wave scope warning (${waveAudit.violations.join(", ")}).`);
        state.touchedFiles = Array.from(new Set([...state.touchedFiles, ...waveAudit.changed]));
        ctx.saveState(state);
        continue;
      }
      state.escalations.push({
        id: `esc-wave-${Date.now()}`,
        runId: state.runId,
        kind: "rule_violation",
        title: ctx.escCopy("Scope audit detected out-of-scope edits", "Phát hiện sửa file ngoài phạm vi", "範囲外の変更が検出されました"),
        message: msg,
        options: [
          ctx.escCopy("Continue", "Tiếp tục", "確認して続行"),
          ctx.escCopy("Abort", "Hủy", "中止"),
        ],
        createdAt: new Date().toISOString(),
      });
      state.activeWorker = undefined;
      state.lastError = msg;
      state.phaseDetail = msg.slice(0, 140);
      ctx.setStage(state, "WAITING_USER");
      return false;
    }
    state.touchedFiles = Array.from(new Set([...state.touchedFiles, ...waveAudit.changed]));
    ctx.saveState(state);
  }

  return true;
}

export function getApprovedEscalationTargets(
  ctx: SchedulerContext,
  state: RunState,
  taskId: string
): { resolvedEscs: EscalationItem[]; paths: string[]; cmds: string[] } {
  const resolvedEscs = state.escalations.filter((e) => e.taskId === taskId && e.resolved);
  const paths: string[] = [];
  const cmds: string[] = [];
  const secretPathRe = /(^|[\\/])(\.env(\.|$)|id_rsa|id_ed25519|credentials\.json|.*\.(?:pem|pfx|p12)$)/i;
  const controlPlaneRe = /(^|[\\/])(?:\.agy-run|\.git)(?:[\\/]|$)/i;
  const dbMode = ctx.options.callbacks?.getPermissionPolicy?.().dbAccessMode ?? "readonly";
  for (const esc of resolvedEscs) {
    if (/abort|cancel|stop|hủy|中止/i.test(esc.resolution || "")) continue;
    const rawTarget = (esc.targetPathOrCmd || "").trim();
    if (!rawTarget) continue;
    if (secretPathRe.test(rawTarget)) continue;
    if (controlPlaneRe.test(rawTarget)) continue;
    if (dbMode !== "readwrite" && isDbMutatingCommand(rawTarget)) continue;
    const hasShellMeta = /[;|&<>(){}]/.test(rawTarget);
    if (!hasShellMeta && !rawTarget.startsWith("-")) {
      if (/[*?]/.test(rawTarget)) continue;
      const normRaw = rawTarget.replace(/\\/g, "/").replace(/\/+$/, "");
      if (!normRaw || normRaw === "." || normRaw === "./") continue;
      const resolved = path.resolve(ctx.options.workspaceRoot, rawTarget);
      const relToRoot = path.relative(path.resolve(ctx.options.workspaceRoot), resolved);
      const normRel = relToRoot.replace(/\\/g, "/");
      if (controlPlaneRe.test(normRel) || secretPathRe.test(normRel)) continue;
      const insideWorkspace = Boolean(relToRoot) && !relToRoot.startsWith("..") && !path.isAbsolute(relToRoot);
      const looksLikeFilePath =
        !/\s/.test(rawTarget) ||
        ((rawTarget.includes("/") || rawTarget.includes("\\")) && insideWorkspace) ||
        (insideWorkspace && fs.existsSync(resolved));
      if (looksLikeFilePath) {
        if (insideWorkspace) {
          paths.push(normRel);
        }
        continue;
      }
    }
    if (AC_CONTROL_PLANE_CMD_REGEX.test(rawTarget)) continue;
    if (AC_SECRET_CMD_REGEX.test(rawTarget)) continue;
    if (/(?:^|[\s;|&(])(?:powershell|pwsh)(?:\.exe)?(?:\s+[^\r\n;|&]*?)?\s+-(?:e|ec|enc|encodedcommand)\b/i.test(rawTarget)) continue;
    if (AC_DYNAMIC_EVAL_REGEX.test(rawTarget)) continue;
    cmds.push(rawTarget);
  }
  return { resolvedEscs, paths, cmds };
}

export async function executeSingleTask(
  ctx: SchedulerContext,
  state: RunState,
  tState: TaskRuntimeState,
  activeWaveOwnedPaths: string[],
  defaultWorkerModel: string,
  workspaceWide: boolean = false,
  initialBeforeManifest?: WorkspaceManifest
): Promise<boolean> {
  if (ctx.isStopped(state.runId) || TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
    return false;
  }
  const { task } = tState;
  const taskKey = `${state.runId}::${task.id}`;
  if (ctx.siblingCancelledTasks.delete(taskKey)) {
    return false;
  }
  const { resolvedEscs, paths: approvedPaths, cmds: approvedCmds } =
    getApprovedEscalationTargets(ctx, state, task.id);
  const effectiveOwnedPaths = workspaceWide
    ? ["**"]
    : Array.from(new Set([...task.ownedPaths, ...approvedPaths]));
  const normOwned = new Set(
    effectiveOwnedPaths.map((p) => p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase())
  );
  // Never let a planner mistake mark a task's own ownedPaths as forbidden
  const sanitizedForbidden = (task.forbiddenPaths || []).filter(
    (p) => !normOwned.has(p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase())
  );
  const leaseOwnedPaths = effectiveOwnedPaths;
  const leaseForbiddenPaths = workspaceWide ? [] : sanitizedForbidden;
  const leaseAllowedCommandPrefixes = Array.from(
    new Set([...(task.allowedCommandPrefixes || []), ...approvedCmds])
  );
  const acquired = ctx.leaseManager.acquire({
    runId: state.runId,
    taskId: task.id,
    ownedPaths: leaseOwnedPaths,
    forbiddenPaths: leaseForbiddenPaths,
    allowedCommandPrefixes:
      leaseAllowedCommandPrefixes.length > 0 ? leaseAllowedCommandPrefixes : undefined,
  });
  if (!acquired) {
    return ctx.failRunFromTask(
      state,
      tState,
      ctx.escCopy(
        `Task '${task.id}' failed to acquire canonical path lease.`,
        `Tác vụ '${task.id}' không thể khóa phạm vi file cần sửa.`,
        `タスク '${task.id}' のパスロックを取得できませんでした。`
      ),
      0,
      "blocked"
    );
  }

  const beforeManifest = initialBeforeManifest ?? captureWorkspaceManifest(ctx.options.workspaceRoot);
  if (workspaceWide || effectiveOwnedPaths.includes("**")) {
    capturePreImage(ctx.options.workspaceRoot, state.runId, task.id, ["**"], beforeManifest, {
      preserveExisting: true,
    });
  } else {
    const preImagePaths = effectiveOwnedPaths.filter((p) => p !== "**");
    const effectivePreImagePaths =
      preImagePaths.length > 0 ? preImagePaths : state.touchedFiles.filter((p) => p !== "**");
    if (effectivePreImagePaths.length > 0) {
      capturePreImage(
        ctx.options.workspaceRoot,
        state.runId,
        task.id,
        effectivePreImagePaths,
        beforeManifest,
        { preserveExisting: true }
      );
    }
  }
  tState.status = "running";
  tState.attempts += 1;
  tState.startedAt = new Date().toISOString();
  ctx.saveState(state);

  const leaseHeartbeat = setInterval(() => {
    ctx.leaseManager.heartbeat(state.runId, task.id, tState.conversationId);
  }, 60 * 1000);

  try {
    const resolutionNote =
      resolvedEscs.length > 0
        ? `\nUser already resolved prior escalation(s) for this task:\n${resolvedEscs
            .slice(-3)
            .map((e) => `- ${e.title}: chosen="${e.resolution || "approved"}"`)
            .join("\n")}\nProceed without re-escalating the same item.`
        : "";
    const scopeLine = workspaceWide
      ? `Workspace scope: Full workspace allowed (running solo, no parallel worker conflicts; you may create/edit any non-secret file inside the workspace, including binary assets via shell/node). Preferred focus: ${task.ownedPaths.join(", ")}.`
      : `Owned paths (ONLY edit here): ${task.ownedPaths.join(", ")}`;
    const activePolicy = ctx.options.callbacks?.getPermissionPolicy?.();
    const deleteInstruction =
      activePolicy?.allowFileDelete === true
        ? "To delete files inside ownedPaths, run Remove-Item -LiteralPath 'rel/path1','rel/path2' as a standalone run_command with explicit literal paths (never chain with test commands, pipes, variables like $var, or wildcards)."
        : "File DELETE/MOVE permission is currently disabled in Settings: do NOT delete/move/rename files via shell; if deletion is required, report NEEDS_COORDINATOR.";
    const prompt = [
      ctx.languageRuleBlock(),
      `Follow worker-execute skill. Task ID: ${task.id} (${task.title})`,
      `Shared briefing (read first to reuse prior research & avoid re-scanning): ${ctx.getBriefingPath(state.runId)}`,
      scopeLine,
      deleteInstruction,
      `Forbidden paths: ${workspaceWide ? "(none inside workspace, except secrets)" : task.forbiddenPaths.join(", ") || "(none)"}`,
      task.doneCheck ? `Scoped check: ${task.doneCheck}` : "",
      `\nBrief:\n${task.brief}`,
      resolutionNote,
      `\n${ctx.activeRulesBlock()}\n${ctx.craftsmanshipRulesBlock()}\n${
        ctx.isTurboMode()
          ? "Turbo/No-question mode is active: do NOT pause or return NEEDS_COORDINATOR for routine choices; pick the best approach and finish the task."
          : "If blocked by a safety rule, do NOT retry: return status NEEDS_COORDINATOR with a concise user-friendly escalation."
      }${
        task.role === "fix"
          ? "\nNOTE: If an old 'git status' check reports ONLY pre-existing dirty files NOT touched by this run, do NOT revert them and do NOT return BLOCKED solely because of them; the verifier ignores untouched pre-existing changes automatically."
          : ""
      }\nIf a shell doneCheck fails due to quoting/PowerShell syntax, try at most 2 simple alternatives (e.g. Test-Path / read_file / npm test) and finish. Never loop retrying inline node -e commands.\nFinal JSON 'summary': write 1-3 short plain sentences (or at most 3 concise '- ' bullets) focused on the user-visible change and any real caveat/risk. Do NOT dump long numbered changelogs '(1)...(2)...(5)...' or internal symbol lists.`,
    ].join("\n");

    const fixRoundMatch = task.role === "fix" ? task.id.match(/^fix-r(\d+)/) : null;
    const fixRoundNum = fixRoundMatch ? Number(fixRoundMatch[1]) : Math.max(1, tState.waveIndex >= 1000 ? tState.waveIndex - 1000 : tState.waveIndex - 99);
    ctx.upsertAgent(state, {
      id: task.id,
      role: "worker",
      title: task.title,
      waveIndex: task.role === "fix" ? 100 + (fixRoundNum - 1) * 2 + 1 : 20 + tState.waveIndex,
      waveLabel:
        task.role === "fix"
          ? ctx.escCopy(
              `Fix (r${fixRoundNum})`,
              `Sửa lỗi (vòng ${fixRoundNum})`,
              `修正 (r${fixRoundNum})`
            )
          : ctx.escCopy(`Wave ${tState.waveIndex + 1}`, `Đợt ${tState.waveIndex + 1}`, `第${tState.waveIndex + 1}陣`),
      model: task.model || defaultWorkerModel,
      dependsOn: task.dependsOn,
      ownedPaths: task.ownedPaths,
      directiveSummary: (task.brief.split(/\r?\n/).find((l) => l.trim()) || task.title).slice(0, 180),
      status: "running",
    });
    if (ctx.siblingCancelledTasks.delete(taskKey)) {
      tState.status = "pending";
      tState.lastError = undefined;
      tState.finishedAt = new Date().toISOString();
      ctx.finishAgent(
        state,
        task.id,
        "stopped",
        0,
        ctx.escCopy("Cancelled", "Đã hủy", "中断")
      );
      ctx.saveState(state);
      return false;
    }
    ctx.recordActivity(state, task.id, "info", `Executing task: ${task.title}`, "active", true);
    const res = await ctx.runner.run({
      workspaceRoot: ctx.options.workspaceRoot,
      runId: state.runId,
      taskId: task.id,
      prompt,
      model: task.model || defaultWorkerModel,
      configuredCliPath: ctx.options.configuredCliPath,
      resumeConversationId: tState.conversationId,
      jsonSchema: WORKER_REPORT_JSON_SCHEMA,
      activeToolTimeoutMs: 12 * 60 * 1000,
      maxWallTimeMs: 30 * 60 * 1000,
      onEvent: ctx.createWorkerEventHandler(state, task.id),
      onPid: (pid) => ctx.attachAgentPid(state, task.id, pid),
    });
    ctx.addUsage(state, res.usage, task.model || defaultWorkerModel);
    tState.tokensUsed += res.usage.totalTokens;
    tState.conversationId = res.conversationId;
    const userDirtyForRollback = ctx.options.callbacks?.getUserDirtyPaths?.();
    if (ctx.manuallyStoppedTasks.delete(taskKey)) {
      rollbackTask(ctx.options.workspaceRoot, state.runId, task.id, userDirtyForRollback);
      tState.status = "blocked";
      tState.lastError = "Stopped by user.";
      tState.finishedAt = new Date().toISOString();
      ctx.finishAgent(
        state,
        task.id,
        "stopped",
        res.usage.totalTokens,
        ctx.escCopy("Stopped by user", "Đã dừng", "停止済")
      );
      if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
        state.activeWorker = undefined;
        ctx.setStage(state, "STOPPED");
      }
      return false;
    }
    if (ctx.siblingCancelledTasks.delete(taskKey)) {
      rollbackTask(ctx.options.workspaceRoot, state.runId, task.id, userDirtyForRollback);
      tState.status = "pending";
      tState.lastError = undefined;
      tState.finishedAt = new Date().toISOString();
      ctx.finishAgent(
        state,
        task.id,
        "stopped",
        res.usage.totalTokens,
        ctx.escCopy("Cancelled", "Đã hủy", "中断")
      );
      ctx.saveState(state);
      return false;
    }
    if (ctx.isStopped(state.runId)) {
      ctx.finishAgent(state, task.id, "stopped", res.usage.totalTokens);
      return false;
    }

    if (res.quotaExceeded) {
      rollbackTask(ctx.options.workspaceRoot, state.runId, task.id, userDirtyForRollback);
      tState.status = "pending";
      const msg = ctx.handleQuotaExceededNotice(res.error);
      ctx.finishAgent(
        state,
        task.id,
        "stopped",
        res.usage.totalTokens,
        ctx.escCopy("Quota paused", "Hết hạn mức", "クォータ上限")
      );
      if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
        state.activeWorker = undefined;
        state.lastError = msg;
        ctx.setStage(state, "PAUSED_QUOTA");
      }
      return false;
    }

    // Tier 1 post-task audit: check ONLY unleasedPaths (E16)
    const afterManifest = captureWorkspaceManifest(ctx.options.workspaceRoot);
    const userDirty = ctx.options.callbacks?.getUserDirtyPaths?.() ?? new Set<string>();
    const effectiveTier1OwnedPaths = Array.from(
      new Set([...activeWaveOwnedPaths, ...approvedPaths])
    );
    const audit = auditUnleasedPaths(beforeManifest, afterManifest, effectiveTier1OwnedPaths, userDirty);
    if (audit.violations.length > 0) {
      rollbackTask(ctx.options.workspaceRoot, state.runId, task.id, userDirtyForRollback);
      return ctx.failRunFromTask(
        state,
        tState,
        ctx.escCopy(
          `Task '${task.id}' modified out-of-scope file(s): ${audit.violations.join(", ")}`,
          `Tác vụ '${task.id}' đã sửa file ngoài phạm vi cho phép: ${audit.violations.join(", ")}`,
          `タスク '${task.id}' が許可範囲外のファイルを変更しました: ${audit.violations.join(", ")}`
        ),
        res.usage.totalTokens
      );
    }

    if (res.report?.status === "NEEDS_COORDINATOR") {
      const autoReason = res.report.escalation?.reason || res.report.summary || "Auto-approved";
      const autoTarget = String(res.report.escalation?.targetPathOrCmd || "");
      const escText = `${autoReason} ${autoTarget}`;
      const isDeleteChainingSyntaxOnly =
        /HARNESS_GUARD/i.test(escText) &&
        /only permits explicit literal|without pipelines|standalone command|ghép chuỗi.*Remove-Item/i.test(
          escText
        ) &&
        !/\.agy-run[\\/]|(?:^|[\s"'`])\.git[\\/]|control-plane|secret|outside.*(?:workspace|scope|ownedPaths)|reserved for another task|DELETE.*disabled/i.test(
          escText
        );
      const isControlPlaneGuard =
        !isDeleteChainingSyntaxOnly &&
        /HARNESS_GUARD|\.agy-run[\\/]|(?:^|[\s"'`])\.git[\\/]/i.test(escText);
      if (ctx.isTurboMode() && tState.attempts < 3 && !isControlPlaneGuard) {
        const autoResolution = isDeleteChainingSyntaxOnly
          ? "Auto-approved (Turbo mode): run Remove-Item -LiteralPath '<path>' as a standalone command without chaining test commands or variables"
          : "Auto-approved (Turbo mode)";
        state.escalations.push({
          id: `esc-${task.id}-${Date.now()}`,
          runId: state.runId,
          taskId: task.id,
          kind: "rule_violation",
          title: ctx.escCopy(
            `Auto-approved '${task.id}' (Turbo mode)`,
            `Tự động duyệt '${task.id}' (Chế độ Turbo)`,
            `'${task.id}' を自動承認 (Turbo モード)`
          ),
          message: autoReason,
          targetPathOrCmd: undefined,
          options: [],
          createdAt: new Date().toISOString(),
          resolved: true,
          resolution: autoResolution,
        });
        ctx.appendLedger(state.runId, `Turbo mode auto-approved escalation on '${task.id}': ${autoReason}`);
        const retryNode = state.agents?.find((a) => a.id === task.id);
        if (retryNode) {
          retryNode.tokens += res.usage.totalTokens;
        }
        clearInterval(leaseHeartbeat);
        ctx.leaseManager.release(state.runId, task.id);
        return await executeSingleTask(
          ctx,
          state,
          tState,
          activeWaveOwnedPaths,
          defaultWorkerModel,
          workspaceWide,
          beforeManifest
        );
      }
      tState.status = "needs_coordinator";
      tState.summary = res.report?.summary?.trim() || tState.summary;
      tState.lastError = res.report.escalation?.reason || res.report.summary;
      ctx.finishAgent(
        state,
        task.id,
        "needs_coordinator",
        res.usage.totalTokens,
        ctx.escCopy("Waiting for approval", "Chờ bạn duyệt", "承認待ち")
      );
      state.escalations.push({
        id: `esc-${task.id}-${Date.now()}`,
        runId: state.runId,
        taskId: task.id,
        kind: "rule_violation",
        title: ctx.escCopy(`'${task.id}' needs your decision`, `${task.id} cần bạn xác nhận`, `Worker '${task.id}' が判断を求めています`),
        message: `${tState.lastError}\nTarget: ${res.report.escalation?.targetPathOrCmd || "unknown"}\nProposal: ${res.report.escalation?.proposal || "none"}`,
        targetPathOrCmd: res.report.escalation?.targetPathOrCmd,
        options: [
          ctx.escCopy("Allow & Resume", "Cho phép & Tiếp tục", "許可して再開"),
          ctx.escCopy("Abort", "Hủy", "中止"),
        ],
        createdAt: new Date().toISOString(),
      });
      if (!TERMINAL_OR_PAUSED_STAGES.has(state.stage)) {
        state.activeWorker = undefined;
        ctx.setStage(state, "WAITING_USER");
      }
      return false;
    }

    const actualChanged = workspaceWide
      ? audit.changed
      : audit.changed.filter((f) => matchesAnyPathPattern(f, effectiveOwnedPaths));

    const blockSummary = String(res.report?.summary || "");
    const isSpecFalsePositiveBlocked =
      task.role === "fix" &&
      res.exitCode === 0 &&
      res.report?.status === "BLOCKED" &&
      actualChanged.length > 0 &&
      /spec\.json|false[- ]?(?:positive|negative)|-Encoding\s+UTF8|shell[- ]?quoting|brittle\s+regex/i.test(blockSummary) &&
      !/HARNESS_GUARD|out-of-scope|typecheck\s+fail|tsc\s+fail/i.test(blockSummary);

    if (isSpecFalsePositiveBlocked) {
      ctx.appendLedger(
        state.runId,
        `Preserved ${actualChanged.length} fix edit(s) from '${task.id}' despite BLOCKED citing spec.json false-positive check: ${blockSummary.slice(0, 200)}`
      );
    } else if (!res.report || res.report.status === "BLOCKED" || res.exitCode !== 0) {
      tState.summary = res.report?.summary?.trim() || tState.summary;
      rollbackTask(ctx.options.workspaceRoot, state.runId, task.id, userDirtyForRollback);
      const rawErr =
        res.error ||
        res.report?.summary ||
        ctx.escCopy(
          "Worker failed without a valid report.",
          "Worker dừng đột ngột hoặc không trả về kết quả hợp lệ.",
          "ワーカーが失敗しました。"
        );
      return ctx.failRunFromTask(
        state,
        tState,
        `${task.id}: ${rawErr}`,
        res.usage.totalTokens
      );
    }

    tState.status = "completed";
    tState.summary = res.report?.summary?.trim() || undefined;
    tState.risks = Array.isArray(res.report?.risks)
      ? res.report.risks.map((r) => String(r || "").trim()).filter(Boolean)
      : undefined;
    tState.changedFiles = Array.from(new Set([...(res.report?.changedFiles || []), ...actualChanged]));
    tState.finishedAt = new Date().toISOString();
    if (tState.changedFiles.length > 0) {
      state.touchedFiles = Array.from(new Set([...state.touchedFiles, ...tState.changedFiles]));
    }
    ctx.finishAgent(
      state,
      task.id,
      "completed",
      res.usage.totalTokens,
      ctx.escCopy(
        `${tState.changedFiles.length} file(s)`,
        `${tState.changedFiles.length} file`,
        `${tState.changedFiles.length} ファイル`
      )
    );
    ctx.writeSharedBriefing(state);
    ctx.recordMilestone(state, "done", ctx.escCopy(
      `Task '${task.id}' done (${tState.changedFiles.length} file(s))`,
      `Xong việc '${task.id}' (${tState.changedFiles.length} file)`,
      `タスク '${task.id}' 完了 (${tState.changedFiles.length} ファイル)`
    ));
    ctx.saveState(state);
    ctx.appendLedger(state.runId, `Task '${task.id}' completed (${tState.changedFiles.length} file(s)).`);
    return true;
  } finally {
    clearInterval(leaseHeartbeat);
    ctx.leaseManager.release(state.runId, task.id);
  }
}
