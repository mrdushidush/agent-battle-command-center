import os
import threading
import time
import uuid

from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from src.agents import create_coder_agent, create_cto_agent, create_qa_agent
from src.agents.base import AgentSpec
from src.auth import require_api_key
from src.chat import ChatRequest, ChatResponse, chat_stream, chat_sync
from src.config import settings
from src.models import check_local_available, check_ollama_available, get_model, local_model_name
from src.monitoring import ActionHistory, ExecutionLogger, rate_limiter
from src.orchestrator import clarify_intent, decompose_prompt, review_results
from src.runner import Aborted, ToolStep, run_agent
from src.schemas.output import parse_agent_output
from src.tools.shell import program_env

# The Node API, inside the Docker network
API_URL = "http://api:3001"

# The loop detection and the tools' context are shared by the whole process, so
# tasks run one after the other. /health and /execute/abort answer meanwhile.
_one_task_at_a_time = threading.Lock()
_active: set[str] = set()  # tasks that run or wait for their turn
_aborted: set[str] = set()


app = FastAPI(
    title="ABCC Agents Service",
    description="AI Agent executor service for Agent Battle Command Center",
    version="1.0.0",
)

# Every route but /health needs the API key. There is deliberately no CORS
# middleware: the API server is the only caller, and no browser should reach
# this service directly.
app.middleware("http")(require_api_key)



# ── Orchestration request/response models ────────────────────────────────────

class DecomposeRequest(BaseModel):
    prompt: str
    language: str = "python"
    context: str | None = None


class ReviewRequest(BaseModel):
    prompt: str
    subtasks: list[dict]


class ClarifyRequest(BaseModel):
    prompt: str


class ExecuteRequest(BaseModel):
    task_id: str
    agent_id: str
    task_description: str | None = None
    expected_output: str | None = None
    use_claude: bool = True
    model: str | None = None
    allow_fallback: bool = True
    step_by_step: bool = False
    env: dict[str, str] | None = None  # Optional environment variables for this execution


class ExecuteResponse(BaseModel):
    success: bool
    execution_id: str
    output: str | None = None
    error: str | None = None
    metrics: dict | None = None




class AbortRequest(BaseModel):
    task_id: str


class ValidateSyntaxRequest(BaseModel):
    code: str
    language: str


class ValidateSyntaxResponse(BaseModel):
    result: str  # "OK" or error message


class RunValidationRequest(BaseModel):
    command: str       # e.g. "from tasks.c1_double import double; assert double(5)==10; print('PASS')"
    language: str = "python"
    timeout: int = 15


class RunValidationResponse(BaseModel):
    success: bool      # returncode == 0 AND "PASS" in stdout
    output: str        # stdout or stderr
    exit_code: int


def get_agent(agent_type: str, use_mcp: bool = True) -> AgentSpec:
    """Get the agent for a type or an agent id (coder, qa, cto).

    use_mcp: whether to enable MCP tools (only Claude can handle the extra context)
    """
    create = {"coder": create_coder_agent, "qa": create_qa_agent, "cto": create_cto_agent}
    kind = next((k for k in create if k in agent_type.lower()), "coder")
    return create[kind](use_mcp=use_mcp)


def get_model_tier(model: str) -> str:
    """Get the model tier from a model name for rate limiting."""
    if not model:
        return "sonnet"  # Default tier
    model_lower = model.lower()
    if "haiku" in model_lower:
        return "haiku"
    if "sonnet" in model_lower:
        return "sonnet"
    if "opus" in model_lower:
        return "opus"
    if "grok" in model_lower or "xai" in model_lower:
        return "grok"
    if "ollama" in model_lower or model_lower.startswith("lm_studio/"):
        return "ollama"  # The free local tier, not rate limited
    return "sonnet"  # Default to sonnet tier


# Cost rates per million tokens (USD) - mirrors costCalculator.ts
COST_RATES = {
    "ollama": {"input": 0, "output": 0},
    "grok": {"input": 5, "output": 15},  # xAI grok-code-fast-1 pricing (estimated)
    "haiku": {"input": 0.10, "output": 0.50},  # Haiku 5.5
    "sonnet": {"input": 2, "output": 10},  # Sonnet 5.6
    "opus": {"input": 4, "output": 20},  # Opus 5.6
}


def calculate_api_credits(model_tier: str, input_tokens: int, output_tokens: int) -> float:
    """Calculate API cost in USD from token usage and model tier."""
    rates = COST_RATES.get(model_tier, COST_RATES["sonnet"])
    input_cost = (input_tokens / 1_000_000) * rates["input"]
    output_cost = (output_tokens / 1_000_000) * rates["output"]
    return round(input_cost + output_cost, 6)


@app.post("/execute", response_model=ExecuteResponse)
def execute_task(request: ExecuteRequest) -> ExecuteResponse:
    """Execute a task with the specified agent."""
    # A plain function: FastAPI runs it in a thread, so the service stays reachable
    _active.add(request.task_id)
    try:
        with _one_task_at_a_time:
            return _execute(request)
    finally:
        _active.discard(request.task_id)
        _aborted.discard(request.task_id)


def _execute(request: ExecuteRequest) -> ExecuteResponse:
    execution_id = str(uuid.uuid4())
    start_time = time.time()

    def elapsed_ms() -> int:
        return int((time.time() - start_time) * 1000)

    try:
        ActionHistory.reset()

        remote_url = (request.env or {}).get("OLLAMA_API_BASE")
        if settings.LMSTUDIO_URL:
            # Claude only reviews, unless someone picked it for this agent
            use_claude = "claude" in (request.model or "")
        else:
            use_claude = request.use_claude or "cto" in request.agent_id.lower()  # the CTO needs Claude
        model_name, llm = get_model(use_claude, request.model, remote_url)
        tier = get_model_tier(model_name)
        agent = get_agent(request.agent_id, use_mcp=use_claude and settings.USE_MCP)
        print(f"🚀 {request.agent_id} starts task {request.task_id} with {model_name} ({execution_id})")

        # The MCP and CTO tools read these
        os.environ["CURRENT_AGENT_ID"] = request.agent_id
        os.environ["CURRENT_TASK_ID"] = request.task_id

        logger = ExecutionLogger(request.task_id, request.agent_id, API_URL, model_name)

        def log(step: ToolStep) -> None:
            logger.log_step(
                action=step.action,
                action_input=step.input,
                observation=step.result[:4000],
                thought=step.thought,
                duration_ms=step.duration_ms,
                is_loop="Loop detected" in step.result,
                error_trace=step.error,
                input_tokens=step.input_tokens,
                output_tokens=step.output_tokens,
            )
            if tier != "ollama" and step.output_tokens:
                rate_limiter.record_usage(tier, step.input_tokens or 0, step.output_tokens)

        def wait_for_rate_limit(characters: int) -> None:
            if tier != "ollama":  # the local tier has no limit
                rate_limiter.wait_for_capacity(tier, characters // 4)

        run = run_agent(
            agent, llm,
            request.task_description or "Complete the assigned task.",
            request.expected_output or "Task completed successfully with all requirements met.",
            on_step=log,
            before_call=wait_for_rate_limit,
            is_aborted=lambda: request.task_id in _aborted,
        )
        logger.flush_buffer()

        output = parse_agent_output(raw_output=run.text, task_id=request.task_id, api_url=API_URL)
        print(
            f"🏁 {output.status} in {elapsed_ms() / 1000:.1f} s: {output.summary} "
            f"({run.model_calls} model calls, {run.input_tokens} tokens in, {run.output_tokens} out)"
        )
        return ExecuteResponse(
            success=output.success,
            execution_id=execution_id,
            output=output.model_dump_json(indent=2),
            metrics={
                "time_spent_ms": elapsed_ms(),
                "api_credits_used": calculate_api_credits(tier, run.input_tokens, run.output_tokens),
                "iterations": 1,
                "input_tokens": run.input_tokens,
                "output_tokens": run.output_tokens,
            },
        )

    except Exception as e:
        print(f"❌ {'Stopped' if isinstance(e, Aborted) else 'Failed'} after {elapsed_ms() / 1000:.1f} s: {e}")
        return ExecuteResponse(
            success=False,
            execution_id=execution_id,
            error=str(e),
            metrics={"time_spent_ms": elapsed_ms(), "api_credits_used": 0, "iterations": 0},
        )


@app.post("/validate-syntax", response_model=ValidateSyntaxResponse)
async def validate_syntax(request: ValidateSyntaxRequest):
    """Validate code syntax using the validate_syntax tool."""
    try:
        from src.tools.code_validation import validate_syntax as validate_tool
        result = validate_tool._run(request.code, request.language)
        return ValidateSyntaxResponse(result=result)
    except Exception as e:
        return ValidateSyntaxResponse(result=f"Validation error: {str(e)}")


@app.post("/run-validation", response_model=RunValidationResponse)
async def run_validation(request: RunValidationRequest):
    """Run a validation command in the workspace to verify task output."""
    import subprocess as sp

    # If command already starts with a binary (go run, php, python, node, tsx),
    # treat it as a full command and just split it. Otherwise, wrap it with
    # the appropriate -c/-e flag for the detected language.
    command = request.command.strip()
    first_word = command.split()[0] if command else ""
    full_command_prefixes = ("go", "php", "python", "python3", "node", "tsx")

    if first_word in full_command_prefixes:
        import shlex
        cmd = shlex.split(command)
    else:
        lang = request.language.lower()
        if lang == "python":
            cmd = ["python3", "-c", command]
        elif lang in ("javascript", "js"):
            cmd = ["node", "-e", command]
        elif lang in ("typescript", "ts"):
            cmd = ["tsx", "-e", command]
        elif lang == "php":
            cmd = ["php", "-r", command]
        elif lang == "go":
            cmd = ["go", "run", command]
        else:
            return RunValidationResponse(
                success=False,
                output=f"Unsupported language: {request.language}",
                exit_code=-1,
            )

    try:
        result = sp.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=request.timeout,
            cwd=settings.WORKSPACE_PATH,
            env=program_env(),
        )

        output = result.stdout
        if result.stderr:
            output += ("\n" if output else "") + result.stderr

        success = result.returncode == 0 and "PASS" in result.stdout

        return RunValidationResponse(
            success=success,
            output=output.strip()[:5000],  # Cap output size
            exit_code=result.returncode,
        )
    except sp.TimeoutExpired:
        return RunValidationResponse(
            success=False,
            output=f"Validation timed out after {request.timeout}s",
            exit_code=-1,
        )
    except Exception as e:
        return RunValidationResponse(
            success=False,
            output=f"Validation error: {str(e)}",
            exit_code=-1,
        )


@app.post("/execute/abort")
async def abort_execution(request: AbortRequest):
    """Stop a task before its next model or tool call. A task that is not here is left alone,
    so that a later retry of it can run."""
    active = request.task_id in _active
    if active:
        _aborted.add(request.task_id)
    return {"aborted": active, "task_id": request.task_id}


@app.post("/chat")
async def chat(request: ChatRequest):
    """Chat endpoint with optional streaming."""
    try:
        if request.stream:
            return StreamingResponse(
                chat_stream(request),
                media_type="text/event-stream",
                headers={
                    "Cache-Control": "no-cache",
                    "Connection": "keep-alive",
                    "X-Accel-Buffering": "no",
                },
            )
        else:
            response = chat_sync(request)
            return response
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# Plain functions: a model call takes a while, and the service must stay reachable
@app.post("/orchestrate/decompose")
def orchestrate_decompose(request: DecomposeRequest):
    """Decompose a user prompt into atomic subtasks."""
    try:
        subtasks = decompose_prompt(request.prompt, request.language, request.context)
        return {"success": True, "subtasks": subtasks}
    except Exception as e:
        return {"success": False, "error": str(e), "subtasks": []}


@app.post("/orchestrate/review")
def orchestrate_review(request: ReviewRequest):
    """Review completed subtask results against original prompt."""
    try:
        result = review_results(request.prompt, request.subtasks)
        return {"success": True, "review": result}
    except Exception as e:
        return {"success": False, "error": str(e), "review": {"approved": False, "score": 0, "summary": str(e), "findings": []}}


@app.post("/orchestrate/clarify")
def orchestrate_clarify(request: ClarifyRequest):
    """Generate clarifying questions for a user request."""
    try:
        result = clarify_intent(request.prompt)
        return {"success": True, "questions": result.get("questions", [])}
    except Exception as e:
        return {"success": False, "error": str(e), "questions": []}


@app.get("/health")
def health():
    """Health check endpoint."""
    return {
        "status": "ok",
        "ollama": check_local_available(),  # the local tier, whichever server is behind it
        "local_model": local_model_name(),
        "claude": bool(settings.ANTHROPIC_API_KEY),
        "grok": bool(settings.XAI_API_KEY),
        "remote_ollama": bool(settings.REMOTE_OLLAMA_URL) and check_ollama_available(settings.REMOTE_OLLAMA_URL),
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "src.main:app",
        host=settings.API_HOST,
        port=settings.API_PORT,
        reload=True,
    )
