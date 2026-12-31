import os
import subprocess
import shlex
import re
from langchain_core.tools import BaseTool
from src.config import settings
from src.monitoring import ActionHistory, ActionLoopDetected


ALLOWED_COMMANDS = [
    "ls", "cat", "head", "tail", "grep", "find", "wc",
    "python", "python3", "pip", "npm", "node", "npx", "tsx", "pnpm", "php",
    "git", "echo", "pwd", "mkdir", "touch",
    "pytest", "jest", "vitest", "cargo", "go",
]

BLOCKED_COMMANDS = [
    "rm", "rmdir", "mv", "cp",  # Destructive operations need explicit approval
    "sudo", "su", "chmod", "chown",
    "curl", "wget", "ssh", "scp",
    "kill", "pkill", "killall",
]

# Shell operators. The command runs without a shell, so they would do nothing;
# the error tells the agent. Quoted text is code for the program and may hold
# them: python -c "from tasks.add import add; print(add(1, 2))"
SHELL_OPERATORS = [
    r';',                # Command chaining with semicolon
    r'\|',               # Piping to another command, OR chaining
    r'&',                # AND chaining, background
    r'\$\(',             # Command substitution $(...)
    r'`',                # Backtick command substitution
    r'[<>]',             # Redirects
]

QUOTED = re.compile(r"""'[^']*'|"(?:\\.|[^"\\])*\"""", re.DOTALL)

# Dangerous anywhere in the command, quoted or not
DANGEROUS_PATTERNS = [
    r'\beval\b',         # eval command
    r'\bexec\b',         # exec command
    r'\bsource\b',       # source command
    r'\b__import__\b',   # Python import exploit
    r'\bos\.system\b',   # os.system in python -c
    r'\bsubprocess\b',   # subprocess in python -c
    r'\bos\.popen\b',    # os.popen in python -c
    r'\bos\.exec',       # os.exec* in python -c
    r'\bcommands\.',     # commands module (deprecated but dangerous)
    r'\bpty\.',          # pty module
    r'\bsocket\.',       # socket operations
]


def _check_dangerous_patterns(command: str) -> str | None:
    """Check for shell injection patterns. Returns error message if found, None if safe."""
    outside_quotes = QUOTED.sub("''", command)
    if any(re.search(p, outside_quotes) for p in SHELL_OPERATORS):
        return "Error: One program per call, without shell operators (; && | > cd). Commands already run in the workspace. Code belongs in quotes, as in python -c \"...\"."
    if any(re.search(p, command, re.IGNORECASE) for p in DANGEROUS_PATTERNS):
        return "Error: Command contains potentially dangerous pattern. System calls are not allowed for security."
    return None


def _validate_python_code(args: list[str]) -> str | None:
    """Additional validation for python -c commands."""
    if len(args) < 3:
        return None

    # Check if this is a python -c command
    if args[1] == '-c':
        code = args[2] if len(args) > 2 else ""

        # Check for dangerous imports/calls in the Python code
        dangerous_python = [
            r'\bos\s*\.\s*system',
            r'\bos\s*\.\s*popen',
            r'\bos\s*\.\s*exec',
            r'\bsubprocess',
            r'\b__import__',
            r'\beval\s*\(',
            r'\bexec\s*\(',
            r'\bopen\s*\([^)]*[\'\"]/(?!app/workspace)',  # open() with absolute path outside workspace
            r'\bcompile\s*\(',
            r'\bsocket\b',
            r'\bpty\b',
            r'\brequests\b',
            r'\burllib\b',
            r'\bhttplib\b',
        ]

        for pattern in dangerous_python:
            if re.search(pattern, code, re.IGNORECASE):
                return "Error: Python code contains restricted operation for security. Avoid os.system, subprocess, eval, exec, and network operations."

    return None


def _validate_node_code(args: list[str]) -> str | None:
    """Additional validation for node -e / tsx -e commands."""
    if len(args) < 3:
        return None

    if args[1] != '-e':
        return None

    code = args[2] if len(args) > 2 else ""

    dangerous_node = [
        r"\brequire\s*\(\s*['\"]child_process['\"]",
        r"\brequire\s*\(\s*['\"]fs['\"]",
        r"\brequire\s*\(\s*['\"]net['\"]",
        r"\brequire\s*\(\s*['\"]http['\"]",
        r"\brequire\s*\(\s*['\"]https['\"]",
        r"\brequire\s*\(\s*['\"]dgram['\"]",
        r"\brequire\s*\(\s*['\"]cluster['\"]",
        r"\bprocess\.exit\b",
        r"\bprocess\.env\b",
        r"\bimport\s*\(\s*['\"]child_process['\"]",
        r"\bimport\s*\(\s*['\"]fs['\"]",
        r"\bfrom\s+['\"]child_process['\"]",
        r"\bfrom\s+['\"]fs['\"]",
    ]

    for pattern in dangerous_node:
        if re.search(pattern, code, re.IGNORECASE):
            return "Error: Node.js code contains restricted module. Use the file_read/file_write tools instead of fs, and avoid child_process, net, http, and process.exit."

    return None


def _validate_go_code(args: list[str]) -> str | None:
    """Additional validation for go run commands. Reads source file to check for dangerous imports."""
    if len(args) < 3:
        return None

    if args[1] != 'run':
        return None

    filepath = args[2]

    # Read the Go source file and check for dangerous imports
    full_path = os.path.join(settings.WORKSPACE_PATH, filepath) if not os.path.isabs(filepath) else filepath
    try:
        with open(full_path, 'r', encoding='utf-8') as f:
            code = f.read()
    except FileNotFoundError:
        return None  # Let go run produce its own error

    dangerous_go_imports = [
        r'"os/exec"',
        r'"syscall"',
        r'"net"',
        r'"net/http"',
        r'"net/smtp"',
        r'"net/rpc"',
        r'"plugin"',
    ]

    for pattern in dangerous_go_imports:
        if re.search(pattern, code):
            return "Error: Go code contains restricted import. Avoid os/exec, syscall, net, and net/http for security."

    return None


def _validate_php_code(args: list[str]) -> str | None:
    """Additional validation for php -r commands."""
    if len(args) < 3:
        return None

    if args[1] != '-r':
        return None

    code = args[2] if len(args) > 2 else ""

    dangerous_php = [
        r'\bsystem\s*\(',
        r'\bexec\s*\(',
        r'\bshell_exec\s*\(',
        r'\bpassthru\s*\(',
        r'\bproc_open\s*\(',
        r'\bpopen\s*\(',
        r'\bfopen\s*\(',
        r'\bfile_get_contents\s*\(',
        r'\bfile_put_contents\s*\(',
        r'\beval\s*\(',
        r'\bcurl_exec\s*\(',
        r'\bsocket_create\s*\(',
        r'\bfsockopen\s*\(',
    ]

    for pattern in dangerous_php:
        if re.search(pattern, code, re.IGNORECASE):
            return "Error: PHP code contains restricted function. Avoid system(), exec(), shell_exec(), fopen(), eval(), and network functions for security."

    return None


def program_env() -> dict[str, str]:
    """What the agent's programs get to see: not the API keys of this service.
    PYTHONPATH lets a file in tests/ import from tasks/."""
    keep = ("PATH", "HOME", "LANG", "TMPDIR", "SYSTEMROOT")
    return {k: os.environ[k] for k in keep if k in os.environ} | {
        "PYTHONPATH": settings.WORKSPACE_PATH,
        "PYTHONDONTWRITEBYTECODE": "1",
    }


class ShellRunTool(BaseTool):
    name: str = "shell_run"
    description: str = "Run one program in the workspace, without a shell. Allowed: python, node, tsx, go, php, pytest, ls, grep, find, mkdir. Example: python -c \"from tasks.add import add; print(add(1, 2))\""

    def _run(self, command: str) -> str:
        try:
            # Register action and check for loops
            ActionHistory.register_action("shell_run", {"command": command})

            # Check for dangerous shell patterns BEFORE parsing
            danger_check = _check_dangerous_patterns(command)
            if danger_check:
                return danger_check

            # Parse command safely
            try:
                parts = shlex.split(command)
            except ValueError as e:
                return f"Error: Invalid command syntax - {str(e)}"

            if not parts:
                return "Error: Empty command"

            cmd_name = parts[0]

            # Check if command is blocked
            if cmd_name in BLOCKED_COMMANDS:
                return f"Error: Command '{cmd_name}' is not allowed for safety reasons"

            # Check if command is in allowed list
            if cmd_name not in ALLOWED_COMMANDS:
                return f"Error: Command '{cmd_name}' is not in the allowed list. Allowed: {', '.join(ALLOWED_COMMANDS)}"

            # Additional validation for python -c
            if cmd_name in ("python", "python3"):
                python_check = _validate_python_code(parts)
                if python_check:
                    return python_check

            # Additional validation for node -e / tsx -e
            if cmd_name in ("node", "tsx"):
                node_check = _validate_node_code(parts)
                if node_check:
                    return node_check

            # Additional validation for go run
            if cmd_name == "go":
                go_check = _validate_go_code(parts)
                if go_check:
                    return go_check

            # Additional validation for php -r
            if cmd_name == "php":
                php_check = _validate_php_code(parts)
                if php_check:
                    return php_check

            # SECURITY FIX: Use shell=False with parsed arguments
            # This prevents shell injection by not interpreting shell metacharacters
            result = subprocess.run(
                parts,           # Pass as list, not string
                shell=False,     # SECURE: No shell interpretation
                capture_output=True,
                text=True,
                timeout=60,
                cwd=settings.WORKSPACE_PATH,
                env=program_env(),
            )

            output = ""
            if result.stdout:
                output += result.stdout
            if result.stderr:
                output += f"\n[stderr]\n{result.stderr}"

            if result.returncode != 0:
                output += f"\n[exit code: {result.returncode}]"

            return output.strip() or "Command completed with no output"

        except ActionLoopDetected as e:
            return str(e)
        except subprocess.TimeoutExpired:
            return "Error: Command timed out after 60 seconds"
        except FileNotFoundError:
            return "Error: Command not found"
        except Exception as e:
            return f"Error running command: {str(e)}"


shell_run = ShellRunTool()
