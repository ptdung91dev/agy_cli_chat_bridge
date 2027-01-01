import type { HarnessAgentNode, RunStage } from "../../src/orchestrator/types.js";
import type { UiLocale } from "../../src/shared/i18n.js";
import type { WebviewToExtensionMessage } from "../../src/shared/types.js";

export type HarnessSubView = "graph" | "report" | "console";
export type HarnessInspectorTab = "io" | "errors" | "tools";
export type HarnessNoticeLevel = "info" | "warn" | "error";

export interface HarnessTopBarState {
  hasRun: boolean;
  running: boolean;
  canContinue: boolean;
  showBack: boolean;
  subView: HarnessSubView;
  govZone: string;
  govTooltip: string;
  slotBarsHtml: string;
  usedSlots: number;
  maxSlots: number;
}

export interface HarnessInlineDeps {
  timeline: HTMLElement;
  emptyState: HTMLElement;
  post: (msg: WebviewToExtensionMessage) => void;
  getLocale: () => UiLocale;
  onOpenImage?: (src: string, alt?: string) => void;
  onRunningChange?: (running: boolean) => void;
  onHeaderStateChange?: (state: HarnessTopBarState) => void;
  scrollToBottom: () => void;
}

export interface GraphEdge {
  from: string;
  to: string;
  type: "directive" | "result" | "flow" | "error" | "pending";
  lane?: "left" | "right" | "left-in" | "right-in";
  label?: string;
  anim?: boolean;
}

export type NodeIssueKind = "error" | "finding";

export interface NodeErrorInfo {
  errorCount: number;
  errorDetails: string[];
  isRecovered: boolean;
  issueKind: NodeIssueKind;
}

export interface StageBadgeInfo {
  label: string;
  cls: string;
}

export interface ConsoleLogRow {
  ts: string;
  key: string;
  src: string;
  srcCls: string;
  msg: string;
  toneCls: string;
}

export const TERMINAL_OR_PAUSED_STAGES = new Set<RunStage>([
  "COMPLETED",
  "STOPPED",
  "FAILED",
  "WAITING_USER",
  "PAUSED_RESOURCE",
  "PAUSED_QUOTA",
]);

export const LEAD_NODE_ID = "__lead__";

export type { HarnessAgentNode, RunStage };
