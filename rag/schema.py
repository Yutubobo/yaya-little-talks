"""RAG 数据契约；不负责检索、教学句子选择或对话状态判断。"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Literal, Optional

ObjectCategory = Literal["animal", "plant", "nature", "object", "weather", "body", "family"]
QuestionType = Literal["naming", "comparing", "action", "imagination", "feeling"]


@dataclass(frozen=True)
class RagEntry:
    id: str
    object_category: ObjectCategory
    level: int
    question_type: QuestionType
    text: str
    zh_anchor: Optional[str] = None
    tags: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, object]:
        return asdict(self)


@dataclass(frozen=True)
class RagQuery:
    object_label: str
    level: int
    recent_child_output: Optional[str] = None
    top_k: int = 5
    question_type: Optional[str] = None
    enforce_filters: bool = False
    allowed_question_types: tuple[str, ...] = ()


@dataclass(frozen=True)
class RagResult:
    entries: list[RagEntry]
    scores: list[float]

    @classmethod
    def empty(cls) -> "RagResult":
        return cls(entries=[], scores=[])
