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
from .reranker import (
    DEFAULT_RERANKER_MODEL,
    LocalBgeReranker,
    RerankerUnavailable,
)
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
    parser.add_argument("--collection-id", action="append", default=[], help="只在该资料集合中查找；可重复")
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
    parser.add_argument("--rerank", action="store_true", help="对混合检索候选按需使用本地 BGE reranker")
    parser.add_argument("--rerank-top-n", type=int, default=20)
    parser.add_argument("--reranker-model", default=DEFAULT_RERANKER_MODEL)
    parser.add_argument("--reranker-device", default="auto")
    parser.add_argument("--reranker-batch-size", type=int, default=8)
    parser.add_argument("--reranker-max-length", type=int, default=512)
    parser.add_argument("--allow-reranker-download", action="store_true")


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
    evaluate.add_argument("--rerank", action="store_true", help="额外运行 hybrid+Reranker 对照")
    evaluate.add_argument("--rerank-top-n", type=int, default=20)
    evaluate.add_argument("--reranker-model", default=DEFAULT_RERANKER_MODEL)
    evaluate.add_argument("--reranker-device", default="auto")
    evaluate.add_argument("--reranker-batch-size", type=int, default=8)
    evaluate.add_argument("--reranker-max-length", type=int, default=512)
    evaluate.add_argument("--allow-reranker-download", action="store_true")

    serve = subparsers.add_parser("serve", help="启动仅回环的本地 Knowledge Search HTTP 适配层")
    _add_db_argument(serve)
    serve.add_argument("--port", type=int, default=8765)
    serve.add_argument("--token", help="服务密钥；也可用环境变量 YAYA_KNOWLEDGE_SERVICE_TOKEN，避免出现在命令行")
    serve.add_argument("--model", default=DEFAULT_MODEL_ID, help="必须与数据库绑定的本地 embedding 一致")
    serve.add_argument("--device", default="auto", help="auto、cpu 或 cuda[:编号]，默认 auto")
    serve.add_argument("--batch-size", type=int, default=16)
    serve.add_argument("--startup-timeout-ms", type=int, default=120_000)
    serve.add_argument("--enable-rerank", action="store_true")
    serve.add_argument("--reranker-model", default=DEFAULT_RERANKER_MODEL)
    serve.add_argument("--reranker-device", default="auto")
    serve.add_argument("--reranker-batch-size", type=int, default=8)
    serve.add_argument("--reranker-max-length", type=int, default=512)
    serve.add_argument("--allow-reranker-download", action="store_true")

    obsidian = subparsers.add_parser("obsidian", help="增量同步一个本地 Obsidian Vault（仅白名单目录/approved 笔记）")
    _add_db_argument(obsidian)
    obsidian.add_argument("--vault", type=Path, required=True)
    obsidian.add_argument("--include-dir", action="append", required=True, help="白名单目录（Vault 内相对路径）；可重复")
    obsidian.add_argument("--exclude-dir", action="append", default=[], help="额外排除目录；.obsidian/.git/99-Archive 默认排除")
    obsidian.add_argument("--model", default=DEFAULT_MODEL_ID)
    obsidian.add_argument("--device", default="auto")
    obsidian.add_argument("--batch-size", type=int, default=16)
    obsidian.add_argument("--allow-model-download", action="store_true")
    obsidian.add_argument("--max-chars", type=int, default=400)
    obsidian.add_argument("--target-chars", type=int, default=300)
    obsidian.add_argument("--overlap-chars", type=int, default=60)

    obsidian_status = subparsers.add_parser("obsidian-status", help="查看 Vault 索引状态（不加载模型）")
    _add_db_argument(obsidian_status)
    obsidian_status.add_argument("--vault", type=Path)
    obsidian_status.add_argument("--hide-path", action="store_true", help="输出中隐藏本机绝对 Vault 路径")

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
        collection_ids=tuple(args.collection_id),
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
        rerank=args.rerank,
        rerank_top_n=args.rerank_top_n,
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


def _start_reranker(args: argparse.Namespace) -> tuple[LocalBgeReranker | None, dict[str, Any], str | None]:
    startup_started = time.perf_counter()
    try:
        reranker = LocalBgeReranker(
            args.reranker_model,
            device=args.reranker_device,
            max_length=args.reranker_max_length,
            batch_size=args.reranker_batch_size,
            allow_download=args.allow_reranker_download,
        )
    except (RerankerUnavailable, ValueError) as error:
        return (
            None,
            {
                "started": False,
                "startup_ms": round((time.perf_counter() - startup_started) * 1000.0, 1),
                "error": str(error),
            },
            "rerank_unavailable",
        )
    return (
        reranker,
        {
            "started": True,
            "startup_ms": round((time.perf_counter() - startup_started) * 1000.0, 1),
            "model_id": reranker.info.model_id,
            "revision": reranker.info.revision,
            "device": reranker.info.device,
            "max_length": reranker.info.max_length,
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

    reranker = None
    reranker_runtime: dict[str, Any] | None = None
    reranker_reason: str | None = None
    if options.rerank:
        reranker, reranker_runtime, reranker_reason = _start_reranker(args)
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
            reranker=reranker,
            reranker_unavailable_reason=reranker_reason,
        )
    finally:
        if client is not None:
            client.close()
    if runtime_info is not None:
        outcome["embedding_runtime"] = runtime_info
    if reranker_runtime is not None:
        outcome["reranker_runtime"] = reranker_runtime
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
        if result.get("rerank_score") is not None:
            details.append(f"Reranker {result['rerank_score']:.3f}")
        if details:
            print("   （" + "；".join(details) + "）")
    print()


def _cmd_ask(args: argparse.Namespace) -> int:
    options = _search_options_from_args(args)
    # Load the optional reranker before spawning the CUDA embedding worker.
    # On Windows, initializing torch/CUDA in the parent after the worker starts
    # can make the daemon worker exit cleanly.
    reranker = None
    reranker_reason: str | None = None
    if options.rerank:
        reranker, reranker_runtime, reranker_reason = _start_reranker(args)
        if reranker_runtime.get("started"):
            print(
                f"reranker 已预热：{reranker_runtime['device']}，启动 {reranker_runtime['startup_ms']} ms",
                file=sys.stderr,
            )
        else:
            print(f"reranker 不可用：{reranker_runtime.get('error', '未知错误')}", file=sys.stderr)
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
                    reranker=reranker,
                    reranker_unavailable_reason=reranker_reason,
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
    reranker = None
    reranker_runtime: dict[str, Any] | None = None
    reranker_reason: str | None = None
    if args.rerank:
        reranker, reranker_runtime, reranker_reason = _start_reranker(args)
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
            reranker=reranker,
            reranker_unavailable_reason=reranker_reason,
            include_rerank=args.rerank,
            rerank_top_n=args.rerank_top_n,
        )
    finally:
        if client is not None:
            client.close()
    report["embedding_runtime"] = runtime_info
    if reranker_runtime is not None:
        report["reranker_runtime"] = reranker_runtime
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
                "reranker_runtime": reranker_runtime,
            }
        )
    else:
        _json_print(report)
    return 0


def _cmd_serve(args: argparse.Namespace) -> int:
    from .service import KnowledgeBackend, create_server, serve_forever

    token = (args.token or os.environ.get("YAYA_KNOWLEDGE_SERVICE_TOKEN", "")).strip()
    if not token:
        raise ValueError("serve 必须通过 --token 或 YAYA_KNOWLEDGE_SERVICE_TOKEN 提供服务密钥。")
    if not 1 <= args.port <= 65535:
        raise ValueError("port 必须在 1–65535 之间。")
    describe_database(args.db)
    reranker = None
    reranker_runtime: dict[str, Any] | None = None
    reranker_reason: str | None = None
    if args.enable_rerank:
        reranker, reranker_runtime, reranker_reason = _start_reranker(args)
    client, runtime_info, unavailable_reason = _start_embedding_worker(args)
    try:
        backend = KnowledgeBackend(
            args.db,
            embedder=client,
            embedder_unavailable_reason=unavailable_reason,
            reranker=reranker,
            reranker_unavailable_reason=reranker_reason,
        )
        server = create_server("127.0.0.1", args.port, token, backend)
    except Exception:
        if client is not None:
            client.close()
        raise
    _json_print(
        {
            "status": "listening",
            "url": f"http://127.0.0.1:{server.server_address[1]}",
            "embedding_runtime": runtime_info,
            "reranker_runtime": reranker_runtime,
        }
    )
    sys.stdout.flush()
    try:
        serve_forever(server)
    except KeyboardInterrupt:
        pass
    finally:
        if client is not None:
            client.close()
    return 0


def _cmd_obsidian(args: argparse.Namespace) -> int:
    from .obsidian import build_obsidian_config, sync_obsidian

    config = build_obsidian_config(args.vault, args.include_dir, args.exclude_dir)
    chunking = ChunkingConfig(
        max_chars=args.max_chars,
        target_chars=args.target_chars,
        overlap_chars=args.overlap_chars,
    )
    embedder = LocalBgeM3Embedder(
        args.model,
        device=args.device,
        batch_size=args.batch_size,
        allow_download=args.allow_model_download,
    )
    _json_print(sync_obsidian(args.db, config, embedder, chunking))
    return 0


def _cmd_obsidian_status(args: argparse.Namespace) -> int:
    from .obsidian import obsidian_status

    _json_print(
        obsidian_status(
            args.db,
            vault_path=args.vault,
            include_absolute_path=not args.hide_path,
        )
    )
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
    "serve": _cmd_serve,
    "obsidian": _cmd_obsidian,
    "obsidian-status": _cmd_obsidian_status,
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
