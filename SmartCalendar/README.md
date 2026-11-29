# 📅 SmartCalendar – Lịch Nhắc Nhở Âm - Dương Pro

Ứng dụng web lịch nhắc nhở theo **Âm lịch & Dương lịch**, chạy hoàn toàn bằng `index.html`.
Không cần server, Python hay cơ sở dữ liệu. Phù hợp để đưa lên **GitHub Pages**.

## ✨ Tính năng

- Lịch tháng hiển thị song song ngày Dương lịch và Âm lịch, có Can Chi.
- Danh mục ngày lễ cố định (Âm lịch truyền thống và Dương lịch) kèm ý nghĩa.
- **Ngày giỗ gia đình, ngày kỷ niệm và sinh nhật riêng**:
  - Tự quy đổi Âm sang Dương mỗi năm.
  - Tự tính "Giỗ đầu", "Giỗ lần thứ N", "Kỷ niệm N năm", "Tròn N tuổi".
  - Giỗ ngày 30 rơi vào tháng âm thiếu sẽ tự lùi về ngày 29.
- Lịch nhắc có chu kỳ lặp theo ngày, tuần, tháng hoặc năm. Chu kỳ tháng và năm có thể tính theo Âm lịch.
- Tìm kiếm và lọc theo chủ đề ngay trên lịch.
- Đếm ngược lịch nhắc gần nhất và hồ sơ cần gia hạn gần nhất.
- Thông báo trình duyệt khi lịch đến hạn.
- Xuất/nhập JSON để sao lưu, xuất Excel.
- Giao diện sáng/tối, hiển thị tốt trên điện thoại, cài được như ứng dụng (PWA), dùng được khi mất mạng.
- Mã khóa tùy chọn để che dữ liệu khi dùng chung máy.

## 🚀 Đưa lên GitHub Pages

1. Tạo repository mới trên GitHub, ví dụ `SmartCalendar`.
2. Tải **toàn bộ** nội dung thư mục này lên repository. Cách tải:
   - **Trên web:** chọn *Add file → Upload files*, kéo thả tất cả file và thư mục, kể cả `vendor/`, `css/` và `icons/`.
   - **Dùng Git:**
     ```bash
     git init
     git add .
     git commit -m "SmartCalendar - ban web tinh"
     git branch -M main
     git remote add origin https://github.com/<ten-ban>/SmartCalendar.git
     git push -u origin main
     ```
3. Vào **Settings → Pages**. Ở mục *Build and deployment*, chọn *Deploy from a branch*, rồi chọn branch `main` và thư mục `/ (root)`. Bấm **Save**.
4. Sau 1–2 phút, trang sẽ có tại `https://<ten-ban>.github.io/SmartCalendar/`.

> Muốn dùng thử trên máy, chỉ cần nhấp đúp `index.html`. Riêng tính năng dùng khi mất mạng và cài như app (PWA) chỉ hoạt động khi chạy qua `https://`, tức là trên GitHub Pages.

## 💾 Dữ liệu được lưu ở đâu?

- Dữ liệu nằm trong **localStorage của trình duyệt** trên từng thiết bị. Nó **không** được gửi lên GitHub hay bất kỳ server nào.
- Mỗi trình duyệt và mỗi thiết bị có dữ liệu riêng. Muốn chuyển sang máy khác, dùng **Dữ liệu → Xuất JSON** rồi **Nhập JSON** ở máy kia.
- Xóa dữ liệu duyệt web (site data) cũng sẽ xóa lịch. Hãy **xuất JSON định kỳ** để sao lưu.

## 🔒 Về mã khóa

Mã khóa chỉ là lớp che màn hình để người dùng chung máy không xem được. Nó **không mã hóa** dữ liệu.
Mã được lưu dưới dạng băm SHA-256, chỉ trong trình duyệt của bạn.

## 🔄 Cập nhật phiên bản mới

Khi sửa `css/style.css` hoặc giao diện, hãy tăng số phiên bản ở 3 chỗ sau để trình duyệt tải bản mới:

- `CACHE_NAME` trong `sw.js`
- `style.css?v=...` trong `index.html`
- `style.css?v=...` trong danh sách `ASSETS` của `sw.js`

## 📁 Cấu trúc

```
index.html          Toàn bộ giao diện và logic
css/style.css       Giao diện tùy chỉnh
sw.js               Service worker (dùng khi mất mạng, thông báo)
manifest.json       Cấu hình cài đặt như app (PWA)
icons/              Biểu tượng ứng dụng
vendor/             Bootstrap 5.3, Bootstrap Icons, font Be Vietnam Pro, lunar-javascript, SheetJS
.nojekyll           Yêu cầu GitHub Pages phục vụ file nguyên trạng
```

## 📚 Thư viện sử dụng

[Bootstrap 5.3](https://getbootstrap.com) · [Bootstrap Icons](https://icons.getbootstrap.com) · [lunar-javascript](https://github.com/6tail/lunar-javascript) · [SheetJS](https://sheetjs.com) · [Be Vietnam Pro](https://fonts.google.com/specimen/Be+Vietnam+Pro)
