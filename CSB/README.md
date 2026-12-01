# Luyện Câu Tiếng Trung AI (Giản Thể & Phồn Thể)

Ứng dụng web tĩnh (100% HTML, CSS, JavaScript) dành cho người Việt học tiếng Trung **Giản thể (简体)** và **Phồn thể Đài Loan (繁體)**. Chạy trực tiếp trên **GitHub Pages** mà không cần máy chủ riêng hay cơ sở dữ liệu.

## Tính năng chính
- **Đa dạng đầu vào:** Nhập từ/câu gợi ý bằng Tiếng Việt, Pinyin, Giản thể hoặc Phồn thể.
- **Tùy chỉnh độ dài linh hoạt:** Thanh trượt từ **5 đến 50 chữ Hán** theo nhiều ngữ cảnh (Giao tiếp, Du lịch, Công sở, Văn viết...).
- **Hiển thị song song Ruby Pinyin:** Chữ Hán kèm phiên âm Pinyin ngay phía trên từng chữ, chuyển đổi tức thì giữa Giản thể và Phồn thể chuẩn từ vựng Đài Loan nhờ thư viện **OpenCC-JS**.
- **Giải thích ngữ pháp & Âm Hán Việt:** Phân tích cấu trúc câu và bảng từ vựng trọng tâm kèm âm Hán Việt.
- **Giọng đọc chuẩn bản xứ (Web Speech API):** Tự động chọn giọng **Bắc Kinh (`zh-CN`)** cho Giản thể và giọng **Đài Bắc (`zh-TW`)** cho Phồn thể. Bấm vào từng chữ đơn lẻ để nghe phát âm từng âm tiết.
- **Gợi ý từ điển thông minh:** Gõ không dấu vẫn tìm được (`mua thu`, `qiutian`, `ruan jian`), bấm vào gợi ý để điền từ, có nút nghe phát âm.
- **Đồng bộ hệ chữ:** Nút chọn Giản/Phồn ở cột trái, nút chuyển ở thẻ kết quả, giọng đọc và bảng từ vựng luôn thống nhất và được ghi nhớ.
- **Lưu trữ không cần Database:** API Key lưu trong **LocalStorage**; tùy chọn giao diện (hệ chữ, cỡ chữ, độ dài, ngữ cảnh, tốc độ đọc) lưu qua **Cookies**; lịch sử câu lưu qua **LocalStorage** (xem lại, xóa từng mục, xuất file `.txt`).
- **Chế độ Demo:** Chưa có API Key vẫn dùng thử được với câu mẫu (có nhãn *Demo*).

## Cấu trúc thư mục
```
index.html            Giao diện chính
css/style.css         Giao diện tùy chỉnh
js/storage.js         Cookie / LocalStorage (cài đặt + lịch sử)
js/speech.js          Đọc giọng zh-CN / zh-TW (Web Speech API)
js/app.js             Logic chính (tạo câu, hiển thị, đồng bộ trạng thái)
js/vendor/            OpenCC-JS 1.0.5 & pinyin-pro 3.19.6 (lưu sẵn, không phụ thuộc CDN)
data/dict-sample.json Từ điển gợi ý mẫu (có thể bổ sung thêm từ)
```

## Lưu ý
- Hãy chạy qua **GitHub Pages** hoặc web server (ví dụ `python3 -m http.server`). Mở trực tiếp file `index.html` (file://) sẽ không nạp được từ điển gợi ý.
- Model mặc định: `gemini-3.8-flash`. Nếu Google ngừng model, ứng dụng tự dò và chuyển sang model khả dụng; hoặc vào **Cài đặt API** → **Tải danh sách model** để chọn.
- Phím tắt: `Ctrl + Enter` để tạo câu.

## Hướng dẫn đưa lên GitHub Pages
1. Tạo một Repository mới trên GitHub (chế độ **Public**).
2. Giải nén file `.zip` này và tải toàn bộ các file/thư mục (`index.html`, `css/`, `js/`, `data/`, `README.md`) lên nhánh `main`.
3. Vào **Settings** $\rightarrow$ **Pages** $\rightarrow$ Tại mục **Branch**, chọn `main` và thư mục `/ (root)` $\rightarrow$ Nhấn **Save**.
4. Mở đường dẫn GitHub Pages được cấp, bấm nút **Cài đặt API** ở góc trên bên phải và dán **Google Gemini API Key** miễn phí (lấy tại [Google AI Studio](https://aistudio.google.com/app/apikey)) để sử dụng đầy đủ tính năng AI.
