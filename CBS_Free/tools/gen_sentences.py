#!/usr/bin/env python3
"""
Tạo câu mẫu tiếng Trung cho trang "Luyện Câu Tiếng Trung AI" bằng Ollama chạy trên máy bạn.

Cách dùng (chạy trong thư mục gốc của repo, nơi có index.html):
    ollama pull qwen2.5:7b
    python3 tools/gen_sentences.py                       # tạo cho mọi từ trong tools/words.txt, tiếp tục từ chỗ dừng
    python3 tools/gen_sentences.py --limit 10            # thử 10 từ đầu tiên trước
    python3 tools/gen_sentences.py --contexts daily      # chỉ ngữ cảnh giao tiếp hàng ngày (nhanh hơn)
    python3 tools/gen_sentences.py --lengths 10,20       # chỉ 2 mức độ dài
    python3 tools/gen_sentences.py --model qwen2.5:14b   # model khác (chậm hơn, tốt hơn)
    python3 tools/export_sentences.py                    # xuất ra data/sentences.js để trang web đọc

Mỗi từ được tạo câu cho từng (ngữ cảnh × mức độ dài). Mỗi câu BẮT BUỘC chứa nguyên văn từ đó;
câu không đạt sẽ được hỏi lại, vẫn sai thì bỏ qua (lần chạy sau sẽ thử lại).
Kết quả thô lưu ở tools/out/sentences.jsonl (mỗi dòng một bản ghi). Có thể dừng (Ctrl+C) và chạy lại bất cứ lúc nào.
Chỉ dùng thư viện chuẩn của Python 3.8+.
"""
import argparse, json, os, re, sys, time, urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORDS = os.path.join(ROOT, 'tools', 'words.txt')
DICT = os.path.join(ROOT, 'data', 'dict-sample.json')
OUT_DIR = os.path.join(ROOT, 'tools', 'out')
OUT = os.path.join(OUT_DIR, 'sentences.jsonl')

# Mã ngữ cảnh – phải trùng với value của ô "Ngữ cảnh sử dụng" trong index.html
CONTEXTS = {
    'daily': 'giao tiếp đời sống hàng ngày, tự nhiên, thân mật',
    'travel': 'du lịch, hỏi đường, mua sắm, đặt món ăn',
    'office': 'môi trường công sở, kinh doanh, email công việc',
    'formal': 'văn viết trang trọng, báo chí, học thuật',
    'social': 'tình cảm, tâm sự, đăng mạng xã hội',
}
DEFAULT_LENGTHS = [8, 15, 25, 40]

HAN_RE = re.compile(r'[㐀-䶿一-鿿豈-﫿\U00020000-\U0003134f]')
PUNCT_RE = re.compile(r'[\s　-〿＀-￯!-/:-@\[-`{-~…—·「」『』“”‘’]')
ALLOWED_TAGS_RE = re.compile(r'</?(?!(?:b|strong|i|em|br|ul|ol|li|p)\b)[^>]*>', re.I)

WORD_PROMPT = """Bạn là biên tập viên từ điển Trung–Việt.
Với gợi ý sau (có thể là chữ Hán giản thể/phồn thể, pinyin hoặc tiếng Việt): "{key}"{hint}
Hãy cho biết từ tiếng Trung tương ứng chuẩn nhất.
Chỉ trả về JSON: {{"sc": "từ viết bằng chữ GIẢN THỂ", "py": "pinyin có dấu thanh, cách nhau bởi dấu cách", "hv": "âm Hán Việt, viết hoa chữ cái đầu mỗi âm", "vi": "nghĩa tiếng Việt ngắn gọn"}}"""

SENT_PROMPT = """Bạn là giáo viên tiếng Trung giàu kinh nghiệm, dạy người Việt. Hãy viết câu ví dụ tiếng Trung tự nhiên, đúng ngữ pháp.
- Từ cần dùng: "{word}" (pinyin: {py}; nghĩa: {vi})
- Ngữ cảnh: {context}
- MỖI câu BẮT BUỘC chứa nguyên văn "{word}" (đúng từng chữ, không đổi sang từ đồng nghĩa), viết bằng chữ GIẢN THỂ.
- Viết {n} câu/đoạn KHÁC NHAU với độ dài (số chữ Hán, không tính dấu câu) lần lượt khoảng: {lengths}. Câu dài có thể gồm 2–3 câu nối nhau.
{extra}
Với mỗi câu, trả về:
  "len": độ dài mục tiêu tương ứng ở trên,
  "s": câu tiếng Trung (giản thể, có dấu câu đầy đủ),
  "v": bản dịch tiếng Việt tự nhiên, sát nghĩa,
  "g": giải thích ngắn 2–3 điểm ngữ pháp/cách dùng từ trong câu bằng tiếng Việt, dạng HTML chỉ dùng <ul><li><b>,
  "vo": 2–4 từ vựng quan trọng trong câu (mục đầu tiên là "{word}"), mỗi mục {{"hz": "từ giản thể", "hv": "âm Hán Việt", "vi": "nghĩa tiếng Việt"}}
Chỉ trả về JSON dạng {{"items": [{{"len": ..., "s": "...", "v": "...", "g": "...", "vo": [...]}}, ...]}}"""


def strip_punct(text):
    return PUNCT_RE.sub('', text or '')


def han_len(text):
    return len(HAN_RE.findall(text or ''))


def is_han_only(text):
    t = strip_punct(text)
    return bool(t) and all(HAN_RE.match(c) for c in t)


def load_dict():
    try:
        return json.load(open(DICT, encoding='utf-8'))
    except (OSError, ValueError):
        return []


def norm(s):
    import unicodedata
    s = unicodedata.normalize('NFD', (s or '').lower()).replace('đ', 'd')
    return re.sub(r"[̀-ͯ\s'’\-]", '', s)


def load_words():
    """tools/words.txt: mỗi dòng một từ (chữ Hán, pinyin hoặc tiếng Việt), có thể thêm '|nghĩa tiếng Việt'. Dòng bắt đầu bằng # là ghi chú."""
    if not os.path.exists(WORDS):
        raise SystemExit(f'Không tìm thấy {WORDS}')
    out, seen = [], set()
    for line in open(WORDS, encoding='utf-8'):
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        key, _, hint = line.partition('|')
        key = key.strip()
        if key and key not in seen:
            seen.add(key)
            out.append({'key': key, 'hint': hint.strip()})
    return out


def ollama(url, model, prompt, timeout, temperature):
    body = json.dumps({'model': model, 'prompt': prompt, 'format': 'json', 'stream': False,
                       'options': {'temperature': temperature, 'num_ctx': 4096}}).encode()
    req = urllib.request.Request(url.rstrip('/') + '/api/generate', data=body, headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        resp = json.loads(r.read().decode('utf-8'))
    return json.loads(resp.get('response') or '{}')


def resolve_word(entry, dict_rows, args):
    """Trả về thông tin từ: sc, py, hv, vi. Ưu tiên data/dict-sample.json, sau đó hỏi model."""
    key = entry['key']
    nk = norm(key)
    for d in dict_rows:
        alts = lambda s: [norm(x) for x in re.split(r'[/,;]', s or '') if x.strip()]
        if key in (d.get('sc'), d.get('tc')) or nk in alts(d.get('vi')) or nk in alts(d.get('pinyin')):
            return {'sc': d['sc'], 'py': d.get('pinyin', ''), 'hv': d.get('hv', ''), 'vi': entry['hint'] or d.get('vi', '')}
    hint = f'\n(Gợi ý nghĩa: {entry["hint"]})' if entry['hint'] else ''
    for _ in range(2):
        info = ollama(args.url, args.model, WORD_PROMPT.format(key=key, hint=hint), args.timeout, 0.1)
        sc = strip_punct(str(info.get('sc', '')))
        # Nếu người dùng nhập chữ Hán, từ trả về phải cùng độ dài (chỉ đổi phồn -> giản)
        if sc and is_han_only(sc) and len(sc) <= 12 and (not is_han_only(key) or len(sc) == len(strip_punct(key))):
            return {'sc': sc, 'py': str(info.get('py', '')).strip(), 'hv': str(info.get('hv', '')).strip(),
                    'vi': entry['hint'] or str(info.get('vi', '')).strip()}
    return None


def valid_sentence(it, word, target):
    try:
        s = str(it['s']).strip()
        n = han_len(s)
        return (word in strip_punct(s) and str(it['v']).strip()
                and max(4, int(target * 0.6)) <= n <= int(target * 1.5) + 3)
    except (KeyError, TypeError, ValueError, AttributeError):
        return False


def clean_vocab(vo, word, info, s):
    out = [[word, info.get('hv', ''), info.get('vi', '')]]
    for v in vo if isinstance(vo, list) else []:
        if not isinstance(v, dict):
            continue
        hz = strip_punct(str(v.get('hz', '')))
        if hz and hz != word and hz in s and is_han_only(hz) and len(out) < 5:
            out.append([hz, str(v.get('hv', '')).strip(), str(v.get('vi', '')).strip()])
    return out


def main():
    ap = argparse.ArgumentParser(description='Tạo câu mẫu bằng Ollama (AI local)')
    ap.add_argument('--model', default='qwen2.5:7b')
    ap.add_argument('--url', default='http://localhost:11434')
    ap.add_argument('--contexts', default='all', help='all hoặc danh sách: ' + ','.join(CONTEXTS))
    ap.add_argument('--lengths', default=','.join(map(str, DEFAULT_LENGTHS)), help='các mức độ dài (số chữ Hán), 5–50')
    ap.add_argument('--limit', type=int, default=0, help='chỉ xử lý N từ đầu tiên chưa xong (0 = tất cả)')
    ap.add_argument('--timeout', type=int, default=300)
    ap.add_argument('--temperature', type=float, default=0.7)
    a = ap.parse_args()

    contexts = list(CONTEXTS) if a.contexts == 'all' else [c.strip() for c in a.contexts.split(',') if c.strip()]
    bad = [c for c in contexts if c not in CONTEXTS]
    if bad:
        raise SystemExit(f'Ngữ cảnh không hợp lệ: {bad}. Dùng: {", ".join(CONTEXTS)}')
    lengths = sorted({min(50, max(5, int(x))) for x in a.lengths.split(',') if x.strip()})

    os.makedirs(OUT_DIR, exist_ok=True)
    words = load_words()
    dict_rows = load_dict()

    # Đọc kết quả cũ để tiếp tục
    word_info, done = {}, set()
    if os.path.exists(OUT):
        for line in open(OUT, encoding='utf-8'):
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if r.get('type') == 'word':
                word_info[r['key']] = r
            elif r.get('type') == 'sent':
                done.add((r['w'], r['c'], r['L']))

    def pending(w):
        info = word_info.get(w['key'])
        if not info:
            return len(contexts) * len(lengths)
        return sum(1 for c in contexts for L in lengths if (info['sc'], c, L) not in done)

    todo = [w for w in words if pending(w) > 0]
    if a.limit:
        todo = todo[:a.limit]
    total_slots = sum(pending(w) for w in todo)
    print(f'{len(words)} từ trong words.txt · cần làm {len(todo)} từ ({total_slots} câu) · model {a.model}', flush=True)
    if not todo:
        print('Không còn gì để làm. Chạy tools/export_sentences.py để cập nhật trang.')
        return

    t0, made, skipped, fails = time.time(), 0, 0, 0
    with open(OUT, 'a', encoding='utf-8') as out:
        for wi, w in enumerate(todo, 1):
            # 1) Thông tin từ
            info = word_info.get(w['key'])
            while not info:
                try:
                    res = resolve_word(w, dict_rows, a)
                except (urllib.error.URLError, TimeoutError, ValueError, ConnectionError) as e:
                    fails += 1
                    print(f'  lỗi gọi Ollama ({e}); thử lại sau 5 giây…', flush=True)
                    if fails > 20:
                        raise SystemExit('Quá nhiều lỗi liên tiếp. Kiểm tra Ollama đang chạy (ollama serve) và đã pull model chưa.')
                    time.sleep(5)
                    continue
                fails = 0
                if not res:
                    print(f'  ✗ Không xác định được từ tiếng Trung cho "{w["key"]}" – bỏ qua.', flush=True)
                    break
                info = {'type': 'word', 'key': w['key'], **res}
                out.write(json.dumps(info, ensure_ascii=False) + '\n'); out.flush()
                word_info[w['key']] = info
            if not info:
                continue
            word = info['sc']

            # 2) Câu cho từng ngữ cảnh: mỗi lần hỏi model tạo đủ các mức độ dài
            for c in contexts:
                need = [L for L in lengths if (word, c, L) not in done]
                for attempt in range(3):
                    if not need:
                        break
                    extra = ''
                    if attempt:
                        extra = f'- Lưu ý: lần trước có câu KHÔNG chứa nguyên văn "{word}" hoặc sai độ dài. Hãy kiểm tra kỹ.'
                    prompt = SENT_PROMPT.format(word=word, py=info.get('py', ''), vi=info.get('vi', ''), context=CONTEXTS[c],
                                                n=len(need), lengths=', '.join(f'{L} chữ' for L in need), extra=extra)
                    try:
                        res = ollama(a.url, a.model, prompt, a.timeout, a.temperature)
                    except (urllib.error.URLError, TimeoutError, ValueError, ConnectionError) as e:
                        fails += 1
                        print(f'  lỗi gọi Ollama ({e}); thử lại sau 5 giây…', flush=True)
                        if fails > 20:
                            raise SystemExit('Quá nhiều lỗi liên tiếp. Kiểm tra Ollama đang chạy và đã pull model chưa.')
                        time.sleep(5)
                        continue
                    fails = 0
                    items = res.get('items', []) if isinstance(res, dict) else []
                    for it in items if isinstance(items, list) else []:
                        if not isinstance(it, dict):
                            continue
                        # Gán câu vào mức độ dài gần nhất còn thiếu
                        n = han_len(str(it.get('s', '')))
                        if not need:
                            break
                        L = min(need, key=lambda x: abs(x - n))
                        if not valid_sentence(it, word, L):
                            continue
                        s = str(it['s']).strip()
                        rec = {'type': 'sent', 'w': word, 'c': c, 'L': L, 's': s, 'v': str(it['v']).strip(),
                               'g': ALLOWED_TAGS_RE.sub('', str(it.get('g', ''))).strip(),
                               'vo': clean_vocab(it.get('vo'), word, info, strip_punct(s)), 'm': a.model}
                        out.write(json.dumps(rec, ensure_ascii=False) + '\n')
                        done.add((word, c, L)); need.remove(L); made += 1
                    out.flush()
                skipped += len(need)

            el = time.time() - t0
            rate = made / el if el else 0
            left_slots = total_slots - made - skipped
            eta = f' · còn khoảng {left_slots / rate / 60:.0f} phút' if rate and left_slots > 0 else ''
            print(f'  [{wi}/{len(todo)}] {w["key"]} → {word}: tổng {made} câu xong, {skipped} câu bỏ qua'
                  f' · {rate * 60:.1f} câu/phút{eta}', flush=True)

    print(f'\nXong đợt này: thêm {made} câu ({skipped} câu chưa đạt, chạy lại để thử tiếp).')
    print('Tiếp theo: python3 tools/export_sentences.py')


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print('\nĐã dừng. Chạy lại lệnh cũ để tiếp tục.')
