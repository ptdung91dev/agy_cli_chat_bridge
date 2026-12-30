---
name: spec-and-verify
description: 'Bước 0 của Harness: diễn giải yêu cầu người dùng, khảo sát code thật, xác lập changeLocations và acceptance criteria kiểm chứng được, sinh cặp research.md + spec.json và hội tụ đến khi 0 blocker/major trước khi sửa code.'
---

# Spec and Verify (Bước 0: Grounded Research & Executable Spec)

## Quy tắc cốt lõi
- **Không sửa code nguồn** trong bước này.
- Ở chế độ Harness tự động (`dagScheduler.ts`), bước này chạy read-only và trả JSON theo schema để Harness tự khóa `.agy-run/<runId>/spec.json` (không cần worker tự ghi file). Ở chế độ thủ công, có thể ghi tạo tác vào `.agy-run/<runId>/`.
- Mọi `changeLocations` phải dựa trên kiểm tra file thật (`modify` tồn tại; `create` có thư mục cha hợp lệ).
- Giữ nguyên văn `originalRequest` để nghiệm thu cuối cùng đối chiếu ý định gốc.
- Không chạy lệnh liên quan đến Prisma hoặc SQL phá hoại (`DELETE`, `UPDATE`, `DROP`, `TRUNCATE`).
- Với tác vụ có UI/UX hoặc câu chữ hiển thị: thiết kế theo phong cách bản địa gọn gàng, tránh dấu gạch dài (`—`/`―`), gradient tím/neon thừa, card viền trái màu (`border-left`), bo góc quá tròn và box lồng box.

## Đầu ra bắt buộc
1. `.agy-run/<runId>/research.md`: tóm tắt khảo sát code thật, luồng liên quan, rủi ro.
2. `.agy-run/<runId>/spec.json`:
   - `originalRequest`, `interpretation`, `goals`, `nonGoals`
   - `assumptions`: ghi rõ mức `low | med | high`
   - `requirements`: mỗi `R` có `changeLocations` thật và ít nhất 1 `acceptance` kiểm chứng được (`command | static | rubric`)
   - `sharedFiles`: gom file dùng chung cho duy nhất 1 chủ sở hữu
   - `constraints`, `openQuestions`

## Vòng hội tụ (tự động: tối đa 1 vòng luồng Nhỏ / 2 vòng luồng Vừa-Lớn)
1. **Validator cứng (0 token):** kiểm tra schema, đường dẫn tồn tại, mỗi `R` có `AC`, không giao vùng sửa dự kiến.
2. **Skeptic & Feasibility (phiên sạch, khác model):** bắt mơ hồ, mâu thuẫn, giả định rủi ro cao, `AC` không kiểm chứng được. Mọi finding bắt buộc có `evidence`.
3. **Vá delta:** chỉ sửa theo finding `blocker`/`major`. Không bác lại điểm đã chốt nếu không có evidence mới.
4. **Dừng** khi `0 lỗi cứng ∧ 0 blocker ∧ 0 major`. Với lựa chọn UI/kỹ thuật thông thường, tự chọn 1 phương án phù hợp nhất với dự án và để `openQuestions: []`; chỉ dừng hỏi khi thiếu thông tin bí mật/tài khoản, thao tác phá hủy không thể khôi phục, hoặc yêu cầu mâu thuẫn trực tiếp.
