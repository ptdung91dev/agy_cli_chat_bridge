import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  ComplexityAssessment,
  DagTask,
  ExecutionStrategy,
  RequestCategory,
  ReviewFinding,
  RunFlowTier,
  RunSpec,
  SpecValidationIssue,
  TaskDag,
  TriageDecision,
} from "./types.js";

function normalizePosix(p: string): string {
  return (p || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+/g, "/")
    .replace(/\/+$/, "");
}

const SAFE_TASK_ID_RE = /^[a-zA-Z0-9._-]+$/;
const SECRET_OWNED_PATH_RE = /(^|[\\/])(\.env(\.|$)|id_rsa|id_ed25519|credentials\.json|.*\.(?:pem|pfx|p12)$)/i;
const CONTROL_PLANE_PATH_RE = /(^|\/)(?:\.agy-run|\.git)(?:\/|$)/i;

function stripGlobWildcard(p: string): string {
  const norm = normalizePosix(p);
  const idx = norm.search(/[*?]/);
  if (idx === -1) return norm;
  if (idx === 0) return "";
  const before = norm.slice(0, idx);
  if (norm[idx - 1] === "/") {
    return before.replace(/\/+$/, "");
  }
  const lastSlash = before.lastIndexOf("/");
  return lastSlash === -1 ? "" : before.slice(0, lastSlash);
}

/** Conservative overlap check between two path/glob patterns for single-tree safety. */
export function pathsMayOverlap(a: string, b: string): boolean {
  const pa = stripGlobWildcard(a).toLowerCase();
  const pb = stripGlobWildcard(b).toLowerCase();
  if (!pa || !pb) return true;
  if (pa === pb) return true;
  if (pa.startsWith(`${pb}/`) || pb.startsWith(`${pa}/`)) return true;
  return false;
}

export function tasksOverlap(a: DagTask, b: DagTask): boolean {
  for (const pa of a.ownedPaths) {
    for (const pb of b.ownedPaths) {
      if (pathsMayOverlap(pa, pb)) return true;
    }
  }
  return false;
}

/** Compute deterministic SHA-256 hash of a locked RunSpec (excluding specHash itself). */
export function computeSpecHash(spec: RunSpec): string {
  const copy = { ...spec, specHash: undefined };
  const digest = crypto
    .createHash("sha256")
    .update(JSON.stringify(copy))
    .digest("hex");
  return `sha256:${digest}`;
}

/** Classify task flow tier deterministically from request & spec scope. */
export function classifyFlowTier(originalRequest: string, spec?: RunSpec): RunFlowTier {
  if (spec) {
    const locCount = spec.requirements.reduce((sum, r) => sum + r.changeLocations.length, 0);
    if (locCount <= 2 && spec.sharedFiles.length === 0 && spec.requirements.length <= 2) {
      return "small";
    }
    if (locCount >= 8 || spec.requirements.length >= 5) {
      return "large";
    }
    return "medium";
  }
  const len = originalRequest.trim().length;
  if (len < 120 && !/(editor|system|architecture|refactor|migration|full|全体|基盤|tính năng lớn|siêu dài|hệ thống|toàn bộ|từ a)/i.test(originalRequest)) {
    return "small";
  }
  if (len > 300 || /(full|end-to-end|architecture|multi|editor|tất cả|toàn bộ|từ a|siêu dài)/i.test(originalRequest)) {
    return "large";
  }
  return "medium";
}

export interface EffectiveComplexity {
  tier: RunFlowTier;
  score: number;
  reason: string;
  aiAssessed: boolean;
  overriddenByGuardrail: boolean;
  skipSpecReview: boolean;
  maxSpecRounds: number;
  skipPlanner: boolean;
  skipFinalAcceptor: boolean;
  maxReviewRounds: number;
  suggestedTasks: DagTask[];
}

export const VALID_REQUEST_CATEGORIES = new Set<RequestCategory>([
  "qa_or_audit",
  "prototype_demo",
  "docs_or_config",
  "micro_fix",
  "single_feature",
  "bug_investigation",
  "multi_change",
  "complex_system",
  "unknown",
]);

export const VALID_EXECUTION_STRATEGIES = new Set<ExecutionStrategy>([
  "direct_execute",
  "light_flow",
  "standard_flow",
  "full_rigor",
]);

const STRATEGY_RANK: Record<ExecutionStrategy, number> = {
  direct_execute: 0,
  light_flow: 1,
  standard_flow: 2,
  full_rigor: 3,
};

const HIGH_RISK_SIGNALS = new Set([
  "auth",
  "security",
  "database",
  "migration",
  "payment",
  "billing",
  "crypto",
  "data_loss",
]);

const MED_RISK_SIGNALS = new Set([
  "shared_contract",
  "delete_files",
  "concurrency",
  "build_config",
  "unclear_requirement",
  "cross_module",
  "external_api",
]);

export const SENSITIVE_PATH_RE =
  /(?:^|\/)(?:\.env(?:\.|$)|prisma\/schema\.prisma|(?:migrations?|auth|security|crypto|permissions?|payments?|billing|secrets?|credentials?|guards?)\/|\.github\/workflows\/|package\.json$|tsconfig(?:\.[^/]+)?\.json$|esbuild\.[^/]+$|[^/]*(?:auth|security|crypto|permission|payment|billing|secret|credential|hook|guard)[^/]*\.(?:ts|tsx|js|jsx|mjs|cjs|py|cs|go|rs)|.*\.sql$)/i;

const NON_SOURCE_DOC_RE = /\.(?:md|mdx|txt|rst|adoc|png|jpg|jpeg|webp|svg|pdf)$/i;

function maxStrategy(a: ExecutionStrategy, b: ExecutionStrategy): ExecutionStrategy {
  return STRATEGY_RANK[a] >= STRATEGY_RANK[b] ? a : b;
}

export function strategyToTier(strategy: ExecutionStrategy): RunFlowTier {
  if (strategy === "full_rigor") return "large";
  if (strategy === "standard_flow") return "medium";
  return "small";
}

function defaultStrategyForCategory(category: RequestCategory): ExecutionStrategy {
  switch (category) {
    case "micro_fix":
      return "direct_execute";
    case "qa_or_audit":
    case "prototype_demo":
    case "docs_or_config":
      return "light_flow";
    case "single_feature":
      return "light_flow";
    case "bug_investigation":
    case "multi_change":
    case "unknown":
      return "standard_flow";
    case "complex_system":
      return "full_rigor";
  }
}

/**
 * Safely normalize an AI triage output (or failure/unrecognized payload) into a valid
 * TriageDecision. Never throws: unknown/invalid payloads ALWAYS fall back cleanly to
 * `category: "unknown"` + `strategy: "standard_flow"` so runs never crash on intake.
 */
export function normalizeTriageDecision(
  raw: unknown,
  fallbackReason?: string
): TriageDecision {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;

  if (!obj) {
    return {
      category: "unknown",
      strategy: "standard_flow",
      tier: "medium",
      shouldModifySourceCode: true,
      impactedAreas: [],
      riskSignals: ["triage_fallback"],
      reason: fallbackReason?.trim() || "Could not classify request; using safe standard flow.",
      source: "fallback",
    };
  }

  const rawCat = typeof obj.category === "string" ? obj.category.trim().toLowerCase() : "";
  const category: RequestCategory = VALID_REQUEST_CATEGORIES.has(rawCat as RequestCategory)
    ? (rawCat as RequestCategory)
    : "unknown";
  const unrecognizedCat = rawCat.length > 0 && category === "unknown" && rawCat !== "unknown";

  const rawStrat = typeof obj.strategy === "string" ? obj.strategy.trim().toLowerCase() : "";
  let strategy: ExecutionStrategy = VALID_EXECUTION_STRATEGIES.has(rawStrat as ExecutionStrategy)
    ? (rawStrat as ExecutionStrategy)
    : defaultStrategyForCategory(category);

  const impactedAreas = Array.isArray(obj.impactedAreas)
    ? obj.impactedAreas
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim())
        .slice(0, 16)
    : [];
  const riskSignals = Array.isArray(obj.riskSignals)
    ? Array.from(
        new Set(
          obj.riskSignals
            .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
            .map((v) => v.trim().toLowerCase())
        )
      ).slice(0, 12)
    : [];

  // Enforce safe strategy floors per category & risk signal
  if (category === "complex_system") {
    strategy = maxStrategy(strategy, "full_rigor");
  } else if (
    category === "multi_change" ||
    category === "bug_investigation" ||
    category === "unknown"
  ) {
    strategy = maxStrategy(strategy, "standard_flow");
  }
  if (riskSignals.some((s) => HIGH_RISK_SIGNALS.has(s))) {
    strategy = maxStrategy(strategy, category === "complex_system" ? "full_rigor" : "standard_flow");
  } else if (riskSignals.some((s) => MED_RISK_SIGNALS.has(s))) {
    strategy = maxStrategy(strategy, "light_flow");
  }

  // If AI listed a sensitive impacted file explicitly, never run direct_execute blindly
  if (
    strategy === "direct_execute" &&
    impactedAreas.some((p) => SENSITIVE_PATH_RE.test(normalizePosix(p)))
  ) {
    strategy = "standard_flow";
    if (!riskSignals.includes("sensitive_area")) riskSignals.push("sensitive_area");
  }

  const shouldModifySourceCode =
    category === "qa_or_audit"
      ? obj.shouldModifySourceCode === true
      : obj.shouldModifySourceCode !== false;

  const reasonBase =
    typeof obj.reason === "string" && obj.reason.trim()
      ? obj.reason.trim()
      : unrecognizedCat
      ? `Unrecognized category '${rawCat}'; defaulted safely to standard flow.`
      : fallbackReason?.trim() || `Classified as ${category} -> ${strategy}.`;

  const verificationHint =
    typeof obj.verificationHint === "string" && obj.verificationHint.trim()
      ? obj.verificationHint.trim().slice(0, 400)
      : undefined;
  const suggestedCheckCmd =
    typeof obj.suggestedCheckCmd === "string" && obj.suggestedCheckCmd.trim()
      ? obj.suggestedCheckCmd.trim().slice(0, 300)
      : undefined;

  return {
    category,
    strategy,
    tier: strategyToTier(strategy),
    shouldModifySourceCode,
    impactedAreas,
    riskSignals,
    reason: reasonBase.slice(0, 300),
    verificationHint,
    suggestedCheckCmd,
    source: unrecognizedCat ? "fallback" : "ai",
  };
}

/**
 * Post-execution 0-token safety net: checks actual changed files against the triage decision.
 * If a fast-path task actually touched sensitive files, too many files, or violated a read-only
 * `qa_or_audit` expectation, auto-escalate it into full Review + Final Acceptance.
 */
export function shouldAutoEscalateFromActualDiff(
  decision: TriageDecision | undefined,
  changedFiles: string[]
): { escalate: boolean; reason?: string } {
  if (!decision) return { escalate: false };
  if (decision.strategy !== "direct_execute" && decision.strategy !== "light_flow") {
    return { escalate: false };
  }
  const normalized = Array.from(
    new Set(changedFiles.map((f) => normalizePosix(f)).filter(Boolean))
  );
  if (normalized.length === 0) return { escalate: false };

  const sensitiveHits = normalized.filter((f) => SENSITIVE_PATH_RE.test(f));
  if (sensitiveHits.length > 0) {
    return {
      escalate: true,
      reason: `Touched sensitive file(s): ${sensitiveHits.slice(0, 4).join(", ")}`,
    };
  }

  if (decision.category === "qa_or_audit" && !decision.shouldModifySourceCode) {
    const codeEdits = normalized.filter((f) => !NON_SOURCE_DOC_RE.test(f));
    if (codeEdits.length > 0) {
      return {
        escalate: true,
        reason: `Read-only audit modified source file(s): ${codeEdits.slice(0, 4).join(", ")}`,
      };
    }
  }

  if (decision.strategy === "direct_execute" && normalized.length >= 4) {
    return {
      escalate: true,
      reason: `Direct fix touched ${normalized.length} files (>= 4), upgrading to standard review.`,
    };
  }

  return { escalate: false };
}

/**
 * Resolve effective execution complexity by combining the AI's codebase-grounded
 * self-assessment with deterministic safety guardrails so simple tasks stay fast
 * while wide/high-risk/ambiguous changes still receive full review rigor.
 */
export function resolveEffectiveComplexity(
  spec: RunSpec,
  currentFlowTier?: RunFlowTier
): EffectiveComplexity {
  const locCount = Array.isArray(spec.requirements)
    ? spec.requirements.reduce((sum, r) => sum + (Array.isArray(r.changeLocations) ? r.changeLocations.length : 0), 0)
    : 0;
  const reqCount = Array.isArray(spec.requirements) ? spec.requirements.length : 0;
  const sharedCount = Array.isArray(spec.sharedFiles) ? spec.sharedFiles.length : 0;
  const hasHighRiskAssumption =
    Array.isArray(spec.assumptions) && spec.assumptions.some((a) => a.risk === "high" && !a.confirmedByUser);
  const hasOpenQuestions = Array.isArray(spec.openQuestions) && spec.openQuestions.length > 0;
  const hasSensitiveOrDeleteLoc =
    Array.isArray(spec.requirements) &&
    spec.requirements.some((r) =>
      Array.isArray(r.changeLocations) &&
      r.changeLocations.some(
        (loc) => loc.kind === "delete" || SENSITIVE_PATH_RE.test(normalizePosix(loc.path || ""))
      )
    );

  const fallbackTier = currentFlowTier || classifyFlowTier(spec.originalRequest || "", spec);
  const ai: ComplexityAssessment | undefined = spec.complexity;
  const aiAssessed = Boolean(ai && (ai.tier === "small" || ai.tier === "medium" || ai.tier === "large"));

  let tier: RunFlowTier = aiAssessed ? ai!.tier : fallbackTier;
  const scoreRaw = typeof ai?.score === "number" && Number.isFinite(ai.score) ? Math.round(ai.score) : undefined;
  let score = scoreRaw !== undefined ? Math.max(1, Math.min(10, scoreRaw)) : tier === "small" ? 2 : tier === "medium" ? 5 : 8;
  let overriddenByGuardrail = false;

  // Deterministic floor guardrails prevent under-classifying large or risky specs
  if (locCount >= 10 || reqCount >= 6) {
    if (tier !== "large") overriddenByGuardrail = true;
    tier = "large";
    score = Math.max(score, 7);
  } else if (
    locCount >= 6 ||
    reqCount >= 4 ||
    sharedCount >= 2 ||
    hasHighRiskAssumption ||
    hasOpenQuestions ||
    hasSensitiveOrDeleteLoc
  ) {
    if (tier === "small") overriddenByGuardrail = true;
    if (tier === "small") {
      tier = "medium";
      score = Math.max(score, 4);
    }
  }

  const rawSuggested = Array.isArray(ai?.suggestedTasks) ? ai!.suggestedTasks : [];
  const canSkipPlanner =
    tier !== "large" &&
    rawSuggested.length > 0 &&
    rawSuggested.length <= 2 &&
    ai?.skipPlanner !== false;

  const skipSpecReview =
    tier === "small" && !hasHighRiskAssumption && !hasOpenQuestions && ai?.skipSpecReview !== false;
  const maxSpecRounds = skipSpecReview ? 1 : 2;
  const skipFinalAcceptor =
    tier === "small" && !hasHighRiskAssumption && !hasOpenQuestions && ai?.skipFinalAcceptor !== false;
  const maxReviewRounds =
    tier === "small"
      ? 1
      : tier === "medium"
      ? 2
      : Math.max(2, Math.min(3, ai?.suggestedMaxReviewRounds ?? 3));

  const reason =
    (typeof ai?.reason === "string" && ai.reason.trim()) ||
    (overriddenByGuardrail
      ? `Upgraded to ${tier} by scope/risk guardrails (${reqCount} req, ${locCount} locations)`
      : `Classified as ${tier} (${reqCount} req, ${locCount} locations)`);

  return {
    tier,
    score,
    reason,
    aiAssessed,
    overriddenByGuardrail,
    skipSpecReview,
    maxSpecRounds,
    skipPlanner: canSkipPlanner,
    skipFinalAcceptor,
    maxReviewRounds,
    suggestedTasks: canSkipPlanner ? rawSuggested : [],
  };
}

/** Extract JS payload from standalone `node -e "..."` or `node -e '...'` command (null if compound/unquoted). */
export function parseStandaloneNodeEval(command: string): string | null {
  const trimmed = String(command || "").trim();
  const head = trimmed.match(/^node(?:\.exe)?\s+(?:-e|--eval)\s+/i);
  if (!head) return null;
  const start = head[0].length;
  const quote = trimmed[start];
  if (quote !== '"' && quote !== "'") return null;

  let code = "";
  let i = start + 1;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (quote === '"') {
      if (ch === "\\") {
        const next = trimmed[i + 1];
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          code += next;
          i += 2;
          continue;
        }
        code += ch;
        i++;
        continue;
      }
      if (ch === '"') {
        if (trimmed.slice(i + 1).trim().length > 0) return null;
        return code;
      }
      code += ch;
      i++;
    } else {
      if (ch === "'") {
        if (trimmed[i + 1] === "'") {
          code += "'";
          i += 2;
          continue;
        }
        if (trimmed.slice(i + 1).trim().length > 0) return null;
        return code;
      }
      code += ch;
      i++;
    }
  }
  return null;
}

export function validateSpec(spec: RunSpec, workspaceRoot: string): SpecValidationIssue[] {
  const issues: SpecValidationIssue[] = [];

  if (!spec.originalRequest || !spec.originalRequest.trim()) {
    issues.push({ code: "MISSING_ORIGINAL_REQUEST", message: "originalRequest is required." });
  }
  if (!spec.interpretation || !spec.interpretation.trim()) {
    issues.push({ code: "MISSING_INTERPRETATION", message: "interpretation is required." });
  }
  if (!Array.isArray(spec.requirements) || spec.requirements.length === 0) {
    issues.push({ code: "NO_REQUIREMENTS", message: "At least 1 requirement is required." });
    return issues;
  }

  const seenReqIds = new Set<string>();
  const seenAcIds = new Set<string>();

  for (const req of spec.requirements) {
    if (!req.id || seenReqIds.has(req.id)) {
      issues.push({ code: "INVALID_REQ_ID", message: `Duplicate or empty requirement ID: '${req.id}'` });
    }
    seenReqIds.add(req.id);

    if (!Array.isArray(req.acceptance) || req.acceptance.length === 0) {
      issues.push({
        code: "MISSING_ACCEPTANCE",
        message: `Requirement '${req.id}' has no verifiable acceptance criterion.`,
      });
    } else {
      for (const ac of req.acceptance) {
        if (!ac.id || seenAcIds.has(ac.id)) {
          issues.push({ code: "INVALID_AC_ID", message: `Duplicate or empty AC ID: '${ac.id}'` });
        }
        seenAcIds.add(ac.id);
        if (!ac.check || !ac.check.trim() || !ac.expect || !ac.expect.trim()) {
          issues.push({
            code: "INCOMPLETE_AC",
            message: `AC '${ac.id}' is missing check or expect.`,
          });
        } else if (ac.how === "command" && /\bgit\s+status\b/i.test(ac.check)) {
          issues.push({
            code: "BRITTLE_GIT_STATUS_AC",
            message: `AC '${ac.id}' uses raw 'git status', which fails on pre-existing user changes; verify only files created or modified by this run.`,
            path: ac.check,
          });
        } else if (
          ac.how === "command" &&
          /\bGet-Content\b/i.test(ac.check) &&
          (ac.check.match(/-(?:not)?match\b/gi) || []).length > 4
        ) {
          issues.push({
            code: "BRITTLE_MEGA_REGEX_AC",
            message: `AC '${ac.id}' bundles too many source-grep regex assertions (>4 -match/-notmatch on Get-Content) into one command. Split into concise behavioral/compiler checks or focused invariants without brittle UI copy or anti-DRY literal requirements.`,
            path: ac.check,
          });
        } else if (ac.how === "command") {
          const nodeEvalCode = parseStandaloneNodeEval(ac.check);
          if (nodeEvalCode !== null) {
            try {
              // Parse-only syntax check (never invoked)
              // eslint-disable-next-line no-new-func
              new Function(nodeEvalCode);
            } catch (err) {
              issues.push({
                code: "INVALID_NODE_EVAL_SYNTAX",
                message: `AC '${ac.id}' has invalid JS syntax in node -e (e.g. broken regex/backslash escaping): ${
                  err instanceof Error ? err.message : String(err)
                }`,
                path: ac.check,
              });
            }
          }
        }
      }
    }

    if (!Array.isArray(req.changeLocations) || req.changeLocations.length === 0) {
      issues.push({
        code: "MISSING_CHANGE_LOCATION",
        message: `Requirement '${req.id}' has no changeLocations.`,
      });
      continue;
    }

    for (const loc of req.changeLocations) {
      const rawLoc = String(loc.path || "").trim();
      const normLoc = normalizePosix(rawLoc);
      const cleanRel = stripGlobWildcard(rawLoc);
      if (
        !cleanRel ||
        cleanRel.startsWith("..") ||
        /(^|\/)\.\.(\/|$)/.test(normLoc) ||
        path.isAbsolute(cleanRel) ||
        /^[a-zA-Z]:/.test(rawLoc)
      ) {
        issues.push({
          code: "INVALID_LOCATION_PATH",
          message: `changeLocation '${loc.path}' is outside the workspace.`,
          path: loc.path,
        });
        continue;
      }
      const abs = path.resolve(workspaceRoot, cleanRel);
      const relToRoot = path.relative(path.resolve(workspaceRoot), abs);
      if (relToRoot.startsWith("..") || path.isAbsolute(relToRoot)) {
        issues.push({
          code: "INVALID_LOCATION_PATH",
          message: `changeLocation '${loc.path}' escapes the workspace.`,
          path: loc.path,
        });
        continue;
      }
      if (
        SECRET_OWNED_PATH_RE.test(normalizePosix(loc.path)) ||
        SECRET_OWNED_PATH_RE.test(normalizePosix(relToRoot))
      ) {
        issues.push({
          code: "FORBIDDEN_LOCATION_PATH",
          message: `changeLocation '${loc.path}' targets a protected secret file.`,
          path: loc.path,
        });
        continue;
      }
      if (
        CONTROL_PLANE_PATH_RE.test(normalizePosix(loc.path)) ||
        CONTROL_PLANE_PATH_RE.test(normalizePosix(relToRoot))
      ) {
        issues.push({
          code: "FORBIDDEN_LOCATION_PATH",
          message: `changeLocation '${loc.path}' targets a protected control-plane directory (.agy-run/ or .git/).`,
          path: loc.path,
        });
        continue;
      }
      if (loc.kind === "modify" || loc.kind === "delete") {
        if (!fs.existsSync(abs)) {
          issues.push({
            code: "MISSING_MODIFY_TARGET",
            message: `${loc.kind} target path does not exist: '${loc.path}'`,
            path: loc.path,
          });
        }
      } else if (loc.kind === "create") {
        const parent = path.dirname(abs);
        if (!fs.existsSync(parent)) {
          // Allow deep nested creation only if inside workspace root
          const parentRel = path.relative(path.resolve(workspaceRoot), parent);
          if (parentRel.startsWith("..") || path.isAbsolute(parentRel)) {
            issues.push({
              code: "INVALID_CREATE_PARENT",
              message: `create target parent directory is outside the workspace: '${loc.path}'`,
              path: loc.path,
            });
          }
        }
      }
    }
  }

  if (Array.isArray(spec.sharedFiles)) {
    for (const rawShared of spec.sharedFiles) {
      const shared = String(rawShared || "").trim();
      const normShared = normalizePosix(shared);
      const cleanRel = stripGlobWildcard(shared);
      if (
        !shared ||
        !normShared ||
        normShared === "." ||
        normShared.startsWith("..") ||
        /(^|\/)\.\.(\/|$)/.test(normShared) ||
        path.isAbsolute(shared) ||
        /^[a-zA-Z]:/.test(shared) ||
        shared.startsWith("\\\\")
      ) {
        issues.push({
          code: "INVALID_SHARED_FILE",
          message: `sharedFile '${rawShared}' is invalid or outside the workspace.`,
          path: rawShared,
        });
        continue;
      }
      const absShared = cleanRel ? path.resolve(workspaceRoot, cleanRel) : path.resolve(workspaceRoot);
      const relShared = path.relative(path.resolve(workspaceRoot), absShared);
      if (relShared.startsWith("..") || path.isAbsolute(relShared)) {
        issues.push({
          code: "INVALID_SHARED_FILE",
          message: `sharedFile '${rawShared}' escapes the workspace.`,
          path: rawShared,
        });
        continue;
      }
      if (
        SECRET_OWNED_PATH_RE.test(normShared) ||
        SECRET_OWNED_PATH_RE.test(normalizePosix(relShared))
      ) {
        issues.push({
          code: "FORBIDDEN_SHARED_FILE",
          message: `sharedFile '${rawShared}' targets a protected secret file.`,
          path: rawShared,
        });
        continue;
      }
      if (
        CONTROL_PLANE_PATH_RE.test(normShared) ||
        CONTROL_PLANE_PATH_RE.test(normalizePosix(relShared))
      ) {
        issues.push({
          code: "FORBIDDEN_SHARED_FILE",
          message: `sharedFile '${rawShared}' targets a protected control-plane directory (.agy-run/ or .git/).`,
          path: rawShared,
        });
      }
    }
  }

  return issues;
}

export interface DagScheduleResult {
  valid: boolean;
  issues: SpecValidationIssue[];
  waves: DagTask[][];
}

/**
 * Validate DAG (cycles, bidirectional Requirement <-> Task traceability)
 * and automatically partition overlapping `ownedPaths` tasks into sequential waves (single-tree safety).
 */
export function validateAndScheduleDag(spec: RunSpec, dag: TaskDag): DagScheduleResult {
  const issues: SpecValidationIssue[] = [];
  const taskMap = new Map<string, DagTask>();

  if (!Array.isArray(dag.tasks) || dag.tasks.length === 0) {
    return {
      valid: false,
      issues: [{ code: "EMPTY_DAG", message: "DAG has no tasks." }],
      waves: [],
    };
  }

  for (const task of dag.tasks) {
    if (!task.id || !SAFE_TASK_ID_RE.test(task.id) || task.id.includes("..") || taskMap.has(task.id)) {
      issues.push({ code: "INVALID_TASK_ID", message: `Invalid or duplicate task ID: '${task.id}'` });
      continue;
    }
    taskMap.set(task.id, task);
    if (!Array.isArray(task.ownedPaths) || task.ownedPaths.length === 0) {
      issues.push({
        code: "MISSING_OWNED_PATHS",
        message: `Task '${task.id}' is missing ownedPaths.`,
      });
      continue;
    }
    for (const rawOwned of task.ownedPaths) {
      const owned = String(rawOwned || "").trim();
      if (!owned) {
        issues.push({
          code: "INVALID_OWNED_PATH",
          message: `Task '${task.id}' contains an empty ownedPath entry.`,
        });
        continue;
      }
      const norm = normalizePosix(owned);
      if (
        !norm ||
        norm === "." ||
        norm.startsWith("..") ||
        /(^|\/)\.\.(\/|$)/.test(norm) ||
        path.isAbsolute(owned) ||
        /^[a-zA-Z]:/.test(owned) ||
        owned.startsWith("\\\\")
      ) {
        issues.push({
          code: "INVALID_OWNED_PATH",
          message: `Task '${task.id}' ownedPath '${rawOwned}' is outside the workspace.`,
          path: rawOwned,
        });
        continue;
      }
      if (SECRET_OWNED_PATH_RE.test(norm)) {
        issues.push({
          code: "FORBIDDEN_OWNED_PATH",
          message: `Task '${task.id}' ownedPath '${rawOwned}' targets a protected secret file.`,
          path: rawOwned,
        });
        continue;
      }
      if (CONTROL_PLANE_PATH_RE.test(norm)) {
        issues.push({
          code: "FORBIDDEN_OWNED_PATH",
          message: `Task '${task.id}' ownedPath '${rawOwned}' targets a protected control-plane directory (.agy-run/ or .git/).`,
          path: rawOwned,
        });
      }
    }
  }

  // Bidirectional traceability: Requirement <-> Task
  const reqIds = new Set(spec.requirements.map((r) => r.id));
  const coveredReqIds = new Set<string>();
  for (const task of taskMap.values()) {
    if (!Array.isArray(task.requirementIds) || task.requirementIds.length === 0) {
      if (task.role !== "contract" && task.role !== "integrate") {
        issues.push({
          code: "UNTRACED_TASK",
          message: `Task '${task.id}' is not linked to any requirement (scope creep guard).`,
        });
      }
      continue;
    }
    for (const rid of task.requirementIds) {
      if (!reqIds.has(rid)) {
        issues.push({
          code: "UNKNOWN_REQ_REF",
          message: `Task '${task.id}' references unknown requirement '${rid}'.`,
        });
      } else {
        coveredReqIds.add(rid);
      }
    }
  }

  for (const req of spec.requirements) {
    if (req.priority === "must" && !coveredReqIds.has(req.id)) {
      issues.push({
        code: "UNCOVERED_REQUIREMENT",
        message: `Required 'must' requirement '${req.id}' has no assigned task.`,
      });
    }
  }

  // Check unknown dependencies and cycles (Kahn topological sort)
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const task of taskMap.values()) {
    inDegree.set(task.id, 0);
    dependents.set(task.id, []);
  }
  for (const task of taskMap.values()) {
    const uniqueDeps = Array.from(new Set(task.dependsOn || []));
    for (const dep of uniqueDeps) {
      if (!taskMap.has(dep)) {
        issues.push({
          code: "UNKNOWN_DEPENDENCY",
          message: `Task '${task.id}' references missing dependency '${dep}'.`,
        });
        continue;
      }
      inDegree.set(task.id, (inDegree.get(task.id) ?? 0) + 1);
      dependents.get(dep)!.push(task.id);
    }
  }

  const waves: DagTask[][] = [];
  const remaining = new Set(taskMap.keys());
  let guard = 0;

  while (remaining.size > 0 && guard++ < dag.tasks.length + 5) {
    const readyIds = Array.from(remaining)
      .filter((id) => (inDegree.get(id) ?? 0) === 0)
      .sort((a, b) => a.localeCompare(b, "en"));

    if (readyIds.length === 0) {
      issues.push({
        code: "CYCLE_DETECTED",
        message: `Cycle detected in DAG: ${Array.from(remaining).join(", ")}`,
      });
      break;
    }

    // Automatically serialize any ready tasks whose ownedPaths overlap or are contract/integrate roles
    const wave: DagTask[] = [];
    for (const id of readyIds) {
      const candidate = taskMap.get(id)!;
      const isExclusiveRole = candidate.role === "contract" || candidate.role === "integrate";
      const conflictsWithWave = wave.some(
        (existing) =>
          isExclusiveRole ||
          existing.role === "contract" ||
          existing.role === "integrate" ||
          tasksOverlap(existing, candidate)
      );
      if (!conflictsWithWave) {
        wave.push(candidate);
      }
    }

    if (wave.length === 0) {
      wave.push(taskMap.get(readyIds[0])!);
    }

    waves.push(wave);
    for (const t of wave) {
      remaining.delete(t.id);
      for (const nextId of dependents.get(t.id) || []) {
        inDegree.set(nextId, (inDegree.get(nextId) ?? 1) - 1);
      }
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    waves,
  };
}

/** Drop LLM review findings that lack verifiable evidence pointing to a real file. */
export function filterFindingsWithEvidence(
  findings: ReviewFinding[],
  workspaceRoot: string
): { kept: ReviewFinding[]; dropped: ReviewFinding[] } {
  const kept: ReviewFinding[] = [];
  const dropped: ReviewFinding[] = [];

  for (const f of findings) {
    const hasEvidenceText = typeof f.evidence === "string" && f.evidence.trim().length >= 4;
    if (!hasEvidenceText) {
      dropped.push(f);
      continue;
    }
    if (f.file && f.file.trim()) {
      const cleanedFile = f.file.trim().replace(/:\d+(?::\d+)?$/, "");
      const rel = stripGlobWildcard(cleanedFile);
      if (!rel || rel === ".") {
        dropped.push(f);
        continue;
      }
      const abs = path.resolve(workspaceRoot, rel);
      const relToRoot = path.relative(path.resolve(workspaceRoot), abs);
      const inside = !relToRoot.startsWith("..") && !path.isAbsolute(relToRoot);
      if (!inside || !fs.existsSync(abs)) {
        dropped.push(f);
        continue;
      }
    }
    kept.push(f);
  }
  return { kept, dropped };
}
