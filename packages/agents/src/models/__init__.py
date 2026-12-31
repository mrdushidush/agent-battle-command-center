"""Where each model lives. LM Studio, Ollama and xAI all speak the OpenAI
protocol, so one client serves them; Claude has its own."""

import httpx
from langchain_anthropic import ChatAnthropic
from langchain_core.language_models import BaseChatModel
from langchain_openai import ChatOpenAI

from src.config import settings

LM_STUDIO = "lm_studio/"


def lmstudio_model(model: str | None = None) -> str:
    """The model to ask LM Studio for. A name meant for another server gives the default."""
    if model and model.startswith(LM_STUDIO):
        return model.removeprefix(LM_STUDIO)
    return settings.LMSTUDIO_MODEL


def _answers(url: str) -> bool:
    try:
        return httpx.get(url, timeout=5.0).status_code == 200
    except httpx.HTTPError:
        return False


def check_lmstudio_available() -> bool:
    return _answers(f"{settings.LMSTUDIO_URL}/models")


def check_ollama_available(url: str | None = None) -> bool:
    return _answers(f"{url or settings.OLLAMA_URL}/api/tags")


def check_local_available() -> bool:
    """The server of the free local tier, whichever it is."""
    return check_lmstudio_available() if settings.LMSTUDIO_URL else check_ollama_available()


def local_model_name() -> str:
    return LM_STUDIO + lmstudio_model() if settings.LMSTUDIO_URL else f"ollama/{settings.OLLAMA_MODEL}"


def get_model(use_claude: bool, model: str | None = None, remote_ollama_url: str | None = None) -> tuple[str, BaseChatModel]:
    """The model for a task, and its full name for logs and costs (server/model)."""
    if model and model.removeprefix("xai/").startswith("grok"):
        if not settings.XAI_API_KEY:
            raise ValueError("XAI_API_KEY not set. Cannot use Grok models.")
        name = model.removeprefix("xai/")
        return f"xai/{name}", ChatOpenAI(
            model=name, base_url=settings.XAI_BASE_URL, api_key=settings.XAI_API_KEY,
            timeout=settings.LITELLM_REQUEST_TIMEOUT, max_retries=settings.LITELLM_NUM_RETRIES,
        )

    if use_claude and settings.ANTHROPIC_API_KEY:
        name = (model or settings.DEFAULT_MODEL).removeprefix("anthropic/")
        return f"anthropic/{name}", ChatAnthropic(
            model=name, api_key=settings.ANTHROPIC_API_KEY, max_tokens=16000,  # the thinking counts too
            timeout=settings.ANTHROPIC_TIMEOUT, max_retries=settings.ANTHROPIC_MAX_RETRIES,
        )

    if settings.LMSTUDIO_URL and not remote_ollama_url:
        if not check_lmstudio_available():
            raise ValueError(f"LM Studio does not answer at {settings.LMSTUDIO_URL}. Start its server (lms server start).")
        name = lmstudio_model(model)
        # LM Studio loads the model by itself on the first request, which can
        # take a minute, so the time limit is generous.
        return LM_STUDIO + name, ChatOpenAI(
            model=name, base_url=settings.LMSTUDIO_URL, api_key="lm-studio", temperature=0,
            timeout=settings.LMSTUDIO_TIMEOUT, max_retries=1,
            reasoning_effort=settings.LMSTUDIO_REASONING_EFFORT or None,
        )

    url = (remote_ollama_url or settings.OLLAMA_URL).rstrip("/")
    if not check_ollama_available(url):
        raise ValueError("No LLM available. Set ANTHROPIC_API_KEY or LMSTUDIO_URL, or ensure Ollama is running.")
    name = (model or settings.OLLAMA_MODEL).removeprefix("ollama/")
    return f"ollama/{name}", ChatOpenAI(
        model=name, base_url=f"{url}/v1", api_key="ollama", temperature=0,
        timeout=settings.REMOTE_OLLAMA_TIMEOUT if remote_ollama_url else settings.LITELLM_REQUEST_TIMEOUT, max_retries=1,
    )
