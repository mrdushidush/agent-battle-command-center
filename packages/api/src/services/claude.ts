/**
 * Claude, in one place: the model names, the question with a fixed answer
 * format, and what it cost.
 *
 * With LM Studio, Claude is the examiner only. The local model plans, writes
 * and repairs the code; Claude reads the result and says what is wrong.
 */

import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { z } from 'zod';
import { budgetService } from './budgetService.js';
import { getModelRate } from './costCalculator.js';
import { isLmStudioEnabled } from './localModel.js';
import { rateLimiter } from './rateLimiter.js';

export const CLAUDE_MODELS = {
  haiku: 'claude-haiku-5-5',
  sonnet: 'claude-sonnet-5-6',
  opus: 'claude-opus-5-6',
} as const;

export function isClaudeEnabled(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

/** The local model does all the work, Claude only checks it */
export function claudeOnlyReviews(): boolean {
  return isLmStudioEnabled();
}

export interface ClaudeAnswer<T> {
  answer: T;
  inputTokens: number;
  outputTokens: number;
  costUSD: number;
}

export async function askClaude<T>(question: {
  model: string;
  system?: string;
  prompt: string;
  format: z.ZodType<T>;
  effort?: 'low' | 'medium' | 'high';
}): Promise<ClaudeAnswer<T>> {
  const { model, system, prompt, format, effort = 'medium' } = question;
  if (!isClaudeEnabled()) throw new Error('ANTHROPIC_API_KEY is not set');
  if (budgetService.isClaudeBlocked()) throw new Error('The daily budget for Claude is used up');

  await rateLimiter.waitForCapacity(model, Math.ceil(((system?.length ?? 0) + prompt.length) / 3), 2000);
  const response = await new Anthropic({ timeout: 180_000 }).messages.parse({
    model,
    max_tokens: 16_000, // the thinking counts too
    ...(system && { system }),
    messages: [{ role: 'user', content: prompt }],
    output_config: { effort, format: zodOutputFormat(format) },
  });

  // Paid for, whether the answer is usable or not
  const { input_tokens: inputTokens, output_tokens: outputTokens } = response.usage;
  rateLimiter.recordUsage(model, inputTokens, outputTokens);
  budgetService.recordUsage(inputTokens, outputTokens, model);

  if (response.stop_reason !== 'end_turn' || !response.parsed_output) {
    throw new Error(`${model} gave no usable answer (${response.stop_reason})`);
  }
  const rate = getModelRate(model);
  return {
    answer: response.parsed_output as T,
    inputTokens,
    outputTokens,
    costUSD: (inputTokens * rate.input + outputTokens * rate.output) / 1_000_000,
  };
}
