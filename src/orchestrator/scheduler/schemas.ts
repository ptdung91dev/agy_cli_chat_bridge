import type { UiLocale } from "../../shared/i18n.js";
import type { PermissionPolicy } from "../../shared/permissionPolicy.js";
import type { ReplyLanguageMode } from "../../shared/types.js";
import type { GovernorDecision, RunStage, RunState } from "../types.js";

export const TRIAGE_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    category: {
      type: "string",
      enum: [
        "qa_or_audit",
        "prototype_demo",
        "docs_or_config",
        "micro_fix",
        "single_feature",
        "bug_investigation",
        "multi_change",
        "complex_system",
        "unknown",
      ],
    },
    strategy: {
      type: "string",
      enum: ["direct_execute", "light_flow", "standard_flow", "full_rigor"],
    },
    shouldModifySourceCode: { type: "boolean" },
    impactedAreas: { type: "array", items: { type: "string" } },
    riskSignals: { type: "array", items: { type: "string" } },
    reason: { type: "string" },
    verificationHint: { type: "string" },
    suggestedCheckCmd: { type: "string" },
  },
  required: ["category", "strategy", "shouldModifySourceCode", "reason"],
};

export const SPEC_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    runId: { type: "string" },
    version: { type: "integer" },
    originalRequest: { type: "string" },
    interpretation: { type: "string" },
    goals: { type: "array", items: { type: "string" } },
    nonGoals: { type: "array", items: { type: "string" } },
    assumptions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          text: { type: "string" },
          risk: { type: "string", enum: ["low", "med", "high"] },
          confirmedByUser: { type: "boolean" },
        },
        required: ["id", "text", "risk", "confirmedByUser"],
      },
    },
    requirements: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          text: { type: "string" },
          priority: { type: "string", enum: ["must", "should", "could"] },
          changeLocations: {
            type: "array",
            items: {
              type: "object",
              properties: {
                path: { type: "string" },
                kind: { type: "string", enum: ["create", "modify", "delete"] },
                note: { type: "string" },
              },
              required: ["path", "kind"],
            },
          },
          acceptance: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                how: { type: "string", enum: ["command", "static", "rubric"] },
                check: { type: "string" },
                expect: { type: "string" },
              },
              required: ["id", "how", "check", "expect"],
            },
          },
        },
        required: ["id", "text", "priority", "changeLocations", "acceptance"],
      },
    },
    constraints: { type: "array", items: { type: "string" } },
    sharedFiles: { type: "array", items: { type: "string" } },
    openQuestions: { type: "array", items: { type: "string" } },
    qaScenarios: { type: "array", items: { type: "string" } },
    complexity: {
      type: "object",
      properties: {
        tier: { type: "string", enum: ["small", "medium", "large"] },
        score: { type: "integer" },
        reason: { type: "string" },
        skipSpecReview: { type: "boolean" },
        skipPlanner: { type: "boolean" },
        skipFinalAcceptor: { type: "boolean" },
        suggestedMaxReviewRounds: { type: "integer" },
        suggestedTasks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              role: { type: "string", enum: ["contract", "worker", "integrate", "fix"] },
              requirementIds: { type: "array", items: { type: "string" } },
              dependsOn: { type: "array", items: { type: "string" } },
              ownedPaths: { type: "array", items: { type: "string" } },
              forbiddenPaths: { type: "array", items: { type: "string" } },
              doneCheck: { type: "string" },
              brief: { type: "string" },
            },
            required: ["id", "title", "role", "requirementIds", "dependsOn", "ownedPaths", "forbiddenPaths", "brief"],
          },
        },
      },
      required: ["tier", "score", "reason"],
    },
  },
  required: [
    "runId",
    "version",
    "originalRequest",
    "interpretation",
    "goals",
    "nonGoals",
    "assumptions",
    "requirements",
    "constraints",
    "sharedFiles",
    "openQuestions",
  ],
};

export const DAG_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    runId: { type: "string" },
    tasks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          role: { type: "string", enum: ["contract", "worker", "integrate", "fix"] },
          requirementIds: { type: "array", items: { type: "string" } },
          dependsOn: { type: "array", items: { type: "string" } },
          ownedPaths: { type: "array", items: { type: "string" } },
          forbiddenPaths: { type: "array", items: { type: "string" } },
          doneCheck: { type: "string" },
          brief: { type: "string" },
        },
        required: ["id", "title", "role", "requirementIds", "dependsOn", "ownedPaths", "forbiddenPaths", "brief"],
      },
    },
  },
  required: ["runId", "tasks"],
};

export const REVIEW_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          lens: { type: "string", enum: ["logic", "regression", "safety", "spec"] },
          severity: { type: "string", enum: ["blocker", "major", "minor"] },
          file: { type: "string" },
          line: { type: "integer" },
          evidence: { type: "string" },
          message: { type: "string" },
          fix: { type: "string" },
        },
        required: ["id", "lens", "severity", "evidence", "message", "fix"],
      },
    },
    falsePositiveAcs: {
      type: "array",
      items: {
        type: "object",
        properties: {
          acId: { type: "string" },
          targetFile: { type: "string" },
          reason: { type: "string" },
          verificationEvidence: { type: "string" },
        },
        required: ["acId", "targetFile", "reason", "verificationEvidence"],
      },
    },
    dismissedQaDefects: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          evidence: { type: "string" },
        },
        required: ["id", "evidence"],
      },
    },
  },
  required: ["findings"],
};

export const QA_TESTER_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["PASS", "FAIL"] },
    summary: { type: "string" },
    testsRun: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          command: { type: "string" },
          passed: { type: "boolean" },
          details: { type: "string" },
        },
        required: ["name", "passed", "details"],
      },
    },
    defects: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          severity: { type: "string", enum: ["blocker", "major", "minor"] },
          area: { type: "string" },
          reproSteps: { type: "string" },
          expected: { type: "string" },
          actual: { type: "string" },
          suggestedFix: { type: "string" },
        },
        required: ["id", "severity", "area", "reproSteps", "expected", "actual"],
      },
    },
    edgeCasesChecked: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["verdict", "summary", "testsRun", "defects", "edgeCasesChecked"],
};

export function shouldRunQaTester(state: RunState): boolean {
  if (!state.spec || !Array.isArray(state.touchedFiles) || state.touchedFiles.length === 0) {
    return false;
  }
  if (state.triage) {
    if (state.triage.shouldModifySourceCode === false) return false;
    if (
      state.triage.category === "qa_or_audit" ||
      state.triage.category === "docs_or_config" ||
      state.triage.strategy === "direct_execute"
    ) {
      return false;
    }
  }
  return state.touchedFiles.some((f) => {
    const clean = String(f || "").trim();
    return clean.length > 0 && !/\.md$|\.txt$/i.test(clean);
  });
}

export interface QaStrategy {
  mode: "skip" | "smoke" | "standard" | "full";
  maxQaRounds: number;
  preferReviewerModel: boolean;
  maxWallTimeMs: number;
}

export function resolveQaStrategy(state: RunState): QaStrategy {
  if (!shouldRunQaTester(state)) {
    return {
      mode: "skip",
      maxQaRounds: 0,
      preferReviewerModel: false,
      maxWallTimeMs: 0,
    };
  }
  if (state.flowTier === "large" || state.triage?.autoEscalated) {
    return {
      mode: "full",
      maxQaRounds: 3,
      preferReviewerModel: true,
      maxWallTimeMs: 15 * 60 * 1000,
    };
  }
  if (state.flowTier === "small") {
    return {
      mode: "smoke",
      maxQaRounds: 1,
      preferReviewerModel: false,
      maxWallTimeMs: 5 * 60 * 1000,
    };
  }
  return {
    mode: "standard",
    maxQaRounds: 2,
    preferReviewerModel: true,
    maxWallTimeMs: 15 * 60 * 1000,
  };
}

export const TERMINAL_OR_PAUSED_STAGES = new Set<RunStage>([
  "COMPLETED",
  "STOPPED",
  "FAILED",
  "WAITING_USER",
  "PAUSED_RESOURCE",
  "PAUSED_QUOTA",
]);

export const ACCEPTANCE_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["PASS", "REVISE"] },
    intentCheck: { type: "string" },
    summary: { type: "string" },
    failedCriteria: { type: "array", items: { type: "string" } },
  },
  required: ["verdict", "intentCheck", "summary", "failedCriteria"],
};

export interface DagSchedulerCallbacks {
  onStateChanged?: (state: RunState) => void;
  onProgress?: (state: RunState) => void;
  onUsageRecorded?: (
    usage: { inputTokens: number; outputTokens: number; cachedReadTokens: number; thoughtTokens: number; totalTokens: number },
    model?: string
  ) => void;
  onLiveContextUpdated?: (contextTokens: number, taskId: string) => void;
  onQuotaError?: (errorMessage: string) => void;
  getGovernorDecision?: () => Promise<GovernorDecision>;
  onBeforeSkillsStage?: (state: RunState) => Promise<void>;
  onRetrospective?: (state: RunState) => Promise<void>;
  getUserDirtyPaths?: () => Set<string>;
  getLocale?: () => UiLocale;
  getReplyLanguageSettings?: () => { mode: ReplyLanguageMode; custom: string };
  getPermissionPolicy?: () => PermissionPolicy;
  isTurboMode?: () => boolean;
}

export interface DagSchedulerOptions {
  workspaceRoot: string;
  extensionRoot?: string;
  configuredCliPath?: string;
  workerModel?: string;
  reviewerModel?: string;
  maxParallelWorkers?: number;
  callbacks?: DagSchedulerCallbacks;
}
