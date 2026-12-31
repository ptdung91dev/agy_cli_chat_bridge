import type { ReplyLanguageMode } from "./types.js";

export type UiLocale = "en" | "vi" | "ja";

export function resolveUiLocale(mode: ReplyLanguageMode | string | undefined): UiLocale {
  if (mode === "vi") return "vi";
  if (mode === "ja") return "ja";
  return "en";
}

const EN = {
  // Brand & window
  appTitle: "Antigravity CLI Chat Bridge",
  harnessBtn: "Harness",
  harnessBtnTitle: "Autonomous Orchestrator Harness (A→Z)",
  btnHistoryTitle: "Session history",
  btnNewChatTitle: "New chat",
  btnSettingsTitle: "Settings (language, permissions & skills)",
  btnManualTitle: "User manual",
  btnRestartTitle: "Restart / reload menu",
  restartCliItem: "Restart Antigravity CLI",
  teamRefreshRunsItem: "Refresh Team AI status",
  restartExtItem: "Restart extension",
  reloadWindowItem: "Reload Antigravity / VS Code",
  reloadWindowTitle: "Developer: Reload Window",

  // Drop overlay
  dropTitle: "Drop files here to attach",
  dropSub: "Files are embedded directly; folders insert full path (hold Shift when dragging from Explorer)",

  // Folder trust
  trustRegionLabel: "Folder trust settings",
  trustTitle: "This folder is not trusted yet",
  trustDesc: "For safety, auto-approval, local settings, and MCP servers are restricted. Choose a trust scope (CLI restarts automatically after saving).",
  trustVscodeNote: "※ Workspace trust confirmation is also required in the editor.",
  trustFolderBtn: "Trust this folder",
  trustParentBtn: "Trust parent folder",
  trustParentBtnTitle: "Trust parent folder \"{path}\" and its subfolders",
  trustDismissBtn: "Don't trust",
  trustNoParentError: "Unable to resolve the parent folder. Please trust this folder only.",
  trustSavedNotice: "Folder trust saved. Restart Antigravity CLI after the current turn finishes to apply the new mode.",

  // History view
  historyTitle: "Chat history",
  historyEmpty: "No saved sessions.",
  historyNoMatches: "No matching items found.",
  historySearchPlaceholder: "Search chat content...",
  teamHistorySearchPlaceholder: "Search run requests...",
  historyDateFilterTitle: "Filter by date",
  historyClearFilterTitle: "Clear filters",
  historyViewBtn: "View",
  historyBackBtn: "Back",
  historyBackTitle: "Back to history",
  historyRenameTitle: "Rename chat",
  historyDeleteTitle: "Delete from history",
  historyEmptyHint: "Type a message below or click + to start a new chat.",
  closeTitle: "Close",

  // Quota popover
  quotaTitle: "Quota & usage",
  quotaRefreshBtn: "↻ Refresh",
  quotaRefreshTitle: "Refresh /usage info",
  quotaCtxTitle: "Context usage (current session)",
  quotaCtxTooltip: "Context usage: {pct}%",
  quotaDailyTooltip: "Daily usage: {pct}%",
  quotaUsedLabel: "Used:",
  quotaFreeLabel: "Free:",
  quotaLimitLabel: "Limit:",
  quotaDailyTitle: "Today's usage ({date})",
  quotaMeasuring: "Measuring",
  quotaRequestsLabel: "Requests:",
  quotaRequestsUnit: " req",
  quotaRemainingEst: "Est. remaining:",
  quotaTierCap: "Tier cap:",
  quotaPlanLimit: "Plan limit:",
  quotaDailyTokens: "Today's tokens:",
  quotaAgyCardTitle: "Antigravity (agy) Quota",
  quotaWeeklyLabel: "Weekly",
  quotaWeeklyShort: "1w",
  quotaPendingRefresh: "Pending refresh",
  quotaTierLabel: "Tier",
  quotaGemAria: "Gemini quota",
  quotaClaAria: "Claude quota",
  workspaceModeAria: "Workspace mode",
  extVersionTitle: "Extension version",
  quotaByModelTitle: "Token share by model (current session)",
  quotaDetailsTitle: "Session details & account",
  quotaInputOutput: "Input / Output",
  quotaCacheThought: "Cache / Thought",
  quotaAccount: "Account",
  quotaAuthProject: "Auth / Project",
  quotaCliVersion: "CLI Version",
  quotaOpenTerminalBtn: "Open agy usage in terminal",
  quotaNoData: "No usage data yet. Send a message or click Refresh.",

  // Harness panel
  harnessTitle: "Team AI",
  backToChat: "← Back to chat",
  backToChatTitle: "Return to chat view",
  harnessStopAll: "■ Stop All",
  harnessStopAllTitle: "Emergency stop all workers and subprocesses",
  harnessBootstrapSkills: "↻ Skills",
  harnessBootstrapSkillsTitle: "Detect project stack and generate/update .agents/skills/stack-*",
  harnessRefreshTitle: "Refresh resources and state",
  harnessPlaceholder: "Enter one instruction to run Spec → Review → Parallel Execute → Test → Accept automatically...",
  harnessHint: "Prevents conflicts on a single working tree using exclusive leases and PreToolUse hook guards",
  harnessStartRun: "▶ Auto Run",
  harnessNoActiveRun: "No active run. Enter a task below to start.",
  harnessStoppedTitle: "Stopped: {count} modified file(s)",
  harnessKeepBtn: "Keep changes",
  harnessRollbackBtn: "Rollback to pre-image",
  harnessResumeBtn: "▶ Resume",
  harnessStackTitle: "Detected stacks / skill health",
  harnessEmptyPromptHint: "Please enter an instruction first.",
  composerModeChat: "Chat",
  composerModeHarness: "AI Team",
  composerModeHarnessPlaceholder: "Describe a task for the AI Team (Analyze → Plan → Parallel Build → Review → Approve)...",
  harnessActivityLogTitle: "Live activity log ({count})",
  harnessActiveNow: "Running",
  harnessNoActivityYet: "Waiting for first event from CLI...",
  harnessRecentRunsTitle: "Recent runs",
  harnessSkillsRefreshBtn: "↻ Skills",
  harnessStepSpec: "Spec",
  harnessStepPlan: "Plan",
  harnessStepExec: "Execute & Test",
  harnessStepAccept: "Accept",
  harnessCoordLabel: "Tech Lead",
  harnessCoordIdle: "Waiting for a new task.",
  harnessCoordWaitingUser: "Paused, waiting for your approval.",
  harnessCoordStopped: "Stopped.",
  harnessCoordDone: "Everything is done.",
  harnessCoordFailed: "Stopped due to an issue.",
  harnessCoordWorking: "Managing: {detail}",
  harnessRoleSpecWriter: "Analysis · Design",
  harnessRoleSpecReviewer: "Design Review",
  harnessRolePlanner: "Planner",
  harnessRoleWorker: "Developer",
  harnessRoleTester: "QA · Testing",
  harnessRoleCodeReviewer: "Code Review",
  harnessRoleAcceptor: "Approver",
  harnessStatusPending: "Queued",
  harnessStatusRunning: "Working",
  harnessStatusDone: "Done",
  harnessStatusFailed: "Issue",
  harnessStatusStopped: "Stopped",
  harnessStatusNeedsCoord: "Asking you",
  harnessWaitsFor: "After: {deps}",
  harnessParallelBadge: "Parallel",
  harnessViewLogBtn: "Logs",
  harnessStopWorkerBtn: "Stop",
  harnessTreeTitle: "Team Org Chart",
  harnessMilestonesTitle: "Lead updates ({count})",
  harnessArtifactsTitle: "Deliverables",
  harnessRawToolsTitle: "Actions ({count})",
  harnessViewFlow: "Org-Flow",
  harnessViewReport: "Report",
  harnessViewConsole: "Console",
  harnessLegendDirective: "↓ Directive",
  harnessLegendResult: "↑ Result",
  harnessLegendError: "✕ Issue",
  harnessLegendPending: "○ Waiting",
  harnessInspDirective: "← Directive from Tech Lead",
  harnessInspResult: "→ Result sent back",
  harnessOpenConsoleBtn: "View in Console",
  harnessAllFilter: "All",
  harnessNoConsoleLogs: "No log entries for this filter yet.",
  harnessNoToolsYet: "No tool calls recorded yet.",
  tabChat: "Chat",
  tabTeamAi: "Team AI",
  checkpointsBtn: "Points ({count})",
  checkpointsTitle: "Restore points",
  checkpointsEmpty: "No restore points yet.",
  revertBtn: "↺ Restore",
  revertConfirmTitle: "Restore workspace to before this prompt",
  revertFilesAndPromptBtn: "Restore files & edit prompt",
  revertFilesOnlyBtn: "Restore files only",
  redoBtn: "↪ Reapply",
  chatTeamConflictNotice: "Chat edit cancelled: '{path}' is currently locked by Team AI task '{taskId}'.",
  traceToggleLabel: "Processed ({sec}s) · {count} actions",
  statusChatCliLabel: "Chat CLI (isolated)",
  statusTeamCliLabel: "Team AI CLI pool",

  // Settings panel
  settingsTitle: "Settings",
  settingsTabGeneral: "General",
  settingsTabSkills: "Skills",
  geminiMdUnsyncedTitle: "Common rules have unsynced changes",
  replyLangLabel: "Language (AI replies & UI)",
  langOptEn: "English (default)",
  langOptVi: "Tiếng Việt",
  langOptJa: "日本語",
  langOptCustom: "Custom",
  langLabelEn: "English",
  langLabelVi: "Tiếng Việt",
  langLabelJa: "日本語",
  langLabelCustom: "Custom",
  langDescEn: "AI replies in English and UI uses English.",
  langDescVi: "AI trả lời bằng tiếng Việt và giao diện tiếng Việt.",
  langDescJa: "AI が日本語で回答し、UI も日本語になります。",
  langDescCustom: "Uses your custom instruction (UI stays English).",
  replyLangHint: "Changes apply immediately to the UI, next message, and common rules (slash commands excluded).",
  customLangLabel: "Custom language / response instruction",
  customLangPlaceholder: "e.g. Reply concisely in Korean / Formal English",
  customLangSaveBtn: "Save",
  customLangHint: "If empty, no extra language instruction is prepended.",
  langConflictBanner: "⚠ Common rules contain a different language instruction: \"{conflict}\" (your selected language takes priority, but consider cleaning it up).",

  // Common rules (GEMINI.md)
  commonRulesTitle: "Common rules",
  unsyncedBadge: "Unsynced",
  refreshTitle: "Reload",
  lockedRulesLabel: "🔒 Locked rules (read-only)",
  lockedRulesHint: "The language rule and permission rules automatically update to match your toggles.",
  permSectionTitle: "Permission Rules",
  permReadAlwaysLabel: "Read files & folders (READ): Always allowed",
  permWorkspaceLabel: "Inside workspace",
  permOutsideLabel: "Outside workspace",
  permTurboScopeNotice: "Turbo mode auto-enables both workspace & outside scopes while still obeying EDIT and DELETE below.",
  permFileEditLabel: "Allow Create / Edit (EDIT)",
  permFileDeleteLabel: "Allow Delete / Move / Rename (DELETE)",
  permDoFirstLabel: "Do first, ask less (auto-pick best option)",
  permDbLabel: "Database access",
  permDbReadonly: "Read-only",
  permDbReadwrite: "Allow Edit",
  permDbHint: "Applies to raw SQL and ORMs (Prisma/Drizzle/etc.). Commands like prisma generate count as read-only.",
  permDetailsBtn: "Details",
  permAllowOnceBtn: "Allow & continue",
  permAbortBtn: "Stop",
  customRulesLabel: "Additional custom rules (editable)",
  customRulesPlaceholder: "e.g. *** Keep answers concise using bullet points.",
  savedRestartNotice: "Saved (restart the CLI to apply to the active session)",
  restartBtn: "↻ Restart",
  restartingBtn: "Restarting...",
  saveBtn: "Save",
  saveSyncBtn: "Save (Sync)",
  savingBtn: "Saving...",
  settingsNoteHtml: "Skill edits and enable/disable toggles apply only to the current workspace's <code>.agents/skills</code> and <code>.agents/skills.json</code>.",
  geminiMdSyncError: "Failed to sync common rules: {err}",
  geminiMdSaveError: "Failed to save common rules: {err}",

  // Skills tab & editor
  skillsRestartNotice: "Restart the CLI to apply skill changes",
  skillsRestartBtn: "↻ Restart to apply",
  skillsSearchPlaceholder: "Search skills...",
  skillsRefreshTitle: "Reload skill list",
  skillsAddBtn: "＋ Add",
  skillsAddTitle: "Create a new skill",
  skillsNoWorkspace: "Open a workspace folder to manage skills.",
  skillsNoMatch: "No skills match \"{query}\".",
  skillsEmptyHtml: "No skills found in <code>.agents/skills</code>. Click \"＋ Add\" to create one.",
  skillsOverrideBadge: "Overridden",
  skillsOverrideTitle: "A skill with the same name in .agents/skills takes priority",
  skillsUserDisabledBadge: "Excluded",
  skillsUserDisabledTitle: "Disabled in .agents/skills.json exclude list",
  skillsLegacyBadge: "Legacy",
  skillsLegacyTitle: "Located in legacy .gemini/skills (agy only auto-discovers .agents/skills)",
  skillsCannotEnableTitle: "Disabled globally; cannot enable from here",
  skillsDisableAction: "Disable",
  skillsEnableAction: "Enable",
  skillsNoDesc: "(No description)",
  skillsEditTitle: "Edit",
  skillsOpenTitle: "Open SKILL.md in editor",
  skillsDeleteTitle: "Delete",
  skillEditorBack: "← Back to list",
  skillEditorAddTitle: "Add new skill",
  skillEditorEditTitle: "Edit skill",
  skillEditorOpenFile: "↗ Open",
  skillEditorNameLabel: "Skill name (name)",
  skillEditorNamePlaceholder: "e.g. code-reviewer",
  skillEditorNameHintHtml: "Lowercase letters, numbers, hyphens, and underscores only. Saved to <code>.agents/skills/&lt;name&gt;/SKILL.md</code>.",
  skillEditorNameRequired: "Please enter a skill name.",
  skillEditorDescLabel: "Description (description)",
  skillEditorDescPlaceholder: "Briefly describe when Antigravity should use this skill",
  skillEditorDescRequired: "Please enter a description.",
  skillEditorBodyLabel: "Body (Markdown)",
  skillEditorBodyPlaceholder: "Write procedures, rules, and notes...",
  skillEditorDeleteBtn: "🗑 Delete",
  skillEditorCancelBtn: "Cancel",
  skillEditorSaveBtn: "Save",
  skillEditorCreateBtn: "Create",
  skillLoadError: "Failed to load skills.",
  skillSaveNoWorkspace: "Cannot save skill because no workspace is open.",
  skillDeleteNoWorkspace: "Cannot delete skill because no workspace is open.",
  skillToggleNoWorkspace: "Cannot update skill settings because no workspace is open.",

  // Manual
  manualTitle: "Manual & Usage Guide",
  manualTabOverview: "Layout & Buttons",
  manualTabFeatures: "Features",
  manualTabSafety: "Safety Rules",
  manualBodyHtml: `
        <div class="manual-section" data-manual-view="overview">
          <div class="manual-card">
            <h3>Main Tabs &amp; Top Bar</h3>
            <div class="manual-table">
              <div class="manual-row"><span class="manual-key"><code>Chat</code></span><span>Standard single-CLI conversation with automatic prompt checkpoints.</span></div>
              <div class="manual-row"><span class="manual-key"><code>Team AI</code></span><span>Automated multi-agent workspace (Analysis · Design → Plan → Parallel Dev → Review → Accept).</span></div>
              <div class="manual-row"><span class="manual-key"><code>⏱ Checkpoints</code></span><span>View saved prompt checkpoints to restore or redo file edits per turn.</span></div>
              <div class="manual-row"><span class="manual-key"><code>⏱</code></span><span>Session history (restore, rename, delete).</span></div>
              <div class="manual-row"><span class="manual-key"><code>＋</code></span><span>Start a new chat session.</span></div>
              <div class="manual-row"><span class="manual-key"><code>⚙</code></span><span>Settings (language, permission rules, common rules, workspace skills).</span></div>
              <div class="manual-row"><span class="manual-key"><code>？</code></span><span>Open this manual.</span></div>
              <div class="manual-row"><span class="manual-key"><code>↻</code></span><span>Restart menu (CLI, extension, or reload window).</span></div>
            </div>
          </div>
          <div class="manual-card">
            <h3>Status Bar</h3>
            <ul class="manual-list">
              <li><strong>Status chip</strong>: Shows live state (<code>AGY Idle</code> / <code>AGY Thinking...</code> / <code>AGY Generating...</code>). Hover for model and PID details.</li>
              <li><strong>Quota rings</strong>: Show remaining % from <code>agy usage</code>. Hover for tooltips; click to open detailed quota info.</li>
              <li><strong>Process list &amp; elapsed time</strong>: Toggle the subprocess monitor drawer and force-stop hung child processes if needed.</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>Composer &amp; Attachments</h3>
            <ul class="manual-list">
              <li>Press <code>Enter</code> to send (CJK IME confirmation Enter is guarded) and <code>Shift+Enter</code> for a newline.</li>
              <li>While streaming, <code>Enter</code> queues the next prompt in FIFO order.</li>
              <li>Use <code>↑</code> / <code>↓</code> on the first/last line to navigate prompt history.</li>
              <li>Use the bottom toolbar to switch <strong>Model</strong> (grouped by family), <strong>Language</strong> (<code>English</code> / <code>Tiếng Việt</code> / <code>日本語</code> / <code>Custom</code>), and <strong>Approval Mode</strong>.</li>
              <li>Attach files via <code>＋</code>, <code>Ctrl+V</code>, drag &amp; drop (hold <code>Shift</code> from Explorer), or right-click context menus.</li>
              <li>Type <code>@</code> to mention workspace files/folders and <code>/</code> for slash commands.</li>
            </ul>
          </div>
        </div>
        <div class="manual-section hidden" data-manual-view="features">
          <div class="manual-card">
            <h3>Chat &amp; Prompt Checkpoints</h3>
            <ul class="manual-list">
              <li>Each prompt automatically saves a checkpoint before editing files.</li>
              <li>Click <strong>Restore</strong> on a message or open <code>⏱ Checkpoints</code> to return files to before that prompt, or <strong>Redo</strong> to re-apply edits.</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>Team AI</h3>
            <ul class="manual-list">
              <li>Coordinates multi-step tasks (Analysis · Design → Design Review → Planner → Parallel Dev waves → Code Review → Acceptance) on a single working tree.</li>
              <li>Uses exclusive file leases, <code>PreToolUse</code> hook guards, a Resource Governor, and Stop All / Rollback controls.</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>Language, Permission Rules &amp; Common Rules (<code>⚙ Settings → General</code>)</h3>
            <ul class="manual-list">
              <li>Default language is <strong>English</strong>. Switching language immediately updates AI replies and the UI (<code>Custom</code> keeps UI in English).</li>
              <li>Configure 4 toggles: <strong>Workspace files</strong>, <strong>Outside workspace files</strong>, <strong>Do first, ask less</strong> (auto-pick best project option), and <strong>Database access</strong> (<code>Read-only</code> / <code>Allow Edit</code>).</li>
              <li>Custom rules and active toggles sync automatically to <code>~/.gemini/GEMINI.md</code>.</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>Workspace Skills (<code>⚙ Settings → Skills</code>)</h3>
            <ul class="manual-list">
              <li>Manage skills in <code>.agents/skills</code> and toggle exclusions in <code>.agents/skills.json</code>.</li>
              <li>Restart the CLI after making changes so the agent reloads the updated skill list.</li>
            </ul>
          </div>
        </div>
        <div class="manual-section hidden" data-manual-view="safety">
          <div class="manual-card manual-warn-card">
            <h3>Permission Rules &amp; Hook Guard</h3>
            <ul class="manual-list">
              <li>Rules are enforced both in prompts and via <code>PreToolUse</code> hook guards.</li>
              <li>Database access defaults to <strong>Read-only</strong>: non-mutating commands (<code>prisma generate</code>, <code>prisma validate</code>, <code>prisma format</code>, <code>SELECT</code>) are allowed, while <code>INSERT</code>/<code>UPDATE</code>/<code>DELETE</code>, DDL, and <code>migrate</code>/<code>push</code> are blocked unless switched to <strong>Allow Edit</strong>.</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>Chat &amp; Team AI Conflict Protection</h3>
            <ul class="manual-list">
              <li>While Team AI is running, if a Chat turn tries to modify a file currently locked by Team AI, the edit is blocked and the Chat turn is cancelled automatically to prevent conflicts.</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>Queue &amp; Process Safety</h3>
            <ul class="manual-list">
              <li>Errors and manual cancellations automatically pause queued prompts to prevent unintended execution.</li>
              <li>Safety limits and <strong>Stop All</strong> help prevent hung or orphaned CLI processes.</li>
            </ul>
          </div>
        </div>`,

  // Empty chat state
  emptyDescHtml: "Type smoothly with inline CJK IME support. Attach images, PDFs, or text files with <code>Ctrl+V</code>, <code>Shift+drop</code>, or <code>＋</code>, and mention files with <code>@</code>.",
  chipOverview: "Project overview",
  chipOverviewPrompt: "Please give a clear overview of the current project structure.",
  chipUsage: "Check quota (/usage)",
  chipHelp: "Commands (/help)",

  // Composer & pickers
  composerResizeTitle: "Drag vertically to resize input height (double-click to reset)",
  composerPlaceholder: "Type a message (IME safe) · @file · Ctrl+V paste · Enter to send",
  attachMenuTitle: "Attach files or context",
  attachPickFile: "📎 Choose files (image, PDF, text)...",
  attachActiveFile: "📄 Attach active file",
  attachSelection: "✂ Attach selection",
  modelPickerTitle: "Select AI model",
  modelMenuHeader: "AI Model",
  langPickerTitle: "Response & UI language",
  langPickerLabelTitle: "Language: {label}",
  langMenuHeader: "Language",
  modePickerTitle: "Select approval mode",
  modePickerLabelTitle: "Approval mode: {label} ({desc})",
  modeMenuHeader: "Approval Mode",
  modeDescDefault: "Asks for approval before edits and command execution.",
  modeDescAcceptEdits: "Auto-approves workspace file edits; asks before running commands.",
  modeDescAuto: "Auto-approves edits and safe commands; asks only for risky actions.",
  modeDescTurbo: "No-question mode (YOLO): auto-approves all tools, commands, and Team AI steps without pausing.",
  modeDescYolo: "Auto-approves all tools and commands without prompting.",
  modeDescPlan: "Prioritizes planning and research without modifying code before approval.",
  modeDescFallback: "Runs with this approval mode.",
  sendBtnTitle: "Send (Enter)",
  stopBtnTitle: "Stop generation",
  folderEmbedError: "Folders cannot be embedded directly. Mention them with @ or add via the Explorer right-click menu.",

  // Queue & permissions
  queueTitle: "Queued ({count})",
  queuePaused: "Paused",
  queueResumeBtn: "▶ Resume",
  queueClearBtn: "Clear all",
  queueCollapseTitle: "Collapse / expand queue",
  queueEditTitle: "Edit inline",
  queueDeleteTitle: "Remove from queue",
  queueSaveBtn: "Save",
  queueCancelBtn: "Cancel",
  queuePausedNotice: "Auto-run paused due to an error.",
  permissionMoreWaiting: "{count} more waiting",
  permissionTitleFallback: "Permission required",
  permissionOnceBtn: "Allow",

  // Process dock & status
  processDockLabel: "Chat and subprocess status",
  processDrawerTitle: "Process Monitor & Status",
  processRefreshTitle: "Refresh OS child process list",
  forceStopBtn: "Force Stop",
  forceStopBtnTitle: "Force-stop CLI and all subprocesses immediately",
  quickRestartBtn: "↻ Start CLI",
  quickRestartBtnTitle: "Start or restart Antigravity CLI",
  processCountLabel: "Processes: {count}",
  processCountSubLabel: "Child procs: {count}",
  processCountToolLabel: "Active tools: {count}",
  processToggleTitle: "Show child processes and runtime status",
  processToggleSubTitle: "Show active tools and child processes ({count})",
  elapsedTitle: "Elapsed time for current turn",
  elapsedUnit: "{sec}s",
  phaseChipStarting: "AGY Starting...",
  phaseChipWaiting: "AGY Waiting...",
  phaseChipThinking: "AGY Thinking...",
  phaseChipTool: "AGY Running tool...",
  phaseChipAnswering: "AGY Generating...",
  phaseChipCancelling: "AGY Stopping...",
  phaseChipError: "AGY Error",
  phaseChipStopped: "AGY Stopped",
  phaseChipIdle: "AGY Idle",
  phaseStarting: "Starting Antigravity CLI...",
  bootStep1: "Step 1/3: Launching CLI process...",
  bootStep2: "Step 2/3: Connecting ACP protocol...",
  bootStep3: "Step 3/3: Initializing session & models...",
  bootCardTitle: "Connecting Antigravity CLI...",
  bootCardErrorTitle: "CLI connection unavailable",
  bootCardTeamHint: "You can still use the Team AI tab while waiting.",
  bootRetryBtn: "Restart CLI",
  bootSwitchTeamBtn: "Open Team AI",
  bootDisabledTooltip: "Waiting for CLI to finish loading...",
  bootComposerPlaceholder: "CLI is starting... You can draft here; press Enter to auto-send when ready",
  bootPendingSendLabel: "Queued to send as soon as CLI is ready",
  bootCancelPendingBtn: "Cancel",
  teamLeadModelTag: "Lead",
  teamWorkerModelTag: "Worker",
  teamLeadModelHeader: "Lead CLI Model (Plan / Review / Accept)",
  teamWorkerModelHeader: "Worker CLI Model (BA / Dev / Fix)",
  teamLeadModelTitle: "Lead CLI model",
  teamWorkerModelTitle: "Worker CLI model",
  phaseWaiting: "Waiting for response...",
  phaseThinking: "Thinking...",
  phaseTool: "Running tool...",
  phaseToolDetail: "Running tool: {detail}",
  phaseAnswering: "Generating response...",
  phaseCancelling: "Stopping... (click again to force stop)",
  phaseError: "Antigravity CLI encountered an error",
  phaseErrorDetail: "CLI error: {detail}",
  phaseStopped: "Antigravity CLI is stopped",
  phaseIdle: "Idle",
  procStatusRunning: "Running",
  procStatusStarting: "Starting",
  procStatusError: "Error",
  procStatusStopped: "Stopped",
  procMainName: "agy acp (main ACP)",
  procMainMeta: "Uptime: {uptime} · State: {state}",
  procMainEmpty: "Main CLI process is stopped.",
  procActiveToolsTitle: "Active tools ({count})",
  procToolRunning: "Running",
  procToolWaiting: "Waiting",
  procDescendantsTitle: "OS child processes ({count})",
  procRoleTool: "Tool",
  procRoleMcp: "MCP",
  procRoleOther: "Other",
  procProtectedBtn: "Protected",
  procProtectedTitle: "Shared MCP server cannot be killed individually",
  procKillBtn: "Force kill",
  procKillingBtn: "Stopping...",
  procKillTitle: "Force-kill PID {pid} and its child tree",
  procDescendantsEmpty: "No active OS child processes.",
  procParentTitle: "Parent process",

  // Chat messages / notices
  thoughtTruncated: "...(earlier thought log truncated to save memory)\n",
  thoughtTitle: "Thought process",
  toolsSummary: "Tools used ({count})",
  copyBtn: "Copy",
  copiedBtn: "Copied",
  errorBannerPrefix: "Error:",
  defaultNewChatTitle: "New chat",
  restoredSessionTitle: "Restored session",
  noWorkspaceLabel: "No workspace",
  diffTruncated: "...(output truncated due to length)",

  // Confirm dialog
  confirmDeleteTitle: "Delete skill?",
  confirmDeleteBodyHtml: "Permanently delete skill <strong>{name}</strong> (<code>{folder}/{dirName}</code>)?<br />Helper files inside the folder will also be deleted. This cannot be undone.",
  confirmCancelBtn: "Cancel",
  confirmDeleteBtn: "Delete",
  lightboxAlt: "Image preview",
} as const;

export type UiMessageKey = keyof typeof EN;

const VI: Record<UiMessageKey, string> = {
  appTitle: "Antigravity CLI Chat Bridge",
  harnessBtn: "Harness",
  harnessBtnTitle: "Điều phối tự động Orchestrator Harness (A→Z)",
  btnHistoryTitle: "Lịch sử phiên",
  btnNewChatTitle: "Cuộc trò chuyện mới",
  btnSettingsTitle: "Cài đặt (ngôn ngữ, quyền & kỹ năng)",
  btnManualTitle: "Hướng dẫn sử dụng",
  btnRestartTitle: "Menu khởi động lại / tải lại",
  restartCliItem: "Khởi động lại Antigravity CLI",
  teamRefreshRunsItem: "Làm mới trạng thái Team AI",
  restartExtItem: "Khởi động lại extension",
  reloadWindowItem: "Tải lại Antigravity / VS Code",
  reloadWindowTitle: "Developer: Reload Window",

  dropTitle: "Thả tệp vào đây để đính kèm",
  dropSub: "Tệp được nhúng trực tiếp; thư mục chèn đường dẫn đầy đủ (giữ Shift khi kéo từ Explorer)",

  trustRegionLabel: "Thiết lập tin cậy thư mục",
  trustTitle: "Thư mục này chưa được tin cậy",
  trustDesc: "Để đảm bảo an toàn, tự động duyệt, cài đặt cục bộ và MCP server đang bị giới hạn. Chọn phạm vi tin cậy (CLI sẽ tự khởi động lại sau khi lưu).",
  trustVscodeNote: "※ Cần xác nhận tin cậy workspace ở phía trình soạn thảo.",
  trustFolderBtn: "Tin cậy thư mục này",
  trustParentBtn: "Tin cậy thư mục cha",
  trustParentBtnTitle: "Tin cậy thư mục cha \"{path}\" và các thư mục con",
  trustDismissBtn: "Không tin cậy",
  trustNoParentError: "Không thể xác định thư mục cha. Vui lòng chỉ tin cậy thư mục này.",
  trustSavedNotice: "Đã lưu thiết lập tin cậy thư mục. Hãy khởi động lại Antigravity CLI sau khi lượt hiện tại hoàn tất.",

  historyTitle: "Lịch sử chat",
  historyEmpty: "Chưa có cuộc trò chuyện nào được lưu.",
  historyNoMatches: "Không tìm thấy kết quả phù hợp.",
  historySearchPlaceholder: "Tìm theo nội dung chat...",
  teamHistorySearchPlaceholder: "Tìm theo nội dung yêu cầu...",
  historyDateFilterTitle: "Lọc theo ngày",
  historyClearFilterTitle: "Xóa bộ lọc",
  historyViewBtn: "Xem",
  historyBackBtn: "Quay lại",
  historyBackTitle: "Quay lại lịch sử",
  historyRenameTitle: "Đổi tên cuộc trò chuyện",
  historyDeleteTitle: "Xóa khỏi lịch sử",
  historyEmptyHint: "Nhập tin nhắn bên dưới hoặc bấm + để bắt đầu cuộc trò chuyện mới.",
  closeTitle: "Đóng",

  quotaTitle: "Quota & mức sử dụng",
  quotaRefreshBtn: "↻ Làm mới",
  quotaRefreshTitle: "Cập nhật thông tin /usage",
  quotaCtxTitle: "Mức dùng context (phiên hiện tại)",
  quotaCtxTooltip: "Mức dùng context: {pct}%",
  quotaDailyTooltip: "Mức dùng hôm nay: {pct}%",
  quotaUsedLabel: "Đã dùng:",
  quotaFreeLabel: "Còn trống:",
  quotaLimitLabel: "Giới hạn:",
  quotaDailyTitle: "Sử dụng hôm nay ({date})",
  quotaMeasuring: "Đang đo",
  quotaRequestsLabel: "Lượt gọi:",
  quotaRequestsUnit: " lần",
  quotaRemainingEst: "Còn lại ước tính:",
  quotaTierCap: "Giới hạn gói:",
  quotaPlanLimit: "Hạn mức gói:",
  quotaDailyTokens: "Token hôm nay:",
  quotaAgyCardTitle: "Hạn mức Antigravity (agy)",
  quotaWeeklyLabel: "Tuần",
  quotaWeeklyShort: "1 tuần",
  quotaPendingRefresh: "Đang chờ làm mới",
  quotaTierLabel: "Gói",
  quotaGemAria: "Hạn mức Gemini",
  quotaClaAria: "Hạn mức Claude",
  workspaceModeAria: "Chế độ làm việc",
  extVersionTitle: "Phiên bản tiện ích",
  quotaByModelTitle: "Tỷ lệ token theo model (phiên hiện tại)",
  quotaDetailsTitle: "Chi tiết phiên & tài khoản",
  quotaInputOutput: "Đầu vào / Đầu ra",
  quotaCacheThought: "Cache / Suy luận",
  quotaAccount: "Tài khoản",
  quotaAuthProject: "Xác thực / Dự án",
  quotaCliVersion: "Phiên bản CLI",
  quotaOpenTerminalBtn: "Mở agy usage trong terminal",
  quotaNoData: "Chưa có dữ liệu sử dụng. Hãy gửi tin nhắn hoặc nhấn Làm mới.",

  harnessTitle: "Team AI",
  backToChat: "← Quay lại chat",
  backToChatTitle: "Quay về màn hình chat",
  harnessStopAll: "■ Dừng tất cả",
  harnessStopAllTitle: "Dừng toàn bộ team AI ngay lập tức",
  harnessBootstrapSkills: "↻ Kỹ năng",
  harnessBootstrapSkillsTitle: "Tự nhận diện công nghệ của dự án và tạo/cập nhật .agents/skills/stack-*",
  harnessRefreshTitle: "Làm mới trạng thái",
  harnessPlaceholder: "Mô tả việc cần làm để team AI tự phối hợp (Phân tích → Chia việc → Code → Review → Chốt)...",
  harnessHint: "Các nhân sự AI làm song song an toàn nhờ khóa file riêng và bộ chặn an toàn",
  harnessStartRun: "▶ Giao việc",
  harnessNoActiveRun: "Team đang rảnh. Nhập yêu cầu ở ô chat bên dưới để giao việc.",
  harnessStoppedTitle: "Đã dừng: {count} file đã thay đổi",
  harnessKeepBtn: "Giữ lại",
  harnessRollbackBtn: "Khôi phục",
  harnessResumeBtn: "▶ Làm tiếp",
  harnessStackTitle: "Công nghệ dự án & skill",
  harnessEmptyPromptHint: "Bạn hãy nhập yêu cầu trước nhé.",
  composerModeChat: "Chat",
  composerModeHarness: "Team AI",
  composerModeHarnessPlaceholder: "Giao việc cho Team AI (Phân tích → Chia việc → Code song song → Review → Nghiệm thu)...",
  harnessActivityLogTitle: "Hoạt động trực tiếp ({count})",
  harnessActiveNow: "Đang làm",
  harnessNoActivityYet: "Đang chờ nhân sự đầu tiên phản hồi...",
  harnessRecentRunsTitle: "Các đợt làm việc gần đây",
  harnessSkillsRefreshBtn: "↻ Skill",
  harnessStepSpec: "Phân tích",
  harnessStepPlan: "Chia việc",
  harnessStepExec: "Thực hiện",
  harnessStepAccept: "Nghiệm thu",
  harnessCoordLabel: "Tech Lead",
  harnessCoordIdle: "Chưa có việc mới, sẵn sàng nhận yêu cầu.",
  harnessCoordWaitingUser: "Đang tạm dừng, chờ bạn duyệt.",
  harnessCoordStopped: "Đã dừng.",
  harnessCoordDone: "Đã hoàn thành tất cả.",
  harnessCoordFailed: "Tạm dừng do gặp lỗi.",
  harnessCoordWorking: "Đang điều phối: {detail}",
  harnessRoleSpecWriter: "Phân tích · Thiết kế",
  harnessRoleSpecReviewer: "Phản biện thiết kế",
  harnessRolePlanner: "Lên kế hoạch",
  harnessRoleWorker: "Dev · Lập trình",
  harnessRoleTester: "QA · Kiểm thử",
  harnessRoleCodeReviewer: "Review code",
  harnessRoleAcceptor: "Chốt nghiệm thu",
  harnessStatusPending: "Đang chờ",
  harnessStatusRunning: "Đang làm",
  harnessStatusDone: "Xong",
  harnessStatusFailed: "Gặp lỗi",
  harnessStatusStopped: "Đã dừng",
  harnessStatusNeedsCoord: "Chờ bạn duyệt",
  harnessWaitsFor: "Chờ: {deps}",
  harnessParallelBadge: "Song song",
  harnessViewLogBtn: "Nhật ký",
  harnessStopWorkerBtn: "Dừng",
  harnessTreeTitle: "Sơ đồ nhân sự",
  harnessMilestonesTitle: "Báo cáo tiến độ ({count})",
  harnessArtifactsTitle: "Hồ sơ công việc",
  harnessRawToolsTitle: "Thao tác ({count})",
  harnessViewFlow: "Sơ đồ luồng",
  harnessViewReport: "Báo cáo",
  harnessViewConsole: "Console",
  harnessLegendDirective: "↓ Giao chỉ thị",
  harnessLegendResult: "↑ Trả kết quả",
  harnessLegendError: "✕ Lỗi / Gián đoạn",
  harnessLegendPending: "○ Chờ phụ thuộc",
  harnessInspDirective: "← Chỉ thị từ Tech Lead",
  harnessInspResult: "→ Kết quả gửi về",
  harnessOpenConsoleBtn: "Xem trong Console",
  harnessAllFilter: "Tất cả",
  harnessNoConsoleLogs: "Chưa có log cho bộ lọc này.",
  harnessNoToolsYet: "Chưa có thao tác nào được thực thi.",
  tabChat: "Chat",
  tabTeamAi: "Team AI",
  checkpointsBtn: "Mốc ({count})",
  checkpointsTitle: "Mốc khôi phục theo prompt",
  checkpointsEmpty: "Chưa có mốc khôi phục nào.",
  revertBtn: "↺ Khôi phục",
  revertConfirmTitle: "Khôi phục workspace về trước yêu cầu này",
  revertFilesAndPromptBtn: "Khôi phục file & sửa lại yêu cầu",
  revertFilesOnlyBtn: "Chỉ khôi phục file",
  redoBtn: "↪ Áp dụng lại",
  chatTeamConflictNotice: "Đã hủy sửa bên Chat: file '{path}' đang bị khóa bởi Team AI ({taskId}).",
  traceToggleLabel: "Đã xử lý ({sec}s) · {count} thao tác",
  statusChatCliLabel: "Chat CLI (riêng)",
  statusTeamCliLabel: "Pool CLI Team AI",

  settingsTitle: "Cài đặt",
  settingsTabGeneral: "Chung",
  settingsTabSkills: "Kỹ năng",
  geminiMdUnsyncedTitle: "Quy tắc chung có thay đổi chưa đồng bộ",
  replyLangLabel: "Ngôn ngữ (AI trả lời & giao diện)",
  langOptEn: "English (mặc định)",
  langOptVi: "Tiếng Việt",
  langOptJa: "日本語",
  langOptCustom: "Tùy chỉnh",
  langLabelEn: "English",
  langLabelVi: "Tiếng Việt",
  langLabelJa: "日本語",
  langLabelCustom: "Tùy chỉnh",
  langDescEn: "AI trả lời bằng tiếng Anh và giao diện tiếng Anh.",
  langDescVi: "AI trả lời bằng tiếng Việt và giao diện tiếng Việt.",
  langDescJa: "AI trả lời bằng tiếng Nhật và giao diện tiếng Nhật.",
  langDescCustom: "Dùng chỉ thị tùy chỉnh (giao diện giữ tiếng Anh).",
  replyLangHint: "Thay đổi áp dụng ngay cho giao diện, tin nhắn tiếp theo và quy tắc chung (trừ slash command).",
  customLangLabel: "Chỉ thị ngôn ngữ / phong cách tùy chỉnh",
  customLangPlaceholder: "VD: Trả lời ngắn gọn bằng tiếng Hàn / Tiếng Việt trang trọng",
  customLangSaveBtn: "Lưu",
  customLangHint: "Nếu để trống, sẽ không thêm chỉ thị ngôn ngữ.",
  langConflictBanner: "⚠ Quy tắc chung có chỉ thị ngôn ngữ khác: \"{conflict}\" (ngôn ngữ bạn chọn sẽ được ưu tiên, nhưng nên dọn lại nếu cần).",

  commonRulesTitle: "Quy tắc chung",
  unsyncedBadge: "Chưa đồng bộ",
  refreshTitle: "Tải lại",
  lockedRulesLabel: "🔒 Quy tắc cố định (không thể xóa/sửa)",
  lockedRulesHint: "Quy tắc ngôn ngữ và các quyền thao tác tự cập nhật theo công tắc bên trên.",
  permSectionTitle: "Quyền thao tác (Rules)",
  permReadAlwaysLabel: "Đọc file / thư mục (READ): Luôn cho phép",
  permWorkspaceLabel: "Thao tác file trong workspace",
  permOutsideLabel: "Thao tác file ngoài workspace",
  permTurboScopeNotice: "Chế độ Turbo đang tự mở cả trong & ngoài workspace, nhưng vẫn tuân thủ tùy chọn độc lập EDIT và DELETE.",
  permFileEditLabel: "Cho phép Tạo / Sửa file (EDIT)",
  permFileDeleteLabel: "Cho phép Xóa / Di chuyển file (DELETE)",
  permDoFirstLabel: "Chủ động làm trước, ít hỏi",
  permDbLabel: "Quyền Database (SQL & ORM)",
  permDbReadonly: "Chỉ đọc",
  permDbReadwrite: "Cho phép sửa",
  permDbHint: "Áp dụng cho raw SQL và ORM (Prisma, Drizzle...). Các lệnh như prisma generate vẫn tính là read-only.",
  permDetailsBtn: "Chi tiết",
  permAllowOnceBtn: "Cho phép & tiếp tục",
  permAbortBtn: "Dừng",
  customRulesLabel: "Quy tắc tùy chỉnh bổ sung (tự do chỉnh sửa)",
  customRulesPlaceholder: "VD: *** Trả lời ngắn gọn theo gạch đầu dòng.",
  savedRestartNotice: "Đã lưu (khởi động lại CLI để áp dụng cho phiên hiện tại)",
  restartBtn: "↻ Khởi động lại",
  restartingBtn: "Đang khởi động lại...",
  saveBtn: "Lưu",
  saveSyncBtn: "Lưu (đồng bộ)",
  savingBtn: "Đang lưu...",
  settingsNoteHtml: "Chỉnh sửa và bật/tắt kỹ năng chỉ áp dụng cho <code>.agents/skills</code> và <code>.agents/skills.json</code> của workspace hiện tại.",
  geminiMdSyncError: "Không thể đồng bộ quy tắc chung: {err}",
  geminiMdSaveError: "Không thể lưu quy tắc chung: {err}",

  skillsRestartNotice: "Cần khởi động lại CLI để áp dụng thay đổi kỹ năng",
  skillsRestartBtn: "↻ Khởi động lại để áp dụng",
  skillsSearchPlaceholder: "Tìm kỹ năng...",
  skillsRefreshTitle: "Tải lại danh sách kỹ năng",
  skillsAddBtn: "＋ Thêm",
  skillsAddTitle: "Thêm kỹ năng mới",
  skillsNoWorkspace: "Hãy mở một workspace để quản lý kỹ năng.",
  skillsNoMatch: "Không có kỹ năng nào khớp với \"{query}\".",
  skillsEmptyHtml: "Chưa có kỹ năng nào trong <code>.agents/skills</code>. Nhấn \"＋ Thêm\" để tạo mới.",
  skillsOverrideBadge: "Đã ghi đè",
  skillsOverrideTitle: "Kỹ năng trùng tên trong .agents/skills được ưu tiên",
  skillsUserDisabledBadge: "Đang loại trừ",
  skillsUserDisabledTitle: "Đang bị tắt trong mục exclude của .agents/skills.json",
  skillsLegacyBadge: "Cũ",
  skillsLegacyTitle: "Nằm ở .gemini/skills cũ (agy chỉ tự đọc .agents/skills)",
  skillsCannotEnableTitle: "Đang bị tắt ở cấu hình chung, không thể bật tại đây",
  skillsDisableAction: "Tắt",
  skillsEnableAction: "Bật",
  skillsNoDesc: "(Chưa có mô tả)",
  skillsEditTitle: "Sửa",
  skillsOpenTitle: "Mở SKILL.md trong trình soạn thảo",
  skillsDeleteTitle: "Xóa",
  skillEditorBack: "← Quay lại danh sách",
  skillEditorAddTitle: "Thêm kỹ năng mới",
  skillEditorEditTitle: "Chỉnh sửa kỹ năng",
  skillEditorOpenFile: "↗ Mở",
  skillEditorNameLabel: "Tên kỹ năng (name)",
  skillEditorNamePlaceholder: "VD: code-reviewer",
  skillEditorNameHintHtml: "Chỉ gồm chữ thường, số, dấu gạch ngang và gạch dưới. Lưu tại <code>.agents/skills/&lt;name&gt;/SKILL.md</code>.",
  skillEditorNameRequired: "Vui lòng nhập tên kỹ năng.",
  skillEditorDescLabel: "Mô tả (description)",
  skillEditorDescPlaceholder: "Mô tả ngắn gọn khi nào AI nên dùng kỹ năng này",
  skillEditorDescRequired: "Vui lòng nhập mô tả (description).",
  skillEditorBodyLabel: "Nội dung (Markdown)",
  skillEditorBodyPlaceholder: "Nhập quy trình, quy tắc và lưu ý...",
  skillEditorDeleteBtn: "🗑 Xóa",
  skillEditorCancelBtn: "Hủy",
  skillEditorSaveBtn: "Lưu",
  skillEditorCreateBtn: "Tạo mới",
  skillLoadError: "Không thể tải danh sách kỹ năng.",
  skillSaveNoWorkspace: "Chưa mở workspace nên không thể lưu kỹ năng.",
  skillDeleteNoWorkspace: "Chưa mở workspace nên không thể xóa kỹ năng.",
  skillToggleNoWorkspace: "Chưa mở workspace nên không thể đổi cài đặt kỹ năng.",

  manualTitle: "Hướng dẫn sử dụng",
  manualTabOverview: "Bố cục & Nút",
  manualTabFeatures: "Tính năng chính",
  manualTabSafety: "Quy tắc an toàn",
  manualBodyHtml: `
        <div class="manual-section" data-manual-view="overview">
          <div class="manual-card">
            <h3>Hai tab chính &amp; Thanh công cụ</h3>
            <div class="manual-table">
              <div class="manual-row"><span class="manual-key"><code>Chat</code></span><span>Trò chuyện trực tiếp với 1 CLI riêng, tự lưu mốc khôi phục trước khi sửa file.</span></div>
              <div class="manual-row"><span class="manual-key"><code>Team AI</code></span><span>Team AI tự động chia việc (Phân tích · Thiết kế → Lên kế hoạch → Dev song song → Review → Nghiệm thu).</span></div>
              <div class="manual-row"><span class="manual-key"><code>⏱ Mốc (N)</code></span><span>Mở danh sách mốc đã lưu để Khôi phục hoặc Áp dụng lại thay đổi theo từng lượt.</span></div>
              <div class="manual-row"><span class="manual-key"><code>⏱</code></span><span>Lịch sử phiên (khôi phục, đổi tên, xóa).</span></div>
              <div class="manual-row"><span class="manual-key"><code>＋</code></span><span>Bắt đầu phiên chat mới.</span></div>
              <div class="manual-row"><span class="manual-key"><code>⚙</code></span><span>Cài đặt (ngôn ngữ, quyền thao tác, quy tắc chung, kỹ năng workspace).</span></div>
              <div class="manual-row"><span class="manual-key"><code>？</code></span><span>Mở hướng dẫn này.</span></div>
              <div class="manual-row"><span class="manual-key"><code>↻</code></span><span>Menu khởi động lại (CLI, extension hoặc tải lại cửa sổ).</span></div>
            </div>
          </div>
          <div class="manual-card">
            <h3>Thanh trạng thái</h3>
            <ul class="manual-list">
              <li><strong>Trạng thái</strong>: Hiển thị trực tiếp (<code>AGY Chờ</code> / <code>AGY Đang suy nghĩ...</code> / <code>AGY Đang tạo câu trả lời...</code>). Rê chuột để xem model và PID.</li>
              <li><strong>Vòng tròn quota</strong>: Hiển thị % còn lại từ <code>agy usage</code>. Rê chuột để xem tooltip; nhấn để mở chi tiết quota.</li>
              <li><strong>Tiến trình &amp; thời gian</strong>: Mở danh sách tiến trình con và buộc dừng nếu bị treo.</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>Nhập liệu &amp; Đính kèm</h3>
            <ul class="manual-list">
              <li>Nhấn <code>Enter</code> để gửi (chống gửi nhầm khi gõ IME), <code>Shift+Enter</code> để xuống dòng.</li>
              <li>Khi đang trả lời, nhấn <code>Enter</code> để đưa tin nhắn vào hàng đợi FIFO.</li>
              <li>Dùng <code>↑</code> / <code>↓</code> ở dòng đầu/cuối để xem lại lịch sử nhập.</li>
              <li>Chọn <strong>Model</strong> (gom nhóm theo dòng), <strong>Ngôn ngữ</strong> (<code>English</code> / <code>Tiếng Việt</code> / <code>日本語</code> / <code>Tùy chỉnh</code>) và <strong>Chế độ duyệt</strong> ở thanh dưới.</li>
              <li>Đính kèm tệp qua <code>＋</code>, <code>Ctrl+V</code>, kéo thả (giữ <code>Shift</code> từ Explorer) hoặc menu chuột phải.</li>
              <li>Gõ <code>@</code> để chọn tệp/thư mục và <code>/</code> để dùng slash command.</li>
            </ul>
          </div>
        </div>
        <div class="manual-section hidden" data-manual-view="features">
          <div class="manual-card">
            <h3>Chat &amp; Mốc khôi phục</h3>
            <ul class="manual-list">
              <li>Mỗi yêu cầu gửi đi sẽ tự lưu một mốc trước khi AI sửa file.</li>
              <li>Nhấn <strong>Khôi phục</strong> trên tin nhắn hoặc mở <code>⏱ Mốc (N)</code> để đưa file về trước thời điểm đó, hoặc <strong>Áp dụng lại</strong> khi cần.</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>Team AI</h3>
            <ul class="manual-list">
              <li>Tự động điều phối tác vụ dài (Phân tích · Thiết kế → Phản biện thiết kế → Lên kế hoạch → Dev song song → Review code → Nghiệm thu) trên cùng một working tree.</li>
              <li>Dùng khóa file độc quyền (lease), <code>PreToolUse</code> hook guard, Resource Governor và nút Dừng tất cả / Khôi phục.</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>Ngôn ngữ, Quyền thao tác &amp; Quy tắc chung (<code>⚙ Cài đặt → Chung</code>)</h3>
            <ul class="manual-list">
              <li>Ngôn ngữ mặc định là <strong>English</strong>. Đổi ngôn ngữ sẽ cập nhật ngay cả phản hồi AI lẫn giao diện (<code>Tùy chỉnh</code> giữ giao diện tiếng Anh).</li>
              <li>4 công tắc quyền: <strong>File trong workspace</strong>, <strong>File ngoài workspace</strong>, <strong>Chủ động làm trước, ít hỏi</strong> (tự chọn phương án tốt nhất), và <strong>Quyền Database</strong> (<code>Chỉ đọc</code> / <code>Cho phép sửa</code>).</li>
              <li>Quy tắc riêng và trạng thái công tắc được đồng bộ tự động vào <code>~/.gemini/GEMINI.md</code>.</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>Kỹ năng Workspace (<code>⚙ Cài đặt → Kỹ năng</code>)</h3>
            <ul class="manual-list">
              <li>Quản lý kỹ năng trong <code>.agents/skills</code> và bật/tắt bằng <code>exclude</code> trong <code>.agents/skills.json</code>.</li>
              <li>Khởi động lại CLI sau khi thay đổi để agent nạp danh sách kỹ năng mới.</li>
            </ul>
          </div>
        </div>
        <div class="manual-section hidden" data-manual-view="safety">
          <div class="manual-card manual-warn-card">
            <h3>Quyền thao tác &amp; Hook Guard</h3>
            <ul class="manual-list">
              <li>Các quy tắc được thực thi đồng thời qua prompt và <code>PreToolUse</code> hook guard.</li>
              <li>Quyền Database mặc định là <strong>Chỉ đọc</strong>: các lệnh không sửa dữ liệu (<code>prisma generate</code>, <code>prisma validate</code>, <code>prisma format</code>, <code>SELECT</code>) vẫn được phép; <code>INSERT</code>/<code>UPDATE</code>/<code>DELETE</code>, đổi schema, <code>migrate</code>/<code>push</code> bị chặn cho đến khi bật <strong>Cho phép sửa</strong>.</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>Chống xung đột giữa Chat và Team AI</h3>
            <ul class="manual-list">
              <li>Khi Team AI đang chạy, nếu tab Chat cố sửa file đang bị Team AI khóa, thao tác sẽ bị chặn và lượt Chat tự hủy để tránh xung đột.</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>An toàn hàng đợi &amp; tiến trình</h3>
            <ul class="manual-list">
              <li>Khi có lỗi hoặc hủy thủ công, hàng đợi sẽ tự tạm dừng để tránh chạy ngoài ý muốn.</li>
              <li>Giới hạn thời gian/token và nút <strong>Dừng tất cả</strong> giúp ngăn tiến trình CLI treo hoặc mồ côi.</li>
            </ul>
          </div>
        </div>`,

  emptyDescHtml: "Gõ trực tiếp ổn định với bộ gõ CJK/IME. Đính kèm ảnh, PDF hoặc tệp văn bản bằng <code>Ctrl+V</code>, <code>Shift+kéo thả</code> hoặc nút <code>＋</code>, và gọi tệp bằng <code>@</code>.",
  chipOverview: "Tổng quan dự án",
  chipOverviewPrompt: "Hãy giải thích ngắn gọn và rõ ràng cấu trúc dự án hiện tại.",
  chipUsage: "Xem quota (/usage)",
  chipHelp: "Danh sách lệnh (/help)",

  composerResizeTitle: "Kéo lên/xuống để chỉnh độ cao ô nhập (nhấp đúp để đặt lại)",
  composerPlaceholder: "Nhập tin nhắn (hỗ trợ IME) · @tệp · Ctrl+V dán · Enter gửi",
  attachMenuTitle: "Đính kèm tệp hoặc ngữ cảnh",
  attachPickFile: "📎 Chọn tệp (ảnh, PDF, văn bản)...",
  attachActiveFile: "📄 Đính kèm tệp đang mở",
  attachSelection: "✂ Đính kèm vùng đang chọn",
  modelPickerTitle: "Chọn model AI",
  modelMenuHeader: "Model AI",
  langPickerTitle: "Ngôn ngữ trả lời & giao diện",
  langPickerLabelTitle: "Ngôn ngữ: {label}",
  langMenuHeader: "Ngôn ngữ",
  modePickerTitle: "Chọn chế độ duyệt",
  modePickerLabelTitle: "Chế độ duyệt: {label} ({desc})",
  modeMenuHeader: "Chế độ duyệt",
  modeDescDefault: "Hỏi xác nhận trước khi sửa tệp và chạy lệnh.",
  modeDescAcceptEdits: "Tự duyệt sửa tệp trong workspace; hỏi khi chạy lệnh.",
  modeDescAuto: "Tự duyệt sửa tệp và lệnh an toàn; chỉ hỏi với thao tác rủi ro.",
  modeDescTurbo: "Chế độ không hỏi (Turbo / YOLO): tự động duyệt mọi công cụ, lệnh và bước của Team AI, không dừng lại hỏi.",
  modeDescYolo: "Tự duyệt mọi công cụ và lệnh không cần hỏi.",
  modeDescPlan: "Ưu tiên lập kế hoạch và khảo sát, không sửa code trước khi được duyệt.",
  modeDescFallback: "Chạy theo chế độ duyệt này.",
  sendBtnTitle: "Gửi (Enter)",
  stopBtnTitle: "Dừng tạo phản hồi",
  folderEmbedError: "Không thể nhúng trực tiếp thư mục. Hãy dùng @ hoặc menu chuột phải trong Explorer để thêm đường dẫn.",

  queueTitle: "Đang chờ ({count})",
  queuePaused: "Tạm dừng",
  queueResumeBtn: "▶ Tiếp tục",
  queueClearBtn: "Xóa tất cả",
  queueCollapseTitle: "Thu gọn / mở rộng hàng đợi",
  queueEditTitle: "Sửa trực tiếp",
  queueDeleteTitle: "Xóa khỏi hàng đợi",
  queueSaveBtn: "Lưu",
  queueCancelBtn: "Hủy",
  queuePausedNotice: "Đã tạm dừng tự động chạy hàng đợi do có lỗi.",
  permissionMoreWaiting: "Còn {count} yêu cầu đang chờ",
  permissionTitleFallback: "Cần xác nhận quyền",
  permissionOnceBtn: "Cho phép",

  processDockLabel: "Trạng thái chat và tiến trình con",
  processDrawerTitle: "Giám sát tiến trình & trạng thái",
  processRefreshTitle: "Làm mới danh sách tiến trình con OS",
  forceStopBtn: "Buộc dừng",
  forceStopBtnTitle: "Buộc dừng ngay CLI và toàn bộ tiến trình con",
  quickRestartBtn: "↻ Khởi động CLI",
  quickRestartBtnTitle: "Khởi động / khởi động lại Antigravity CLI",
  processCountLabel: "Tiến trình: {count}",
  processCountSubLabel: "Tiến trình con: {count}",
  processCountToolLabel: "Công cụ đang chạy: {count}",
  processToggleTitle: "Xem tiến trình con và trạng thái chạy",
  processToggleSubTitle: "Xem công cụ & tiến trình con ({count})",
  elapsedTitle: "Thời gian đã chạy của lượt hiện tại",
  elapsedUnit: "{sec}s",
  phaseChipStarting: "AGY Đang khởi động...",
  phaseChipWaiting: "AGY Đang chờ...",
  phaseChipThinking: "AGY Đang suy nghĩ...",
  phaseChipTool: "AGY Đang chạy công cụ...",
  phaseChipAnswering: "AGY Đang trả lời...",
  phaseChipCancelling: "AGY Đang dừng...",
  phaseChipError: "AGY Lỗi",
  phaseChipStopped: "AGY Đã dừng",
  phaseChipIdle: "AGY Sẵn sàng",
  phaseStarting: "Đang khởi động Antigravity CLI...",
  bootStep1: "Bước 1/3: Đang khởi chạy tiến trình CLI...",
  bootStep2: "Bước 2/3: Đang kết nối giao thức ACP...",
  bootStep3: "Bước 3/3: Đang tạo phiên & nạp danh sách model...",
  bootCardTitle: "Đang kết nối Antigravity CLI...",
  bootCardErrorTitle: "Chưa kết nối được CLI",
  bootCardTeamHint: "Bạn vẫn có thể chuyển sang tab Team AI trong lúc chờ.",
  bootRetryBtn: "Khởi động lại CLI",
  bootSwitchTeamBtn: "Mở Team AI",
  bootDisabledTooltip: "Đang chờ CLI khởi động xong...",
  bootComposerPlaceholder: "Đang khởi động CLI... Bạn có thể soạn trước, nhấn Enter để tự gửi khi sẵn sàng",
  bootPendingSendLabel: "Sẽ tự gửi ngay khi CLI sẵn sàng",
  bootCancelPendingBtn: "Hủy",
  teamLeadModelTag: "Điều phối",
  teamWorkerModelTag: "Thực thi",
  teamLeadModelHeader: "Model CLI Điều phối (Lập kế hoạch / Review / Nghiệm thu)",
  teamWorkerModelHeader: "Model CLI Thực thi (Phân tích / Dev / Sửa lỗi)",
  teamLeadModelTitle: "Model cho CLI Điều phối",
  teamWorkerModelTitle: "Model cho CLI Thực thi",
  phaseWaiting: "Đang chờ phản hồi...",
  phaseThinking: "Đang suy nghĩ...",
  phaseTool: "Đang chạy công cụ...",
  phaseToolDetail: "Đang chạy công cụ: {detail}",
  phaseAnswering: "Đang tạo câu trả lời...",
  phaseCancelling: "Đang dừng... (nhấn lại để buộc dừng)",
  phaseError: "Antigravity CLI gặp lỗi",
  phaseErrorDetail: "Lỗi CLI: {detail}",
  phaseStopped: "Antigravity CLI đã dừng",
  phaseIdle: "Sẵn sàng",
  procStatusRunning: "Đang chạy",
  procStatusStarting: "Đang khởi động",
  procStatusError: "Lỗi",
  procStatusStopped: "Đã dừng",
  procMainName: "agy acp (ACP chính)",
  procMainMeta: "Thời gian chạy: {uptime} · Trạng thái: {state}",
  procMainEmpty: "Tiến trình CLI chính đang dừng.",
  procActiveToolsTitle: "Công cụ đang chạy ({count})",
  procToolRunning: "Đang chạy",
  procToolWaiting: "Đang chờ",
  procDescendantsTitle: "Tiến trình con OS ({count})",
  procRoleTool: "Công cụ",
  procRoleMcp: "MCP",
  procRoleOther: "Khác",
  procProtectedBtn: "Bảo vệ",
  procProtectedTitle: "MCP server dùng chung nên không cho tắt lẻ",
  procKillBtn: "Buộc tắt",
  procKillingBtn: "Đang tắt...",
  procKillTitle: "Buộc tắt PID {pid} và các tiến trình con",
  procDescendantsEmpty: "Không có tiến trình con OS nào đang chạy.",
  procParentTitle: "Tiến trình cha",

  thoughtTruncated: "...(đã lược bớt phần suy nghĩ đầu để tiết kiệm bộ nhớ)\n",
  thoughtTitle: "Quá trình suy nghĩ",
  toolsSummary: "Công cụ đã chạy ({count})",
  copyBtn: "Sao chép",
  copiedBtn: "Đã chép",
  errorBannerPrefix: "Lỗi:",
  defaultNewChatTitle: "Cuộc trò chuyện mới",
  restoredSessionTitle: "Phiên đã khôi phục",
  noWorkspaceLabel: "Chưa mở workspace",
  diffTruncated: "...(đầu ra quá dài nên đã lược bớt)",

  confirmDeleteTitle: "Xóa kỹ năng?",
  confirmDeleteBodyHtml: "Xóa vĩnh viễn kỹ năng <strong>{name}</strong> (<code>{folder}/{dirName}</code>)?<br />Các tệp phụ trong thư mục cũng sẽ bị xóa và không thể khôi phục.",
  confirmCancelBtn: "Hủy",
  confirmDeleteBtn: "Xóa",
  lightboxAlt: "Xem trước ảnh",
};

const JA: Record<UiMessageKey, string> = {
  appTitle: "Antigravity CLI Chat Bridge",
  harnessBtn: "Harness",
  harnessBtnTitle: "自律オーケストレーション Harness (A→Z)",
  btnHistoryTitle: "セッション履歴",
  btnNewChatTitle: "新しいチャット",
  btnSettingsTitle: "設定（言語・権限・スキル）",
  btnManualTitle: "マニュアル・使い方",
  btnRestartTitle: "再起動・リロードメニュー",
  restartCliItem: "Antigravity CLI を再起動",
  teamRefreshRunsItem: "Team AI の状態を更新",
  restartExtItem: "拡張機能を再起動",
  reloadWindowItem: "Antigravity / VS Code を再読み込み",
  reloadWindowTitle: "Developer: Reload Window",

  dropTitle: "ここにドロップしてファイルを添付",
  dropSub: "ファイルは直接埋め込み・フォルダはフルパス入力（Explorer はドラッグ中に Shift 保持）",

  trustRegionLabel: "フォルダの信頼設定",
  trustTitle: "このフォルダはまだ信頼されていません",
  trustDesc: "安全のため自動承認・ローカル設定・MCP サーバーが制限されています。信頼範囲を選択してください（保存後に CLI を自動で再起動します）。",
  trustVscodeNote: "※ エディタ側でもワークスペースの信頼確認が必要です。",
  trustFolderBtn: "このフォルダを信頼する",
  trustParentBtn: "親フォルダを信頼する",
  trustParentBtnTitle: "親フォルダ「{path}」とその配下を信頼する",
  trustDismissBtn: "信頼しない",
  trustNoParentError: "親フォルダを取得できないため、このフォルダのみを信頼してください。",
  trustSavedNotice: "フォルダの信頼設定を保存しました。現在の応答完了後に Antigravity CLI を再起動すると適用されます。",

  historyTitle: "チャット履歴",
  historyEmpty: "保存されたセッションはありません。",
  historyNoMatches: "一致する項目がありません。",
  historySearchPlaceholder: "チャット内容で検索...",
  teamHistorySearchPlaceholder: "依頼内容で検索...",
  historyDateFilterTitle: "日付で絞り込み",
  historyClearFilterTitle: "フィルターを解除",
  historyViewBtn: "表示",
  historyBackBtn: "戻る",
  historyBackTitle: "履歴に戻る",
  historyRenameTitle: "チャット名を変更",
  historyDeleteTitle: "履歴から削除",
  historyEmptyHint: "下の入力欄にメッセージを入力するか、+ を押して新しいチャットを開始してください。",
  closeTitle: "閉じる",

  quotaTitle: "クォータ・使用状況",
  quotaRefreshBtn: "↻ 更新",
  quotaRefreshTitle: "/usage 情報を再取得",
  quotaCtxTitle: "コンテキスト使用率（現セッション）",
  quotaCtxTooltip: "コンテキスト使用率: {pct}%",
  quotaDailyTooltip: "本日使用量: {pct}%",
  quotaUsedLabel: "使用:",
  quotaFreeLabel: "空き:",
  quotaLimitLabel: "上限:",
  quotaDailyTitle: "本日の使用状況 ({date})",
  quotaMeasuring: "測定中",
  quotaRequestsLabel: "利用回数:",
  quotaRequestsUnit: " 回",
  quotaRemainingEst: "残り目安:",
  quotaTierCap: "上限枠:",
  quotaPlanLimit: "プラン上限:",
  quotaDailyTokens: "本日トークン:",
  quotaAgyCardTitle: "Antigravity (agy) クォータ",
  quotaWeeklyLabel: "週間",
  quotaWeeklyShort: "週間",
  quotaPendingRefresh: "更新待ち",
  quotaTierLabel: "プラン",
  quotaGemAria: "Gemini クォータ",
  quotaClaAria: "Claude クォータ",
  workspaceModeAria: "ワークスペースモード",
  extVersionTitle: "拡張機能バージョン",
  quotaByModelTitle: "モデル別トークン使用比率（現セッション）",
  quotaDetailsTitle: "セッション詳細 & アカウント情報",
  quotaInputOutput: "入力 / 出力",
  quotaCacheThought: "キャッシュ / 思考",
  quotaAccount: "アカウント",
  quotaAuthProject: "認証 / プロジェクト",
  quotaCliVersion: "CLI バージョン",
  quotaOpenTerminalBtn: "ターミナルで agy usage を開く",
  quotaNoData: "使用データがありません。メッセージを送信するか「更新」を押してください。",

  harnessTitle: "Team AI",
  backToChat: "← チャットへ戻る",
  backToChatTitle: "チャット画面に戻る",
  harnessStopAll: "■ すべて停止",
  harnessStopAllTitle: "全ワーカー・サブプロセスを緊急停止",
  harnessBootstrapSkills: "↻ スキル",
  harnessBootstrapSkillsTitle: "プロジェクトのスタックを検出して .agents/skills/stack-* を自動生成・更新",
  harnessRefreshTitle: "リソース・状態を更新",
  harnessPlaceholder: "1つの指示を入力すると Spec → Review → 並列実行 → Test → 受入判定まで自動実行します...",
  harnessHint: "同一ワークツリーで Lease + PreToolUse Hook により衝突を防止",
  harnessStartRun: "▶ 自動実行",
  harnessNoActiveRun: "現在アクティブな Run はありません。下の入力欄から指示を開始できます。",
  harnessStoppedTitle: "停止済み: 変更されたファイル ({count} 件)",
  harnessKeepBtn: "変更を保持",
  harnessRollbackBtn: "Pre-image へ復元",
  harnessResumeBtn: "▶ 再開 (Resume)",
  harnessStackTitle: "検出スタック / スキル健全性",
  harnessEmptyPromptHint: "先に指示を入力してください。",
  composerModeChat: "Chat",
  composerModeHarness: "Team AI",
  composerModeHarnessPlaceholder: "Team AI へ依頼するタスクを入力 (Spec → Review → 並列実行 → Test → 受入)...",
  harnessActivityLogTitle: "ライブ活動ログ ({count})",
  harnessActiveNow: "実行中",
  harnessNoActivityYet: "CLI からの最初のイベントを待機中...",
  harnessRecentRunsTitle: "最近の実行",
  harnessSkillsRefreshBtn: "↻ スキル",
  harnessStepSpec: "仕様作成",
  harnessStepPlan: "タスク分割",
  harnessStepExec: "実行・テスト",
  harnessStepAccept: "最終受入",
  harnessCoordLabel: "親CLI (統括)",
  harnessCoordIdle: "指示を待機中。",
  harnessCoordWaitingUser: "一時停止（ユーザー判断待ち）",
  harnessCoordStopped: "停止しました。",
  harnessCoordDone: "全工程が完了しました。",
  harnessCoordFailed: "エラーで停止しました。",
  harnessCoordWorking: "調整中: {detail}",
  harnessRoleSpecWriter: "仕様作成担当",
  harnessRoleSpecReviewer: "仕様レビュー担当",
  harnessRolePlanner: "計画担当",
  harnessRoleWorker: "実装ワーカー",
  harnessRoleTester: "テスト担当",
  harnessRoleCodeReviewer: "コードレビュー担当",
  harnessRoleAcceptor: "最終受入担当",
  harnessStatusPending: "待機中",
  harnessStatusRunning: "実行中",
  harnessStatusDone: "完了",
  harnessStatusFailed: "失敗",
  harnessStatusStopped: "停止",
  harnessStatusNeedsCoord: "要判断",
  harnessWaitsFor: "待機対象: {deps}",
  harnessParallelBadge: "並列",
  harnessViewLogBtn: "ログ",
  harnessStopWorkerBtn: "停止",
  harnessTreeTitle: "子CLIツリー (Wave別)",
  harnessMilestonesTitle: "主なマイルストーン ({count})",
  harnessArtifactsTitle: "成果物",
  harnessRawToolsTitle: "ツール ({count})",
  harnessViewFlow: "フロー図",
  harnessViewReport: "レポート",
  harnessViewConsole: "Console",
  harnessLegendDirective: "↓ 指示",
  harnessLegendResult: "↑ 結果",
  harnessLegendError: "✕ エラー",
  harnessLegendPending: "○ 待機",
  harnessInspDirective: "← 統括CLIからの指示",
  harnessInspResult: "→ 返却結果",
  harnessOpenConsoleBtn: "Console で表示",
  harnessAllFilter: "すべて",
  harnessNoConsoleLogs: "このフィルタのログはまだありません。",
  harnessNoToolsYet: "まだツール実行はありません。",
  tabChat: "Chat",
  tabTeamAi: "Team AI",
  checkpointsBtn: "履歴 ({count})",
  checkpointsTitle: "復元ポイント",
  checkpointsEmpty: "復元ポイントはまだありません。",
  revertBtn: "↺ 復元",
  revertConfirmTitle: "このプロンプト前の状態へ復元",
  revertFilesAndPromptBtn: "ファイルを復元して再編集",
  revertFilesOnlyBtn: "ファイルのみ復元",
  redoBtn: "↪ やり直す",
  chatTeamConflictNotice: "競合のためチャット側の編集を中止しました: '{path}' は Team AI ({taskId}) がロック中です。",
  traceToggleLabel: "処理完了 ({sec}s) · {count} 件",
  statusChatCliLabel: "Chat CLI (独立)",
  statusTeamCliLabel: "Team AI CLI プール",

  settingsTitle: "設定",
  settingsTabGeneral: "一般",
  settingsTabSkills: "スキル",
  geminiMdUnsyncedTitle: "共通ルールに未同期の変更があります",
  replyLangLabel: "言語（AI回答 & UI）",
  langOptEn: "English（既定）",
  langOptVi: "Tiếng Việt",
  langOptJa: "日本語",
  langOptCustom: "カスタム",
  langLabelEn: "English",
  langLabelVi: "Tiếng Việt",
  langLabelJa: "日本語",
  langLabelCustom: "カスタム",
  langDescEn: "AI replies in English and UI uses English.",
  langDescVi: "AI trả lời bằng tiếng Việt và giao diện tiếng Việt.",
  langDescJa: "AI が日本語で回答し、UI も日本語になります。",
  langDescCustom: "設定画面の自由入力ルールを使用します（UI は英語）。",
  replyLangHint: "変更は UI・次のメッセージ・共通ルールへ即座に反映されます（スラッシュコマンド除く）。",
  customLangLabel: "カスタム言語・回答指示",
  customLangPlaceholder: "例: 韓国語で簡潔に回答 / 日本語（丁寧語）",
  customLangSaveBtn: "保存",
  customLangHint: "空欄の場合、追加の言語指示は送信されません。",
  langConflictBanner: "⚠ 共通ルール内に別の言語指示があります: 「{conflict}」（選択中の言語が優先されますが、必要に応じて整理してください）",

  commonRulesTitle: "共通ルール",
  unsyncedBadge: "未同期",
  refreshTitle: "再読み込み",
  lockedRulesLabel: "🔒 固定ルール（削除・編集不可）",
  lockedRulesHint: "選択した言語と権限スイッチに合わせて自動で切り替わります。",
  permSectionTitle: "権限ルール",
  permReadAlwaysLabel: "ファイル／フォルダの読み取り (READ): 常に許可",
  permWorkspaceLabel: "ワークスペース内での操作",
  permOutsideLabel: "ワークスペース外での操作",
  permTurboScopeNotice: "Turbo モードではワークスペース内外が自動で許可されますが、下の EDIT と DELETE の設定は厳密に維持されます。",
  permFileEditLabel: "作成・編集を許可 (EDIT)",
  permFileDeleteLabel: "削除・移動・改名を許可 (DELETE)",
  permDoFirstLabel: "先に実行して質問を減らす",
  permDbLabel: "DB アクセス (SQL / ORM)",
  permDbReadonly: "読み取り専用",
  permDbReadwrite: "編集を許可",
  permDbHint: "raw SQL と ORM（Prisma 等）に適用。prisma generate 等は read-only 扱いです。",
  permDetailsBtn: "詳細",
  permAllowOnceBtn: "許可して続行",
  permAbortBtn: "停止",
  customRulesLabel: "追加カスタムルール（自由編集）",
  customRulesPlaceholder: "例: *** 回答は簡潔に箇条書きにしてください。",
  savedRestartNotice: "保存しました（既存セッションに反映するには CLI を再起動してください）",
  restartBtn: "↻ 再起動",
  restartingBtn: "再起動中...",
  saveBtn: "保存",
  saveSyncBtn: "保存（同期）",
  savingBtn: "保存中...",
  settingsNoteHtml: "スキルの編集・有効/無効切替は現在開いているワークスペースの <code>.agents/skills</code> および <code>.agents/skills.json</code> のみを対象とします。",
  geminiMdSyncError: "共通ルールの同期に失敗しました: {err}",
  geminiMdSaveError: "共通ルールを保存できませんでした: {err}",

  skillsRestartNotice: "変更を反映するには CLI の再起動が必要です",
  skillsRestartBtn: "↻ 再起動して適用",
  skillsSearchPlaceholder: "スキルを検索...",
  skillsRefreshTitle: "一覧を再読み込み",
  skillsAddBtn: "＋ 追加",
  skillsAddTitle: "新規スキルを追加",
  skillsNoWorkspace: "ワークスペースが開かれていないため、スキルを管理できません。",
  skillsNoMatch: "「{query}」に一致するスキルはありません。",
  skillsEmptyHtml: "このワークスペースの <code>.agents/skills</code> にスキルがありません。「＋ 追加」から作成できます。",
  skillsOverrideBadge: "上書き済",
  skillsOverrideTitle: ".agents/skills 側の同名スキルが優先されています",
  skillsUserDisabledBadge: "無効化済",
  skillsUserDisabledTitle: ".agents/skills.json の exclude で無効化されています",
  skillsLegacyBadge: "旧形式",
  skillsLegacyTitle: "旧 .gemini/skills 配下です（agy は .agents/skills のみ自動読込）",
  skillsCannotEnableTitle: "グローバル側で無効化されているため、ここからは有効化できません",
  skillsDisableAction: "無効化する",
  skillsEnableAction: "有効化する",
  skillsNoDesc: "（説明なし）",
  skillsEditTitle: "編集",
  skillsOpenTitle: "SKILL.md をエディタで開く",
  skillsDeleteTitle: "削除",
  skillEditorBack: "← 一覧へ",
  skillEditorAddTitle: "新規スキルを追加",
  skillEditorEditTitle: "スキルを編集",
  skillEditorOpenFile: "↗ 開く",
  skillEditorNameLabel: "スキル名 (name)",
  skillEditorNamePlaceholder: "例: code-reviewer",
  skillEditorNameHintHtml: "小文字英数字・ハイフン・アンダースコアのみ。<code>.agents/skills/&lt;name&gt;/SKILL.md</code> に保存されます。",
  skillEditorNameRequired: "スキル名を入力してください。",
  skillEditorDescLabel: "説明 (description)",
  skillEditorDescPlaceholder: "Antigravity がこのスキルを使う判断基準を簡潔に記述",
  skillEditorDescRequired: "説明 (description) を入力してください。",
  skillEditorBodyLabel: "本文 (Markdown)",
  skillEditorBodyPlaceholder: "手順・ルール・注意事項を記述...",
  skillEditorDeleteBtn: "🗑 削除",
  skillEditorCancelBtn: "キャンセル",
  skillEditorSaveBtn: "保存",
  skillEditorCreateBtn: "作成",
  skillLoadError: "スキルを読み込めませんでした。",
  skillSaveNoWorkspace: "ワークスペースが開かれていないため、スキルを保存できません。",
  skillDeleteNoWorkspace: "ワークスペースが開かれていないため、スキルを削除できません。",
  skillToggleNoWorkspace: "ワークスペースが開かれていないため、スキル設定を変更できません。",

  manualTitle: "マニュアル・使い方ガイド",
  manualTabOverview: "画面構成・ボタン",
  manualTabFeatures: "主な機能",
  manualTabSafety: "安全ルール",
  manualBodyHtml: `
        <div class="manual-section" data-manual-view="overview">
          <div class="manual-card">
            <h3>2つのメインタブ &amp; トップバー</h3>
            <div class="manual-table">
              <div class="manual-row"><span class="manual-key"><code>Chat</code></span><span>単独 CLI との通常チャット（プロンプトごとの復元ポイントを自動保存）。</span></div>
              <div class="manual-row"><span class="manual-key"><code>Team AI</code></span><span>複数エージェント自動調停ワークスペース（分析・設計 → 計画 → 並列実装 → レビュー → 受入）。</span></div>
              <div class="manual-row"><span class="manual-key"><code>⏱ チェックポイント</code></span><span>保存済みの復元ポイントからターン単位でファイルを復元・再適用。</span></div>
              <div class="manual-row"><span class="manual-key"><code>⏱</code></span><span>セッション履歴（復元・名前変更・削除）。</span></div>
              <div class="manual-row"><span class="manual-key"><code>＋</code></span><span>新しいチャットセッションを開始。</span></div>
              <div class="manual-row"><span class="manual-key"><code>⚙</code></span><span>設定画面（言語・権限ルール・共通ルール・ワークスペーススキル）。</span></div>
              <div class="manual-row"><span class="manual-key"><code>？</code></span><span>本マニュアルを表示。</span></div>
              <div class="manual-row"><span class="manual-key"><code>↻</code></span><span>再起動メニュー（CLI / 拡張機能 / ウィンドウリロード）。</span></div>
            </div>
          </div>
          <div class="manual-card">
            <h3>ステータスバー</h3>
            <ul class="manual-list">
              <li><strong>ステータス表示</strong>: 接続・実行状態を <code>AGY 待機中</code> / <code>AGY 思考中...</code> / <code>AGY 回答生成中...</code> で表示します。</li>
              <li><strong>クォータリング</strong>: <code>agy usage</code> の残り % を表示。ホバーで詳細ツールチップ、クリックで詳細パネルを開きます。</li>
              <li><strong>プロセス一覧・経過時間</strong>: 子プロセス監視ドロワーを開閉し、必要時は強制停止できます。</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>チャット入力・添付操作</h3>
            <ul class="manual-list">
              <li><code>Enter</code> で送信（IME 変換中は誤送信を防止）、<code>Shift+Enter</code> で改行。</li>
              <li>応答生成中も <code>Enter</code> で送信待ちキュー (FIFO) に追加できます。</li>
              <li>先頭/末尾行の <code>↑</code> / <code>↓</code> で入力履歴を移動できます。</li>
              <li>下部ツールバーから <strong>AI モデル</strong>（ファミリー別）・<strong>言語</strong>（<code>English</code> / <code>Tiếng Việt</code> / <code>日本語</code> / <code>カスタム</code>）・<strong>承認モード</strong>を切替できます。</li>
              <li><code>＋</code>、<code>Ctrl+V</code>、ドラッグ＆ドロップ（Explorer からは <code>Shift</code> 保持）、右クリックメニューから添付できます。</li>
              <li><code>@</code> でファイル/フォルダ指定、<code>/</code> でスラッシュコマンド補完。</li>
            </ul>
          </div>
        </div>
        <div class="manual-section hidden" data-manual-view="features">
          <div class="manual-card">
            <h3>チャット &amp; 復元ポイント (Checkpoint)</h3>
            <ul class="manual-list">
              <li>プロンプト送信ごとにファイル編集前の状態を自動で記録します。</li>
              <li>メッセージの<strong>復元</strong>または <code>⏱ チェックポイント</code> から編集前へ戻し、必要に応じて<strong>再適用</strong>できます。</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>Team AI (AIオフィス)</h3>
            <ul class="manual-list">
              <li>同一ワークツリー上で 分析・設計 → 設計レビュー → 計画 → 並列実装 → コードレビュー → 受入 を自動調停します。</li>
              <li>排他的 Lease・<code>PreToolUse</code> Hook ガード・リソース監視・全停止 / ロールバック機能を備えます。</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>言語・権限ルール・共通ルール（<code>⚙ 設定 → 一般</code>）</h3>
            <ul class="manual-list">
              <li>既定の言語は <strong>English</strong> です。切替時に AI 回答言語と UI が即座に切り替わります（<code>カスタム</code> 時 UI は英語）。</li>
              <li>4 つの権限スイッチ（<strong>ワークスペース内</strong> / <strong>ワークスペース外</strong> / <strong>先に実行して質問を減らす</strong> / <strong>DB アクセス</strong> <code>読み取り専用</code> ・ <code>編集を許可</code>）を管理できます。</li>
              <li>カスタムルールと権限状態は <code>~/.gemini/GEMINI.md</code> へ自動同期されます。</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>ワークスペーススキル（<code>⚙ 設定 → スキル</code>）</h3>
            <ul class="manual-list">
              <li><code>.agents/skills</code> と <code>.agents/skills.json</code> の <code>exclude</code> を管理します。</li>
              <li>変更後は CLI を再起動して反映してください。</li>
            </ul>
          </div>
        </div>
        <div class="manual-section hidden" data-manual-view="safety">
          <div class="manual-card manual-warn-card">
            <h3>権限ルール &amp; Hook ガード</h3>
            <ul class="manual-list">
              <li>ルールはプロンプト指示と <code>PreToolUse</code> Hook ガードの双方で強制されます。</li>
              <li>DB アクセスは既定で <strong>読み取り専用</strong> です。非破壊コマンド（<code>prisma generate</code>・<code>prisma validate</code>・<code>prisma format</code>・<code>SELECT</code>）は許可され、<code>INSERT</code>/<code>UPDATE</code>/<code>DELETE</code>・DDL・<code>migrate</code>/<code>push</code> は <strong>編集を許可</strong> に切り替えない限りブロックされます。</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>Chat と Team AI の衝突保護</h3>
            <ul class="manual-list">
              <li>Team AI 実行中に Chat タブがロック中のファイルを編集しようとすると、編集をブロックして Chat ターンを自動中止し衝突を防ぎます。</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>キュー &amp; プロセス安全機構</h3>
            <ul class="manual-list">
              <li>エラーまたは手動キャンセル時は送信待ちキューを自動で一時停止します。</li>
              <li>安全上限と<strong>すべて停止</strong>により、孤立・ハングした CLI プロセスを防ぎます。</li>
            </ul>
          </div>
        </div>`,

  emptyDescHtml: "日本語 IME の変換を邪魔せずそのまま入力でき、<code>Ctrl+V</code>／<code>Shift+ドロップ</code>／<code>＋</code>ボタンで画像・PDF・テキストファイルを添付、<code>@ファイル</code>指定が行えます。",
  chipOverview: "プロジェクト概要",
  chipOverviewPrompt: "現在のプロジェクト構成を分かりやすく説明してください",
  chipUsage: "クォータ確認 (/usage)",
  chipHelp: "コマンド一覧 (/help)",

  composerResizeTitle: "上下にドラッグして入力欄の高さを調整（ダブルクリックで既定サイズに戻す）",
  composerPlaceholder: "メッセージを入力 (IME対応) · @ファイル · Ctrl+V貼付 · Enter送信",
  attachMenuTitle: "画像やコンテキストを添付",
  attachPickFile: "📎 ファイルを選択（画像・PDF・テキスト）...",
  attachActiveFile: "📄 開いているファイルを添付",
  attachSelection: "✂ 選択範囲を添付",
  modelPickerTitle: "AI モデルを選択",
  modelMenuHeader: "AI モデル",
  langPickerTitle: "回答・UI 言語",
  langPickerLabelTitle: "言語: {label}",
  langMenuHeader: "言語",
  modePickerTitle: "承認モードを選択",
  modePickerLabelTitle: "承認モード: {label} ({desc})",
  modeMenuHeader: "承認モード",
  modeDescDefault: "編集・コマンド実行の前に毎回承認を求めます。",
  modeDescAcceptEdits: "ワークスペース内のファイル編集を自動承認し、コマンド実行時のみ確認します。",
  modeDescAuto: "編集と安全なコマンドを自動承認し、不可逆な操作のみ確認します。",
  modeDescTurbo: "質問なしモード (Turbo / YOLO): すべてのツール・コマンド・Team AI 工程を自動承認し、確認で停止しません。",
  modeDescYolo: "すべてのツール・コマンドを制限なく自動承認します。",
  modeDescPlan: "計画作成・調査を優先し、承認前にコードを変更しません。",
  modeDescFallback: "この承認モードで実行します。",
  sendBtnTitle: "送信 (Enter)",
  stopBtnTitle: "生成を停止",
  folderEmbedError: "フォルダは直接埋め込みできないため、@ で指定するか Explorer 右クリックメニューからパスを追加してください。",

  queueTitle: "送信待ち ({count})",
  queuePaused: "一時停止中",
  queueResumeBtn: "▶ 再開",
  queueClearBtn: "すべて削除",
  queueCollapseTitle: "キューを折りたたみ / 展開",
  queueEditTitle: "行内で編集",
  queueDeleteTitle: "キューから削除",
  queueSaveBtn: "保存",
  queueCancelBtn: "キャンセル",
  queuePausedNotice: "エラーが発生したため、送信待ちキューの自動実行を一時停止しました。",
  permissionMoreWaiting: "他 {count} 件待機中",
  permissionTitleFallback: "承認が必要です",
  permissionOnceBtn: "許可",

  processDockLabel: "チャットおよび子プロセス状態",
  processDrawerTitle: "プロセス監視 & 実行状態",
  processRefreshTitle: "OS 子プロセス一覧を更新",
  forceStopBtn: "強制停止",
  forceStopBtnTitle: "CLI と全サブプロセスを即座に強制終了",
  quickRestartBtn: "↻ CLI を起動",
  quickRestartBtnTitle: "Antigravity CLI を起動／再起動",
  processCountLabel: "プロセス: {count}",
  processCountSubLabel: "子プロセス: {count}",
  processCountToolLabel: "実行ツール: {count}",
  processToggleTitle: "子プロセス一覧と実行状態を表示",
  processToggleSubTitle: "実行中のツール・子プロセス ({count} 件) を表示",
  elapsedTitle: "現在のターン経過時間",
  elapsedUnit: "{sec}秒",
  phaseChipStarting: "AGY 起動中...",
  phaseChipWaiting: "AGY 応答待機中...",
  phaseChipThinking: "AGY 思考中...",
  phaseChipTool: "AGY ツール実行中...",
  phaseChipAnswering: "AGY 回答生成中...",
  phaseChipCancelling: "AGY 停止中...",
  phaseChipError: "AGY エラー",
  phaseChipStopped: "AGY 停止",
  phaseChipIdle: "AGY 待機中",
  phaseStarting: "Antigravity CLI を起動中...",
  bootStep1: "ステップ 1/3: CLI プロセスを起動中...",
  bootStep2: "ステップ 2/3: ACP プロトコルに接続中...",
  bootStep3: "ステップ 3/3: セッションとモデルを初期化中...",
  bootCardTitle: "Antigravity CLI に接続中...",
  bootCardErrorTitle: "CLI に接続できません",
  bootCardTeamHint: "待機中でも Team AI タブは利用できます。",
  bootRetryBtn: "CLI を再起動",
  bootSwitchTeamBtn: "Team AI を開く",
  bootDisabledTooltip: "CLI の起動完了を待機中...",
  bootComposerPlaceholder: "CLI を起動中... 先に入力でき、Enter で準備完了後に自動送信されます",
  bootPendingSendLabel: "CLI の準備ができ次第自動送信します",
  bootCancelPendingBtn: "キャンセル",
  teamLeadModelTag: "統括",
  teamWorkerModelTag: "実行",
  teamLeadModelHeader: "統括CLIモデル（計画・レビュー・検収）",
  teamWorkerModelHeader: "実行CLIモデル（分析・実装・修正）",
  teamLeadModelTitle: "統括CLIのモデル",
  teamWorkerModelTitle: "実行CLIのモデル",
  phaseWaiting: "応答を待機中...",
  phaseThinking: "思考中...",
  phaseTool: "ツールを実行中...",
  phaseToolDetail: "ツール実行中: {detail}",
  phaseAnswering: "回答を生成中...",
  phaseCancelling: "停止中...（再クリックで強制停止）",
  phaseError: "Antigravity CLI でエラーが発生しました",
  phaseErrorDetail: "CLI エラー: {detail}",
  phaseStopped: "Antigravity CLI は停止しています",
  phaseIdle: "待機中",
  procStatusRunning: "稼働中",
  procStatusStarting: "起動中",
  procStatusError: "エラー",
  procStatusStopped: "停止",
  procMainName: "agy acp (メイン ACP)",
  procMainMeta: "稼働時間: {uptime} · 状態: {state}",
  procMainEmpty: "メイン CLI プロセスは停止中です。",
  procActiveToolsTitle: "実行中のツール ({count})",
  procToolRunning: "実行中",
  procToolWaiting: "待機中",
  procDescendantsTitle: "OS 子孫プロセス ({count})",
  procRoleTool: "ツール",
  procRoleMcp: "MCP",
  procRoleOther: "その他",
  procProtectedBtn: "保護",
  procProtectedTitle: "MCP サーバーはセッション共用のため個別終了は無効です",
  procKillBtn: "強制終了",
  procKillingBtn: "終了中...",
  procKillTitle: "PID {pid} と配下プロセスを強制終了",
  procDescendantsEmpty: "現在アクティブな OS 子プロセスはありません。",
  procParentTitle: "親プロセス",

  thoughtTruncated: "...（先頭の思考ログはメモリ節約のため省略されました）\n",
  thoughtTitle: "思考プロセス",
  toolsSummary: "実行したタスク ({count}件)",
  copyBtn: "コピー",
  copiedBtn: "コピー済",
  errorBannerPrefix: "エラー:",
  defaultNewChatTitle: "新しいチャット",
  restoredSessionTitle: "復元されたセッション",
  noWorkspaceLabel: "ワークスペースなし",
  diffTruncated: "...（出力が長いため省略されました）",

  confirmDeleteTitle: "スキルを削除しますか？",
  confirmDeleteBodyHtml: "スキル <strong>{name}</strong>（<code>{folder}/{dirName}</code>）を完全に削除します。<br />フォルダ内の補助ファイルも削除され、元に戻せません。",
  confirmCancelBtn: "キャンセル",
  confirmDeleteBtn: "削除する",
  lightboxAlt: "画像プレビュー",
};

export const UI_MESSAGES: Record<UiLocale, Record<UiMessageKey, string>> = {
  en: EN,
  vi: VI,
  ja: JA,
};

export function t(
  locale: UiLocale,
  key: UiMessageKey,
  params?: Record<string, string | number>
): string {
  const dict = UI_MESSAGES[locale] || EN;
  let text = dict[key] ?? EN[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}
