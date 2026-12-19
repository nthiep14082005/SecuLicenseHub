# Hướng dẫn kiểm thử SecuLicense Hub

Dùng bản tích hợp trên máy để kiểm tra tìm kiếm, 12 ca chức năng và 8 ca bảo mật của hai môn. Chạy nhóm **MS** trước khi nhập thêm sản phẩm để đối chiếu được số lượng. Muốn thử nhanh trong 5 phút, làm MS-01 đến MS-05, sau đó làm FUNC-10.

## 1. Chuẩn bị

Từ thư mục `SecuLicenseHub`, mở Docker Desktop và PowerShell. Chỉ cần cài thư viện ở lần đầu hoặc khi lockfile thay đổi.

```powershell
npm ci
npm --prefix server ci
npm --prefix client ci
npm run demo
```

Nếu demo đã chạy thì dùng luôn cửa sổ mới cho các lệnh bên dưới. Nếu vừa đổi mã backend, dừng tiến trình cũ bằng Ctrl+C rồi chạy lại `npm run demo`. Lệnh này xây dựng giao diện, tạo `.env.demo` lần đầu, khởi động PostgreSQL và Meilisearch riêng, nạp dữ liệu mẫu và đồng bộ chỉ mục. Dữ liệu lần trước vẫn được giữ lại.

| Nơi kiểm tra | Cách dùng |
|---|---|
| [Trang khách hàng](http://localhost:5173) | Đăng nhập bằng `customer1@seculicense.vn`. Dùng `customer2@seculicense.vn` cho ca phân quyền. |
| Quản trị | Dùng cửa sổ riêng tư hoặc hồ sơ trình duyệt khác. Đăng nhập `admin@seculicense.vn`, mở menu tài khoản → **Vào trang Quản trị (Admin)**. Đường dẫn quản trị được tạo theo phiên. |
| Mật khẩu mẫu | Dùng giá trị `SEED_PASSWORD` trong `.env.demo`. Không đưa tệp này, mã OTP, token, QR thiết lập 2FA hoặc key đã giải mã vào báo cáo. |
| [API](http://localhost:5000/api/health) và [Swagger](http://localhost:5000/docs) | API phải trả HTTP 200 và `database = connected`. Trong Swagger chọn GET /api/search → Try it out → Execute. |
| [Meilisearch](http://127.0.0.1:57700/health) | Mong đợi `status = available`. Nếu danh mục cũ, mở trang quản trị sản phẩm → **Đồng bộ tìm kiếm**. |

Mở F12 → Network → Fetch/XHR, lọc `search`. Đợi khoảng 250 ms sau khi ngừng gõ. Với từ khóa hợp lệ, `message = Tìm kiếm thông minh` cho biết API đã dùng Meilisearch. Khi bỏ trống từ khóa hoặc dùng PostgreSQL dự phòng, API trả `Danh mục sản phẩm`. Chỉ nhìn thấy đúng sản phẩm chưa đủ để xác nhận Meilisearch đang chạy.

## 2. Kiểm thử tìm kiếm

Mỗi lần thử hãy chọn **Tất cả**, xóa **Giá tối đa** và thay toàn bộ nội dung ô tìm kiếm, trừ khi bảng hướng dẫn khác. Số lượng dưới đây áp dụng cho bộ mẫu ban đầu gồm 45 sản phẩm, 9 sản phẩm mỗi nhóm.

| Mã | Thao tác | Kết quả mong đợi |
|---|---|---|
| MS-01 | Xóa từ khóa, chuyển trang trước và sau | 45 sản phẩm, 4 trang theo thứ tự mã, trang cuối có 9 dòng. |
| MS-02 | Gõ `ban quyen jetbrains`, sau đó `Bản quyền JetBrains!` | Cả hai lần chỉ có **JetBrains All Products Pack**. Không hiện Bản đồ. |
| MS-03 | Gõ `tai lieu bao mat` và `TÀI LIỆU   BẢO MẬT` | Chỉ có **Bảo mật Web**, giá 90.000 đ. |
| MS-04 | Gõ `ma nguon node 2fa` | Chỉ có **Node.js Auth & 2FA**. |
| MS-05 | Thử `jetbrain`, rồi `jetbrans` | Cả hai tìm được JetBrains. Ca sai chính tả cần Meilisearch. |
| MS-06 | Thử riêng `giay phep`, `ebook`, `giao dien`, `han muc api` | Lần lượt thấy nhóm License Key, E-Book Kỹ thuật, Plugin & UI Kit, API Quota. Mỗi nhóm có 9 dòng. |
| MS-07 | Gõ `jetbrains`, chọn API Quota. Chọn lại Tất cả, đặt giá tối đa 1.000.000, sau đó 1.250.000 | Hai lượt đầu không có kết quả. Giá đúng bằng mức trần vẫn tìm được JetBrains. |
| MS-08 | Gõ `ban quyen zzznonexistent` hoặc `!!!` | Không có kết quả, không trả toàn bộ kho. Xóa từ khóa thì danh mục trở lại. |
| MS-09 | Chạy đoạn PowerShell bên dưới | Có 5 sản phẩm thỏa điều kiện, hai trang lần lượt có 3 và 2 dòng, không trùng mã. |
| MS-10 | Từ trang 3, gõ nhanh `jet` rồi thay bằng `tai lieu bao mat` | Kết quả cuối thuộc từ khóa mới, tự về trang 1. |
| MS-11 | Tạo sản phẩm thử `OrbitCatalog`, đổi thành `LunarShelf`, sao chép rồi xóa bản sao. Tìm lại sau mỗi thao tác. | Tên cũ biến mất, tên mới hiện đúng. Số kết quả tên mới lần lượt là 1, 2 và 1. Xóa dòng thử sau khi xong. |
| MS-12 | Ghi số lượng một sản phẩm còn hàng. Đặt 1 đơn vị, tìm lại, sau đó để Admin hủy đơn khi còn PENDING. | Tồn kho giảm 1 rồi trở lại đúng số ban đầu. Không thể hủy cùng đơn lần thứ hai. |
| MS-13 | Bấm micro trên Edge hoặc Chrome, cho phép dùng micro, nói “Bản quyền JetBrains” | Ô tìm kiếm nhận câu nói và trả đúng sản phẩm. Ghi riêng lỗi nhận giọng nói nếu văn bản nhận được khác câu đã nói. |
| MS-14 | Trong Swagger thử `limit=0`, `page=0`, `maxPrice=-1` từng lần | Mỗi lần nhận HTTP 400. Đồng bộ chỉ mục yêu cầu Admin, thiếu phiên trả 401, tài khoản khách trả 403. |

### Đối chiếu phân trang qua API

```powershell
$keyword = [uri]::EscapeDataString('tai lieu')
$category = [uri]::EscapeDataString('E-Book Kỹ thuật')
$searchUrl = "http://localhost:5000/api/search?q=$keyword&type=$category&maxPrice=150000&limit=3"
$first = Invoke-RestMethod "$searchUrl&page=1"
$second = Invoke-RestMethod "$searchUrl&page=2"
$first.message
$first.pagination | Format-Table -AutoSize
$first.data.Count
$second.data.Count
$items = @($first.data) + @($second.data)
$items | Format-Table ProductID, ProductName, Price -AutoSize
($items.ProductID | Sort-Object -Unique).Count
```

Giá năm sản phẩm từ 90.000 đến 150.000 đ. Cột cuối của kết quả phân trang là `totalPages = 2`. Lệnh cuối in `5`. Khi danh mục đã được chỉnh sửa, đối chiếu theo giá, loại và mã thực tế thay cho số lượng mẫu.

## 3. Kiểm thử chức năng theo đề cương

Chạy FUNC-10 trước khi thay đổi danh mục. Dành riêng các dòng tên bắt đầu bằng `QA-` cho thao tác quản trị. Chỉ xóa dữ liệu thử chưa gắn đơn hàng.

| Mã | Thao tác | Điều kiện đạt |
|---|---|---|
| FUNC-01 | Mở Swagger và kiểm tra API theo mục 1. | Trang tài liệu mở được, trạng thái DB là connected. |
| FUNC-02 | Đăng ký khách thử, quan sát thanh độ mạnh mật khẩu, đăng nhập rồi đăng xuất. Đăng nhập Admin và vào quản trị qua menu tài khoản. | Khách không có quyền thao tác quản trị. Admin mở được sản phẩm, hóa đơn, nhật ký và hỗ trợ. Phiên bật 2FA yêu cầu bước xác minh. |
| FUNC-03 | Đổi số dòng trang sản phẩm lần lượt 10, 12, 15. | Với 45 sản phẩm tương ứng 5, 4, 3 trang. Trang cuối không lặp mã trang trước. |
| FUNC-04 | Alt+N tạo `QA-Studio`, loại License Key, đơn vị Key, số lượng 3, giá 50.000. Alt+S lưu. Chọn dòng, Alt+V xem, Esc đóng, Alt+E sửa giá thành 60.000 rồi lưu. | Có mã mới, giá thay đổi và UpdateDate mới hơn. API danh sách trả 10 trường, Price là số. |
| FUNC-05 | Sau FUNC-06, thử xóa một bản sao rồi chọn hai bản sao để xóa nhiều bằng Alt+D. Thử hủy xác nhận trước khi đồng ý. | Khi hủy, số dòng không đổi. Khi đồng ý, số dòng giảm đúng 1 rồi 2. Kiểm tra lại bên khách. |
| FUNC-06 | Sao chép `QA-Studio`, sau đó chọn cả hai dòng và nhấn Alt+C. | Có 4 mã riêng, tên mới có hậu tố và ngày tạo mới. Quy chuẩn yêu cầu ` (Bản sao)`. Nếu còn hiện ` (Copy)`, ghi nhận sai khác tên. |
| FUNC-07 | Dùng Alt+X xuất XLSX, JSON và XML. Mở từng tệp. | Đọc được tiếng Việt, dữ liệu giá và số lượng đúng. Đủ ProductID, ProductName, PathImage, ProductType, Quantity, Unit, Price, Description, CreateDate, UpdateDate. |
| FUNC-08 | Tạo bản sao [JSON mẫu](../specs/sample-files/products_sample.json) và [XML mẫu](../specs/sample-files/products_sample.xml). Đặt tên thử riêng. Dùng XLSX đã xuất chỉ giữ tiêu đề và một dòng thử. Alt+I nhập từng định dạng. Thử tiếp tệp hai dòng có một giá âm. | Ba tệp hợp lệ tạo đúng số dòng. Tệp lỗi trả 400, báo dòng sai và không thêm dòng còn lại. Không nhập lại toàn bộ danh mục mẫu. |
| FUNC-09 | Ẩn CreateDate và UpdateDate, nhấn F5. Mở trợ giúp Alt+H, đóng bằng Esc. Thử Alt+N/S/E/V/D/C/I/X ngoài ô nhập liệu. | Cấu hình cột được giữ. Khi gõ trong ô nhập, chỉ Alt+S và Esc tác động đến biểu mẫu. |
| FUNC-10 | Thực hiện luồng mua hàng dưới đây. | Đơn, kho, mã, tệp và hỗ trợ nhất quán ở hai phiên. |
| FUNC-11 | Chạy MS-02 đến MS-05 và MS-13. | Ghi tách kết quả tìm bằng văn bản và bằng micro. |
| FUNC-12 | Khi có Gemini, hỏi “Gợi ý UI Kit còn hàng dưới 1 triệu”. Mở sản phẩm được gợi ý. Ở form thêm mới, thử OCR bằng ảnh phiếu nhập mẫu rõ chữ. | Sản phẩm có thật, đúng giá, còn hàng. So sánh tên, loại, số lượng, đơn vị, giá và mô tả với ảnh. Không tự điền dữ liệu bịa cho trường bị thiếu. |

### FUNC-10 · Luồng mua hàng trong hai cửa sổ

1. Khách 1 tìm **Bảo mật Web**, mở chi tiết, ghi lại SHA-256, giá và tồn kho. Thêm 1 bản vào giỏ.
2. Đặt đơn, ghi mã đơn. Chọn **Kiểm chứng HMAC**. Đơn phải còn nguyên vẹn. Bản demo ẩn QR thanh toán và hiện hướng dẫn thử nghiệm. Kiểm tra URL VietQR, tổng tiền và nội dung chuyển khoản bằng bộ test tự động ở mục 5. Không chuyển tiền.
3. Mở **Kho bản quyền** khi đơn còn PENDING. Khách chưa được xem mã hoặc tải tệp.
4. Admin vào **Hóa đơn & HMAC**, xác định đúng mã đơn rồi chọn **Duyệt**. Đơn chuyển sang CONFIRMED.
5. Khách 1 bấm **Làm mới** trong kho, chọn **Xem mã**, sau đó **Ẩn mã** và **Tải tài nguyên**. Mở ZIP, kiểm tra README.txt và đối chiếu mã băm bằng `Get-FileHash -Algorithm SHA256 -LiteralPath 'đường-dẫn-tệp.zip'`. So sánh không phân biệt chữ hoa và chữ thường.
6. Khách 2 mở kho bằng tài khoản riêng. Đơn của khách 1 không xuất hiện. Khách 1 gửi liên hệ có tiêu đề `QA-Hỗ trợ`. Admin mở **Yêu cầu hỗ trợ** và đánh dấu đã xử lý.

Nếu thiếu khóa, muốn thử Gemini trên demo thì thêm `GEMINI_API_KEY` vào `.env.demo` rồi khởi động lại demo. Khi dịch vụ không khả dụng, chatbot chỉ tra từ khóa, báo cáo dùng thống kê tại chỗ và OCR có thể trả 503. Đánh dấu các bước Gemini là **Chưa kiểm tra**, kể cả khi tra cứu tại chỗ hoạt động.

## 4. Kiểm tra phòng thủ trong môi trường thử nghiệm

Bộ test ở mục 5 tạo PostgreSQL tạm, tự tạo người dùng và đơn hàng rồi dọn dữ liệu. Dùng bộ này cho ca khóa tài khoản, sai chữ ký và phân quyền. Không sửa trực tiếp hóa đơn demo hoặc khóa tài khoản Admin dùng để thuyết trình.

| Mã | Cách kiểm tra | Bằng chứng cần ghi |
|---|---|---|
| SEC-01 · Đăng nhập và TOTP | Xem hai ca tự động về đăng nhập sai và TOTP. Kiểm tra riêng chính sách giới hạn tốc độ trong môi trường thử. | 4 lần sai đầu trả 401, lần thứ 5 trả 423, không mất tài khoản. Token chờ 2FA không cấp quyền truy cập. Chính sách quá 10 yêu cầu xác thực trong 15 phút cần kiểm tra riêng cho 429 và RATE_LIMIT_AUTH_BLOCKED. |
| SEC-02 · Tham số truy vấn | Dùng tên có dấu nháy như `QA-O'Neil` trong trang sản phẩm, lọc đúng tên. Kiểm tra từ khóa không tồn tại và tham số phân trang sai. Đối chiếu truy vấn tham số hóa trong mã. | Không lỗi 500 hoặc lộ chi tiết SQL. Dữ liệu ngoài phạm vi lọc không xuất hiện. Đây là kiểm tra hồi quy cơ bản. |
| SEC-03 · Liên hệ và CSP | Gửi chuỗi minh họa `<b>QA-Hỗ trợ</b>`, xem hộp thư Admin. Kiểm tra thêm ca tự động làm sạch liên hệ. Trong Network mở phản hồi HTML chính của trang khách và kiểm tra Content-Security-Policy. | Nội dung hiển thị dưới dạng chữ, không thành phần tử HTML. Ghi riêng nếu CSP chỉ có trên API, không tính đạt CSP cho giao diện. |
| SEC-04 · XML | Dùng bản sao XML mẫu, thêm dòng khai báo vô hại `<!DOCTYPE Products>` trước thẻ gốc, sau khai báo XML nếu có. Nhập bằng tài khoản Admin. | HTTP 400, không thêm sản phẩm, nhật ký XXE_ATTEMPT_BLOCKED. |
| SEC-05 · Excel | Tạo sản phẩm thử có tên `=1+1`, xuất XLSX và kiểm tra giá trị ô tên. | Ô là văn bản có tiền tố bảo vệ, không tính thành số 2. |
| SEC-06 · Ảnh và tệp tải | Chọn tệp chữ chỉ chứa `QA` được đặt tên `qa.jpg` làm ảnh. Chạy bộ test kiểm tra liên kết hết hạn và token đã đổi. | Ảnh bị từ chối với 400. Liên kết sai hoặc hết hạn trả 403. Nếu chưa kiểm tra việc giới hạn thư mục tệp riêng, ghi rõ phần còn thiếu. |
| SEC-07 · Toàn vẹn và quyền sở hữu | Xem các ca giá từ DB, HMAC và giao hàng trong bộ test. Làm thêm bước 6 của FUNC-10. | Giá lấy từ DB. Đơn bị thay đổi trong DB tạm cho kết quả `valid=false`. Khách khác bị từ chối xem mã và xin liên kết với 403. |
| SEC-08 · Nhật ký và AI | Sau SEC-04 và SEC-06 trên demo, mở trang nhật ký Admin, lọc CRITICAL rồi chọn **Phân tích bằng AI**. | Đối chiếu hành động, thời điểm và mức cảnh báo. Phản hồi có riskLevel, summary, threats, recommendedActions. Chỉ `source=gemini` xác nhận dịch vụ AI. Sự kiện từ DB kiểm thử tạm không xuất hiện trên demo. |

## 5. Chạy tự động và ghi kết quả

Giữ Docker Desktop hoạt động. Mở PowerShell mới tại thư mục dự án. Mỗi lượt chạy dùng container riêng và không cần dừng demo.

```powershell
# PostgreSQL 16 và Meilisearch v1.11
$env:TEST_MEILI = '1'
npm test

# PostgreSQL dự phòng, không dùng Meilisearch
$env:TEST_MEILI = '0'
npm test
Remove-Item Env:TEST_MEILI
```

| Chế độ | Mốc đối chiếu của bản này |
|---|---|
| Có Meilisearch | 17 đạt, 0 lỗi. Bao gồm kiểm tra thứ tự cập nhật tên, xóa bản sao và đồng bộ tồn kho sau đặt và hủy đơn. |
| Dự phòng | 16 đạt, 0 lỗi, bỏ qua 1 ca cần đọc chỉ mục thật. Có thể xuất hiện cảnh báo không kết nối được Meilisearch. Tìm theo cụm từ vẫn hoạt động, không yêu cầu tự sửa lỗi chính tả. |

Kết quả tự động không thay thế việc thử micro, Gemini, giao diện, xuất tệp và các bước thủ công khác. Dùng mẫu sau cho từng lượt, ghi thêm ngày, trình duyệt và mã commit từ `git rev-parse --short HEAD`.

| Mã ca | Người thử | Dữ liệu và thao tác | Kết quả thực tế | Đạt / Lỗi / Chưa kiểm tra | Ảnh hoặc log đã che thông tin nhạy cảm |
|---|---|---|---|---|---|
| MS-02 | | | | | |
| FUNC-10 | | | | | |
| SEC-07 | | | | | |

Sau khi thử, xóa các sản phẩm QA chưa gắn đơn, khôi phục cột và bộ lọc. Nếu cần dừng demo, nhấn Ctrl+C tại cửa sổ chạy ứng dụng rồi chạy `docker compose --env-file .env.demo -f compose.demo.yml stop`. Lệnh này giữ dữ liệu cho lần sau.
