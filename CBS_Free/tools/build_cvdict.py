#!/usr/bin/env python3
"""
Tải từ điển CVDICT (Trung–Việt) từ GitHub và chuyển thành data/cvdict.js cho trang web và các script.

    python3 tools/build_cvdict.py            # dùng tools/cvdict/CVDICT.u8 nếu đã có, chưa có thì tự tải về
    python3 tools/build_cvdict.py --update   # tải lại bản mới nhất từ GitHub

Nguồn: CVDICT – Phong Phan, https://github.com/ph0ngp/CVDICT (dựa trên CC-CEDICT)
Giấy phép: CC BY-SA 4.0 – https://creativecommons.org/licenses/by-sa/4.0/
"""
import argparse, json, os, sys, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cvdict_lib import CVDICT_JS, CVDICT_U8, ROOT, LINE_RE, pinyin_marks  # noqa: E402

URL = 'https://raw.githubusercontent.com/ph0ngp/CVDICT/master/CVDICT.u8'
LICENSE_MD = os.path.join(ROOT, 'data', 'LICENSE-CVDICT.md')

LICENSE_TEXT = """# Giấy phép dữ liệu `data/cvdict.js`

File `cvdict.js` là bản chuyển đổi định dạng của **CVDICT – Từ điển Hán Việt** do **Phong Phan** biên soạn:
<https://github.com/ph0ngp/CVDICT>

CVDICT được chuyển dịch từ từ điển Hán–Anh **CC-CEDICT** (<https://cc-cedict.org>,
CEDICT © 1997, 1998 Paul Andrew Denisowski).

- Giấy phép: **Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)**
  <https://creativecommons.org/licenses/by-sa/4.0/>
- Thay đổi so với bản gốc: chỉ đổi định dạng (pinyin dạng số -> dạng dấu; các trường cách nhau bằng tab).
  Nội dung giải nghĩa giữ nguyên. Dữ liệu chuyển đổi này cũng được phân phối theo CC BY-SA 4.0.
- Theo tác giả, phần lớn nghĩa được dịch bằng AI rồi rà soát lại, nên vẫn có thể còn lỗi.
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--update', action='store_true', help='tải lại CVDICT.u8 mới nhất từ GitHub')
    a = ap.parse_args()

    if a.update or not os.path.exists(CVDICT_U8):
        os.makedirs(os.path.dirname(CVDICT_U8), exist_ok=True)
        print('Đang tải CVDICT.u8 từ GitHub…', flush=True)
        with urllib.request.urlopen(URL, timeout=120) as r, open(CVDICT_U8 + '.part', 'wb') as f:
            f.write(r.read())
        os.replace(CVDICT_U8 + '.part', CVDICT_U8)

    lines, header = [], []
    for line in open(CVDICT_U8, encoding='utf-8'):
        if line.startswith('#'):
            header.append(line.strip())
            continue
        m = LINE_RE.match(line.strip())
        if not m:
            continue
        t, s, py, mean = m.groups()
        meanings = '/'.join(x.strip() for x in mean.split('/') if x.strip())
        lines.append('\t'.join([t, '' if s == t else s, pinyin_marks(py), meanings.replace('\t', ' ')]))

    os.makedirs(os.path.dirname(CVDICT_JS), exist_ok=True)
    with open(CVDICT_JS, 'w', encoding='utf-8') as f:
        f.write('/* CVDICT – Chinese–Vietnamese dictionary by Phong Phan, https://github.com/ph0ngp/CVDICT\n')
        f.write(' * based on CC-CEDICT (https://cc-cedict.org). License: CC BY-SA 4.0 https://creativecommons.org/licenses/by-sa/4.0/\n')
        f.write(" * Converted by tools/build_cvdict.py: numbered pinyin -> tone marks; fields: trad, simp (empty = same), pinyin, meanings separated by '/'. */\n")
        f.write('window.CVDICT_DATA=' + json.dumps('\n'.join(lines), ensure_ascii=False) + ';\n')
    with open(LICENSE_MD, 'w', encoding='utf-8') as f:
        f.write(LICENSE_TEXT)
    print(f'Đã tạo data/cvdict.js: {len(lines):,} mục ({os.path.getsize(CVDICT_JS) / 1024 / 1024:.1f} MB).')


if __name__ == '__main__':
    main()
