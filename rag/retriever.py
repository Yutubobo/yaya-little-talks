"""RAG 检索模块；不负责教学句子选择、对话状态判断，也不直接发送语音。"""

from __future__ import annotations

import json
import logging
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeoutError
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional, cast

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from rag.schema import ObjectCategory, QuestionType, RagEntry, RagQuery, RagResult

LOGGER = logging.getLogger("yaya.rag.retriever")

# Embedding 模型：必须显式使用多语言模型，默认推荐 BAAI/bge-m3；
# 禁止使用 Chroma 默认的英文-only 模型 all-MiniLM-L6-v2。
DEFAULT_EMBEDDING_MODEL = "BAAI/bge-m3"
VALID_CATEGORIES: tuple[ObjectCategory, ...] = ("animal", "plant", "nature", "object", "weather", "body", "family")
VALID_QUESTION_TYPES: tuple[QuestionType, ...] = ("naming", "comparing", "action", "imagination", "feeling")


@dataclass(frozen=True)
class RagSettings:
    chroma_path: str
    collection_name: str
    seed_path: str
    embedding_model: str
    score_threshold: float
    slow_query_ms: int
    query_timeout_ms: int


def _env_int(name: str, fallback: int) -> int:
    try:
        return int(os.getenv(name, str(fallback)))
    except ValueError:
        return fallback


def _env_float(name: str, fallback: float) -> float:
    try:
        return float(os.getenv(name, str(fallback)))
    except ValueError:
        return fallback


def _resolve_project_path(value: str) -> Path:
    path = Path(value)
    return path if path.is_absolute() else PROJECT_ROOT / path


def load_settings() -> RagSettings:
    config_path = Path(os.getenv("RAG_CONFIG_PATH", str(PROJECT_ROOT / "config" / "rag.json")))
    if not config_path.is_absolute():
        config_path = PROJECT_ROOT / config_path
    raw: dict[str, Any] = {}
    if config_path.exists():
        with config_path.open("r", encoding="utf-8") as handle:
            loaded = json.load(handle)
            if isinstance(loaded, dict):
                raw = loaded
    return RagSettings(
        chroma_path=os.getenv("RAG_CHROMA_PATH", str(raw.get("chroma_path", "./rag/chroma_db"))),
        collection_name=os.getenv("RAG_COLLECTION_NAME", str(raw.get("collection_name", "yaya_guides"))),
        seed_path=os.getenv("RAG_SEED_PATH", str(raw.get("seed_path", "./rag/data/seed.jsonl"))),
        embedding_model=os.getenv("RAG_EMBEDDING_MODEL", str(raw.get("embedding_model_default", DEFAULT_EMBEDDING_MODEL))).strip()
        or DEFAULT_EMBEDDING_MODEL,
        score_threshold=_env_float("RAG_SCORE_THRESHOLD", float(raw.get("score_threshold", 0.35))),
        slow_query_ms=_env_int("RAG_SLOW_QUERY_MS", int(raw.get("slow_query_ms", 500))),
        query_timeout_ms=_env_int("RAG_QUERY_TIMEOUT_MS", int(raw.get("query_timeout_ms", 1500))),
    )


SETTINGS = load_settings()
SCORE_THRESHOLD = SETTINGS.score_threshold


def _parse_entry(raw: dict[str, Any]) -> Optional[RagEntry]:
    entry_id = raw.get("id")
    category = raw.get("object_category")
    question_type = raw.get("question_type")
    text = raw.get("text")
    level = raw.get("level")
    zh_anchor = raw.get("zh_anchor")
    tags = raw.get("tags", [])
    if not isinstance(entry_id, str) or not entry_id.strip():
        return None
    if category not in VALID_CATEGORIES or question_type not in VALID_QUESTION_TYPES:
        return None
    if not isinstance(level, int) or isinstance(level, bool) or level not in (1, 2, 3):
        return None
    if not isinstance(text, str) or not text.strip():
        return None
    if zh_anchor is not None and not isinstance(zh_anchor, str):
        return None
    if not isinstance(tags, list) or any(not isinstance(tag, str) for tag in tags):
        return None
    return RagEntry(
        id=entry_id.strip(),
        object_category=cast(ObjectCategory, category),
        level=level,
        question_type=cast(QuestionType, question_type),
        text=text.strip(),
        zh_anchor=zh_anchor.strip() if isinstance(zh_anchor, str) and zh_anchor.strip() else None,
        tags=[tag.strip() for tag in tags if tag.strip()],
    )


def _entry_from_metadata(entry_id: str, document: str, metadata: dict[str, Any]) -> RagEntry:
    category = cast(ObjectCategory, metadata["object_category"])
    question_type = cast(QuestionType, metadata["question_type"])
    zh_anchor = metadata.get("zh_anchor")
    raw_tags = metadata.get("tags", "[]")
    try:
        tags = json.loads(raw_tags) if isinstance(raw_tags, str) else []
    except json.JSONDecodeError:
        tags = []
    return RagEntry(
        id=entry_id,
        object_category=category,
        level=int(metadata["level"]),
        question_type=question_type,
        text=document,
        zh_anchor=zh_anchor if isinstance(zh_anchor, str) and zh_anchor else None,
        tags=[str(tag) for tag in tags] if isinstance(tags, list) else [],
    )


class RagRetriever:
    """只负责把物体标签转换成候选引导句，不决定最终说哪一句。"""

    _models: dict[str, Any] = {}

    def __init__(
        self,
        chroma_path: str = SETTINGS.chroma_path,
        collection_name: str = SETTINGS.collection_name,
    ) -> None:
        self.chroma_path = str(_resolve_project_path(chroma_path))
        self.collection_name = collection_name
        self.embedding_model_name = os.getenv("RAG_EMBEDDING_MODEL", SETTINGS.embedding_model).strip() or DEFAULT_EMBEDDING_MODEL
        self.score_threshold = SCORE_THRESHOLD
        self.slow_query_ms = SETTINGS.slow_query_ms
        self.query_timeout_ms = SETTINGS.query_timeout_ms
        self._client: Any = None
        self._collection: Any = None

    def _get_collection(self) -> Any:
        if self._collection is not None:
            return self._collection
        import chromadb

        Path(self.chroma_path).mkdir(parents=True, exist_ok=True)
        self._client = chromadb.PersistentClient(path=self.chroma_path)
        self._collection = self._client.get_or_create_collection(
            name=self.collection_name,
            metadata={"hnsw:space": "cosine"},
            embedding_function=None,
        )
        return self._collection

    def _load_model(self) -> Any:
        name = self.embedding_model_name
        if name.lower() in {"all-minilm-l6-v2", "all_minilm_l6_v2"}:
            raise ValueError("禁止使用 Chroma 默认英文模型 all-MiniLM-L6-v2，请配置多语言模型。")
        if name not in self._models:
            from sentence_transformers import SentenceTransformer

            LOGGER.info("Loading multilingual embedding model: %s", name)
            self._models[name] = SentenceTransformer(name)
        return self._models[name]

    def _embed(self, texts: list[str]) -> list[list[float]]:
        model = self._load_model()
        vectors = model.encode(texts, normalize_embeddings=True, show_progress_bar=False)
        return vectors.tolist() if hasattr(vectors, "tolist") else [list(vector) for vector in vectors]

    def warmup(self) -> bool:
        try:
            collection = self._get_collection()
            if int(collection.count()) <= 0:
                return True
            self._load_model()
            return True
        except Exception:
            LOGGER.warning("RAG warmup failed; queries will return empty result", exc_info=True)
            return False

    def build_index(self, jsonl_path: str) -> int:
        source_path = _resolve_project_path(jsonl_path)
        entries: list[RagEntry] = []
        seen_ids: set[str] = set()
        with source_path.open("r", encoding="utf-8") as handle:
            for line_number, line in enumerate(handle, start=1):
                if not line.strip():
                    continue
                try:
                    raw = json.loads(line)
                except json.JSONDecodeError:
                    LOGGER.warning("Skipping invalid JSONL line %s in %s", line_number, source_path)
                    continue
                entry = _parse_entry(raw) if isinstance(raw, dict) else None
                if entry is None or entry.id in seen_ids:
                    LOGGER.warning("Skipping invalid or duplicate RAG entry on line %s", line_number)
                    continue
                seen_ids.add(entry.id)
                entries.append(entry)
        collection = self._get_collection()
        if not entries:
            return 0
        documents = [entry.text for entry in entries]
        embeddings = self._embed(documents)
        metadatas = [
            {
                "object_category": entry.object_category,
                "level": entry.level,
                "question_type": entry.question_type,
                "zh_anchor": entry.zh_anchor or "",
                "tags": json.dumps(entry.tags, ensure_ascii=False),
            }
            for entry in entries
        ]
        batch_size = 128
        for start in range(0, len(entries), batch_size):
            stop = start + batch_size
            collection.upsert(
                ids=[entry.id for entry in entries[start:stop]],
                documents=documents[start:stop],
                embeddings=embeddings[start:stop],
                metadatas=metadatas[start:stop],
            )
        return len(entries)

    def _query_impl(self, query: RagQuery) -> RagResult:
        if not query.object_label.strip() or not isinstance(query.level, int) or isinstance(query.level, bool):
            return RagResult.empty()
        if query.level not in (1, 2, 3) or not isinstance(query.top_k, int) or isinstance(query.top_k, bool):
            return RagResult.empty()
        top_k = min(max(query.top_k, 1), 20)
        collection = self._get_collection()
        count = int(collection.count())
        if count <= 0:
            return RagResult.empty()
        query_text = (
            f"{query.object_label.strip()} level {query.level} "
            f"{query.question_type or ''} {query.recent_child_output or ''}"
        ).strip()
        query_embedding = self._embed([query_text])[0]
        where: Optional[dict[str, Any]] = None
        if query.enforce_filters:
            conditions: list[dict[str, object]] = [{"level": query.level}]
            if query.question_type:
                conditions.append({"question_type": query.question_type})
            elif query.allowed_question_types:
                conditions.append({"question_type": {"$in": list(query.allowed_question_types)}})
            where = conditions[0] if len(conditions) == 1 else {"$and": conditions}
        raw = collection.query(
            query_embeddings=[query_embedding],
            n_results=min(top_k, count),
            where=where,
            include=["documents", "metadatas", "distances"],
        )
        ids = (raw.get("ids") or [[]])[0]
        documents = (raw.get("documents") or [[]])[0]
        metadatas = (raw.get("metadatas") or [[]])[0]
        distances = (raw.get("distances") or [[]])[0]
        candidates: list[tuple[float, RagEntry]] = []
        for entry_id, document, metadata, distance in zip(ids, documents, metadatas, distances):
            if not isinstance(document, str) or not isinstance(metadata, dict) or not isinstance(distance, (int, float)):
                continue
            score = 1.0 - float(distance)
            if score < self.score_threshold:
                continue
            try:
                entry = _entry_from_metadata(str(entry_id), document, metadata)
            except (KeyError, TypeError, ValueError):
                continue
            candidates.append((score, entry))
        candidates.sort(key=lambda item: item[0], reverse=True)
        limited = candidates[:top_k]
        return RagResult(entries=[entry for _, entry in limited], scores=[score for score, _ in limited])

    def query(self, q: RagQuery) -> RagResult:
        started = time.perf_counter()
        if not isinstance(q, RagQuery):
            LOGGER.warning("Invalid RAG query type: %s", type(q).__name__)
            return RagResult.empty()
        if not q.object_label.strip() or q.level not in (1, 2, 3) or q.top_k < 1:
            LOGGER.info("RAG query skipped: label=%r level=%r top_k=%r", q.object_label, q.level, q.top_k)
            return RagResult.empty()
        executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="yaya-rag-query")
        future = executor.submit(self._query_impl, q)
        try:
            result = future.result(timeout=max(self.query_timeout_ms, 1) / 1000)
        except FutureTimeoutError:
            future.cancel()
            LOGGER.warning(
                "RAG query timed out after %sms: label=%r level=%s",
                self.query_timeout_ms,
                q.object_label,
                q.level,
            )
            return RagResult.empty()
        except Exception:
            LOGGER.warning("RAG query failed for label=%r; returning empty result", q.object_label, exc_info=True)
            return RagResult.empty()
        finally:
            executor.shutdown(wait=False, cancel_futures=True)
            duration_ms = (time.perf_counter() - started) * 1000
            LOGGER.info(
                "RAG query label=%r level=%s top_k=%s results=%s duration_ms=%.1f",
                q.object_label,
                q.level,
                q.top_k,
                len(result.entries) if "result" in locals() else 0,
                duration_ms,
            )
            if duration_ms > self.slow_query_ms:
                LOGGER.warning(
                    "Slow RAG query label=%r duration_ms=%.1f threshold_ms=%s",
                    q.object_label,
                    duration_ms,
                    self.slow_query_ms,
                )
        return result


def _smoke_test() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    retriever = RagRetriever()
    indexed = retriever.build_index(SETTINGS.seed_path)
    LOGGER.info("Indexed %s RAG entries with model %s", indexed, retriever.embedding_model_name)
    result = retriever.query(
        RagQuery(
            object_label="dog",
            level=2,
            question_type="naming",
            recent_child_output=None,
            top_k=5,
        )
    )
    for entry, score in zip(result.entries, result.scores):
        print(f"{score:.4f} | {entry.id} | {entry.text}")


if __name__ == "__main__":
    _smoke_test()
