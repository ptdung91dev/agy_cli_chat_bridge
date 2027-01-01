import type { QaTestReport, RunFinalReport, RunState, TriageDecision } from "../orchestrator/types.js";
import type { PermissionPolicy } from "./permissionPolicy.js";
import { formatCompactTokens, formatElapsedDuration } from "./chatFeatures.js";
import type { UiLocale } from "./i18n.js";

function pickReportCopy(locale: UiLocale, en: string, vi: string, ja: string): string {
  return locale === "vi" ? vi : locale === "ja" ? ja : en;
}

const OUTCOME_LABELS: Record<RunFinalReport["outcome"], { en: string; vi: string; ja: string }> = {
  completed: { en: "Completed", vi: "Hoàn thành", ja: "完了" },
  failed: { en: "Failed", vi: "Thất bại", ja: "失敗" },
  stopped: { en: "Stopped", vi: "Đã dừng", ja: "停止" },
  waiting_user: { en: "Waiting for input", vi: "Đang chờ phản hồi", ja: "確認待ち" },
  paused: { en: "Paused", vi: "Tạm dừng", ja: "一時停止" },
};

/** Format a human-readable localized outcome label (browser + Node safe). */
export function formatOutcomeLabel(
  outcome: RunFinalReport["outcome"],
  locale: UiLocale = "en"
): string {
  const entry = OUTCOME_LABELS[outcome];
  return entry ? entry[locale] : String(outcome || "");
}

function stripLongDashes(text: string): string {
  return String(text || "")
    .replace(/(\d)\s*[–—―]\s*(\d)/g, "$1-$2")
    .replace(/([:;,.\u3002])\s*[—―–]\s*/g, "$1 ")
    .replace(/\s+[—―–]\s+/g, ", ")
    .replace(/[—―–]+/g, "-");
}

function maskProtectedSpans(input: string): { masked: string; restore: (s: string) => string } {
  const tokens: string[] = [];
  const stash = (match: string): string => {
    const id = tokens.length;
    tokens.push(match);
    return `\uE000${id}\uE001`;
  };
  // Protect fenced code, inline code, and URLs before splitting dense prose.
  const masked = input
    .replace(/```[\s\S]*?```/g, stash)
    .replace(/`[^`\r\n]+`/g, stash)
    .replace(/https?:\/\/[^\s<>]+/g, (rawUrl) => {
      let url = rawUrl;
      let trailing = "";
      while (/[.,;:!?'"\]]$/.test(url)) {
        trailing = url.slice(-1) + trailing;
        url = url.slice(0, -1);
      }
      while (url.endsWith(")")) {
        const opens = (url.match(/\(/g) || []).length;
        const closes = (url.match(/\)/g) || []).length;
        if (closes > opens) {
          trailing = ")" + trailing;
          url = url.slice(0, -1);
        } else {
          break;
        }
      }
      return `${stash(url)}${trailing}`;
    });
  const restore = (s: string): string =>
    s.replace(/\uE000(\d+)\uE001/g, (_, idx) => tokens[Number(idx)] ?? "");
  return { masked, restore };
}

function cleanLeadText(lead: string): string {
  return lead.replace(/[:;,\s]+$/g, "").trim();
}

function splitParagraphIntoLeadAndBullets(paragraph: string): { lead: string; bullets: string[] } {
  const trimmed = paragraph.trim();
  if (!trimmed) return { lead: "", bullets: [] };

  const { masked, restore } = maskProtectedSpans(trimmed);
  const lines = masked.split(/\r?\n/);

  // 1) Explicit line-start bullet or numbered list items
  const bulletLineRe = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/;
  if (lines.some((l) => bulletLineRe.test(l))) {
    const leadLines: string[] = [];
    const bullets: string[] = [];
    for (const rawLine of lines) {
      const m = bulletLineRe.exec(rawLine);
      if (m) {
        const item = m[1].trim();
        if (item) bullets.push(restore(item));
      } else if (bullets.length === 0) {
        if (rawLine.trim()) leadLines.push(rawLine.trim());
      } else if (rawLine.trim()) {
        bullets[bullets.length - 1] = `${bullets[bullets.length - 1]} ${restore(rawLine.trim())}`;
      }
    }
    if (bullets.length > 0) {
      return { lead: restore(leadLines.join(" ").trim()), bullets };
    }
  }

  const singleLine = masked.replace(/\s*\r?\n\s*/g, " ").trim();

  // 2) Inline tier/layer labels: "Tầng 1: ... Tầng 2: ... Lưu ý theo R5: ..."
  const tierMarkerRe = /(?:^|[\s.;:。\u3002])((?:Tầng|Tier|Layer)\s*\d+\s*[:：]|第\s*\d+\s*[層段階]\s*[:：])/gi;
  const tierMatches: Array<{ start: number; markerStart: number }> = [];
  let tm: RegExpExecArray | null;
  while ((tm = tierMarkerRe.exec(singleLine)) !== null) {
    const markerIdx = tm.index + tm[0].length - tm[1].length;
    tierMatches.push({ start: tm.index, markerStart: markerIdx });
  }
  if (tierMatches.length >= 2) {
    const leadRaw = singleLine.slice(0, tierMatches[0].markerStart).trim();
    const rawBullets: string[] = [];
    for (let i = 0; i < tierMatches.length; i++) {
      const start = tierMatches[i].markerStart;
      const end = i + 1 < tierMatches.length ? tierMatches[i + 1].markerStart : singleLine.length;
      const chunk = singleLine.slice(start, end).trim();
      if (!chunk) continue;
      if (i === tierMatches.length - 1) {
        // Also peel off a trailing note sentence like "Lưu ý theo R5: ..." / "Note: ..."
        const noteRe = /(?:[.;。\u3002]\s+)((?:Lưu ý(?:\s+theo\s+[\w-]+)?|Ghi chú|Note|Caveat|注意)\s*[:：][\s\S]+)$/i;
        const nm = noteRe.exec(chunk);
        if (nm && nm.index > 0) {
          const mainPart = chunk.slice(0, nm.index + 1).trim();
          const notePart = nm[1].trim();
          if (mainPart) rawBullets.push(restore(mainPart));
          if (notePart) rawBullets.push(restore(notePart));
          continue;
        }
      }
      rawBullets.push(restore(chunk));
    }
    if (rawBullets.length >= 2) {
      return { lead: restore(cleanLeadText(leadRaw)), bullets: rawBullets };
    }
  }

  // 3) Inline sequential parenthesized numbers: "(1) ... (2) ... (3) ..."
  const numMarkerRe = /(?:^|[\s:;.,。\u3002])\((\d{1,2})\)\s+/g;
  const seqMarkers: Array<{ num: number; markerStart: number; contentStart: number }> = [];
  let nm: RegExpExecArray | null;
  let expected = 1;
  while ((nm = numMarkerRe.exec(singleLine)) !== null) {
    const n = Number(nm[1]);
    if (n === expected) {
      const tokenStr = `(${nm[1]})`;
      const markerStart = nm.index + nm[0].indexOf(tokenStr);
      seqMarkers.push({ num: n, markerStart, contentStart: nm.index + nm[0].length });
      expected += 1;
    }
  }
  if (seqMarkers.length >= 2) {
    const leadRaw = singleLine.slice(0, seqMarkers[0].markerStart).trim();
    const bullets: string[] = [];
    for (let i = 0; i < seqMarkers.length; i++) {
      const start = seqMarkers[i].contentStart;
      const end = i + 1 < seqMarkers.length ? seqMarkers[i + 1].markerStart : singleLine.length;
      const chunk = restore(singleLine.slice(start, end).trim());
      if (chunk) bullets.push(chunk);
    }
    if (bullets.length >= 2) {
      return { lead: restore(cleanLeadText(leadRaw)), bullets };
    }
  }

  return { lead: restore(singleLine), bullets: [] };
}

/**
 * Split dense report prose (numbered "(1)...(2)...", "Tầng 1:... Tầng 2:...", or "- " lists)
 * into a concise lead line and bullet items without breaking URLs or code spans.
 */
export function splitReportSummary(text: string): { lead: string; bullets: string[] } {
  const normalized = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return { lead: "", bullets: [] };

  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (paragraphs.length === 1) {
    return splitParagraphIntoLeadAndBullets(paragraphs[0]);
  }

  let lead = "";
  const bullets: string[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const parsed = splitParagraphIntoLeadAndBullets(paragraphs[i]);
    if (i === 0) {
      lead = parsed.lead;
      bullets.push(...parsed.bullets);
    } else if (parsed.bullets.length > 0) {
      if (parsed.lead) {
        bullets.push(`${cleanLeadText(parsed.lead)}: ${parsed.bullets[0]}`);
        bullets.push(...parsed.bullets.slice(1));
      } else {
        bullets.push(...parsed.bullets);
      }
    } else if (parsed.lead) {
      if (!lead) lead = parsed.lead;
      else bullets.push(parsed.lead);
    }
  }
  return { lead, bullets };
}

function truncatePreservingSpans(text: string, maxChars: number): string {
  const cleaned = text.trim();
  if (cleaned.length <= maxChars) return cleaned;
  const limit = Math.max(12, maxChars - 3);
  const { masked, restore } = maskProtectedSpans(cleaned);

  // Build candidate cut directly on original string without splitting a protected span.
  let out = "";
  const re = /\uE000(\d+)\uE001|[^\uE000]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) {
    if (m[1] !== undefined) {
      const realSpan = restore(m[0]);
      if (out.length + realSpan.length <= limit) {
        out += realSpan;
      } else {
        break;
      }
    } else {
      const remaining = limit - out.length;
      if (remaining <= 0) break;
      if (m[0].length <= remaining) {
        out += m[0];
      } else {
        const slice = m[0].slice(0, remaining);
        const lastSpace = slice.lastIndexOf(" ");
        out += lastSpace > Math.floor(remaining * 0.4) ? slice.slice(0, lastSpace) : slice;
        break;
      }
    }
  }
  const trimmedOut = out.replace(/[,;:(\s]+$/g, "").trim();
  if (!trimmedOut) return `${cleaned.slice(0, limit).trim()}...`;
  return `${trimmedOut}...`;
}

/** Extract a concise, single-line user-friendly summary without cutting URLs or code spans. */
export function extractConciseSummary(text: string, maxChars: number = 220): string {
  const normalized = stripLongDashes(String(text || "").replace(/\r\n/g, "\n"))
    .replace(/^\s*#+\s+/, "")
    .trim();
  if (!normalized) return "";

  const { lead, bullets } = splitReportSummary(normalized);
  const cleanLead = lead.replace(/\s+/g, " ").trim();
  const base =
    cleanLead && (cleanLead.length >= 24 || bullets.length === 0)
      ? cleanLead
      : bullets.length > 0
      ? cleanLead
        ? `${cleanLeadText(cleanLead)}: ${bullets[0].replace(/\s+/g, " ").trim()}`
        : bullets[0].replace(/\s+/g, " ").trim()
      : normalized.replace(/\s+/g, " ").trim();

  if (base.length <= maxChars) return base;

  const { masked, restore } = maskProtectedSpans(base);
  const sentenceRe = /([.!?](?:\s+|$)|[\u3002])/g;
  let sm: RegExpExecArray | null;
  while ((sm = sentenceRe.exec(masked)) !== null) {
    const endIdx = sm.index + 1;
    const candidate = restore(masked.slice(0, endIdx)).trim();
    if (candidate.length >= 28 && candidate.length <= maxChars) {
      return candidate;
    }
    if (candidate.length > maxChars) break;
  }

  return truncatePreservingSpans(base, maxChars);
}

function normalizeForDedupe(text: string): string {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.。\u3002]+$/g, "")
    .toLowerCase();
}

function isBlockingCauseParagraph(paragraph: string): boolean {
  return /^(?:root cause|blocking issue|nguyên nhân|vấn đề đang chờ|停止理由|保留中の課題)\b/i.test(
    paragraph.trim()
  );
}

/**
 * Remove completed task summaries that are repeated verbatim inside executiveSummary.
 * Works on both freshly built reports and legacy state.finalReport payloads.
 */
export function dedupeExecutiveSummary(
  executiveSummary: string | undefined,
  workDone: Array<{ taskId?: string; title?: string; status?: string; summary?: string }> = [],
  outcome?: RunFinalReport["outcome"]
): string {
  const raw = String(executiveSummary || "").replace(/\r\n/g, "\n").trim();
  if (!raw) return "";

  const taskSummaryNorms = new Set<string>();
  for (const w of workDone || []) {
    if (w.status && w.status !== "completed") continue;
    const norm = normalizeForDedupe(w.summary || "");
    if (norm.length >= 16) taskSummaryNorms.add(norm);
  }

  const paragraphs = raw
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const kept: string[] = [];
  const seen = new Set<string>();
  for (const p of paragraphs) {
    const pNorm = normalizeForDedupe(p);
    if (!pNorm) continue;
    const keepForced = outcome && outcome !== "completed" && isBlockingCauseParagraph(p);
    if (!keepForced && taskSummaryNorms.has(pNorm)) {
      continue;
    }
    if (seen.has(pNorm)) continue;

    // Handle legacy single-newline concatenation where a line duplicates a long task summary.
    if (!keepForced && p.includes("\n") && taskSummaryNorms.size > 0) {
      const subLines = p.split(/\n/).map((l) => l.trim()).filter(Boolean);
      const filteredLines = subLines.filter((line) => {
        const lNorm = normalizeForDedupe(line);
        return !(lNorm.length >= 24 && taskSummaryNorms.has(lNorm));
      });
      if (filteredLines.length === 0) continue;
      const rejoined = filteredLines.join("\n");
      const rNorm = normalizeForDedupe(rejoined);
      if (!seen.has(rNorm)) {
        seen.add(rNorm);
        kept.push(rejoined);
      }
      continue;
    }

    seen.add(pNorm);
    kept.push(p);
  }

  return kept.join("\n\n");
}

const CATEGORY_LABELS: Record<TriageDecision["category"], { en: string; vi: string; ja: string }> = {
  qa_or_audit: {
    en: "Read-only research / audit",
    vi: "Nghiên cứu / Rà soát chỉ đọc",
    ja: "読み取り専用調査・監査",
  },
  prototype_demo: {
    en: "Prototype / Demo",
    vi: "Bản mẫu / Demo",
    ja: "プロトタイプ / デモ",
  },
  docs_or_config: {
    en: "Docs / Configuration",
    vi: "Tài liệu / Cấu hình",
    ja: "ドキュメント / 設定",
  },
  micro_fix: {
    en: "Small bugfix / UI tweak",
    vi: "Sửa lỗi nhỏ / Tinh chỉnh UI",
    ja: "小規模修正 / UI微調整",
  },
  single_feature: {
    en: "Single feature",
    vi: "Tính năng đơn lẻ",
    ja: "単一機能",
  },
  bug_investigation: {
    en: "Bug investigation",
    vi: "Điều tra nguyên nhân lỗi",
    ja: "バグ原因調査",
  },
  multi_change: {
    en: "Coordinated multi-file change",
    vi: "Thay đổi phối hợp nhiều file",
    ja: "複数箇所の協調変更",
  },
  complex_system: {
    en: "Complex / Architecture change",
    vi: "Thay đổi kiến trúc / Hệ thống phức tạp",
    ja: "複雑・アーキテクチャ変更",
  },
  unknown: {
    en: "General task",
    vi: "Tác vụ tổng quát",
    ja: "一般タスク",
  },
};

const STRATEGY_LABELS: Record<TriageDecision["strategy"], { en: string; vi: string; ja: string }> = {
  direct_execute: { en: "Direct execute", vi: "Thực thi trực tiếp", ja: "直接実行" },
  light_flow: { en: "Lightweight flow", vi: "Luồng gọn", ja: "軽量フロー" },
  standard_flow: { en: "Standard flow", vi: "Luồng chuẩn", ja: "標準フロー" },
  full_rigor: { en: "Full rigorous flow", vi: "Quy trình chặt chẽ đầy đủ", ja: "厳格フルフロー" },
};

/** Build structured end-of-run summary report deterministically from RunState (zero extra tokens). */
export function buildRunFinalReport(
  state: RunState,
  locale: UiLocale = "en",
  markdownPath?: string,
  deliverableExcerpt?: { file: string; preview: string }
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
  const completedTasks = workDone.filter((w) => w.status === "completed");
  const completedTaskCount = completedTasks.length;

  const isReadOnlyAudit =
    state.triage?.category === "qa_or_audit" && !state.triage.shouldModifySourceCode;
  const headline =
    outcome === "completed"
      ? isReadOnlyAudit
        ? pickReportCopy(
            locale,
            `Completed research/audit (${completedTaskCount}/${workDone.length} task(s) · ${changedFiles.length} file(s))`,
            `Hoàn thành nghiên cứu / rà soát (${completedTaskCount}/${workDone.length} việc · ${changedFiles.length} file)`,
            `調査・監査が完了しました（${completedTaskCount}/${workDone.length} タスク · ${changedFiles.length} 件）`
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

  const triageCatLabel = state.triage?.category
    ? CATEGORY_LABELS[state.triage.category]?.[locale] || state.triage.category
    : "";
  const triageStratLabel = state.triage?.strategy
    ? STRATEGY_LABELS[state.triage.strategy]?.[locale] || state.triage.strategy
    : "";
  const triageLabel = triageCatLabel
    ? `${triageCatLabel}${triageStratLabel ? ` (${triageStratLabel})` : ""}`
    : undefined;

  const latestOpenEsc = [...(state.escalations || [])].reverse().find((e) => !e.resolved);
  const executiveParts: string[] = [];
  if (outcome !== "completed") {
    if (state.lastError?.trim()) {
      executiveParts.push(
        `${pickReportCopy(locale, "Root cause / Error", "Nguyên nhân / Lỗi dừng", "停止理由 / エラー")}: ${state.lastError.trim()}`
      );
    } else if (latestOpenEsc?.message?.trim()) {
      executiveParts.push(
        `${pickReportCopy(locale, "Blocking issue", "Vấn đề đang chờ xử lý", "保留中の課題")}: ${latestOpenEsc.message.trim()}`
      );
    }
  }
  if (state.acceptanceSummary?.trim()) {
    executiveParts.push(state.acceptanceSummary.trim());
  } else {
    const conciseInterp = state.spec?.interpretation?.trim()
      ? extractConciseSummary(state.spec.interpretation.trim(), 240)
      : "";
    if (conciseInterp) {
      executiveParts.push(conciseInterp);
    }
    if (completedTasks.length > 0 && (outcome === "completed" || executiveParts.length === 0)) {
      const taskBullets = completedTasks
        .map((w) => {
          const concise = extractConciseSummary(w.summary, 160);
          return concise ? `- ${w.title}: ${concise}` : "";
        })
        .filter(Boolean)
        .slice(0, 3);
      if (taskBullets.length > 0) {
        executiveParts.push(taskBullets.join("\n"));
      }
    }
  }

  const rootCauseOrAnalysis = state.spec?.interpretation?.trim() || state.triage?.reason?.trim() || undefined;
  const scopeGoals = Array.isArray(state.spec?.goals)
    ? state.spec.goals.map((g) => String(g || "").trim()).filter(Boolean)
    : undefined;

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
    issuesAndNotes.push(`[${tag}] ${esc.title}${esc.resolution ? `: ${esc.resolution}` : ""}`);
  }
  if (state.verifiedFalsePositiveAcs) {
    for (const [acId, fp] of Object.entries(state.verifiedFalsePositiveAcs)) {
      issuesAndNotes.push(
        `[${acId}] ${pickReportCopy(locale, "Verified equivalent by review", "Review xác nhận tương đương", "レビューで同等確認済")}: ${fp.reason}`
      );
    }
  }
  if (state.qaReport) {
    const qaTests = Array.isArray(state.qaReport.testsRun) ? state.qaReport.testsRun : [];
    const qaDefects = Array.isArray(state.qaReport.defects) ? state.qaReport.defects : [];
    const qaPassed = qaTests.filter((t) => t.passed).length;
    const dismissed = new Set(state.qaReport.dismissedDefectIds || []);
    const qaBlocking = qaDefects.filter(
      (d) => (d.severity === "blocker" || d.severity === "major") && !dismissed.has(d.id)
    );
    const qaDismissedList = qaDefects.filter((d) => dismissed.has(d.id));
    if (
      state.qaReport.verdict === "FAIL" ||
      qaBlocking.length > 0 ||
      qaPassed < qaTests.length
    ) {
      const dismissedNote =
        qaDismissedList.length > 0
          ? `, ${qaDismissedList.length} ${pickReportCopy(locale, "defect(s) dismissed by Review", "lỗi đã được Review bác bỏ", "件をレビューで却下済")} (${qaDismissedList.map((d) => d.id).join(", ")})`
          : "";
      const overrideNote =
        state.qaReport.verdict === "FAIL" && qaBlocking.length === 0 && qaDismissedList.length > 0
          ? ` (${pickReportCopy(locale, "original verdict was FAIL, allowed to pass after major defect dismissal", "verdict gốc là FAIL, được cho qua sau khi bác bỏ lỗi major bằng bằng chứng workspace", "元判定は FAIL ですが major 不具合の却下により通過")})`
          : "";
      issuesAndNotes.push(
        `[QA Tester: ${state.qaReport.verdict}] ${qaPassed}/${qaTests.length} ${pickReportCopy(locale, "test(s) passed", "test đạt", "テスト合格")}${qaBlocking.length > 0 ? `, ${qaBlocking.length} ${pickReportCopy(locale, "blocking defect(s)", "lỗi nghiêm trọng", "重大な不具合")}` : ""}${dismissedNote}${overrideNote}${state.qaReport.summary ? ` · ${state.qaReport.summary.slice(0, 200)}` : ""}`
      );
    } else if (qaDismissedList.length > 0) {
      issuesAndNotes.push(
        `[QA Tester] ${qaDismissedList.length} ${pickReportCopy(locale, "defect(s) dismissed by Review", "lỗi đã được Review bác bỏ", "件をレビューで却下済")}: ${qaDismissedList.map((d) => d.id).join(", ")}`
      );
    }
    if (state.qaReport.unverifiedExecution) {
      issuesAndNotes.push(
        `[QA Tester] ${pickReportCopy(locale, "Unverified execution: reported command tests without running run_command.", "Chưa xác thực thực thi: báo cáo có test lệnh nhưng chưa chạy run_command thật.", "未検証の実行: run_command を実行せずコマンドテストを報告しました。")}`
      );
    }
    if (state.qaReport.stale) {
      issuesAndNotes.push(
        `[QA Tester] ${pickReportCopy(locale, "Stale: code changed after latest QA run and has not been re-tested.", "Chưa re-test: code đã thay đổi sau lần kiểm thử QA gần nhất.", "未再テスト: 最新の QA 実行後にコードが変更されました。")}`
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
    triageLabel,
    executiveSummary: executiveParts.length > 0 ? executiveParts.join("\n\n") : undefined,
    deliverableExcerpt: deliverableExcerpt ?? state.finalReport?.deliverableExcerpt,
    rootCauseOrAnalysis,
    scopeGoals: scopeGoals && scopeGoals.length > 0 ? scopeGoals : undefined,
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
  const outcomeLabel = formatOutcomeLabel(report.outcome, locale);
  const showStageCode =
    Boolean(state.stage) &&
    state.stage.toUpperCase() !== report.outcome.toUpperCase();
  const outcomeValue = showStageCode ? `${outcomeLabel} (${state.stage})` : outcomeLabel;

  const lines: string[] = [
    `# ${pickReportCopy(locale, "Run Summary Report", "Báo cáo tổng hợp kết quả", "実行結果レポート")}: ${state.runId}`,
    "",
    `- **${pickReportCopy(locale, "Outcome", "Trạng thái", "結果")}**: ${outcomeValue}`,
    `- **${pickReportCopy(locale, "Summary", "Tóm tắt", "要約")}**: ${report.headline}`,
    ...(report.triageLabel
      ? [`- **${pickReportCopy(locale, "Task type", "Loại yêu cầu", "分類")}**: ${report.triageLabel}`]
      : []),
    `- **${pickReportCopy(locale, "Tokens", "Token đã dùng", "使用トークン")}**: ${formatCompactTokens(state.usage.totalTokens)}`,
    `- **${pickReportCopy(locale, "Generated at", "Thời điểm", "生成日時")}**: ${report.generatedAt}`,
    "",
    `## ${pickReportCopy(locale, "Original Request", "Yêu cầu gốc", "元の依頼")}`,
    state.originalRequest || "-",
    "",
  ];

  const cleanedExec = dedupeExecutiveSummary(
    report.executiveSummary,
    report.workDone,
    report.outcome
  );
  const execText = cleanedExec || report.acceptanceSummary?.trim() || "";
  if (execText || report.intentCheck) {
    lines.push(
      `## ${pickReportCopy(locale, "Conclusion & Key Outcomes", "Kết luận & Kết quả chính", "結論・主な結果")}`
    );
    if (execText) {
      const { lead, bullets } = splitReportSummary(execText);
      if (bullets.length > 0) {
        if (lead) {
          lines.push(lead, "");
        }
        for (const bullet of bullets) {
          lines.push(`- ${bullet}`);
        }
        lines.push("");
      } else if (lead) {
        lines.push(lead, "");
      }
    }
    if (report.intentCheck) {
      lines.push(
        `- **${pickReportCopy(locale, "Intent check", "Đối chiếu yêu cầu gốc", "元の依頼との整合性")}**: ${report.intentCheck}`,
        ""
      );
    }
  }

  if (report.deliverableExcerpt?.preview) {
    lines.push(
      `## ${pickReportCopy(locale, "Report Deliverable Preview", "Nội dung báo cáo chi tiết", "成果物レポート抜粋")}: \`${report.deliverableExcerpt.file}\``,
      report.deliverableExcerpt.preview,
      ""
    );
  }

  lines.push(`## ${pickReportCopy(locale, "Work Completed", "Công việc đã thực hiện", "実施内容")}`);
  if (report.workDone.length === 0) {
    lines.push(`- ${pickReportCopy(locale, "No code tasks were scheduled.", "Không có tác vụ code nào được tạo.", "実行されたコードタスクはありません。")}`);
  } else {
    for (const w of report.workDone) {
      const filesSuffix = w.changedFiles.length > 0 ? ` (\`${w.changedFiles.join("`, `")}\`)` : "";
      lines.push(`- **[${w.taskId}]** ${w.title} · \`${w.status}\`${filesSuffix}`);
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

  if (report.rootCauseOrAnalysis || (report.scopeGoals && report.scopeGoals.length > 0)) {
    lines.push(`## ${pickReportCopy(locale, "Analyzed Scope & Goals", "Phạm vi & Mục tiêu đã phân tích", "分析された範囲と目標")}`);
    if (report.rootCauseOrAnalysis) lines.push(report.rootCauseOrAnalysis);
    if (report.scopeGoals && report.scopeGoals.length > 0) {
      lines.push("");
      for (const g of report.scopeGoals) lines.push(`- ${g}`);
    }
    lines.push("");
  }

  if (report.issuesAndNotes.length > 0) {
    lines.push(`## ${pickReportCopy(locale, "Risks, Issues & Notes", "Lưu ý / Rủi ro / Vấn đề", "リスク・課題・メモ")}`);
    for (const note of report.issuesAndNotes) {
      lines.push(`- ${note}`);
    }
    lines.push("");
  }

  return stripLongDashes(lines.join("\n"));
}

export function formatQaReportMarkdown(
  state: RunState,
  report: QaTestReport,
  locale: UiLocale = "en"
): string {
  const testsRun = Array.isArray(report.testsRun) ? report.testsRun : [];
  const edgeCasesChecked = Array.isArray(report.edgeCasesChecked) ? report.edgeCasesChecked : [];
  const defects = Array.isArray(report.defects) ? report.defects : [];
  const passedCount = testsRun.filter((t) => t.passed).length;
  const dismissed = new Set(Array.isArray(report.dismissedDefectIds) ? report.dismissedDefectIds : []);
  const title = pickReportCopy(locale, "QA Test Report", "Báo cáo Kiểm thử QA", "QA テストレポート");
  const lines: string[] = [
    `# ${title}: \`${state.runId}\``,
    "",
    `- **Verdict**: \`${report.verdict}\` (${passedCount}/${testsRun.length} ${pickReportCopy(locale, "test(s) passed", "test đạt", "テスト合格")})`,
  ];
  if (report.round) {
    lines.push(`- **${pickReportCopy(locale, "Round", "Vòng", "ラウンド")}**: ${report.round}`);
  }
  lines.push(`- **${pickReportCopy(locale, "Executed at", "Thời điểm", "実行日時")}**: ${report.executedAt}`);
  if (report.stale) {
    lines.push(
      `- **${pickReportCopy(locale, "Status", "Trạng thái", "状態")}**: ${pickReportCopy(locale, "STALE (code modified after this QA run, not yet re-tested)", "CHƯA RE-TEST (code đã sửa sau lượt QA này)", "未再テスト (この QA 実行後にコードが変更されました)")}`
    );
  }
  if (report.unverifiedExecution) {
    lines.push(
      `- **${pickReportCopy(locale, "Warning", "Cảnh báo", "警告")}**: ${pickReportCopy(locale, "unverifiedExecution (command tests were reported without executing any run_command tool)", "unverifiedExecution (báo cáo có test lệnh nhưng chưa thực thi lệnh run_command nào)", "unverifiedExecution (run_command を実行せずにコマンドテストが報告されました)")}`
    );
  }
  lines.push("");

  if (report.summary) {
    lines.push(`## ${pickReportCopy(locale, "Summary", "Tóm tắt", "概要")}`, report.summary, "");
  }

  lines.push(
    `## ${pickReportCopy(locale, "Tests Run", "Các bài test đã chạy", "実行したテスト")} (${passedCount}/${testsRun.length})`
  );
  if (testsRun.length === 0) {
    lines.push(`- ${pickReportCopy(locale, "No tests recorded.", "Không có bài test nào được ghi nhận.", "テスト記録はありません。")}`);
  } else {
    for (const tr of testsRun) {
      const badge = tr.passed ? "PASS" : "FAIL";
      lines.push(`- **[${badge}]** ${tr.name}${tr.command ? ` (\`${tr.command}\`)` : ""}`);
      if (tr.details) lines.push(`  - ${tr.details}`);
    }
  }
  lines.push("");

  lines.push(
    `## ${pickReportCopy(locale, "Edge Cases Checked", "Trường hợp biên đã kiểm tra", "確認したエッジケース")} (${edgeCasesChecked.length})`
  );
  if (edgeCasesChecked.length === 0) {
    lines.push(`- ${pickReportCopy(locale, "None listed.", "Không có.", "記載なし。")}`);
  } else {
    for (const ec of edgeCasesChecked) {
      lines.push(`- ${ec}`);
    }
  }
  lines.push("");

  lines.push(
    `## ${pickReportCopy(locale, "Defects Found", "Lỗi phát hiện", "検出された不具合")} (${defects.length})`
  );
  if (defects.length === 0) {
    lines.push(`- ${pickReportCopy(locale, "No defects reported.", "Không phát hiện lỗi.", "不具合は報告されていません。")}`);
  } else {
    for (const d of defects) {
      const statusTag = dismissed.has(d.id)
        ? ` [${pickReportCopy(locale, "DISMISSED", "ĐÃ BÁC BỎ", "却下済")}]`
        : "";
      lines.push(`- **[${d.severity}] ${d.id}** (${d.area})${statusTag}`);
      if (d.reproSteps) lines.push(`  - ${pickReportCopy(locale, "Repro", "Tái hiện", "再現手順")}: ${d.reproSteps}`);
      if (d.expected) lines.push(`  - ${pickReportCopy(locale, "Expected", "Kỳ vọng", "期待値")}: ${d.expected}`);
      if (d.actual) lines.push(`  - ${pickReportCopy(locale, "Actual", "Thực tế", "実際")}: ${d.actual}`);
      if (d.suggestedFix) lines.push(`  - ${pickReportCopy(locale, "Suggested fix", "Đề xuất sửa", "修正案")}: ${d.suggestedFix}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

export interface DebugLogOptions {
  extensionVersion?: string;
  platform?: string;
  nodeVersion?: string;
  locale?: UiLocale;
  policy?: PermissionPolicy;
  leadModel?: string;
  workerModel?: string;
  ledgerText?: string;
}

function escapeTableCell(raw: string): string {
  return String(raw || "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function computeAgentDebugElapsed(
  startedAt?: string,
  finishedAt?: string,
  activeElapsedMs?: number
): string {
  if (typeof activeElapsedMs === "number" && Number.isFinite(activeElapsedMs)) {
    return formatElapsedDuration(activeElapsedMs);
  }
  if (!startedAt) return "-";
  const s = Date.parse(startedAt);
  const e = finishedAt ? Date.parse(finishedAt) : NaN;
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return "-";
  return formatElapsedDuration(e - s);
}

/** Build a compact, single-file Markdown debug dump for improving the extension. Never includes base64 image payloads. */
export function buildDebugLogMarkdown(
  state: RunState,
  opts: DebugLogOptions = {}
): string {
  const lines: string[] = [
    `# Debug Log: ${state.runId}`,
    "",
    "## 1. Environment & Run Metadata",
    `- runId: \`${state.runId}\``,
    `- stage: \`${state.stage}\` | flowTier: \`${state.flowTier}\``,
    `- generatedAt: \`${new Date().toISOString()}\``,
    ...(opts.extensionVersion ? [`- extensionVersion: \`${opts.extensionVersion}\``] : []),
    `- platform: \`${opts.platform || "-"}\` | node: \`${opts.nodeVersion || "-"}\``,
    `- locale: \`${opts.locale || "-"}\``,
    `- leadModel: \`${opts.leadModel || "-"}\` | workerModel: \`${opts.workerModel || "-"}\``,
    `- specRound: ${state.specRound} | reviewRound: ${state.reviewRound}/${state.maxReviewRounds} | autoContinueAttempts: ${state.autoContinueAttempts ?? 0}`,
    `- activeElapsed: ${formatElapsedDuration(state.activeElapsedMs ?? 0)}`,
    `- tokens: total=${state.usage.totalTokens} (in=${state.usage.inputTokens}, out=${state.usage.outputTokens}, cache=${state.usage.cachedReadTokens}, thought=${state.usage.thoughtTokens})`,
  ];

  if (opts.policy) {
    lines.push(
      `- policy: workspaceFiles=${opts.policy.allowWorkspaceFiles}, outsideFiles=${opts.policy.allowOutsideWorkspaceFiles}, allowEdit=${opts.policy.allowFileEdit}, allowDelete=${opts.policy.allowFileDelete}, db=${opts.policy.dbAccessMode}, turbo=${opts.policy.turboNoQuestion}`
    );
  }
  lines.push("");

  lines.push("## 2. Request & Triage");
  const reqTrimmed = String(state.originalRequest || "").trim().slice(0, 1500);
  lines.push(reqTrimmed || "-");
  if (Array.isArray(state.attachments) && state.attachments.length > 0) {
    lines.push("", "Attachments:");
    for (const att of state.attachments) {
      lines.push(`- [${att.kind}] ${att.name} -> \`${att.path}\``);
    }
  }
  if (state.triage) {
    lines.push(
      "",
      `- category: \`${state.triage.category}\` | strategy: \`${state.triage.strategy}\` | tier: \`${state.triage.tier}\` | source: \`${state.triage.source}\``,
      `- shouldModifySourceCode: ${state.triage.shouldModifySourceCode} | autoEscalated: ${Boolean(state.triage.autoEscalated)}`,
      `- reason: ${state.triage.reason || "-"}`
    );
    if (Array.isArray(state.triage.riskSignals) && state.triage.riskSignals.length > 0) {
      lines.push(`- riskSignals: ${state.triage.riskSignals.join(", ")}`);
    }
  }
  lines.push("");

  lines.push("## 3. Agent Execution Table");
  const agents = state.agents || [];
  if (agents.length === 0) {
    lines.push("- (no agents recorded)");
  } else {
    lines.push("| id | role | status | model | elapsed | tokens | errors | summary |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const a of agents) {
      const errN = a.errorCount ?? a.errorDetails?.length ?? 0;
      const summary = escapeTableCell((a.resultSummary || a.currentActivity || "").slice(0, 120));
      lines.push(
        `| ${escapeTableCell(a.id)} | ${escapeTableCell(a.role)} | ${escapeTableCell(a.status)} | ${escapeTableCell(a.model || "-")} | ${computeAgentDebugElapsed(a.startedAt, a.finishedAt, a.activeElapsedMs)} | ${a.tokens} | ${errN} | ${summary} |`
      );
    }
  }
  lines.push("");

  lines.push("## 4. Errors, Failed Tools & Escalations");
  let wroteErrSection = false;
  if (state.lastError?.trim()) {
    lines.push(`- **lastError**: ${state.lastError.trim()}`);
    wroteErrSection = true;
  }
  for (const a of agents) {
    for (const d of a.errorDetails || []) {
      lines.push(`- **[${a.id}] errorDetail**: ${d}`);
      wroteErrSection = true;
    }
    for (const tl of a.tools || []) {
      if (tl.status === "error") {
        lines.push(`- **[${a.id}] tool error**: ${tl.name}${tl.target ? `: ${tl.target}` : ""}${tl.errorMessage ? ` (${tl.errorMessage})` : ""}`);
        wroteErrSection = true;
      }
    }
  }
  for (const esc of state.escalations || []) {
    lines.push(
      `- **[escalation ${esc.id}]** kind=\`${esc.kind}\` task=\`${esc.taskId || "-"}\` resolved=${Boolean(esc.resolved)}${esc.resolution ? ` resolution="${esc.resolution}"` : ""} title="${esc.title}"`
    );
    if (esc.message?.trim()) {
      lines.push(`  - ${esc.message.trim().slice(0, 800)}`);
    }
    wroteErrSection = true;
  }
  if (!wroteErrSection) {
    lines.push("- (none)");
  }
  lines.push("");

  const evidence = state.evidence || [];
  const failedEvidence = evidence.filter((e) => !e.passed);
  lines.push(`## 5. Verification (${evidence.length - failedEvidence.length}/${evidence.length})`);
  const acCmdMap = new Map<string, string>();
  for (const req of state.spec?.requirements || []) {
    for (const ac of req.acceptance || []) {
      acCmdMap.set(ac.id, ac.check);
    }
  }
  if (failedEvidence.length > 0) {
    for (const ev of failedEvidence) {
      const cmd = acCmdMap.get(ev.acId);
      lines.push(`- **[${ev.acId}]** req=\`${ev.requirementId}\` how=\`${ev.how}\` exit=${ev.exitCode ?? 1}`);
      if (cmd) lines.push(`  - cmd: \`${cmd}\``);
      if (ev.outputSummary?.trim()) {
        lines.push(`  - output: ${ev.outputSummary.trim().slice(0, 1000)}`);
      }
    }
  } else if (evidence.length > 0) {
    lines.push("- All recorded checks passed.");
  } else {
    lines.push("- (no checks recorded)");
  }
  if (state.verifiedFalsePositiveAcs && Object.keys(state.verifiedFalsePositiveAcs).length > 0) {
    lines.push("", "Verified false-positive ACs:");
    for (const [acId, fp] of Object.entries(state.verifiedFalsePositiveAcs)) {
      lines.push(`- [${acId}] target=\`${fp.targetFile}\`: ${fp.reason}`);
    }
  }
  if (state.qaReport) {
    const qaTests = Array.isArray(state.qaReport.testsRun) ? state.qaReport.testsRun : [];
    const qaDefects = Array.isArray(state.qaReport.defects) ? state.qaReport.defects : [];
    const qaDismissed = Array.isArray(state.qaReport.dismissedDefectIds)
      ? state.qaReport.dismissedDefectIds
      : [];
    const qaPassed = qaTests.filter((t) => t.passed).length;
    const qaFlags = [
      state.qaReport.stale ? "stale" : "",
      state.qaReport.unverifiedExecution ? "unverifiedExecution" : "",
    ].filter(Boolean);
    lines.push(
      "",
      `### QA Tester (${state.qaReport.verdict} · ${qaPassed}/${qaTests.length} tests${qaFlags.length > 0 ? ` · ${qaFlags.join(", ")}` : ""})`
    );
    if (state.qaReport.summary) lines.push(`- summary: ${state.qaReport.summary}`);
    for (const d of qaDefects) {
      const dismissedTag = qaDismissed.includes(d.id) ? " [DISMISSED]" : "";
      lines.push(`- [${d.severity}] ${d.id} (${d.area})${dismissedTag}: ${d.actual} (expected: ${d.expected})`);
    }
  }
  lines.push("");

  lines.push("## 6. Tasks & Touched Files");
  for (const t of state.tasks || []) {
    lines.push(
      `- **[${t.task.id}]** \`${t.status}\` attempts=${t.attempts} title="${t.task.title}" files=[${t.changedFiles.join(", ")}]`
    );
    if (t.summary?.trim()) lines.push(`  - summary: ${t.summary.trim().slice(0, 400)}`);
    if (t.lastError?.trim()) lines.push(`  - error: ${t.lastError.trim().slice(0, 400)}`);
    if (Array.isArray(t.risks) && t.risks.length > 0) {
      lines.push(`  - risks: ${t.risks.join(" | ")}`);
    }
  }
  const touched = Array.from(new Set(state.touchedFiles || []));
  lines.push(`- touchedFiles (${touched.length}): ${touched.join(", ") || "(none)"}`);
  lines.push("");

  lines.push("## 7. Orchestrator Ledger (tail)");
  const ledgerLines = String(opts.ledgerText || "")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .slice(-150);
  if (ledgerLines.length > 0) {
    lines.push("```text", ...ledgerLines, "```");
  } else {
    lines.push("- (no ledger entries)");
  }
  lines.push("");

  return lines.join("\n");
}
