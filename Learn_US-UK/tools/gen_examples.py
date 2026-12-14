#!/usr/bin/env python3
"""
Tạo sẵn câu ví dụ (Anh + dịch Việt + ghi chú cách dùng) và nhãn từ loại / chủ đề cho từ điển Anh–Việt
bằng Ollama chạy trên máy bạn. Trang web sẽ hiện các ví dụ này ngay, không cần AI lúc xem.

Cách dùng (chạy trong thư mục gốc của repo, nơi có data/envi.js):
    ollama pull qwen2.5:7b
    python3 tools/gen_examples.py --limit 100            # thử 100 từ thông dụng nhất
    python3 tools/gen_examples.py --limit 5000           # 5.000 từ tiếp theo
    python3 tools/gen_examples.py --accent uk            # câu ví dụ theo giọng Anh-Anh (mặc định: us)
    python3 tools/gen_examples.py --model qwen2.5:14b    # model khác (chậm hơn, tốt hơn)
    python3 tools/export_examples.py                     # xuất ra data/ để trang web đọc

Kết quả thô lưu ở tools/out/examples.jsonl (mỗi dòng một từ). Có thể dừng (Ctrl+C) và chạy lại bất cứ lúc nào – script làm tiếp.
Chỉ dùng thư viện chuẩn của Python 3.8+.
"""
import argparse, json, os, re, sys, time, urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data', 'envi.js')
OUT_DIR = os.path.join(ROOT, 'tools', 'out')
OUT = os.path.join(OUT_DIR, 'examples.jsonl')

POS = ['n', 'v', 'adj', 'adv', 'pron', 'num', 'prep', 'conj', 'intj', 'art', 'phr', 'abbr']
TOPICS = ['chao', 'nguoi', 'nghe', 'than', 'an', 'nha', 'truong', 'cv', 'mua', 'gt', 'tg', 'tt', 'dv', 'mota', 'cx',
          'st', 'cn', 'kt', 'pl', 'yh', 'kh', 'vh', 'ct', 'khac']
TOPIC_HELP = ('chao=giao tiếp; nguoi=con người, gia đình; nghe=nghề nghiệp; than=cơ thể, sức khỏe; an=ăn uống; '
              'nha=nhà cửa, đồ dùng; truong=học tập; cv=công việc, văn phòng; mua=mua sắm, tiền; gt=giao thông, du lịch; '
              'tg=thời gian; tt=thời tiết, thiên nhiên; dv=động/thực vật; mota=mô tả, màu sắc, hình dáng; '
              'cx=cảm xúc, tính cách; st=sở thích, thể thao; cn=công nghệ, internet; kt=kinh tế, tài chính; pl=pháp luật; '
              'yh=y học; kh=khoa học, kỹ thuật; vh=văn hóa, nghệ thuật; ct=chính trị, xã hội; khac=khác (từ chức năng, trừu tượng)')
POS_HELP = 'n=danh từ, v=động từ, adj=tính từ, adv=phó từ, pron=đại từ, num=số từ, prep=giới từ, conj=liên từ, intj=thán từ, art=mạo từ, phr=cụm từ, abbr=viết tắt'

PROMPT = """Bạn là biên tập viên từ điển Anh–Việt cho người Việt học tiếng Anh.
Với MỖI từ dưới đây, hãy trả về:
- "pos": từ loại chính, một trong: {pos_help}
- "topic": chủ đề, một trong: {topic_help}
- "en": MỘT câu ví dụ tiếng Anh tự nhiên, ngắn (6–16 từ), mức B1, theo giọng {accent}, dùng đúng nghĩa thông dụng nhất đã cho, PHẢI chứa từ đó (được chia dạng)
- "vi": bản dịch tiếng Việt tự nhiên, chính xác của câu
- "note": một ghi chú ngắn bằng tiếng Việt về cách dùng (giới từ/cấu trúc đi kèm, hoặc khác biệt Anh–Mỹ nếu có)

Danh sách từ (id | từ | nghĩa tiếng Việt):
{items}

Chỉ trả về JSON dạng {{"items":[{{"id":..., "pos":"...", "topic":"...", "en":"...", "vi":"...", "note":"..."}}, ...]}}, đủ {n} phần tử, cùng thứ tự."""


def load_rows():
    s = open(DATA, encoding='utf-8').read()
    s = s[s.index('window.ENVI_DATA=') + len('window.ENVI_DATA='):].rstrip().rstrip(';')
    rows = []
    for i, line in enumerate(json.loads(s).split('\n')):
        f = line.split('\t')
        if len(f) < 6:
            continue
        w, r, body = f[0], int(f[1] or 0), f[5]
        means = [l[1:] for l in body.split('¦') if l.startswith('-') and not l.startswith('-(Tech)') and not l.startswith('-(Econ)')][:3]
        rows.append({'i': i, 'w': w, 'r': r, 'm': '; '.join(means)})
    return rows


def done_ids():
    ids = set()
    if os.path.exists(OUT):
        for line in open(OUT, encoding='utf-8'):
            try:
                ids.add(json.loads(line)['i'])
            except Exception:
                pass
    return ids


def ask(url, model, prompt, timeout=600):
    body = json.dumps({'model': model, 'messages': [{'role': 'user', 'content': prompt}], 'stream': False,
                       'format': 'json', 'options': {'temperature': 0.4}}).encode()
    req = urllib.request.Request(url.rstrip('/') + '/api/chat', data=body, headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(json.loads(r.read())['message']['content'])


def stem(w):
    w = w.lower()
    return re.sub(r'(e|y|ies|es|s)$', '', w)[:max(3, len(w) - 2)]


def valid(x, row):
    return (isinstance(x, dict) and x.get('pos') in POS and x.get('topic') in TOPICS and x.get('en') and x.get('vi')
            and stem(row['w']) in str(x['en']).lower())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--model', default='qwen2.5:7b')
    ap.add_argument('--url', default='http://localhost:11434')
    ap.add_argument('--limit', type=int, default=0, help='số từ tối đa cho lần chạy này (0 = tất cả)')
    ap.add_argument('--batch', type=int, default=8)
    ap.add_argument('--accent', choices=['us', 'uk'], default='us')
    ap.add_argument('--include-rare', action='store_true', help='làm cả các từ không có trong danh sách tần suất')
    a = ap.parse_args()

    rows = load_rows()
    have = done_ids()
    todo = [r for r in rows if r['i'] not in have and r['m'] and (r['r'] or a.include_rare)
            and re.fullmatch(r"[A-Za-z][A-Za-z'\- ]*", r['w'])]
    todo.sort(key=lambda r: r['r'] or 10 ** 9)
    if a.limit:
        todo = todo[:a.limit]
    print(f'{len(have)} từ đã có ví dụ · lần này làm {len(todo)} từ bằng {a.model}')
    os.makedirs(OUT_DIR, exist_ok=True)
    accent = 'Anh-Anh (British English)' if a.accent == 'uk' else 'Anh-Mỹ (American English)'
    t0, n_ok = time.time(), 0
    with open(OUT, 'a', encoding='utf-8') as out:
        for b in range(0, len(todo), a.batch):
            batch = todo[b:b + a.batch]
            pending = batch
            for attempt in range(2):
                items = '\n'.join(f"{r['i']} | {r['w']} | {r['m']}" for r in pending)
                prompt = PROMPT.format(pos_help=POS_HELP, topic_help=TOPIC_HELP, accent=accent, items=items, n=len(pending))
                try:
                    res = ask(a.url, a.model, prompt).get('items', [])
                except (urllib.error.URLError, TimeoutError, ValueError, KeyError) as e:
                    print('  lỗi gọi Ollama:', e, file=sys.stderr)
                    time.sleep(3)
                    res = []
                by_id = {}
                for x in res if isinstance(res, list) else []:
                    try:
                        by_id[int(x.get('id'))] = x
                    except Exception:
                        pass
                retry = []
                for r in pending:
                    x = by_id.get(r['i'])
                    if x and valid(x, r):
                        out.write(json.dumps({'i': r['i'], 'w': r['w'], 'pos': x['pos'], 'topic': x['topic'], 'en': str(x['en']).strip(),
                                              'vi': str(x['vi']).strip(), 'note': str(x.get('note', '')).strip()}, ensure_ascii=False) + '\n')
                        n_ok += 1
                    else:
                        retry.append(r)
                out.flush()
                pending = retry
                if not pending:
                    break
            if (b // a.batch) % 10 == 0:
                dt = time.time() - t0
                print(f'  {b + len(batch)}/{len(todo)} · đạt {n_ok} · {dt / max(1, n_ok):.1f} giây/từ')
    print(f'Xong: {n_ok} từ mới. Chạy tiếp: python3 tools/export_examples.py')


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print('\nĐã dừng – chạy lại để làm tiếp.')
