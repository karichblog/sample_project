#!/usr/bin/env python3
"""
Xuất tools/out/sentences.jsonl (do gen_sentences.py tạo) thành data/sentences.js để trang web đọc.
Chạy lại mỗi khi muốn cập nhật lên GitHub.

Sửa một câu sai: thêm một dòng mới vào cuối sentences.jsonl có cùng "w", "c", "L" và nội dung đã sửa
(dòng sau ghi đè dòng trước). Xóa một câu: thêm dòng có cùng "w", "c", "L" và "s": "".
"""
import json, os, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cvdict_lib import CVDict, ROOT, strip_punct  # noqa: E402
from gen_sentences import Checker, load_dict_sample, valid_vi  # noqa: E402

SRC = os.path.join(ROOT, 'tools', 'out', 'sentences.jsonl')
DST = os.path.join(ROOT, 'data', 'sentences.js')


def main():
    if not os.path.exists(SRC):
        raise SystemExit('Chưa có tools/out/sentences.jsonl – hãy chạy tools/gen_sentences.py trước.')
    cv = CVDict.load()
    chk = Checker(cv, load_dict_sample())

    words, sents, models = {}, {}, {}
    for line in open(SRC, encoding='utf-8'):
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if r.get('type') == 'word' and r.get('sc'):
            tc = r.get('tw') or r.get('tc') or (cv.lookup(r['sc']) or {}).get('tc') or cv.to_trad(r['sc'])
            words[r['sc']] = [tc, r.get('py', ''), r.get('hv', ''), r.get('vi', '')]
        elif r.get('type') == 'sent' and r.get('w'):
            key = (r['w'], r['c'], r['L'])
            if r.get('s'):
                sents[key] = r
            else:
                sents.pop(key, None)

    items, skipped, upgraded = [], 0, 0
    for (w, c, L), r in sorted(sents.items(), key=lambda kv: kv[0]):
        s = r['s']
        if not valid_vi(r.get('v'), s) or w not in strip_punct(s):
            skipped += 1                                   # nghĩa tiếng Việt sai / thiếu từ khóa -> bỏ
            continue
        t, wt, ta = r.get('t'), r.get('wt'), r.get('ta', 0)
        if not t:                                          # dữ liệu phiên bản cũ: chỉ có Giản thể
            t, ta, upgraded = cv.to_trad(s), 1, upgraded + 1
        if not wt:
            wt = next((x for x in [words.get(w, [''])[0], (cv.lookup(w) or {}).get('tc'), cv.to_trad(w)]
                       if x and x in strip_punct(t)), '')
        vo = []
        for v in r.get('vo', []):
            if len(v) == 5:
                vo.append(v)
            elif len(v) == 3:                              # [hz, hv, vi] cũ -> bổ sung từ CVDICT
                hit = cv.lookup(v[0]) or {}
                vo.append([v[0], hit.get('tc') or cv.to_trad(v[0]), hit.get('py', ''), v[1], v[2] or hit.get('vi', '')])
        items.append([w, c, L, s, t, r.get('v', ''), r.get('g', ''), vo, wt, ta])
        models[r.get('m', '?')] = models.get(r.get('m', '?'), 0) + 1
        if w not in words:
            hit = cv.lookup(w) or {}
            words[w] = [wt or hit.get('tc', ''), hit.get('py', ''), '', hit.get('vi', '')]

    if not items:
        raise SystemExit('Chưa có câu hợp lệ nào trong tools/out/sentences.jsonl')

    main_model = max(models, key=models.get)
    db = {
        'meta': {'model': main_model, 'models': models, 'generated': time.strftime('%Y-%m-%d'),
                 'count': len(items), 'words': len({i[0] for i in items}), 'format': 2},
        'words': {k: v for k, v in words.items() if any(i[0] == k for i in items)},
        'items': items,
    }
    os.makedirs(os.path.dirname(DST), exist_ok=True)
    with open(DST, 'w', encoding='utf-8') as f:
        f.write('/* Câu mẫu Giản thể + Phồn thể do AI chạy trên máy (Ollama) tạo, kiểm tra bằng CVDICT – chưa kiểm duyệt.\n')
        f.write(' * Tạo bởi tools/export_sentences.py, không sửa tay.\n')
        f.write(' * words: {giản thể: [phồn thể (Đài Loan), pinyin, Hán Việt, nghĩa]}\n')
        f.write(' * items: [từ, ngữ cảnh, độ dài, câu Giản thể, câu Phồn thể, nghĩa TV, ngữ pháp (HTML),\n')
        f.write(' *         [[giản, phồn, pinyin, Hán Việt, nghĩa], ...], từ khóa dạng Phồn thể, 1 = bản Phồn thể tự chuyển bằng CVDICT] */\n')
        f.write('window.SENTENCE_DB=' + json.dumps(db, ensure_ascii=False, separators=(',', ':')) + ';\n')
    size = os.path.getsize(DST) / 1024
    auto = sum(1 for i in items if i[9])
    print(f'Đã xuất {len(items):,} cặp câu Giản+Phồn cho {db["meta"]["words"]:,} từ vào data/sentences.js ({size:,.0f} KB).')
    if auto:
        print(f'  · {auto} câu có bản Phồn thể tự chuyển bằng CVDICT (AI chưa viết hoặc viết sai){" – gồm " + str(upgraded) + " câu dữ liệu cũ" if upgraded else ""}.')
    if skipped:
        print(f'  · Bỏ qua {skipped} câu không đạt (nghĩa tiếng Việt sai hoặc thiếu từ khóa) – chạy gen_sentences.py để tạo lại.')
    print('Tiếp theo: git add data/ tools/out/sentences.jsonl && git commit -m "Cập nhật câu mẫu" && git push')


if __name__ == '__main__':
    main()
