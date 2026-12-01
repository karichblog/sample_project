#!/usr/bin/env python3
"""
Xuất tools/out/sentences.jsonl (do gen_sentences.py tạo) thành data/sentences.js để trang web đọc.
Chạy lại mỗi khi muốn cập nhật lên GitHub.

Sửa một câu sai: thêm một dòng mới vào cuối sentences.jsonl có cùng "w", "c", "L" và nội dung đã sửa
(dòng sau ghi đè dòng trước). Xóa một câu: thêm dòng có cùng "w", "c", "L" và "s": "".
"""
import json, os, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'tools', 'out', 'sentences.jsonl')
DST = os.path.join(ROOT, 'data', 'sentences.js')

if not os.path.exists(SRC):
    raise SystemExit('Chưa có tools/out/sentences.jsonl – hãy chạy tools/gen_sentences.py trước.')

words, sents, models = {}, {}, {}
for line in open(SRC, encoding='utf-8'):
    try:
        r = json.loads(line)
    except ValueError:
        continue
    if r.get('type') == 'word' and r.get('sc'):
        words[r['sc']] = [r.get('py', ''), r.get('hv', ''), r.get('vi', '')]
    elif r.get('type') == 'sent' and r.get('w'):
        key = (r['w'], r['c'], r['L'])
        if r.get('s'):
            sents[key] = r
            models[r.get('m', '?')] = models.get(r.get('m', '?'), 0) + 1
        else:
            sents.pop(key, None)

if not sents:
    raise SystemExit('Chưa có câu nào trong tools/out/sentences.jsonl')

items = []
for (w, c, L), r in sorted(sents.items(), key=lambda kv: kv[0]):
    items.append([w, c, L, r['s'], r.get('v', ''), r.get('g', ''), r.get('vo', [])])
    words.setdefault(w, ['', '', ''])

main_model = max(models, key=models.get)
db = {
    'meta': {'model': main_model, 'generated': time.strftime('%Y-%m-%d'), 'count': len(items), 'words': len(words)},
    'words': words,
    'items': items,
}
os.makedirs(os.path.dirname(DST), exist_ok=True)
with open(DST, 'w', encoding='utf-8') as f:
    f.write('/* Câu mẫu do AI chạy trên máy (Ollama) tạo – chưa kiểm duyệt. Tạo bởi tools/export_sentences.py, không sửa tay.\n')
    f.write(' * items: [từ, ngữ cảnh, độ dài mục tiêu, câu giản thể, nghĩa tiếng Việt, ngữ pháp (HTML), [[từ vựng, Hán Việt, nghĩa], ...]] */\n')
    f.write('window.SENTENCE_DB=' + json.dumps(db, ensure_ascii=False, separators=(',', ':')) + ';\n')
size = os.path.getsize(DST) / 1024
print(f'Đã xuất {len(items):,} câu cho {len(words):,} từ vào data/sentences.js ({size:,.0f} KB).')
print('Tiếp theo: git add data/sentences.js tools/out/sentences.jsonl && git commit -m "Cập nhật câu mẫu" && git push')
