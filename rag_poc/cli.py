"""Local CLI for the independent Yaya RAG POC."""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
import time
from pathlib import Path
from typing import Any, Sequence

from .chunking import ChunkingConfig
from .embed_worker import EmbeddingClientUnavailable, EmbeddingWorkerClient
from .embedder import DEFAULT_MODEL_ID, EmbedderUnavailable, LocalBgeM3Embedder
from .evaluation import evaluate_index, load_evaluation_file
from .maintenance import cleanup_old_generations, delete_source, wipe_poc_data
from .search import (
    DEFAULT_LEXICAL_LIMIT,
    DEFAULT_MAX_PER_SOURCE,
    DEFAULT_MIN_LEXICAL_MATCHES,
    DEFAULT_MIN_VECTOR_SIMILARITY,
    DEFAULT_TOTAL_TIMEOUT_MS,
    DEFAULT_VECTOR_LIMIT,
    DEFAULT_VECTOR_TIMEOUT_MS,
    SearchOptions,
    search_index,
)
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


def _add_db_argument(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--db",
        type=Path,
        default=default_db_path(),
        help="POC SQLite 路径（默认位于本机用户数据目录）",
    )


def _add_search_arguments(parser: argparse.ArgumentParser, *, include_query: bool) -> None:
    if include_query:
        parser.add_argument("--query", required=True, help="家长主动输入的问题；不接收儿童原始音频/转写")
    parser.add_argument("--mode", choices=("hybrid", "lexical", "vector"), default="hybrid")
    parser.add_argument("--top-k", type=int, default=5)
    parser.add_argument("--source-id", action="append", default=[], help="只在该来源中查找；可重复")
    parser.add_argument("--language", choices=("zh", "en", "mixed", "unknown"))
    parser.add_argument("--age-months", type=int)
    parser.add_argument("--total-timeout-ms", type=int, default=DEFAULT_TOTAL_TIMEOUT_MS)
    parser.add_argument("--vector-timeout-ms", type=int, default=DEFAULT_VECTOR_TIMEOUT_MS)
    parser.add_argument("--lexical-limit", type=int, default=DEFAULT_LEXICAL_LIMIT)
    parser.add_argument("--vector-limit", type=int, default=DEFAULT_VECTOR_LIMIT)
    parser.add_argument("--min-vector-similarity", type=float, default=DEFAULT_MIN_VECTOR_SIMILARITY)
    parser.add_argument("--min-lexical-matches", type=int, default=DEFAULT_MIN_LEXICAL_MATCHES)
    parser.add_argument("--max-per-source", type=int, default=DEFAULT_MAX_PER_SOURCE)
    parser.add_argument("--model", default=DEFAULT_MODEL_ID, help="必须与数据库绑定的本地 embedding 一致")
    parser.add_argument("--device", default="auto", help="auto、cpu 或 cuda[:编号]，默认 auto")
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--startup-timeout-ms", type=int, default=120_000, help="embedding worker 冷启动预算，不计入单次查询预算")


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m rag_poc",
        description="Yaya Little Talks 独立本地 RAG POC（建库、混合检索、删除、评测）",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    build = subparsers.add_parser("build", help="从已确认使用权的快照构建一个完整索引 generation")
    _add_db_argument(build)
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
    _add_db_argument(status)

    search = subparsers.add_parser("search", help="混合检索活动 generation 并返回可回查引用")
    _add_db_argument(search)
    _add_search_arguments(search, include_query=True)

    ask = subparsers.add_parser("ask", help="保持模型预热，逐行输入问题看检索与引用（/exit 退出）")
    _add_db_argument(ask)
    _add_search_arguments(ask, include_query=False)

    evaluate = subparsers.add_parser("eval", help="运行冻结评测集并比较 BM25 / 向量 / 混合检索")
    _add_db_argument(evaluate)
    evaluate.add_argument("--eval-file", type=Path, required=True, help="评测 JSON（含来源、问题、真值片段与 dev/test 标注）")
    evaluate.add_argument("--output", type=Path, help="可选：把完整报告写到本机 JSON 文件")
    evaluate.add_argument("--model", default=DEFAULT_MODEL_ID, help="必须与数据库绑定的本地 embedding 一致")
    evaluate.add_argument("--device", default="auto", help="auto、cpu 或 cuda[:编号]，默认 auto")
    evaluate.add_argument("--batch-size", type=int, default=16)
    evaluate.add_argument("--startup-timeout-ms", type=int, default=120_000, help="embedding worker 冷启动预算，不计入单次查询预算")
    evaluate.add_argument("--total-timeout-ms", type=int, default=DEFAULT_TOTAL_TIMEOUT_MS)
    evaluate.add_argument("--vector-timeout-ms", type=int, default=DEFAULT_VECTOR_TIMEOUT_MS)
    evaluate.add_argument("--min-vector-similarity", type=float, default=DEFAULT_MIN_VECTOR_SIMILARITY)
    evaluate.add_argument("--min-lexical-matches", type=int, default=DEFAULT_MIN_LEXICAL_MATCHES)
    evaluate.add_argument("--max-per-source", type=int, default=DEFAULT_MAX_PER_SOURCE)

    delete = subparsers.add_parser("delete", help="按来源删除快照正文、chunks、FTS 和向量（所有 generation）")
    _add_db_argument(delete)
    delete.add_argument("--source-id", required=True)
    delete.add_argument("--snapshot-file", type=Path, help="可选：同时删除校验通过的本地快照 JSON")

    cleanup = subparsers.add_parser("cleanup", help="清理 superseded generation 和不再引用的来源")
    _add_db_argument(cleanup)

    wipe = subparsers.add_parser("wipe", help="删除整个 POC 数据库及 WAL/SHM；可显式清理快照目录")
    _add_db_argument(wipe)
    wipe.add_argument(
        "--snapshots-dir",
        type=Path,
        help="可选：只删除该目录内能被识别为 POC v1 快照的顶层 .json 文件",
    )
    return parser


def _search_options_from_args(args: argparse.Namespace) -> SearchOptions:
    return SearchOptions(
        mode=args.mode,
        top_k=args.top_k,
        lexical_limit=args.lexical_limit,
        vector_limit=args.vector_limit,
        total_timeout_ms=args.total_timeout_ms,
        vector_timeout_ms=args.vector_timeout_ms,
        min_vector_similarity=args.min_vector_similarity,
        min_lexical_matches=args.min_lexical_matches,
        max_per_source=args.max_per_source,
        source_ids=tuple(args.source_id),
        language=args.language,
        age_months=args.age_months,
    )


def _start_embedding_worker(
    args: argparse.Namespace,
) -> tuple[EmbeddingWorkerClient | None, dict[str, Any], str | None]:
    startup_started = time.perf_counter()
    try:
        client = EmbeddingWorkerClient(
            model_id=args.model,
            device=args.device,
            batch_size=args.batch_size,
            startup_timeout_ms=args.startup_timeout_ms,
        )
    except (EmbeddingClientUnavailable, ValueError) as error:
        return (
            None,
            {
                "started": False,
                "startup_ms": round((time.perf_counter() - startup_started) * 1000.0, 1),
                "error": str(error),
            },
            "embedding_unavailable",
        )
    return (
        client,
        {
            "started": True,
            "startup_ms": round((time.perf_counter() - startup_started) * 1000.0, 1),
            "model_id": client.info.model_id,
            "revision": client.info.revision,
            "dimension": client.info.dimension,
            "device": client.info.device,
        },
        None,
    )


def _cmd_build(args: argparse.Namespace) -> int:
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


def _cmd_status(args: argparse.Namespace) -> int:
    _json_print(describe_database(args.db))
    return 0


def _cmd_search(args: argparse.Namespace) -> int:
    options = _search_options_from_args(args)
    query = " ".join(args.query.split())
    if not query or len(query) > 300 or any(ord(char) < 32 or ord(char) == 127 for char in query):
        raise ValueError("query 不能为空、不能超过 300 字符且不能含控制字符。")

    client: EmbeddingWorkerClient | None = None
    runtime_info: dict[str, Any] | None = None
    unavailable_reason: str | None = None
    if options.mode != "lexical":
        client, runtime_info, unavailable_reason = _start_embedding_worker(args)
    try:
        outcome = search_index(
            args.db,
            args.query,
            options=options,
            embedder=client,
            embedder_unavailable_reason=unavailable_reason,
        )
    finally:
        if client is not None:
            client.close()
    if runtime_info is not None:
        outcome["embedding_runtime"] = runtime_info
    _json_print(outcome)
    return 0


def _print_ask_outcome(outcome: dict[str, Any]) -> None:
    flags = []
    if outcome["degraded"]:
        flags.append("降级：" + ", ".join(outcome["degradation_reasons"]))
    print(
        f"\n[{outcome['status']}] "
        f"{outcome['timing_ms']['total_ms']} ms"
        + (f" · {' · '.join(flags)}" if flags else "")
    )
    results = outcome["results"]
    if not results:
        if outcome["status"] == "no_evidence":
            print("资料里没有找到明确依据。")
        elif outcome["status"] == "unavailable":
            print("检索暂不可用。")
        return
    for result in results:
        print(f"{result['rank']}. {result['citation']['label']}  [引用已回查]")
        for line in result["quote"].splitlines():
            print(f"   {line}")
        details = []
        if result["bm25_score"] is not None:
            details.append(f"关键词第 {result['lexical_rank']} 名")
        if result["vector_similarity"] is not None:
            details.append(f"向量相似度 {result['vector_similarity']:.3f}")
        if details:
            print("   （" + "；".join(details) + "）")
    print()


def _cmd_ask(args: argparse.Namespace) -> int:
    options = _search_options_from_args(args)
    client: EmbeddingWorkerClient | None = None
    unavailable_reason: str | None = None
    if options.mode != "lexical":
        client, runtime_info, unavailable_reason = _start_embedding_worker(args)
        if runtime_info.get("started"):
            print(
                f"embedding 已预热：{runtime_info['device']}，"
                f"启动 {runtime_info['startup_ms']} ms（不计入单次查询）",
                file=sys.stderr,
            )
        else:
            print(f"embedding 不可用：{runtime_info.get('error', '未知错误')}", file=sys.stderr)
    print("输入问题后按回车；输入 /exit 退出。", file=sys.stderr, flush=True)
    try:
        for raw_line in sys.stdin:
            query = " ".join(raw_line.split())
            if query in ("/exit", "/quit"):
                break
            if not query:
                continue
            try:
                outcome = search_index(
                    args.db,
                    query,
                    options=options,
                    embedder=client,
                    embedder_unavailable_reason=unavailable_reason,
                )
            except (StoreError, ValueError, sqlite3.Error, OSError) as error:
                print(f"错误：{error}", file=sys.stderr)
                continue
            _print_ask_outcome(outcome)
            sys.stdout.flush()
    finally:
        if client is not None:
            client.close()
    return 0


def _cmd_delete(args: argparse.Namespace) -> int:
    _json_print(delete_source(args.db, args.source_id, snapshot_file=args.snapshot_file))
    return 0


def _cmd_eval(args: argparse.Namespace) -> int:
    evaluation, digest = load_evaluation_file(args.eval_file)
    client: EmbeddingWorkerClient | None = None
    runtime_info: dict[str, Any] | None = None
    client, runtime_info, _unavailable = _start_embedding_worker(args)
    try:
        report = evaluate_index(
            args.db,
            evaluation,
            embedder=client,
            evaluation_sha256=digest,
            total_timeout_ms=args.total_timeout_ms,
            vector_timeout_ms=args.vector_timeout_ms,
            min_vector_similarity=args.min_vector_similarity,
            min_lexical_matches=args.min_lexical_matches,
            max_per_source=args.max_per_source,
        )
    finally:
        if client is not None:
            client.close()
    report["embedding_runtime"] = runtime_info
    if args.output is not None:
        output_path = args.output.expanduser().resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(
            json.dumps(report, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        _json_print(
            {
                "output": str(output_path),
                "evaluation": report["evaluation"],
                "gate": report["gate"],
                "embedding_runtime": runtime_info,
            }
        )
    else:
        _json_print(report)
    return 0


def _cmd_cleanup(args: argparse.Namespace) -> int:
    _json_print(cleanup_old_generations(args.db))
    return 0


def _cmd_wipe(args: argparse.Namespace) -> int:
    _json_print(wipe_poc_data(args.db, snapshots_dir=args.snapshots_dir))
    return 0


_COMMANDS = {
    "build": _cmd_build,
    "status": _cmd_status,
    "search": _cmd_search,
    "ask": _cmd_ask,
    "eval": _cmd_eval,
    "delete": _cmd_delete,
    "cleanup": _cmd_cleanup,
    "wipe": _cmd_wipe,
}


def run(argv: Sequence[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        return _COMMANDS[args.command](args)
    except (SnapshotError, StoreError, EmbedderUnavailable, ValueError, OSError, sqlite3.Error) as error:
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
