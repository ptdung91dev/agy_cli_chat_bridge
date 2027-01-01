export const EN = {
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
              <li>Coordinates multi-step tasks (Analysis · Design → Design Review → Planner → Parallel Dev waves → QA Testing → Code Review → Acceptance) on a single working tree.</li>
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
