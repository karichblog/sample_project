#!/usr/bin/env python3
"""檢查套件是否完整、可離線執行；有 Node.js 時一併執行精度測試。"""
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FILES = ["index.html", "styles.css", "core.js", "view3d.js", "app.js", "README.md", "tools/test_core.js",
         "samples/A603213K113-mau.dxf", "samples/A603213K113-mau.NC"]
errors = [f"缺少檔案：{f}" for f in FILES if not (ROOT / f).is_file()]
if not errors:
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    for ref in re.findall(r'(?:href|src)="([^"#]+)"', html):
        if "://" in ref or not (ROOT / ref).is_file():
            errors.append(f"index.html 參照無效：{ref}")
    ids = set(re.findall(r'id="([^"]+)"', html))
    used = set(re.findall(r'\$\("([^"]+)"\)', (ROOT / "app.js").read_text(encoding="utf-8")))
    errors += [f"app.js 使用不存在的元件：{i}" for i in sorted(used - ids)]
    node = shutil.which("node")
    if node:
        r = subprocess.run([node, str(ROOT / "tools/test_core.js")], capture_output=True, text=True, encoding="utf-8")
        print(r.stdout.strip())
        if r.returncode:
            errors.append("精度測試未全部通過")
    else:
        print("未安裝 Node.js，略過精度測試。")
print("\n".join(errors) if errors else "OK - 套件完整")
sys.exit(bool(errors))
