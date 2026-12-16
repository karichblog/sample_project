#!/usr/bin/env python3
"""
Tạo câu mẫu tiếng Trung SONG SONG 2 hệ chữ (Giản thể + Phồn thể Đài Loan) bằng Ollama chạy trên máy bạn,
dùng từ điển CVDICT (data/cvdict.js) làm kiến thức có sẵn để kiểm tra và bổ sung pinyin / nghĩa tiếng Việt.

Cách dùng (chạy trong thư mục gốc của repo, nơi có index.html):
    python3 tools/build_cvdict.py                        # một lần: tải CVDICT, tạo data/cvdict.js
    ollama pull qwen2.5:7b
    python3 tools/gen_sentences.py --limit 5 --contexts daily   # thử trước
    python3 tools/gen_sentences.py                       # chạy hết tools/words.txt (dừng/chạy lại thoải mái)
    python3 tools/export_sentences.py                    # xuất data/sentences.js cho trang web

Mỗi lần gọi model, AI viết cùng lúc:
    s = câu Giản thể (cách nói Trung Quốc đại lục)
    t = câu Phồn thể theo cách dùng từ Đài Loan (vd 软件 -> 軟體, 信息 -> 資訊), không chỉ đổi mặt chữ
    v = bản dịch tiếng Việt, g = giải thích ngữ pháp, vo = từ vựng
Script kiểm tra: s/t chứa đúng từ cần học, đúng hệ chữ (dựa trên CVDICT), độ dài hợp lý, v thật sự là tiếng Việt.
Câu sai được hỏi lại; nếu chỉ riêng bản Phồn thể sai thì tự chuyển từ bản Giản thể bằng CVDICT (đánh dấu "ta").
Từ vựng: pinyin, chữ Phồn thể và nghĩa tiếng Việt lấy từ CVDICT (không để AI tự đoán).
Các câu cũ không đạt chuẩn mới (vd thiếu bản Phồn thể, nghĩa tiếng Việt bị chép nguyên chữ Hán) sẽ được tạo lại.
"""
import argparse, json, os, re, sys, time, urllib.error, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cvdict_lib import CVDict, ROOT, han_len, norm, strip_punct, HAN_RE  # noqa: E402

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

ALLOWED_TAGS_RE = re.compile(r'</?(?!(?:b|strong|i|em|br|ul|ol|li|p)\b)[^>]*>', re.I)
VI_LETTERS_RE = re.compile(r'[ăâđêôơưạảãáàặẳẵắằậẩẫấầẹẻẽéèệểễếềịỉĩíìọỏõóòộổỗốồợởỡớờụủũúùựửữứừỵỷỹýỳ]', re.I)
PINYIN_ONLY_RE = re.compile(r'[āēīōūǎěǐǒǔǖǘǚǜü]', re.I)

WORD_PROMPT = """Bạn là biên tập viên từ điển Trung–Việt.
Gợi ý (có thể là chữ Hán giản thể/phồn thể, pinyin hoặc tiếng Việt): "{key}"{hint}
Hãy cho biết từ tiếng Trung tương ứng thông dụng nhất.
Chỉ trả về JSON:
{{"sc": "từ viết bằng chữ GIẢN THỂ (cách dùng Trung Quốc đại lục)",
  "tw": "từ tương ứng viết bằng chữ PHỒN THỂ theo cách dùng Đài Loan",
  "hv": "âm Hán Việt của từ giản thể, mỗi chữ một âm, viết hoa chữ cái đầu",
  "vi": "nghĩa tiếng Việt ngắn gọn"}}
Ví dụ: gợi ý "phần mềm" -> {{"sc": "软件", "tw": "軟體", "hv": "Nhuyễn Kiện", "vi": "phần mềm"}}"""

SENT_PROMPT = """Bạn là giáo viên tiếng Trung giàu kinh nghiệm ở Đài Loan, dạy học viên người Việt.
Từ cần học: Giản thể "{sc}" / Phồn thể Đài Loan "{tc}" (pinyin: {py}; nghĩa: {vi}).
Ngữ cảnh: {context}.

Viết {n} câu/đoạn ví dụ KHÁC NHAU, tự nhiên, đúng ngữ pháp, độ dài lần lượt khoảng: {lengths} (đếm số chữ Hán, không tính dấu câu; câu dài có thể gồm 2–3 câu nối nhau).
Với MỖI câu phải có ĐỦ 2 phiên bản viết CÙNG LÚC:
  "s": câu viết bằng chữ GIẢN THỂ, BẮT BUỘC chứa nguyên văn "{sc}".
  "t": cùng nội dung, viết bằng chữ PHỒN THỂ theo cách nói của người Đài Loan (dùng từ ngữ Đài Loan, ví dụ 软件→軟體, 信息→資訊, 出租车→計程車, 质量→品質), BẮT BUỘC chứa nguyên văn "{tc}".
  "v": bản dịch TIẾNG VIỆT tự nhiên (viết bằng chữ Latin tiếng Việt có dấu, KHÔNG chép lại chữ Hán).
  "g": 2–3 điểm ngữ pháp/cách dùng từ, giải thích bằng tiếng Việt, dạng HTML chỉ dùng <ul><li><b>.
  "vo": 2–4 từ vựng quan trọng xuất hiện trong câu s (mục đầu tiên là "{sc}"), mỗi mục {{"hz": "từ giản thể", "hv": "âm Hán Việt"}}.
{extra}
Ví dụ định dạng (với từ khác: 喜欢/喜歡, độ dài 8 và 15):
{{"items": [
 {{"len": 8, "s": "我很喜欢喝绿茶。", "t": "我很喜歡喝綠茶。", "v": "Tôi rất thích uống trà xanh.",
   "g": "<ul><li><b>很 + 喜欢:</b> rất thích</li></ul>", "vo": [{{"hz": "喜欢", "hv": "Hỉ Hoan"}}, {{"hz": "绿茶", "hv": "Lục Trà"}}]}},
 {{"len": 15, "s": "我妹妹特别喜欢在周末去公园散步。", "t": "我妹妹特別喜歡在週末去公園散步。", "v": "Em gái tôi đặc biệt thích đi dạo công viên vào cuối tuần.",
   "g": "<ul><li><b>特别 + V:</b> đặc biệt…</li><li><b>在 + thời gian:</b> vào lúc…</li></ul>", "vo": [{{"hz": "喜欢", "hv": "Hỉ Hoan"}}, {{"hz": "散步", "hv": "Tản Bộ"}}]}}
]}}
Chỉ trả về JSON đúng định dạng trên cho từ "{sc}" / "{tc}"."""


# ---------------------------------------------------------------- tiện ích
def is_han_only(text):
    t = strip_punct(text)
    return bool(t) and all(HAN_RE.match(c) for c in t)


def load_dict_sample():
    try:
        return json.load(open(DICT, encoding='utf-8'))
    except (OSError, ValueError):
        return []


def load_words():
    """tools/words.txt: mỗi dòng một từ (chữ Hán, pinyin hoặc tiếng Việt), có thể thêm '|nghĩa tiếng Việt'."""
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


def valid_hv(hv, word):
    """Âm Hán Việt hợp lệ: đủ số âm tiết, không phải pinyin, không chứa chữ Hán."""
    hv = (hv or '').strip()
    if not hv or HAN_RE.search(hv) or PINYIN_ONLY_RE.search(hv):
        return ''
    if len(hv.split()) != len(strip_punct(word)):
        return ''
    return ' '.join(x[:1].upper() + x[1:] for x in hv.split())


def valid_vi(v, s):
    """Bản dịch phải là tiếng Việt thật: không có chữ Hán, có chữ cái tiếng Việt, không chép lại câu gốc."""
    v = (v or '').strip()
    return bool(v) and not HAN_RE.search(v) and len(v) >= 4 and bool(VI_LETTERS_RE.search(v) or len(v.split()) >= 3) and v != s


class Checker:
    def __init__(self, cv, dict_rows):
        self.cv = cv
        self.sample = {d['sc']: d for d in dict_rows}
        self.sample_tc = {d['tc']: d for d in dict_rows}

    # ------------------------------------------------ thông tin từ
    def word_variants_tc(self, info):
        """Các cách viết Phồn thể chấp nhận được: Phồn thể theo CVDICT + cách dùng Đài Loan."""
        out = []
        for x in [info.get('tc'), info.get('tw')] + list(info.get('tc_alt', [])):
            if x and x not in out:
                out.append(x)
        return out

    def resolve(self, entry, args):
        key, hint = entry['key'], entry['hint']
        info = None
        # 1) chữ Hán -> CVDICT / dict-sample
        if is_han_only(key):
            k = strip_punct(key)
            d = self.sample.get(k) or self.sample_tc.get(k)
            hit = self.cv.lookup(d['sc'] if d else k)
            if hit or d:
                info = {'sc': (d or hit)['sc'], 'tc': (hit or {}).get('tc') or d['tc'],
                        'py': (hit or {}).get('py') or (d or {}).get('pinyin', ''),
                        'hv': (d or {}).get('hv', ''), 'vi': hint or (d or {}).get('vi') or (hit or {}).get('vi', '')}
                if d and d.get('tc') and d['tc'] != info['tc']:
                    info['tw'] = d['tc']           # dict-sample ghi sẵn cách dùng Đài Loan (vd 資訊)
                if k != info['sc'] and k != info['tc']:
                    info['tw'] = k                # người dùng nhập cách viết riêng
        # 2) tiếng Việt / pinyin -> dict-sample
        if not info:
            nk = norm(key)
            alts = lambda s: [norm(x) for x in re.split(r'[/,;]', s or '') if x.strip()]
            for d in self.sample.values():
                if nk in alts(d.get('vi')) or nk in alts(d.get('pinyin')) or nk in alts(d.get('hv')):
                    hit = self.cv.lookup(d['sc']) or {}
                    info = {'sc': d['sc'], 'tc': hit.get('tc') or d['tc'], 'py': hit.get('py') or d.get('pinyin', ''),
                            'hv': d.get('hv', ''), 'vi': hint or d.get('vi', '')}
                    if d['tc'] != info['tc']:
                        info['tw'] = d['tc']
                    break
        # 3) hỏi AI (dịch / xác định cách viết Đài Loan), kiểm tra lại bằng CVDICT
        if not info or ('tw' not in info and info['sc'] != info['tc'] and not args.no_tw_check and not is_han_only(key)):
            hint_txt = f'\n(Gợi ý nghĩa: {hint})' if hint else ''
            for _ in range(2):
                ai = ollama(args.url, args.model, WORD_PROMPT.format(key=key, hint=hint_txt), args.timeout, 0.1)
                sc = strip_punct(str(ai.get('sc', '')))
                tw = strip_punct(str(ai.get('tw', '')))
                if not sc or not is_han_only(sc) or len(sc) > 12 or self.cv.script_errors(sc, 'sc'):
                    continue
                if is_han_only(key) and info is None and len(sc) != len(strip_punct(key)):
                    continue
                hit = self.cv.lookup(sc) or {}
                if info is None:
                    info = {'sc': sc, 'tc': hit.get('tc') or self.cv.to_trad(sc), 'py': hit.get('py', ''),
                            'hv': valid_hv(ai.get('hv'), sc), 'vi': hint or hit.get('vi') or str(ai.get('vi', '')).strip()}
                # Chỉ nhận cách viết Đài Loan nếu đúng chữ Phồn thể và có trong CVDICT
                if tw and tw != info['tc'] and is_han_only(tw) and not self.cv.script_errors(tw, 'tc') and self.cv.by_trad.get(tw):
                    info['tw'] = tw
                break
        if info and not info.get('py'):
            info['py'] = (self.cv.lookup(info['sc']) or {}).get('py', '')
        return info

    # ------------------------------------------------ câu
    def check_item(self, it, info, target):
        """Trả về bản ghi hợp lệ (dict) hoặc None."""
        if not isinstance(it, dict):
            return None
        sc_word = info['sc']
        s = str(it.get('s', '')).strip()
        n = han_len(s)
        if sc_word not in strip_punct(s) or self.cv.script_errors(s, 'sc'):
            return None
        if not (max(4, int(target * 0.6)) <= n <= int(target * 1.5) + 3):
            return None
        v = str(it.get('v', '')).strip()
        if not valid_vi(v, s):
            return None

        # Bản Phồn thể do AI viết: phải đúng hệ chữ, chứa từ cần học, độ dài tương đương
        t = str(it.get('t', '')).strip()
        auto = False
        wt = next((w for w in self.word_variants_tc(info) if w in strip_punct(t)), None)
        if not (t and wt and not self.cv.script_errors(t, 'tc') and abs(han_len(t) - n) <= max(3, n * 0.3)):
            t = self.cv.to_trad(s)                      # dự phòng: chuyển từ bản Giản thể bằng CVDICT
            wt = info.get('tw') or info['tc']           # ưu tiên cách viết Đài Loan (vd 軟體)
            t = t.replace(self.cv.to_trad(sc_word), wt)
            auto = True
            if wt not in strip_punct(t):
                return None

        rec = {'s': s, 't': t, 'wt': wt, 'v': v,
               'g': ALLOWED_TAGS_RE.sub('', str(it.get('g', ''))).strip(),
               'vo': self.vocab(it.get('vo'), info, s, t)}
        if auto:
            rec['ta'] = 1
        return rec

    def vocab(self, vo, info, s, t):
        """Từ vựng: lấy chữ Giản thể từ AI, còn Phồn thể / pinyin / nghĩa tiếng Việt lấy từ CVDICT.
        Chỉ giữ từ xuất hiện trong CẢ câu Giản thể lẫn câu Phồn thể để 2 hệ chữ luôn khớp nhau."""
        tplain = strip_punct(t)
        wt = next((w for w in self.word_variants_tc(info) if w in tplain), info['tc'])
        out = [[info['sc'], wt, info.get('py', ''), info.get('hv', ''), info.get('vi', '')]]
        plain = strip_punct(s)
        for v in vo if isinstance(vo, list) else []:
            if not isinstance(v, dict) or len(out) >= 5:
                continue
            hz = strip_punct(str(v.get('hz', '')))
            if not hz or hz == info['sc'] or hz not in plain or not is_han_only(hz) or any(hz == o[0] for o in out):
                continue
            hit = self.cv.lookup(hz)
            if not hit:
                continue                                  # không có trong CVDICT -> bỏ, tránh nghĩa sai
            d = self.sample.get(hz)
            tc = next((x for x in [(d or {}).get('tc'), hit['tc']] if x and x in tplain), None)
            if not tc:
                continue                                  # cách nói Đài Loan khác hẳn -> bỏ khỏi bảng từ vựng
            hv = (d or {}).get('hv') or valid_hv(v.get('hv'), hz)
            out.append([hz, tc, hit['py'], hv, hit['vi']])
        return out

    def record_ok(self, r):
        """Bản ghi cũ còn đạt chuẩn mới không (để quyết định có cần tạo lại)."""
        return bool(r.get('t')) and valid_vi(r.get('v'), r.get('s')) and not self.cv.script_errors(r.get('s', ''), 'sc') \
            and not self.cv.script_errors(r.get('t', ''), 'tc')


def main():
    ap = argparse.ArgumentParser(description='Tạo câu mẫu Giản thể + Phồn thể bằng Ollama (AI local) + CVDICT')
    ap.add_argument('--model', default='qwen2.5:7b')
    ap.add_argument('--url', default='http://localhost:11434')
    ap.add_argument('--contexts', default='all', help='all hoặc danh sách: ' + ','.join(CONTEXTS))
    ap.add_argument('--lengths', default=','.join(map(str, DEFAULT_LENGTHS)), help='các mức độ dài (số chữ Hán), 5–50')
    ap.add_argument('--limit', type=int, default=0, help='chỉ xử lý N từ đầu tiên chưa xong (0 = tất cả)')
    ap.add_argument('--timeout', type=int, default=300)
    ap.add_argument('--temperature', type=float, default=0.7)
    ap.add_argument('--no-tw-check', action='store_true', help='không hỏi AI cách viết Đài Loan cho từ nhập bằng tiếng Việt')
    a = ap.parse_args()

    contexts = list(CONTEXTS) if a.contexts == 'all' else [c.strip() for c in a.contexts.split(',') if c.strip()]
    bad = [c for c in contexts if c not in CONTEXTS]
    if bad:
        raise SystemExit(f'Ngữ cảnh không hợp lệ: {bad}. Dùng: {", ".join(CONTEXTS)}')
    lengths = sorted({min(50, max(5, int(x))) for x in a.lengths.split(',') if x.strip()})

    print('Đang nạp CVDICT…', flush=True)
    try:
        cv = CVDict.load()
    except FileNotFoundError as e:
        raise SystemExit(str(e))
    chk = Checker(cv, load_dict_sample())
    os.makedirs(OUT_DIR, exist_ok=True)
    words = load_words()

    # Đọc kết quả cũ để tiếp tục; câu cũ không đạt chuẩn mới sẽ được tạo lại
    word_info, done, redo = {}, set(), 0
    if os.path.exists(OUT):
        for line in open(OUT, encoding='utf-8'):
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if r.get('type') == 'word' and r.get('sc'):
                if not r.get('tc'):                      # bản ghi từ của phiên bản cũ: bổ sung Phồn thể
                    r['tc'] = (cv.lookup(r['sc']) or {}).get('tc') or cv.to_trad(r['sc'])
                word_info[r['key']] = r
            elif r.get('type') == 'sent':
                key = (r['w'], r['c'], r['L'])
                if r.get('s') and chk.record_ok(r):
                    done.add(key)
                elif key in done and not r.get('s'):
                    done.discard(key)                    # dòng xóa câu
                elif r.get('s'):
                    redo += 1
    if redo:
        print(f'{redo} câu cũ chưa đạt chuẩn mới (thiếu bản Phồn thể / nghĩa tiếng Việt sai) sẽ được tạo lại.', flush=True)

    def pending(w):
        info = word_info.get(w['key'])
        if not info:
            return len(contexts) * len(lengths)
        return sum(1 for c in contexts for L in lengths if (info['sc'], c, L) not in done)

    todo = [w for w in words if pending(w) > 0]
    if a.limit:
        todo = todo[:a.limit]
    total_slots = sum(pending(w) for w in todo)
    print(f'{len(words)} từ trong words.txt · cần làm {len(todo)} từ ({total_slots} cặp câu Giản+Phồn) · model {a.model}', flush=True)
    if not todo:
        print('Không còn gì để làm. Chạy tools/export_sentences.py để cập nhật trang.')
        return

    t0, made, auto_tc, skipped, fails = time.time(), 0, 0, 0, 0

    def call(prompt, temperature):
        nonlocal fails
        while True:
            try:
                res = ollama(a.url, a.model, prompt, a.timeout, temperature)
                fails = 0
                return res
            except (urllib.error.URLError, TimeoutError, ValueError, ConnectionError) as e:
                fails += 1
                print(f'  lỗi gọi Ollama ({e}); thử lại sau 5 giây…', flush=True)
                if fails > 20:
                    raise SystemExit('Quá nhiều lỗi liên tiếp. Kiểm tra Ollama đang chạy (ollama serve) và đã pull model chưa.')
                time.sleep(5)

    with open(OUT, 'a', encoding='utf-8') as out:
        for wi, w in enumerate(todo, 1):
            # 1) Thông tin từ (Giản, Phồn, cách viết Đài Loan, pinyin, Hán Việt, nghĩa)
            info = word_info.get(w['key'])
            if not info:
                while True:
                    try:
                        res = chk.resolve(w, a)
                        break
                    except (urllib.error.URLError, TimeoutError, ValueError, ConnectionError) as e:
                        fails += 1
                        print(f'  lỗi gọi Ollama ({e}); thử lại sau 5 giây…', flush=True)
                        if fails > 20:
                            raise SystemExit('Quá nhiều lỗi liên tiếp. Kiểm tra Ollama đang chạy và đã pull model chưa.')
                        time.sleep(5)
                if not res:
                    print(f'  ✗ Không xác định được từ tiếng Trung cho "{w["key"]}" – bỏ qua.', flush=True)
                    continue
                info = {'type': 'word', 'key': w['key'], **res}
                out.write(json.dumps(info, ensure_ascii=False) + '\n'); out.flush()
                word_info[w['key']] = info
            sc_word = info['sc']
            tc_show = info.get('tw') or info['tc']

            # 2) Mỗi ngữ cảnh: một lần gọi tạo đủ các mức độ dài, mỗi câu có cả bản Giản + Phồn
            for c in contexts:
                need = [L for L in lengths if (sc_word, c, L) not in done]
                for attempt in range(3):
                    if not need:
                        break
                    extra = ''
                    if attempt:
                        extra = (f'- Lưu ý: lần trước có câu sai (thiếu "{sc_word}"/"{tc_show}", sai hệ chữ, sai độ dài '
                                 f'hoặc "v" không phải tiếng Việt). Hãy kiểm tra kỹ từng trường.')
                    prompt = SENT_PROMPT.format(sc=sc_word, tc=tc_show, py=info.get('py', ''), vi=info.get('vi', ''),
                                                context=CONTEXTS[c], n=len(need),
                                                lengths=', '.join(f'{L} chữ' for L in need), extra=extra)
                    res = call(prompt, a.temperature)
                    items = res.get('items', []) if isinstance(res, dict) else []
                    for it in items if isinstance(items, list) else []:
                        if not need or not isinstance(it, dict):
                            break
                        n = han_len(str(it.get('s', '')))
                        L = min(need, key=lambda x: abs(x - n))       # gán vào mức độ dài gần nhất còn thiếu
                        rec = chk.check_item(it, info, L)
                        if not rec:
                            continue
                        rec = {'type': 'sent', 'w': sc_word, 'c': c, 'L': L, **rec, 'm': a.model}
                        out.write(json.dumps(rec, ensure_ascii=False) + '\n')
                        done.add((sc_word, c, L)); need.remove(L); made += 1
                        auto_tc += rec.get('ta', 0)
                    out.flush()
                skipped += len(need)

            el = time.time() - t0
            rate = made / el if el else 0
            left = total_slots - made - skipped
            eta = f' · còn khoảng {left / rate / 60:.0f} phút' if rate and left > 0 else ''
            print(f'  [{wi}/{len(todo)}] {w["key"]} → {sc_word} / {tc_show}: tổng {made} cặp câu xong'
                  f' ({auto_tc} bản Phồn thể tự chuyển), {skipped} bỏ qua · {rate * 60:.1f} câu/phút{eta}', flush=True)

    print(f'\nXong đợt này: thêm {made} cặp câu Giản+Phồn ({auto_tc} bản Phồn thể do CVDICT tự chuyển vì AI viết sai; '
          f'{skipped} câu chưa đạt, chạy lại để thử tiếp).')
    print('Tiếp theo: python3 tools/export_sentences.py')


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print('\nĐã dừng. Chạy lại lệnh cũ để tiếp tục.')
