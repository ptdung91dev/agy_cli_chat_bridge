import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import * as esbuild from "esbuild";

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

describe("specValidator & DAG scheduling", () => {
  it("validates required spec fields, path existence, and testable acceptance criteria strictly", async () => {
    const { validateSpec, computeSpecHash } = await loadBundledModule(
      "src/orchestrator/specValidator.ts"
    );
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-spec-"));
    try {
      fs.mkdirSync(path.join(ws, "src"), { recursive: true });
      fs.writeFileSync(path.join(ws, "src", "index.ts"), "export {};\n", "utf8");

      const validSpec = {
        runId: "r1",
        version: 1,
        originalRequest: "Add helper",
        interpretation: "Add a utility function",
        goals: ["Add helper"],
        nonGoals: [],
        assumptions: [],
        requirements: [
          {
            id: "R1",
            text: "Create helper",
            priority: "must",
            changeLocations: [
              { path: "src/index.ts", kind: "modify" },
              { path: "src/helper.ts", kind: "create" },
            ],
            acceptance: [{ id: "R1-AC1", how: "command", check: "npm test", expect: "exit 0" }],
          },
        ],
        constraints: ["No prisma"],
        sharedFiles: [],
        openQuestions: [],
      };
      assert.deepEqual(validateSpec(validSpec, ws), []);
      const h1 = computeSpecHash(validSpec);
      assert.match(h1, /^sha256:[0-9a-f]{64}$/);
      assert.equal(computeSpecHash({ ...validSpec, specHash: h1 }), h1);

      const broken = {
        ...validSpec,
        requirements: [
          {
            id: "R1",
            text: "Modify missing file",
            priority: "must",
            changeLocations: [{ path: "src/does-not-exist.ts", kind: "modify" }],
            acceptance: [],
          },
        ],
      };
      const issues = validateSpec(broken, ws);
      assert.ok(issues.some((i) => i.code === "MISSING_MODIFY_TARGET"));
      assert.ok(issues.some((i) => i.code === "MISSING_ACCEPTANCE"));
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("serializes tasks with overlapping ownedPaths into separate waves and detects cycles or unlinked tasks", async () => {
    const { validateAndScheduleDag, filterFindingsWithEvidence } = await loadBundledModule(
      "src/orchestrator/specValidator.ts"
    );
    const spec = {
      runId: "r1",
      version: 1,
      originalRequest: "x",
      interpretation: "x",
      goals: [],
      nonGoals: [],
      assumptions: [],
      requirements: [
        { id: "R1", text: "UI", priority: "must", changeLocations: [], acceptance: [{ id: "A1", how: "command", check: "npm test", expect: "0" }] },
        { id: "R2", text: "API", priority: "must", changeLocations: [], acceptance: [{ id: "A2", how: "command", check: "npm test", expect: "0" }] },
      ],
      constraints: [],
      sharedFiles: [],
      openQuestions: [],
    };

    // t1 と t2 は disjoint -> 同一 wave、t3 は src/ui/** と重複 -> 次 wave へ自動分離
    const dag = {
      runId: "r1",
      tasks: [
        { id: "t1", title: "UI", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: ["src/ui/**"], forbiddenPaths: [], brief: "" },
        { id: "t2", title: "API", role: "worker", requirementIds: ["R2"], dependsOn: [], ownedPaths: ["src/api/**"], forbiddenPaths: [], brief: "" },
        { id: "t3", title: "UI polish", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: ["src/ui/button.ts"], forbiddenPaths: [], brief: "" },
      ],
    };
    const res = validateAndScheduleDag(spec, dag);
    assert.equal(res.valid, true);
    assert.equal(res.waves.length, 2);
    assert.deepEqual(res.waves[0].map((t) => t.id), ["t1", "t2"]);
    assert.deepEqual(res.waves[1].map((t) => t.id), ["t3"]);

    // 循環依存検出
    const cyclic = {
      runId: "r1",
      tasks: [
        { id: "a", title: "A", role: "worker", requirementIds: ["R1"], dependsOn: ["b"], ownedPaths: ["a/**"], forbiddenPaths: [], brief: "" },
        { id: "b", title: "B", role: "worker", requirementIds: ["R2"], dependsOn: ["a"], ownedPaths: ["b/**"], forbiddenPaths: [], brief: "" },
      ],
    };
    const cycRes = validateAndScheduleDag(spec, cyclic);
    assert.equal(cycRes.valid, false);
    assert.ok(cycRes.issues.some((i) => i.code === "CYCLE_DETECTED"));

    // evidence フィルタリング
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-ev-"));
    try {
      fs.writeFileSync(path.join(ws, "real.ts"), "const x = 1;\n", "utf8");
      const outsidePath = path.resolve(ws, "..", "outside.ts");
      const crossDrivePath = process.platform === "win32" ? "D:\\Windows\\System32\\drivers\\etc\\hosts" : "/etc/hosts";
      const { kept, dropped } = filterFindingsWithEvidence(
        [
          { id: "1", lens: "logic", severity: "major", file: "real.ts", evidence: "line 1", message: "m", fix: "f" },
          { id: "2", lens: "logic", severity: "major", file: "ghost.ts", evidence: "line 1", message: "m", fix: "f" },
          { id: "3", lens: "logic", severity: "major", file: "real.ts", evidence: "", message: "m", fix: "f" },
          { id: "4", lens: "logic", severity: "major", file: outsidePath, evidence: "line 1", message: "m", fix: "f" },
          { id: "5", lens: "logic", severity: "major", file: crossDrivePath, evidence: "line 1", message: "m", fix: "f" },
        ],
        ws
      );
      assert.equal(kept.length, 1);
      assert.equal(dropped.length, 4);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("handles glob prefixes conservatively and rejects unsafe task IDs, path traversal, and secret ownedPaths", async () => {
    const { pathsMayOverlap, validateSpec, validateAndScheduleDag } = await loadBundledModule(
      "src/orchestrator/specValidator.ts"
    );
    assert.equal(pathsMayOverlap("src/foo*.ts", "src/foo.ts"), true);
    assert.equal(pathsMayOverlap("src/a*.ts", "src/ab.ts"), true);
    assert.equal(pathsMayOverlap("src/a/*.ts", "src/b/*.ts"), false);

    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-spec-sec-"));
    try {
      const travSpec = {
        runId: "r1",
        version: 1,
        originalRequest: "x",
        interpretation: "x",
        goals: [],
        nonGoals: [],
        assumptions: [],
        requirements: [
          {
            id: "R1",
            text: "escape",
            priority: "must",
            changeLocations: [
              { path: "src/../../outside.ts", kind: "modify" },
              { path: "src/../../outside2.ts", kind: "delete" },
              { path: "C:drive-rel.ts", kind: "modify" },
              { path: "src/../*.ts", kind: "delete" },
              { path: ".env", kind: "modify" },
              { path: ".agy-run/state.json", kind: "modify" },
              { path: ".git/config", kind: "modify" },
              { path: "id_ed25519", kind: "modify" },
            ],
            acceptance: [{ id: "A1", how: "static", check: "src/a.ts", expect: "exists" }],
          },
        ],
        constraints: [],
        sharedFiles: [],
        openQuestions: [],
      };
      const specIssues = validateSpec(travSpec, ws);
      assert.equal(
        specIssues.filter((i) => i.code === "INVALID_LOCATION_PATH").length,
        4,
        "modify, delete, drive-relative, and inner-traversal glob paths must reject workspace-escaping paths"
      );
      assert.equal(
        specIssues.filter((i) => i.code === "FORBIDDEN_LOCATION_PATH").length,
        4,
        "validateSpec must reject secrets and control-plane directories (.agy-run/, .git/)"
      );

      const badDag = {
        runId: "r1",
        tasks: [
          { id: "../bad", title: "Bad ID", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: ["src/a.ts"], forbiddenPaths: [], brief: "" },
          { id: "t-secret", title: "Secret", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: [".env"], forbiddenPaths: [], brief: "" },
          { id: "t-key", title: "Key", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: ["id_ed25519"], forbiddenPaths: [], brief: "" },
          { id: "t-agy", title: "AgyRun", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: [".agy-run/active-leases.json"], forbiddenPaths: [], brief: "" },
          { id: "t-git", title: "Git", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: [".git/config"], forbiddenPaths: [], brief: "" },
          { id: "t-out", title: "Outside", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: ["../outside.ts"], forbiddenPaths: [], brief: "" },
        ],
      };
      const dagRes = validateAndScheduleDag(travSpec, badDag);
      assert.equal(dagRes.valid, false);
      assert.ok(dagRes.issues.some((i) => i.code === "INVALID_TASK_ID"));
      assert.equal(
        dagRes.issues.filter((i) => i.code === "FORBIDDEN_OWNED_PATH").length,
        4,
        "validateAndScheduleDag must reject secrets and control-plane directories in ownedPaths"
      );
      assert.ok(dagRes.issues.some((i) => i.code === "INVALID_OWNED_PATH"));

      const driveRelDag = {
        runId: "r1",
        tasks: [
          { id: "t-dup", title: "First", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: ["C:foo.ts"], forbiddenPaths: [], brief: "" },
          { id: "t-dup", title: "Dup", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: ["src/b.ts"], forbiddenPaths: [], brief: "" },
        ],
      };
      const driveRelRes = validateAndScheduleDag(travSpec, driveRelDag);
      assert.equal(driveRelRes.valid, false);
      assert.ok(driveRelRes.issues.some((i) => i.code === "INVALID_OWNED_PATH"));
      assert.ok(driveRelRes.issues.some((i) => i.code === "INVALID_TASK_ID"));
      assert.equal(
        driveRelRes.issues.some((i) => i.code === "CYCLE_DETECTED"),
        false,
        "duplicate task IDs must not cause false cycle detection"
      );

      // Reject '.' and '/' in ownedPaths and deduplicate dependsOn
      const rootOwnedDag = {
        runId: "r1",
        tasks: [
          { id: "t-dot", title: "Dot", role: "worker", requirementIds: ["R1"], dependsOn: [], ownedPaths: ["."], forbiddenPaths: [], brief: "" },
          { id: "t-slash", title: "Slash", role: "worker", requirementIds: ["R1"], dependsOn: ["t-dot", "t-dot"], ownedPaths: ["/"], forbiddenPaths: [], brief: "" },
        ],
      };
      const rootOwnedRes = validateAndScheduleDag(travSpec, rootOwnedDag);
      assert.equal(rootOwnedRes.valid, false);
      assert.equal(
        rootOwnedRes.issues.filter((i) => i.code === "INVALID_OWNED_PATH").length,
        2,
        "ownedPaths '.' and '/' must be rejected"
      );

      // filterFindingsWithEvidence must drop wildcard/root file paths
      const { filterFindingsWithEvidence } = await loadBundledModule("src/orchestrator/specValidator.ts");
      const { kept: kWild, dropped: dWild } = filterFindingsWithEvidence(
        [
          { id: "w1", lens: "logic", severity: "major", file: "*", evidence: "some evidence", message: "m", fix: "f" },
          { id: "w2", lens: "logic", severity: "major", file: ".", evidence: "some evidence", message: "m", fix: "f" },
          { id: "w3", lens: "logic", severity: "major", file: "**", evidence: "some evidence", message: "m", fix: "f" },
        ],
        ws
      );
      assert.equal(kWild.length, 0);
      assert.equal(dWild.length, 3);

      // validateSpec must reject unsafe or forbidden sharedFiles
      const sharedSpec = {
        ...travSpec,
        requirements: [
          {
            id: "R1",
            text: "valid",
            priority: "must",
            changeLocations: [{ path: "src/ok.ts", kind: "create" }],
            acceptance: [{ id: "A1", how: "static", check: "src/ok.ts", expect: "exists" }],
          },
        ],
        sharedFiles: ["../escape.ts", ".env", ".agy-run/state.json", ".git/config", "src/common.ts"],
      };
      const sharedIssues = validateSpec(sharedSpec, ws);
      assert.equal(
        sharedIssues.filter((i) => i.code === "INVALID_SHARED_FILE").length,
        1,
        "path-escaping sharedFile must be rejected"
      );
      assert.equal(
        sharedIssues.filter((i) => i.code === "FORBIDDEN_SHARED_FILE").length,
        3,
        "secret and control-plane sharedFiles must be rejected"
      );
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("resolveEffectiveComplexity honors AI small fast-path and enforces deterministic guardrails", async () => {
    const { resolveEffectiveComplexity } = await loadBundledModule(
      "src/orchestrator/specValidator.ts"
    );
    const baseReq = (n) =>
      Array.from({ length: n }, (_, i) => ({
        id: `R${i + 1}`,
        text: `Req ${i + 1}`,
        priority: "must",
        changeLocations: [{ path: `src/f${i + 1}.ts`, kind: "modify" }],
        acceptance: [{ id: `A${i + 1}`, how: "static", check: `src/f${i + 1}.ts`, expect: "exists" }],
      }));
    const suggestedTask = {
      id: "T1",
      title: "Fix PDF bug",
      role: "worker",
      requirementIds: ["R1"],
      dependsOn: [],
      ownedPaths: ["src/f1.ts"],
      forbiddenPaths: [],
      brief: "Fix unfocus style and scroll zoom",
    };

    // 1) Focused small task -> AI says small -> skips spec review, planner, and final acceptor
    const smallSpec = {
      runId: "r-small",
      version: 1,
      originalRequest: "A long Vietnamese description explaining two small PDF bugs in detail over 150 characters...",
      interpretation: "Two small PDF fixes",
      goals: ["Fix PDF"],
      nonGoals: [],
      assumptions: [],
      requirements: baseReq(2),
      constraints: [],
      sharedFiles: [],
      openQuestions: [],
      complexity: {
        tier: "small",
        score: 2,
        reason: "2 small UI tweaks in isolated PDF viewer",
        skipSpecReview: true,
        skipPlanner: true,
        skipFinalAcceptor: true,
        suggestedMaxReviewRounds: 1,
        suggestedTasks: [suggestedTask],
      },
    };
    const effSmall = resolveEffectiveComplexity(smallSpec);
    assert.equal(effSmall.tier, "small");
    assert.equal(effSmall.aiAssessed, true);
    assert.equal(effSmall.overriddenByGuardrail, false);
    assert.equal(effSmall.skipSpecReview, true);
    assert.equal(effSmall.skipPlanner, true);
    assert.equal(effSmall.skipFinalAcceptor, true);
    assert.equal(effSmall.maxReviewRounds, 1);
    assert.equal(effSmall.suggestedTasks.length, 1);

    // 2) Guardrail: AI says small, but spec has high-risk assumption -> upgraded to medium with 2 review rounds
    const riskySpec = {
      ...smallSpec,
      assumptions: [{ id: "AS1", text: "May break auth", risk: "high", confirmedByUser: false }],
    };
    const effRisky = resolveEffectiveComplexity(riskySpec);
    assert.equal(effRisky.tier, "medium");
    assert.equal(effRisky.overriddenByGuardrail, true);
    assert.equal(effRisky.skipSpecReview, false);
    assert.equal(effRisky.skipFinalAcceptor, false);
    assert.equal(effRisky.maxReviewRounds, 2);

    // 2b) isTransientApiErrorText identifies transient 404/5xx/network errors without catching normal errors
    const { isTransientApiErrorText } = await loadBundledModule("src/orchestrator/workerRunner.ts");
    assert.equal(isTransientApiErrorText("NOT_FOUND (code 404): Requested entity was not found."), true);
    assert.equal(isTransientApiErrorText("HTTP 503 Service Unavailable"), true);
    assert.equal(isTransientApiErrorText("read ECONNRESET"), true);
    assert.equal(isTransientApiErrorText("HTTP 429 RESOURCE_EXHAUSTED"), false);
    assert.equal(isTransientApiErrorText("TypeError: Cannot read properties of undefined"), false);

    // 2c) isGitStatusOnlyPreExistingDirty prevents false deadlock on untouched user-dirty files
    const { isGitStatusOnlyPreExistingDirty } = await loadBundledModule("src/orchestrator/dagScheduler.ts");
    assert.deepEqual(
      isGitStatusOnlyPreExistingDirty(
        "git status --porcelain -- CPacker",
        "M CPacker/app/(admin)/admin/cms_shell.tsx\n",
        ["RESEARCH.md", "demo/sim_lab_redesign_demo.html"]
      ),
      { onlyPreExisting: true, reportedFiles: ["CPacker/app/(admin)/admin/cms_shell.tsx"] }
    );
    assert.equal(
      isGitStatusOnlyPreExistingDirty(
        "git status --porcelain -- CPacker",
        "M RESEARCH.md\n",
        ["RESEARCH.md"]
      ).onlyPreExisting,
      false
    );
    // Reject non-path English sentences (e.g. from a chained command) and match untracked directories
    assert.equal(
      isGitStatusOnlyPreExistingDirty(
        "git status --porcelain; npm test",
        "A test failed\n",
        ["src/a.ts"]
      ).onlyPreExisting,
      false
    );
    assert.equal(
      isGitStatusOnlyPreExistingDirty(
        "git status --porcelain -- demo",
        "?? demo/\n",
        ["demo/sim_lab_redesign_demo.html"]
      ).onlyPreExisting,
      false
    );

    // 2d) validateSpec rejects brittle raw git status command ACs at Step 0
    const { validateSpec } = await loadBundledModule("src/orchestrator/specValidator.ts");
    const wsGit = fs.mkdtempSync(path.join(os.tmpdir(), "agy-git-ac-"));
    try {
      fs.writeFileSync(path.join(wsGit, "a.ts"), "export {};\n", "utf8");
      const gitAcIssues = validateSpec(
        {
          ...smallSpec,
          requirements: [
            {
              id: "R1",
              text: "No edits",
              priority: "must",
              changeLocations: [{ path: "a.ts", kind: "modify" }],
              acceptance: [
                { id: "R1-A1", how: "command", check: "git status --porcelain -- a.ts", expect: "empty" },
              ],
            },
          ],
        },
        wsGit
      );
      assert.ok(gitAcIssues.some((i) => i.code === "BRITTLE_GIT_STATUS_AC"));

      const megaRegexIssues = validateSpec(
        {
          ...smallSpec,
          requirements: [
            {
              id: "R1",
              text: "Settings UI",
              priority: "must",
              changeLocations: [{ path: "a.ts", kind: "modify" }],
              acceptance: [
                {
                  id: "R1-A1",
                  how: "command",
                  check:
                    "$s = Get-Content -LiteralPath 'a.ts' -Raw; if ($s -notmatch 'A' -or $s -notmatch 'B' -or $s -notmatch 'C' -or $s -notmatch 'D' -or $s -notmatch 'E') { exit 1 }",
                  expect: "exit 0",
                },
              ],
            },
          ],
        },
        wsGit
      );
      assert.ok(megaRegexIssues.some((i) => i.code === "BRITTLE_MEGA_REGEX_AC"));

      const badNodeEvalIssues = validateSpec(
        {
          ...smallSpec,
          requirements: [
            {
              id: "R1",
              text: "CSS check",
              priority: "must",
              changeLocations: [{ path: "a.ts", kind: "modify" }],
              acceptance: [
                {
                  id: "R5-AC1",
                  how: "command",
                  check: String.raw`node -e "const re = new RegExp('a\\]'); if (!re.test('a]')) throw new Error('x');"`,
                  expect: "exit 0",
                },
                {
                  id: "R5-AC2",
                  how: "command",
                  check: `node -e "const x = (1 + ;"`,
                  expect: "exit 0",
                },
              ],
            },
          ],
        },
        wsGit
      );
      assert.ok(badNodeEvalIssues.some((i) => i.code === "INVALID_NODE_EVAL_SYNTAX" && i.message.includes("R5-AC2")));

      const validNodeEvalIssues = validateSpec(
        {
          ...smallSpec,
          requirements: [
            {
              id: "R1",
              text: "CSS check",
              priority: "must",
              changeLocations: [{ path: "a.ts", kind: "modify" }],
              acceptance: [
                {
                  id: "R5-AC3",
                  how: "command",
                  check: `node -e 'const s = "ok"; if (!s.includes("ok")) process.exit(1);'`,
                  expect: "exit 0",
                },
              ],
            },
          ],
        },
        wsGit
      );
      assert.ok(!validNodeEvalIssues.some((i) => i.code === "INVALID_NODE_EVAL_SYNTAX"));
    } finally {
      fs.rmSync(wsGit, { recursive: true, force: true });
    }

    // 3) Guardrail: AI says medium, but 6 requirements -> upgraded to large
    const largeSpec = {
      ...smallSpec,
      requirements: baseReq(6),
      complexity: { tier: "medium", score: 5, reason: "looks medium" },
    };
    const effLarge = resolveEffectiveComplexity(largeSpec);
    assert.equal(effLarge.tier, "large");
    assert.equal(effLarge.overriddenByGuardrail, true);
    assert.equal(effLarge.skipPlanner, false);
    assert.equal(effLarge.maxReviewRounds, 3);

    // 4) Fallback when AI omits complexity
    const legacySpec = { ...smallSpec, complexity: undefined, originalRequest: "tiny fix" };
    const effLegacy = resolveEffectiveComplexity(legacySpec);
    assert.equal(effLegacy.aiAssessed, false);
    assert.equal(effLegacy.tier, "small");
    assert.equal(effLegacy.skipPlanner, false);

    // 5) Sensitive path or delete guardrail prevents downgrading a 1-file risky change to small
    const sensitiveSpec = {
      ...smallSpec,
      requirements: [
        {
          id: "R1",
          text: "Update schema",
          priority: "must",
          changeLocations: [{ path: "prisma/schema.prisma", kind: "modify" }],
          acceptance: [{ id: "R1-A1", how: "command", check: "npm test", expect: "pass" }],
        },
      ],
      complexity: { tier: "small", score: 2, reason: "one file" },
    };
    const effSensitive = resolveEffectiveComplexity(sensitiveSpec);
    assert.equal(effSensitive.tier, "medium");
    assert.equal(effSensitive.overriddenByGuardrail, true);
    assert.equal(effSensitive.skipSpecReview, false);
    assert.equal(effSensitive.skipFinalAcceptor, false);
  });

  it("normalizes multi-category AI triage decisions, falls back safely on unknown/error, and auto-escalates risky diffs", async () => {
    const {
      normalizeTriageDecision,
      shouldAutoEscalateFromActualDiff,
    } = await loadBundledModule("src/orchestrator/specValidator.ts");
    const { summarizeProjectContext } = await loadBundledModule("src/orchestrator/projectFingerprint.ts");

    // Fallback on null/invalid/unrecognized payload (never throws)
    const fbNull = normalizeTriageDecision(null, "CLI timed out");
    assert.equal(fbNull.category, "unknown");
    assert.equal(fbNull.strategy, "standard_flow");
    assert.equal(fbNull.tier, "medium");
    assert.equal(fbNull.source, "fallback");

    const fbUnk = normalizeTriageDecision({ category: "alien_task", strategy: "direct_execute" });
    assert.equal(fbUnk.category, "unknown");
    assert.equal(fbUnk.strategy, "standard_flow");
    assert.equal(fbUnk.source, "fallback");

    // Safe floors per category & risk signals
    const microClean = normalizeTriageDecision({
      category: "micro_fix",
      strategy: "direct_execute",
      shouldModifySourceCode: true,
      impactedAreas: ["webview/styles.css"],
      riskSignals: [],
      reason: "1-line color tweak",
    });
    assert.equal(microClean.strategy, "direct_execute");
    assert.equal(microClean.source, "ai");

    const microAuth = normalizeTriageDecision({
      category: "micro_fix",
      strategy: "direct_execute",
      shouldModifySourceCode: true,
      impactedAreas: ["src/auth/token.ts"],
      riskSignals: ["auth"],
      reason: "token check",
    });
    assert.equal(microAuth.strategy, "standard_flow");

    const complexForced = normalizeTriageDecision({
      category: "complex_system",
      strategy: "direct_execute",
      shouldModifySourceCode: true,
      reason: "refactor core",
    });
    assert.equal(complexForced.strategy, "full_rigor");
    assert.equal(complexForced.tier, "large");

    const audit = normalizeTriageDecision({
      category: "qa_or_audit",
      strategy: "light_flow",
      shouldModifySourceCode: false,
      reason: "research report only",
    });
    assert.equal(audit.shouldModifySourceCode, false);
    assert.equal(audit.strategy, "light_flow");

    // Real-diff auto-escalation
    assert.equal(shouldAutoEscalateFromActualDiff(microClean, ["webview/styles.css"]).escalate, false);
    assert.equal(shouldAutoEscalateFromActualDiff(microClean, ["prisma/schema.prisma"]).escalate, true);
    assert.equal(shouldAutoEscalateFromActualDiff(microClean, ["src/auth/login.ts"]).escalate, true);
    assert.equal(
      shouldAutoEscalateFromActualDiff(microClean, ["a.ts", "b.ts", "c.ts", "d.ts"]).escalate,
      true
    );
    assert.equal(shouldAutoEscalateFromActualDiff(audit, ["RESEARCH.md"]).escalate, false);
    assert.equal(shouldAutoEscalateFromActualDiff(audit, ["src/index.ts"]).escalate, true);

    // summarizeProjectContext runs cleanly at 0 tokens
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-proj-ctx-"));
    try {
      fs.writeFileSync(path.join(ws, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }), "utf8");
      fs.mkdirSync(path.join(ws, "src"), { recursive: true });
      fs.writeFileSync(path.join(ws, "src", "app.ts"), "export const ok = true;\n", "utf8");
      const summary = summarizeProjectContext(ws);
      assert.match(summary, /Project scale:\s*small/);
      assert.match(summary, /Scripts:\s*test/);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
