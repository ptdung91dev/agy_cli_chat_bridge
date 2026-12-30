---
name: auto-dev
description: 'Điều phối tự động 1 chỉ thị từ A đến Z (G0→G9): diễn giải Spec, kiểm chứng hội tụ, chia task không conflict trên cùng working tree, kiểm tra tích hợp, double-check đa lăng kính và nghiệm thu tổng 3 tầng.'
---

# Auto Dev (Điều phối A→Z một chỉ thị)

Sử dụng khi người dùng yêu cầu triển khai trọn gói một tính năng hoặc thay đổi lớn bằng một chỉ thị duy nhất.

## Chu trình điều phối
1. **G0 (Triage):** phân luồng `small` (1–2 file, không file chung) / `medium` / `large` (nhiều milestone). Kiểm tra tài nguyên trước khi song song.
2. **G1 (Spec-first):** áp dụng skill `spec-and-verify` → lưu `.agy-run/<runId>/research.md` và `spec.json` → hội tụ đến `0 blocker/major` → khóa `specHash`. (Không ghi đè `RESEARCH.md`/`PLAN.md` ở gốc repo.)
3. **G2 (Skills):** dùng các skill `stack-*` hiện có; nếu thiếu/stale thì đề xuất cập nhật.
4. **G3–G4 (DAG & Contracts):** chốt `sharedFiles`/types/interfaces ở Wave 0 trước. Các task song song bắt buộc có `ownedPaths` hoàn toàn rời nhau; nếu giao nhau thì xếp tuần tự.
5. **G5 (Execution):** giao mỗi worker 1 task kèm skill `worker-execute` (hoặc gọi `invoke_subagent`). Khi worker báo `NEEDS_COORDINATOR`, tự quyết nếu xử lý được bằng lease/thứ tự; chỉ gộp **1 câu hỏi duy nhất** cho người dùng khi chạm rule cứng hoặc mâu thuẫn yêu cầu.
6. **G6–G7 (Verify & Review):** chạy `typecheck`/`build`/`test` thật (tuần tự, không đè nhau), sau đó áp dụng skill `converge-review`.
7. **G8–G9 (Accept & Summary):** áp dụng skill `final-accept`. Trình bày báo cáo ngắn gọn gồm: file đã sửa, bằng chứng test, finding đã xử lý, token/vòng hội tụ đã dùng.
