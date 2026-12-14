#!/usr/bin/env python3
"""
Tạo câu mẫu tiếng Anh bằng Ollama chạy local, rồi ghi vào data/sentences.js.

Không dùng database. Trang index.html đọc trực tiếp window.SENTENCES.

Ví dụ:
  ollama pull llama3.1
  ollama serve
  python generate_sentences.py --topic "Daily life" --level A2 --count 10
  python generate_sentences.py --words words.txt --level B1 --count 20 --model qwen2.5
  python generate_sentences.py --import-json https://example.org/public-sentences.json

Lưu ý bản quyền: chỉ import dữ liệu công khai mà giấy phép cho phép dùng lại,
và giữ trường "source" để ghi nguồn. Câu do Ollama tạo phải là câu gốc,
không sao chép câu từ sách/trang web có bản quyền.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DEFAULT_OUTPUT = ROOT / "data" / "sentences.js"


def load_existing(path: Path) -> list[dict]:
    if not path.exists():
        return []
    text = path.read_text(encoding="utf-8")
    match = re.search(r"window\.SENTENCES\s*=\s*(\[.*\])\s*;?\s*$", text, re.S)
    if not match:
        raise ValueError(f"Không đọc được mảng window.SENTENCES trong {path}")
    data = json.loads(match.group(1))
    if not isinstance(data, list):
        raise ValueError("window.SENTENCES phải là một mảng JSON")
    return data


def write_js(path: Path, sentences: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    body = json.dumps(sentences, ensure_ascii=False, indent=2)
    path.write_text(
        "// Dữ liệu câu mẫu. File này được generate_sentences.py cập nhật.\n"
        "// Không dùng database: trang chủ đọc trực tiếp mảng window.SENTENCES.\n"
        f"window.SENTENCES = {body};\n",
        encoding="utf-8",
    )


def clean_sentence(raw: dict, fallback_topic: str, fallback_level: str, source: str) -> dict | None:
    en = str(raw.get("en") or raw.get("text") or raw.get("sentence") or "").strip()
    vi = str(raw.get("vi") or raw.get("translation") or raw.get("meaning") or "").strip()
    if not en or not vi:
        return None
    if en[-1] not in ".!?":
        en += "."

    chunks = raw.get("chunks") or []
    clean_chunks: list[list[str]] = []
    if isinstance(chunks, list):
        for chunk in chunks:
            if isinstance(chunk, (list, tuple)) and len(chunk) >= 2:
                clean_chunks.append([str(chunk[0]).strip(), str(chunk[1]).strip()])
            elif isinstance(chunk, dict):
                clean_chunks.append([
                    str(chunk.get("en", "")).strip(),
                    str(chunk.get("vi", "")).strip(),
                ])
    clean_chunks = [c for c in clean_chunks if c[0] and c[1]]
    if not clean_chunks:
        clean_chunks = [[en.rstrip(".!?"), vi.rstrip(".")]]

    keywords = raw.get("keywords") or []
    if not isinstance(keywords, list) or not keywords:
        stop = {"the", "a", "an", "is", "are", "to", "of", "in", "on", "and", "i", "you", "we", "she", "he"}
        keywords = [w for w in re.findall(r"[A-Za-z']+", en.lower()) if w not in stop][:6]

    return {
        "id": str(raw.get("id") or "").strip(),
        "en": en,
        "vi": vi,
        "level": str(raw.get("level") or fallback_level).strip().upper(),
        "topic": str(raw.get("topic") or fallback_topic).strip(),
        "focus": str(raw.get("focus") or (keywords[0] if keywords else "")).strip(),
        "focusVi": str(raw.get("focusVi") or raw.get("focus_vi") or "").strip(),
        "grammar": str(raw.get("grammar") or "Quan sát trật tự chủ ngữ - động từ - bổ ngữ trong câu.").strip(),
        "chunks": clean_chunks,
        "keywords": [str(k).strip().lower() for k in keywords if str(k).strip()],
        "source": str(raw.get("source") or source).strip(),
    }


def merge(existing: list[dict], incoming: list[dict], replace: bool) -> list[dict]:
    base = [] if replace else list(existing)
    seen = {re.sub(r"\W+", " ", s.get("en", "").lower()).strip() for s in base}
    next_number = 1
    used_ids = {s.get("id") for s in base}

    for item in incoming:
        key = re.sub(r"\W+", " ", item["en"].lower()).strip()
        if not key or key in seen:
            continue
        if not item.get("id") or item["id"] in used_ids:
            while f"s{next_number:03d}" in used_ids:
                next_number += 1
            item["id"] = f"s{next_number:03d}"
        used_ids.add(item["id"])
        seen.add(key)
        base.append(item)
    return base


def read_words(path: str | None, limit: int) -> list[str]:
    if not path:
        return []
    lines = Path(path).read_text(encoding="utf-8").splitlines()
    words = [line.strip() for line in lines if line.strip() and not line.strip().startswith("#")]
    return words[: max(limit * 3, limit)]


def ask_ollama(args: argparse.Namespace) -> list[dict]:
    words = read_words(args.words, args.count)
    word_instruction = (
        f"Ưu tiên dùng tự nhiên các từ/cụm sau, mỗi câu tối đa một từ mục tiêu: {', '.join(words)}. "
        if words else ""
    )
    prompt = f"""
Bạn là biên tập viên học liệu tiếng Anh cho người Việt.
Hãy tạo đúng {args.count} câu tiếng Anh GỐC, tự nhiên, không sao chép từ nguồn có bản quyền.
Chủ đề: {args.topic}. Trình độ CEFR: {args.level}. {word_instruction}
Mỗi câu dài 6-16 từ, có bản dịch tiếng Việt tự nhiên, một điểm ngữ pháp ngắn,
2-4 chunks (mảnh câu) theo tiến trình từ/cụm -> câu hoàn chỉnh, và 3-6 keywords.
Ghi chú trong focusVi nếu từ trọng tâm khác nhau giữa tiếng Anh Mỹ (US) và Anh (UK).

Chỉ trả về JSON hợp lệ theo đúng cấu trúc:
{{"sentences":[
  {{"en":"...","vi":"...","level":"{args.level}","topic":"{args.topic}",
    "focus":"...","focusVi":"...","grammar":"...",
    "chunks":[["...","..."],["...","..."]],
    "keywords":["...","..."]}}
]}}
""".strip()

    payload = {
        "model": args.model,
        "prompt": prompt,
        "stream": False,
        "format": "json",
        "options": {"temperature": 0.7},
    }
    request = urllib.request.Request(
        args.ollama_url.rstrip("/") + "/api/generate",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=args.timeout) as response:
            result = json.loads(response.read().decode("utf-8"))
    except urllib.error.URLError as exc:
        raise SystemExit(
            "Không kết nối được Ollama local.\n"
            "Hãy chạy: ollama serve\n"
            f"Rồi tải model nếu chưa có: ollama pull {args.model}\n"
            f"Chi tiết: {exc}"
        ) from exc

    text = result.get("response", "")
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as exc:
        raise SystemExit(f"Ollama không trả JSON hợp lệ. Nội dung đầu: {text[:500]}") from exc

    rows = parsed.get("sentences", parsed) if isinstance(parsed, dict) else parsed
    if not isinstance(rows, list):
        raise SystemExit("JSON của Ollama thiếu mảng sentences.")
    return rows


def import_public_json(source: str) -> list[dict]:
    """Đọc JSON công khai từ URL hoặc file local.

    Định dạng chấp nhận: một mảng, hoặc {"sentences": [...]}, mỗi phần tử có
    en/text/sentence và vi/translation/meaning. Chỉ dùng nguồn có giấy phép phù hợp.
    """
    if re.match(r"https?://", source):
        request = urllib.request.Request(source, headers={"User-Agent": "TypeEnglishLocal/1.0"})
        with urllib.request.urlopen(request, timeout=30) as response:
            parsed = json.loads(response.read().decode("utf-8"))
    else:
        parsed = json.loads(Path(source).read_text(encoding="utf-8"))
    rows = parsed.get("sentences", parsed) if isinstance(parsed, dict) else parsed
    if not isinstance(rows, list):
        raise SystemExit("File/URL JSON phải chứa một mảng câu hoặc khóa sentences.")
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description="Tạo câu mẫu bằng Ollama local và ghi data/sentences.js")
    parser.add_argument("--topic", default="Daily life", help="Chủ đề câu mẫu")
    parser.add_argument("--level", default="A2", choices=["A1", "A2", "B1", "B2", "C1"], help="Trình độ CEFR")
    parser.add_argument("--count", type=int, default=10, help="Số câu muốn tạo")
    parser.add_argument("--model", default="llama3.1", help="Tên model Ollama local")
    parser.add_argument("--ollama-url", default="http://localhost:11434", help="Địa chỉ Ollama local")
    parser.add_argument("--words", help="File .txt mỗi dòng một từ/cụm để ưu tiên đưa vào câu")
    parser.add_argument("--import-json", help="URL/file JSON công khai thay vì gọi Ollama")
    parser.add_argument("--output", default=str(DEFAULT_OUTPUT), help="File .js đầu ra")
    parser.add_argument("--replace", action="store_true", help="Thay toàn bộ dữ liệu cũ thay vì nối thêm")
    parser.add_argument("--timeout", type=int, default=180, help="Thời gian chờ Ollama (giây)")
    args = parser.parse_args()

    if args.count < 1 or args.count > 200:
        parser.error("--count nên nằm trong khoảng 1-200 cho mỗi lần chạy")

    output = Path(args.output)
    existing = load_existing(output)
    if args.import_json:
        rows = import_public_json(args.import_json)
        source = args.import_json
    else:
        rows = ask_ollama(args)
        source = f"ollama-local:{args.model}"

    cleaned = []
    for row in rows:
        if isinstance(row, dict):
            item = clean_sentence(row, args.topic, args.level, source)
            if item:
                cleaned.append(item)

    merged = merge(existing, cleaned, args.replace)
    added = len(merged) - (0 if args.replace else len(existing))
    write_js(output, merged)
    print(f"Đã ghi {output}")
    print(f"Câu hợp lệ nhận được: {len(cleaned)} | Câu mới thêm: {added} | Tổng số câu: {len(merged)}")
    print("Mở index.html hoặc chạy: python -m http.server 8000")
    return 0


if __name__ == "__main__":
    sys.exit(main())
