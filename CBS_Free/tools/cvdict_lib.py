#!/usr/bin/env python3
"""
Thư viện dùng chung: đọc từ điển CVDICT (Trung–Việt, CC BY-SA 4.0, https://github.com/ph0ngp/CVDICT).

- Đọc data/cvdict.js (đã chuyển đổi) hoặc tools/cvdict/CVDICT.u8 (bản gốc).
- Tra từ theo chữ Giản thể / Phồn thể -> (phồn, giản, pinyin có dấu, nghĩa tiếng Việt).
- Chuyển Giản -> Phồn theo từ điển (dùng làm phương án dự phòng khi AI viết sai bản Phồn thể).
- Kiểm tra một câu có dùng đúng hệ chữ (Giản thể / Phồn thể) hay không.
Chỉ dùng thư viện chuẩn của Python.
"""
import json, os, re, unicodedata
from collections import Counter, defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CVDICT_JS = os.path.join(ROOT, 'data', 'cvdict.js')
CVDICT_U8 = os.path.join(ROOT, 'tools', 'cvdict', 'CVDICT.u8')

HAN_RE = re.compile(r'[㐀-䶿一-鿿豈-﫿\U00020000-\U0003134f]')
LINE_RE = re.compile(r'^(\S+) (\S+) \[([^\]]*)\] /(.*)/\s*$')

# ---------------------------------------------------------------- pinyin số -> dấu
_TONES = {'a': 'āáǎàa', 'e': 'ēéěèe', 'i': 'īíǐìi', 'o': 'ōóǒòo', 'u': 'ūúǔùu', 'ü': 'ǖǘǚǜü'}


def _syllable_marks(syl):
    m = re.match(r'^([A-Za-zü:]+)([1-5])$', syl)
    if not m:
        return syl.replace('u:', 'ü').replace('U:', 'Ü')
    body, tone = m.group(1).replace('u:', 'ü').replace('U:', 'Ü').replace('v', 'ü'), int(m.group(2))
    if tone == 5:
        return body
    low = body.lower()
    if 'a' in low:
        idx = low.index('a')
    elif 'e' in low:
        idx = low.index('e')
    elif 'ou' in low:
        idx = low.index('o')
    else:
        idx = max(i for i, c in enumerate(low) if c in 'aeiouü') if any(c in 'aeiouü' for c in low) else -1
    if idx < 0:
        return body
    ch = body[idx]
    marked = _TONES[ch.lower()][tone - 1]
    if ch.isupper():
        marked = marked.upper()
    return body[:idx] + marked + body[idx + 1:]


def pinyin_marks(numbered):
    return ' '.join(_syllable_marks(s) for s in numbered.split())


# ---------------------------------------------------------------- chuẩn hóa để tìm kiếm
def norm(s):
    s = unicodedata.normalize('NFD', (s or '').lower()).replace('đ', 'd')
    return re.sub(r"[̀-ͯ\s'’\-·]", '', s)


def strip_punct(text):
    return ''.join(c for c in (text or '') if not unicodedata.category(c).startswith(('P', 'S', 'Z')) and not c.isspace())


def han_len(text):
    return len(HAN_RE.findall(text or ''))


def short_meaning(meanings, limit=2, max_len=70):
    """Lấy 1–2 nghĩa đầu tiên, bỏ các dòng chỉ dẫn (CL:, biến thể…)."""
    out = []
    for m in meanings:
        m = m.strip()
        low = m.lower()
        if not m or low.startswith(('cl:', 'lt:', 'lượng từ', 'biến thể', 'dạng cổ', 'variant', 'xem ', 'see ')):
            continue
        out.append(m)
        if len(out) >= limit:
            break
    text = '; '.join(out) or (meanings[0] if meanings else '')
    return text if len(text) <= max_len else text[:max_len - 1].rstrip() + '…'


# ---------------------------------------------------------------- đọc từ điển
class CVDict:
    def __init__(self, entries):
        # entries: list of (trad, simp, pinyin_marks, [nghĩa...])
        self.entries = entries
        self.by_simp = defaultdict(list)
        self.by_trad = defaultdict(list)
        trad_chars, simp_chars = set(), set()
        s2t = defaultdict(Counter)
        for i, (t, s, py, mean) in enumerate(entries):
            self.by_simp[s].append(i)
            self.by_trad[t].append(i)
            trad_chars.update(HAN_RE.findall(t))
            simp_chars.update(HAN_RE.findall(s))
            if len(t) == len(s):
                for a, b in zip(s, t):
                    if HAN_RE.match(a):
                        s2t[a][b] += 1
        self.sc_only = simp_chars - trad_chars      # chữ chỉ có ở Giản thể (vd: 时, 软)
        self.tc_only = trad_chars - simp_chars      # chữ chỉ có ở Phồn thể (vd: 時, 軟)
        self.char_s2t = {a: c.most_common(1)[0][0] for a, c in s2t.items()}
        self.max_word = 8

    @classmethod
    def load(cls, path=None):
        path = path or (CVDICT_JS if os.path.exists(CVDICT_JS) else CVDICT_U8)
        if not os.path.exists(path):
            raise FileNotFoundError(
                'Không tìm thấy CVDICT. Chạy: python3 tools/build_cvdict.py (tự tải về từ GitHub và tạo data/cvdict.js)')
        entries = []
        if path.endswith('.js'):
            raw = open(path, encoding='utf-8').read()
            start = raw.index('"', raw.index('CVDICT_DATA'))
            end = raw.rindex('"')
            data = json.loads(raw[start:end + 1])
            for line in data.split('\n'):
                parts = line.split('\t')
                if len(parts) < 4:
                    continue
                t, s, py, mean = parts[0], parts[1] or parts[0], parts[2], parts[3]
                entries.append((t, s, py, mean.split('/')))
        else:
            for line in open(path, encoding='utf-8'):
                if line.startswith('#'):
                    continue
                m = LINE_RE.match(line.strip())
                if m:
                    t, s, py, mean = m.groups()
                    entries.append((t, s, pinyin_marks(py), [x for x in mean.split('/') if x]))
        return cls(entries)

    # -------------------------------------------------------------- tra cứu
    def _rank(self, idxs):
        """Ưu tiên từ thường (pinyin chữ thường) hơn tên riêng; nghĩa không phải 'họ ...'."""
        def score(i):
            t, s, py, mean = self.entries[i]
            sc = 0
            if py[:1].isupper():
                sc += 10
            if mean and mean[0].lower().startswith(('họ ', 'tên ', 'biến thể', 'dạng cổ')):
                sc += 5
            return sc
        return sorted(idxs, key=score)

    def lookup(self, word):
        """Trả về dict {tc, sc, py, vi} cho một từ viết bằng Giản hoặc Phồn thể, hoặc None."""
        idxs = self.by_simp.get(word) or self.by_trad.get(word)
        if not idxs:
            return None
        t, s, py, mean = self.entries[self._rank(idxs)[0]]
        is_trad_input = word in self.by_trad and word not in self.by_simp
        return {'tc': t if not is_trad_input else word, 'sc': s, 'py': py, 'vi': short_meaning(mean)}

    def commonness(self, word):
        """Ước lượng độ phổ biến: số mục từ trong CVDICT có chứa từ này (từ thông dụng xuất hiện trong nhiều từ ghép)."""
        if not hasattr(self, '_simp_blob'):
            self._simp_blob = '\n'.join(e[1] for e in self.entries)
        return self._simp_blob.count(word)

    def lookup_vi_or_pinyin(self, key):
        """Tìm theo nghĩa tiếng Việt hoặc pinyin (không dấu). Trả về danh sách từ (Giản thể), phù hợp nhất trước."""
        q = norm(key)
        if not q:
            return []
        scored = {}
        for i, (t, s, py, mean) in enumerate(self.entries):
            if py[:1].isupper():
                continue                                  # bỏ tên riêng
            pos = None
            if norm(py) == q:
                pos = 0
            else:
                for k, m in enumerate(mean[:4]):
                    if norm(re.sub(r'\(.*?\)', '', m)) == q:
                        pos = k
                        break
            if pos is not None and (s not in scored or pos < scored[s]):
                scored[s] = pos
        return sorted(scored, key=lambda w: (scored[w], len(w) == 1, -self.commonness(w), len(w)))

    # -------------------------------------------------------------- chuyển Giản -> Phồn (dự phòng)
    def to_trad(self, text):
        out, i = [], 0
        while i < len(text):
            for n in range(min(self.max_word, len(text) - i), 1, -1):
                chunk = text[i:i + n]
                idxs = self.by_simp.get(chunk)
                if idxs:
                    # chọn bản phồn thể có nhiều chữ "phổ biến" nhất
                    trad = max((self.entries[k][0] for k in idxs if len(self.entries[k][0]) == n),
                               key=lambda tt: sum(self.char_s2t.get(a) == b for a, b in zip(chunk, tt)), default=None)
                    if trad:
                        out.append(trad)
                        i += n
                        break
            else:
                ch = text[i]
                out.append(self.char_s2t.get(ch, ch))
                i += 1
        return ''.join(out)

    # -------------------------------------------------------------- kiểm tra hệ chữ
    def script_errors(self, text, want):
        """Danh sách chữ sai hệ: want='sc' -> chữ chỉ có ở Phồn thể; want='tc' -> chữ chỉ có ở Giản thể."""
        bad = self.tc_only if want == 'sc' else self.sc_only
        return sorted({c for c in text if c in bad})
