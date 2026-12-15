"""对话脚手架状态机；不负责向量检索、不查询 Chroma，也不直接拼接或发送语音。"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Optional

from rag.schema import RagQuery

DEFAULT_LEVEL = 2
MIN_LEVEL = 1
MAX_LEVEL = 3
DOWNGRADE_THRESHOLD = 2
UPGRADE_THRESHOLD = 2
MAX_COUNTER = 9999
MAX_EVENT_TEXT = 200
MAX_EVENTS = 20

_ENGLISH_PATTERN = re.compile(r"[A-Za-z]+")


def _is_valid_int(value: object, minimum: int, maximum: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and minimum <= value <= maximum


@dataclass
class DialogueScaffold:
    level: int = DEFAULT_LEVEL
    consecutive_no_response: int = 0
    consecutive_english_responses: int = 0

    def __post_init__(self) -> None:
        if not isinstance(self.level, int) or isinstance(self.level, bool) or self.level not in (MIN_LEVEL, DEFAULT_LEVEL, MAX_LEVEL):
            raise ValueError("level must be between 1 and 3")
        if not _is_valid_int(self.consecutive_no_response, 0, MAX_COUNTER):
            raise ValueError("consecutive_no_response out of range")
        if not _is_valid_int(self.consecutive_english_responses, 0, MAX_COUNTER):
            raise ValueError("consecutive_english_responses out of range")

    @classmethod
    def from_state(cls, raw: Any, default_level: int = DEFAULT_LEVEL) -> Optional["DialogueScaffold"]:
        if raw is None:
            if default_level not in (MIN_LEVEL, DEFAULT_LEVEL, MAX_LEVEL):
                return None
            return cls(level=default_level)
        if not isinstance(raw, dict):
            return None
        level = raw.get("level", default_level)
        no_response = raw.get("consecutive_no_response")
        english_responses = raw.get("consecutive_english_responses")
        if not isinstance(level, int) or isinstance(level, bool) or level not in (MIN_LEVEL, DEFAULT_LEVEL, MAX_LEVEL):
            return None
        if not _is_valid_int(no_response, 0, MAX_COUNTER) or not _is_valid_int(english_responses, 0, MAX_COUNTER):
            return None
        return cls(level=level, consecutive_no_response=no_response, consecutive_english_responses=english_responses)

    @property
    def is_downgraded(self) -> bool:
        return self.consecutive_no_response >= DOWNGRADE_THRESHOLD

    @property
    def effective_level(self) -> int:
        if self.is_downgraded:
            return max(MIN_LEVEL, self.level - 1)
        return self.level

    @property
    def effective_question_type(self) -> Optional[str]:
        return "naming" if self.is_downgraded else None

    def record_child_output(self, text: Optional[str]) -> None:
        normalized = text.strip() if isinstance(text, str) else ""
        if _ENGLISH_PATTERN.search(normalized):
            self.consecutive_no_response = 0
            self.consecutive_english_responses = min(MAX_COUNTER, self.consecutive_english_responses + 1)
            if self.consecutive_english_responses >= UPGRADE_THRESHOLD:
                self.level = min(MAX_LEVEL, self.level + 1)
                self.consecutive_english_responses = 0
            return
        self.record_no_response()

    def record_no_response(self) -> None:
        self.consecutive_no_response = min(MAX_COUNTER, self.consecutive_no_response + 1)
        self.consecutive_english_responses = 0

    def apply_event(self, event: Any) -> bool:
        if not isinstance(event, dict):
            return False
        event_type = event.get("type")
        if event_type == "no_response":
            self.record_no_response()
            return True
        if event_type == "child_output":
            text = event.get("text")
            if not isinstance(text, str):
                return False
            trimmed = text.strip()
            if not trimmed or len(trimmed) > MAX_EVENT_TEXT:
                return False
            self.record_child_output(trimmed)
            return True
        return False

    def build_query(
        self,
        object_label: str,
        recent_child_output: Optional[str] = None,
        top_k: int = 3,
        question_type: Optional[str] = None,
    ) -> RagQuery:
        if self.is_downgraded:
            effective_question_type: Optional[str] = "naming"
            allowed_question_types: tuple[str, ...] = ()
        elif question_type:
            effective_question_type = question_type
            allowed_question_types = ()
        else:
            effective_question_type = None
            allowed_question_types = ("naming", "comparing")
        return RagQuery(
            object_label=object_label.strip(),
            level=self.effective_level,
            recent_child_output=recent_child_output.strip() if isinstance(recent_child_output, str) and recent_child_output.strip() else None,
            top_k=top_k,
            question_type=effective_question_type,
            enforce_filters=True,
            allowed_question_types=allowed_question_types,
        )

    def format_speech_text(self, english_text: str, zh_anchor: Optional[str] = None) -> str:
        trimmed = english_text.strip()
        anchor = zh_anchor.strip() if isinstance(zh_anchor, str) else ""
        if self.is_downgraded and anchor:
            return f"{trimmed}，{anchor}"
        return trimmed

    def summary(self) -> dict[str, object]:
        return {
            "level": self.level,
            "consecutive_no_response": self.consecutive_no_response,
            "consecutive_english_responses": self.consecutive_english_responses,
            "effective_level": self.effective_level,
            "question_type": self.effective_question_type,
            "degraded": self.is_downgraded,
        }


def _smoke_test() -> None:
    scaffold = DialogueScaffold(level=DEFAULT_LEVEL)
    scaffold.apply_event({"type": "child_output", "text": "I see a dog."})
    print("after_english:", scaffold.summary(), scaffold.format_speech_text("What is this?", "这是什么？"))
    scaffold.apply_event({"type": "no_response"})
    scaffold.apply_event({"type": "no_response"})
    query = scaffold.build_query("dog", top_k=3)
    print("after_no_response:", query, scaffold.summary(), scaffold.format_speech_text("What is this?", "这是什么？"))
    scaffold.apply_event({"type": "child_output", "text": "dog"})
    scaffold.apply_event({"type": "child_output", "text": "dog"})
    print("after_two_english:", scaffold.summary())


if __name__ == "__main__":
    _smoke_test()
