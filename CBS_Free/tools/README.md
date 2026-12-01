# Tạo câu mẫu bằng AI chạy trên máy bạn (Ollama)

Trang web **không gọi API bên ngoài**. Toàn bộ câu mẫu được tạo trước trên máy bạn bằng Ollama,
xuất thành file `data/sentences.js`, rồi tải lên GitHub. Trên trang, câu được ghi rõ **"AI local · chưa kiểm duyệt"**.

## 1. Chuẩn bị (một lần)

```bash
# cài Ollama: https://ollama.com  rồi tải model
ollama pull qwen2.5:7b          # cân bằng tốc độ/chất lượng, chạy tốt trên Mac mini M1 16GB
# hoặc: ollama pull qwen2.5:14b # tốt hơn nhưng chậm hơn
```

Cần Python 3.8+ (không cần cài thêm thư viện).

## 2. Chọn từ cần tạo câu

Sửa `tools/words.txt` – mỗi dòng một từ, viết bằng **chữ Hán (giản/phồn), pinyin hoặc tiếng Việt**.
Có thể thêm nghĩa gợi ý sau dấu `|` để AI hiểu đúng nghĩa:

```
时间
旅遊
thời gian
打卡|chấm công
```

## 3. Chạy (trong thư mục gốc của repo, nơi có `index.html`)

```bash
# thử 5 từ đầu tiên, chỉ ngữ cảnh hằng ngày, để xem chất lượng
python3 tools/gen_sentences.py --limit 5 --contexts daily
python3 tools/export_sentences.py
# mở trang (python3 -m http.server rồi vào http://localhost:8000) để xem kết quả

# hài lòng thì chạy toàn bộ (có thể dừng bằng Ctrl+C và chạy lại bất cứ lúc nào, sẽ làm tiếp)
python3 tools/gen_sentences.py
```

Mỗi từ được tạo câu cho từng **ngữ cảnh** × **mức độ dài**, khớp với các lựa chọn trên trang:

| Tham số | Mặc định | Ý nghĩa |
|---|---|---|
| `--contexts` | `all` | `daily` (hàng ngày), `travel` (du lịch & ẩm thực), `office` (công sở), `formal` (văn viết), `social` (tình cảm & MXH) |
| `--lengths` | `8,15,25,40` | Các mức độ dài (số chữ Hán). Trang chọn câu có độ dài gần thanh trượt nhất |
| `--model` | `qwen2.5:7b` | Model Ollama |
| `--url` | `http://localhost:11434` | Địa chỉ Ollama (đổi nếu chạy Ollama trên máy khác trong mạng LAN) |
| `--limit` | `0` | Chỉ làm N từ tiếp theo (0 = tất cả) |

Mặc định: 5 ngữ cảnh × 4 độ dài = **20 câu/từ**. Mỗi lần hỏi model tạo đủ 4 độ dài cho một ngữ cảnh.
Thời gian **ước tính** (chưa đo trên máy bạn): vài chục giây cho mỗi ngữ cảnh của một từ với qwen2.5:7b;
script in tốc độ thực tế và thời gian còn lại sau mỗi từ.

Script tự kiểm tra: câu phải **chứa nguyên văn từ cần học** và có độ dài hợp lý.
Câu không đạt được hỏi lại (tối đa 3 lần), vẫn sai thì bỏ qua – lần chạy sau sẽ thử lại.
Kết quả thô nằm ở `tools/out/sentences.jsonl` – hãy commit file này để không mất công.

## 4. Đưa lên GitHub

```bash
python3 tools/export_sentences.py      # tạo data/sentences.js
git add data/sentences.js tools/out/sentences.jsonl tools/words.txt
git commit -m "Cập nhật câu mẫu"
git push
```

Hoặc tải thủ công 2 file `data/sentences.js` và `tools/out/sentences.jsonl` lên GitHub qua giao diện web.
Trang tự nhận dữ liệu mới (bấm Ctrl+F5 để trình duyệt không dùng bản cũ).

## 5. Sửa hoặc xóa một câu sai

Thêm một dòng mới vào **cuối** `tools/out/sentences.jsonl` với cùng `"w"` (từ), `"c"` (ngữ cảnh), `"L"` (độ dài)
và nội dung đã sửa, rồi chạy lại `export_sentences.py`. Dòng sau luôn ghi đè dòng trước.
Muốn xóa câu: thêm dòng cùng `w`, `c`, `L` với `"s": ""`.

```json
{"type":"sent","w":"时间","c":"daily","L":8,"s":"我今天没有时间。","v":"Hôm nay tôi không có thời gian.","g":"<ul><li><b>没有 + N:</b> không có…</li></ul>","vo":[["时间","Thời Gian","thời gian"]],"m":"sửa tay"}
```

## Khi người dùng nhập từ chưa có dữ liệu

Trang vẫn tạo **câu khung** có chứa đúng từ đó (nhãn "Câu khung") và nhắc thêm từ vào `tools/words.txt`.
