"""
The agent loop, as a LangGraph graph of two steps:

    model -> tools -> model -> ... until the model answers without a tool call

The model asks for tools through the server's own tool calls. Nothing is read
out of its text, so a model that thinks first can think about anything.
"""

import time
from collections.abc import Callable
from dataclasses import dataclass

from langchain_core.language_models import BaseChatModel
from langchain_core.messages import BaseMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.tools import BaseTool
from langgraph.graph import END, START, MessagesState, StateGraph

from src.agents.base import AgentSpec


class Aborted(Exception):
    """The user stopped the task."""


@dataclass
class ToolStep:
    """One tool call, or the final answer. The tokens are those of the model
    call that led to it; when a model asks for several tools at once, the first
    one carries them."""

    action: str
    input: dict
    result: str
    thought: str | None = None
    duration_ms: int | None = None
    error: str | None = None
    input_tokens: int | None = None
    output_tokens: int | None = None


@dataclass
class AgentRun:
    text: str
    input_tokens: int
    output_tokens: int
    model_calls: int


def raw_text(message: BaseMessage) -> str:
    """The text of a message or a piece of one. Claude sends a list of blocks, the others a string."""
    if isinstance(message.content, str):
        return message.content
    return "".join(b.get("text", "") for b in message.content if isinstance(b, dict) and b.get("type") == "text")


def _call(tool: BaseTool | None, name: str, args: dict) -> tuple[str, str | None]:
    if tool is None:
        return f"Error: There is no tool named '{name}'", "unknown tool"
    try:
        return str(tool.invoke(args)), None
    except Exception as e:  # a wrong argument must reach the model, not end the task
        return f"Error: {e}", str(e)


def run_agent(
    agent: AgentSpec,
    llm: BaseChatModel,
    description: str,
    expected_output: str,
    on_step: Callable[[ToolStep], None] = lambda step: None,
    before_call: Callable[[int], None] = lambda characters: None,
    is_aborted: Callable[[], bool] = lambda: False,
) -> AgentRun:
    tools = {t.name: t for t in agent.tools}
    model = llm.bind_tools(agent.tools) if tools else llm
    run = AgentRun("", 0, 0, 0)

    def ask(state: MessagesState):
        if is_aborted():
            raise Aborted("Stopped by the user")
        before_call(sum(len(str(m.content)) for m in state["messages"]))
        answer = model.invoke(state["messages"])
        usage = answer.usage_metadata or {}
        run.model_calls += 1
        run.input_tokens += usage.get("input_tokens", 0)
        run.output_tokens += usage.get("output_tokens", 0)
        if not (answer.tool_calls or answer.invalid_tool_calls):
            run.text = raw_text(answer).strip()
            on_step(ToolStep("final_answer", {}, run.text, input_tokens=usage.get("input_tokens"), output_tokens=usage.get("output_tokens")))
        return {"messages": [answer]}

    def use_tools(state: MessagesState):
        answer = state["messages"][-1]
        usage = answer.usage_metadata or {}
        thought = raw_text(answer).strip() or None
        results = []
        for call in answer.tool_calls:
            if is_aborted():
                raise Aborted("Stopped by the user")
            start = time.time()
            result, error = _call(tools.get(call["name"]), call["name"], call["args"])
            on_step(ToolStep(
                call["name"], call["args"], result, thought, int((time.time() - start) * 1000), error,
                usage.get("input_tokens"), usage.get("output_tokens"),
            ))
            usage, thought = {}, None
            results.append(ToolMessage(result, tool_call_id=call["id"], status="error" if error else "success"))
        for call in answer.invalid_tool_calls:
            results.append(ToolMessage(f"Error: The arguments are not valid JSON: {call['error']}", tool_call_id=call["id"], status="error"))
        return {"messages": results}

    def after_model(state: MessagesState):
        answer = state["messages"][-1]
        if not (answer.tool_calls or answer.invalid_tool_calls):
            return END
        if run.model_calls >= agent.max_steps:
            run.text = f"Agent stopped due to iteration limit ({agent.max_steps} model calls)."
            return END
        return "tools"

    graph = StateGraph(MessagesState)
    graph.add_node("model", ask)
    graph.add_node("tools", use_tools)
    graph.add_edge(START, "model")
    graph.add_conditional_edges("model", after_model, ["tools", END])
    graph.add_edge("tools", "model")
    graph.compile().invoke(
        {"messages": [SystemMessage(agent.prompt), HumanMessage(f"{description}\n\nExpected result: {expected_output}")]},
        {"recursion_limit": 2 * agent.max_steps + 2},
    )
    return run
