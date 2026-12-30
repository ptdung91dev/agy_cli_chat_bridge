---
name: final-accept
description: 'Nghiệm thu tổng 3 tầng bởi CLI tổng (Final Acceptor) dựa trên spec.json đã khóa, bằng chứng lệnh chạy thật và đối chiếu nguyên văn originalRequest của người dùng.'
---

# Final Acceptance (Nghiệm thu 3 tầng)

## Quy tắc cốt lõi
- Không nghiệm thu dựa trên lời tự báo của worker. Chỉ tin **bằng chứng thật** (log + exit code trong `.agy-run/<runId>/evidence/`).
- Nếu bất kỳ tiêu chí `must` nào trượt → trả `REVISE` kèm truy vết rõ (`requirementId`, `acId`, `reason`, `suggestedOwner`).

## 3 Tầng kiểm chứng
1. **Tầng 1: Bằng chứng máy:** xác nhận toàn bộ AC dạng `command` và `static` trong `spec.json` đều có exit code `0`.
2. **Tầng 2: Ranh giới & Luật an toàn:** xác nhận `0` file sửa ngoài `changeLocations` đã duyệt, `0` vi phạm rule cấm (Prisma/SQL/`.env`).
3. **Tầng 3: Rubric & Ý định gốc:** chấm AC dạng `rubric` bằng tiêu chí viết sẵn trong Spec, kiểm tra không để sót dấu vết thiết kế/ngôn ngữ kiểu AI (em-dash, `border-left` màu, gradient tím/neon thừa, box lồng box), sau đó đối chiếu trực tiếp kết quả với **`originalRequest` nguyên văn** để bắt mọi sai lệch mà AC chưa phủ.

## Kết luận
Trả JSON: `verdict` (`PASS | REVISE`), `passedCriteria`, `failedCriteria`, `intentCheck`, và `summary`.
