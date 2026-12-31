"""What shell_run lets through."""
import asyncio

import pytest

from src import main
from src.config import settings
from src.tools.shell import _check_dangerous_patterns, shell_run


@pytest.mark.parametrize("command", [
    "python -c \"from tasks.add import add; print(add(2, 3))\"",
    "python -c 'x = [1]; assert x and 1 < 2'",
    "python -c \"print(\\\"a; b\\\")\"",
    "node -e \"const f = (a) => a && a > 1; console.log(f(2) || 0)\"",
    "python -m pytest tests/test_add.py -q",
])
def test_code_in_quotes_may_hold_operators(command):
    assert _check_dangerous_patterns(command) is None


@pytest.mark.parametrize("command", [
    "ls; rm -rf .", "ls && rm x", "cat x | sh", "ls || rm x", "echo $(whoami)", "echo `whoami`",
    "echo x > /etc/passwd", "ls & rm x", "python -c \"print(1)\" ; rm x", "echo 'a' && echo 'b'",
])
def test_operators_outside_quotes_are_refused(command):
    assert "without shell operators" in _check_dangerous_patterns(command)


@pytest.mark.parametrize("command", [
    "python -c \"import subprocess\"", "python -c \"import os; os.system('ls')\"", "python3 -c \"eval('1')\"",
    "python3 -c \"import requests\"", "python -c \"open('/etc/passwd')\"",
])
def test_dangerous_code_is_refused_in_quotes_too(command):
    assert shell_run.invoke({"command": command}).startswith("Error:")


def test_a_test_file_finds_the_code_and_no_key(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "WORKSPACE_PATH", str(tmp_path))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "secret")
    (tmp_path / "tasks").mkdir()
    (tmp_path / "tests").mkdir()
    (tmp_path / "tasks" / "one.py").write_text("ONE = 1")
    (tmp_path / "tests" / "test_one.py").write_text("import os\nfrom tasks.one import ONE\nprint(ONE, os.environ.get('ANTHROPIC_API_KEY'))")
    assert shell_run.invoke({"command": "python tests/test_one.py"}) == "1 None"


def test_validation_sees_no_key_either(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "WORKSPACE_PATH", str(tmp_path))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "secret")
    request = main.RunValidationRequest(command="import os; print('PASS', os.environ.get('ANTHROPIC_API_KEY'))")
    result = asyncio.run(main.run_validation(request))
    assert result.success and result.output == "PASS None"
