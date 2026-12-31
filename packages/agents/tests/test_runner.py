"""The agent loop, with a model that follows a script."""
import asyncio

import pytest
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.tools import tool

from src import main
from src.agents import create_coder_agent, create_cto_agent, create_qa_agent
from src.agents.base import AgentSpec
from src.runner import Aborted, run_agent


class Scripted(BaseChatModel):
    answers: list
    seen: list = []

    @property
    def _llm_type(self):
        return "scripted"

    def bind_tools(self, tools, **kwargs):
        return self

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        self.seen.append(messages)
        answer = self.answers[min(len(self.seen), len(self.answers)) - 1]
        # a server gives every answer its own id; LangGraph replaces a message with the same one
        return ChatResult(generations=[ChatGeneration(message=answer.model_copy(update={"id": None}))])


def usage(i, o):
    return {"input_tokens": i, "output_tokens": o, "total_tokens": i + o}


def call(name, args, id="1", text="", tokens=(10, 5)):
    return AIMessage(text, tool_calls=[{"name": name, "args": args, "id": id}], usage_metadata=usage(*tokens))


@tool
def add(a: int, b: int) -> int:
    """Add two numbers."""
    return a + b


AGENT = AgentSpec("Tester", "You test.", [add], max_steps=4)


def test_it_calls_the_tool_and_answers():
    steps = []
    llm = Scripted(answers=[call("add", {"a": 2, "b": 3}, text="Adding."), AIMessage("It is 5", usage_metadata=usage(20, 7))])
    run = run_agent(AGENT, llm, "Add 2 and 3.", "The sum", on_step=steps.append)
    assert (run.text, run.model_calls, run.input_tokens, run.output_tokens) == ("It is 5", 2, 30, 12)
    assert [(s.action, s.result, s.thought, s.output_tokens) for s in steps] == [("add", "5", "Adding.", 5), ("final_answer", "It is 5", None, 7)]
    assert "Add 2 and 3." in llm.seen[0][1].content and "The sum" in llm.seen[0][1].content
    assert isinstance(llm.seen[1][-1], ToolMessage)


def test_two_tools_at_once_count_their_tokens_once():
    steps = []
    both = AIMessage("", usage_metadata=usage(10, 5), tool_calls=[
        {"name": "add", "args": {"a": 1, "b": 1}, "id": "1"}, {"name": "add", "args": {"a": 2, "b": 2}, "id": "2"}])
    run = run_agent(AGENT, Scripted(answers=[both, AIMessage("done")]), "x", "y", on_step=steps.append)
    assert [(s.result, s.output_tokens) for s in steps[:2]] == [("2", 5), ("4", None)]
    assert run.output_tokens == 5


@pytest.mark.parametrize("bad", [
    call("add", {"a": "two"}),
    call("fly", {}),
    AIMessage("", invalid_tool_calls=[{"name": "add", "args": "{oops", "id": "1", "error": "bad JSON"}]),
])
def test_a_wrong_call_goes_back_to_the_model(bad):
    llm = Scripted(answers=[bad, AIMessage("sorry")])
    assert run_agent(AGENT, llm, "x", "y").text == "sorry"
    reply = llm.seen[1][-1]
    assert isinstance(reply, ToolMessage) and reply.status == "error" and reply.content.startswith("Error")


def test_it_stops_a_model_that_never_ends():
    run = run_agent(AGENT, Scripted(answers=[call("add", {"a": 1, "b": 1})]), "x", "y")
    assert run.model_calls == 4 and "iteration limit" in run.text


def test_the_user_can_stop_it():
    llm = Scripted(answers=[call("add", {"a": 1, "b": 1})])
    with pytest.raises(Aborted):
        run_agent(AGENT, llm, "x", "y", is_aborted=lambda: len(llm.seen) >= 2)
    assert len(llm.seen) == 2


def test_claude_blocks_become_text():
    answer = AIMessage([{"type": "thinking", "thinking": "hm"}, {"type": "text", "text": "Fine."}])
    assert run_agent(AGENT, Scripted(answers=[answer]), "x", "y").text == "Fine."


@pytest.mark.parametrize("create", [create_coder_agent, create_qa_agent, create_cto_agent])
def test_every_tool_has_a_name_the_servers_accept(create):
    for t in create(use_mcp=False).tools:
        assert t.name.replace("_", "").isalnum() and t.description
        assert t.args, t.name


def test_a_stop_for_a_task_that_is_not_here_is_not_kept():
    """Otherwise a later retry of that task would stop at once."""
    answer = asyncio.run(main.abort_execution(main.AbortRequest(task_id="gone")))
    assert answer["aborted"] is False and "gone" not in main._aborted


def test_a_running_task_stops_and_can_run_again(monkeypatch):
    llm = Scripted(answers=[call("add", {"a": 1, "b": 1})])
    monkeypatch.setattr(main, "get_model", lambda *a: ("lm_studio/test", llm))
    monkeypatch.setattr(main, "get_agent", lambda *a, **k: AGENT)
    monkeypatch.setattr(main.ExecutionLogger, "log_step", lambda self, **k: asyncio.run(main.abort_execution(main.AbortRequest(task_id="t"))))
    monkeypatch.setattr(main.ExecutionLogger, "flush_buffer", lambda self: None)
    result = main.execute_task(main.ExecuteRequest(task_id="t", agent_id="coder-01", task_description="x"))
    assert not result.success and len(llm.seen) == 1
    assert not main._aborted and not main._active
