"""Offline CLI for stage 1 of the independent RAG POC."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Sequence

from .chunking import ChunkingConfig
from .embedder import DEFAULT_MODEL_ID, EmbedderUnavailable, LocalBgeM3Embedder
from .snapshot import SnapshotError, load_snapshot_file
from .store import StoreError, build_index, describe_database


def default_data_dir() -> Path:
    configured = os.environ.get("YAYA_RAG_POC_HOME", "").strip()
    if configured:
        return Path(configured).expanduser()
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA", "").strip()
        if base:
            return Path(base) / "yaya-rag-poc"
        return Path.home() / "AppData" / "Local" / "yaya-rag-poc"
    base = os.environ.get("XDG_DATA_HOME", "").strip()
    return (Path(base) if base else Path.home() / ".local" / "share") / "yaya-rag-poc"


def default_db_path() -> Path:
    return default_data_dir() / "index.sqlite3"


def _json_print(payload: object) -> None:
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m rag_poc",
        description="Yaya Little Talks 独立本地 RAG POC（第一阶段：建库与状态）",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    build = subparsers.add_parser("build", help="从已确认使用权的快照构建一个完整索引 generation")
    build.add_argument("--db", type=Path, default=default_db_path(), help="POC SQLite 路径（默认位于本机用户数据目录）")
    build.add_argument("--snapshot", action="append", required=True, help="快照 JSON；可重复指定，本次列表就是完整语料")
    build.add_argument("--model", default=DEFAULT_MODEL_ID, help="本地开源 embedding 模型，默认 BAAI/bge-m3")
    build.add_argument("--device", default="auto", help="auto、cpu 或 cuda[:编号]，默认 auto")
    build.add_argument("--batch-size", type=int, default=16)
    build.add_argument(
        "--allow-model-download",
        action="store_true",
        help="仅首次：允许从 Hugging Face 下载模型并固定到本地缓存；运行时不自动联网",
    )
    build.add_argument("--max-chars", type=int, default=400)
    build.add_argument("--target-chars", type=int, default=300)
    build.add_argument("--overlap-chars", type=int, default=60)

    status = subparsers.add_parser("status", help="查看活动 generation、来源和计数（不加载模型）")
    status.add_argument("--db", type=Path, default=default_db_path(), help="POC SQLite 路径")
    return parser


def run(argv: Sequence[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    if args.command == "status":
        try:
            _json_print(describe_database(args.db))
            return 0
        except StoreError as error:
            print(f"错误：{error}", file=sys.stderr)
            return 2

    try:
        config = ChunkingConfig(
            max_chars=args.max_chars,
            target_chars=args.target_chars,
            overlap_chars=args.overlap_chars,
        )
        snapshots = [load_snapshot_file(path) for path in args.snapshot]
        embedder = LocalBgeM3Embedder(
            args.model,
            device=args.device,
            batch_size=args.batch_size,
            allow_download=args.allow_model_download,
        )
        result = build_index(args.db, snapshots, embedder, config)
        _json_print(result.to_dict())
        return 0
    except (SnapshotError, StoreError, EmbedderUnavailable, ValueError) as error:
        print(f"错误：{error}", file=sys.stderr)
        return 2


def main() -> int:
    # Windows redirected stdout/stderr otherwise default to the OEM code page,
    # which turns the Chinese help and error messages into mojibake in CI shells.
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            try:
                reconfigure(encoding="utf-8")
            except (ValueError, OSError):
                pass
    return run()


if __name__ == "__main__":
    raise SystemExit(main())
