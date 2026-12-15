"""RAG 查询桥接；不负责教学回复拼接、教学句子选择或对话状态判断，仅转发状态机结果。"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path
from typing import Any, Optional

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from rag.retriever import RagRetriever
from rag.scaffold import DialogueScaffold, MAX_EVENTS
from rag.schema import RagQuery, RagResult

LOGGER = logging.getLogger("yaya.rag.bridge")


def _empty_payload(
    request_id: Optional[str] = None,
    scaffold: Optional[dict[str, object]] = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"entries": [], "scores": []}
    if request_id is not None:
        payload["request_id"] = request_id
    if scaffold is not None:
        payload["scaffold"] = scaffold
    return payload


def _payload_from_result(
    result: RagResult,
    request_id: Optional[str] = None,
    scaffold: Optional[dict[str, object]] = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "entries": [entry.to_dict() for entry in result.entries],
        "scores": result.scores,
    }
    if request_id is not None:
        payload["request_id"] = request_id
    if scaffold is not None:
        payload["scaffold"] = scaffold
    return payload


def _parse_query(raw: dict[str, Any], scaffold: Optional[DialogueScaffold] = None) -> Optional[RagQuery]:
    object_label = raw.get("object_label")
    level = raw.get("level", 2)
    recent_child_output = raw.get("recent_child_output")
    top_k = raw.get("top_k", 5)
    question_type = raw.get("question_type")
    if not isinstance(object_label, str) or not object_label.strip() or len(object_label.strip()) > 60:
        return None
    if not isinstance(level, int) or isinstance(level, bool) or level not in (1, 2, 3):
        return None
    if recent_child_output is not None and (not isinstance(recent_child_output, str) or len(recent_child_output) > 200):
        return None
    if not isinstance(top_k, int) or isinstance(top_k, bool) or top_k < 1 or top_k > 5:
        return None
    if question_type is not None and not isinstance(question_type, str):
        return None
    recent = recent_child_output.strip() if isinstance(recent_child_output, str) and recent_child_output.strip() else None
    parsed_question_type = question_type.strip()[:30] if isinstance(question_type, str) and question_type.strip() else None
    if scaffold is not None:
        return scaffold.build_query(
            object_label=object_label.strip(),
            recent_child_output=recent,
            top_k=top_k,
            question_type=parsed_question_type,
        )
    return RagQuery(
        object_label=object_label.strip(),
        level=level,
        recent_child_output=recent,
        top_k=top_k,
        question_type=parsed_question_type,
    )


def _parse_scaffold(raw: dict[str, Any]) -> Optional[DialogueScaffold]:
    base_level = raw.get("level", 2)
    if not isinstance(base_level, int) or isinstance(base_level, bool) or base_level not in (1, 2, 3):
        return None
    scaffold = DialogueScaffold.from_state(raw.get("scaffold"), default_level=base_level)
    if scaffold is None:
        return None
    events = raw.get("dialogue_events", [])
    if not isinstance(events, list) or len(events) > MAX_EVENTS:
        return None
    for event in events:
        if not scaffold.apply_event(event):
            return None
    return scaffold


def handle_request(retriever: RagRetriever, raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return _empty_payload()
    request_id = raw.get("request_id") if isinstance(raw.get("request_id"), str) else None
    track_scaffold = "scaffold" in raw or "dialogue_events" in raw
    scaffold: Optional[DialogueScaffold] = None
    if track_scaffold:
        scaffold = _parse_scaffold(raw)
        if scaffold is None:
            return _empty_payload(request_id)
    query = _parse_query(raw, scaffold)
    if query is None:
        return _empty_payload(request_id)
    scaffold_summary = scaffold.summary() if scaffold is not None else None
    try:
        return _payload_from_result(retriever.query(query), request_id, scaffold_summary)
    except Exception:
        LOGGER.warning("RAG bridge query failed; returning empty payload", exc_info=True)
        return _empty_payload(request_id, scaffold_summary)


def _write_line(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def serve(retriever: RagRetriever) -> None:
    ready = retriever.warmup()
    _write_line({"type": "ready", "ok": ready})
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            raw = json.loads(line)
        except json.JSONDecodeError:
            _write_line(_empty_payload())
            continue
        _write_line(handle_request(retriever, raw))


def main() -> None:
    parser = argparse.ArgumentParser(description="Local JSON bridge for RagRetriever")
    parser.add_argument("--serve", action="store_true", help="keep reading JSON requests from stdin")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    retriever = RagRetriever()
    if args.serve:
        serve(retriever)
        return
    try:
        raw = json.loads(sys.stdin.read() or "{}")
    except json.JSONDecodeError:
        raw = {}
    _write_line(handle_request(retriever, raw))


if __name__ == "__main__":
    main()
