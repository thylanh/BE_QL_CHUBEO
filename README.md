## Multi-branch setup

Dự án hiện vận hành theo mô hình đa chi nhánh:

- `branches`: danh sách các chi nhánh trong hệ thống
- `users`: người dùng gắn với một `branch_id`
- `sessions`: lưu `branch_id` đang hoạt động để xác minh quyền truy cập trên mọi API

Thứ tự chạy migration cho DB đang hoạt động:
1. `migrations/remove-tenants.sql` (nếu DB trước đó từng tạo bảng `tenants` và cột `tenant_id`)
2. `migrations/branch-management.sql`
3. `migrations/branch-isolation.sql`

Backend không tin dữ liệu `branchId` tùy ý từ frontend cho `MANAGER`/`STAFF`; giá trị lấy từ session token do server sinh ra (`ADMIN` có thể chuyển chi nhánh hoặc truyền `branchId` để thao tác trên từng chi nhánh).

## Cấu trúc module

src/
modules/
menu/ # Quản lý thực đơn và định mức nguyên liệu
auth/ # Đăng nhập, session và AuthGuard
user/ # Quản lý tài khoản người dùng và phân quyền
orders/ # Thực đơn và đơn hàng
inventory/ # Tồn kho
employees/ # Quản lý nhân sự, chấm công và lương
attendance/ # Chấm công nhân viên
payroll/ # Tính lương và bảng lương nhân viên
reports/ # Báo cáo doanh thu
cashbook/ # Ghi nhận khoản thu và chi ngoài đơn hàng
shared/
database.service.ts # Kết nối, transaction và khởi tạo schema
database.module.ts # Module database dùng chung

Chỉ role `ADMIN` được quản lý người dùng/tài khoản:

- `GET /api/users`
- `POST /api/users/register`
- `PATCH /api/users/:id`
- `DELETE /api/users/:id`

### Auth

- `POST /api/auth/login` (tùy chọn `branchId` cho `ADMIN`; cấp session qua `HttpOnly; SameSite; Secure` cookie `access_token` và trả về `accessToken`)
- `GET /api/auth/me` (thông tin user, `branchId`, `branch` hiện tại)
- `POST /api/auth/switch-branch` (`ADMIN`, body `{ "branchId": "..." }` để chuyển chi nhánh đang làm việc của session)
- `POST /api/auth/logout` (xóa session DB và xóa cookie `access_token`)

### User

- `GET /api/users?branchId=` (ADMIN, tùy chọn lọc theo chi nhánh)
- `POST /api/users/register` (ADMIN, hỗ trợ `branchId`)
- `PATCH /api/users/:id` (ADMIN, hỗ trợ đổi `branchId`)
- `DELETE /api/users/:id` (ADMIN)
  `User` module quản lý thông tin tài khoản người dùng và phân quyền. Các API này dùng `AuthGuard` và `Roles('ADMIN')` để kiểm soát quyền admin. Body đăng ký tài khoản bao gồm:
  Dữ liệu trả về gồm `id`, `username`, `name`, `role`, `status`, `email`, `phone` và `createdAt`. Khi cập nhật user, `password` là tùy chọn; nếu gửi thì phải dài tối thiểu 6 ký tự.

### Branches

Chạy `migrations/remove-tenants.sql` (nếu có DB cũ), sau đó chạy `migrations/branch-management.sql` và `migrations/branch-isolation.sql`.

- `GET /api/branches` (ADMIN, MANAGER): danh sách chi nhánh trong hệ thống (kèm `tableCount`, `employeeCount`).
- `GET /api/branches/summary?from=YYYY-MM-DD&to=YYYY-MM-DD` (ADMIN): tổng hợp riêng biệt doanh thu (`totalRevenue`, `todayRevenue`, `monthRevenue`, `revenue`), đơn hàng, tồn kho, thu chi, thực đơn và nhân sự của từng chi nhánh (kèm tổng toàn hệ thống ở root).
- `GET /api/branches/:id/summary?from=YYYY-MM-DD&to=YYYY-MM-DD` (ADMIN, MANAGER): tổng hợp riêng của chi nhánh `:id` kèm doanh thu (`totalRevenue`, `todayRevenue`, `monthRevenue`, `revenue`) (`MANAGER` chỉ xem được chi nhánh của mình).
- `GET /api/branches/:id` (ADMIN, MANAGER): chi tiết chi nhánh.
- `POST /api/branches` (ADMIN): tạo chi nhánh.
- `POST /api/branches/:id/switch` (ADMIN): chuyển session hiện tại sang thao tác trên chi nhánh `:id`.
- `PATCH /api/branches/:id` (ADMIN): cập nhật một phần thông tin.
- `DELETE /api/branches/:id` (ADMIN): xóa nếu không có tài khoản, phiên đăng nhập hoặc dữ liệu nghiệp vụ liên quan.

Body tạo chi nhánh: `{"code":"CN-02","name":"Chi nhánh 2","address":"...","phone":"...","managerName":"...","status":"ACTIVE","tableCount":12,"isHeadquarters":false}`. Mã chi nhánh không trùng; hệ thống chỉ có tối đa một trụ sở chính.

### Cô lập dữ liệu theo chi nhánh

Tất cả các module nghiệp vụ (`orders`, `reports`, `menu`, `inventory`, `cashbook`, `employees`, `attendance`, `payroll`, `calendar`) đều tự động cô lập dữ liệu theo `branchId` từ session hiện tại:
- `MANAGER` và `STAFF` chỉ đọc/ghi được dữ liệu thuộc chi nhánh của mình.
- `ADMIN` có thể chuyển chi nhánh qua `POST /api/auth/switch-branch` (hoặc `POST /api/branches/:id/switch`), hoặc truyền `?branchId=<id>` / header `x-branch-id: <id>` để thao tác riêng trên từng chi nhánh.

### Orders

- `GET /api/orders/menu`
- `GET /api/orders?period=today|week|month` (mặc định `today`)
- `GET /api/orders/:id/receipt` (dữ liệu hóa đơn khổ nhiệt 80 mm)
- `POST /api/orders`
- `PATCH /api/orders/:id/status` (ADMIN, MANAGER)
  `GET /api/orders` lọc đơn theo ngày tạo:
  `GET /api/orders/:id/receipt` trả dữ liệu để giao diện dựng và in bill nhiệt 80 mm:

### Menu

- `GET /api/menu?active=true|false`
- `GET /api/menu/:id`
- `POST /api/menu` (ADMIN, MANAGER)
- `PATCH /api/menu/:id` (ADMIN, MANAGER)
- `PATCH /api/menu/:id/active` (ADMIN, MANAGER)
- `DELETE /api/menu/:id` (ADMIN, MANAGER)

### Inventory

- `GET /api/inventory`
- `GET /api/inventory/summary` (số mặt hàng, mặt hàng sắp hết/hết hàng, giá trị tồn kho và doanh thu `totalRevenue`, `todayRevenue`, `monthRevenue`, `revenue` của chi nhánh)
- `GET /api/inventory/:id`
- `POST /api/inventory` (ADMIN, MANAGER; body: `{"name":"Dồi","unit":"bịch","conversionUnit":15,"quantity":10,"minQuantity":2,"costPrice":25000}`)
- `DELETE /api/inventory/:id` (ADMIN, MANAGER)
- `POST /api/inventory/:id/stock-in` (ADMIN, MANAGER; body: `{"quantity": 10}`)
- `POST /api/inventory/:id/stock-out` (ADMIN, MANAGER; body: `{"quantity": 2}`)
- `GET /api/inventory/transactions?from=YYYY-MM-DD&to=YYYY-MM-DD&inventoryItemId=&type=IN|OUT|ADJUSTMENT` (ADMIN, MANAGER)
- `GET /api/inventory/transactions/summary?from=YYYY-MM-DD&to=YYYY-MM-DD&inventoryItemId=` (ADMIN, MANAGER)

### Employees

- `GET /api/employees` (ADMIN, MANAGER)
- `GET /api/employees/:id` (ADMIN, MANAGER, STAFF)
- `POST /api/employees` (ADMIN, MANAGER)
- `PATCH /api/employees/:id` (ADMIN, MANAGER)
- `DELETE /api/employees/:id` (ADMIN)

### Attendance

- `GET /api/attendance?employeeId=&month=YYYY-MM&from=YYYY-MM-DD&to=YYYY-MM-DD&approvalStatus=PENDING|APPROVED|REJECTED` (ADMIN, MANAGER, STAFF; `STAFF` chỉ xem được của mình)
- `GET /api/attendance/summary?month=YYYY-MM&from=YYYY-MM-DD&to=YYYY-MM-DD&employeeId=` (ADMIN, MANAGER, STAFF; tổng hợp số ngày làm, số giờ làm, tăng ca, đi muộn và `branchRevenue` của chi nhánh trong kỳ)
- `POST /api/attendance/check-in` (ADMIN, MANAGER, STAFF; ghi nhận thời gian vào làm, xác định đi muộn sau 08:30)
- `POST /api/attendance/check-out` (ADMIN, MANAGER, STAFF; ghi nhận thời gian ra, tự động tính tổng phút/giờ làm và tăng ca > 8 giờ)
- `PATCH /api/attendance/:id` (ADMIN, MANAGER; chỉnh sửa giờ công `checkIn`/`checkOut`/`totalMinutes`/`hoursWorked`/`overtimeMinutes`, ghi chú lý do `reason`/`note` và trạng thái duyệt)
- `PATCH /api/attendance/:id/approve` hoặc `POST /api/attendance/:id/approve` (ADMIN, MANAGER; quản lý chỉnh sửa giờ công nếu cần, ghi chú lý do và duyệt công)

### Payroll

- `GET /api/payroll?employeeId=<employeeId>&month=YYYY-MM` (ADMIN, MANAGER, STAFF; ví dụ `month=2026-11`, `month` bắt buộc; `STAFF` chỉ xem được bảng lương của mình)
- `GET /api/payroll/my?month=YYYY-MM` (ADMIN, MANAGER, STAFF; xem bảng lương của chính nhân viên đang đăng nhập)
- `POST /api/payroll/calculate` (ADMIN, MANAGER; `month` tùy chọn, định dạng `YYYY-MM`; tính lương thực tế theo số giờ làm `(totalMinutes / 60) * hourlyRate + bonus - deduction`)
- `PATCH /api/payroll/:id` (ADMIN, MANAGER; chỉnh sửa bảng lương khi còn ở trạng thái `DRAFT`, không cho phép sửa khi đã `CONFIRMED` hoặc `PAID`)
- `PATCH /api/payroll/:id/confirm` hoặc `POST /api/payroll/:id/confirm` (ADMIN, MANAGER, STAFF; nhân viên xác nhận bảng lương của chính mình, chuyển trạng thái `DRAFT` -> `CONFIRMED`)
- `PATCH /api/payroll/:id/pay` (ADMIN, MANAGER; đánh dấu bảng lương đã thanh toán `PAID`)

### Reports

- `GET /api/reports/revenue?from=YYYY-MM-DD&to=YYYY-MM-DD` (ADMIN, MANAGER)
- `GET /api/reports/best-selling?from=YYYY-MM-DD&to=YYYY-MM-DD&limit=5` (ADMIN, MANAGER; mặc định tối đa 5 món, chỉ tính đơn `COMPLETED`, kèm `category`, `image`, `price`, `percentage`)
- `GET /api/reports/top-dishes?from=YYYY-MM-DD&to=YYYY-MM-DD&limit=5` (ADMIN, MANAGER; thống kê **Món Ăn Bán Chạy Nhất** kèm thông tin chi nhánh đang xem)
- `GET /api/reports/overview?period=month|quarter|year&year=YYYY&month=YYYY-MM&quarter=1..4&from=YYYY-MM-DD&to=YYYY-MM-DD` (ADMIN, MANAGER; thống kê tổng quan **Doanh thu** và **Chi phí** theo tháng/quý/năm hoặc khoảng ngày)
- `GET /api/reports/monthly-sales?year=YYYY` (ADMIN, MANAGER; **Doanh số hàng tháng** đủ 12 tháng `Thg 1`..`Thg 12`)
- `GET /api/reports/dashboard?period=year&year=YYYY&from=&to=` (ADMIN, MANAGER; tổng hợp cả 3 widget thống kê kèm `targets` và `dailyTargets`: `DAILY_MEAL_TARGET`, `DAILY_REVENUE_TARGET`, số suất/doanh thu hôm nay)
- `GET /api/reports/financial-summary?month=YYYY-MM&from=YYYY-MM-DD&to=YYYY-MM-DD` (ADMIN, MANAGER; bảng tổng hợp chỉ tiêu: Doanh thu, Giá vốn, Lãi gộp, Lương nhân viên, Tổng chi phí sổ thu chi, các chỉ tiêu thêm mới, Lợi nhuận, Tồn kho kèm Thực tế, Mục tiêu, % Hoàn thành, Chênh lệch)
- `GET /api/reports/indicators?month=YYYY-MM` (ADMIN, MANAGER; danh sách chỉ tiêu thêm mới & mục tiêu hệ thống theo tháng)
- `POST /api/reports/indicators` (ADMIN, MANAGER; thêm chỉ tiêu mới như Mặt bằng, Điện nước...; body: `{"name":"Mặt bằng","kind":"EXPENSE","month":"2026-12","actual":5000000,"target":5000000}`)
- `PATCH /api/reports/indicators/:id` (ADMIN, MANAGER; cập nhật chỉ tiêu)
- `DELETE /api/reports/indicators/:id` (ADMIN, MANAGER; xóa chỉ tiêu)
- `GET /api/reports/targets?month=YYYY-MM` (ADMIN, MANAGER; lấy mục tiêu đã lưu theo tháng)
- `PUT /api/reports/targets` hoặc `PATCH /api/reports/targets` (ADMIN, MANAGER; lưu mục tiêu cho các chỉ tiêu hệ thống `REVENUE`, `COGS`, `GROSS_PROFIT`, `PAYROLL`, `CASHBOOK_EXPENSE`, `NET_PROFIT`, `DAILY_MEAL_TARGET`, `DAILY_REVENUE_TARGET`)

### Sổ thu chi

- `GET /api/cashbook?type=INCOME|EXPENSE&from=YYYY-MM-DD&to=YYYY-MM-DD` (ADMIN, MANAGER, STAFF)
- `POST /api/cashbook` (ADMIN, MANAGER, STAFF)

### Calendar

- `GET /api/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD`
- `POST /api/calendar`
- `PATCH /api/calendar/:id`
- `DELETE /api/calendar/:id`

### Notifications & Health

- `GET /api/notifications?limit=30` (ADMIN, MANAGER, STAFF; thông báo thật theo chi nhánh: đơn hàng mới/đang xử lý, tồn kho dưới ngưỡng/hết hàng, bảng lương chờ xác nhận, chấm công chờ duyệt)
- `GET /api/health` (public; kiểm tra trạng thái service và database, dùng cho health check / keep-alive)

### Up Image

- `POST /api/uploads/image` (ADMIN, MANAGER; kiểm tra MIME type + magic bytes JPEG/PNG/WEBP/GIF, giới hạn tối đa 5MB)
