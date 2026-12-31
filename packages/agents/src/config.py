import os
from dotenv import load_dotenv

load_dotenv()


class Settings:
    ANTHROPIC_API_KEY: str = os.getenv("ANTHROPIC_API_KEY", "")
    OLLAMA_URL: str = os.getenv("OLLAMA_URL", "http://localhost:11434")
    OLLAMA_MODEL: str = os.getenv("OLLAMA_MODEL", "qwen2.5-coder:7b")

    # LM Studio settings (optional). When the URL is set, LM Studio serves the
    # local model and Ollama is not used. It includes the /v1.
    LMSTUDIO_URL: str = os.getenv("LMSTUDIO_URL", "").rstrip("/")
    LMSTUDIO_MODEL: str = os.getenv("LMSTUDIO_MODEL", "qwen3.6-35b-a3b-mtp@iq3_s")
    # How much the model thinks first: none, low, medium, high. Empty: its own default
    LMSTUDIO_REASONING_EFFORT: str = os.getenv("LMSTUDIO_REASONING_EFFORT", "")
    LMSTUDIO_TIMEOUT: int = int(os.getenv("LMSTUDIO_TIMEOUT", "300"))

    DEFAULT_MODEL: str = os.getenv("DEFAULT_MODEL", "claude-sonnet-5-6")
    WORKSPACE_PATH: str = os.getenv("WORKSPACE_PATH", "/app/workspace")
    API_KEY: str = os.getenv("API_KEY", "")

    # xAI (Grok) settings
    XAI_API_KEY: str = os.getenv("XAI_API_KEY", "")
    XAI_BASE_URL: str = os.getenv("XAI_BASE_URL", "https://api.x.ai/v1")
    XAI_MODEL: str = os.getenv("XAI_MODEL", "grok-code-fast-1")
    API_HOST: str = os.getenv("API_HOST", "0.0.0.0")
    API_PORT: int = int(os.getenv("API_PORT", "8000"))

    # Network resilience settings
    ANTHROPIC_TIMEOUT: int = int(os.getenv("ANTHROPIC_TIMEOUT", "120"))  # seconds
    ANTHROPIC_REVIEW_TIMEOUT: int = int(os.getenv("ANTHROPIC_REVIEW_TIMEOUT", "240"))  # one review, with thinking
    ANTHROPIC_MAX_RETRIES: int = int(os.getenv("ANTHROPIC_MAX_RETRIES", "3"))

    # Retries and time limit for OpenAI-style servers (the names are historical)
    LITELLM_NUM_RETRIES: int = int(os.getenv("LITELLM_NUM_RETRIES", "5"))
    LITELLM_REQUEST_TIMEOUT: int = int(os.getenv("LITELLM_REQUEST_TIMEOUT", "120"))

    # Remote Ollama settings (optional, e.g., Mac Studio 128GB)
    REMOTE_OLLAMA_URL: str = os.getenv("REMOTE_OLLAMA_URL", "")
    REMOTE_OLLAMA_MODEL: str = os.getenv("REMOTE_OLLAMA_MODEL", "qwen2.5-coder:70b")
    REMOTE_OLLAMA_TIMEOUT: int = int(os.getenv("REMOTE_OLLAMA_TIMEOUT", "600"))

    # MCP Gateway settings (Real-time Agent Collaboration)
    USE_MCP: bool = os.getenv("USE_MCP", "false").lower() == "true"
    MCP_GATEWAY_URL: str = os.getenv("MCP_GATEWAY_URL", "http://mcp-gateway:8001")
    MCP_GATEWAY_TIMEOUT: int = int(os.getenv("MCP_GATEWAY_TIMEOUT", "30"))


settings = Settings()
