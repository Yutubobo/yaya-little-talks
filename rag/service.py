"""RAG 检索服务：FastAPI + uvicorn，请求与响应字段和 shared/guides.mjs 的校验契约完全一致。

启动：uvicorn rag.service:app --host 127.0.0.1 --port 8000
鉴权：请求头 X-RAG-Token 必须等于环境变量 RAG_SERVICE_TOKEN；不开放 CORS，只供服务端调用。
"""

from __future__ import annotations

import logging
import os
import re
import secrets
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

from rag.retriever import RagRetriever
from rag.schema import RagQuery, RagResult

LOGGER = logging.getLogger("yaya.rag.service")

LEVELS = (1, 2, 3)
QUESTION_TYPES = ("naming", "comparing", "action", "imagination", "feeling")
CATEGORIES = ("animal", "plant", "nature", "object", "weather", "body", "family")
DEFAULT_ALLOWED_QUESTION_TYPES = QUESTION_TYPES
MAX_DIALOGUE_EVENTS = 20
MAX_SCAFFOLD_COUNTER = 9999
MAX_EVENT_TEXT = 200
MAX_RECENT_OUTPUT = 200
DOWNGRADE_THRESHOLD = 2
UPGRADE_THRESHOLD = 2
GUIDE_SCORE_THRESHOLD = 0.5
MAX_RESULT_ENTRIES = 5
# 与 src/lib/curriculum.ts 的 STAGES 保持一致：月龄上限跟随课程阶段。
STAGES = ((23, 25), (25, 27), (27, 30), (30, 36))

ENGLISH_PATTERN = re.compile(r"[A-Za-z]+")
CONTROL_CHARACTERS = re.compile(r"[\u0000-\u001f]")


def _is_int(value: Any, minimum: int, maximum: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and minimum <= value <= maximum


def _is_level(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value in LEVELS


def stage_for_age(age_months: int) -> tuple[int, int]:
    if age_months < STAGES[0][0]:
        return STAGES[0]
    if age_months >= STAGES[-1][1]:
        return STAGES[-1]
    for start, end in STAGES:
        if start <= age_months < end:
            return (start, end)
    return STAGES[-1]


def max_guide_level_for_age(age_months: int) -> int:
    start, _ = stage_for_age(age_months)
    if start < 25:
        return 1
    if start < 30:
        return 2
    return 3


def _normalize_scaffold_input(raw: Any) -> dict[str, int]:
    if not isinstance(raw, dict):
        raise ValueError("对话脚手架格式不正确。")
    if not _is_level(raw.get("level")):
        raise ValueError("对话脚手架级别不正确。")
    no_response = raw.get("consecutive_no_response")
    english_responses = raw.get("consecutive_english_responses")
    if not _is_int(no_response, 0, MAX_SCAFFOLD_COUNTER):
        raise ValueError("连续无回应计数不正确。")
    if not _is_int(english_responses, 0, MAX_SCAFFOLD_COUNTER):
        raise ValueError("连续英语输出计数不正确。")
    return {
        "level": raw["level"],
        "consecutive_no_response": no_response,
        "consecutive_english_responses": english_responses,
    }


def _normalize_dialogue_events(raw: Any) -> list[dict[str, str]]:
    if not isinstance(raw, list) or len(raw) > MAX_DIALOGUE_EVENTS:
        raise ValueError("对话事件格式不正确。")
    events: list[dict[str, str]] = []
    for event in raw:
        if not isinstance(event, dict):
            raise ValueError("对话事件格式不正确。")
        if event.get("type") == "no_response":
            events.append({"type": "no_response"})
            continue
        if event.get("type") == "child_output":
            text = event.get("text")
            if not isinstance(text, str):
                raise ValueError("孩子输出事件格式不正确。")
            trimmed = text.strip()
            if not trimmed or len(trimmed) > MAX_EVENT_TEXT:
                raise ValueError("孩子输出事件内容不正确。")
            events.append({"type": "child_output", "text": trimmed})
            continue
        raise ValueError("对话事件类型不正确。")
    return events


def validate_guide_query_input(body: Any) -> dict[str, Any]:
    if not isinstance(body, dict):
        raise ValueError("检索请求格式不正确。")
    object_label = body.get("object_label")
    object_label = object_label.strip() if isinstance(object_label, str) else ""
    if not object_label or len(object_label) > 60 or CONTROL_CHARACTERS.search(object_label):
        raise ValueError("物体标签不正确。")
    level = body.get("level", 2)
    if not _is_level(level):
        raise ValueError("难度级别不正确。")
    top_k = body.get("top_k", 3)
    if not _is_int(top_k, 1, 5):
        raise ValueError("候选数量不正确。")
    recent_child_output = None
    raw_recent = body.get("recent_child_output")
    if raw_recent is not None:
        if not isinstance(raw_recent, str):
            raise ValueError("孩子最近输出格式不正确。")
        trimmed = raw_recent.strip()
        if len(trimmed) > MAX_RECENT_OUTPUT:
            raise ValueError("孩子最近输出太长了。")
        recent_child_output = trimmed or None
    question_type = None
    raw_question_type = body.get("question_type")
    if raw_question_type is not None and raw_question_type != "":
        if not isinstance(raw_question_type, str) or raw_question_type not in QUESTION_TYPES:
            raise ValueError("引导句类型不正确。")
        question_type = raw_question_type
    result: dict[str, Any] = {
        "object_label": object_label,
        "level": level,
        "recent_child_output": recent_child_output,
        "top_k": top_k,
        "question_type": question_type,
    }
    age_months = body.get("age_months")
    if age_months is not None:
        if not _is_int(age_months, 0, 120):
            raise ValueError("孩子月龄不正确。")
        result["age_months"] = age_months
    if "scaffold" in body:
        result["scaffold"] = _normalize_scaffold_input(body["scaffold"])
    if "dialogue_events" in body:
        result["dialogue_events"] = _normalize_dialogue_events(body["dialogue_events"])
    return result


def _record_no_response(state: dict[str, int]) -> None:
    state["consecutive_no_response"] = min(MAX_SCAFFOLD_COUNTER, state["consecutive_no_response"] + 1)
    state["consecutive_english_responses"] = 0


def _apply_dialogue_event(state: dict[str, int], event: dict[str, str]) -> None:
    if event["type"] == "no_response" or not ENGLISH_PATTERN.search(event["text"]):
        _record_no_response(state)
        return
    state["consecutive_no_response"] = 0
    state["consecutive_english_responses"] = min(MAX_SCAFFOLD_COUNTER, state["consecutive_english_responses"] + 1)
    if state["consecutive_english_responses"] >= UPGRADE_THRESHOLD:
        state["level"] = min(3, state["level"] + 1)
        state["consecutive_english_responses"] = 0


def _summarize_scaffold(state: dict[str, int]) -> dict[str, Any]:
    degraded = state["consecutive_no_response"] >= DOWNGRADE_THRESHOLD
    return {
        "level": state["level"],
        "consecutive_no_response": state["consecutive_no_response"],
        "consecutive_english_responses": state["consecutive_english_responses"],
        "effective_level": max(1, state["level"] - 1) if degraded else state["level"],
        "question_type": "naming" if degraded else None,
        "degraded": degraded,
    }


def plan_guide_query(payload: dict[str, Any]) -> tuple[Optional[dict[str, Any]], RagQuery]:
    scaffold: Optional[dict[str, Any]] = None
    if "scaffold" in payload or "dialogue_events" in payload:
        raw_scaffold = payload.get("scaffold") or {}
        state = {
            "level": raw_scaffold.get("level", payload["level"]),
            "consecutive_no_response": raw_scaffold.get("consecutive_no_response", 0),
            "consecutive_english_responses": raw_scaffold.get("consecutive_english_responses", 0),
        }
        for event in payload.get("dialogue_events", []):
            _apply_dialogue_event(state, event)
        scaffold = _summarize_scaffold(state)
    if scaffold is not None and scaffold["degraded"]:
        allowed = ("naming",)
    elif payload["question_type"]:
        allowed = (payload["question_type"],)
    else:
        allowed = DEFAULT_ALLOWED_QUESTION_TYPES
    requested = scaffold["effective_level"] if scaffold is not None else payload["level"]
    age_months = payload.get("age_months")
    level = requested if age_months is None else min(requested, max_guide_level_for_age(age_months))
    query = RagQuery(
        object_label=payload["object_label"],
        level=level,
        recent_child_output=payload["recent_child_output"],
        top_k=payload["top_k"],
        question_type=allowed[0] if len(allowed) == 1 else None,
        enforce_filters=True,
        allowed_question_types=tuple(allowed),
    )
    return scaffold, query


def _normalize_entry(entry: dict[str, Any]) -> Optional[dict[str, Any]]:
    entry_id = entry.get("id")
    text = entry.get("text")
    if not isinstance(entry_id, str) or not entry_id.strip() or not isinstance(text, str):
        return None
    trimmed = text.strip()
    if not trimmed or len(trimmed) > 80:
        return None
    if entry.get("object_category") not in CATEGORIES or entry.get("question_type") not in QUESTION_TYPES:
        return None
    if not _is_level(entry.get("level")):
        return None
    zh_anchor = entry.get("zh_anchor")
    tags = entry.get("tags")
    return {
        "id": entry_id.strip(),
        "object_category": entry["object_category"],
        "level": entry["level"],
        "question_type": entry["question_type"],
        "text": trimmed,
        "zh_anchor": zh_anchor.strip()[:80] if isinstance(zh_anchor, str) and zh_anchor.strip() else None,
        "tags": [tag.strip() for tag in tags if isinstance(tag, str) and tag.strip()][:12] if isinstance(tags, list) else [],
    }


def normalize_guide_result(result: RagResult, scaffold: Optional[dict[str, Any]]) -> dict[str, Any]:
    pairs: list[tuple[float, dict[str, Any]]] = []
    for entry, score in zip(result.entries, result.scores):
        if isinstance(score, bool) or not isinstance(score, (int, float)) or float(score) < GUIDE_SCORE_THRESHOLD:
            continue
        normalized = _normalize_entry(entry.to_dict())
        if normalized is not None:
            pairs.append((float(score), normalized))
    pairs.sort(key=lambda item: item[0], reverse=True)
    limited = pairs[:MAX_RESULT_ENTRIES]
    payload: dict[str, Any] = {
        "entries": [entry for _, entry in limited],
        "scores": [score for score, _ in limited],
    }
    if scaffold is not None:
        payload["scaffold"] = scaffold
    return payload


def require_token(x_rag_token: Optional[str] = Header(default=None)) -> None:
    token = os.getenv("RAG_SERVICE_TOKEN", "").strip()
    if not token:
        raise HTTPException(status_code=503, detail="检索服务尚未配置共享密钥。")
    if not x_rag_token or not secrets.compare_digest(x_rag_token, token):
        raise HTTPException(status_code=401, detail="检索服务密钥不正确。")


@asynccontextmanager
async def lifespan(app: FastAPI):
    retriever = RagRetriever()
    # 启动即预热模型与索引，避免第一次检索承担加载成本。
    app.state.ready = retriever.warmup()
    app.state.retriever = retriever
    yield


# 不注册 CORS 中间件：浏览器无法跨站调用，只允许服务端带共享密钥访问。
app = FastAPI(title="芽芽引导句检索服务", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/health")
async def health(_: None = Depends(require_token)) -> JSONResponse:
    return JSONResponse({"status": "ok", "ready": bool(getattr(app.state, "ready", False))})


@app.post("/search")
async def search(request: Request, _: None = Depends(require_token)) -> JSONResponse:
    try:
        payload = await request.json()
    except Exception:
        return JSONResponse({"error": "请求格式不正确。"}, status_code=400)
    try:
        validated = validate_guide_query_input(payload)
    except ValueError as cause:
        return JSONResponse({"error": str(cause)}, status_code=400)
    scaffold, query = plan_guide_query(validated)
    retriever = getattr(app.state, "retriever", None)
    result = RagResult.empty() if retriever is None else await run_in_threadpool(retriever.query, query)
    return JSONResponse(normalize_guide_result(result, scaffold))


def main() -> None:
    import uvicorn

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    uvicorn.run(
        "rag.service:app",
        host=os.getenv("RAG_SERVICE_HOST", "127.0.0.1"),
        port=int(os.getenv("RAG_SERVICE_PORT", "8000")),
    )


if __name__ == "__main__":
    main()
