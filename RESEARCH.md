# Nghiên cứu phân tích lỗi phiên Team AI (`run-1798816310123`) & Đề xuất cải tiến

## 1. Tổng quan phiên chạy

- **Run ID:** `run-1798816310123` (log chi tiết tại [debug.md](file:///c:/Apps/agy_cli_chat_bridge/.agy-run/run-1798816310123/debug.md))
- **Mục tiêu:** Liệt kê toàn bộ 9 tệp mã nguồn dài >1.000 dòng (tổng >31.700 dòng) và tái cấu trúc thành module dùng chung, không thay đổi tính năng/hành vi.
- **Quy mô thực thi:** `complex_system` → `full_rigor` (`large`, score 9), chia **11 task / 4 wave**, chạm tới **52 file**.
- **Thời gian & Token:** `24m16s`, tổng `2.128.366` tokens (`in=1.566.853`, `out=561.513`, `cache=13.329.725`, `thought=100.822`).
- **Policy hiện hành:** `workspaceFiles=true`, `outsideFiles=true`, `allowEdit=true`, `allowDelete=true`, `db=readwrite`, `turbo=true`.
- **Kết quả dừng:** `WAITING_USER` tại `specRound=2`, `reviewRound=0/3`. 8/11 task hoàn tất (`T1`, `T2`, `T3`, `T4`, `T5`, `T6`, `T7`, `T10`); `T9` bị hook chặn và leo thang `NEEDS_COORDINATOR`, kéo theo hủy ngang `T8` (đang chạy `1m32s`) và chưa chạy `T11`.

---

## 2. Phân tích chi tiết 3 nhóm lỗi đã gặp

### Nhóm 1: `HARNESS_GUARD` chặn 2 lệnh ở bước read-only `spec-r2`

- **Bằng chứng thực tế:** [spec-r2.ndjson](file:///c:/Apps/agy_cli_chat_bridge/.agy-run/run-1798816310123/reports/spec-r2.ndjson) (`step_index: 63` và `step_index: 65`) và hook [agy-harness-guard.js](file:///c:/Apps/agy_cli_chat_bridge/.agents/scripts/agy-harness-guard.js#L770-L773).
- **Diễn biến:**
  1. Ở vòng kiểm tra thiết kế đầu tiên (`spec-skeptic-r1`), reviewer phát hiện `AC9.2` có lỗi cú pháp PowerShell (`ParserError`) và `AC1.1` dùng `Test-Path` luôn trả exit 0.
  2. Sang `spec-r2` (stage read-only), model muốn tự kiểm tra cú pháp các lệnh AC trước khi khóa `spec.json` nên đã thử:
     - **Step 63:** Tạo tệp tạm `.ps1` bằng `[System.IO.File]::WriteAllText($tmp, $c1)` rồi gọi `powershell -...` → bị `HARNESS_GUARD` chặn đúng vì vi phạm `SHELL_EDIT_REGEX` ở stage read-only.
     - **Step 65:** Bỏ ghi file tạm nhưng ghép chuỗi PowerShell nhiều dòng/lồng `powershell -Command` chứa chuỗi lệnh kiểm tra → vẫn bị rule `SHELL_EDIT_REGEX` / `NESTED_SHELL_WRAPPER_REGEX` chặn ở dòng [agy-harness-guard.js:L771-L772](file:///c:/Apps/agy_cli_chat_bridge/.agents/scripts/agy-harness-guard.js#L771-L772).
- **Nguyên nhân gốc & đánh giá:**
  - `HARNESS_GUARD` đang hoạt động **đúng mục tiêu bảo vệ** giai đoạn read-only (`spec-r*`), không phải bug làm lỏng bảo mật.
  - Điểm thiếu nằm ở **prompt của `spec-r*`**: chưa hướng dẫn cách kiểm tra cú pháp PowerShell thuần in-memory mà không ghi file tạm hay gọi shell lồng nhau (ví dụ dùng `[System.Management.Automation.Language.Parser]::ParseInput(...)`). Hệ quả là model tốn 2 lượt tool call vô ích.

---

### Nhóm 2: `edit_file` báo `no edits were applied` (overlapping Target) ở `verifyAndReviewStages.ts` và hiển thị trùng 2 dòng trên UI

- **Triệu chứng trên UI:**
  - `edit_file: src/orchestrator/scheduler/ve (no edits were applied; fix these and send all the edits again: - edit 4's Target is inside edit 2's Target (line 257); make edit 4's chang`
  - `edit_file: src/orchestrator/scheduler/verifyAndReviewStages.ts (no edits were applied; fix these and send all the edits again: - edit 4's Target is inside edit 2's Target (line 257); make edit 4's change in edit 2's Replacement and remove edit )`
- **Nguyên nhân gốc (2 tầng):**
  1. **Ở phía model (tạm thời, đã tự sửa):** Khi tách `dagScheduler.ts` (task `T7`), model truyền 2 mục `Edits` chồng lấn nhau (`edit 4`'s `Target` nằm bên trong `edit 2`'s `Target`). Tool `edit_file` từ chối nguyên tử (không áp dụng chỉnh sửa nào). Ngay bước kế tiếp, model tự gộp lại và hoàn tất `T7` sạch sẽ (`8 file`).
  2. **Ở phía extension (lỗi hiển thị & dedup thật):**
     - **Thiếu lọc lỗi tự phục hồi:** `getNodeErrorInfo()` tại [graphModel.ts](file:///c:/Apps/agy_cli_chat_bridge/webview/harness/graphModel.ts#L269) chưa đưa mẫu `/no edits were applied/i` của `edit_file` vào nhóm lỗi thao tác tạm thời đã tự phục hồi khi phía sau vẫn có tool chạy tiếp.
     - **Nhân đôi thành 2 dòng lỗi cho 1 lần gọi tool:** `activityLog` ưu tiên giữ hậu tố `(errorMessage)` trong giới hạn 180 ký tự nên cắt ngắn đường dẫn thành `src/orchestrator/scheduler/ve`, trong khi `node.tools` giữ nguyên đường dẫn đầy đủ `src/orchestrator/scheduler/verifyAndReviewStages.ts`. Do 2 chuỗi khác nhau ở phần path, `pushUnique()` không thể khử trùng (dedup), dẫn đến hiển thị 2 dòng lỗi giống hệt nhau.

---

### Nhóm 3: `HARNESS_GUARD` chặn `Remove-Item` ghép chuỗi ở `T9` → leo thang `NEEDS_COORDINATOR` → dừng toàn bộ run & hủy ngang `T8`

- **Bằng chứng thực tế:**
  - [T9.ndjson](file:///c:/Apps/agy_cli_chat_bridge/.agy-run/run-1798816310123/reports/T9.ndjson) (`step_index: 24`)
  - [agy-harness-guard.js](file:///c:/Apps/agy_cli_chat_bridge/.agents/scripts/agy-harness-guard.js#L404-L535) (`validateHarnessLiteralDeleteCommand()`) và [agy-harness-guard.js:L774-L785](file:///c:/Apps/agy_cli_chat_bridge/.agents/scripts/agy-harness-guard.js#L774-L785)
  - [waveExecution.ts:L490-L493](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/waveExecution.ts#L490-L493) (`isControlPlaneGuard`)
- **Phân tích nguyên nhân 3 tầng:**
  1. **Cú pháp lệnh từ worker:** `T9` có đầy đủ quyền (`allowDelete=true`) và `tests/harnessInline.test.mjs` nằm hợp lệ trong `ownedPaths`. Tuy nhiên, `T9` ghép `Remove-Item -LiteralPath 'tests/harnessInline.test.mjs'; node --test ...; $testExit = $LASTEXITCODE; ... $(Test-Path ...); $hits = ...` vào **cùng 1 lệnh `run_command`**.
  2. **Thiết kế chặt quá mức trong `validateHarnessLiteralDeleteCommand()`:** Hàm kiểm tra ở [agy-harness-guard.js:L404-L484](file:///c:/Apps/agy_cli_chat_bridge/.agents/scripts/agy-harness-guard.js#L404-L484) từ chối **toàn bộ lệnh** nếu:
     - Có bất kỳ pipeline `|`, subexpression `$(...)`, hoặc xuống dòng nào ở bất kỳ đâu trong lệnh.
     - Có bất kỳ segment nào đứng sau `;` / `&&` nằm ngoài danh sách trắng cố định (`remove-item`/`rm`/`del`/`git rm`/`write-host`/`write-output`/`echo`/`test-path`/`git status`).
     - Vì thế, dù bản thân `Remove-Item -LiteralPath 'tests/harnessInline.test.mjs'` hoàn toàn hợp lệ, việc ghép thêm lệnh test `node --test` và biến `$testExit` ở phía sau khiến cả lệnh bị chặn với thông báo gây hiểu nhầm: *"only permits explicit literal Remove-Item/rm/del/git rm on assigned ownedPaths"*.
  3. **Phản ứng dây chuyền quá nặng (Escalation & Turbo Guard):**
     - `T9` tuân thủ đúng quy tắc `worker-execute` (không retry lệnh bị hook từ chối) nên trả về `NEEDS_COORDINATOR`.
     - Trong [waveExecution.ts:L490-L493](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/waveExecution.ts#L490-L493), `isControlPlaneGuard` dùng regex quá rộng (chứa `/HARNESS_GUARD/i`), coi **mọi** thông báo có chữ `HARNESS_GUARD` đều là vi phạm control-plane (ngang hàng với việc sửa `.agy-run/` hay `.git/`).
     - Hệ quả: Chế độ Turbo không thể tự xử lý/nhắc retry, toàn bộ wave dừng lại, `T8` (đang chạy song song được `1m32s`) bị hủy ngang (`stopped`, mất công sức), và run rơi vào `WAITING_USER`.
- **Bằng chứng xác nhận hướng khắc phục:** Ở lượt chạy thứ 2 của `T9` (trong cùng [T9.ndjson](file:///c:/Apps/agy_cli_chat_bridge/.agy-run/run-1798816310123/reports/T9.ndjson)), ngay khi tách riêng `Remove-Item -LiteralPath 'tests/harnessInline.test.mjs'` thành lệnh đơn lập, lệnh đã thực thi thành công ngay (`exitCode: 0`) và 19/19 test pass.

---

## 3. Đề xuất phương án cải tiến theo mức độ ưu tiên

### P0 — Xử lý dứt điểm lỗi dừng wave do `Remove-Item` ghép chuỗi (làm trước)

1. **Cải tiến `validateHarnessLiteralDeleteCommand()` trong [agy-harness-guard.js](file:///c:/Apps/agy_cli_chat_bridge/.agents/scripts/agy-harness-guard.js#L404-L484):**
   - Tách lệnh thành từng segment top-level (theo `;`, `&&` ngoài quotes) trước khi kiểm tra cấm pipe/`$(...)` trên toàn chuỗi.
   - Chỉ áp dụng quy tắc literal-path nghiêm ngặt (không biến, không wildcard, không `-Recurse`, không pipe/subexpression, bắt buộc nằm trong `ownedPaths`) cho **riêng các segment thực hiện thao tác xóa**.
   - Với các segment không phải xóa (ví dụ `node --test ...`, `Write-Host`, `Select-String`, gán biến đếm `$testExit`), cho phép đi kèm nếu `classifyCommandOps(seg).hasAnyMutatingOp === false` (và không chứa redirection/encoded/iex).
   - Đồng thời cải thiện thông báo deny chỉ rõ lý do thực tế (cú pháp ghép chuỗi vs file ngoài `ownedPaths` vs thiếu quyền `DELETE`) và gợi ý tách lệnh đơn `Remove-Item -LiteralPath '<path>'`.
2. **Cập nhật quy tắc [worker-execute/SKILL.md](file:///c:/Apps/agy_cli_chat_bridge/.agents/skills/worker-execute/SKILL.md) và prompt worker:**
   - Quy định rõ: khi xóa file trong task Harness, luôn gọi `Remove-Item -LiteralPath '<file>'` thành một lệnh `run_command` **độc lập**, không ghép chung với lệnh test, pipe hay biến PowerShell.
   - Phân biệt 2 tình huống khi bị hook deny: nếu bị chặn do **thiếu quyền `DELETE`, ngoài `ownedPaths`, secret, hoặc control-plane** thì dừng và leo thang `NEEDS_COORDINATOR`; nếu chỉ bị chặn do **ghép chuỗi cú pháp** với thao tác đọc/test thì được phép tự tách lệnh xóa đơn lẻ để chạy lại đúng 1 lần trước khi leo thang.
3. **Thu hẹp `isControlPlaneGuard` trong [waveExecution.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/waveExecution.ts#L490):**
   - Không gom mọi lỗi có từ khóa `HARNESS_GUARD` thành vi phạm control-plane. Chỉ khóa cứng khi thực sự chạm tới `.agy-run/`, `.git/`, file secret, hoặc vượt ngoài `ownedPaths`/thiếu quyền `DELETE`; các lỗi cú pháp shell ghép chuỗi nên cho phép phản hồi sửa cú pháp thay vì hủy ngang các worker anh em đang chạy song song.

### P1 — Nâng độ chính xác hiển thị lỗi trên UI

1. **Lọc lỗi `edit_file` tự phục hồi trong [graphModel.ts](file:///c:/Apps/agy_cli_chat_bridge/webview/harness/graphModel.ts#L269):**
   - Bổ sung mẫu `/no edits were applied/i` vào điều kiện lọc transient self-recovered tool errors trong `getNodeErrorInfo()` khi phía sau node vẫn còn tool thực thi tiếp (tránh gây nhiễu khi model tự sửa lại payload `Edits` thành công ở bước kế).
2. **Khử trùng thông minh giữa `activityLog` và `node.tools`:**
   - Không so khớp tuyệt đối chuỗi đã bị cắt 180 ký tự. Thay vào đó dedup theo khóa chuẩn hóa `(toolName, normalizedErrorPrefix)` hoặc đối chiếu prefix đường dẫn đã cắt của `activityLog` với `target` đầy đủ của `node.tools`, bảo đảm 1 lần gọi tool lỗi chỉ xuất hiện tối đa **1 dòng** trên bảng `Lỗi (N)`.

### P2 — Tối ưu bước thiết kế read-only (`spec-r*`)

1. **Bổ sung hướng dẫn validate cú pháp PowerShell in-memory vào prompt `spec-r*`:**
   - Nhắc rõ trong prompt của `specWriter` (`spec-r*`): khi cần kiểm tra cú pháp lệnh AC PowerShell ở chế độ read-only, tuyệt đối không tạo file `.ps1` tạm hay gọi shell lồng `powershell -Command`; hãy dùng `[System.Management.Automation.Language.Parser]::ParseInput('<cmd>', [ref]$null, [ref]$errs)` để kiểm tra thuần in-memory.

---

## 4. Kết luận & Phạm vi file dự kiến chạm khi triển khai

- Cả 3 nhóm lỗi trong `run-1798816310123` đều **không phải lỗi mất dữ liệu hay hỏng mã nguồn**:
  - Nhóm 1 là hook bảo vệ read-only đúng thiết kế (chỉ cần cải thiện hướng dẫn prompt).
  - Nhóm 2 là lỗi thao tác tự phục hồi của model bị hiển thị lặp 2 dòng do lệch cắt chuỗi giữa `activityLog` và `node.tools`.
  - **Nhóm 3 là điểm nghẽn nghiêm trọng nhất** gây dừng toàn bộ run và hủy ngang task song song `T8`, do sự cộng hưởng giữa giới hạn cứng của `validateHarnessLiteralDeleteCommand()`, quy tắc không retry quá rộng, và regex `isControlPlaneGuard`.
- **Phạm vi file dự kiến chỉnh sửa nếu triển khai:**
  - `.agents/scripts/agy-harness-guard.js` (P0)
  - `.agents/skills/worker-execute/SKILL.md` (P0)
  - `src/orchestrator/scheduler/waveExecution.ts` (P0)
  - `webview/harness/graphModel.ts` (P1)
  - `src/orchestrator/scheduler/specAndPlanStages.ts` / `src/orchestrator/scheduler/stagePrompts.ts` (P2)
  - Các unit test tương ứng (`tests/harnessGuard.commands.test.mjs`, `tests/harnessInline.ui.test.mjs`, `tests/dagScheduler.test.mjs`).
- **Ghi chú:** Bước này chỉ nghiên cứu và ghi báo cáo vào [RESEARCH.md](file:///c:/Apps/agy_cli_chat_bridge/RESEARCH.md), **chưa chỉnh sửa bất kỳ tệp mã nguồn nào**.
