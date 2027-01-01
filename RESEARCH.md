# Nghiên cứu kiến trúc QA / Tester CLI v2 trong Harness

## 1. Bối cảnh & Hiện trạng `qa-tester` v1 (sau commit `31f6759`)

Harness hiện đã có nền tảng `qa-tester` v1 tách biệt khỏi bước kiểm tra máy 0-token (`verify`):

- **Điều phối `qa-tester`:** `runQaTesterStage()` tại [verifyAndReviewStages.ts:L31-L234](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/verifyAndReviewStages.ts#L31-L234) (`waveIndex: 85`), được gọi từ [dagScheduler.ts:L847](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L847) ngay sau `runAcceptanceChecks()` trong `G6_INTEGRATE` và **truyền `workerModel`** (cùng model với Dev).
- **Schema & điều kiện kích hoạt:** `QA_TESTER_JSON_SCHEMA` ([schemas.ts:L209-L249](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/schemas.ts#L209-L249)) và `shouldRunQaTester()` ([schemas.ts:L251](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/schemas.ts#L251)).
- **Kiểu dữ liệu:** `QaTestExecution`, `QaTestDefect`, `QaTestReport` tại [types.ts:L411](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/types.ts#L411).
- **Hiển thị & báo cáo:** Tách `isVerifyNode = node.id === "verify"` tại [graphModel.ts:L277](file:///c:/Apps/agy_cli_chat_bridge/webview/harness/graphModel.ts#L277) để `qa-tester` đọc riêng `errorDetails` (phân loại `finding` vàng cam vs `error` đỏ khi crash), và ghi tóm tắt QA vào `buildRunFinalReport()` / `buildDebugLogMarkdown()` tại [runReport.ts:L217-L231](file:///c:/Apps/agy_cli_chat_bridge/src/shared/runReport.ts#L217-L231) và [runReport.ts:L523-L531](file:///c:/Apps/agy_cli_chat_bridge/src/shared/runReport.ts#L523-L531).

### Phân vai 4 tầng kiểm soát chất lượng trong Harness

| Tầng | Agent / Bước | Bản chất | Chi phí |
| --- | --- | --- | --- |
| 1 | `verify` (`G6_INTEGRATE`) | Chạy máy 0-token (`static` / `command` từ `spec.json`) | 0 token |
| 2 | `qa-tester` (`G6_INTEGRATE`, `waveIndex: 85`) | CLI con kiểm thử hành vi, repro end-to-end, edge-case & hồi quy | Thấp - TB |
| 3 | `code_reviewer` (`G7_REVIEW`) | Static review đa lăng kính (logic, regression, safety, spec) | TB |
| 4 | `final-acceptor` (`G8_ACCEPT`) | Nghiệm thu tổng 3 tầng đối chiếu yêu cầu gốc | Thấp - TB |

---

## 2. Phân tích 7 khoảng trống (Gaps) của `qa-tester` v1

### Gap 1: Chỉ mang tính tham khảo (Advisory-only) & thiếu vòng Re-test
- Tại [verifyAndReviewStages.ts:L466](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/verifyAndReviewStages.ts#L466), điều kiện hội tụ của `runReviewStage()` chỉ là:
  `if (blocking.length === 0 && !machineFailed)`
- Hệ quả: nếu `qa-tester` trả `verdict: "FAIL"` kèm `blocker`/`major` defect nhưng `code_reviewer` bỏ sót hoặc đánh giá nhẹ hơn, run vẫn có thể đi thẳng sang `COMPLETED` dù test hành vi đã fail. Cơ chế duy nhất đưa lỗi QA vào vòng sửa hiện nay là **nhờ Reviewer chép lại** vào `findings` qua câu nhắc trong prompt (`qaSummaryBlock`), tức phụ thuộc hoàn toàn vào LLM thứ hai.
- Sau khi `fix-r*` sửa file, hệ thống chỉ xóa `state.qaReport = undefined` ([verifyAndReviewStages.ts:L652](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/verifyAndReviewStages.ts#L652)); `reconcileStateForContinue()` cũng xóa khi có task requeue ([agentState.ts:L813](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/agentState.ts#L813)). Vì `runQaTesterStage()` chỉ nằm ở `G6` trong `driveRun()`, **QA chỉ chạy lại khi vòng auto-continue quay về G6**, không có re-test trong lòng `runReviewStage()` để xác minh lỗi QA thực sự đã hết.

### Gap 2: Thuần read-only, chưa khóa chặt bug bằng Regression Test vĩnh viễn
- `qa-tester` v1 bị khóa `ownedPaths: ["read-only"]` nên chỉ chạy script tạm (`node -e`, `dotnet test`, ...) mà không thể bổ sung test case vào thư mục `tests/**` của dự án để chống tái phát (regression) về sau.

### Gap 3: Thiếu skill chuyên biệt `.agents/skills/qa-tester/SKILL.md` & chiến lược theo Stack
- Hiện `.agents/skills/` đã có `auto-dev`, `converge-review`, `final-accept`, `spec-and-verify`, `worker-execute`, nhưng **chưa có `qa-tester`**.
- Prompt trong `runQaTesterStage()` còn chung chung, chưa dựa vào `ProjectFingerprint` để chọn chiến lược kiểm thử đúng stack (Next.js/Web, .NET/C#, VS Code Extension, Python), chưa có quy tắc chạy test mục tiêu trước (tránh chạy full suite tốn 6-10 phút) và chưa có quy tắc dọn tiến trình/server tạm khi test xong.

### Gap 4: Thiếu Anti-Hallucination Guard (chưa xác thực QA có chạy lệnh thật)
- Chưa có bước kiểm chứng chéo giữa `qaReport.testsRun` và lệnh đã thực thi thật. Nếu LLM "test miệng" (tự suy diễn `passed: true` mà không chạy lệnh nào), Harness hiện không phát hiện được.
- **Lưu ý kỹ thuật (đã kiểm chứng):** `agent.tools` bị cắt còn **20 mục cuối** (`agent.tools.splice(...)` khi `> 20` trong [agentState.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/agentState.ts)), nên đếm `run_command` từ `qaNode.tools` sẽ **sai lệch với phiên QA dài**. Phải đếm tăng dần ngay trong `createWorkerEventHandler()` (bộ đếm `executedCommandCount` trên node) hoặc đọc `reports/qa-tester.ndjson`.

### Gap 5: Thiếu Test Matrix bàn giao từ `G1_SPEC`
- `RunSpec` chưa có trường `qaScenarios?: string[]` liệt kê rõ các kịch bản kiểm thử quan trọng (happy path, negative/boundary cases, regression areas) từ pha thiết kế, khiến `qa-tester` phải tự đoán trọng tâm kiểm thử.

### Gap 6: Lựa chọn model & tối ưu token chưa phân tầng
- `runQaTesterStage()` được gọi với `workerModel` ([dagScheduler.ts:L847](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/dagScheduler.ts#L847)), cùng model với Dev đã viết code nên dễ chung điểm mù tư duy.
- `shouldRunQaTester()` ([schemas.ts:L251-L268](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/schemas.ts#L251-L268)) **không xét `flowTier`** nên QA chạy đầy đủ cả với task `small`; cũng chưa có `resumeConversationId` và chưa lưu `conversationId` của QA để delta re-test.
- Chưa tận dụng `resumeConversationId` cho vòng re-test (delta re-test rẻ hơn nhiều so với khởi tạo phiên mới đọc lại toàn bộ repo).

### Gap 7: Báo cáo UI & Artifact QA còn sơ sài
- Tab **Báo cáo** ([templates.ts:L625](file:///c:/Apps/agy_cli_chat_bridge/webview/harness/templates.ts#L625)) mới chỉ nhận 1 dòng lỗi QA trong `issuesAndNotes` (khi FAIL), chưa có mục riêng **QA · Kiểm thử** hiển thị verdict, `testsRun` và `edgeCasesChecked`.
- Chưa xuất artifact riêng `.agy-run/<runId>/qa-report.md`; thanh artifact của Inspector ([templates.ts:L616-L617](file:///c:/Apps/agy_cli_chat_bridge/webview/harness/templates.ts#L616-L617)) hiện chỉ có `spec`, `plan`, `briefing`, `ledger`, `report`, `debug`.

### Ràng buộc kiến trúc đã xác nhận từ `HARNESS_GUARD` (ảnh hưởng thiết kế)
- `qa-tester` không có lease nên hook gán **lease giả `_synthetic`** (`ownedPaths: []`, `forbiddenPaths: ["**"]`) tại [agy-harness-guard.js:L285-L293](file:///c:/Apps/agy_cli_chat_bridge/.agents/scripts/agy-harness-guard.js#L285-L293); mọi ghi file/shell mutate đều bị từ chối ([L878](file:///c:/Apps/agy_cli_chat_bridge/.agents/scripts/agy-harness-guard.js#L878), [L941](file:///c:/Apps/agy_cli_chat_bridge/.agents/scripts/agy-harness-guard.js#L941)). Do đó chế độ **Test-Scoped QA Writer** (P1) bắt buộc phải xin lease thật qua `leaseManager.acquire()` với `ownedPaths` là glob test, không thể chỉ đổi prompt.
- Lệnh như `dotnet build/test` hay `npm test` vẫn chạy được (guard chỉ chặn ghi file trực tiếp bằng shell/tool), nhưng tiến trình con có thể sinh `bin/`, `obj/`, cache trong workspace; cần quy định dọn hoặc bỏ qua các thư mục build này khỏi `touchedFiles`.

---

## 3. Kiến trúc mục tiêu: QA / Tester Harness v2 (Lộ trình P0 → P3)

### P0 — Hard Gate, Delta Warm Re-test & Anti-Hallucination Guard

1. **Ràng buộc `qaReport` vào điều kiện hội tụ `G7_REVIEW` (xác định, không phụ thuộc Reviewer):**
   - Trong `runReviewStage()` ([verifyAndReviewStages.ts:L466](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/verifyAndReviewStages.ts#L466)), nếu `state.qaReport` còn defect `blocker`/`major` chưa được đánh dấu đã giải quyết, **không cho phép hội tụ** và **chèn thẳng các defect đó vào `brief` của `fix-r*`** (cạnh `blocking` của Reviewer) thay vì chỉ nhắc Reviewer chép lại.
   - Cho phép Reviewer bác bỏ defect QA qua trường mới `dismissedQaDefects: [{ id, evidence }]` trong `REVIEW_JSON_SCHEMA` ([schemas.ts:L172](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/schemas.ts#L172)); chỉ chấp nhận khi `evidence` trỏ tới file có thật trong workspace (tái dùng `filterFindingsWithEvidence`).
   - **Quy tắc đóng defect (tránh để một LLM tự bỏ qua bằng chứng của LLM khác):** defect QA chỉ được đóng theo một trong hai cách: (a) `qa-tester-rN` re-test xác nhận đã hết; hoặc (b) Reviewer bác bỏ hợp lệ bằng `dismissedQaDefects`. Riêng defect mức `blocker` **bắt buộc phải đóng bằng (a)**, không đóng bằng (b).
2. **Delta Warm Re-test (`qa-tester-r2`):**
   - Lưu `qaConversationId` (mới, optional) trên `RunState` từ `res.conversationId` của lượt QA đầu; nếu resume thất bại (session hết hạn) thì `WorkerRunner` đã tự retry phiên mới, và prompt re-test phải tự chứa đủ ngữ cảnh (danh sách defect + diff) để không phụ thuộc phiên cũ.
   - Vì `runQaTesterStage()` hiện chỉ được gọi ở `G6`, cần thêm lời gọi re-test ngay trong `runReviewStage()` sau `runAcceptanceChecks()` của mỗi vòng `fix-r*` khi `state.qaReport` đang ở trạng thái `stale` (xem vòng 3: không xóa `qaReport`, chỉ đánh dấu `stale`).
   - Sau khi `fix-r*` sửa file và `verify` (0-token) đạt, kích hoạt vòng **Delta Re-test** (`resumeConversationId = qaConversationId`) chỉ kiểm tra lại đúng các defect/test từng fail và vùng diff mới.
   - Chặn vòng lặp vô hạn bằng `maxQaRounds` (mặc định `1` cho `medium`, `2` cho `large`).
3. **Anti-Hallucination Guard (xác thực thực thi thật):**
   - Sau khi `qa-tester` trả JSON, đọc bộ đếm `executedCommandCount` (tăng dần trong `createWorkerEventHandler()` mỗi khi `run_command` chuyển `DONE`; **không dùng `qaNode.tools`** vì bị cắt còn 20 mục).
   - Nếu `testsRun.some((t) => Boolean(t.command))` nhưng `executedCommandCount === 0`, tự gắn cờ `unverifiedExecution: true` vào `QaTestReport`, hạ cảnh báo `warn` vào `ledger.md`, `review` prompt và tab `Báo cáo` (không tin tưởng mù vào `verdict: "PASS"`).

### P1 — Skill `qa-tester`, Test Matrix từ Spec & Chế độ Test-Scoped Write

1. **Tạo `.agents/skills/qa-tester/SKILL.md`:**
   - Quy định Test Pyramid (unit/repro script trước → integration → smoke E2E).
   - Hướng dẫn chọn lệnh theo `ProjectFingerprint`:
     - Node/TS/VS Code Extension: `node --test <file>`, `tsc --noEmit`, `node -e` kiểm tra hàm thuần.
     - Next.js/Web: targeted test/API check; nếu phải chạy dev server thì gắn port tạm và **luôn kill process con** trong `finally`.
     - .NET/C#: lọc test theo `--filter` hoặc lệnh mục tiêu trước khi chạy full suite `selftest` nặng.
     - Python: `pytest <path> -k <expr>`.
   - Quy tắc an toàn: đọc kỹ `RESEARCH.md` / `briefing.md`, không dùng shell redirection `>` ra `$env:TEMP`, không để lại file rác trong workspace.
2. **Bổ sung `qaScenarios?: string[]` (optional, tương thích ngược) vào `RunSpec`:**
   - `spec-r*` sinh 3-6 kịch bản trọng tâm (happy path, negative/boundary, regression).
   - `qa-tester` nhận trực tiếp danh sách này để không bỏ sót kịch bản người dùng mong đợi.
3. **Hai chế độ thực thi rõ ràng (an toàn mặc định):**
   - **Mặc định — Read-only QA (`ownedPaths: ["read-only"]`):** 0 rủi ro xung đột file, phù hợp mọi project và chạy song song an toàn.
   - **Nâng cao (tùy chọn cấu hình) — Test-Scoped QA Writer:** Chỉ cấp lease trên các đường dẫn test (`tests/**`, `**/*.test.*`, `**/*.spec.*`) khi chạy solo; `HARNESS_GUARD` vẫn **cấm tuyệt đối** `qa-tester` sửa mã nguồn sản phẩm (`src/**`, `app/**`, `lib/**`).

### P2 — Cross-Model Independence & Phân tầng độ sâu theo `flowTier`

| Tình huống (`triage` / `flowTier`) | Chiến lược QA | Model đề xuất | `maxQaRounds` |
| --- | --- | --- | --- |
| `qa_or_audit`, `docs_or_config`, `direct_execute`, chỉ sửa `.md`/`.txt` | **Skip** (0 token) | - | 0 |
| `small` (1-3 file, rủi ro thấp) | **Smoke QA** (chạy repro nhanh theo yêu cầu gốc; *hiện chưa phân tầng, đang chạy đầy đủ*) | `workerModel` (nhanh, rẻ) | 1 |
| `medium` (feature đơn / bugfix đa file) | **Standard QA** (verify + edge cases + re-test nếu fail) | `reviewerModel` (khác góc nhìn với Dev nếu khác model) | 1 |
| `large` / `autoEscalated` / kiến trúc phức tạp | **Full Cross-Model QA** (theo `qaScenarios` + regression + delta re-test) | `reviewerModel` (ưu tiên khác model với Dev) | 2 |

### P3 — Artifact `qa-report.md` & Hiển thị trực quan trên UI

1. **Xuất artifact `.agy-run/<runId>/qa-report.md`:**
   - Sinh tự động sau mỗi lượt `qa-tester` bằng helper thuần `formatQaReportMarkdown(report, locale)`.
   - Thêm nút chip `qa` trên thanh artifacts của Inspector (cạnh `spec`, `plan`, `briefing`, `ledger`, `report`, `debug`).
2. **Bổ sung mục riêng `QA · Kiểm thử` trong tab Báo cáo ([templates.ts](file:///c:/Apps/agy_cli_chat_bridge/webview/harness/templates.ts#L625)):**
   - Hiển thị pill `PASS` / `FAIL` (kèm tag `Chưa xác thực thực thi` nếu `unverifiedExecution: true`).
   - Bảng rút gọn `testsRun`, danh sách `edgeCasesChecked`, và danh sách `defects` kèm `reproSteps` / `expected` / `actual`.

---

## 4. Rủi ro, Bẫy cần tránh & Phạm vi triển khai dự kiến

### Rủi ro chính & biện pháp kiểm soát
- **Vòng lặp vô hạn (`QA -> Fix -> QA`):** Giới hạn cứng `maxQaRounds` (tối đa `2`), kiểm tra circuit breaker token/thời gian trước mỗi vòng re-test, và dừng sớm nếu lỗi lặp nguyên văn.
- **Tiến trình nền treo port (đặc biệt khi test Web/API):** Giữ timeout `activeToolTimeoutMs: 10 phút`, `maxWallTimeMs: 15 phút`, luôn dọn process tree qua `killProcessTree()` khi `qa-tester` kết thúc hoặc bị stop.
- **Tăng chi phí token không cần thiết:** Skip hoàn toàn với task không sửa code, dùng warm `resumeConversationId` cho delta re-test, và hướng dẫn trong skill ưu tiên targeted test trước full suite.
- **Tác dụng phụ nếu bật chế độ Test-Scoped QA Writer:** Bắt buộc giữ chốt `HARNESS_GUARD` chặn ghi ngoài glob test (`tests/**`, `**/*.test.*`, `**/*.spec.*`) và tự snapshot/rollback nếu `qa-tester` fail giữa chừng.

### Phạm vi file dự kiến chạm khi triển khai từng pha
- **P0:** `src/orchestrator/types.ts` (`stale`, `qaConversationId`, `unverifiedExecution`), `src/orchestrator/scheduler/schemas.ts` (`dismissedQaDefects`), `src/orchestrator/scheduler/verifyAndReviewStages.ts`, `src/orchestrator/scheduler/agentState.ts` (`executedCommandCount`, không xóa `qaReport` ở `L813`), `src/orchestrator/dagScheduler.ts`, `tests/dagScheduler.reportsAndQa.test.mjs`.
- **P1:** `.agents/skills/qa-tester/SKILL.md`, `src/orchestrator/types.ts` (`qaScenarios`, role `"qa"`), `src/orchestrator/scheduler/schemas.ts` (`SPEC_JSON_SCHEMA.properties`), `src/orchestrator/scheduler/specAndPlanStages.ts`, `src/orchestrator/scheduler/verifyAndReviewStages.ts`, và nếu bật Test-Scoped Writer: `src/orchestrator/scheduler/waveExecution.ts` (ánh xạ role node `tester`), `src/orchestrator/specValidator.ts` (`isExclusiveRole`), `webview/harness/graphModel.ts`, `tests/harnessGuard.commands.test.mjs`, `tests/harnessInline.ui.test.mjs`.
- **P2:** `src/orchestrator/scheduler/verifyAndReviewStages.ts`, `src/orchestrator/scheduler/schemas.ts`, `tests/dagScheduler.reportsAndQa.test.mjs`.
- **P3:** `src/shared/runReport.ts`, `webview/harness/templates.ts`, `src/orchestrator/scheduler/agentState.ts` (hoặc `verifyAndReviewStages.ts`), `tests/harnessInline.ui.test.mjs`.

### Bổ sung sau `double-check-research` vòng 2 (đã kiểm chứng bằng mã nguồn)

1. **Vị trí `waveIndex` của vòng re-test (lỗi thiết kế nếu làm ngây thơ):**
   - Hiện `review-rN` dùng `waveIndex = 100 + (N-1)*2` ([verifyAndReviewStages.ts:L280](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/verifyAndReviewStages.ts#L280)) và node `fix-rN` dùng `100 + (N-1)*2 + 1` ([waveExecution.ts:L361](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/waveExecution.ts#L361)). Tức giữa `fix-rN` (lẻ) và `review-r(N+1)` (chẵn) **không còn số nguyên trống** cho node `qa-tester-rN`.
   - `groupAgentsIntoTiers()` ([graphModel.ts:L250-L263](file:///c:/Apps/agy_cli_chat_bridge/webview/harness/graphModel.ts#L250-L263)) gom theo `Map<number, ...>` và sắp xếp bằng `a - b`, nên **`waveIndex` phân số được hỗ trợ sẵn**. Chốt: node re-test dùng `waveIndex = 100 + (N-1)*2 + 1.5` (nằm đúng giữa fix và review kế tiếp), không đánh số lại các node cũ.
2. **Tái dùng cơ chế sẵn có cho Test-Scoped QA Writer thay vì tự viết mới:**
   - `DagTask.role` hiện là `"contract" | "worker" | "integrate" | "fix"` ([types.ts:L125](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/types.ts#L125)). `executeSingleTask()` đã có sẵn lease, snapshot/rollback và audit Tier-1 (`auditUnleasedPaths`) ở [waveExecution.ts](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/waveExecution.ts).
   - Hướng an toàn nhất: thêm role `"qa"` vào `DagTask` và chạy QA Writer như một task thường với `ownedPaths` chỉ gồm glob test. Như vậy được rollback và audit ngoài phạm vi miễn phí, thay vì tự dựng lease/audit riêng cho `qa-tester`.
3. **`qaScenarios` tương thích ngược, không cần nới schema:**
   - `SPEC_JSON_SCHEMA` ([schemas.ts:L37](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/schemas.ts#L37)) không đặt `additionalProperties: false`, và `qaScenarios` không nằm trong `required`, nên thêm trường optional không làm spec cũ bị từ chối. Vẫn phải khai báo trong `properties` của schema và `RunSpec` ([types.ts:L100](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/types.ts#L100)) để model thật sự sinh ra.
   - `computeSpecHash()` ([specValidator.ts:L63](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/specValidator.ts#L63)) băm toàn bộ spec (trừ `specHash`), nên `qaScenarios` được khóa cùng spec, đúng ý đồ.
4. **Bẫy chi phí của hard gate:** thêm re-test trong từng vòng `fix-r*` làm mỗi vòng review tốn thêm một phiên CLI. Bắt buộc có `maxQaRounds` dùng chung cho cả run (không đặt theo từng vòng review) và dừng sớm nếu defect QA lặp nguyên văn hai lần liên tiếp.
5. **Ma trận kiểm thử cụ thể cho từng pha:**
   - P0: (a) QA `FAIL` + Reviewer không báo gì → run **không** hội tụ và `fix-r*` brief chứa defect QA; (b) Reviewer bác bỏ bằng `dismissedQaDefects` có bằng chứng hợp lệ → hội tụ; bác bỏ thiếu/sai bằng chứng → bị bỏ qua; (c) `testsRun` có `command` nhưng `executedCommandCount === 0` → `unverifiedExecution: true`; (d) phiên QA > 20 lệnh vẫn đếm đúng (kiểm tra lỗi cắt 20 mục).
   - P1: spec cũ không có `qaScenarios` vẫn qua `validateSpec`; QA Writer bị deny khi ghi ngoài glob test (`harnessGuard.commands.test.mjs`).
   - P2: bảng tầng trả đúng `skip/smoke/standard/full` theo `triage` và `flowTier`.
   - P3: `formatQaReportMarkdown()` thuần, snapshot đủ verdict, `testsRun`, `edgeCasesChecked`, defect; UI hiện chip `qa` chỉ khi file tồn tại.

### Bổ sung sau `double-check-research` vòng 3 (tính khả thi & độ đầy đủ)

1. **Phát hiện lỗi thật trong hành vi hiện tại: xóa `qaReport` làm mất bằng chứng QA ở vòng review kế tiếp.**
   - Sau `fix-rN` có sửa file, `state.qaReport = undefined` ([verifyAndReviewStages.ts:L652](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/verifyAndReviewStages.ts#L652)). Prompt của `review-r(N+1)` lấy `qaSummaryBlock` từ `state.qaReport` ([verifyAndReviewStages.ts:L263](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/verifyAndReviewStages.ts#L263)) nên sẽ **rỗng** nếu chưa có re-test. Defect QA chưa được xác minh bị biến mất khỏi tầm nhìn của Reviewer và Final Acceptor, dù chưa ai chứng minh nó đã sửa xong.
   - Điều chỉnh cho P0: không gán `undefined` mà **đánh dấu `stale`** (ví dụ `qaReport.stale = true` + giữ `qaReportHistory` các lượt trước). Prompt Reviewer/Acceptor vẫn nhận danh sách defect cũ kèm nhãn "chưa re-test" cho đến khi `qa-tester-rN` xác nhận đã hết. `shouldRunQaTester()` và cổng `state.qaReport` ở đầu `runQaTesterStage()` phải phân biệt "đã có báo cáo hợp lệ" với "báo cáo stale cần re-test".
   - Điểm chèn lời gọi re-test đã xác định: ngay sau `runAcceptanceChecks()` của mỗi vòng sửa ([verifyAndReviewStages.ts:L655](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/verifyAndReviewStages.ts#L655)), trước điều kiện dừng sớm ở `L663`. Cần sửa cả điều kiện dừng sớm này để không thoát vòng khi còn defect QA chưa re-test.
2. **Role `"qa"` phải là role nội bộ, không đưa cho Planner.**
   - Enum role xuất hiện ở hai schema của Planner ([schemas.ts:L116](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/schemas.ts#L116) và [schemas.ts:L157](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/schemas.ts#L157)). Chỉ thêm `"qa"` vào type `DagTask` ([types.ts:L125](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/types.ts#L125)), **không thêm vào hai enum schema** đó, để Planner không tự sinh task QA ngoài ý muốn.
   - Node UI của mọi task hiện đều gán `role: "worker"` ([waveExecution.ts:L359](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/scheduler/waveExecution.ts#L359)). Cần ánh xạ `task.role === "qa"` sang node role `"tester"` để biểu tượng và phân loại lỗi (`finding` so với `error`) ở `getNodeErrorInfo()` hoạt động đúng, và phải thêm `"qa"` vào nhóm `isExclusiveRole` khi xếp wave trong `validateAndScheduleDag()` ([specValidator.ts:L865-L870](file:///c:/Apps/agy_cli_chat_bridge/src/orchestrator/specValidator.ts#L865-L870)) để QA Writer luôn chạy một mình.
3. **Thứ tự triển khai đề xuất (giảm rủi ro, mỗi bước build + test xanh trước khi sang bước sau):** (1) P0 `stale` + re-test + gate + đếm lệnh thật → (2) P3 artifact `qa-report.md` + UI (dữ liệu đã có từ P0) → (3) P1 skill + `qaScenarios` → (4) P2 phân tầng/model → (5) Test-Scoped QA Writer (rủi ro cao nhất, làm sau cùng và chỉ bật theo cấu hình).
4. **Tiêu chí chấp nhận tổng thể (Definition of Done):** `npx tsc --noEmit` 0 lỗi; toàn bộ unit test xanh (hiện 140); mỗi pha có test riêng như ma trận ở vòng 2; `npm run build:installer` đóng gói `.vsix` tươi; không đổi hành vi của run không sửa code (QA vẫn `skip`).

> **Ghi chú:** Bước này chỉ nghiên cứu và ghi thiết kế vào [RESEARCH.md](file:///c:/Apps/agy_cli_chat_bridge/RESEARCH.md), **chưa chỉnh sửa bất kỳ tệp mã nguồn nào**.
