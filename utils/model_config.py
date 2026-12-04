"""自托管模型配置；在调用方读取配置时解析当前进程环境。"""

from __future__ import annotations

import os
from dataclasses import dataclass, field

TEXT_MODEL = "gpt-4o-mini"
VISION_MODEL = "gpt-4o"
QUICK_REQUEST_SECONDS = 15
STANDARD_REQUEST_SECONDS = 30


@dataclass(frozen=True)
class ModelConfig:
    model: str
    api_key: str | None = field(repr=False)
    base_url: str | None = field(repr=False)

    @classmethod
    def from_env(cls, default_model: str = TEXT_MODEL) -> ModelConfig:
        return cls(
            model=os.getenv("OPENAI_MODEL", default_model),
            api_key=os.getenv("OPENAI_API_KEY"),
            base_url=os.getenv("OPENAI_BASE_URL"),
        )
