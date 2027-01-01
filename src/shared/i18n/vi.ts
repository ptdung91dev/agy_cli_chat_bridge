import type { UiMessageKey } from "./en.js";

export const VI: Record<UiMessageKey, string> = {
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
  harnessRoleSpecReviewer: "Kiểm tra thiết kế",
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
              <li>Tự động điều phối tác vụ dài (Phân tích · Thiết kế → Kiểm tra thiết kế → Lên kế hoạch → Dev song song → QA · Kiểm thử → Review code → Nghiệm thu) trên cùng một working tree.</li>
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
