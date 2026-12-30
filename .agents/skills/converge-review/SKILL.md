---
name: converge-review
description: 'Vòng review hội tụ thay thế cho 5 lần double-check thủ công: máy kiểm tra 0-token trước, reviewer phiên sạch đa lăng kính khác model, lọc báo nhầm theo evidence, từ vòng 2 chỉ soát delta và dừng ngay khi 0 blocker/major.'
---

# Converge Review (Thay thế `double-check ×5`)

## Quy tắc cốt lõi
- Chạy **kiểm tra bằng máy trước** (0 token: `typecheck`, `test`, `lint`, kiểm tra path tồn tại). Chỉ gọi LLM reviewer sau khi có kết quả máy.
- Reviewer phải dùng **ngữ cảnh sạch** và ưu tiên **model khác** với người viết.
- Mọi finding **bắt buộc có `evidence`** (đường dẫn, dòng code, trích dẫn hoặc log thật). Finding không có evidence → loại tự động.

## Các lăng kính kiểm tra (Vòng 1)
1. **Đúng đắn & Logic:** điều kiện biên, null/undefined, bất đồng bộ, race condition, state drift.
2. **Hồi quy & Phạm vi:** ảnh hưởng chức năng khác, API công khai, file sửa ngoài `Spec`/`ownedPaths`.
3. **Tài nguyên, Bảo mật & Luật an toàn:** memory/handle leak, thiếu `try/catch`, crash, lộ secret, vi phạm cấm Prisma/SQL.
4. **Chất lượng UI & Ngôn ngữ (khi có sửa UI/text):** bắt các dấu vết AI lộ liễu như dấu gạch dài (`—`/`―`/`–`), viền trái màu (`border-left`), gradient tím/neon thừa, lồng nhiều box trong box, bo góc quá tròn, chữ dịch máy/rườm rà. Nếu phát hiện còn sót dấu gạch dài (`—`, `―`, `–`), bước sửa lỗi phải tự thay thế toàn bộ trên các file đã chỉnh sửa.

## Chu trình hội tụ (tự động: Nhỏ tối đa 2 vòng, dừng sớm vòng 1 nếu pass; Vừa 2 vòng; Lớn 3 vòng)
1. **Triage:** gộp trùng, loại false positive, phân mức `blocker | major | minor`.
2. **Sửa lỗi:** giao đúng task/worker sửa các lỗi `blocker` và `major`.
3. **Vòng k+1 (Delta Review):** chỉ kiểm tra phần diff vừa sửa và chạy lại kiểm tra máy trên vùng ảnh hưởng; không đọc lại toàn bộ code cũ.
4. **Điều kiện dừng:** `kiểm tra máy pass ∧ 0 blocker ∧ 0 major` (`minor` ghi chú vào báo cáo).
5. **Cầu chì:** cùng lỗi lặp 2 lần → đổi chiến lược / nâng model; hết trần vòng → báo Coordinator leo thang.
