"""
Execution logger that captures agent thought/action/observation cycles
and sends them to the API for storage and analysis.
"""

import time
import json
import os
from typing import Optional, Dict, Any
from datetime import datetime
import requests

from src.config import settings

# Max buffered logs to prevent unbounded memory growth when API is unreachable
MAX_BUFFER_SIZE = 500


class ExecutionLogger:
    """
    Sends each step of an agent to the API: the tool, its input and result, the
    time it took and the tokens it cost.
    """

    def __init__(self, task_id: str, agent_id: str, api_url: str, model_name: Optional[str] = None):
        self.task_id = task_id
        self.agent_id = agent_id
        self.api_url = api_url
        self.step_counter = 0
        self.current_step_start = None
        self.logs_buffer = []
        self.model_name = model_name

    def log_step(
        self,
        action: str,
        action_input: Dict[str, Any],
        observation: str,
        thought: Optional[str] = None,
        duration_ms: Optional[int] = None,
        is_loop: bool = False,
        error_trace: Optional[str] = None,
        input_tokens: Optional[int] = None,
        output_tokens: Optional[int] = None,
        model_used: Optional[str] = None,
    ) -> None:
        """
        Manually log a single execution step.

        Use this for direct logging when you have structured data.
        """
        self.step_counter += 1

        log_entry = {
            "taskId": self.task_id,
            "agentId": self.agent_id,
            "step": self.step_counter,
            "thought": thought,
            "action": action,
            "actionInput": action_input,
            "observation": observation,
            "durationMs": duration_ms,
            "isLoop": is_loop,
            "errorTrace": error_trace,
            "inputTokens": input_tokens,
            "outputTokens": output_tokens,
            "modelUsed": model_used or self.model_name,
        }

        self._send_log(log_entry)

    def _send_log(self, log_entry: Dict[str, Any]) -> None:
        """
        Send log entry to API endpoint.

        Retries once on failure, then buffers for later if still failing.
        """
        try:
            # Remove None values
            log_entry = {k: v for k, v in log_entry.items() if v is not None}

            # Get API key from environment
            api_key = os.environ.get("API_KEY", "")
            headers = {
                "Content-Type": "application/json",
                "X-API-Key": api_key,
            }

            response = requests.post(
                f"{self.api_url}/api/execution-logs",
                json=log_entry,
                headers=headers,
                timeout=5,
            )

            if response.status_code == 201:
                print(f"✅ Logged step {log_entry['step']}: {log_entry['action']}")
            else:
                print(f"⚠️  Failed to log step {log_entry['step']}: {response.status_code}")
                self.logs_buffer.append(log_entry)

        except requests.RequestException as e:
            print(f"⚠️  Error logging step {log_entry.get('step', '?')}: {e}")
            if len(self.logs_buffer) < MAX_BUFFER_SIZE:
                self.logs_buffer.append(log_entry)
            else:
                # Drop oldest half to make room
                self.logs_buffer = self.logs_buffer[-(MAX_BUFFER_SIZE // 2):]
                self.logs_buffer.append(log_entry)
                print(f"⚠️  Log buffer at capacity ({MAX_BUFFER_SIZE}), dropped oldest entries")

    def flush_buffer(self) -> None:
        """
        Retry sending buffered logs.
        """
        if not self.logs_buffer:
            return

        print(f"🔄 Retrying {len(self.logs_buffer)} buffered logs...")

        # Get API key from environment
        api_key = os.environ.get("API_KEY", "")
        headers = {
            "Content-Type": "application/json",
            "X-API-Key": api_key,
        }

        failed = []
        for log_entry in self.logs_buffer:
            try:
                response = requests.post(
                    f"{self.api_url}/api/execution-logs",
                    json=log_entry,
                    headers=headers,
                    timeout=5,
                )
                if response.status_code != 201:
                    failed.append(log_entry)
            except requests.RequestException:
                failed.append(log_entry)

        self.logs_buffer = failed

        if failed:
            print(f"⚠️  {len(failed)} logs still failed after retry")
        else:
            print("✅ All buffered logs sent successfully")
