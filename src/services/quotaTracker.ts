import type { AboutInfo, AgyQuotaSummary, ModelUsageEntry, QuotaState } from "../shared/types.js";
import type { AcpPromptResponse } from "../acp/acpClient.js";

export interface PersistedDailyUsage {
  date: string;
  requests: number;
  tokens: number;
}

export interface QuotaStorageAdapter {
  getDailyUsage(): PersistedDailyUsage | undefined;
  saveDailyUsage(data: PersistedDailyUsage): PromiseLike<void> | void;
}

export function getLocalDateKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * `/usage` (ACP Markdown 形式) または `agy usage` (TSV 形式) の出力から
 * コンテキスト使用量および Gemini / Claude+GPT のクォータ残量を抽出する。
 */
export function parseAgyUsageText(rawText: string): {
  contextUsed?: number;
  contextLimit?: number;
  summary: AgyQuotaSummary;
} {
  const summary: AgyQuotaSummary = { updatedAt: new Date().toISOString() };
  let contextUsed: number | undefined;
  let contextLimit: number | undefined;

  const lines = (rawText || "").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // ACP Markdown: "- Context: 123 / 1048576 tokens (0%)"
    const ctxMatch = line.match(/Context:\s*([\d,]+)\s*\/\s*([\d,]+)\s*tokens/i);
    if (ctxMatch) {
      contextUsed = Number(ctxMatch[1].replace(/,/g, ""));
      contextLimit = Number(ctxMatch[2].replace(/,/g, ""));
      continue;
    }

    // TSV: "Gemini Models\tWeekly Limit Remaining\t100%\t2027-01-04T00:01:03Z"
    const tsvCols = line.split("\t").map((c) => c.trim());
    if (tsvCols.length >= 3) {
      const group = tsvCols[0].toLowerCase();
      const metric = tsvCols[1].toLowerCase();
      const pctMatch = tsvCols[2].match(/(\d+(?:\.\d+)?)\s*%/);
      const resetVal = tsvCols[3] || undefined;
      if (pctMatch) {
        const pct = Number(pctMatch[1]);
        if (group.includes("gemini")) {
          if (metric.includes("five hour") || metric.includes("5-hour") || metric.includes("5h")) {
            summary.geminiFiveHourPct = pct;
            if (resetVal) summary.geminiFiveHourResetAt = resetVal;
            if (resetVal) summary.geminiResetAt = resetVal;
          } else if (metric.includes("weekly")) {
            summary.geminiWeeklyPct = pct;
            if (resetVal) summary.geminiWeeklyResetAt = resetVal;
            if (resetVal && !summary.geminiResetAt) summary.geminiResetAt = resetVal;
          }
        } else if (group.includes("claude") || group.includes("gpt")) {
          if (metric.includes("five hour") || metric.includes("5-hour") || metric.includes("5h")) {
            summary.claudeFiveHourPct = pct;
            if (resetVal) summary.claudeFiveHourResetAt = resetVal;
            if (resetVal) summary.claudeResetAt = resetVal;
          } else if (metric.includes("weekly")) {
            summary.claudeWeeklyPct = pct;
            if (resetVal) summary.claudeWeeklyResetAt = resetVal;
            if (resetVal && !summary.claudeResetAt) summary.claudeResetAt = resetVal;
          }
        }
      }
      continue;
    }

    // ACP Markdown: "- **Gemini Models** — Weekly: 100% remaining (resets 2027-01-04T00:01:03Z)"
    const lower = line.toLowerCase();
    const isGemini = lower.includes("gemini");
    const isClaude = lower.includes("claude") || lower.includes("gpt");
    if (isGemini || isClaude) {
      const weeklyMatch = line.match(/weekly[^0-9]*(\d+(?:\.\d+)?)\s*%/i);
      const fiveHourMatch = line.match(/(?:five[- ]hour|5[- ]?h)[^0-9]*(\d+(?:\.\d+)?)\s*%/i);
      const resetMatch = line.match(/(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/i);
      if (isGemini) {
        if (weeklyMatch) {
          summary.geminiWeeklyPct = Number(weeklyMatch[1]);
          if (resetMatch && !summary.geminiWeeklyResetAt) summary.geminiWeeklyResetAt = resetMatch[1];
        }
        if (fiveHourMatch) {
          summary.geminiFiveHourPct = Number(fiveHourMatch[1]);
          if (resetMatch) summary.geminiFiveHourResetAt = resetMatch[1];
        }
        if (resetMatch) summary.geminiResetAt = resetMatch[1];
      } else {
        if (weeklyMatch) {
          summary.claudeWeeklyPct = Number(weeklyMatch[1]);
          if (resetMatch && !summary.claudeWeeklyResetAt) summary.claudeWeeklyResetAt = resetMatch[1];
        }
        if (fiveHourMatch) {
          summary.claudeFiveHourPct = Number(fiveHourMatch[1]);
          if (resetMatch) summary.claudeFiveHourResetAt = resetMatch[1];
        }
        if (resetMatch) summary.claudeResetAt = resetMatch[1];
      }
    }
  }

  return { contextUsed, contextLimit, summary };
}

/** `/about` コマンドの出力テキストからアカウントおよび Tier 情報を抽出する（互換用） */
export function parseAboutText(rawText: string): AboutInfo {
  const info: AboutInfo = { updatedAt: new Date().toISOString() };
  const lines = rawText.split(/\r?\n/);

  for (const line of lines) {
    const match = line.match(/^\s*-\s*([^:]+):\s*(.*)$/);
    if (!match) continue;
    const key = match[1].trim().toLowerCase();
    const val = match[2].trim();
    if (!val || val === "Unknown") continue;

    switch (key) {
      case "version":
        info.version = val;
        break;
      case "os":
        info.os = val;
        break;
      case "sandbox":
        info.sandbox = val;
        break;
      case "model":
        info.model = val;
        break;
      case "auth type":
        info.authType = val;
        break;
      case "gcp project":
        info.gcpProject = val;
        break;
      case "ide client":
        info.ideClient = val;
        break;
      case "user email":
        info.userEmail = val;
        break;
      case "tier":
        info.tier = val;
        break;
      default:
        break;
    }
  }
  return info;
}

/** Tier および認証方式に応じた日次リクエスト上限を解決する */
export function resolveDailyLimitForTier(
  tier?: string,
  authType?: string
): { dailyLimit: number | null; dailyLimitLabel: string } {
  const normalizedTier = (tier || "").toLowerCase();
  const normalizedAuth = (authType || "").toLowerCase();

  if (normalizedTier.includes("ultra") || normalizedTier.includes("enterprise")) {
    return { dailyLimit: 2000, dailyLimitLabel: "2,000 req/day (Ultra)" };
  }
  if (normalizedTier.includes("pro") || normalizedTier.includes("standard")) {
    return { dailyLimit: 1500, dailyLimitLabel: "1,500 req/day" };
  }
  if (normalizedTier.includes("individual") || normalizedTier.includes("free")) {
    return { dailyLimit: 1000, dailyLimitLabel: "1,000 req/day" };
  }
  if (normalizedAuth.includes("gemini-api-key") || normalizedAuth.includes("api_key")) {
    return { dailyLimit: 250, dailyLimitLabel: "250 req/day (API key)" };
  }
  if (normalizedAuth.includes("vertex")) {
    return { dailyLimit: null, dailyLimitLabel: "Vertex AI quota" };
  }
  if (normalizedAuth.includes("oauth")) {
    return { dailyLimit: 1000, dailyLimitLabel: "1,000+ req/day" };
  }
  return { dailyLimit: null, dailyLimitLabel: "Pending refresh" };
}

/**
 * コンテキスト使用率・セッション／日次トークン数・モデル別内訳・agy Quota 情報を管理するトラッカー。
 */
export class QuotaTracker {
  private state: QuotaState;
  private modelUsageMap = new Map<string, ModelUsageEntry>();

  constructor(
    private readonly storage?: QuotaStorageAdapter,
    private readonly nowProvider: () => Date = () => new Date()
  ) {
    const today = getLocalDateKey(this.nowProvider());
    const saved = this.storage?.getDailyUsage();
    const isSameDay = saved && saved.date === today;

    this.state = {
      contextUsed: 0,
      contextLimit: 1048576,
      sessionInputTokens: 0,
      sessionOutputTokens: 0,
      sessionCachedTokens: 0,
      sessionThoughtTokens: 0,
      sessionRequests: 0,
      modelUsage: [],
      dailyDate: today,
      dailyRequests: isSameDay ? saved.requests : 0,
      dailyTokens: isSameDay ? saved.tokens : 0,
      dailyLimit: null,
      dailyLimitLabel: "Pending refresh",
      about: {},
    };
  }

  getState(): QuotaState {
    this.rolloverIfNewDay();
    return {
      ...this.state,
      modelUsage: [...this.state.modelUsage],
      about: { ...this.state.about },
      agyQuota: this.state.agyQuota ? { ...this.state.agyQuota } : undefined,
    };
  }

  resetSession(): void {
    this.modelUsageMap.clear();
    this.state.contextUsed = 0;
    this.state.sessionInputTokens = 0;
    this.state.sessionOutputTokens = 0;
    this.state.sessionCachedTokens = 0;
    this.state.sessionThoughtTokens = 0;
    this.state.sessionRequests = 0;
    this.state.modelUsage = [];
    this.state.quotaWarning = undefined;
  }

  updateContextWindow(used: number, size: number): QuotaState {
    this.state.contextUsed = Math.max(0, used);
    if (size > 0) {
      this.state.contextLimit = size;
    }
    return this.getState();
  }

  /** `session/new._meta.antigravity.tier` からアカウント Tier 情報を直接反映する */
  updateTierFromMeta(tierName?: string, tierId?: string): QuotaState {
    const display = (tierName || tierId || "").trim();
    if (display) {
      this.state.about = {
        ...this.state.about,
        tier: display,
        updatedAt: new Date().toISOString(),
      };
      const limitInfo = resolveDailyLimitForTier(
        tierName || tierId,
        this.state.about.authType
      );
      this.state.dailyLimit = limitInfo.dailyLimit;
      this.state.dailyLimitLabel = limitInfo.dailyLimitLabel;
    }
    return this.getState();
  }

  /** ACP `/usage` または `agy usage` の出力を反映する */
  updateAgyUsage(rawUsageOutput: string): QuotaState {
    const parsed = parseAgyUsageText(rawUsageOutput);
    if (parsed.contextUsed !== undefined) {
      this.state.contextUsed = Math.max(0, parsed.contextUsed);
    }
    if (parsed.contextLimit !== undefined && parsed.contextLimit > 0) {
      this.state.contextLimit = parsed.contextLimit;
    }
    const merged: AgyQuotaSummary = {
      ...(this.state.agyQuota || {}),
      ...parsed.summary,
      updatedAt: new Date().toISOString(),
    };
    if (parsed.summary.geminiFiveHourPct !== undefined && !parsed.summary.geminiFiveHourResetAt) {
      delete merged.geminiFiveHourResetAt;
    }
    if (parsed.summary.geminiWeeklyPct !== undefined && !parsed.summary.geminiWeeklyResetAt) {
      delete merged.geminiWeeklyResetAt;
    }
    if (parsed.summary.claudeFiveHourPct !== undefined && !parsed.summary.claudeFiveHourResetAt) {
      delete merged.claudeFiveHourResetAt;
    }
    if (parsed.summary.claudeWeeklyPct !== undefined && !parsed.summary.claudeWeeklyResetAt) {
      delete merged.claudeWeeklyResetAt;
    }
    merged.geminiResetAt = merged.geminiFiveHourResetAt ?? merged.geminiWeeklyResetAt;
    merged.claudeResetAt = merged.claudeFiveHourResetAt ?? merged.claudeWeeklyResetAt;
    this.state.agyQuota = merged;
    const g5 = this.state.agyQuota.geminiFiveHourPct;
    const gw = this.state.agyQuota.geminiWeeklyPct;
    if (g5 !== undefined || gw !== undefined) {
      const parts: string[] = [];
      if (g5 !== undefined) parts.push(`5h: ${g5}% left`);
      if (gw !== undefined) parts.push(`Weekly: ${gw}% left`);
      this.state.dailyLimitLabel = `Gemini ${parts.join(" / ")}`;
    }
    return this.getState();
  }

  updateAbout(rawAboutOutput: string): QuotaState {
    const parsed = parseAboutText(rawAboutOutput);
    this.state.about = { ...this.state.about, ...parsed };
    const limitInfo = resolveDailyLimitForTier(
      this.state.about.tier,
      this.state.about.authType
    );
    this.state.dailyLimit = limitInfo.dailyLimit;
    this.state.dailyLimitLabel = limitInfo.dailyLimitLabel;
    return this.getState();
  }

  recordPromptCompletion(
    response: AcpPromptResponse,
    countsAsRequest: boolean = true
  ): QuotaState {
    this.rolloverIfNewDay();

    const input = response.usage?.inputTokens ?? 0;
    const output = response.usage?.outputTokens ?? 0;
    const cached = response.usage?.cachedReadTokens ?? 0;
    const thought = response.usage?.thoughtTokens ?? 0;
    const total = response.usage?.totalTokens ?? input + output;

    this.state.sessionInputTokens += input;
    this.state.sessionOutputTokens += output;
    this.state.sessionCachedTokens += cached;
    this.state.sessionThoughtTokens += thought;

    if (countsAsRequest) {
      this.state.sessionRequests += 1;
      this.state.dailyRequests += 1;
    }
    this.state.dailyTokens += total;

    const perModel = response._meta?.quota?.model_usage;
    if (Array.isArray(perModel)) {
      for (const item of perModel) {
        if (!item?.model) continue;
        const existing = this.modelUsageMap.get(item.model) || {
          model: item.model,
          inputTokens: 0,
          outputTokens: 0,
        };
        existing.inputTokens += item.token_count?.input_tokens ?? 0;
        existing.outputTokens += item.token_count?.output_tokens ?? 0;
        this.modelUsageMap.set(item.model, existing);
      }
      this.state.modelUsage = Array.from(this.modelUsageMap.values());
    }

    if (countsAsRequest || total > 0) {
      void this.storage?.saveDailyUsage({
        date: this.state.dailyDate,
        requests: this.state.dailyRequests,
        tokens: this.state.dailyTokens,
      });
    }

    return this.getState();
  }

  /**
   * Team AI / 外部 CLI サブプロセスからのトークン消費・コンテキスト占有を記録する。
   */
  recordExternalUsage(params: {
    inputTokens?: number;
    outputTokens?: number;
    cachedReadTokens?: number;
    thoughtTokens?: number;
    totalTokens?: number;
    model?: string;
    countsAsRequest?: boolean;
    latestContextTokens?: number;
    seedSessionOnly?: boolean;
  }): QuotaState {
    this.rolloverIfNewDay();

    const input = Math.max(0, params.inputTokens ?? 0);
    const output = Math.max(0, params.outputTokens ?? 0);
    const cached = Math.max(0, params.cachedReadTokens ?? 0);
    const thought = Math.max(0, params.thoughtTokens ?? 0);
    const total = Math.max(0, params.totalTokens ?? input + output);
    const countsAsRequest = params.countsAsRequest !== false;
    const seedOnly = params.seedSessionOnly === true;

    this.state.sessionInputTokens += input;
    this.state.sessionOutputTokens += output;
    this.state.sessionCachedTokens += cached;
    this.state.sessionThoughtTokens += thought;

    if (countsAsRequest) {
      this.state.sessionRequests += 1;
      if (!seedOnly) {
        this.state.dailyRequests += 1;
      }
    }
    if (!seedOnly) {
      this.state.dailyTokens += total;
    }

    const modelName = (params.model || "").trim();
    if (modelName && (input > 0 || output > 0 || total > 0)) {
      const existing = this.modelUsageMap.get(modelName) || {
        model: modelName,
        inputTokens: 0,
        outputTokens: 0,
      };
      // If a sub-run only reported totalTokens without input/output split, count total under inputTokens so share bars stay non-zero
      existing.inputTokens += input > 0 || output > 0 ? input : total;
      existing.outputTokens += output;
      this.modelUsageMap.set(modelName, existing);
      this.state.modelUsage = Array.from(this.modelUsageMap.values());
    }

    if (typeof params.latestContextTokens === "number" && params.latestContextTokens > 0) {
      this.state.contextUsed = params.latestContextTokens;
    }

    if (!seedOnly && (countsAsRequest || total > 0)) {
      void this.storage?.saveDailyUsage({
        date: this.state.dailyDate,
        requests: this.state.dailyRequests,
        tokens: this.state.dailyTokens,
      });
    }

    return this.getState();
  }

  /**
   * 起動時に進行中/未完了の Team AI Run から現セッションの累積値を復元する（日次カウンターは二重計上しない）。
   */
  hydrateFromActiveRun(
    run:
      | {
          usage?: {
            inputTokens?: number;
            outputTokens?: number;
            cachedReadTokens?: number;
            thoughtTokens?: number;
            totalTokens?: number;
          };
          agents?: Array<{
            model?: string;
            tokensUsed?: number;
            status?: string;
          }>;
        }
      | null
      | undefined
  ): QuotaState {
    if (!run || !run.usage) return this.getState();
    const total = Math.max(0, run.usage.totalTokens ?? 0);
    if (
      total === 0 ||
      this.state.sessionInputTokens > 0 ||
      this.state.sessionOutputTokens > 0 ||
      this.state.sessionRequests > 0
    ) {
      return this.getState();
    }

    const input = Math.max(0, run.usage.inputTokens ?? 0);
    const output = Math.max(0, run.usage.outputTokens ?? 0);
    const cached = Math.max(0, run.usage.cachedReadTokens ?? 0);
    const thought = Math.max(0, run.usage.thoughtTokens ?? 0);
    const agents = Array.isArray(run.agents) ? run.agents : [];
    const reqCount = Math.max(
      1,
      agents.filter((a) => (a.tokensUsed ?? 0) > 0 || a.status === "completed" || a.status === "failed" || a.status === "stopped").length
    );

    this.state.sessionInputTokens = input;
    this.state.sessionOutputTokens = output;
    this.state.sessionCachedTokens = cached;
    this.state.sessionThoughtTokens = thought;
    this.state.sessionRequests = reqCount;

    const perModelTotal = new Map<string, number>();
    let summedAgentTokens = 0;
    for (const a of agents) {
      const m = (a.model || "").trim();
      const tok = Math.max(0, a.tokensUsed ?? 0);
      if (m && tok > 0) {
        perModelTotal.set(m, (perModelTotal.get(m) ?? 0) + tok);
        summedAgentTokens += tok;
      }
    }
    if (perModelTotal.size > 0 && summedAgentTokens > 0) {
      const inOutSum = input + output;
      const inRatio = inOutSum > 0 ? input / inOutSum : 1;
      const outRatio = inOutSum > 0 ? output / inOutSum : 0;
      const scale = inOutSum > 0 ? inOutSum / summedAgentTokens : 1;
      for (const [m, rawTok] of perModelTotal.entries()) {
        const scaled = Math.round(rawTok * scale);
        this.modelUsageMap.set(m, {
          model: m,
          inputTokens: Math.round(scaled * inRatio),
          outputTokens: Math.round(scaled * outRatio),
        });
      }
      this.state.modelUsage = Array.from(this.modelUsageMap.values());
    }

    return this.getState();
  }

  recordPossibleQuotaError(errorMessage: string): QuotaState {
    const lower = errorMessage.toLowerCase();
    if (
      lower.includes("429") ||
      lower.includes("quota") ||
      lower.includes("resource_exhausted") ||
      lower.includes("rate limit")
    ) {
      this.state.quotaWarning = errorMessage;
    }
    return this.getState();
  }

  clearWarning(): void {
    this.state.quotaWarning = undefined;
  }

  private rolloverIfNewDay(): void {
    const today = getLocalDateKey(this.nowProvider());
    if (this.state.dailyDate !== today) {
      this.state.dailyDate = today;
      this.state.dailyRequests = 0;
      this.state.dailyTokens = 0;
      void this.storage?.saveDailyUsage({
        date: today,
        requests: 0,
        tokens: 0,
      });
    }
  }
}
