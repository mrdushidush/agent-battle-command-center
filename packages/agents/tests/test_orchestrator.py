"""Who plans a mission and who reviews it, against servers that are not there."""
import json

import anthropic
import httpx2
import pytest
from langchain_core.messages import AIMessage

from src import orchestrator
from src.config import settings

PLAN = 'Sure: [{"title": "Add", "description": "d", "file_name": "tasks/add.py", "validation_command": "python -c \\"1\\"", "complexity": 2}]'
DONE = [{"title": "Add", "file_name": "tasks/add.py", "code": "def add(a, b): ...", "validation_passed": True}]


def review(score=9, severity=None):
    findings = [{"severity": severity, "file": "tasks/add.py", "issue": "i", "suggestion": "s"}] if severity else []
    return json.dumps({"score": score, "summary": "ok", "findings": findings})


@pytest.fixture
def claude(monkeypatch):
    """Answers every request with a thinking block and then `claude.text`."""
    class Claude:
        text = ""
        stop_reason = "end_turn"

        def __init__(self):
            self.requests = []

        def __call__(self, request):
            body = json.loads(request.content)
            self.requests.append(body)
            return httpx2.Response(200, json={
                "id": "m", "type": "message", "role": "assistant", "model": body["model"],
                "stop_reason": self.stop_reason, "stop_sequence": None, "usage": {"input_tokens": 100, "output_tokens": 20},
                "content": [{"type": "thinking", "thinking": "", "signature": "x"}, {"type": "text", "text": self.text}],
            })

    fake = Claude()
    client = anthropic.Anthropic(api_key="test", http_client=httpx2.Client(transport=httpx2.MockTransport(fake)))
    monkeypatch.setattr(orchestrator, "_client", client)
    return fake


@pytest.fixture
def planner(monkeypatch):
    """Records which model the planner asked for, and answers with `planner.text`."""
    class Planner:
        text = ""
        asked = None

        def get_model(self, use_claude, model=None, remote_ollama_url=None):
            self.asked = (use_claude, model)
            return "name", self

        def invoke(self, messages):
            return AIMessage(self.text)

    fake = Planner()
    monkeypatch.setattr(orchestrator, "get_model", fake.get_model)
    return fake


def test_with_lm_studio_the_local_model_plans_and_asks(monkeypatch, claude, planner):
    monkeypatch.setattr(settings, "LMSTUDIO_URL", "http://lmstudio.test/v1")
    planner.text = PLAN
    assert orchestrator.decompose_prompt("add two numbers", "python", None)[0]["file_name"] == "tasks/add.py"
    assert planner.asked == (False, None)

    planner.text = '```json\n{"questions": ["Which language?"]}\n```'
    assert orchestrator.clarify_intent("an app")["questions"] == ["Which language?"]
    assert claude.requests == []


def test_without_it_claude_plans(monkeypatch, planner):
    monkeypatch.setattr(settings, "LMSTUDIO_URL", "")
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", "")
    with pytest.raises(ValueError, match="No planner"):
        orchestrator.clarify_intent("an app")
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", "test")
    planner.text = '{}'
    assert orchestrator.clarify_intent("an app") == {"questions": []}
    assert planner.asked == (True, "claude-sonnet-5-6")


def test_claude_reviews(claude):
    claude.text = review()
    result = orchestrator.review_results("add two numbers", DONE)
    assert (result["approved"], result["score"], result["findings"]) == (True, 9, [])
    assert result["usage"] == {"model": "claude-sonnet-5-6", "input_tokens": 100, "output_tokens": 20}

    request = claude.requests[0]
    assert "def add(a, b)" in request["messages"][0]["content"]
    assert request["output_config"]["effort"] == "medium" and request["output_config"]["format"]["type"] == "json_schema"
    assert request["fallbacks"] == "default"
    # the current API refuses these
    assert not {"temperature", "top_p", "top_k", "tool_choice"} & set(request)


@pytest.mark.parametrize("answer, passed", [(review(5), True), (review(9, "critical"), True), (review(9), False)])
def test_a_low_score_a_critical_finding_or_a_failed_check_is_not_approved(claude, answer, passed):
    claude.text = answer
    assert orchestrator.review_results("add", [{**DONE[0], "validation_passed": passed}])["approved"] is False


def test_no_answer_is_not_a_review(monkeypatch, claude):
    claude.text, claude.stop_reason = review(), "refusal"
    with pytest.raises(ValueError, match="Not reviewed"):
        orchestrator.review_results("add", DONE)

    monkeypatch.setattr(orchestrator, "_client", None)
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", "")
    with pytest.raises(ValueError, match="Not reviewed: ANTHROPIC_API_KEY is not set"):
        orchestrator.review_results("add", DONE)
