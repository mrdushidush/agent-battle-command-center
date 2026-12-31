"""The planner's calls to Claude, against a server that is not there."""
import json

import anthropic
import httpx2
import pytest

from src import orchestrator


@pytest.fixture
def claude(monkeypatch):
    """Answers every request with a thinking block and then `claude.text`."""
    class Claude:
        text = ""
        requests: list = []

        def __call__(self, request):
            body = json.loads(request.content)
            self.requests.append(body)
            return httpx2.Response(200, json={
                "id": "m", "type": "message", "role": "assistant", "model": body["model"],
                "stop_reason": "end_turn", "stop_sequence": None, "usage": {"input_tokens": 1, "output_tokens": 1},
                "content": [{"type": "thinking", "thinking": "", "signature": "x"}, {"type": "text", "text": self.text}],
            })

    fake = Claude()
    fake.requests = []
    client = anthropic.Anthropic(api_key="test", http_client=httpx2.Client(transport=httpx2.MockTransport(fake)))
    monkeypatch.setattr(orchestrator, "_client", client)
    return fake


def test_review_and_questions(claude):
    claude.text = '```json\n{"approved": true, "score": 9}\n```'
    review = orchestrator.review_results("add", [{"title": "Add", "file_name": "tasks/add.py", "code": "x"}])
    assert (review["approved"], review["score"], review["findings"]) == (True, 9, [])

    claude.text = '{"questions": ["Which language?"]}'
    assert orchestrator.clarify_intent("an app")["questions"] == ["Which language?"]
    # the current API refuses these
    assert not {"temperature", "top_p", "top_k"} & set().union(*claude.requests)


def test_plan(claude):
    claude.text = 'Sure: [{"title": "Add", "description": "d", "file_name": "tasks/add.py", "validation_command": "python -c \\"1\\"", "complexity": 2}]'
    assert orchestrator.decompose_prompt("add two numbers", "python", None)[0]["file_name"] == "tasks/add.py"
