#!/usr/bin/env python3
"""
Dựng lại dữ liệu cho trang hoc-tieng-anh.html từ các nguồn mở (chỉ cần chạy khi muốn cập nhật nguồn).

Nguồn (tải về thư mục tools/src/):
  anhviet109K.txt  – Từ điển Anh–Việt của Free Vietnamese Dictionary Project (Hồ Ngọc Đức và cộng sự), GNU GPL v2
                     https://github.com/yenthanh132/avdict-database-sqlite-converter/blob/master/anhviet109K.txt
  britfone.csv     – Phát âm Anh (British) Britfone 3.0.1, MIT – https://github.com/JoseLlarena/Britfone
  pip install cmudict wordfreq breame
                   – cmudict: phát âm Mỹ (CMU Pronouncing Dictionary, BSD) ; wordfreq: tần suất (CC BY-SA 4.0)
                   – breame: danh sách khác biệt chính tả / từ vựng / nghĩa Anh–Mỹ (Apache-2.0, dữ liệu từ Wikipedia CC BY-SA)

Kết quả:
  data/envi.js   – toàn bộ từ điển (từ \t hạng tần suất \t IPA Mỹ \t IPA Anh \t IPA FVDP \t nội dung)
  data/usuk.js   – khác biệt chính tả, từ chỉ dùng ở Mỹ / Anh, từ khác nghĩa
  tools/core.json – 3.000 từ thông dụng nhất (nhúng vào trang để học flashcard)
Chạy: python3 tools/build_data.py
"""
import json, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'tools', 'src')
DATA = os.path.join(ROOT, 'data')
SEP = '¦'   # line separator inside an entry body (never appears in the source)

# ---------------------------------------------------------------- US IPA from CMUdict (ARPAbet -> IPA)
V = {'AA': 'ɑ', 'AE': 'æ', 'AH': 'ʌ', 'AO': 'ɔ', 'AW': 'aʊ', 'AY': 'aɪ', 'EH': 'ɛ', 'ER': 'ɝ', 'EY': 'eɪ',
     'IH': 'ɪ', 'IY': 'i', 'OW': 'oʊ', 'OY': 'ɔɪ', 'UH': 'ʊ', 'UW': 'u'}
C = {'B': 'b', 'CH': 'tʃ', 'D': 'd', 'DH': 'ð', 'F': 'f', 'G': 'ɡ', 'HH': 'h', 'JH': 'dʒ', 'K': 'k', 'L': 'l', 'M': 'm',
     'N': 'n', 'NG': 'ŋ', 'P': 'p', 'R': 'r', 'S': 's', 'SH': 'ʃ', 'T': 't', 'TH': 'θ', 'V': 'v', 'W': 'w', 'Y': 'j',
     'Z': 'z', 'ZH': 'ʒ'}
ONSETS = set('''p b t d k ɡ f v θ ð s z ʃ ʒ h tʃ dʒ m n l r w j
pl bl kl ɡl fl sl pr br tr dr kr ɡr fr θr ʃr sp st sk sm sn sw tw dw kw ɡw θw pj bj tj dj kj ɡj fj vj mj nj lj hj sj
spl spr str skr skw spj stj skj'''.split())

def arpa_to_ipa(ph):
    seq = []
    for p in ph:
        m = re.match(r'([A-Z]+)(\d)?$', p)
        base, st = m.group(1), m.group(2)
        if base in V:
            v = V[base]
            if st == '0':
                v = {'ʌ': 'ə', 'ɝ': 'ɚ'}.get(v, v)
            seq.append((v, st))
        else:
            seq.append((C.get(base, base.lower()), None))
    return syllabify(seq)

def syllabify(seq):
    """seq: list of (phone, stress) where stress is None for consonants, '0'/'1'/'2' for vowels.
    Puts the stress mark before the syllable's onset (as dictionaries do)."""
    syl, cons = [], []
    for ph, st in seq:
        if st is None:
            cons.append(ph)
        else:
            syl.append([cons, ph, st]); cons = []
    if not syl:
        return ''.join(cons)
    out = []
    for k, (cs, v, st) in enumerate(syl):
        # split the consonants between syllables by maximal legal onset
        cut = len(cs)
        if k > 0:
            for j in range(len(cs) + 1):
                if j == len(cs) or ''.join(cs[j:]) in ONSETS:
                    cut = j; break
        else:
            cut = 0
        coda, onset = cs[:cut], cs[cut:]
        if out:
            out.append(''.join(coda))
        mark = '' if len(syl) == 1 else 'ˈ' if st == '1' else 'ˌ' if st == '2' else ''
        out.append(mark + ''.join(onset) + v)
    out.append(''.join(cons))
    return ''.join(out)

# ---------------------------------------------------------------- UK IPA from Britfone (space-separated phones)
def load_britfone(path):
    uk = {}
    for line in open(path, encoding='utf-8'):
        if ',' not in line:
            continue
        w, ph = line.rstrip('\n').split(',', 1)
        w = re.sub(r'\(\d+\)$', '', w.strip()).lower()
        seq = []
        for x in ph.split():
            st = '1' if 'ˈ' in x else '2' if 'ˌ' in x else None
            x = x.replace('ˈ', '').replace('ˌ', '').replace('ɹ', 'r').replace('ɐ', 'ʌ').replace('g', 'ɡ')
            if st is None and re.search(r'[aeiouɑɒæɛɪʊʌəɜɔ]', x):
                st = '0'
            seq.append((x, st))
        ipa = syllabify(seq)
        uk.setdefault(w, [])
        if ipa not in uk[w]:
            uk[w].append(ipa)
    return uk

def main():
    import cmudict
    from wordfreq import top_n_list
    from breame.data import spelling_constants as SP, american_terms_constants as AT, british_terms_constants as BT, meaning_constants as MC

    cmu = cmudict.dict()
    uk = load_britfone(os.path.join(SRC, 'britfone.csv'))
    rank = {}
    for i, w in enumerate(top_n_list('en', 60000)):
        rank.setdefault(w, i + 1)

    # ---- parse FVDP, merge duplicate headwords (general part first, then specialised Tech/Econ parts)
    raw = open(os.path.join(SRC, 'anhviet109K.txt'), encoding='utf-8-sig').read()
    entries, order = {}, []
    for block in re.split(r'\n(?=@)', raw):
        block = block.strip()
        if not block.startswith('@'):
            continue
        lines = block.split('\n')
        head = lines[0][1:].strip()
        m = re.match(r'([^/]*?)\s*(/.*)?$', head)
        word, ipa = m.group(1).strip(), (m.group(2) or '').strip()
        ipa = re.match(r'/([^/]*)/', ipa).group(1) if ipa.startswith('/') and ipa.count('/') >= 2 else ''
        body = []
        for l in lines[1:]:
            l = l.strip()
            if not l:
                continue
            if l[0] in '*-=!+':
                l = l[0] + re.sub(r'\s+', ' ', l[1:]).strip()
                l = l.replace(', ', ', ')
            body.append(l.replace(SEP, '|'))
        if not word or not body:
            continue
        key = word
        if key in entries:
            e = entries[key]
            e['body'] += [b for b in body if b not in e['body']]
            e['ipa'] = e['ipa'] or ipa
        else:
            entries[key] = {'w': word, 'ipa': ipa, 'body': body}
            order.append(key)

    def us_of(w):
        p = cmu.get(w.lower())
        if not p:
            return ''
        seen = []
        for v in p[:2]:
            x = arpa_to_ipa(v)
            if x not in seen:
                seen.append(x)
        return ', '.join(seen)

    def uk_of(w):
        return ', '.join(uk.get(w.lower(), [])[:2])

    rows, core = [], []
    for k in order:
        e = entries[k]
        w = e['w']; wl = w.lower()
        r = rank.get(wl, 0) if re.fullmatch(r"[A-Za-z][A-Za-z'\-]*", w) else 0
        us, ukp = us_of(w), uk_of(w)
        rows.append('\t'.join([w, str(r), us, ukp, e['ipa'], SEP.join(e['body'])]))
        if r and r <= 6000 and len(wl) > 1 and w == wl:
            # first POS + first two meanings for flashcards
            pos, means = '', []
            for b in e['body']:
                if b[0] == '*' and not pos:
                    pos = b[1:].split(',')[0].strip()
                elif b[0] == '-' and len(means) < 2 and not re.match(r'-\((từ cổ|thơ ca|từ hiếm|Tech|Econ)', b) and not b[1:2].isupper():
                    t = re.sub(r'\((từ Mỹ, ?nghĩa Mỹ|Tech|Econ|thông tục|từ cổ,nghĩa cổ|từ lóng)\)\s*', '', b[1:]).strip()
                    t = re.sub(r'^[,;\s]+', '', t)
                    if t:
                        means.append(t)
            if means:
                core.append({'w': w, 'r': r, 'us': us, 'uk': ukp or e['ipa'], 'pos': pos, 'vi': '; '.join(means)})
    core.sort(key=lambda x: x['r'])
    core = core[:3000]

    os.makedirs(DATA, exist_ok=True)
    with open(os.path.join(DATA, 'envi.js'), 'w', encoding='utf-8') as f:
        f.write('/* Từ điển Anh–Việt – Free Vietnamese Dictionary Project (Hồ Ngọc Đức và cộng sự), GNU GPL v2.\n'
                ' * Phát âm Mỹ: CMU Pronouncing Dictionary (BSD) chuyển sang IPA; phát âm Anh: Britfone 3.0.1 (MIT);\n'
                ' * hạng tần suất: wordfreq (CC BY-SA 4.0). Trường: từ, hạng, IPA Mỹ, IPA Anh, IPA gốc FVDP, nội dung (dòng ngăn bằng ¦). */\n')
        f.write('window.ENVI_DATA=' + json.dumps('\n'.join(rows), ensure_ascii=False) + ';\n')

    usuk = {
        'uk2us': SP.BRITISH_ENGLISH_SPELLINGS,
        'us2uk': SP.AMERICAN_ENGLISH_SPELLINGS,
        'usOnly': {k: re.sub(r'\s+', ' ', v).strip() for k, v in AT.AMERICAN_ENGLISH_ONLY_TERMS.items()},
        'ukOnly': {k: re.sub(r'\s+', ' ', v).strip() for k, v in BT.BRITISH_ENGLISH_ONLY_TERMS.items()},
        'diff': {k: {kk: re.sub(r'\s+', ' ', str(vv)).strip() for kk, vv in v.items()} for k, v in MC.DIFFERENT_MEANINGS_US_UK_COMMON.items()},
    }
    with open(os.path.join(DATA, 'usuk.js'), 'w', encoding='utf-8') as f:
        f.write('/* Khác biệt Anh–Mỹ: gói breame (Apache-2.0), dữ liệu tổng hợp từ các danh sách của Wikipedia (CC BY-SA 4.0). Mô tả bằng tiếng Anh. */\n')
        f.write('window.USUK_DATA=' + json.dumps(usuk, ensure_ascii=False) + ';\n')
    json.dump(core, open(os.path.join(ROOT, 'tools', 'core.json'), 'w', encoding='utf-8'), ensure_ascii=False)
    # embed the core list into the page (between the CORE-BEGIN / CORE-END markers)
    page = os.path.join(ROOT, 'hoc-tieng-anh.html')
    if os.path.exists(page):
        html = open(page, encoding='utf-8').read()
        arr = json.dumps([[c['w'], c['r'], c['us'], c['uk'], c['pos'], c['vi']] for c in core], ensure_ascii=False, separators=(',', ':'))
        html = re.sub(r'(// CORE-BEGIN\n).*?(\n// CORE-END)', lambda m: m.group(1) + 'const CORE_RAW=' + arr + ';' + m.group(2), html, flags=re.S)
        open(page, 'w', encoding='utf-8').write(html)
    print(f'{len(rows)} mục từ · {sum(1 for r in rows if r.split(chr(9))[2])} có IPA Mỹ · '
          f'{sum(1 for r in rows if r.split(chr(9))[3])} có IPA Anh (Britfone) · {len(core)} từ lõi')

if __name__ == '__main__':
    main()
