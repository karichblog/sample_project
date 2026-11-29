# DocScan Pro Web (.HTML) - Công Cụ Scan Giấy Tờ Hồ Sơ Chuẩn

Ứng dụng chạy trực tiếp trên trình duyệt web (không cần cài đặt Python hay phần mềm phức tạp), giúp bạn scan giấy tờ theo đúng tỷ lệ quy định, duỗi thẳng phối cảnh bằng **OpenCV.js**, ghép 2 mặt CCCD/Bằng lái xe lên trang A4 và xuất trực tiếp ra file **PDF** hoặc gói **.ZIP**.

## Cách sử dụng
1. Giải nén thư mục này.
2. Nhấp đúp mở file **`index.html`** bằng trình duyệt bất kỳ (Chrome, Edge, Safari, Firefox).
3. **Lưu ý:** Cần kết nối Internet ở lần mở đầu tiên để trình duyệt tải thư viện xử lý ảnh (`OpenCV.js`, `jsPDF`, `JSZip`). Toàn bộ ảnh giấy tờ của bạn được xử lý **100% cục bộ ngay trên trình duyệt**, không tải lên bất kỳ máy chủ nào nên đảm bảo bảo mật tuyệt đối.

## Các tính năng chính
- **Mẫu kích thước quy định chuẩn:** Hộ chiếu (`125 x 88 mm`), CCCD/Bằng lái xe (`85.6 x 53.98 mm`), Ảnh chân dung `4x6 cm`, `3x4 cm`, Hồ sơ `A4` dọc/ngang, và cắt tự do.
- **Tự động phát hiện 4 góc & Duỗi thẳng (OpenCV.js):** Tự nhận diện viền giấy tờ và cho phép kéo thả trực tiếp 4 điểm góc trên màn hình để nắn thẳng tài liệu bị chụp nghiêng.
- **Ghép 2 mặt CCCD / Bằng lái xe lên trang A4:** Tự động xếp mặt trước và mặt sau đúng kích thước thẻ ID-1 lên khổ giấy A4 (xếp dọc hoặc ngang), kèm tùy chọn kẻ viền mảnh để dễ cắt.
- **Bộ lọc làm nét Scan:** Magic Color (tăng nét, làm sáng nền giấy), Trắng Đen (B&W Scan), Grayscale, tùy chỉnh độ sáng và độ tương phản.
- **Xuất PDF & Đóng gói ZIP:** Xuất nhanh 1 file PDF tổng hợp đúng kích thước vật lý từng trang, hoặc tải trọn bộ `.zip` gồm file PDF tổng hợp, từng file PDF riêng lẻ và ảnh JPG chuẩn.
