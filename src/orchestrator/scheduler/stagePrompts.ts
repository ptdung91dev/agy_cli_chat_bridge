import fs from "node:fs";
import path from "node:path";
import { buildReplyLanguageInstruction } from "../../services/replyLanguage.js";
import { locText } from "../../shared/formatters.js";
import type { UiLocale } from "../../shared/i18n.js";
import { buildPermissionRuleLines } from "../../shared/permissionPolicy.js";
import { buildDebugLogMarkdown, buildRunFinalReport, formatRunReportMarkdown } from "../../shared/runReport.js";
import type { ReplyLanguageMode } from "../../shared/types.js";
import type { QaTestReport, RunState } from "../types.js";
import { formatRunAttachmentsBlock } from "./attachments.js";
import type { DagSchedulerOptions } from "./schemas.js";

export function getSchedulerLocale(options: DagSchedulerOptions): UiLocale {
  return options.callbacks?.getLocale?.() ?? "en";
}

export function escSchedulerCopy(
  options: DagSchedulerOptions,
  en: string,
  vi: string,
  ja: string
): string {
  return locText(getSchedulerLocale(options), en, vi, ja);
}

export function buildActiveRulesBlock(options: DagSchedulerOptions): string {
  const policy = options.callbacks?.getPermissionPolicy?.();
  if (!policy) {
    return "Hard safety rules: Keep DB read-only (prisma generate/validate/format allowed).";
  }
  const lines = buildPermissionRuleLines(policy, getSchedulerLocale(options));
  return `Active permission rules:\n${lines.join("\n")}`;
}

export function buildLanguageRuleBlock(options: DagSchedulerOptions): string {
  const langCfg = options.callbacks?.getReplyLanguageSettings?.();
  const mode: ReplyLanguageMode = langCfg?.mode ?? getSchedulerLocale(options);
  const custom = langCfg?.custom ?? "";
  const base = buildReplyLanguageInstruction(mode, custom);
  const jsonRule =
    mode === "vi"
      ? "Mọi nội dung dành cho người dùng và trường JSON (reason, interpretation, goals, title, brief, summary, risks, message, fix, intentCheck, failedCriteria, file báo cáo .md) BẮT BUỘC phải viết bằng tiếng Việt có dấu Unicode đầy đủ (TUYỆT ĐỐI không viết tiếng Việt không dấu; giữ nguyên định danh code, lệnh, đường dẫn)."
      : mode === "ja"
      ? "ユーザー向けの説明および JSON フィールド（reason, interpretation, goals, title, brief, summary, risks, message, fix, intentCheck, failedCriteria など）は必ず自然な日本語で記述してください（コード・識別子・コマンド・パスは原文のまま）。"
      : "ALL user-facing prose and JSON fields (reason, interpretation, goals, title, brief, summary, risks, message, fix, intentCheck, failedCriteria) MUST strictly follow the configured Response Language above (keep code identifiers, commands, and file paths verbatim).";
  return base ? `${base}\n${jsonRule}` : jsonRule;
}

export function buildCraftsmanshipRulesBlock(): string {
  return [
    "Craftsmanship & Anti-AI-Slop rules (strict for UI & copy):",
    "- Typography & copy: NEVER use em-dashes ('—' / '―') or en-dashes ('–') as prose separators; use standard punctuation (comma, colon, period, parentheses, or '·'). Keep copy concise, natural, and free of AI filler slogans or decorative emoji clutter. Before finishing, scan edited files and replace ALL remaining long-hyphens ('—', '―', '–') with natural punctuation.",
    "- UI/UX style: Avoid stereotypical AI-generated templates: no gratuitous purple/neon gradients, glowing shadows, glassmorphism blur cards, colored border-left accent stripes on boxes, or overly rounded bubble containers unless explicitly requested.",
    "- Layout discipline: Use crisp, restrained radii (2px-6px for controls/cards), subtle hairline borders, balanced information density, and avoid box-inside-box nesting. Reuse the project's existing design tokens and native patterns.",
  ].join("\n");
}

export function formatQaReportSummaryForPrompt(qa?: QaTestReport): string {
  if (!qa) return "";
  const testsRun = Array.isArray(qa.testsRun) ? qa.testsRun : [];
  const defects = Array.isArray(qa.defects) ? qa.defects : [];
  const passedTests = testsRun.filter((t) => t.passed).length;
  const dismissed = new Set(qa.dismissedDefectIds || []);
  const roundLabel = qa.round ? ` round=${qa.round}` : "";
  const staleTag = qa.stale ? " [STALE - not yet re-tested after latest edits]" : "";
  const lines: string[] = [
    `QA Test Engineer report:${roundLabel} verdict=${qa.verdict} (${passedTests}/${testsRun.length} test(s) passed)${staleTag}`,
  ];
  if (qa.unverifiedExecution) {
    lines.push(
      "[WARNING: unverifiedExecution - QA reported command tests without executing any run_command tool. Do NOT trust PASS blindly.]"
    );
  }
  if (qa.summary) lines.push(`QA summary: ${qa.summary.slice(0, 500)}`);
  const failedTests = testsRun.filter((t) => !t.passed);
  for (const ft of failedTests.slice(0, 8)) {
    lines.push(`- [FAILED TEST] ${ft.name}${ft.command ? ` (${ft.command})` : ""}: ${ft.details.slice(0, 260)}`);
  }
  const blockingDefects = defects.filter(
    (d) => (d.severity === "blocker" || d.severity === "major") && !dismissed.has(d.id)
  );
  for (const d of blockingDefects.slice(0, 10)) {
    lines.push(
      `- [QA ${d.severity}] ${d.id} (${d.area}): actual=${d.actual.slice(0, 240)} | expected=${d.expected.slice(0, 200)} | repro=${d.reproSteps.slice(0, 200)}${d.suggestedFix ? ` | suggestedFix=${d.suggestedFix.slice(0, 200)}` : ""}`
    );
  }
  const dismissedDefects = defects.filter((d) => dismissed.has(d.id));
  for (const d of dismissedDefects.slice(0, 6)) {
    lines.push(`- [QA DISMISSED] ${d.id} (${d.area}): dismissed with verified workspace evidence`);
  }
  return lines.join("\n");
}

export function extractPrimaryDeliverableExcerpt(
  workspaceRoot: string,
  touchedFiles: string[]
): { file: string; preview: string } | undefined {
  const wsRoot = path.resolve(workspaceRoot);
  const candidates = Array.from(
    new Set(
      (touchedFiles || [])
        .map((f) => String(f || "").trim().replace(/\\/g, "/").replace(/^\.\//, ""))
        .filter((f) => f.length > 0 && /\.md$/i.test(f) && !f.startsWith(".agy-run/"))
    )
  );
  if (candidates.length === 0) return undefined;
  candidates.sort((a, b) => {
    const score = (p: string) =>
      /(?:^|\/)(?:ai\/|research|report|analysis|summary)/i.test(p) ? 0 : 1;
    return score(a) - score(b);
  });
  for (const rel of candidates) {
    const abs = path.resolve(wsRoot, rel);
    const relCheck = path.relative(wsRoot, abs);
    if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) continue;
    try {
      if (!fs.statSync(abs).isFile()) continue;
      const raw = fs.readFileSync(abs, "utf8").slice(0, 12000).replace(/\r\n/g, "\n").trim();
      if (!raw) continue;
      const cleaned = raw.replace(/\n{3,}/g, "\n\n");
      const limit = 1600;
      if (cleaned.length <= limit) {
        return { file: rel, preview: cleaned };
      }
      const cut = cleaned.slice(0, limit);
      const lastNl = cut.lastIndexOf("\n");
      const bounded = (lastNl > 400 ? cut.slice(0, lastNl) : cut).trimEnd();
      return { file: rel, preview: `${bounded}\n...` };
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * Shared Context Briefing (reduces cross-CLI re-reading & saves tokens):
 * written deterministically after Spec, Plan, and each completed Task so subsequent
 * workers read one concise summary instead of re-exploring the whole repository.
 */
export function writeSharedBriefingFile(targetPath: string, state: RunState): void {
  const lines: string[] = [
    `# Shared Briefing: ${state.runId}`,
    `Original Request: ${state.originalRequest}`,
    `Stage: ${state.stage} | Flow: ${state.flowTier}`,
    `Total Tokens: ${state.usage.totalTokens} (cache read: ${state.usage.cachedReadTokens})`,
    "",
  ];
  const attachmentsBlock = formatRunAttachmentsBlock(state.attachments);
  if (attachmentsBlock) {
    lines.push("## Attached Files/Images");
    lines.push(attachmentsBlock);
    lines.push("");
  }
  if (state.triage) {
    lines.push("## Request Triage");
    lines.push(
      `Category: ${state.triage.category} | Strategy: ${state.triage.strategy} | Source: ${state.triage.source}${state.triage.autoEscalated ? ` (auto-escalated: ${state.triage.autoEscalateReason})` : ""}`
    );
    lines.push(`Reason: ${state.triage.reason}`);
    if (state.triage.riskSignals.length > 0) {
      lines.push(`Risks: ${state.triage.riskSignals.join(", ")}`);
    }
    lines.push("");
  }
  if (state.spec) {
    lines.push("## Locked Spec Summary");
    lines.push(state.spec.interpretation);
    lines.push("### Requirements");
    for (const r of state.spec.requirements) {
      const files = r.changeLocations.map((c) => c.path).join(", ");
      lines.push(`- [${r.priority}] ${r.id}: ${r.text} (files: ${files})`);
    }
    lines.push("");
  }
  if (state.tasks.length > 0) {
    lines.push("## Task Status & Completed Work");
    for (const t of state.tasks) {
      const changed = t.changedFiles.length > 0 ? ` | changed: ${t.changedFiles.join(", ")}` : "";
      lines.push(`- ${t.task.id} [${t.status}] (wave ${t.waveIndex + 1}) ${t.task.title}${changed}`);
    }
    lines.push("");
  }
  if (state.touchedFiles.length > 0) {
    lines.push(`## Touched Files (${state.touchedFiles.length})`);
    lines.push(state.touchedFiles.map((f) => `- ${f}`).join("\n"));
    lines.push("");
  }
  if (state.qaReport) {
    const testsRun = Array.isArray(state.qaReport.testsRun) ? state.qaReport.testsRun : [];
    const defects = Array.isArray(state.qaReport.defects) ? state.qaReport.defects : [];
    const dismissed = new Set(state.qaReport.dismissedDefectIds || []);
    const qaPassed = testsRun.filter((t) => t.passed).length;
    const qaFlags = [
      state.qaReport.round ? `round ${state.qaReport.round}` : "",
      state.qaReport.stale ? "STALE" : "",
      state.qaReport.unverifiedExecution ? "unverifiedExecution" : "",
    ].filter(Boolean);
    lines.push(
      `## QA Testing (${state.qaReport.verdict} · ${qaPassed}/${testsRun.length} tests${qaFlags.length > 0 ? ` · ${qaFlags.join(" · ")}` : ""})`
    );
    if (state.qaReport.stale) {
      lines.push("- [STALE] Code changed after this QA run and has not been re-tested yet.");
    }
    if (state.qaReport.unverifiedExecution) {
      lines.push("- [unverifiedExecution] QA reported command tests without executing any run_command tool.");
    }
    if (state.qaReport.summary) lines.push(state.qaReport.summary);
    for (const d of defects.slice(0, 8)) {
      const dismissedTag = dismissed.has(d.id) ? " [DISMISSED]" : "";
      lines.push(`- [${d.severity}] ${d.id}${dismissedTag} ${d.area}: ${d.actual} (expected: ${d.expected})`);
    }
    lines.push("");
  }
  const decisionItems = (state.escalations || []).filter(
    (e) => Boolean(e.resolution) || e.id.startsWith("esc-acc-")
  );
  if (decisionItems.length > 0) {
    lines.push("## User Decisions & Prior Feedback");
    for (const e of decisionItems.slice(-8)) {
      const resText = e.resolution ? ` | resolution: ${e.resolution}` : "";
      const msgText = (e.message || "").replace(/\s+/g, " ").trim().slice(0, 300);
      lines.push(`- ${e.title}${resText}${msgText ? `: ${msgText}` : ""}`);
    }
    lines.push("");
  }
  try {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, lines.join("\n"), "utf8");
  } catch {
    // Best-effort cache write
  }
}

export function writeDebugLogFile(
  runDir: string,
  options: DagSchedulerOptions,
  state: RunState
): string | null {
  try {
    const ledgerPath = path.join(runDir, "ledger.md");
    let ledgerText = "";
    if (fs.existsSync(ledgerPath)) {
      ledgerText = fs.readFileSync(ledgerPath, "utf8");
    }
    const md = buildDebugLogMarkdown(state, {
      platform: process.platform,
      nodeVersion: process.version,
      locale: getSchedulerLocale(options),
      policy: options.callbacks?.getPermissionPolicy?.(),
      leadModel: options.reviewerModel,
      workerModel: options.workerModel,
      ledgerText,
    });
    const debugPath = path.join(runDir, "debug.md");
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(debugPath, md, "utf8");
    return debugPath;
  } catch {
    return null;
  }
}

export function persistFinalReportFile(
  runDir: string,
  options: DagSchedulerOptions,
  state: RunState,
  saveState: (state: RunState) => void
): void {
  const locale = options.callbacks?.getLocale?.() || "en";
  const excerpt = extractPrimaryDeliverableExcerpt(options.workspaceRoot, state.touchedFiles);
  const draft = buildRunFinalReport(state, locale, undefined, excerpt);
  try {
    const reportPath = path.join(runDir, "report.md");
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, formatRunReportMarkdown(state, draft, locale), "utf8");
    draft.markdownPath = "report.md";
  } catch {
    // Non-fatal: omit markdownPath so UI only links to existing report.md
  }
  state.finalReport = draft;
  saveState(state);
  writeDebugLogFile(runDir, options, state);
}
