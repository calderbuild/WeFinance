"""自托管文本和视觉模型共用环境覆盖，保留各自默认值。"""

from utils.model_config import VISION_MODEL, ModelConfig


def test_model_defaults_and_dynamic_override(monkeypatch):
    monkeypatch.delenv("OPENAI_MODEL", raising=False)
    assert ModelConfig.from_env().model == "gpt-4o-mini"
    assert ModelConfig.from_env(VISION_MODEL).model == "gpt-4o"
    monkeypatch.setenv("OPENAI_MODEL", "custom")
    monkeypatch.setenv("OPENAI_API_KEY", "test-credential")
    monkeypatch.setenv("OPENAI_BASE_URL", "https://example.invalid/v1")
    config = ModelConfig.from_env(VISION_MODEL)
    assert config.model == "custom"
    assert config.api_key == "test-credential"
    assert config.base_url == "https://example.invalid/v1"
    assert "test-credential" not in repr(config)
