import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as esbuild from "esbuild";
import path from "node:path";

/** TypeScript ソースをインメモリで ESM バンドルして読み込むヘルパー */
async function loadBundledModule(entryRelPath) {
  const result = await esbuild.build({
    entryPoints: [path.resolve(entryRelPath)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "node20",
  });
  const code = result.outputFiles[0].text;
  const encoded = Buffer.from(code, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${encoded}`);
}

describe("QuotaTracker", () => {
  it("parses /about output and sets daily limits per tier", async () => {
    const { QuotaTracker, parseAboutText } = await loadBundledModule(
      "src/services/quotaTracker.ts"
    );

    const sampleAbout = `Gemini CLI Info:
- Version: 0.74.1
- OS: win32
- Sandbox: no sandbox
- Model: gemini-3.1-pro-preview
- Auth Type: oauth-personal
- GCP Project: example-gcp-project
- IDE Client: 
- User Email: dev@example.com
- Tier: Gemini Code Assist Standard`;

    const parsed = parseAboutText(sampleAbout);
    assert.equal(parsed.version, "0.74.1");
    assert.equal(parsed.userEmail, "dev@example.com");
    assert.equal(parsed.tier, "Gemini Code Assist Standard");
    assert.equal(parsed.ideClient, undefined);

    const tracker = new QuotaTracker();
    const state = tracker.updateAbout(sampleAbout);
    assert.equal(state.dailyLimit, 1500);
    assert.equal(state.dailyLimitLabel, "1,500 req/day");
  });

  it("aggregates tokens per session and model and rolls over on date change", async () => {
    const { QuotaTracker } = await loadBundledModule("src/services/quotaTracker.ts");

    let currentDay = new Date("2026-12-18T10:00:00");
    let saved;
    const tracker = new QuotaTracker(
      {
        getDailyUsage: () => saved,
        saveDailyUsage: (d) => {
          saved = d;
        },
      },
      () => currentDay
    );

    tracker.updateContextWindow(12000, 1048576);
    const afterPrompt = tracker.recordPromptCompletion({
      stopReason: "end_turn",
      usage: {
        inputTokens: 1000,
        outputTokens: 500,
        cachedReadTokens: 200,
        thoughtTokens: 150,
        totalTokens: 1500,
      },
      _meta: {
        quota: {
          model_usage: [
            {
              model: "gemini-3.1-pro-preview",
              token_count: { input_tokens: 1000, output_tokens: 500 },
            },
          ],
        },
      },
    });

    assert.equal(afterPrompt.contextUsed, 12000);
    assert.equal(afterPrompt.sessionRequests, 1);
    assert.equal(afterPrompt.dailyRequests, 1);
    assert.equal(afterPrompt.dailyTokens, 1500);
    assert.equal(afterPrompt.modelUsage[0].model, "gemini-3.1-pro-preview");

    // 翌日に日付を進める
    currentDay = new Date("2026-12-19T08:00:00");
    const nextDayState = tracker.getState();
    assert.equal(nextDayState.dailyDate, "2026-12-19");
    assert.equal(nextDayState.dailyRequests, 0);
    assert.equal(nextDayState.dailyTokens, 0);
  });

  it("records errors containing 429 or RESOURCE_EXHAUSTED as quota warnings", async () => {
    const { QuotaTracker } = await loadBundledModule("src/services/quotaTracker.ts");
    const tracker = new QuotaTracker();
    const s = tracker.recordPossibleQuotaError("HTTP 429 RESOURCE_EXHAUSTED");
    assert.ok(s.quotaWarning.includes("429"));
  });

  it("parses agy usage TSV and ACP /usage Markdown formats and reflects tier metadata", async () => {
    const { QuotaTracker, parseAgyUsageText } = await loadBundledModule(
      "src/services/quotaTracker.ts"
    );
    const tsv = [
      "Gemini Models\tWeekly Limit Remaining\t88%\t2027-01-04T00:01:03Z",
      "Gemini Models\tFive Hour Limit Remaining\t72%\t2026-12-29T21:23:20Z",
      "Claude and GPT models\tWeekly Limit Remaining\t71%\t2026-12-31T04:25:35Z",
      "Claude and GPT models\tFive Hour Limit Remaining\t95%\t",
    ].join("\n");
    const parsed = parseAgyUsageText(tsv);
    assert.equal(parsed.summary.geminiWeeklyPct, 88);
    assert.equal(parsed.summary.geminiFiveHourPct, 72);
    assert.equal(parsed.summary.claudeWeeklyPct, 71);
    assert.equal(parsed.summary.claudeFiveHourPct, 95);
    assert.equal(parsed.summary.geminiWeeklyResetAt, "2027-01-04T00:01:03Z");
    assert.equal(parsed.summary.geminiFiveHourResetAt, "2026-12-29T21:23:20Z");
    assert.equal(parsed.summary.claudeWeeklyResetAt, "2026-12-31T04:25:35Z");
    assert.equal(parsed.summary.claudeFiveHourResetAt, undefined);

    const md = "### Session\n- Context: 19327 / 1048576 tokens (2%)\n### Quota\n- **Gemini Models** — Five Hour: 90% remaining, Weekly: 99% remaining";
    const tracker = new QuotaTracker();
    tracker.updateTierFromMeta("Google AI Ultra", "g1-ultra-lite-tier");
    tracker.updateAgyUsage(tsv);
    const afterFullReset = tracker.updateAgyUsage(
      "Claude and GPT models\tFive Hour Limit Remaining\t100%\t"
    );
    assert.equal(afterFullReset.agyQuota.claudeFiveHourResetAt, undefined);
    const st = tracker.updateAgyUsage(md);
    assert.equal(st.about.tier, "Google AI Ultra");
    assert.equal(st.contextUsed, 19327);
    assert.equal(st.contextLimit, 1048576);
    assert.equal(st.agyQuota.geminiFiveHourPct, 90);
    assert.equal(st.agyQuota.geminiWeeklyPct, 99);
    assert.match(st.dailyLimitLabel, /90%/);
    assert.doesNotMatch(st.dailyLimitLabel, /[\u3040-\u30ff\u4e00-\u9faf]/);
  });

  it("tracks external Team AI usage, live context, and hydrates unfinished runs without double counting daily totals", async () => {
    const { QuotaTracker } = await loadBundledModule("src/services/quotaTracker.ts");
    let saved = { date: "", requests: 0, tokens: 0 };
    const tracker = new QuotaTracker(
      {
        getDailyUsage: () => undefined,
        saveDailyUsage: (d) => {
          saved = d;
        },
      },
      () => new Date("2026-12-31T10:00:00")
    );

    const afterExternal = tracker.recordExternalUsage({
      inputTokens: 12000,
      outputTokens: 3000,
      cachedReadTokens: 8000,
      thoughtTokens: 500,
      totalTokens: 15000,
      model: "gemini-helium-high",
      latestContextTokens: 20000,
    });
    assert.equal(afterExternal.contextUsed, 20000);
    assert.equal(afterExternal.sessionInputTokens, 12000);
    assert.equal(afterExternal.sessionOutputTokens, 3000);
    assert.equal(afterExternal.sessionCachedTokens, 8000);
    assert.equal(afterExternal.sessionThoughtTokens, 500);
    assert.equal(afterExternal.sessionRequests, 1);
    assert.equal(afterExternal.dailyRequests, 1);
    assert.equal(afterExternal.dailyTokens, 15000);
    assert.equal(afterExternal.modelUsage.length, 1);
    assert.equal(afterExternal.modelUsage[0].model, "gemini-helium-high");
    assert.equal(saved.tokens, 15000);

    // Fresh tracker simulating reload hydrates unfinished run into session counters only
    const freshTracker = new QuotaTracker(
      {
        getDailyUsage: () => ({ date: "2026-12-31", requests: 2, tokens: 500000 }),
        saveDailyUsage: () => {},
      },
      () => new Date("2026-12-31T10:05:00")
    );
    const hydrated = freshTracker.hydrateFromActiveRun({
      usage: {
        inputTokens: 400000,
        outputTokens: 100000,
        cachedReadTokens: 6900000,
        thoughtTokens: 90000,
        totalTokens: 7490000,
      },
      agents: [
        { model: "gemini-4-neon-medium", tokensUsed: 150000, status: "completed" },
        { model: "gemini-helium-high", tokensUsed: 350000, status: "completed" },
      ],
    });
    assert.equal(hydrated.sessionInputTokens, 400000);
    assert.equal(hydrated.sessionOutputTokens, 100000);
    assert.equal(hydrated.sessionCachedTokens, 6900000);
    assert.equal(hydrated.sessionRequests, 2);
    assert.equal(hydrated.dailyRequests, 2);
    assert.equal(hydrated.dailyTokens, 500000);
    assert.equal(hydrated.modelUsage.length, 2);
  });
});
