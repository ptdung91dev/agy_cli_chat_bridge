import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  ComplexityAssessment,
  DagTask,
  ReviewFinding,
  RunFlowTier,
  RunSpec,
  SpecValidationIssue,
  TaskDag,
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
    hasOpenQuestions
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

/** Hard deterministic validator for Step 0 Spec (0 tokens). */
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
