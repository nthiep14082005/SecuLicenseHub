# Tài liệu Bảo vệ Phần A — SecuLicenseHub

> **Nhánh đối chiếu:** `feat/a-core-admin-hardening` (commit HEAD `d5072c9`)  
> **Phạm vi:** Hạ tầng backend cốt lõi, bảo mật xác thực/dữ liệu đầu vào, khu vực quản trị (Admin) và ghi vết Audit Log.  
> **Lưu ý:** File cục bộ chỉ dùng để ôn nói trước giảng viên, đã chặn qua `.git/info/exclude` (không đưa lên Git).

---

## 1. Tóm tắt nói miệng 60–90 giây (Trả lời nhanh: "Em làm những gì?")

> "Trong dự án SecuLicenseHub dùng chung cho cả hai môn *Ngôn ngữ kịch bản* và *Phát triển phần mềm web an toàn*, em là Thành viên A, phụ trách phần hạ tầng backend cốt lõi, các lớp bảo mật nền và toàn bộ khu vực quản trị Admin. Ở phía nghiệp vụ, em xây dựng luồng đăng ký, đăng nhập, phân quyền Admin/Customer, trang quản lý sản phẩm đủ 11 chức năng (tìm kiếm, phân trang, CRUD, sao chép/xóa hàng loạt, Import/Export 3 định dạng XLSX/JSON/XML, ẩn/hiện cột lưu `localStorage`, 10 phím tắt thao tác nhanh), luồng duyệt/hủy hóa đơn tự đồng bộ tồn kho và tích hợp OCR phiếu nhập. Ở phía bảo mật, em dựng hàng rào phòng thủ nhiều lớp ngay từ middleware gồm rate limit 15 phút chống brute-force, khóa tạm 5 lần sai (`423`), 2FA TOTP kèm chặn bypass bằng `challengeToken`, kiểm soát Origin chống CSRF, lọc đệ quy XSS, CSP với Helmet, truy vấn tham số hóa chống SQLi, chặn XXE khi import XML, escape công thức Excel chống Formula Injection, và kiểm tra Magic Bytes khi upload ảnh. Toàn bộ hành vi nhạy cảm và tấn công bị chặn đều được ghi vào bảng `audit_logs` để hiển thị trên trang giám sát bảo mật. Riêng phần OCR phiếu nhập hiện đã cài luồng gọi Gemini Vision và có sẵn cơ chế fallback nội bộ an toàn khi chưa cấu hình `GEMINI_API_KEY`."

---

## 2. Ý tưởng cốt lõi & Tư duy thiết kế của Phần A

1. **Phòng thủ nhiều lớp (Defense in Depth):** Không dựa vào kiểm tra ở giao diện. Mọi request đi vào backend đều qua chuỗi bảo vệ từ ngoài vào trong: giới hạn tần suất → kiểm tra Origin → lọc XSS → xác thực phiên → kiểm tra quyền RBAC → validate nghiệp vụ & chữ ký file → ghi vết Audit Log.
2. **Kiểm soát phiên chặt chẽ và cô lập theo tab:** Backend (`extractToken`) ưu tiên đọc `Authorization: Bearer <token>` để frontend có thể cô lập phiên theo từng tab (mở song song nhiều vai trò khi demo), và chỉ fallback sang `HttpOnly; SameSite=Strict` Session Cookie (không đặt `maxAge`/`expires`, đóng trình duyệt tự hủy) khi không có Bearer header. Đồng thời chặn mọi JWT mang `purpose` (như `2fa_challenge`) truy cập API cần xác thực để ngăn bypass 2FA.
3. **Tối ưu thao tác quản trị (Admin UX):** Tập trung vào tốc độ làm việc với bảng dữ liệu lớn thông qua 10 phím tắt (`Alt + N/S/E/V/D/C/I/X/H`, `Esc`), thao tác hàng loạt trong Transaction (`bulk-clone`, `bulk-delete`), và lưu cấu hình ẩn/hiện cột vào `localStorage` (`seculicense_admin_visible_columns`) để giữ nguyên sau `F5`.
4. **Thiết kế an toàn khi thiếu dịch vụ ngoài (Graceful Fallback):** Khi chưa có `GEMINI_API_KEY`, API OCR phiếu nhập (`POST /api/ai/ocr-product`) không crash server mà trả dữ liệu mẫu hợp lệ có cờ `isFallback: true`. Ở giao diện `AdminSecurityPage`, khi endpoint `POST /api/ai/analyze-logs` (do Thành viên B phụ trách) còn trả `501` trên nhánh A, UI cũng hiển thị thông báo rõ ràng thay vì vỡ trang.

### Sơ đồ luồng xử lý request

1. **Client Request** gửi tới Express (`server/src/index.js`).
2. **Security Headers & CORS**: `helmet` (CSP riêng nghiêm ngặt cho `/api`, nới tương thích cho `/docs`), CORS bật `credentials: true`.
3. **Middleware bảo vệ nền (`/api`)**: `apiLimiter` (200 req/15p) → `csrfOriginGuard` (kiểm tra `Origin` trên `POST/PUT/PATCH/DELETE`) → `sanitizeInput` (lọc XSS đệ quy, trừ trường mật khẩu/TOTP).
4. **Middleware theo route**: `authLimiter` (10 req/15p cho `/api/auth/*`) → `requireAuth` (kiểm tra JWT hợp lệ, chặn `decoded.purpose`) → `requireRole('ADMIN')` (`requireAdmin`).
5. **Controller / Service & Upload**: kiểm tra Magic Bytes (`upload.middleware.js`), tham số hóa SQL (`$1, $2...`) + whitelist cột sort, chống XXE, `sanitizeExcelCell`, Transaction (`withTransaction` / `FOR UPDATE`).
6. **Audit Log & Phản hồi**: `writeAuditLog()` ghi sự kiện (`INFO`/`WARN`/`HIGH`/`CRITICAL`) vào bảng `audit_logs` (bọc `try/catch` để lỗi log không làm sập nghiệp vụ) và trả JSON chuẩn hóa.

---

## 3. Bảng tổng hợp "Phần A gồm những gì?"

| Nhóm chức năng | Mô tả ngắn gọn | File/Hàm chính | Mã SEC liên quan | Trạng thái báo cáo |
| :--- | :--- | :--- | :--- | :--- |
| Đăng ký / Đăng nhập / Đăng xuất | Validate input, băm mật khẩu `bcryptjs` (salt 10), cấp JWT & Session Cookie `HttpOnly; SameSite=Strict` | `server/src/modules/auth/auth.service.js` (`register`, `login`), `auth.controller.js` (`getCookieOptions`) | SEC-01 | Chạy trực tiếp |
| Cơ chế phiên (`Bearer` + `HttpOnly Cookie`) | Ưu tiên `Authorization: Bearer` (cô lập tab), fallback sang cookie `seculicense_token` (không `maxAge`/`expires`) | `server/src/middlewares/auth.middleware.js` (`extractToken`) | SEC-01 | Chạy trực tiếp |
| 2FA TOTP & Chặn bypass `challengeToken` | `otplib` (`window: 2`), cấp `challengeToken` (`purpose: '2fa_challenge'`); chặn dùng token này ở mọi route `requireAuth`/`optionalAuth` | `server/src/modules/auth/auth.service.js` (`setup2fa`, `verify2fa`, `verifyLogin2fa`), `auth.middleware.js` | SEC-01 | Chạy trực tiếp |
| Lockout 5 lần sai (`423`) | 4 lần sai trả `401` (`LOGIN_FAILED`); lần 5 khóa 15 phút, trả `423` (`ACCOUNT_LOCKED`, `HIGH`) | `server/src/modules/auth/auth.service.js` (`MAX_FAILED_LOGIN_ATTEMPTS`, `LOCK_DURATION_MS`) | SEC-01 | Chạy trực tiếp |
| Rate Limit 15 phút (`429`) | Giới hạn 10 req/15p cho endpoint auth (`authLimiter`), vượt ngưỡng trả `429` và ghi `RATE_LIMIT_AUTH_BLOCKED` (`HIGH`); API chung 200 req/15p | `server/src/middlewares/security.middleware.js` (`authLimiter`, `apiLimiter`) | SEC-01 | Chạy trực tiếp |
| Phân quyền RBAC Admin / Customer | Kiểm tra vai trò `ADMIN` cho route quản trị; sai quyền trả `403` và ghi `FORBIDDEN_ACCESS_ATTEMPT` (`HIGH`) | `server/src/middlewares/auth.middleware.js` (`requireRole`, `requireAdmin`) | SEC-01, SEC-07 | Chạy trực tiếp |
| Middleware SQLi / XSS / CSRF / CSP | SQL tham số hóa `$1` + whitelist cột sort; `sanitizeInput` (`xss`) đệ quy; `csrfOriginGuard`; `helmet` CSP riêng cho `/api` và `/docs` | `server/src/middlewares/security.middleware.js`, `server/src/index.js`, `server/src/modules/products/products.service.js` (`SORT_COLUMN_MAP`) | SEC-02, SEC-03 | Chạy trực tiếp |
| Quản lý Product — 11 chức năng | Phân trang 10–15 dòng, lọc/tìm kiếm, CRUD, xóa 1/nhiều & sao chép 1/nhiều (`withTransaction`), Import/Export `.xlsx/.json/.xml`, 10 phím tắt (`Alt+N/S/E/V/D/C/I/X/H`, `Esc`), ẩn/hiện cột lưu `localStorage` | `server/src/modules/products/products.service.js`, `products.controller.js`, `products.routes.js`, `client/src/pages/admin/AdminProductsPage.jsx` | SEC-02, SEC-04, SEC-05, SEC-06 | Chạy trực tiếp |
| Chống XXE khi import XML | Chặn chuỗi `<!DOCTYPE`/`<!ENTITY` trước khi parse XML (`processEntities: false`), trả `400`, ghi `XXE_ATTEMPT_BLOCKED` (`CRITICAL`) | `server/src/modules/products/products.service.js` (`parseImportFile`, `importProducts`) | SEC-04 | Chạy trực tiếp |
| Chống Excel Formula Injection | Escape ô chuỗi bắt đầu bằng `=`, `+`, `-`, `@`, `\t`, `\r` bằng dấu `'` trước khi xuất `.xlsx` | `server/src/utils/crypto.util.js` (`sanitizeExcelCell`), `products.service.js` (`exportProducts`) | SEC-05 | Chạy trực tiếp |
| Kiểm tra Magic Bytes khi upload ảnh | Chỉ chấp nhận PNG/JPEG/WEBP theo byte đầu thực tế, đổi tên UUID, chặn Path Traversal; file giả `.jpg` trả `400`, ghi `MALICIOUS_UPLOAD_BLOCKED` (`CRITICAL`). Không expose `uploads/assets` hay `uploads/ocr` | `server/src/middlewares/upload.middleware.js` (`validateImageMagicBytes`, `generateSafeFilename`, `assertNoPathTraversal`), `products.service.js` (`saveUploadedProductImage`), `server/src/index.js` | SEC-06 | Chạy trực tiếp |
| OCR phiếu nhập bản quyền | Kiểm tra Magic Bytes, gọi Gemini Vision bóc tách 6 trường JSON nếu có `GEMINI_API_KEY`, fallback về dữ liệu mẫu (`isFallback: true`) khi thiếu key hoặc lỗi | `server/src/modules/ocr/ocr.service.js` (`extractProductFromImage`), `client/src/components/admin/OcrUploaderStub.jsx` | SEC-06 | Có fallback khi thiếu key |
| Duyệt / Hủy hóa đơn & Tồn kho | Admin xem danh sách hóa đơn kèm kiểm chứng `verifyOrderHmac`; đổi trạng thái trong Transaction (`FOR UPDATE`); hủy đơn hoàn tồn kho & giải phóng `license_keys` về `AVAILABLE` đúng 1 lần | `server/src/modules/orders/orders.service.js` (`listAllOrders`, `updateOrderStatus`), `client/src/pages/admin/AdminOrdersPage.jsx` | SEC-07 | Chạy trực tiếp |
| Quản lý liên hệ hỗ trợ (Admin) | **Chưa triển khai logic trên nhánh A** — hiện là skeleton trả `501` (`TODO [Thành viên A]`) và chưa bật `requireAuth`/`requireAdmin` trên router. Bản hoàn thiện nằm ở nhánh tích hợp cùng Thành viên B | `server/src/modules/contacts/contacts.routes.js`, `contacts.controller.js`, `contacts.service.js` | SEC-03 | Skeleton `501` (chờ ghép nhánh B) |
| Audit Log & Thống kê bảo mật | Ghi vết hành vi vào `audit_logs`, API phân trang/lọc theo `severity`, `action`, `keyword` và thống kê 24h | `server/src/utils/audit.util.js` (`writeAuditLog`), `server/src/modules/security/security.service.js` (`listAuditLogs`, `getSecuritySummary`), `client/src/pages/admin/AdminSecurityPage.jsx` | SEC-08 | Chạy trực tiếp |
| AI Security Log Analyzer | **Phần backend thuộc Thành viên B** — trên nhánh A trả `501`; `AdminSecurityPage.jsx` bắt lỗi `501` an toàn, không sập UI (bản ghép B có fallback thống kê nội bộ khi thiếu `GEMINI_API_KEY`) | `server/src/modules/security/security.controller.js` (`analyzeAuditLogsWithAi`), `security.routes.js`, `client/src/pages/admin/AdminSecurityPage.jsx` | SEC-08 | Skeleton `501` trên nhánh A (UI xử lý an toàn) |

---

## 4. Giải thích kỹ thuật "mở code là chỉ được ngay"

### (a) Chặn dùng `challengeToken` để bypass 2FA *(commit `d5072c9`)*
- **File & dòng:** `server/src/middlewares/auth.middleware.js` — `requireAuth` (dòng **26–57**, kiểm tra tại dòng **38–44**) và `optionalAuth` (dòng **63–87**, kiểm tra tại dòng **70–76**).
- **Cách hoạt động:** Sau khi `jwt.verify(token, env.auth.jwtSecret)` thành công, middleware kiểm tra ngay: từ chối nếu token có trường `decoded.purpose` (như `'2fa_challenge'`), hoặc `decoded.userId` không phải số nguyên dương, hoặc `decoded.role` không thuộc `['ADMIN', 'CUSTOMER']`.
- **Kết quả trả về:** Token bước 1 của 2FA bị ném lỗi nội bộ và trả HTTP **`401 Unauthorized`** (*"Phiên đăng nhập không hợp lệ hoặc đã hết hạn"*), không thể đi vào bất kỳ API Admin hay nghiệp vụ nào.

### (b) Lockout 5 lần trả `423` + Rate Limit 15 phút trả `429`
- **File & dòng:**
  - Lockout: `server/src/modules/auth/auth.service.js` — hằng số `MAX_FAILED_LOGIN_ATTEMPTS = 5` (dòng **20**), `LOCK_DURATION_MS = 15 * 60 * 1000` (dòng **21**), chặn tài khoản đang khóa (dòng **240–248**), xử lý sai mật khẩu & khóa ở lần 5 (dòng **255–295**).
  - Rate Limit: `server/src/middlewares/security.middleware.js` — `apiLimiter` (dòng **12–22**) và `authLimiter` (dòng **27–45**, `windowMs: 15 * 60 * 1000`, `max: 10`).
- **Cách hoạt động:** Khi sai mật khẩu từ lần 1–4, server tăng `failed_login_attempts`, ghi `LOGIN_FAILED` (`WARN`) và trả `401`. Đến lần thứ 5 (`nextAttempts >= 5`), server gán `locked_until` = hiện tại + 15 phút, ghi `ACCOUNT_LOCKED` (`HIGH`) và trả `423`. Song song, `authLimiter` đếm theo IP trên `/api/auth/*`: quá 10 request/15 phút thì ghi `RATE_LIMIT_AUTH_BLOCKED` (`HIGH`) và chặn ngay ở middleware.
- **Kết quả trả về:** Lần 1–4 trả **`401`**, lần 5 (và các lần gọi khi đang khóa kể cả đúng mật khẩu) trả **`423 Locked`**, quá 10 req/15p trả **`429 Too Many Requests`**.

### (c) Chống XXE khi import XML
- **File & dòng:** `server/src/modules/products/products.service.js` — `parseImportFile` (dòng **611–617**) và `importProducts` (dòng **677–696**).
- **Cách hoạt động:** Trước khi gọi `XMLParser` (đã tắt thực thể với `processEntities: false`), server quét regex `/<!DOCTYPE|<!ENTITY/i` trên nội dung XML thô. Nếu khớp, trả cờ `xxeBlocked: true` để dừng ngay trước khi parse và ghi `XXE_ATTEMPT_BLOCKED` (`CRITICAL`) vào `audit_logs`.
- **Kết quả trả về:** HTTP **`400 Bad Request`**, không đọc file hệ thống, không nạp bản ghi nào vào DB.

### (d) Chống Excel Formula Injection
- **File & dòng:** `server/src/utils/crypto.util.js` — `sanitizeExcelCell` (dòng **133–139**); gọi tại `server/src/modules/products/products.service.js` — `exportProducts` (dòng **841–849**).
- **Cách hoạt động:** Mọi trường chuỗi khi xuất `.xlsx` đều đi qua `sanitizeExcelCell()`. Nếu giá trị khớp `/^[=+\-@\t\r]/`, hàm thêm dấu nháy đơn `'` ở đầu (ví dụ `=CMD|'/C calc'!A0` → `'=CMD|'/C calc'!A0`), buộc Excel hiểu là văn bản thuần.
- **Kết quả trả về:** File `.xlsx` tải về mở an toàn, không thực thi công thức hay DDE/command injection.

### (e) Kiểm tra Magic Bytes khi upload ảnh
- **File & dòng:** `server/src/middlewares/upload.middleware.js` — `validateImageMagicBytes` (dòng **22–52**), `generateSafeFilename` (**56–59**), `assertNoPathTraversal` (**64–76**); gọi tại `server/src/modules/products/products.service.js` — `saveUploadedProductImage` (dòng **141–174**) và `server/src/modules/ocr/ocr.service.js` (dòng **82**).
- **Cách hoạt động:** Multer giữ file trong RAM (`memoryStorage`, giới hạn 5 MB) để kiểm tra chữ ký byte đầu thật: PNG (`89 50 4E 47 0D 0A 1A 0A`), JPEG (`FF D8 FF`), WEBP (`RIFF....WEBP`). Chỉ khi hợp lệ mới đổi tên thành UUID, kiểm tra không có `../` rồi ghi xuống `uploads/products/`. Nếu sai byte đầu thì ghi `MALICIOUS_UPLOAD_BLOCKED` (`CRITICAL`) và từ chối ngay.
- **Kết quả trả về:** File `.js`/`.php` đổi đuôi `.jpg` bị chặn với HTTP **`400 Bad Request`**, không lưu lên ổ đĩa.

### (f) Middleware SQLi / XSS / CSRF / CSP và Audit Log
- **File & dòng:**
  - `server/src/index.js`: `helmet` CSP riêng cho `/api` (dòng **30–47**) và `/docs` (dòng **52–60**), static chỉ public `/uploads/products` (dòng **76**), gắn `apiLimiter`/`csrfOriginGuard`/`sanitizeInput` cho `/api` (dòng **82–84**).
  - `server/src/middlewares/security.middleware.js`: `sanitizeInput` đệ quy (dòng **69–77**, bỏ qua password/TOTP để không làm sai mật khẩu) và `csrfOriginGuard` (dòng **83–116**, chặn Origin lạ trên method thay đổi dữ liệu và ghi `CSRF_ORIGIN_BLOCKED`).
  - `server/src/modules/products/products.service.js`: `SORT_COLUMN_MAP` whitelist (dòng **20–28**) + truy vấn tham số hóa `$1, $2...`.
  - `server/src/utils/audit.util.js` (`writeAuditLog`, dòng **9–42**) & `server/src/modules/security/security.service.js` (`listAuditLogs` dòng **14**, `getSecuritySummary` dòng **101**).
- **Kết quả trả về:** Chặn Origin giả với **`403`**, vô hiệu hóa thẻ `<script>`/`onerror` trước khi vào DB, ngăn SQLi cả ở input tìm kiếm lẫn cột sort, và lưu vết có `severity`, `ip_address`, `user_agent`, `metadata` phục vụ truy vấn và thống kê 24h.

### Điểm ghép nối giữa Phần A và Phần B
Phần A cung cấp hạ tầng dùng chung gồm `db/pool.js`, `middlewares/*` (`requireAuth`, `requireAdmin`, `sanitizeInput`, `csrfOriginGuard`), `utils/crypto.util.js`, `utils/audit.util.js`, và các endpoint Admin (`/api/products`, `/api/orders` quản trị, `/api/security/*`). Phần B cắm vào đúng các bảng DB chuẩn (`products`, `orders`, `order_details`, `license_keys`, `contacts`, `audit_logs`) và dùng lại cùng hàm mật mã/audit mà **không làm xáo trộn nhánh của Thành viên B** (việc tích hợp được kiểm tra trên nhánh gộp riêng `test/integration-ab`).

---

## 5. Câu hỏi vấn đáp thầy dễ hỏi nhất + Gợi ý trả lời ngắn

1. **Vì sao dùng Magic Bytes thay vì chỉ kiểm tra đuôi file hoặc `Content-Type`?**
   Đuôi file `.jpg` hay header `Content-Type: image/jpeg` đều do client gửi lên nên kẻ tấn công đổi rất dễ. Em dùng `multer.memoryStorage()` giữ file trên RAM rồi đối chiếu byte đầu thực tế (PNG/JPEG/WEBP) trước khi ghi đĩa, sau đó đổi tên thành UUID. Nhờ vậy file JS/PHP giả đuôi `.jpg` bị chặn ngay và không bao giờ lưu vào `uploads/products/`.

2. **Vì sao chọn khóa tạm `423` trong 15 phút sau 5 lần sai thay vì khóa/xóa vĩnh viễn tài khoản?**
   Nếu khóa hoặc xóa vĩnh viễn, kẻ tấn công có thể cố tình nhập sai email người khác để gây từ chối dịch vụ (DoS) tài khoản thật hoặc làm mất dữ liệu lịch sử. Khóa tạm 15 phút (`423 Locked`) kết hợp rate limit 10 request/15 phút (`429`) vừa chặn brute-force hiệu quả vừa đảm bảo người dùng thật vẫn đăng nhập lại được sau khi hết hạn khóa.

3. **Nếu người dùng lấy `challengeToken` ở bước 1 đăng nhập (khi chưa nhập OTP 2FA) gọi thẳng API Admin thì sao?**
   Hệ thống sẽ chặn ngay và trả **`401 Unauthorized`**. Em đã vá tại `auth.middleware.js` (commit `d5072c9`): cả `requireAuth` và `optionalAuth` đều từ chối mọi JWT có chứa trường `decoded.purpose` (như `'2fa_challenge'`), đồng thời kiểm tra chặt `userId` nguyên dương và `role` hợp lệ.

4. **Vì sao `extractToken()` ưu tiên `Authorization: Bearer` thay vì chỉ đọc `HttpOnly Cookie`?**
   Cookie `HttpOnly` dùng chung cho toàn bộ trình duyệt nên khi demo mở 2 tab cùng localhost (1 tab Admin, 1 tab Customer), cookie sẽ ghi đè nhau. Em ưu tiên Bearer token cho mỗi tab để cô lập phiên khi test song song, còn nếu client không gửi header `Authorization` thì vẫn fallback sang cookie `HttpOnly; SameSite=Strict` để tương thích luồng cookie chuẩn.

5. **Nếu chưa có `GEMINI_API_KEY` thì hệ thống có bị sập khi demo OCR không?**
   Không sập. Trong `ocr.service.js`, khi `GEMINI_API_KEY` trống hoặc gọi API Gemini lỗi, hàm vẫn kiểm tra Magic Bytes bình thường rồi fallback về object `FALLBACK_OCR_DATA` kèm cờ `isFallback: true` và ghi audit log `OCR_PRODUCT_EXTRACTED`. Form thêm sản phẩm vẫn tự điền dữ liệu mẫu để demo luồng không bị gián đoạn.

6. **Tại sao phải chống Excel Formula Injection khi chính Admin là người xuất file?**
   Vì dữ liệu tên sản phẩm hoặc mô tả có thể đến từ file Import hoặc nguồn bên ngoài chứa chuỗi bắt đầu bằng `=`, `+`, `-`, `@`. Khi Admin mở file `.xlsx` xuất ra trên máy tính bằng Excel, công thức độc hại có thể tự thực thi lệnh. Em gọi `sanitizeExcelCell()` thêm dấu nháy đơn `'` ở đầu để Excel chỉ hiển thị văn bản thuần.

7. **Code chống XXE đặt ở đâu và có rủi ro nếu kẻ tấn công đổi chữ hoa/chữ thường không?**
   Code nằm ở `parseImportFile()` trong `products.service.js`. Em dùng regex không phân biệt hoa thường `/<!DOCTYPE|<!ENTITY/i` để chặn trước khi parse, đồng thời cấu hình `fast-xml-parser` với `processEntities: false` làm lớp bảo vệ thứ hai. Khi phát hiện, hệ thống trả `400` và ghi `XXE_ATTEMPT_BLOCKED` mức `CRITICAL`.

8. **Chống SQL Injection ở tính năng sắp xếp (`sortBy`, `sortOrder`) như thế nào khi tham số hóa `$1` không áp dụng được cho tên cột?**
   Với dữ liệu lọc (`keyword`, `type`, giá trị insert/update) em dùng parameterized query `$1, $2...`. Riêng tên cột sắp xếp và chiều sắp xếp, em ánh xạ qua `Map` whitelist `SORT_COLUMN_MAP` và chỉ chấp nhận `ASC` hoặc `DESC`, nên không có chuỗi người dùng nào được nối trực tiếp vào câu SQL.

9. **Tại sao `sanitizeInput` lại bỏ qua các trường mật khẩu (`password`, `totpCode`)?**
   Vì nếu chạy thư viện `xss()` lên mật khẩu có ký tự đặc biệt như `<`, `>`, `&`, mật khẩu sẽ bị biến đổi trước khi băm hoặc so sánh với `bcryptjs`, làm người dùng không đăng nhập được. Các trường text hiển thị khác đều được lọc đệ quy ở cả `req.body` và `req.query`.

10. **Khi Admin hủy đơn hàng 2 lần liên tiếp thì tồn kho có bị cộng trùng không?**
    Không. Trong `orders.service.js`, em bọc trong `withTransaction` kèm khóa dòng `SELECT ... FOR UPDATE` và chỉ cộng hoàn tồn kho / trả `license_keys` về `AVAILABLE` khi `nextStatus === 'CANCELLED' && existing.status !== 'CANCELLED'`.

11. **Làm sao tách biệt công việc của A và B trên Git để không đè code nhau?**
    Nhóm chia rõ phạm vi theo thư mục/module: A làm trên `feat/a-core-admin-hardening`, B làm trên `feat/b-portal-crypto-ai`. Khi cần kiểm thử tích hợp hai phần, em tạo nhánh test cục bộ riêng (`test/integration-ab`) để merge và chạy thử, tuyệt đối không chỉnh sửa hay push đè lên nhánh của B.

---

## 6. Kịch bản demo Phần A trong 3–5 phút

### Chuẩn bị trước khi lên bàn demo
- **Tài khoản:** 1 tài khoản `ADMIN` (đã quét QR 2FA TOTP vào điện thoại, có thể chuẩn bị sẵn 1 tài khoản phụ để demo lockout `423`).
- **File mẫu:** [products_sample.json](specs/sample-files/products_sample.json), [products_sample.xml](specs/sample-files/products_sample.xml), 1 file `xxe_test.xml` chứa `<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>`, 1 file `fake_shell.jpg` (file text/JS đổi đuôi `.jpg`), và 1 ảnh hóa đơn bất kỳ (`.png`/`.jpg` thật) để demo OCR.
- **Tab mở sẵn:** Giao diện `/login` → Admin (`/admin/products`, `/admin/orders`, `/admin/security`), Swagger UI `http://localhost:5000/docs`, và Terminal/Postman có sẵn lệnh test nhanh.

### Thứ tự bấm demo (từ dễ → ấn tượng)
1. **Phút 1 — Quản trị Product & Tối ưu UX (`/admin/products`):**
   - Nhấn `Alt + H` mở bảng phím tắt → `Alt + N` mở form thêm mới → tải ảnh thật vào OCR (nói rõ đang chạy fallback khi chưa có key) → nhấn `Alt + S` lưu.
   - Tắt 1–2 cột ở thanh **Ẩn/Hiện cột**, nhấn `F5` để chứng minh cấu hình giữ nguyên qua `localStorage`.
   - Tick 2 dòng → **Sao chép nhiều (`Alt + C`)** → tick 2 bản sao → **Xóa nhiều (`Alt + D`)**.
2. **Phút 2 — Import/Export & Bảo mật file (SEC-04, SEC-05, SEC-06):**
   - Export `.xlsx` (nếu có sản phẩm tên `=CMD|'/C calc'!A0` thì mở lên cho thầy thấy dấu `'` vô hiệu hóa công thức).
   - Import `xxe_test.xml` → chỉ thẳng HTTP `400` chặn XXE.
   - Upload `fake_shell.jpg` → chỉ thẳng HTTP `400` chặn sai Magic Bytes.
3. **Phút 3 — Xác thực & Chống Brute-force (SEC-01):**
   - Đăng nhập sai mật khẩu 5 lần liên tiếp (tài khoản phụ) → lần 1–4 trả `401`, lần 5 trả `423 Locked`.
   - *(Nếu thầy hỏi sâu về 2FA)* Mở `auth.middleware.js` dòng 38–44 cho thấy chặn `decoded.purpose` (`challengeToken` không bypass được).
4. **Phút 4 — Admin Orders & Security Audit Log (SEC-08):**
   - Qua `/admin/orders` chỉ badge **HMAC Hợp lệ**, thử duyệt/hủy đơn (tồn kho cộng hoàn đúng 1 lần).
   - Qua `/admin/security` tải lại bảng `audit_logs` để thầy thấy đủ sự kiện vừa tạo (`ACCOUNT_LOCKED`, `XXE_ATTEMPT_BLOCKED`, `MALICIOUS_UPLOAD_BLOCKED`, `ORDER_STATUS_UPDATED`).

---

## 7. Điểm cần nói khéo / minh bạch nếu thầy hỏi sâu

1. **Chưa cấu hình `GEMINI_API_KEY` thật:**
   > *"Hiện nhóm chưa gắn key Gemini thật vào môi trường demo, nên phần OCR phiếu nhập đang chạy ở chế độ fallback an toàn để kiểm chứng luồng xử lý và không làm sập hệ thống; chỉ cần thêm `GEMINI_API_KEY` vào `.env` là chuyển thẳng sang gọi Gemini Vision thật mà không phải sửa code."*
2. **Chưa đưa SMTP / Telegram vào phạm vi báo cáo:**
   > *"Trong buổi bảo vệ hôm nay, em tập trung báo cáo phần cốt lõi gồm 2FA TOTP chuẩn offline, bảo mật API/file và khu vực quản trị Admin. Các kênh gửi OTP ngoài như SMTP/Telegram nằm ngoài phạm vi triển khai báo cáo của em."*
3. **Hai endpoint `contacts` và `POST /api/ai/analyze-logs` trên nhánh A đang là skeleton `501`:**
   > *"Trên nhánh Phần A hiện đứng độc lập, module liên hệ và API AI phân tích log đang để skeleton `501` chờ hợp nhất với phần của Thành viên B. UI phía em đã xử lý sẵn mã `501` để không gây lỗi giao diện, và khi ghép với nhánh tích hợp của B thì cả hai luồng đều hoạt động thông suốt."*
4. **Chạy kiểm thử tích hợp DB thật / Meilisearch:**
   > *"Trên máy có Docker Desktop và PostgreSQL/Meilisearch chạy lên thì chỉ cần `docker compose up -d` và chạy bộ `npm run demo` là kiểm chứng trực tiếp với dữ liệu thật; riêng các test case bảo mật lõi của Phần A (lockout, rate limit, chặn `challengeToken`, XXE, Formula Injection, Magic Bytes) em đã kiểm chứng trực tiếp trên Express API."*
