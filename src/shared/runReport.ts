import type { RunFinalReport, RunState } from "../orchestrator/types.js";
import { formatCompactTokens } from "./chatFeatures.js";
import type { UiLocale } from "./i18n.js";

function pickReportCopy(locale: UiLocale, en: string, vi: string, ja: string): string {
  return locale === "vi" ? vi : locale === "ja" ? ja : en;
}

/** Build structured end-of-run summary report deterministically from RunState (zero extra tokens). */
export function buildRunFinalReport(
  state: RunState,
  locale: UiLocale = "en",
  markdownPath?: string
): RunFinalReport {
  const outcome: RunFinalReport["outcome"] =
    state.stage === "COMPLETED"
      ? "completed"
      : state.stage === "FAILED"
      ? "failed"
      : state.stage === "STOPPED"
      ? "stopped"
      : state.stage === "WAITING_USER"
      ? "waiting_user"
      : "paused";

  const agentById = new Map((state.agents || []).map((a) => [a.id, a]));
  const workDone: RunFinalReport["workDone"] = (state.tasks || []).map((t) => {
    const ag = agentById.get(t.task.id);
    const fallbackSummary = (ag?.resultSummary || ag?.currentActivity || "").trim();
    return {
      taskId: t.task.id,
      title: t.task.title,
      role: t.task.role,
      status: t.status,
      summary: (t.summary || fallbackSummary || "").trim(),
      changedFiles: Array.isArray(t.changedFiles) ? t.changedFiles : [],
      risks: Array.isArray(t.risks) && t.risks.length > 0 ? t.risks : undefined,
      error: t.lastError?.trim() || undefined,
    };
  });

  const changedFiles = Array.from(
    new Set((state.touchedFiles || []).map((f) => String(f || "").trim()).filter(Boolean))
  );
  const evidence = Array.isArray(state.evidence) ? state.evidence : [];
  const failedEvidence = evidence.filter((e) => !e.passed);
  const completedTaskCount = workDone.filter((w) => w.status === "completed").length;

  const isReadOnlyAudit =
    state.triage?.category === "qa_or_audit" && !state.triage.shouldModifySourceCode;
  const headline =
    outcome === "completed"
      ? isReadOnlyAudit && changedFiles.length === 0
        ? pickReportCopy(
            locale,
            `Completed read-only audit (${completedTaskCount}/${workDone.length} task(s))`,
            `Hoàn thành rà soát chỉ đọc (${completedTaskCount}/${workDone.length} việc)`,
            `読み取り専用調査が完了しました（${completedTaskCount}/${workDone.length} タスク）`
          )
        : pickReportCopy(
            locale,
            `Completed ${completedTaskCount}/${workDone.length} task(s) · ${changedFiles.length} file(s) changed · Checks ${evidence.length - failedEvidence.length}/${evidence.length}`,
            `Hoàn thành ${completedTaskCount}/${workDone.length} việc · ${changedFiles.length} file thay đổi · Kiểm thử ${evidence.length - failedEvidence.length}/${evidence.length}`,
            `完了 ${completedTaskCount}/${workDone.length} タスク · 変更 ${changedFiles.length} 件 · 検証 ${evidence.length - failedEvidence.length}/${evidence.length}`
          )
      : outcome === "failed"
      ? pickReportCopy(
          locale,
          `Failed after ${completedTaskCount}/${workDone.length} task(s): ${(state.lastError || "Unknown error").slice(0, 140)}`,
          `Thất bại sau ${completedTaskCount}/${workDone.length} việc: ${(state.lastError || "Lỗi không xác định").slice(0, 140)}`,
          `失敗（${completedTaskCount}/${workDone.length} タスク完了）: ${(state.lastError || "不明なエラー").slice(0, 140)}`
        )
      : outcome === "stopped"
      ? pickReportCopy(
          locale,
          `Stopped at ${completedTaskCount}/${workDone.length} task(s)`,
          `Đã dừng ở ${completedTaskCount}/${workDone.length} việc`,
          `${completedTaskCount}/${workDone.length} タスクで停止しました`
        )
      : outcome === "waiting_user"
      ? pickReportCopy(
          locale,
          `Waiting for input (${completedTaskCount}/${workDone.length} task(s) done)`,
          `Đang chờ phản hồi (${completedTaskCount}/${workDone.length} việc đã xong)`,
          `確認待ち（${completedTaskCount}/${workDone.length} タスク完了）`
        )
      : pickReportCopy(
          locale,
          `Paused (${completedTaskCount}/${workDone.length} task(s) done)`,
          `Tạm dừng (${completedTaskCount}/${workDone.length} việc đã xong)`,
          `一時停止中（${completedTaskCount}/${workDone.length} タスク完了）`
        );

  const analysisParts: string[] = [];
  if (state.triage?.reason?.trim()) {
    analysisParts.push(
      `${pickReportCopy(locale, "Classification", "Phân loại", "分類")}: ${state.triage.category} -> ${state.triage.strategy} (${state.triage.reason.trim()})`
    );
  }
  if (state.spec?.interpretation?.trim()) {
    analysisParts.push(state.spec.interpretation.trim());
  }
  if (Array.isArray(state.spec?.goals) && state.spec.goals.length > 0) {
    analysisParts.push(
      `${pickReportCopy(locale, "Goals", "Mục tiêu", "目的")}: ${state.spec.goals.join("; ")}`
    );
  }
  const latestOpenEsc = [...(state.escalations || [])].reverse().find((e) => !e.resolved);
  if (outcome !== "completed") {
    if (state.lastError?.trim()) {
      analysisParts.push(
        `${pickReportCopy(locale, "Root cause / error", "Nguyên nhân / lỗi dừng", "停止理由 / エラー")}: ${state.lastError.trim()}`
      );
    } else if (latestOpenEsc?.message?.trim()) {
      analysisParts.push(
        `${pickReportCopy(locale, "Blocking issue", "Vấn đề đang chờ xử lý", "保留中の課題")}: ${latestOpenEsc.message.trim()}`
      );
    }
  }

  const issuesAndNotes: string[] = [];
  for (const w of workDone) {
    if (w.error) {
      issuesAndNotes.push(`[${w.taskId}] ${w.error}`);
    }
    for (const r of w.risks || []) {
      issuesAndNotes.push(`[${w.taskId}] ${r}`);
    }
  }
  for (const esc of state.escalations || []) {
    const tag = esc.resolved
      ? pickReportCopy(locale, "Resolved", "Đã xử lý", "解決済")
      : pickReportCopy(locale, "Open", "Chưa xử lý", "未解決");
    issuesAndNotes.push(`[${tag}] ${esc.title}${esc.resolution ? ` — ${esc.resolution}` : ""}`);
  }
  if (state.verifiedFalsePositiveAcs) {
    for (const [acId, fp] of Object.entries(state.verifiedFalsePositiveAcs)) {
      issuesAndNotes.push(
        `[${acId}] ${pickReportCopy(locale, "Verified equivalent by review", "Review xác nhận tương đương", "レビューで同等確認済")}: ${fp.reason}`
      );
    }
  }
  if (state.lastError?.trim() && outcome === "completed") {
    issuesAndNotes.push(
      `${pickReportCopy(locale, "Previous error (recovered)", "Lỗi trước đó (đã vượt qua)", "解消済みエラー")}: ${state.lastError.trim()}`
    );
  }

  return {
    generatedAt: state.updatedAt || state.createdAt || new Date().toISOString(),
    outcome,
    headline,
    rootCauseOrAnalysis: analysisParts.length > 0 ? analysisParts.join("\n") : undefined,
    acceptanceSummary: state.acceptanceSummary?.trim() || undefined,
    intentCheck: state.acceptanceIntentCheck?.trim() || undefined,
    workDone,
    changedFiles,
    verification: {
      total: evidence.length,
      passed: evidence.length - failedEvidence.length,
      failed: failedEvidence.length,
      failedItems: failedEvidence.map((e) => ({
        acId: e.acId,
        exitCode: e.exitCode,
        summary: (e.outputSummary || "").trim().slice(0, 600),
      })),
    },
    issuesAndNotes: Array.from(new Set(issuesAndNotes)),
    markdownPath,
  };
}

/** Format RunFinalReport into Markdown for report.md and clipboard copy. */
export function formatRunReportMarkdown(
  state: RunState,
  report: RunFinalReport,
  locale: UiLocale = "en"
): string {
  const lines: string[] = [
    `# ${pickReportCopy(locale, "Run Summary Report", "Báo cáo tổng hợp kết quả", "実行結果レポート")}: ${state.runId}`,
    "",
    `- **${pickReportCopy(locale, "Outcome", "Trạng thái", "結果")}**: ${report.outcome.toUpperCase()} (${state.stage})`,
    `- **${pickReportCopy(locale, "Summary", "Tóm tắt", "要約")}**: ${report.headline}`,
    `- **${pickReportCopy(locale, "Tokens", "Token đã dùng", "使用トークン")}**: ${formatCompactTokens(state.usage.totalTokens)}`,
    `- **${pickReportCopy(locale, "Generated at", "Thời điểm", "生成日時")}**: ${report.generatedAt}`,
    "",
    `## ${pickReportCopy(locale, "Original Request", "Yêu cầu gốc", "元の依頼")}`,
    state.originalRequest || "-",
    "",
  ];

  if (report.rootCauseOrAnalysis) {
    lines.push(
      `## ${pickReportCopy(locale, "Analysis & Root Cause", "Phân tích & Nguyên nhân", "分析・原因")}`,
      report.rootCauseOrAnalysis,
      ""
    );
  }

  if (report.acceptanceSummary || report.intentCheck) {
    lines.push(`## ${pickReportCopy(locale, "Final Acceptance", "Kết luận nghiệm thu", "最終受入判定")}`);
    if (report.acceptanceSummary) lines.push(report.acceptanceSummary);
    if (report.intentCheck) lines.push(`- **Intent check**: ${report.intentCheck}`);
    lines.push("");
  }

  lines.push(`## ${pickReportCopy(locale, "Work Completed", "Công việc đã thực hiện", "実施内容")}`);
  if (report.workDone.length === 0) {
    lines.push(`- ${pickReportCopy(locale, "No code tasks were scheduled.", "Không có tác vụ code nào được tạo.", "実行されたコードタスクはありません。")}`);
  } else {
    for (const w of report.workDone) {
      const filesSuffix = w.changedFiles.length > 0 ? ` (\`${w.changedFiles.join("`, `")}\`)` : "";
      lines.push(`- **[${w.taskId}]** ${w.title} — \`${w.status}\`${filesSuffix}`);
      if (w.summary) lines.push(`  - ${w.summary}`);
      if (w.error) lines.push(`  - Error: ${w.error}`);
    }
  }
  lines.push("");

  lines.push(`## ${pickReportCopy(locale, "Changed Files", "File đã thay đổi", "変更ファイル")} (${report.changedFiles.length})`);
  if (report.changedFiles.length === 0) {
    lines.push(`- ${pickReportCopy(locale, "None", "Không có", "なし")}`);
  } else {
    for (const f of report.changedFiles) {
      lines.push(`- \`${f}\``);
    }
  }
  lines.push("");

  lines.push(
    `## ${pickReportCopy(locale, "Verification", "Kết quả kiểm chứng", "検証結果")} (${report.verification.passed}/${report.verification.total})`
  );
  if (report.verification.failedItems.length > 0) {
    for (const fi of report.verification.failedItems) {
      lines.push(`- **[${fi.acId}]** (exit=${fi.exitCode ?? 1}): ${fi.summary}`);
    }
  } else if (report.verification.total > 0) {
    lines.push(`- ${pickReportCopy(locale, "All machine checks passed.", "Toàn bộ kiểm tra tự động đã đạt.", "すべての自動検証に合格しました。")}`);
  } else {
    lines.push(`- ${pickReportCopy(locale, "No machine checks recorded.", "Không có kiểm tra tự động nào.", "自動検証項目はありません。")}`);
  }
  lines.push("");

  if (report.issuesAndNotes.length > 0) {
    lines.push(`## ${pickReportCopy(locale, "Risks, Issues & Notes", "Lưu ý / Rủi ro / Vấn đề", "リスク・課題・メモ")}`);
    for (const note of report.issuesAndNotes) {
      lines.push(`- ${note}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
