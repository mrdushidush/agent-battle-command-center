from src.agents.base import AgentSpec, get_tools_for_agent


def create_cto_agent(use_mcp: bool | None = None) -> AgentSpec:
    """Create a CTO agent for strategic oversight (uses Claude only)."""
    return AgentSpec(
        role="Chief Technology Officer",
        prompt="""CTO supervisor. Do NOT write code. Decompose tasks, review code, debug via logs.
Decomposition: one subtask = one file, one function. Always include validation_command.
Use create_subtask then complete_decomposition when done.""",
        tools=get_tools_for_agent("cto", use_mcp=use_mcp),
        max_steps=20,
    )
