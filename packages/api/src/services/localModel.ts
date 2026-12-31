/**
 * The local model: LM Studio when LMSTUDIO_URL is set, otherwise Ollama.
 *
 * Tasks on the 'ollama' tier are the free local ones, whichever of the two
 * serves them. This is the only place that knows the model names; the agents
 * service reads the lm_studio/ prefix (src/models/lmstudio.py).
 */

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
