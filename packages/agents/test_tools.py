#!/usr/bin/env python3
"""Try the coder agent with the local model: python test_tools.py"""

from pathlib import Path

from src.agents import create_coder_agent
from src.config import settings
from src.models import get_model
from src.runner import run_agent

if __name__ == "__main__":
    name, llm = get_model(use_claude=False)
    print("Model:", name)
    run = run_agent(
        create_coder_agent(), llm,
        "Create a file called hello.txt in the workspace with the content 'Hello World from ABCC!'.", "The file exists",
        on_step=lambda step: print(f"  {step.action} {step.input} -> {step.result[:100]}"),
    )
    file = Path(settings.WORKSPACE_PATH) / "hello.txt"
    print("PASS" if file.exists() and "Hello World from ABCC!" in file.read_text() else "FAIL", f"({run.model_calls} model calls)")
