# Tạo câu mẫu Giản thể + Phồn thể bằng AI chạy trên máy bạn (Ollama + CVDICT)

Trang web **không gọi API bên ngoài**. Câu mẫu được tạo trước trên máy bạn bằng Ollama, xuất thành
`data/sentences.js`, rồi tải lên GitHub. Mỗi lần gọi, AI viết **cùng lúc 2 phiên bản** của một câu:

| Trường | Nội dung |
|---|---|
| `s` | Câu **Giản thể** (cách nói Trung Quốc đại lục) |
| `t` | Câu **Phồn thể theo cách nói Đài Loan** (软件→軟體, 信息→資訊, 出租车→計程車…), không chỉ đổi mặt chữ |
| `v` / `g` / `vo` | Nghĩa tiếng Việt, giải thích ngữ pháp, từ vựng |

Từ điển **CVDICT** (122.000+ từ Trung–Việt) được dùng làm kiến thức có sẵn:
- xác định từ cần học (Giản ↔ Phồn, pinyin, nghĩa tiếng Việt) thay vì để AI tự đoán;
- kiểm tra câu `s` chỉ dùng chữ Giản thể, câu `t` chỉ dùng chữ Phồn thể;
- điền pinyin / chữ Phồn thể / nghĩa tiếng Việt cho bảng từ vựng (AI 7B hay ghi sai, ví dụ nghĩa bằng tiếng Anh);
- dự phòng: nếu AI viết sai bản Phồn thể, script tự chuyển từ bản Giản thể (trang ghi rõ "Phồn thể tự chuyển").

## 1. Chuẩn bị (một lần)

```bash
# cài Ollama: https://ollama.com rồi tải model
ollama pull qwen2.5:7b          # chạy tốt trên Mac mini M1 16GB
# hoặc: ollama pull qwen2.5:14b # viết Phồn thể Đài Loan tốt hơn nhưng chậm hơn

# CVDICT: data/cvdict.js đã có sẵn trong repo. Muốn cập nhật bản mới nhất từ GitHub:
python3 tools/build_cvdict.py --update
```

Cần Python 3.8+ (không cần cài thêm thư viện).

## 2. Chọn từ cần tạo câu

`tools/words.txt` đã có sẵn 70 từ thông dụng – **chưa cần thêm gì cũng chạy được**. Khi muốn thêm từ, có 3 cách nhanh
(cả 3 đều tự bỏ từ trùng, kể cả khi viết khác hệ chữ như 时间 / 時間 / thời gian):

**a) Ngay trên trang web** – gặp từ chưa có câu (nhãn "Câu khung"), bấm **Thêm vào danh sách chờ**.
Khi đủ, vào **Cài đặt → Danh sách chờ → Tải words-them.txt**, rồi:
```bash
python3 tools/add_words.py --file words-them.txt
```

**b) Thêm trực tiếp trên dòng lệnh** (chữ Hán giản/phồn, pinyin hoặc tiếng Việt; thêm nghĩa sau dấu `|`):
```bash
python3 tools/add_words.py 银行 軟體 "tắc xi" "打卡|chấm công"
```

**c) Dán cả bài khóa / danh sách từ vựng** (TOCFL, HSK, bài học…) vào một file `.txt` – script tự tách từ bằng CVDICT,
bỏ tên riêng, đại từ/hư từ quá cơ bản và từ đã có:
```bash
python3 tools/add_words.py --file bai1.txt --dry-run   # xem trước
python3 tools/add_words.py --file bai1.txt             # ghi vào words.txt
python3 tools/add_words.py --list                      # xem từ nào đã có câu, từ nào chưa
```

Sau đó chạy `gen_sentences.py` – script chỉ tạo câu cho từ mới, từ cũ giữ nguyên.

## 3. Chạy (trong thư mục gốc của repo, nơi có `index.html`)

```bash
python3 tools/gen_sentences.py --limit 5 --contexts daily   # thử 5 từ trước để xem chất lượng
python3 tools/export_sentences.py
python3 -m http.server   # mở http://localhost:8000 xem thử (cả 2 hệ chữ)

python3 tools/gen_sentences.py   # chạy toàn bộ – dừng bằng Ctrl+C, chạy lại sẽ làm tiếp
```

| Tham số | Mặc định | Ý nghĩa |
|---|---|---|
| `--contexts` | `all` | `daily`, `travel`, `office`, `formal`, `social` |
| `--lengths` | `8,15,25,40` | Các mức độ dài (số chữ Hán) |
| `--model` | `qwen2.5:7b` | Model Ollama |
| `--url` | `http://localhost:11434` | Địa chỉ Ollama (đổi nếu Ollama chạy trên máy khác trong LAN) |
| `--limit` | `0` | Chỉ làm N từ tiếp theo (0 = tất cả) |

Mặc định: 5 ngữ cảnh × 4 độ dài = **20 cặp câu Giản+Phồn mỗi từ**. Script in tốc độ thực tế và thời gian còn lại.
So với bản trước, mỗi câu dài gần gấp đôi (viết 2 phiên bản) nên mỗi lần gọi model sẽ lâu hơn.

**Câu cũ không đạt chuẩn mới sẽ tự được tạo lại**: câu chỉ có Giản thể, câu có "nghĩa tiếng Việt" thực ra là chữ Hán,
câu dùng sai hệ chữ.

## 4. Đưa lên GitHub

```bash
python3 tools/export_sentences.py
git add data/sentences.js tools/out/sentences.jsonl tools/words.txt
git commit -m "Cập nhật câu mẫu" && git push
```

Lần đầu cần tải thêm `data/cvdict.js` (10 MB) và `data/LICENSE-CVDICT.md`. Trên trang, từ điển được nạp sau
khi trang đã hiện nên không làm chậm lần mở trang.

## 5. Sửa hoặc xóa một câu sai

Thêm một dòng mới vào **cuối** `tools/out/sentences.jsonl` với cùng `"w"`, `"c"`, `"L"` và nội dung đã sửa
(dòng sau ghi đè dòng trước), rồi chạy lại `export_sentences.py`. Xóa: thêm dòng cùng `w`, `c`, `L` với `"s": ""`.

```json
{"type":"sent","w":"时间","c":"daily","L":8,"s":"我今天没有时间。","t":"我今天沒有時間。","wt":"時間","v":"Hôm nay tôi không có thời gian.","g":"<ul><li><b>没有 + N:</b> không có…</li></ul>","vo":[["时间","時間","shí jiān","Thời Gian","thời gian"]],"m":"sửa tay"}
```

`vo` = danh sách `[giản thể, phồn thể, pinyin, Hán Việt, nghĩa]`; `wt` = từ cần học ở dạng Phồn thể có trong câu `t`.

## Giấy phép CVDICT

CVDICT – Phong Phan (<https://github.com/ph0ngp/CVDICT>), dựa trên CC-CEDICT, giấy phép **CC BY-SA 4.0**.
Xem `data/LICENSE-CVDICT.md`. Trang đã ghi nguồn ở chân trang – hãy giữ dòng ghi nguồn này.
