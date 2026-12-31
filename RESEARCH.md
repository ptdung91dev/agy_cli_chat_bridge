# Nghiên cứu khắc phục triệt để lỗi QA kiểm thử (`verify`), UTF-8 PowerShell, Brittle AC và Hiển thị lỗi Team AI

## 1. Bối cảnh & Triệu chứng thực tế (Evidence từ `run-1798652996773`)

Trong run `c:/Apps/container_packing/.agy-run/run-1798652996773` (workspace `CPacker`), thẻ **QA - Kiểm thử (`verify`)** hiển thị:
- `Lỗi / vấn đề đã ghi nhận (16)` kèm badge `Đã vượt qua`
- 8 dòng `[R2-A1]`..`[R7-A1] (exit=1): ...`
- 1 dòng `• Đạt 16/24`
- 1 dòng bị cắt ngang `• R3-A1: $u = Get-Content -LiteralPath 'CPacker/app/(admin)/admin/sim/hooks/use_sim_url_s`

Kiểm tra trực tiếp `state.json`, `spec.json` và thư mục `evidence/*.log` của run đó cho thấy toàn bộ 10 task implement (`t01`..`t10`) đều đã hoàn thành (`status: 'completed'`), 16/24 AC pass, và 8 AC còn lại (`R2-A1`, `R3-A1`, `R3-A2`, `R4-A2`, `R4-A4`, `R5-A1`, `R6-A1`, `R7-A1`) bị `exit=1`.

---

## 2. Phân tích 5 nguyên nhân gốc đã kiểm chứng trong mã nguồn

### Nguyên nhân 1 — Lỗi mã hóa UTF-8 (Mojibake) khi chạy PowerShell 5.1 trên Windows (`CRITICAL`)
- **Vị trí code:** `runSingleShellCommand()` tại [dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L355-L433) (cụ thể dòng `L384-L388`).
- **Cơ chế lỗi:**
  - `runSingleShellCommand()` thực thi command qua `spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", psCommand])` trên Windows.
  - PowerShell 5.1 giải mã tham số `-Command` theo ANSI/OEM codepage hệ thống thay vì UTF-8, đồng thời `Get-Content` mặc định không có `-Encoding UTF8` cũng đọc sai file `.ts`/`.tsx` UTF-8 không BOM, và `chunk.toString("utf8")` ở `L421-L425` có thể cắt dở ký tự multibyte khi đọc stream.
  - Bằng chứng thực tế trong [R2-A1.log](file:///c:/Apps/container_packing/.agy-run/run-1798652996773/evidence/R2-A1.log) và [R7-A1.log](file:///c:/Apps/container_packing/.agy-run/run-1798652996773/evidence/R7-A1.log):
    - `Thiết kế & Thử nghiệm` bị biến thành `Thi蘯ｿt k蘯ｿ & Th盻ｭ nghi盻㍊`
    - `Reset tất cả` bị biến thành `Reset t蘯･t c蘯｣`
    - `Cây container` bị biến thành `Cﾃ｢y container`, `Kiện #` thành `Ki盻㌻\s*#`
  - Hệ quả: Mọi AC có chữ tiếng Việt đều trượt 100% (`R2-A1`, `R4-A4`, `R6-A1`, `R7-A1`) dù code giao diện đúng hoàn toàn.
- **Lưu ý bổ sung về `node -e`:** Đường dẫn `parseStandaloneNodeEval(command)` ở [dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L365-L383) đã tách riêng `spawn("node", ["-e", ...], { shell: false })`, nhưng vẫn có lỗ hổng nếu command gộp `node -e` trong chuỗi `&&` / `;` hoặc dùng PowerShell `Get-Content` với non-ASCII.

### Nguyên nhân 2 — Spec Writer sinh AC dạng "mega-regex bắt chữ cứng" dễ trượt giả (`Brittle Source-Grep ACs`)
- **Vị trí code:** Prompt `runSpecStage()` tại [dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L2822-L2842) và hàm kiểm duyệt tĩnh `validateSpec()` tại [specValidator.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/specValidator.ts#L444-L488).
- **Cơ chế lỗi:**
  - `validateSpec()` hiện tại mới chặn `git status` (`BRITTLE_GIT_STATUS_AC`, [specValidator.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/specValidator.ts#L480-L486)), chưa chặn AC gộp hàng loạt `-notmatch` trên `Get-Content -Raw` hay ép hằng số nội bộ chống DRY.
  - Bằng chứng thực tế:
    1. **`R3-A1` (`URL_SYNC_MISSING=`):** File `use_sim_url_sync.ts` có đủ 11 query keys (`missing` rỗng!), nhưng worker tách helper `toSearchParams()` sạch hơn ([use_sim_url_sync.ts](file:///c:/Apps/container_packing/CPacker/app/(admin)/admin/sim/hooks/use_sim_url_sync.ts#L62-L67)) thay vì lặp lại `new URLSearchParams()`, khiến điều kiện `-notmatch 'delete\s*\(|new URLSearchParams\(\)'` đánh trượt giả.
    2. **`R5-A1` (`FACTOR_BAR_INCOMPLETE`):** File `sim_factor_bar.tsx` tái sử dụng `STANDARD_CONTAINER_CODES` import từ `sim_cargo_pane` ([sim_factor_bar.tsx](file:///c:/Apps/container_packing/CPacker/app/(admin)/admin/sim/components/sim_factor_bar.tsx#L9-L13)) đúng chuẩn DRY, nên không chứa literal `'20RF'`, `'40RF'` trực tiếp trong file bar và bị trượt giả.
    3. **`R7-A1` (`SETTINGS_3TIER_INCOMPLETE missingKnobs=`):** Gộp tới ~18 điều kiện vào 1 `if (...)` chung khiến lúc trượt không biết điều kiện nào fail (`missingKnobs=` rỗng vì tất cả 8 knob đều có mặt, trượt ở vế UI text tiếng Việt bị mojibake hoặc 1 tên symbol phụ).

### Nguyên nhân 3 — Thiếu lối thoát an toàn cho AC false-positive ở vòng `Review -> Fix`
- **Vị trí code:** `REVIEW_JSON_SCHEMA` ([dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L223-L246)) và `runReviewStage()` ([dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L4315-L4505)).
- **Cơ chế lỗi:**
  - `state.spec` sau Step 0 được khóa bởi `specHash` và bảo vệ bởi `HARNESS_GUARD` (cấm worker sửa `.agy-run/`).
  - Trong `runReviewStage()`, điều kiện hội tụ kiểm tra `machineFailed = state.evidence.some((e) => !e.passed)` ([dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L4317)). Nếu `blocking.length === 0` nhưng có 1 AC bị false-positive do mega-regex hoặc encoding, hệ thống vẫn ép tạo `fix-r1` (`dagScheduler.ts:L4433-L4455`), dặn worker không được sửa `.agy-run/` và bảo `report BLOCKED`, nhưng `if (!fixed) return false;` làm run dừng lỗi hoặc lặp đến `maxReviewRounds`.
  - Ghi chú liên quan: Tại [dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L3436-L3448) (`runWavesStage`) và [dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L4384-L4459) (`runReviewStage`), `allowWorkspaceFiles` vẫn kiểm tra trực tiếp `.allowWorkspaceFiles !== false` thay vì `resolveEffectiveFilePermissions(policy).workspaceEdit` (nên đồng bộ luôn khi sửa).

### Nguyên nhân 4 — Bug ghi `summary` ("Đạt 16/24") vào danh sách lỗi của `verify`
- **Vị trí code:** `finishAgent()` tại [dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L1226-L1260) (cụ thể `L1249-L1254`) và `runAcceptanceChecks()` ([dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L4150-L4170)).
- **Cơ chế lỗi:**
  - Khi có ít nhất 1 AC trượt, `runAcceptanceChecks()` ghi từng lỗi AC qua `recordAgentError(state, "verify", "[R*-A*] ...")` rồi gọi `this.finishAgent(state, "verify", "failed", 0, "Đạt 16/24")`.
  - Bên trong `finishAgent()`, nhánh `if (status === "failed" || status === "needs_coordinator")` luôn gọi `this.recordAgentError(state, id, currentActivity)`, vô tình nhét chính chuỗi tóm tắt `"Đạt 16/24"` vào `verifyNode.errorDetails` (tạo ra `9` phần tử thay vì `8`, hiển thị `• Đạt 16/24` trong mục lỗi).
  - Ngoài ra, `runAcceptanceChecks()` chỉ reset `verifyNode.tools = []` ([dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L3989)) mà **không reset** `verifyNode.errorDetails` và `verifyNode.errorCount` trước khi chạy lại QA ở vòng Review tiếp theo, dẫn đến lỗi giữa các vòng cộng dồn mãi.

### Nguyên nhân 5 — Nhân đôi số lỗi từ `8` thành `16` và cắt cụt chuỗi lệnh thô trên UI
- **Vị trí code:** `collectAgentErrors()` tại [harnessPanel.ts](file:///c:/Apps/agy_cli_chat_bridge/webview/harnessPanel.ts#L233-L320) và `pushVerifyTool()` tại [dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L3992-L4003).
- **Cơ chế lỗi:**
  - `collectAgentErrors()` lấy lỗi từ 6 nguồn liên tiếp vào mảng `details` bằng so khớp chuỗi tuyệt đối (`!details.includes(clean)`):
    1. `node.errorDetails`: 8 dòng `[R2-A1]..[R7-A1] (exit=1): ...` + 1 dòng `"Đạt 16/24"` = **9 dòng**.
    2. `run.evidence` (trùng chuỗi với `node.errorDetails` nên không tăng).
    3. `node.tools` (chỉ giữ 20 tool cuối của 24 AC nên còn 7 AC fail từ `R3-A1`..`R7-A1`, dưới dạng `"R3-A1: $u = Get-Content..."`) = **7 dòng** khác định dạng nên không bị dedup!
  - Tổng cộng `9 + 7 = 16`, khớp chính xác tiêu đề `Lỗi / vấn đề đã ghi nhận (16)`.
  - Cuối hàm ([harnessPanel.ts](file:///c:/Apps/agy_cli_chat_bridge/webview/harnessPanel.ts#L315)), `details.slice(0, 10)` cắt ở dòng thứ 10 nên hiển thị vừa đúng 8 lỗi `[R2-A1]..[R7-A1]`, dòng `• Đạt 16/24`, và dòng cụt `• R3-A1: $u = Get-Content...`.
  - Đồng thời `isRecovered` ([harnessPanel.ts](file:///c:/Apps/agy_cli_chat_bridge/webview/harnessPanel.ts#L305-L311)) đánh dấu `Đã vượt qua` ngay khi có node downstream (`review-r1`) đang chạy, khiến user nhầm tưởng các lỗi QA đã tự hết dù `verify` thực tế mới chuyển sang bước review để sửa.

---

## 3. Phương án thiết kế sửa triệt để (5 lớp)

### Lớp A — Thực thi lệnh PowerShell UTF-8 an toàn trên Windows (`dagScheduler.ts`)
- Nâng cấp `runSingleShellCommand()` trên `win32`:
  - Giữ nguyên fast-path `parseStandaloneNodeEval(command)` cho lệnh `node -e` thuần (`spawn("node", ...)`).
  - Với lệnh PowerShell: chạy qua file script tạm `.ps1` có **UTF-8 BOM** (`\uFEFF`) trong `os.tmpdir()` với `spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", tempPs1])`:
    - Đầu script thiết lập chuẩn UTF-8: `[Console]::InputEncoding`, `[Console]::OutputEncoding`, `$OutputEncoding = [System.Text.UTF8Encoding]::new($false)`, `$PSDefaultParameterValues['Get-Content:Encoding'] = 'UTF8'`, `$PSDefaultParameterValues['Select-String:Encoding'] = 'UTF8'`, và khởi tạo `$global:LASTEXITCODE = 0`.
    - **Lưu ý an toàn PowerShell:** Không set `$ErrorActionPreference = 'Stop'` để tránh native binary (`npm`, `tsc`, `git`) ghi warning ra `stderr` gây terminating error; cuối script kiểm exit code an toàn (tránh bẫy `$null -ne 0` là `True` trong PowerShell): `if (-not $?) { exit $(if ($LASTEXITCODE) { $LASTEXITCODE } else { 1 }) }; if ($LASTEXITCODE) { exit $LASTEXITCODE }`.
    - Xóa `tempPs1` trong handler `child.once("close", ...)` (tránh `EBUSY` khi timeout chưa kịp kill xong process con).
  - Lý do chọn `-File <UTF8-BOM.ps1>` thay cho `-EncodedCommand`: PowerShell 5.1 đọc file BOM UTF-8 chính xác tuyệt đối, không bị giới hạn 32KB `CreateProcess` command line (Base64 UTF-16LE phình kích thước gấp ~2.67 lần), không bị méo dấu nháy hay `$`, và không đụng rule chặn `-EncodedCommand` đối với CLI worker trong `.agents/scripts/agy-harness-guard.js`.
  - Dùng `StringDecoder("utf8")` khi gom `stdout`/`stderr` để không vỡ ký tự tiếng Việt giữa ranh giới chunk.

### Lớp B — Chống Brittle AC từ khâu Spec (`dagScheduler.ts` + `specValidator.ts`)
1. **Cập nhật prompt `runSpecStage()` & `Spec Reviewer` (`spec-skeptic`):**
   - Bắt buộc ưu tiên kiểm tra hành vi/compiler/test thật (`tsc --noEmit`, `npm test`, `node --test`, import module để chạy thử logic) cho `how: "command"`.
   - Cấm gộp nhiều điều kiện kiểm tra vào 1 `if (... -or ...) { Write-Output 'GENERIC_FAIL'; exit 1 }`: mỗi kiểm tra nguồn chỉ nên kiểm tối đa 1-2 invariant và phải in rõ tên phần tử bị thiếu.
   - Cấm ép cứng chuỗi copy UI tiếng Việt dài, Tailwind class kích thước cụ thể (`36px`, `640px`), hoặc cấm tái sử dụng hằng số/helper import từ module khác.
   - Khuyến khích với check phức tạp trên file/AST/TS dùng `node -e` (hoặc script test unit) thay vì chuỗi regex PowerShell lồng nhiều dấu nháy.
2. **Nâng cấp `validateSpec()` trong [specValidator.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/specValidator.ts):**
   - Thêm rule `BRITTLE_MEGA_REGEX_AC`: phát hiện và trả issue ở Step 0 nếu 1 `how: "command"` AC có `> 4` phép `-notmatch`/`-match` nối `-or`/`-and` trên `Get-Content` hoặc ép literal UI copy dài kèm nhiều điều kiện trong cùng 1 lệnh, buộc `specWriter` / `specSkeptic` viết lại AC gọn, tách bạch hoặc chạy test hành vi.

### Lớp C — Cơ chế xử lý AC false-positive ở `Review -> Fix` (`dagScheduler.ts`)
1. Mở rộng `REVIEW_JSON_SCHEMA` ([dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L223-L246)) với mảng tùy chọn `falsePositiveAcs`:
   - Mỗi phần tử gồm `{ acId, reason, verificationEvidence }` (yêu cầu trích dẫn symbol/file thật kèm bằng chứng).
2. Trong `runReviewStage()`:
   - Chỉ khi `blocking.length === 0` **và** mọi `machineFailed` AC đều nằm trong `falsePositiveAcs` có bằng chứng hợp lệ (kiểm chứng file/symbol tồn tại tương tự `filterFindingsWithEvidence`):
   - Orchestrator đánh dấu AC tương ứng trên `state.evidence` là `passed: true` kèm `outputSummary: "[VERIFIED_EQUIVALENT_BY_REVIEW] ..."` (giữ nguyên log gốc trong `evidence/<acId>.log` và ghi rõ vào `run-ledger.md` để `Final Acceptor` hậu kiểm minh bạch), rồi cho phép review hội tụ thay vì tạo `fix-r*` sửa code sai lệch theo regex.
3. Đồng bộ [dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L3436-L3448) và [dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L4384-L4459) dùng `resolveEffectiveFilePermissions(policy).workspaceEdit` thay cho kiểm tra `.allowWorkspaceFiles !== false` thô.

### Lớp D — Chuẩn hóa ghi nhận lỗi `verify` và hiển thị Inspector (`dagScheduler.ts` + `harnessPanel.ts`)
1. **Trong [dagScheduler.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts):**
   - Trong `runAcceptanceChecks()`: reset `verifyNode.errorDetails = []`, `verifyNode.errorCount = 0`, `verifyNode.recovered = false`, `verifyNode.tools = []` mỗi khi chạy lại một lượt QA mới (không cộng dồn lỗi vòng cũ).
   - Tránh nhét `"Đạt 16/24"` vào `errorDetails` mà vẫn giữ hành vi tương thích với test hiện có trong [harnessInline.test.mjs](file:///c:/Apps/agy_cli_chat_bridge/tests/harnessInline.test.mjs#L819-L824): tại `runAcceptanceChecks()`, khi `failedCount > 0`, gán trực tiếp `verifyNode.currentActivity = summary; verifyNode.resultSummary = summary;` và gọi `this.finishAgent(state, "verify", "failed", 0)` (không truyền `summary` vào tham số thứ 5 của `finishAgent()`). Nhờ vậy `finishAgent()` vẫn ghi lỗi nếu được gọi trực tiếp với thông điệp lỗi thật, còn `verify` chỉ lưu đúng danh sách AC fail trong `errorDetails`.
   - Tăng giới hạn `verifyNode.tools` ở `pushVerifyTool()` (từ `20` lên `100`) để không cắt mất AC khi dự án có > 20 kiểm tra.
2. **Trong [harnessPanel.ts](file:///c:/Apps/agy_cli_chat_bridge/webview/harnessPanel.ts#L233-L320):**
   - Khi `node.id === "verify" || node.role === "tester"` và `run.evidence?.length > 0`:
     - Lấy danh sách lỗi duy nhất trực tiếp từ các `ev` có `!ev.passed` (mỗi `acId` đúng 1 dòng `[acId] (exit=1): ...`).
     - **Không** gộp thêm `node.tools` (chỉ hiển thị command thô trên tab `Tools`) và không tính chuỗi tóm tắt `Đạt X/Y` làm lỗi, triệt tiêu hoàn toàn hiện tượng nhân đôi `8 -> 16`.
   - Hiển thị tối đa `30` mục trong Inspector thay vì cắt cụt ở `10`. Riêng với node `verify` (`role === "tester"`), sửa logic `isRecovered` ([harnessPanel.ts](file:///c:/Apps/agy_cli_chat_bridge/webview/harnessPanel.ts#L295-L311)): chỉ đánh dấu `Đã vượt qua` khi **run đã `COMPLETED`**, `node.status === "completed"`, hoặc **không còn AC fail trong `run.evidence`**. Nếu `verify` vẫn còn AC fail và run mới đang ở `G7_REVIEW` / `fix-r*`, giữ trạng thái đang xử lý/lỗi để tránh hiểu nhầm.

---

## 4. Kế hoạch kiểm chứng sau khi triển khai
1. **Unit tests mới trong [dagScheduler.test.mjs](file:///c:/Apps/agy_cli_chat_bridge/tests/dagScheduler.test.mjs):**
   - `runShellCheck` chạy PowerShell kiểm tra chuỗi UTF-8 tiếng Việt (`Thiết kế & Thử nghiệm`, `Mở So sánh`, `Reset tất cả`) đọc từ file UTF-8 không BOM -> `exitCode === 0`, stdout không mojibake, đồng thời bảo toàn đúng `exitCode` khác `0` từ cmdlet/native binary.
   - `runAcceptanceChecks` khi có `2/3` AC pass -> `verifyNode.errorDetails` chỉ chứa đúng `1` lỗi AC fail, **không** chứa `"Đạt 2/3"`, và lần chạy lại sau reset sạch không cộng dồn.
   - `runReviewStage` xử lý `falsePositiveAcs` có evidence hợp lệ hội tụ sạch mà không sinh `fix-r1` ép sửa sai code; từ chối nếu không có bằng chứng file thật.
2. **Unit tests mới trong [specValidator.test.mjs](file:///c:/Apps/agy_cli_chat_bridge/tests/specValidator.test.mjs) và [harnessInline.test.mjs](file:///c:/Apps/agy_cli_chat_bridge/tests/harnessInline.test.mjs):**
   - `validateSpec` phát hiện `BRITTLE_MEGA_REGEX_AC`.
   - `collectAgentErrors` với node `verify` có 8 failed evidence + 20 tool entries trả về đúng `errorCount === 8` (không nhân đôi thành 16) và giữ `isRecovered === false` khi đang ở `G7_REVIEW` chưa sửa xong.
3. Chạy `npm run build:installer` đảm bảo typecheck 0 lỗi, 100% unit tests pass, và cập nhật `.vsix`.
