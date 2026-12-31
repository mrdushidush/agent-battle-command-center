"""Which model server a task goes to."""
import pytest
from langchain_anthropic import ChatAnthropic
from langchain_openai import ChatOpenAI

from src import main, models
from src.config import settings

NAME = "qwen3.6-35b-a3b-mtp@iq3_s"
URL = "http://lmstudio.test/v1"


@pytest.fixture(autouse=True)
def servers(monkeypatch):
    """LM Studio is set, every server answers, and there is no key for Claude."""
    monkeypatch.setattr(settings, "LMSTUDIO_URL", URL)
    monkeypatch.setattr(settings, "LMSTUDIO_MODEL", NAME)
    monkeypatch.setattr(settings, "OLLAMA_URL", "http://ollama.test")
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", "")
    monkeypatch.setattr(models, "_answers", lambda url: True)


def test_a_local_task_goes_to_lm_studio():
    name, llm = models.get_model(False, "lm_studio/other@q4")
    assert name == "lm_studio/other@q4"
    assert (llm.model_name, llm.openai_api_base, llm.temperature) == ("other@q4", URL, 0)


@pytest.mark.parametrize("model", [None, "qwen2.5-coder:16k", "anthropic/claude-haiku-4-5-20251001"])
def test_a_name_for_another_server_gives_the_default(model):
    assert models.get_model(False, model)[0] == f"lm_studio/{NAME}"


def test_without_a_key_claude_tasks_run_locally():
    assert models.get_model(True, "claude-haiku-4-5-20251001")[0] == f"lm_studio/{NAME}"


@pytest.mark.parametrize("model", ["claude-haiku-4-5-20251001", "anthropic/claude-haiku-4-5-20251001"])
def test_claude_goes_to_claude(monkeypatch, model):
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", "test")
    name, llm = models.get_model(True, model)
    assert name == "anthropic/claude-haiku-4-5-20251001"
    assert isinstance(llm, ChatAnthropic) and llm.model == "claude-haiku-4-5-20251001"


def test_remote_ollama_stays_on_ollama():
    name, llm = models.get_model(False, "qwen2.5-coder:70b", "http://mac.test:11434")
    assert name == "ollama/qwen2.5-coder:70b"
    assert (llm.model_name, llm.openai_api_base) == ("qwen2.5-coder:70b", "http://mac.test:11434/v1")


def test_without_lm_studio_it_is_ollama(monkeypatch):
    monkeypatch.setattr(settings, "LMSTUDIO_URL", "")
    name, llm = models.get_model(False, "qwen2.5-coder:16k")
    assert name == "ollama/qwen2.5-coder:16k" and isinstance(llm, ChatOpenAI)
    assert llm.openai_api_base == "http://ollama.test/v1"


@pytest.mark.parametrize("model", ["grok-code-fast-1", "xai/grok-code-fast-1"])
def test_grok_goes_to_xai(monkeypatch, model):
    monkeypatch.setattr(settings, "XAI_API_KEY", "test")
    assert models.get_model(False, model)[0] == "xai/grok-code-fast-1"


def test_a_stopped_server_is_named(monkeypatch):
    monkeypatch.setattr(models, "_answers", lambda url: False)
    with pytest.raises(ValueError, match=f"LM Studio does not answer at {URL}"):
        models.get_model(False)


def test_the_local_tier_is_free():
    tier = main.get_model_tier(f"lm_studio/{NAME}")
    assert tier == "ollama" and main.calculate_api_credits(tier, 1_000_000, 1_000_000) == 0


@pytest.mark.parametrize("url, agent, use_claude, model, expected", [
    (URL, "coder-01", True, None, False),
    (URL, "cto-01", True, None, False),
    (URL, "qa-01", True, "anthropic/claude-sonnet-5-6", True),  # picked for this agent
    ("", "cto-01", False, None, True),
    ("", "coder-01", False, None, False),
])
def test_who_runs_a_task(monkeypatch, url, agent, use_claude, model, expected):
    asked = []

    def get_model(wants_claude, *_):
        asked.append(wants_claude)
        raise ValueError("far enough")

    monkeypatch.setattr(settings, "LMSTUDIO_URL", url)
    monkeypatch.setattr(main, "get_model", get_model)
    main.execute_task(main.ExecuteRequest(task_id="t", agent_id=agent, use_claude=use_claude, model=model))
    assert asked == [expected]
