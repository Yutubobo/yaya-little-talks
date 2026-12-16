"""离线生成引导句向量表；只在本地跑一次，产物 shared/guideVectors.json 提交进仓库。

用法（在仓库根目录）：
    DASHSCOPE_API_KEY=... python rag/build_vectors.py

词表以 shared/guideLibrary.mjs 为唯一来源，这里通过 node 导出，不另存一份副本。
运行时 shared/guideSearch.mjs 只在关键词未命中时用这张表做暴力余弦。
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parents[1]
GUIDE_LIBRARY_PATH = PROJECT_ROOT / "shared" / "guideLibrary.mjs"
OUTPUT_PATH = PROJECT_ROOT / "shared" / "guideVectors.json"

EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "text-embedding-v4").strip() or "text-embedding-v4"
DEFAULT_DIMENSION = 256
FALLBACK_DIMENSION = 128
MAX_FILE_BYTES = 300 * 1024
BATCH_SIZE = 10
REQUEST_TIMEOUT_SECONDS = 30

REGION_ENDPOINTS = {
    "cn-beijing": "https://dashscope.aliyuncs.com/api/v1/services/embeddings/text-embedding/text-embedding",
    "ap-southeast-1": "https://dashscope-intl.aliyuncs.com/api/v1/services/embeddings/text-embedding/text-embedding",
}


def load_library() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """用 node 把 shared 里的词表导出成 JSON，避免 Python 侧再维护一份。"""
    script = (
        f"import({json.dumps(GUIDE_LIBRARY_PATH.as_uri())}).then((module) => {{"
        " process.stdout.write(JSON.stringify({ courseObjects: module.COURSE_OBJECTS, library: module.GUIDE_LIBRARY }));"
        "});"
    )
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=str(PROJECT_ROOT),
        capture_output=True,
        check=False,
    )
    if result.returncode != 0:
        raise SystemExit(f"读取 shared/guideLibrary.mjs 失败：{result.stderr.decode('utf-8', errors='replace').strip()}")
    data = json.loads(result.stdout.decode("utf-8"))
    return data["courseObjects"], data["library"]


def entry_descriptor(entry: dict[str, Any], aliases_by_object: dict[str, list[str]]) -> str:
    """同一物品的条目共用一段描述，向量也相同，运行时按余弦命中物品后再按序取候选。"""
    words = [entry["object"], *aliases_by_object.get(entry["object"], [])]
    return " ".join(dict.fromkeys(word for word in words if word))


def embed_texts(texts: list[str], dimension: int, api_key: str, endpoint: str) -> list[list[float]]:
    vectors: list[list[float]] = []
    for start in range(0, len(texts), BATCH_SIZE):
        batch = texts[start : start + BATCH_SIZE]
        payload = json.dumps(
            {"model": EMBEDDING_MODEL, "input": {"texts": batch}, "parameters": {"dimension": dimension}}
        ).encode("utf-8")
        request = urllib.request.Request(
            endpoint,
            data=payload,
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
                body = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", errors="replace")[:300]
            raise SystemExit(f"百炼向量接口返回 HTTP {error.code}：{detail}") from error
        except urllib.error.URLError as error:
            raise SystemExit(f"无法连接百炼向量接口：{error.reason}") from error
        embeddings = body.get("output", {}).get("embeddings")
        if not isinstance(embeddings, list) or len(embeddings) != len(batch):
            raise SystemExit("百炼向量接口没有返回与请求数量一致的向量。")
        for item in embeddings:
            vector = item.get("embedding") if isinstance(item, dict) else None
            if not isinstance(vector, list) or len(vector) != dimension:
                raise SystemExit(f"百炼向量接口返回的向量维度不是 {dimension}。")
            vectors.append([float(value) for value in vector])
    return vectors


def build_rows(library: list[dict[str, Any]], aliases_by_object: dict[str, list[str]], dimension: int, api_key: str, endpoint: str) -> list[dict[str, Any]]:
    descriptors = [entry_descriptor(entry, aliases_by_object) for entry in library]
    unique = list(dict.fromkeys(descriptors))
    vectors = embed_texts(unique, dimension, api_key, endpoint)
    by_descriptor = dict(zip(unique, vectors))
    rows = []
    for entry, descriptor in zip(library, descriptors):
        rows.append({"id": entry["id"], "vector": [round(value, 3) for value in by_descriptor[descriptor]]})
    return rows


def serialize(rows: list[dict[str, Any]]) -> str:
    return json.dumps(rows, ensure_ascii=False, separators=(",", ":"))


def main() -> int:
    api_key = os.getenv("DASHSCOPE_API_KEY", "").strip()
    if not api_key:
        raise SystemExit("请先在环境变量 DASHSCOPE_API_KEY 里配置百炼 API Key。")
    region = os.getenv("DASHSCOPE_REGION", "cn-beijing").strip() or "cn-beijing"
    if region not in REGION_ENDPOINTS:
        raise SystemExit("DASHSCOPE_REGION 仅支持 cn-beijing 或 ap-southeast-1。")
    endpoint = REGION_ENDPOINTS[region]

    course_objects, library = load_library()
    if not library:
        raise SystemExit("shared/guideLibrary.mjs 没有导出任何引导句。")
    ids = [entry["id"] for entry in library]
    if len(set(ids)) != len(ids):
        raise SystemExit("引导句 id 有重复，无法生成向量表。")
    aliases_by_object = {item["key"]: list(item.get("aliases", [])) for item in course_objects}

    dimension = DEFAULT_DIMENSION
    rows = build_rows(library, aliases_by_object, dimension, api_key, endpoint)
    content = serialize(rows)
    if len(content.encode("utf-8")) > MAX_FILE_BYTES:
        print(f"{dimension} 维向量表超过 300KB，改用 {FALLBACK_DIMENSION} 维重新生成。")
        dimension = FALLBACK_DIMENSION
        rows = build_rows(library, aliases_by_object, dimension, api_key, endpoint)
        content = serialize(rows)
    size = len(content.encode("utf-8"))
    if size > MAX_FILE_BYTES:
        raise SystemExit(
            f"{dimension} 维向量表仍有 {size} 字节，超过 300KB。"
            "请按物品类别拆分成多个向量文件，并同步调整 shared/guideSearch.mjs 的加载方式。"
        )

    OUTPUT_PATH.write_text(content, encoding="utf-8")
    print(f"已写入 {OUTPUT_PATH.relative_to(PROJECT_ROOT)}：{len(rows)} 条，{dimension} 维，{size} 字节。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
