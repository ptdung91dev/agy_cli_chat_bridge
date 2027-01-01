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
     - **Step 65:** Bỏ ghi file tạm nhưng ghép chuỗi PowerShell nhiều dòng (nội dung cuối dòng bị NDJSON cắt cụt tại `ReadAllLines($_.FullNa…`). Do log cắt đuôi nên chưa khẳng định tuyệt đối token nào ở phần sau kích hoạt deny; nguyên nhân khả dĩ nhất là lệnh con gọi lồng `powershell -Command` hoặc thao tác ghi/xóa bên trong phần bị cắt (`SHELL_EDIT_REGEX` / `NESTED_SHELL_WRAPPER_REGEX` tại [agy-harness-guard.js:L770-L773](file:///c:/Apps/agy_cli_chat_bridge/.agents/scripts/agy-harness-guard.js#L770-L773)).
- **Nguyên nhân gốc & đánh giá:**
  - `HARNESS_GUARD` đang hoạt động **đúng mục tiêu bảo vệ** giai đoạn read-only (`spec-r*`), không phải bug làm lỏng bảo mật.
  - Điểm thiếu nằm ở **prompt của `spec-r*`** tại [specAndPlanStages.ts:L336-L362](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/specAndPlanStages.ts#L336-L362): chưa hướng dẫn cách kiểm tra cú pháp PowerShell thuần in-memory bằng `[System.Management.Automation.Language.Parser]::ParseInput(...)` mà không ghi file tạm hay gọi shell lồng nhau. Hệ quả là model tốn 2 lượt tool call vô ích.
  - *Đã kiểm chứng thực tế bằng `classifyCommandOps()` trong `.agents/scripts/agy-harness-guard.js`*: cả 3 dạng gọi `Parser::ParseInput(...)` (kể cả khi chuỗi AC bên trong `'...'` hoặc here-string `@'...'@` chứa `Remove-Item x > y`) đều trả về `hasEdit=false, hasDelete=false, nestedEdit=false, nestedDel=false`, tức **an toàn 100% ở stage read-only**.

---

### Nhóm 2: `edit_file` báo `no edits were applied` (overlapping Target) ở `verifyAndReviewStages.ts` và hiển thị trùng 2 dòng trên UI

- **Triệu chứng trên UI:**
  - `edit_file: src/orchestrator/scheduler/ve (no edits were applied; fix these and send all the edits again: - edit 4's Target is inside edit 2's Target (line 257); make edit 4's chang`
  - `edit_file: src/orchestrator/scheduler/verifyAndReviewStages.ts (no edits were applied; fix these and send all the edits again: - edit 4's Target is inside edit 2's Target (line 257); make edit 4's change in edit 2's Replacement and remove edit )`
- **Nguyên nhân gốc (2 tầng):**
  1. **Ở phía model (tạm thời, đã tự sửa):** Khi tách `dagScheduler.ts` (task `T7`), model truyền 2 mục `Edits` chồng lấn nhau (`edit 4`'s `Target` nằm bên trong `edit 2`'s `Target`). Tool `edit_file` từ chối nguyên tử (không áp dụng chỉnh sửa nào). Ngay bước kế tiếp, model tự gộp lại và hoàn tất `T7` sạch sẽ (`8 file`).
  2. **Ở phía extension (lỗi hiển thị & dedup thật):**
     - **Thiếu lọc lỗi tự phục hồi:** `getNodeErrorInfo()` tại [graphModel.ts:L269-L416](file:///c:/Apps/agy_cli_chat_bridge/webview/harness/graphModel.ts#L269-L416) (cụ thể nhánh `isTransientSelfRecovered` ở `L353-L370`) chưa đưa mẫu `/no edits were applied/i` của `edit_file` vào nhóm lỗi thao tác tạm thời đã tự phục hồi khi phía sau vẫn có tool chạy tiếp.
     - **Nhân đôi thành 2 dòng lỗi cho 1 lần gọi tool (cơ chế cắt chuỗi chính xác):** Tại `createWorkerEventHandler()` ([agentState.ts:L516-L562](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/agentState.ts#L516-L562)), `toolErrMsg` dài tối đa `180` ký tự, sau đó công thức `${summary.slice(0, Math.max(40, 180 - suffix.length))}${suffix}` bị `180 - suffix.length < 0` nên `Math.max(40, ...)` ép giữ đúng 40 ký tự đầu của `summary` (`edit_file: src/orchestrator/scheduler/ve`) rồi `.slice(0, 180)` cắt mất đuôi lỗi. Trong khi đó `node.tools` giữ nguyên đường dẫn đầy đủ `src/orchestrator/scheduler/verifyAndReviewStages.ts`. Do 2 chuỗi khác nhau ở phần path, `pushUnique()` (`graphModel.ts:L271-L275`) không thể khử trùng (dedup), dẫn đến hiển thị 2 dòng lỗi giống hệt nhau.

---

### Nhóm 3: `HARNESS_GUARD` chặn `Remove-Item` ghép chuỗi ở `T9` → leo thang `NEEDS_COORDINATOR` → dừng toàn bộ run & hủy ngang `T8`

- **Bằng chứng thực tế:**
  - [T9.ndjson](file:///c:/Apps/agy_cli_chat_bridge/.agy-run/run-1798816310123/reports/T9.ndjson) (`step_index: 24`)
  - [agy-harness-guard.js](file:///c:/Apps/agy_cli_chat_bridge/.agents/scripts/agy-harness-guard.js#L404-L619) (`validateHarnessLiteralDeleteCommand()`) và [agy-harness-guard.js:L774-L785](file:///c:/Apps/agy_cli_chat_bridge/.agents/scripts/agy-harness-guard.js#L774-L785)
  - [waveExecution.ts:L490-L493](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/waveExecution.ts#L490-L493) (`isControlPlaneGuard`)
- **Phân tích nguyên nhân 3 tầng:**
  1. **Cú pháp lệnh từ worker:** `T9` có đầy đủ quyền (`allowDelete=true`) và `tests/harnessInline.test.mjs` nằm hợp lệ trong `ownedPaths`. Tuy nhiên, `T9` ghép `Remove-Item -LiteralPath 'tests/harnessInline.test.mjs'; node --test ...; $testExit = $LASTEXITCODE; ... $(Test-Path ...); $hits = ...` vào **cùng 1 lệnh `run_command`**.
  2. **Thiết kế chặt quá mức trong `validateHarnessLiteralDeleteCommand()`:** Hàm kiểm tra ở [agy-harness-guard.js:L404-L619](file:///c:/Apps/agy_cli_chat_bridge/.agents/scripts/agy-harness-guard.js#L404-L619) từ chối **toàn bộ lệnh** nếu:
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

1. **Cải tiến `validateHarnessLiteralDeleteCommand()` trong [agy-harness-guard.js](file:///c:/Apps/agy_cli_chat_bridge/.agents/scripts/agy-harness-guard.js#L404-L619):**
   - Tách lệnh thành từng segment top-level (theo `;`, `&&` ngoài quotes) trước khi kiểm tra cấm pipe/`$(...)` trên toàn chuỗi; bộ tách **bắt buộc theo dõi `braceDepth` (`{}`), `parenDepth` (`()`), nháy đơn thoát kiểu PowerShell (`''`), và dấu backtick (`` ` ``)** để các khối đọc/kiểm thử như `foreach ($f in ...) { ...; ... }` (đúng trường hợp lệnh thật của `T9`) không bị tách cắt ngang giữa khối.
   - Chỉ áp dụng quy tắc literal-path nghiêm ngặt (không biến `$var`, không wildcard `*`/`?`, không `-Recurse`, không pipe/subexpression, bắt buộc nằm trong `ownedPaths`) cho **riêng các segment thực hiện thao tác xóa**.
   - Với các segment không phải xóa (ví dụ `node --test ...`, `Write-Host`, `Select-String`, gán biến đếm `$testExit`), chỉ cho phép đi kèm nếu đồng thời thỏa **tất cả** ràng buộc an toàn sau:
     - `classifyCommandOps(seg).hasAnyMutatingOp === false` (không ghi file, không xóa ngầm, không `node -e`/`python -c` ghi file).
     - Không có chuyển hướng `>`/`>>`, `ENCODED_SHELL_REGEX`, hay `DYNAMIC_EVAL_SHELL_REGEX` (`iex`/`Invoke-Expression`).
     - **Chốt chặn bảo mật bắt buộc (phát hiện từ `double-check-research` vòng 2):** CẤM mọi segment đổi thư mục làm việc (`cd`, `sl`, `Set-Location`, `Push-Location`, `pushd`, `Pop-Location`, `popd`, `chdir`) đứng trước hoặc xen giữa segment xóa (thực nghiệm cho thấy `classifyCommandOps("cd ..; Remove-Item -LiteralPath 'secret.txt'")` trả `hasEdit=false, hasDelete=true`, nếu không chặn `cd`/`Set-Location` thì có thể lệch `baseCwd` để xóa file ngoài workspace!).
   - Chỉ mở rộng kiểm tra sau khi giữ nguyên chốt `ops.hasDeleteOp && !ops.hasEditOp` tại `agy-harness-guard.js:L774` (do đó `Remove-Item ...; Write-Host "x" > out.txt` vẫn bị chặn vì `hasEditOp=true`).
   - Đồng thời cải thiện thông báo deny chỉ rõ lý do thực tế (cú pháp ghép chuỗi vs đổi thư mục vs file ngoài `ownedPaths` vs thiếu quyền `DELETE`) và gợi ý tách lệnh đơn `Remove-Item -LiteralPath '<path>'`.
2. **Cập nhật quy tắc [worker-execute/SKILL.md](file:///c:/Apps/agy_cli_chat_bridge/.agents/skills/worker-execute/SKILL.md) và prompt worker:**
   - Quy định rõ: khi xóa file trong task Harness, luôn gọi `Remove-Item -LiteralPath '<file>'` thành một lệnh `run_command` **độc lập**, không ghép chung với lệnh test, pipe hay biến PowerShell.
   - Phân biệt 2 tình huống khi bị hook deny: nếu bị chặn do **thiếu quyền `DELETE`, ngoài `ownedPaths`, secret, hoặc control-plane** thì dừng và leo thang `NEEDS_COORDINATOR`; nếu chỉ bị chặn do **ghép chuỗi cú pháp** với thao tác đọc/test thì được phép tự tách lệnh xóa đơn lẻ để chạy lại đúng 1 lần trước khi leo thang.
3. **Thu hẹp `isControlPlaneGuard` trong [waveExecution.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/waveExecution.ts#L490):**
   - Không gom mọi lỗi có từ khóa `HARNESS_GUARD` thành vi phạm control-plane. Chỉ khóa cứng khi thực sự chạm tới `.agy-run/`, `.git/`, file secret, **vượt ngoài `ownedPaths` / `outside workspace` / `reserved for another task`**, hoặc **thiếu quyền `DELETE`** (tránh lỗ hổng Turbo tự duyệt nhầm vi phạm phạm vi). Các lỗi cú pháp shell ghép chuỗi (`only permits explicit literal` / `without pipelines`) được phép phản hồi sửa cú pháp thay vì hủy ngang các worker anh em đang chạy song song; khi Turbo tự retry các lỗi cú pháp này, cần chèn thêm 1 dòng gợi ý vào prompt retry (nhắc rõ chạy `Remove-Item -LiteralPath '<path>'` thành lệnh độc lập) để worker không lặp lại cùng lệnh ghép chuỗi cũ.

### P1 — Nâng độ chính xác hiển thị lỗi trên UI

1. **Lọc lỗi `edit_file` tự phục hồi trong [graphModel.ts:L353-L370](file:///c:/Apps/agy_cli_chat_bridge/webview/harness/graphModel.ts#L353-L370):**
   - Bổ sung mẫu `/no edits were applied/i` vào điều kiện `isTransientSelfRecovered` trong `getNodeErrorInfo()` **chỉ khi `idx < toolsList.length - 1`** (tức phía sau node vẫn có tool thực thi tiếp). **Bắt buộc giữ nguyên lỗi** nếu `edit_file` thất bại là tool cuối cùng (`idx === toolsList.length - 1`) trên node `failed`.
2. **Khử trùng thông minh giữa `activityLog` và `node.tools`:**
   - Không so khớp tuyệt đối chuỗi đã bị cắt 180 ký tự. Thay vào đó dedup theo cặp `(toolName, normalizedErrorPrefix)` hoặc kiểm tra `remainingToolErrors` trùng `(name, errorMessage)` với `activityLog` (kể cả khi đường dẫn bị cắt ở `agentState.ts:L555-L561`), bảo đảm 1 lần gọi tool lỗi chỉ xuất hiện tối đa **1 dòng** trên bảng `Lỗi (N)`.

### P2 — Tối ưu bước thiết kế read-only (`spec-r*`)

1. **Bổ sung hướng dẫn validate cú pháp PowerShell in-memory vào prompt `spec-r*` ([specAndPlanStages.ts:L344-L361](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/specAndPlanStages.ts#L344-L361)):**
   - Nhắc rõ trong prompt của `specWriter` (`spec-r*`): khi cần kiểm tra cú pháp lệnh AC PowerShell ở chế độ read-only, tuyệt đối không tạo file `.ps1` tạm hay gọi shell lồng `powershell -Command`; hãy dùng `[System.Management.Automation.Language.Parser]::ParseInput('<cmd>', [ref]$null, [ref]$errs)` (hoặc here-string `@'...'@` nếu lệnh chứa dấu nháy đơn) để kiểm tra thuần in-memory.

---

## 4. Kết luận, Ma trận Kiểm thử & Phạm vi file (sau refactor `d253200`)

- Cả 3 nhóm lỗi trong `run-1798816310123` đều **không phải lỗi mất dữ liệu hay hỏng mã nguồn**:
  - Nhóm 1 là hook bảo vệ read-only đúng thiết kế (chỉ cần cải thiện hướng dẫn prompt).
  - Nhóm 2 là lỗi thao tác tự phục hồi của model bị hiển thị lặp 2 dòng do lệch cắt chuỗi giữa `activityLog` (`agentState.ts:L555-L561`) và `node.tools`.
  - **Nhóm 3 là điểm nghẽn nghiêm trọng nhất** gây dừng toàn bộ run và hủy ngang task song song `T8`, do sự cộng hưởng giữa giới hạn cứng của `validateHarnessLiteralDeleteCommand()`, quy tắc không retry quá rộng, và regex `isControlPlaneGuard`.
- **Phạm vi file dự kiến chỉnh sửa & ma trận unit test (đã đồng bộ đường dẫn sau refactor `d253200`):**
  - `.agents/scripts/agy-harness-guard.js` (P0) → kiểm thử tại `tests/harnessGuard.commands.test.mjs`:
    - Cho phép: `Remove-Item -LiteralPath 'tests/a.mjs'; node --test tests/b.mjs; $testExit = $LASTEXITCODE`.
    - Chặn (security): `cd ..; Remove-Item -LiteralPath 'secret.txt'`, `Set-Location C:\Windows; Remove-Item -LiteralPath 'foo.txt'`, `Remove-Item -LiteralPath 'tests/a.mjs'; Write-Host "x" > out.txt`, xóa ngoài `ownedPaths`, xóa khi `allowDelete=false`.
    - Cho phép (read-only stage): `Parser::ParseInput('Remove-Item x > y', [ref]$null, [ref]$errs)`.
  - `.agents/skills/worker-execute/SKILL.md` (P0)
  - `src/orchestrator/scheduler/waveExecution.ts` (P0) → kiểm thử tại `tests/dagScheduler.stages.test.mjs`:
    - `isControlPlaneGuard` vẫn chặn auto-approve khi chạm `.agy-run/`, `.git/`, secret, `outside workspace`, hoặc `outside ownedPaths`, nhưng không khóa cứng toàn wave với lỗi cú pháp ghép chuỗi xóa file hợp lệ.
  - `webview/harness/graphModel.ts` (P1) & `src/orchestrator/scheduler/agentState.ts` (P1) → kiểm thử tại `tests/harnessInline.ui.test.mjs`:
    - Suppress `edit_file` `no edits were applied` khi nằm giữa chừng (`idx < toolsList.length - 1`), giữ nguyên khi là tool cuối trên node `failed`, và dedup đúng giữa đường dẫn rút gọn trong `activityLog` với đường dẫn đầy đủ trong `node.tools`.
  - `src/orchestrator/scheduler/specAndPlanStages.ts` (P2) → kiểm thử tại `tests/dagScheduler.stages.test.mjs`:
    - Xác nhận prompt `spec-r*` chứa hướng dẫn `Parser::ParseInput` thuần in-memory.
- **Lịch sử kiểm chứng `double-check-research`:**
  - **Vòng 1 (Accuracy Audit):** Đính chính range `validateHarnessLiteralDeleteCommand()` (`L404-L619`), chính xác hóa `step 65` bị cắt log, cập nhật đường dẫn test mới sau refactor `d253200` (`dagScheduler.core/stages/reportsAndQa.test.mjs`), và chỉ rõ công thức cắt `Math.max(40, 180 - suffix.length)` tại `agentState.ts:L555-L561`.
  - **Vòng 2 (Edge-Case & Security Audit):** Bổ sung chốt chặn `cd`/`Set-Location`/`Push-Location`/`Pop-Location` trước segment xóa trong P0; thu hẹp `isControlPlaneGuard` nhưng bắt buộc giữ khóa cho `outside workspace`/`ownedPaths`/secret/`.agy-run`/`.git`; xác minh thực tế `Parser::ParseInput` trả `hasEdit=false, hasDelete=false` với `classifyCommandOps()`; chốt giữ lỗi `edit_file` khi là tool cuối cùng.
  - **Vòng 3 (Completeness & Test-Plan Audit):** Mọi mục P0/P1/P2 đều đã gắn đường dẫn thật sau `d253200`, điều kiện an toàn tường minh và test case kiểm chứng được (0 điểm mơ hồ, 0 đường dẫn cũ).
  - **Vòng 4 (Parser & Retry-Prompt Refinement):** Sửa căn lề bullet `Step 65`; bổ sung yêu cầu theo dõi `braceDepth`/`parenDepth`/`''`/backtick trong bộ tách segment của `validateHarnessLiteralDeleteCommand()` để không cắt ngang khối `foreach (...) { ... }`; bổ sung gợi ý 1 dòng trong prompt retry của `waveExecution.ts` khi Turbo tự thử lại lỗi cú pháp ghép chuỗi xóa file.
- **Ghi chú:** Quá trình này chỉ nghiên cứu và cập nhật [RESEARCH.md](file:///c:/Apps/agy_cli_chat_bridge/RESEARCH.md), **chưa chỉnh sửa bất kỳ tệp mã nguồn nào**.
