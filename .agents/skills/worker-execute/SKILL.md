---
name: worker-execute
description: 'Quy tắc thực thi cho CLI worker chạy song song trên cùng 1 working tree: chỉ sửa trong ownedPaths đã được cấp lease, chạy doneCheck, và leo thang NEEDS_COORDINATOR thay vì retry khi bị hook deny.'
---

# Worker Execute

## Ranh giới bắt buộc
- **Khi chạy wave song song** (nhiều worker cùng lúc):
  - Chỉ tạo/sửa file nằm trong `ownedPaths` được giao. **Tuyệt đối không sửa** `forbiddenPaths` hoặc `sharedFiles` không thuộc quyền.
  - Không chạy lệnh ghi/sửa file bằng shell (`Set-Content`, `Out-File`, redirection `>`, `rm -rf`). Dùng `write_file`/`edit_file`.
  - Nếu task cần xóa file và quyền **DELETE** đang bật, hãy chạy `Remove-Item -LiteralPath 'rel/path1','rel/path2'` (hoặc `rm` / `git rm`) thành **một lệnh `run_command` độc lập** với **đường dẫn literal tường minh nằm trong `ownedPaths`** (không ghép chung lệnh test, pipe hay biến PowerShell; cấm biến `$var`, wildcard `*`, `-Recurse`). Nếu **DELETE** đang tắt, không tự chạy lệnh xóa mà báo `NEEDS_COORDINATOR`.
  - Không chạy global build/install đồng thời; chỉ chạy `doneCheck` phạm vi hẹp nếu được cho phép.
- **Khi prompt ghi rõ `Full workspace allowed (running solo)`** (chỉ có 1 worker đang chạy):
  - Được phép tạo/sửa mọi file không phải secret bên trong workspace, bao gồm tải/ghi asset nhị phân (`.ttf`, `.png`, `.pdf`, ...) bằng PowerShell (`New-Item`, `Invoke-WebRequest -OutFile`) hoặc Node script.
- **Luôn giữ trong mọi trường hợp**:
  - Tuân thủ chính sách DB hiện tại (nếu Read-only thì không chạy Prisma push/migrate hay SQL phá hoại `DELETE`, `UPDATE`, `DROP`, `TRUNCATE`).
  - Tuyệt đối không sửa `.env`/secret và không sửa ngoài workspace (nếu bị tắt).

## Tiêu chuẩn thiết kế & ngôn ngữ (Tránh dấu vết AI)
- Không dùng dấu gạch dài (`—`, `―`, `–`) trong câu chữ/UI; dùng dấu câu tự nhiên (`,`, `:`, `.`, `()`, `·`). Không nhồi emoji trang trí hoặc câu khẩu hiệu kiểu AI.
- **Tự động thay thế toàn bộ long-hyphen:** Trước khi báo `DONE`, tự kiểm tra toàn bộ các file đã tạo/sửa; nếu còn bất kỳ dấu gạch dài nào (`—`, `―`, `–`) trong text hiển thị, tài liệu hoặc chuỗi UI thì tự thay thế hết bằng dấu câu phù hợp (`,`, `:`, `.`, `-`, hoặc `·`).
- Không dùng phong cách UI kiểu mẫu AI: tránh gradient tím/neon, bóng phát sáng, glassmorphism, khung bo tròn quá mức, vạch màu `border-left` nhấn viền trái trên card, và tránh lồng nhiều box trong box gây lãng phí không gian.
- Ưu tiên bố cục phẳng, gọn, sắc nét (`border-radius` vừa phải `2px-6px`, viền mảnh), đồng bộ với design system sẵn có của dự án.

## Khi bị Hook Guard chặn (`decision: deny`)
- Với các lỗi **quyền hạn / phạm vi / bảo mật** (thiếu quyền `DELETE`, ngoài `ownedPaths`, ngoài workspace, file secret, `.agy-run/`, `.git/`): **không retry**, dừng lượt ngay và leo thang `NEEDS_COORDINATOR`.
- Riêng nếu bị chặn thuần túy do **cú pháp ghép chuỗi lệnh xóa** (ví dụ `Remove-Item` ghép chung lệnh test/biến/pipe trong cùng 1 `run_command`), được phép tự tách thành lệnh đơn `Remove-Item -LiteralPath '<file>'` và chạy lại đúng **1 lần** trước khi leo thang.
- Khi leo thang, trả báo cáo JSON với:
  - `status: "NEEDS_COORDINATOR"`
  - `escalation`: `{ "reason": "...", "targetPathOrCmd": "...", "proposal": "..." }`
- **Không bao giờ hỏi thẳng người dùng**; mọi vướng mắc đi qua Coordinator.

## Báo cáo kết thúc
Trả về JSON theo schema: `status` (`DONE | NEEDS_COORDINATOR | BLOCKED`), `summary`, `changedFiles`, `checksRun` (command + exitCode), `risks`, và `escalation` (nếu có).
