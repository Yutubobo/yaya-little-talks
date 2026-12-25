"""Isolated Mem0 OSS engineering comparison. Never imports or touches Yaya server/storage.

This runner uses the real mem0ai Memory, local Qdrant vector store and SQLite history store,
with an injected deterministic lexical embedder and a guard LLM that fails on any call.
The synthetic fixture is an engineering smoke test, not a teaching-quality benchmark.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import math
import os
import platform
import re
import sqlite3
import sys
from collections import Counter
from pathlib import Path


DIMENSIONS = 96
TOKEN_RE = re.compile(r"[a-z0-9]+|[\u4e00-\u9fff]")


def tokens(text: str) -> list[str]:
    raw = TOKEN_RE.findall(text.lower())
    result: list[str] = []
    for index, token in enumerate(raw):
        result.append(token)
        if len(token) == 1 and "\u4e00" <= token <= "\u9fff":
            if index + 1 < len(raw):
                nxt = raw[index + 1]
                if len(nxt) == 1 and "\u4e00" <= nxt <= "\u9fff":
                    result.append(token + nxt)
    return result


def embed_text(text: str) -> list[float]:
    vector = [0.0] * DIMENSIONS
    for token, count in Counter(tokens(text)).items():
        digest = hashlib.blake2b(token.encode("utf-8"), digest_size=8).digest()
        index = int.from_bytes(digest[:4], "big") % DIMENSIONS
        sign = 1.0 if digest[4] & 1 else -1.0
        vector[index] += sign * (1.0 + math.log(count))
    norm = math.sqrt(sum(value * value for value in vector)) or 1.0
    return [round(value / norm, 8) for value in vector]


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser()
    result.add_argument("--data-dir", required=True)
    result.add_argument("--dataset", required=True)
    result.add_argument("--output", required=True)
    return result


def safe_paths(data_dir: Path, repo_root: Path) -> tuple[Path, Path]:
    data_dir = data_dir.resolve()
    experiment_root = (repo_root / "memory" / "experiments" / "mem0_oss" / ".data").resolve()
    production_root = (repo_root / "memory" / ".data").resolve()
    if data_dir == production_root or production_root in data_dir.parents:
        raise RuntimeError("Refusing to use production memory/.data")
    if data_dir != experiment_root and experiment_root not in data_dir.parents:
        raise RuntimeError("Mem0 data must stay under the ignored experiment data directory")
    qdrant_dir = data_dir / "qdrant"
    history_db = data_dir / "history.sqlite3"
    mem0_dir = data_dir / "mem0-home"
    if any(p == production_root or production_root in p.parents for p in (qdrant_dir, history_db, mem0_dir)):
        raise RuntimeError("Invalid isolated Mem0 path")
    for directory in (data_dir, qdrant_dir, mem0_dir):
        directory.mkdir(parents=True, exist_ok=True)
    return qdrant_dir, history_db


def main() -> int:
    args = parser().parse_args()
    repo_root = Path(__file__).resolve().parents[3]
    data_dir = Path(args.data_dir).resolve()
    qdrant_dir, history_db = safe_paths(data_dir, repo_root)
    dataset = json.loads(Path(args.dataset).read_text(encoding="utf-8"))

    # Mem0 evaluates expanduser/mem0_dir during import and enables telemetry by default.
    # All side-effect paths must be redirected before importing mem0.
    os.environ["MEM0_TELEMETRY"] = "false"
    os.environ["MEM0_DIR"] = str(data_dir / "mem0-home")
    os.environ["HOME"] = str(data_dir / "mem0-home")
    os.environ["USERPROFILE"] = str(data_dir / "mem0-home")
    sys.path.insert(0, str(Path(__file__).resolve().parent))

    from mem0 import Memory
    from mem0.configs.base import MemoryConfig
    from mem0.configs.llms.base import BaseLlmConfig
    from mem0.embeddings.base import EmbeddingBase
    from mem0.utils.factory import EmbedderFactory, LlmFactory
    counters = {"llmCalls": 0, "embedCalls": 0}

    class NoCallLLM:
        def __init__(self, config=None):
            self.config = config or BaseLlmConfig()

        def generate_response(self, *args, **kwargs):
            counters["llmCalls"] += 1
            raise AssertionError("LLM must not be called in the isolated Mem0 comparison")

    class DeterministicLexicalEmbedder(EmbeddingBase):
        def __init__(self, config=None):
            super().__init__(config)
            counters["embedCalls"] += 1

        def embed(self, text, memory_action=None):
            if isinstance(text, list):
                return [embed_text(str(item)) for item in text]
            return embed_text(str(text))

        def embed_batch(self, texts, memory_action="add"):
            return [embed_text(str(item)) for item in texts]

    # Factories load by fully-qualified module path, so expose the local test classes.
    globals()["NoCallLLM"] = NoCallLLM
    globals()["DeterministicLexicalEmbedder"] = DeterministicLexicalEmbedder
    LlmFactory.provider_to_class["openai"] = ("__main__.NoCallLLM", BaseLlmConfig)
    EmbedderFactory.provider_to_class["openai"] = "__main__.DeterministicLexicalEmbedder"
    config = MemoryConfig(
        llm={"provider": "openai", "config": {"api_key": "unused-isolated-poc"}},
        embedder={"provider": "openai", "config": {}},
        vector_store={
            "provider": "qdrant",
            "config": {
                "collection_name": "yaya_mem0_isolated_poc",
                "embedding_model_dims": DIMENSIONS,
                "path": str(qdrant_dir),
                "on_disk": True,
            },
        },
        history_db_path=str(history_db),
    )

    def new_memory():
        return Memory(config)

    def close_memory(memory):
        try:
            memory.vector_store.client.close()
        except Exception:
            pass
        memory.close()

    learner = dataset["learnerId"]
    other = dataset["otherLearnerId"]
    memory = new_memory()
    try:
        added = []
        for item in dataset["memories"]:
            result = memory.add(
                item["content"],
                user_id=learner,
                metadata={
                    "key": item["key"],
                    "type": item["type"],
                    "status": "confirmed",
                    "notMastery": True,
                    "synthetic": True,
                },
                infer=False,
            )
            for row in result.get("results", []):
                added.append({"id": row["id"], "key": item["key"], "memory": row["memory"]})
        duplicate = memory.add(
            dataset["memories"][0]["content"],
            user_id=learner,
            metadata={"key": "duplicate-check", "status": "confirmed", "synthetic": True},
            infer=False,
        )
        duplicate_id = duplicate["results"][0]["id"]
        alpha_ids = {row["id"]: row["key"] for row in added}
        alpha_ids[duplicate_id] = "duplicate-check"
        count_after_duplicate = len(memory.get_all(filters={"user_id": learner}, top_k=100).get("results", []))

        def search_ids(query, user_id=learner, top_k=3):
            result = memory.search(
                query,
                filters={"user_id": user_id, "status": "confirmed"},
                top_k=top_k,
                threshold=0.1,
            )
            keys = []
            for row in result.get("results", []):
                keys.append(alpha_ids.get(row.get("id"), "unknown"))
            return {"keys": keys, "count": len(keys), "scoreCount": len(result.get("results", []))}

        query_results = []
        for case in dataset["queries"]:
            observed = search_ids(case["query"])
            query_results.append(
                {
                    "id": case["id"],
                    "expected": case["expected"],
                    "returned": observed["keys"],
                    "hitAt3": case["expected"] in observed["keys"],
                }
            )
        negative_results = []
        for case in dataset["negativeQueries"]:
            observed = search_ids(case["query"])
            negative_results.append(
                {
                    "id": case["id"],
                    "returned": observed["keys"],
                    "injected": observed["count"] > 0,
                }
            )

        other_item = dataset["otherLearnerMemory"]
        memory.add(
            other_item["content"],
            user_id=other,
            metadata={
                "key": other_item["key"],
                "type": other_item["type"],
                "status": "confirmed",
                "notMastery": True,
                "synthetic": True,
            },
            infer=False,
        )
        other_rows = memory.get_all(filters={"user_id": other})
        other_id = other_rows["results"][0]["id"]
        alpha_ids[other_id] = other_item["key"]
        cross = search_ids(dataset["otherLearnerQuery"])
        other_own = search_ids(dataset["otherLearnerQuery"], user_id=other)

        temporary = memory.add(
            dataset["temporaryMemory"],
            user_id=learner,
            metadata={"key": "temporary", "status": "confirmed", "synthetic": True},
            infer=False,
        )
        temporary_id = temporary["results"][0]["id"]
        alpha_ids[temporary_id] = "temporary"
        before_delete = search_ids(dataset["temporaryQuery"])
        memory.delete(temporary_id)
        after_delete = search_ids(dataset["temporaryQuery"])
        deleted_history = memory.history(temporary_id)

        count_before_close = len(memory.get_all(filters={"user_id": learner}, top_k=100).get("results", []))
    finally:
        close_memory(memory)

    reopened = new_memory()
    try:
        persisted = reopened.get_all(filters={"user_id": learner}, top_k=100)
        persisted_count = len(persisted.get("results", []))
        persisted_keys = sorted(
            str((row.get("metadata") or {}).get("key", "missing"))
            for row in persisted.get("results", [])
        )
        reopened.delete_all(user_id=learner)
        alpha_after_delete_all = reopened.get_all(filters={"user_id": learner}, top_k=100)
        beta_after_delete_all = reopened.get_all(filters={"user_id": other}, top_k=100)
        post_delete_calls = {
            "llmCalls": counters["llmCalls"],
        }
    finally:
        close_memory(reopened)

    # Inspect the real history SQLite file directly, after normal learner-scoped deletion.
    with sqlite3.connect(history_db) as connection:
        history_rows = connection.execute("SELECT COUNT(*) FROM history").fetchone()[0]
        history_with_content = connection.execute(
            "SELECT COUNT(*) FROM history WHERE COALESCE(old_memory, '') != '' OR COALESCE(new_memory, '') != ''"
        ).fetchone()[0]
        deleted_rows = connection.execute(
            "SELECT COUNT(*) FROM history WHERE is_deleted = 1 AND COALESCE(old_memory, '') != ''"
        ).fetchone()[0]
    reset_memory = new_memory()
    try:
        reset_memory.reset()
        alpha_after_reset = reset_memory.get_all(filters={"user_id": learner}, top_k=100)
        beta_after_reset = reset_memory.get_all(filters={"user_id": other}, top_k=100)
    finally:
        close_memory(reset_memory)
    with sqlite3.connect(history_db) as connection:
        history_rows_after_reset = connection.execute("SELECT COUNT(*) FROM history").fetchone()[0]
    files = []
    for path in sorted(data_dir.rglob("*")):
        if path.is_file():
            files.append({"relativePath": str(path.relative_to(data_dir)).replace("\\", "/"), "bytes": path.stat().st_size})

    positive_hits = sum(1 for row in query_results if row["hitAt3"])
    negative_injected = sum(1 for row in negative_results if row["injected"])
    output = {
        "engine": {
            "name": "mem0ai",
            "version": importlib.metadata.version("mem0ai"),
            "python": platform.python_version(),
            "license": "Apache-2.0",
            "llmCalls": counters["llmCalls"],
            "telemetry": "disabled-by-MEM0_TELEMETRY=false",
            "embedder": "harness-injected deterministic hashed lexical embedder; not a semantic model",
            "embeddingDimensions": DIMENSIONS,
            "similarityThreshold": 0.1,
            "vectorStore": "qdrant-client local path (isolated)",
            "historyStore": "SQLite (isolated)",
        },
        "dataset": {
            "kind": dataset["kind"],
            "memories": len(dataset["memories"]),
            "positiveQueries": len(dataset["queries"]),
            "negativeQueries": len(dataset["negativeQueries"]),
        },
        "retrieval": {
            "queries": query_results,
            "negatives": negative_results,
            "metrics": {
                "positiveHitsAt3": positive_hits,
                "positiveQueries": len(query_results),
                "positiveRecallAt3": round(positive_hits / len(query_results), 4),
                "negativeQueries": len(negative_results),
                "negativeInjected": negative_injected,
                "negativeMissRate": round(1 - negative_injected / len(negative_results), 4),
            },
        },
        "writeBehavior": {
            "uniqueInputMemories": len(dataset["memories"]),
            "entriesAfterDuplicateAdd": count_after_duplicate,
            "duplicateAddCreatedAdditionalRow": count_after_duplicate == len(dataset["memories"]) + 1,
            "note": "infer=False bypasses Mem0 LLM extraction and app-level duplicate/confirmation/conflict lifecycle",
        },
        "learnerIsolation": {
            "alphaSearchReturnedOtherLearner": cross["keys"],
            "otherLearnerOwnSearchContainsExpected": other_item["key"] in other_own["keys"],
            "alphaAfterDeleteAll": len(alpha_after_delete_all.get("results", [])),
            "otherLearnerAfterAlphaDeleteAll": len(beta_after_delete_all.get("results", [])),
        },
        "deletion": {
            "singleDeleteFoundBefore": "temporary" in before_delete["keys"],
            "singleDeleteReturnedAfter": after_delete["keys"],
            "singleDeleteStillRecalled": "temporary" in after_delete["keys"],
            "historyEventsForDeletedId": len(deleted_history),
            "historyRetainsDeletedText": any(
                dataset["temporaryMemory"] in str(event.get("old_memory", "")) for event in deleted_history
            ),
            "learnerDeleteAllRemovedVectors": len(alpha_after_delete_all.get("results", [])) == 0,
            "historyRowsAfterLearnerDeleteAll": history_rows,
            "historyRowsWithMemoryTextAfterLearnerDeleteAll": history_with_content,
            "deletedHistoryRowsStillContainingOldMemory": deleted_rows,
            "resetClearsHistoryRows": history_rows_after_reset == 0,
            "resetClearsAllLearnerVectors": (
                len(alpha_after_reset.get("results", [])) == 0
                and len(beta_after_reset.get("results", [])) == 0
            ),
            "privacyNote": "delete_all(user_id) removes vectors but keeps old_memory in SQLite history; reset() is global, not per learner",
        },
        "persistence": {
            "entriesBeforeClose": count_before_close,
            "entriesAfterReopen": persisted_count,
            "keysPersisted": persisted_keys,
            "reopenMatched": persisted_count == count_before_close,
        },
        "postDeleteCalls": post_delete_calls,
        "isolatedFiles": files,
    }
    Path(args.output).write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
