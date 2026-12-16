#!/usr/bin/env python3
"""
Thêm từ vào tools/words.txt nhanh, tự bỏ từ trùng (kể cả khi viết khác hệ chữ: 时间 = 時間).

    python3 tools/add_words.py 银行 軟體 "thời gian" "打卡|chấm công"   # thêm trực tiếp
    python3 tools/add_words.py --file bai1.txt          # tách từ trong bài khóa / danh sách từ vựng (TOCFL, HSK…)
    python3 tools/add_words.py --file words-them.txt    # file tải từ nút "Danh sách chờ" trên trang web
    python3 tools/add_words.py --file bai1.txt --dry-run  # chỉ xem trước, chưa ghi
    python3 tools/add_words.py --list                   # xem các từ và số câu đã tạo

Với --file: mỗi dòng có thể là một từ (chữ Hán / pinyin / tiếng Việt, có thể kèm "|nghĩa"),
hoặc một đoạn văn tiếng Trung – script tách thành các từ có trong CVDICT (bỏ tên riêng, bỏ chữ đơn
trừ khi dùng --keep-single).
"""
import argparse, json, os, re, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cvdict_lib import CVDict, ROOT, HAN_RE, strip_punct  # noqa: E402

WORDS = os.path.join(ROOT, 'tools', 'words.txt')
OUT = os.path.join(ROOT, 'tools', 'out', 'sentences.jsonl')


def is_han_only(text):
    t = strip_punct(text)
    return bool(t) and all(HAN_RE.match(c) for c in t)


def read_words():
    lines = open(WORDS, encoding='utf-8').read().splitlines() if os.path.exists(WORDS) else []
    keys = [l.partition('|')[0].strip() for l in lines if l.strip() and not l.strip().startswith('#')]
    return lines, keys


def load_sample_map():
    """tiếng Việt / pinyin / Hán Việt (không dấu) -> giản thể, từ data/dict-sample.json."""
    from cvdict_lib import norm
    m = {}
    try:
        for d in json.load(open(os.path.join(ROOT, 'data', 'dict-sample.json'), encoding='utf-8')):
            for field in ('vi', 'pinyin', 'hv'):
                for alt in re.split(r'[/,;]', d.get(field, '')):
                    if alt.strip():
                        m.setdefault(norm(alt), d['sc'])
    except (OSError, ValueError):
        pass
    return m


SAMPLE_MAP = None


def sc_of(cv, key, key_map):
    """Dạng Giản thể của một mục trong words.txt (để so trùng)."""
    global SAMPLE_MAP
    if key in key_map:
        return key_map[key]
    if not is_han_only(key):
        from cvdict_lib import norm
        if SAMPLE_MAP is None:
            SAMPLE_MAP = load_sample_map()
        return SAMPLE_MAP.get(norm(key))
    if is_han_only(key):
        k = strip_punct(key)
        hit = cv.lookup(k)
        return hit['sc'] if hit else k
    return None                                    # tiếng Việt/pinyin chưa chạy gen -> chưa biết


# Đại từ / hư từ quá cơ bản – không cần tạo câu mẫu riêng
STOP = set('我们 你们 他们 她们 它们 咱们 我們 你們 他們 她們 它們 咱們 这个 那个 這個 那個 这样 那样 這樣 那樣 '
           '什么 什麼 怎么 怎麼 为什么 為什麼 因为 因為 所以 但是 可是 还是 還是 或者 而且 已经 已經 一个 一個 一些 '
           '这里 那里 這裡 那裡 这些 那些 這些 那些 自己 大家 时候 時候'.split())


def segment(cv, text, keep_single):
    """Tách từ bằng CVDICT, khớp dài nhất từ PHẢI sang TRÁI (chính xác hơn với tiếng Trung), bỏ tên riêng."""
    out = []
    for run in re.findall(r'[\u3400-\u9fff\uf900-\ufaff]+', text):
        words, j = [], len(run)
        while j > 0:
            step = 1
            for n in range(min(cv.max_word, j), 0, -1):
                chunk = run[j - n:j]
                idxs = cv.by_simp.get(chunk) or cv.by_trad.get(chunk)
                if not idxs:
                    continue
                step = n
                proper = all(cv.entries[k][2][:1].isupper() for k in idxs)
                if not proper and (n > 1 or keep_single) and chunk not in STOP:
                    words.append(chunk)
                break
            j -= step
        out.extend(reversed(words))
    return out


def main():
    ap = argparse.ArgumentParser(description='Thêm từ vào tools/words.txt')
    ap.add_argument('words', nargs='*', help='các từ cần thêm (chữ Hán, pinyin hoặc tiếng Việt, có thể kèm |nghĩa)')
    ap.add_argument('--file', help='file danh sách từ hoặc đoạn văn tiếng Trung')
    ap.add_argument('--keep-single', action='store_true', help='giữ cả từ một chữ khi tách đoạn văn')
    ap.add_argument('--dry-run', action='store_true', help='chỉ xem trước, không ghi file')
    ap.add_argument('--list', action='store_true', help='liệt kê từ trong words.txt và số câu đã tạo')
    a = ap.parse_args()

    cv = CVDict.load()
    lines, keys = read_words()

    # key -> giản thể & số câu đã tạo (từ kết quả của gen_sentences.py)
    key_map, counts = {}, {}
    if os.path.exists(OUT):
        for line in open(OUT, encoding='utf-8'):
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if r.get('type') == 'word' and r.get('sc'):
                key_map[r['key']] = r['sc']
            elif r.get('type') == 'sent' and r.get('s') and r.get('t'):
                counts[r['w']] = counts.get(r['w'], 0) + 1

    if a.list:
        done = 0
        for k in keys:
            sc = sc_of(cv, k, key_map)
            n = counts.get(sc, 0) if sc else 0
            done += n > 0
            print(f'  {k:<12} {("→ " + sc) if sc and sc != k else "":<10} {n:>3} câu')
        print(f'\n{len(keys)} từ · {done} từ đã có câu Giản+Phồn · {len(keys) - done} từ chưa có.')
        return

    # Gom từ mới
    candidates = []
    for w in a.words:
        candidates.append(w.strip())
    if a.file:
        if not os.path.exists(a.file):
            raise SystemExit(f'Không tìm thấy file {a.file}')
        for raw in open(a.file, encoding='utf-8-sig'):
            raw = raw.strip()
            if not raw or raw.startswith('#'):
                continue
            key, sep, hint = raw.partition('|')
            key = key.strip()
            # Dòng là một từ (có trong CVDICT, hoặc không phải chữ Hán) -> giữ nguyên; dòng là đoạn văn -> tách từ
            if not is_han_only(key) or cv.lookup(strip_punct(key)) or len(strip_punct(key)) <= 4:
                candidates.append(key + (f'|{hint.strip()}' if sep and hint.strip() else ''))
            else:
                candidates.extend(segment(cv, key, a.keep_single))
    if not candidates:
        ap.print_help()
        return

    have = {sc_of(cv, k, key_map) or k.lower() for k in keys}
    added, dup, unknown = [], [], []
    for c in candidates:
        key = c.partition('|')[0].strip()
        if not key:
            continue
        sc = sc_of(cv, key, key_map) or key.lower()
        if sc in have:
            dup.append(key)
            continue
        if is_han_only(key) and not cv.lookup(strip_punct(key)):
            unknown.append(key)                    # không có trong CVDICT: vẫn thêm, AI sẽ tự xử lý
        have.add(sc)
        added.append(c)

    print(f'Thêm mới {len(added)} từ' + (f' · bỏ {len(dup)} từ đã có' if dup else ''))
    for c in added[:60]:
        print('  +', c)
    if len(added) > 60:
        print(f'  … và {len(added) - 60} từ khác')
    if unknown:
        print(f'  (Lưu ý: {", ".join(unknown[:10])} không có trong CVDICT – AI sẽ tự xác định)')
    if a.dry_run or not added:
        print('Chưa ghi file (--dry-run).' if a.dry_run else 'Không có gì để thêm.')
        return

    with open(WORDS, 'a', encoding='utf-8') as f:
        if lines and lines[-1].strip():
            f.write('\n')
        f.write('\n'.join(added) + '\n')
    print(f'Đã ghi vào tools/words.txt (tổng {len(keys) + len(added)} từ).')
    print('Tiếp theo: python3 tools/gen_sentences.py   (chỉ tạo câu cho các từ mới, từ cũ giữ nguyên)')


if __name__ == '__main__':
    main()
