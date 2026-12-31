"""Chat endpoint for direct agent communication with SSE streaming."""
import json
from typing import AsyncGenerator, Literal

from langchain_core.language_models import BaseChatModel
from pydantic import BaseModel

from src.config import settings
from src.models import get_model
from src.runner import raw_text


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class ChatRequest(BaseModel):
    agent_type: Literal["coder", "qa"]
    messages: list[ChatMessage]
    stream: bool = True
    task_context: str | None = None
    use_ollama: bool = True  # The local model, whichever server has it


class ChatResponse(BaseModel):
    content: str
    model: str


AGENT_SYSTEM_PROMPTS = {
    "coder": """You are a senior software engineer AI assistant. You help with:
- Writing clean, maintainable code
- Debugging and fixing issues
- Code reviews and improvements
- Architecture decisions
- Best practices and patterns

You provide clear, concise responses with code examples when helpful.
Keep responses focused and actionable.""",

    "qa": """You are a QA engineer AI assistant. You help with:
- Writing test cases and test plans
- Identifying edge cases and potential bugs
- Code review from a quality perspective
- Test automation strategies
- Quality metrics and best practices

You focus on ensuring software quality and reliability.""",
}


def build_system_prompt(agent_type: str, task_context: str | None = None) -> str:
    """Build the system prompt for the agent."""
    base_prompt = AGENT_SYSTEM_PROMPTS.get(agent_type, AGENT_SYSTEM_PROMPTS["coder"])

    if task_context:
        return f"{base_prompt}\n\nCurrent Task Context:\n{task_context}"

    return base_prompt


def _chat_model(request: ChatRequest) -> tuple[str, BaseChatModel, list[tuple[str, str]]]:
    if not request.use_ollama and not settings.ANTHROPIC_API_KEY:
        raise ValueError("ANTHROPIC_API_KEY is not set")
    name, llm = get_model(use_claude=not request.use_ollama)
    messages = [("system", build_system_prompt(request.agent_type, request.task_context))]
    messages.extend((m.role, m.content) for m in request.messages)
    return name, llm, messages


async def chat_stream(request: ChatRequest) -> AsyncGenerator[str, None]:
    """Stream chat response using SSE format."""
    _, llm, messages = _chat_model(request)
    async for piece in llm.astream(messages):
        if chunk := raw_text(piece):
            yield f"data: {json.dumps({'chunk': chunk})}\n\n"
    yield f"data: {json.dumps({'done': True})}\n\n"


def chat_sync(request: ChatRequest) -> ChatResponse:
    """Synchronous chat for non-streaming requests."""
    name, llm, messages = _chat_model(request)
    return ChatResponse(content=raw_text(llm.invoke(messages)), model=name)
