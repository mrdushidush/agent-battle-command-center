/**
 * The local model: LM Studio when LMSTUDIO_URL is set, otherwise Ollama.
 *
 * Tasks on the 'ollama' tier are the free local ones, whichever of the two
 * serves them. This is the only place that knows the model names; the agents
 * service reads the lm_studio/ prefix (src/models/__init__.py).
 */

import { z } from 'zod';

const DEFAULT_LMSTUDIO_MODEL = 'qwen3.6-35b-a3b-mtp@iq3_s';

export function isLmStudioEnabled(): boolean {
  return !!process.env.LMSTUDIO_URL;
}

/**
 * The model that runs a task of this complexity.
 * LM Studio has one model with one context size. Ollama has two variants of
 * qwen2.5-coder: 16K context by default, 32K for C7 and up.
 */
export function localModelFor(complexity: number): string {
  if (isLmStudioEnabled()) return `lm_studio/${process.env.LMSTUDIO_MODEL || DEFAULT_LMSTUDIO_MODEL}`;
  return complexity >= 7 ? 'qwen2.5-coder:32k' : 'qwen2.5-coder:16k';
}

/** How the routing reason names it, for people */
export function localModelLabel(complexity: number): string {
  if (isLmStudioEnabled()) return `LM Studio (free, ${process.env.LMSTUDIO_MODEL || DEFAULT_LMSTUDIO_MODEL})`;
  return `Ollama (free, ${complexity >= 7 ? '32K' : '16K'} context)`;
}

/**
 * A short question to the model in LM Studio, with a fixed answer format.
 * It answers without thinking first, which takes a second or two.
 */
export async function askLocal<T>(prompt: string, format: z.ZodType<T>, timeoutMs = 30_000): Promise<T> {
  const response = await fetch(`${process.env.LMSTUDIO_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: process.env.LMSTUDIO_MODEL || DEFAULT_LMSTUDIO_MODEL,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0,
      reasoning_effort: 'none',
      response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: z.toJSONSchema(format) } },
    }),
  });
  if (!response.ok) throw new Error(`LM Studio: ${response.status} ${(await response.text()).slice(0, 200)}`);
  const body = (await response.json()) as { choices: Array<{ message: { content: string } }> };
  return format.parse(JSON.parse(body.choices[0].message.content));
}
