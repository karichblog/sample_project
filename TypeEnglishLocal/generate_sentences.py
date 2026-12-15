#!/usr/bin/env python3
"""
Tạo câu mẫu tiếng Anh bằng Ollama chạy local, rồi ghi vào data/sentences.js.

Không dùng database. Trang index.html đọc trực tiếp window.SENTENCES.

Ví dụ:
  ollama pull llama3.1
  ollama serve
  python generate_sentences.py --dry-run --words words.txt --level B1 --count 20
  python generate_sentences.py --topic "Daily life" --level A2 --count 10
  python generate_sentences.py --words words.txt --level B1 --count 20 --model qwen2.5

Trên Windows có thể thay "python" bằng "py", trên macOS/Linux thường là "python3".
Chạy lệnh trong thư mục chứa file này (xem README.md).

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
    try:
        text = path.read_text(encoding="utf-8-sig")
    except OSError as exc:
        raise SystemExit(f"Không đọc được file dữ liệu {path}: {exc}") from exc
    match = re.search(r"window\.SENTENCES\s*=\s*(\[.*\])\s*;?\s*$", text, re.S)
    if not match:
        raise ValueError(f"Không đọc được mảng window.SENTENCES trong {path}")
    try:
        data = json.loads(match.group(1))
    except json.JSONDecodeError as exc:
        raise SystemExit(f"File {path} có JSON không hợp lệ: {exc}") from exc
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


VIETNAMESE_MARKS = re.compile(
    r"[àáâãèéêìíòóôõùúýăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]", re.I
)


def _first_text(raw: dict, keys: tuple[str, ...]) -> str:
    for key in keys:
        value = raw.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
        if isinstance(value, dict):
            nested = _first_text(value, ("text", "sentence", "content", "value"))
            if nested:
                return nested
    return ""


def normalize_row(raw) -> dict | None:
    """Đưa output lệch định dạng của model về dạng {en, vi, ...} quen thuộc."""
    if isinstance(raw, str):
        text = raw.strip().lstrip("-•0123456789. )")
        for sep in (" — ", " – ", " | ", " - ", ": "):
            if sep in text:
                left, right = text.split(sep, 1)
                if left.strip() and right.strip():
                    return {"en": left.strip(), "vi": right.strip()}
        return None
    if not isinstance(raw, dict):
        return None
    # Dạng lồng nhau: {"sentence": {"en": ..., "vi": ...}}
    for key in ("sentence", "item", "data", "result"):
        nested = raw.get(key)
        if isinstance(nested, dict) and (_first_text(nested, ("en", "english")) or _first_text(nested, ("vi", "vietnamese"))):
            merged = {**raw, **nested}
            merged.pop(key, None)
            raw = merged
            break
    en = _first_text(raw, ("en", "english", "eng", "sentence_en", "english_sentence", "text", "sentence"))
    vi = _first_text(raw, ("vi", "vietnamese", "vie", "sentence_vi", "vietnamese_sentence", "translation", "meaning", "translation_vi"))
    # Bỏ nhãn model hay tự thêm: "English: ...", "Tiếng Việt: ..."
    en = re.sub(r"^(english|en|tiếng anh)\s*:\s*", "", en, flags=re.I).strip(" \"“”")
    vi = re.sub(r"^(vietnamese|vi|tiếng việt|nghĩa)\s*:\s*", "", vi, flags=re.I).strip(" \"“”")
    # Model đảo ngược hai trường: en chứa tiếng Việt còn vi là tiếng Anh -> hoán đổi.
    if en and vi and VIETNAMESE_MARKS.search(en) and not VIETNAMESE_MARKS.search(vi) and re.search(r"[A-Za-z]{2,}", vi):
        en, vi = vi, en
    result = dict(raw)
    result["en"], result["vi"] = en, vi
    return result


def clean_sentence(raw, fallback_topic: str, fallback_level: str, source: str) -> dict | None:
    item, _reason = clean_sentence_with_reason(raw, fallback_topic, fallback_level, source)
    return item


def clean_sentence_with_reason(raw, fallback_topic: str, fallback_level: str, source: str):
    row = normalize_row(raw)
    if row is None:
        return None, "không phải object câu (model trả chuỗi/mảng lạ)"
    en, vi = row["en"], row["vi"]
    if not en and not vi:
        return None, "thiếu cả en và vi (sai tên trường)"
    if not en:
        return None, "thiếu trường en"
    if not vi:
        return None, "thiếu trường vi"
    if en.casefold() == vi.casefold():
        return None, "en và vi giống hệt nhau"
    if en.strip(".!? ") in {"...", "…"} or vi.strip(".!? ") in {"...", "…"}:
        return None, "model chép nguyên dấu ... trong ví dụ"
    if not re.search(r"[A-Za-z]{2,}", en):
        return None, "trường en không có từ tiếng Anh"
    if VIETNAMESE_MARKS.search(en):
        return None, "trường en chứa tiếng Việt"
    if len(re.findall(r"[A-Za-z']+", en)) < 3:
        return None, "câu tiếng Anh quá ngắn"
    if en[-1] not in ".!?":
        en += "."

    chunks = row.get("chunks") or row.get("phrases") or row.get("parts") or []
    clean_chunks: list[list[str]] = []
    if isinstance(chunks, list):
        for chunk in chunks:
            if isinstance(chunk, (list, tuple)) and len(chunk) >= 2:
                clean_chunks.append([str(chunk[0]).strip(), str(chunk[1]).strip()])
            elif isinstance(chunk, dict):
                clean_chunks.append([
                    _first_text(chunk, ("en", "english", "text")),
                    _first_text(chunk, ("vi", "vietnamese", "meaning", "translation")),
                ])
    clean_chunks = [c for c in clean_chunks if c[0] and c[1] and not VIETNAMESE_MARKS.search(c[0])]
    if not clean_chunks:
        clean_chunks = [[en.rstrip(".!?"), vi.rstrip(".")]]

    keywords = row.get("keywords") or row.get("vocabulary") or []
    if isinstance(keywords, str):
        keywords = re.split(r"[,;]", keywords)
    if not isinstance(keywords, list) or not keywords:
        stop = {"the", "a", "an", "is", "are", "to", "of", "in", "on", "and", "i", "you", "we", "she", "he"}
        keywords = [w for w in re.findall(r"[A-Za-z']+", en.lower()) if w not in stop][:6]

    focus = _first_text(row, ("focus", "focus_word", "key_word", "keyword")) or (str(keywords[0]) if keywords else "")
    return {
        "id": str(row.get("id") or "").strip(),
        "en": en,
        "vi": vi,
        "level": str(row.get("level") or fallback_level).strip().upper(),
        "topic": str(row.get("topic") or fallback_topic).strip(),
        "focus": focus,
        "focusVi": _first_text(row, ("focusVi", "focus_vi", "focus_meaning", "focusVietnamese")),
        "grammar": _first_text(row, ("grammar", "grammar_note", "note")) or "Quan sát trật tự chủ ngữ - động từ - bổ ngữ trong câu.",
        "chunks": clean_chunks,
        "keywords": [str(k).strip().lower() for k in keywords if str(k).strip()],
        "source": str(row.get("source") or source).strip(),
    }, ""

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
    candidate = Path(path)
    if not candidate.is_file() and not candidate.is_absolute():
        # Cho phép chạy script từ thư mục khác: tìm tiếp cạnh generate_sentences.py.
        beside_script = ROOT / path
        if beside_script.is_file():
            candidate = beside_script
    if not candidate.is_file():
        raise SystemExit(
            f"Không tìm thấy file từ vựng: {path}\n"
            "Hãy kiểm tra: (1) bạn đã cd vào thư mục type-english-local chưa, "
            "(2) file words.txt có nằm cạnh generate_sentences.py không.\n"
            "Bản đóng gói đã kèm sẵn words.txt mẫu — mỗi dòng một từ/cụm tiếng Anh, "
            "dòng bắt đầu bằng # là chú thích."
        )
    try:
        lines = candidate.read_text(encoding="utf-8-sig").splitlines()
    except OSError as exc:
        raise SystemExit(f"Không đọc được file từ vựng {candidate}: {exc}") from exc
    words = [line.strip() for line in lines if line.strip() and not line.strip().startswith("#")]
    if not words:
        raise SystemExit(f"File {candidate} chưa có từ nào (mỗi dòng một từ/cụm tiếng Anh).")
    return words[: max(limit * 3, limit)]


# Schema ép Ollama trả đúng cấu trúc (structured output). Model/Ollama cũ
# không hỗ trợ schema sẽ tự quay về format "json" thường.
SENTENCE_SCHEMA = {
    "type": "object",
    "properties": {
        "sentences": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "en": {"type": "string"},
                    "vi": {"type": "string"},
                    "level": {"type": "string"},
                    "topic": {"type": "string"},
                    "focus": {"type": "string"},
                    "focusVi": {"type": "string"},
                    "grammar": {"type": "string"},
                    "chunks": {"type": "array", "items": {"type": "array", "items": {"type": "string"}}},
                    "keywords": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["en", "vi", "focus", "focusVi", "grammar", "chunks", "keywords"],
            },
        }
    },
    "required": ["sentences"],
}


def _ollama_request(args, prompt: str, use_schema: bool) -> str:
    payload = {
        "model": args.model,
        "prompt": prompt,
        "stream": False,
        "format": SENTENCE_SCHEMA if use_schema else "json",
        "options": {"temperature": 0.4, "num_predict": 4096},
    }
    request = urllib.request.Request(
        args.ollama_url.rstrip("/") + "/api/generate",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=args.timeout) as response:
        result = json.loads(response.read().decode("utf-8"))
    return result.get("response", "")


def _extract_rows(text: str) -> list:
    """Lấy mảng câu từ JSON của model, kể cả khi bị bọc trong ```json ... ```."""
    cleaned = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.M).strip()
    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError:
        match = re.search(r"(\{.*\}|\[.*\])", cleaned, re.S)
        if not match:
            return []
        try:
            parsed = json.loads(match.group(1))
        except json.JSONDecodeError:
            return []
    if isinstance(parsed, list):
        return parsed
    if isinstance(parsed, dict):
        for key in ("sentences", "data", "items", "results", "examples"):
            if isinstance(parsed.get(key), list):
                return parsed[key]
        if parsed.get("en") or parsed.get("english"):
            return [parsed]
    return []


def _batch_prompt(args, count: int, words: list[str], correction: str) -> str:
    word_line = (
        f"Use each of these target words/phrases in at most one sentence: {', '.join(words)}.\n"
        if words else ""
    )
    return f"""You write original English learning sentences for Vietnamese learners.
Create exactly {count} NEW sentences. Topic: {args.topic}. CEFR level: {args.level}.
{word_line}{correction}
STRICT RULES:
- "en" MUST be a natural English sentence only (6-16 words). Never put Vietnamese in "en".
- "vi" MUST be the Vietnamese translation of "en".
- "focus" is one English word/phrase from the sentence; "focusVi" is its Vietnamese meaning.
- "grammar" is a short grammar note in Vietnamese.
- "chunks" splits the sentence into 2-4 [English part, Vietnamese part] pairs.
- "keywords" lists 3-6 important English words from the sentence.
- Do not copy the example below; write new sentences.

Example of ONE valid item (do not reuse it):
{{"en":"I usually drink tea before work.","vi":"Tôi thường uống trà trước giờ làm.","level":"{args.level}","topic":"{args.topic}","focus":"usually","focusVi":"thường","grammar":"usually đứng trước động từ chính.","chunks":[["I usually drink tea","Tôi thường uống trà"],["before work","trước giờ làm"]],"keywords":["usually","drink","tea","work"]}}

Return ONLY JSON in this shape: {{"sentences":[ ... {count} items ... ]}}"""


def generate_with_ollama(args):
    """Tạo câu theo lô nhỏ, tự thử lại khi model trả sai định dạng.

    Trả về (danh sách câu hợp lệ, danh sách lý do bỏ qua, các response thô).
    """
    all_words = read_words(args.words, args.count)
    cleaned: list[dict] = []
    reasons: list[str] = []
    raw_texts: list[str] = []
    seen_en: set[str] = set()
    use_schema = True
    batch_size = 5

    while len(cleaned) < args.count:
        want = min(batch_size, args.count - len(cleaned))
        offset = len(cleaned)
        batch_words = [all_words[(offset + i) % len(all_words)] for i in range(want)] if all_words else []
        correction = ""
        got_this_batch = 0
        for attempt in range(1, 4):
            prompt = _batch_prompt(args, want, batch_words, correction)
            try:
                text = _ollama_request(args, prompt, use_schema)
            except urllib.error.HTTPError as exc:
                detail = exc.read().decode("utf-8", "replace")[:300] if exc.fp else ""
                if use_schema and exc.code in (400, 422):
                    # Ollama/model cũ không nhận schema -> thử lại với JSON thường.
                    use_schema = False
                    continue
                raise SystemExit(
                    f"Ollama trả lỗi HTTP {exc.code}. Thường là chưa tải model '{args.model}'.\n"
                    f"Hãy chạy: ollama pull {args.model}\n"
                    f"Chi tiết: {detail or exc.reason}"
                ) from exc
            except urllib.error.URLError as exc:
                raise SystemExit(
                    "Không kết nối được Ollama local (thường là Ollama chưa chạy).\n"
                    "1) Mở một cửa sổ Terminal riêng và chạy: ollama serve\n"
                    "   (nếu báo cổng 11434 đã được dùng thì Ollama đã chạy sẵn, bỏ qua bước này)\n"
                    f"2) Tải model nếu chưa có: ollama pull {args.model}\n"
                    "3) Mở Terminal khác, cd vào thư mục type-english-local rồi chạy lại lệnh tạo câu.\n"
                    f"Chi tiết: {exc}"
                ) from exc
            raw_texts.append(text)
            rows = _extract_rows(text)
            batch_reasons: list[str] = []
            for row in rows:
                item, reason = clean_sentence_with_reason(row, args.topic, args.level, f"ollama-local:{args.model}")
                if item and item["en"].casefold() not in seen_en:
                    seen_en.add(item["en"].casefold())
                    cleaned.append(item)
                    got_this_batch += 1
                    if len(cleaned) >= args.count:
                        break
                elif reason:
                    batch_reasons.append(reason)
            if got_this_batch >= want or len(cleaned) >= args.count:
                break
            reasons.extend(batch_reasons)
            main_reason = max(set(batch_reasons), key=batch_reasons.count) if batch_reasons else "không trả câu nào"
            print(f"Lô câu chưa đạt ({main_reason}); đang thử lại lần {attempt + 1}/3...")
            correction = (
                f"IMPORTANT: your previous answer was rejected because: {main_reason}. "
                "Fix it: 'en' must be English only and 'vi' must be Vietnamese.\n"
            )
        if got_this_batch == 0:
            break  # 3 lần thử vẫn không có câu nào -> dừng, báo rõ ở main
    return cleaned, reasons, raw_texts

def import_public_json(source: str) -> list[dict]:
    """Đọc JSON công khai từ URL hoặc file local.

    Định dạng chấp nhận: một mảng, hoặc {"sentences": [...]}, mỗi phần tử có
    en/text/sentence và vi/translation/meaning. Chỉ dùng nguồn có giấy phép phù hợp.
    """
    try:
        if re.match(r"https?://", source):
            request = urllib.request.Request(source, headers={"User-Agent": "TypeEnglishLocal/1.0"})
            with urllib.request.urlopen(request, timeout=30) as response:
                parsed = json.loads(response.read().decode("utf-8-sig"))
        else:
            candidate = Path(source)
            if not candidate.is_file() and not candidate.is_absolute() and (ROOT / source).is_file():
                candidate = ROOT / source
            if not candidate.is_file():
                raise SystemExit(
                    f"Không tìm thấy file JSON: {source}\n"
                    "Hãy cd vào thư mục type-english-local và kiểm tra lại đường dẫn, "
                    "ví dụ: --import-json examples/sample-sentences.json"
                )
            parsed = json.loads(candidate.read_text(encoding="utf-8-sig"))
    except SystemExit:
        raise
    except urllib.error.HTTPError as exc:
        raise SystemExit(f"Không tải được JSON từ URL (HTTP {exc.code}). URL phải trỏ thẳng tới file JSON thật, không phải trang web thường.") from exc
    except (urllib.error.URLError, OSError) as exc:
        raise SystemExit(f"Không đọc được nguồn JSON '{source}': {exc}") from exc
    except json.JSONDecodeError as exc:
        raise SystemExit(f"Nguồn '{source}' không phải JSON hợp lệ: {exc}") from exc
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
    parser.add_argument("--dry-run", action="store_true",
                        help="Chỉ kiểm tra tham số/file đầu vào, không gọi Ollama và không ghi file")
    args = parser.parse_args()

    if args.count < 1 or args.count > 200:
        parser.error("--count nên nằm trong khoảng 1-200 cho mỗi lần chạy")

    output = Path(args.output)
    if not output.is_absolute() and not output.parent.exists():
        output = ROOT / args.output
    existing = load_existing(output)
    if args.dry_run:
        words = read_words(args.words, args.count)
        print("Kiểm tra khô (dry-run) thành công — chưa gọi Ollama, chưa ghi file.")
        print(f"Thư mục script: {ROOT}")
        print(f"File đầu ra sẽ ghi: {output} (hiện có {len(existing)} câu)")
        if args.import_json:
            rows = import_public_json(args.import_json)
            ok = sum(1 for r in rows if isinstance(r, dict) and clean_sentence(r, args.topic, args.level, args.import_json))
            print(f"Nguồn import: {args.import_json} — {len(rows)} mục, {ok} câu hợp lệ.")
        else:
            print(f"Sẽ gọi Ollama: {args.ollama_url} | model: {args.model} | chủ đề: {args.topic} | trình độ: {args.level} | số câu: {args.count}")
            if words:
                print(f"Từ vựng từ {args.words}: {', '.join(words)}")
        print("Bỏ --dry-run để chạy thật (cần Ollama đang chạy, trừ khi dùng --import-json).")
        return 0
    if args.import_json:
        rows = import_public_json(args.import_json)
        cleaned, reasons = [], []
        for row in rows:
            item, reason = clean_sentence_with_reason(row, args.topic, args.level, args.import_json)
            if item:
                cleaned.append(item)
            elif reason:
                reasons.append(reason)
        raw_texts = []
    else:
        cleaned, reasons, raw_texts = generate_with_ollama(args)

    if reasons:
        from collections import Counter
        summary = ", ".join(f"{reason}: {n}" for reason, n in Counter(reasons).most_common())
        print(f"Đã bỏ qua {len(reasons)} câu không hợp lệ ({summary}).")
    if raw_texts and (reasons or not cleaned):
        debug_path = ROOT / "ollama-last-response.json"
        try:
            debug_path.write_text(
                json.dumps({"model": args.model, "responses": raw_texts}, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            print(f"Đã lưu phản hồi thô của Ollama vào {debug_path.name} để kiểm tra khi cần.")
        except OSError:
            pass
    if not cleaned:
        raise SystemExit(
            "Không có câu hợp lệ nào để ghi. File dữ liệu cũ được giữ nguyên.\n"
            "Thường do model quá nhỏ/yếu nên không tuân thủ định dạng JSON. Hãy thử:\n"
            "  1) Giảm số câu mỗi lần: --count 5\n"
            "  2) Đổi model mạnh hơn, ví dụ: ollama pull qwen2.5 rồi thêm --model qwen2.5\n"
            "  3) Mở ollama-last-response.json để xem model thực tế đã trả gì."
        )
    merged = merge(existing, cleaned, args.replace)
    added = len(merged) - (0 if args.replace else len(existing))
    write_js(output, merged)
    print(f"Đã ghi {output}")
    print(f"Câu hợp lệ nhận được: {len(cleaned)} | Câu mới thêm: {added} | Tổng số câu: {len(merged)}")
    print("Mở index.html trong trình duyệt để học ngay (không bắt buộc chạy server).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
