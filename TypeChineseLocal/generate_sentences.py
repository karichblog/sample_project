#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
TypeChinese Local — tạo câu mẫu tiếng Trung bằng Ollama chạy local.

Ví dụ (Windows, trong thư mục type-chinese-local):
    py generate_sentences.py --dry-run --words words.txt --level HSK3 --count 20
    py generate_sentences.py --words words.txt --level HSK3 --count 20
    py generate_sentences.py --words words.txt --level HSK2 --topic "Du lịch" --count 50 --model qwen2.5

Câu tạo xong được ghi thêm vào data/sentences.js (không dùng database),
trang index.html đọc trực tiếp file đó. Chạy lại nhiều lần sẽ cộng dồn,
câu trùng với kho cũ tự bị loại.
"""

import argparse
import json
import random
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
HAN_RE = re.compile(r"[一-鿿]")
PUNCT_RE = re.compile(r"[\s，。！？；：、,.!?;:'\"“”‘’（）()《》〈〉【】…—·\-]")

SCHEMA = {
    "type": "object",
    "properties": {
        "sentences": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "target": {"type": "string"},
                    "hans": {"type": "string"},
                    "hant": {"type": "string"},
                    "pinyin": {"type": "string"},
                    "vi": {"type": "string"},
                    "focusHans": {"type": "string"},
                    "focusHant": {"type": "string"},
                    "focusPinyin": {"type": "string"},
                    "focusVi": {"type": "string"},
                    "grammar": {"type": "string"},
                    "chunks": {
                        "type": "array",
                        "items": {"type": "array", "items": {"type": "string"}},
                    },
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "altHans": {"type": "string"},
                    "altHant": {"type": "string"},
                    "usage": {"type": "string"},
                },
                "required": ["target", "hans", "hant", "pinyin", "vi",
                             "focusHans", "focusHant", "grammar", "chunks"],
            },
        }
    },
    "required": ["sentences"],
}


def fail(message):
    print(f"Lỗi: {message}", file=sys.stderr)
    sys.exit(1)


def resolve_path(raw, default_name):
    """Tìm file theo đường dẫn người dùng đưa, nếu không thấy thì tìm cạnh script."""
    p = Path(raw) if raw else SCRIPT_DIR / default_name
    if p.exists():
        return p
    alt = SCRIPT_DIR / p.name
    if alt.exists():
        return alt
    return p


def read_words(path):
    if not path.exists():
        fail(f"không tìm thấy file từ vựng '{path}'. "
             f"Hãy chạy lệnh trong thư mục type-chinese-local hoặc kiểm tra lại --words.")
    words, seen = [], set()
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        word, _, hint = line.partition("|")
        word, hint = word.strip(), hint.strip()
        if word and word not in seen:
            seen.add(word)
            words.append((word, hint))
    if not words:
        fail(f"file '{path}' không có từ nào (mỗi dòng một từ, dòng # là ghi chú).")
    return words


def read_existing(path):
    if not path.exists():
        return []
    text = path.read_text(encoding="utf-8-sig")
    start, end = text.find("["), text.rfind("]")
    if start < 0 or end <= start:
        fail(f"file dữ liệu '{path}' không đúng định dạng mảng JSON, chưa ghi đè để tránh mất dữ liệu.")
    try:
        data = json.loads(text[start:end + 1])
    except json.JSONDecodeError as e:
        fail(f"file dữ liệu '{path}' lỗi JSON ({e}), chưa ghi đè để tránh mất dữ liệu.")
    return data if isinstance(data, list) else []


def save_sentences(path, sentences):
    path.parent.mkdir(parents=True, exist_ok=True)
    body = json.dumps(sentences, ensure_ascii=False, indent=2)
    path.write_text(
        "// Dữ liệu câu mẫu TypeChinese Local. File này được generate_sentences.py cập nhật.\n"
        "// Không dùng database: trang chủ đọc trực tiếp mảng window.SENTENCES.\n"
        f"window.SENTENCES = {body};\n",
        encoding="utf-8",
    )


def next_id(sentences):
    nums = []
    for s in sentences:
        m = re.match(r"c(\d+)$", str(s.get("id", "")))
        if m:
            nums.append(int(m.group(1)))
    return (max(nums) + 1) if nums else 1


def normalize(text):
    return PUNCT_RE.sub("", str(text or ""))


def build_prompt(targets, level, topic):
    lines = []
    for word, hint in targets:
        lines.append(f"- {word}" + (f" (nghĩa gợi ý: {hint})" if hint else ""))
    topic_line = f'Topic: "{topic}".' if topic else "Topics: everyday life, study, work, travel, food, health, technology."
    return f"""You create Chinese typing-practice sentences for Vietnamese learners.
Level: {level}. {topic_line}
Create exactly {len(targets)} sentences, one for each target word below, in the same order.
Each sentence MUST contain its own target word (in simplified or traditional form).

Target words:
{chr(10).join(lines)}

For each sentence return these fields:
- "target": the target word exactly as given
- "hans": the sentence in Simplified Chinese
- "hant": the same sentence in Traditional Chinese (convert every character correctly; use Taiwan vocabulary when it differs, e.g. 软件 -> 軟體, 公交车 -> 公車)
- "pinyin": pinyin with tone marks for the whole sentence
- "vi": natural Vietnamese translation
- "focusHans" / "focusHant": the key word or phrase of the sentence in each script
- "focusPinyin": pinyin of the focus word, "focusVi": its Vietnamese meaning
- "grammar": one or two sentences in Vietnamese explaining the grammar point
- "chunks": 2-4 chunks splitting the sentence, each chunk is [simplified, traditional, pinyin, vietnamese meaning]
- "keywords": 2-4 important simplified words from the sentence
- "altHans" / "altHant": a natural alternative way to say the same thing in each script
- "usage": one sentence in Vietnamese noting simplified vs traditional differences in this sentence (characters or vocabulary)

Example for target 学习:
{{"target":"学习","hans":"我每天学习中文。","hant":"我每天學習中文。","pinyin":"Wǒ měitiān xuéxí Zhōngwén.","vi":"Tôi học tiếng Trung mỗi ngày.","focusHans":"每天","focusHant":"每天","focusPinyin":"měitiān","focusVi":"mỗi ngày","grammar":"Trạng ngữ thời gian 每天 đặt trước động từ.","chunks":[["我每天","我每天","wǒ měitiān","tôi mỗi ngày"],["学习中文","學習中文","xuéxí Zhōngwén","học tiếng Trung"]],"keywords":["每天","学习","中文"],"altHans":"我天天学中文。","altHant":"我天天學中文。","usage":"學習 là phồn thể của 学习, các chữ còn lại hai hệ viết giống nhau."}}

Return ONLY a JSON object: {{"sentences": [ ... ]}} with no extra text."""


def call_ollama(host, model, prompt, use_schema=True):
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "stream": False,
        "options": {"temperature": 0.7},
    }
    if use_schema:
        payload["format"] = SCHEMA
    req = urllib.request.Request(
        host.rstrip("/") + "/api/chat",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=600) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "ignore") if e.fp else ""
        if e.code == 404:
            fail(f"Ollama chưa có model '{model}'. Hãy tải trước:  ollama pull {model}")
        if use_schema and e.code in (400, 422):
            return call_ollama(host, model, prompt, use_schema=False)
        fail(f"Ollama trả lỗi HTTP {e.code}: {body[:300]}")
    except urllib.error.URLError:
        fail("không kết nối được Ollama tại " + host + ".\n"
             "Hãy mở ứng dụng Ollama, hoặc chạy 'ollama serve' trong một cửa sổ Terminal riêng, "
             f"rồi tải model nếu chưa có:  ollama pull {model}")
    content = (data.get("message") or {}).get("content", "")
    return content


def parse_sentences(raw):
    raw = (raw or "").strip()
    raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw)
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        start, end = raw.find("{"), raw.rfind("}")
        if start < 0 or end <= start:
            return []
        try:
            data = json.loads(raw[start:end + 1])
        except json.JSONDecodeError:
            return []
    if isinstance(data, dict):
        items = data.get("sentences") or data.get("items") or []
    elif isinstance(data, list):
        items = data
    else:
        items = []
    return items if isinstance(items, list) else []


ALIASES = {
    "hans": ["hans", "zhHans", "simplified", "zh", "chinese"],
    "hant": ["hant", "zhHant", "traditional"],
    "pinyin": ["pinyin", "pinYin"],
    "vi": ["vi", "vietnamese", "translation"],
    "focusHans": ["focusHans", "focus"],
    "focusHant": ["focusHant"],
    "focusPinyin": ["focusPinyin"],
    "focusVi": ["focusVi"],
    "grammar": ["grammar", "explanation"],
    "altHans": ["altHans", "alternative"],
    "altHant": ["altHant"],
    "usage": ["usage", "note"],
    "target": ["target", "word"],
}


def pick(item, field):
    for key in ALIASES[field]:
        value = item.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def validate(item, targets_by_word, level, topic, existing_keys, model):
    """Trả về (dict câu chuẩn, None) hoặc (None, lý do loại)."""
    if not isinstance(item, dict):
        return None, "không phải object"
    hans, hant = pick(item, "hans"), pick(item, "hant")
    vi, pinyin = pick(item, "vi"), pick(item, "pinyin")
    target = pick(item, "target")
    if not hans or not HAN_RE.search(hans):
        return None, "trường hans thiếu chữ Hán"
    if not hant or not HAN_RE.search(hant):
        hant = hans  # model quên phồn thể: tạm dùng giản thể, người học vẫn luyện được
    if not vi or HAN_RE.search(vi):
        return None, "trường vi thiếu tiếng Việt hoặc chứa chữ Hán"
    if not pinyin or not re.search(r"[a-zA-Z]", pinyin):
        return None, "thiếu pinyin"
    # Từ mục tiêu phải xuất hiện trong câu (giản hoặc phồn)
    matched = None
    for word in targets_by_word:
        if word in hans or word in hant or (target and word == target and (word in hans or word in hant)):
            matched = word
            break
    if matched is None:
        return None, "câu không chứa từ mục tiêu được giao"
    key = normalize(hans)
    if key in existing_keys:
        return None, "trùng câu đã có trong kho"
    chunks = []
    for c in item.get("chunks") or []:
        if isinstance(c, (list, tuple)) and len(c) >= 2 and all(isinstance(x, str) and x.strip() for x in c[:2]):
            chunks.append([str(c[0]).strip(), str(c[1]).strip(),
                           str(c[2]).strip() if len(c) > 2 else "",
                           str(c[3]).strip() if len(c) > 3 else ""])
    if len(chunks) < 2:
        chunks = [[hans, hant, pinyin, vi]]
    keywords = [k.strip() for k in (item.get("keywords") or [])
                if isinstance(k, str) and k.strip() and k.strip() in hans]
    if not keywords:
        keywords = [c[0] for c in chunks if c[0] in hans][:4] or [matched]
    focus_hans = pick(item, "focusHans") or matched
    sentence = {
        "hans": hans,
        "hant": hant,
        "pinyin": pinyin,
        "vi": vi,
        "level": level,
        "topic": topic or "Đời sống",
        "focusHans": focus_hans,
        "focusHant": pick(item, "focusHant") or focus_hans,
        "focusPinyin": pick(item, "focusPinyin"),
        "focusVi": pick(item, "focusVi"),
        "grammar": pick(item, "grammar"),
        "chunks": chunks,
        "keywords": keywords,
        "altHans": pick(item, "altHans"),
        "altHant": pick(item, "altHant"),
        "usage": pick(item, "usage"),
        "source": f"ollama:{model}",
        "_target": matched,
    }
    return sentence, None


def main():
    ap = argparse.ArgumentParser(description="Tạo câu mẫu tiếng Trung bằng Ollama local cho TypeChinese Local.")
    ap.add_argument("--words", default="words.txt", help="file từ vựng, mỗi dòng một từ (mặc định words.txt)")
    ap.add_argument("--level", default="HSK3", help="cấp độ gán cho câu mới, ví dụ HSK1..HSK6 (mặc định HSK3)")
    ap.add_argument("--topic", default="", help="chủ đề gán cho câu mới, ví dụ \"Du lịch\"")
    ap.add_argument("--count", type=int, default=20, help="số câu muốn tạo (mặc định 20)")
    ap.add_argument("--model", default="qwen2.5", help="model Ollama (mặc định qwen2.5, hợp tiếng Trung)")
    ap.add_argument("--host", default="http://127.0.0.1:11434", help="địa chỉ Ollama (mặc định http://127.0.0.1:11434)")
    ap.add_argument("--data", default="data/sentences.js", help="file dữ liệu câu (mặc định data/sentences.js)")
    ap.add_argument("--batch-size", type=int, default=5, help="số câu mỗi lô gọi model (mặc định 5)")
    ap.add_argument("--dry-run", action="store_true", help="chỉ kiểm tra file/tham số, không gọi Ollama, không ghi dữ liệu")
    args = ap.parse_args()

    if args.count < 1:
        fail("--count phải từ 1 trở lên.")
    words_path = resolve_path(args.words, "words.txt")
    data_path = resolve_path(args.data, "data/sentences.js")
    if not data_path.exists():
        data_path = SCRIPT_DIR / "data" / "sentences.js"
    words = read_words(words_path)
    existing = read_existing(data_path)

    print(f"File từ vựng: {words_path} ({len(words)} từ)")
    print(f"Kho câu hiện tại: {data_path} ({len(existing)} câu)")
    print(f"Kế hoạch: tạo {args.count} câu {args.level}"
          + (f", chủ đề '{args.topic}'" if args.topic else "")
          + f", model {args.model}, lô {args.batch_size} câu.")
    if args.dry_run:
        sample = [w for w, _ in words[:8]]
        print("Dry-run OK — không gọi Ollama, không ghi dữ liệu.")
        print("Một vài từ đầu file:", "、".join(sample))
        print("Chạy thật bằng cách bỏ --dry-run.")
        return

    rng = random.Random()
    pool = words[:]
    rng.shuffle(pool)
    existing_keys = {normalize(s.get("hans", "")) for s in existing}
    nid = next_id(existing)
    created, skipped_reasons = 0, {}
    empty_batches = 0
    pool_index = 0

    try:
        while created < args.count:
            need = min(args.batch_size, args.count - created)
            targets = []
            while len(targets) < need:
                if pool_index >= len(pool):
                    rng.shuffle(pool)
                    pool_index = 0
                targets.append(pool[pool_index])
                pool_index += 1
            remaining = list(targets)
            batch_created = 0
            for attempt in range(1, 4):
                if not remaining:
                    break
                prompt = build_prompt(remaining, args.level, args.topic)
                raw = call_ollama(args.host, args.model, prompt)
                items = parse_sentences(raw)
                got_targets = set()
                for item in items:
                    sentence, reason = validate(
                        item, {w: h for w, h in remaining},
                        args.level, args.topic, existing_keys, args.model)
                    if sentence is None:
                        skipped_reasons[reason] = skipped_reasons.get(reason, 0) + 1
                        continue
                    got_targets.add(sentence.pop("_target"))
                    sentence = {"id": f"c{nid:03d}", **sentence}
                    nid += 1
                    existing.append(sentence)
                    existing_keys.add(normalize(sentence["hans"]))
                    created += 1
                    batch_created += 1
                    if created >= args.count:
                        break
                remaining = [t for t in remaining if t[0] not in got_targets]
                if remaining and attempt < 3:
                    print(f"  Lô chưa đủ ({len(remaining)} từ chưa có câu hợp lệ); đang thử lại lần {attempt + 1}/3…")
                    (SCRIPT_DIR / "ollama-last-response.json").write_text(raw or "", encoding="utf-8")
            if batch_created:
                empty_batches = 0
                save_sentences(data_path, existing)  # ghi ngay sau mỗi lô, Ctrl+C không mất câu đã tạo
                print(f"Đã tạo {created}/{args.count} câu (kho hiện có {len(existing)} câu).")
            else:
                empty_batches += 1
                print(f"Lô này không có câu hợp lệ nào ({empty_batches}/3 lô trống liên tiếp).")
                if empty_batches >= 3:
                    print("Dừng lại: model liên tục trả câu không hợp lệ. "
                          "Xem phản hồi thô ở ollama-last-response.json, thử model khác (ví dụ qwen2.5:14b) rồi chạy lại.")
                    break
    except KeyboardInterrupt:
        print("\nĐã dừng theo yêu cầu. Các câu tạo xong ở các lô trước đã được lưu.")
    finally:
        if created:
            save_sentences(data_path, existing)

    if skipped_reasons:
        print("Câu bị loại theo lý do:", ", ".join(f"{k}: {v}" for k, v in skipped_reasons.items()))
    if created:
        print(f"Hoàn tất: thêm {created} câu mới vào {data_path} (tổng {len(existing)} câu). "
              "Mở lại index.html để luyện ngay.")
    else:
        print("Chưa tạo được câu hợp lệ nào; file dữ liệu cũ được giữ nguyên.")


if __name__ == "__main__":
    main()
