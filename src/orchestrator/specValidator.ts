import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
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

function stripGlobWildcard(p: string): string {
  const norm = normalizePosix(p);
  const idx = norm.search(/[*?]/);
  if (idx === -1) return norm;
  const before = norm.slice(0, idx);
  return before.replace(/\/+$/, "");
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
      const cleanRel = stripGlobWildcard(loc.path);
      if (!cleanRel || cleanRel.startsWith("..") || path.isAbsolute(cleanRel)) {
        issues.push({
          code: "INVALID_LOCATION_PATH",
          message: `changeLocation '${loc.path}' is outside the workspace.`,
          path: loc.path,
        });
        continue;
      }
      const abs = path.resolve(workspaceRoot, cleanRel);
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
          const relToRoot = path.relative(path.resolve(workspaceRoot), parent);
          if (relToRoot.startsWith("..") || path.isAbsolute(relToRoot)) {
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
    if (!task.id || taskMap.has(task.id)) {
      issues.push({ code: "INVALID_TASK_ID", message: `Duplicate or empty task ID: '${task.id}'` });
      continue;
    }
    taskMap.set(task.id, task);
    if (!Array.isArray(task.ownedPaths) || task.ownedPaths.length === 0) {
      issues.push({
        code: "MISSING_OWNED_PATHS",
        message: `Task '${task.id}' is missing ownedPaths.`,
      });
    }
  }

  // Bidirectional traceability: Requirement <-> Task
  const reqIds = new Set(spec.requirements.map((r) => r.id));
  const coveredReqIds = new Set<string>();
  for (const task of dag.tasks) {
    if (!Array.isArray(task.requirementIds) || task.requirementIds.length === 0) {
      if (task.role !== "contract" && task.role !== "integrate") {
        issues.push({
          code: "UNTRACED_TASK",
          message: `Task '${task.id}' がいずれの requirement にも紐付いていません（scope creep 防止）。`,
        });
      }
      continue;
    }
    for (const rid of task.requirementIds) {
      if (!reqIds.has(rid)) {
        issues.push({
          code: "UNKNOWN_REQ_REF",
          message: `Task '${task.id}' が未知の requirement '${rid}' を参照しています。`,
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
        message: `必須 requirement '${req.id}' を担当する task がありません。`,
      });
    }
  }

  // Check unknown dependencies and cycles (Kahn topological sort)
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const task of dag.tasks) {
    inDegree.set(task.id, 0);
    dependents.set(task.id, []);
  }
  for (const task of dag.tasks) {
    for (const dep of task.dependsOn || []) {
      if (!taskMap.has(dep)) {
        issues.push({
          code: "UNKNOWN_DEPENDENCY",
          message: `Task '${task.id}' が存在しない依存 '${dep}' を参照しています。`,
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
        message: `DAG に循環依存があります: ${Array.from(remaining).join(", ")}`,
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
      const rel = stripGlobWildcard(f.file);
      const abs = path.resolve(workspaceRoot, rel);
      const inside = !path.relative(path.resolve(workspaceRoot), abs).startsWith("..");
      if (!inside || !fs.existsSync(abs)) {
        dropped.push(f);
        continue;
      }
    }
    kept.push(f);
  }
  return { kept, dropped };
}
