/**
 * Model Resolver Service
 *
 * Resolves per-agent model overrides into concrete execution parameters.
 * When an agent has a preferredModel other than 'auto', this service
 * translates it into the useClaude/model/env/resourceType values needed
 * by the task executor.
 */

import { CLAUDE_MODELS } from './claude.js';
import type { ModelTier } from './taskRouter.js';
import type { ModelOverride } from '@abcc/shared';
import { localModelFor } from './localModel.js';
import { getRemoteModelForComplexity, type ResourceType } from './resourcePool.js';
import { createLogger } from '../logger.js';

const log = createLogger('ModelResolver');

export interface ResolvedModel {
  useClaude: boolean;
  model: string;
  env?: Record<string, string>;
  resourceType: ResourceType | 'grok';
}

/**
 * Check if Grok (xAI) API is available
 */
export function isGrokEnabled(): boolean {
  return !!(process.env.XAI_API_KEY && process.env.XAI_API_KEY.length > 0);
}

/**
 * What to run for the tier that the router picked
 */
export function modelForTier(
  tier: ModelTier,
  complexity: number | undefined
): { useClaude: boolean; model: string; env?: Record<string, string> } {
  switch (tier) {
    case 'ollama':
      return { useClaude: false, model: localModelFor(complexity || 0) };
    case 'remote_ollama':
      return {
        useClaude: false,
        model: getRemoteModelForComplexity(complexity || 7),
        env: { OLLAMA_API_BASE: process.env.REMOTE_OLLAMA_URL || '' },
      };
    default:
      return { useClaude: true, model: `anthropic/${CLAUDE_MODELS[tier]}` };
  }
}

/**
 * Resolve a model override into concrete execution parameters.
 * Returns null for 'auto' (caller should use default routing).
 */
export function resolveModelOverride(
  preferredModel: ModelOverride | string | undefined,
  complexity: number
): ResolvedModel | null {
  if (!preferredModel || preferredModel === 'auto') {
    return null;
  }

  switch (preferredModel) {
    case 'ollama':
      return {
        useClaude: false,
        model: localModelFor(complexity),
        resourceType: 'ollama',
      };

    case 'grok':
      return {
        useClaude: false,
        model: 'xai/grok-3-mini-fast',
        resourceType: 'grok',
      };

    case 'haiku':
      return {
        useClaude: true,
        model: `anthropic/${CLAUDE_MODELS.haiku}`,
        resourceType: 'claude',
      };

    case 'sonnet':
      return {
        useClaude: true,
        model: `anthropic/${CLAUDE_MODELS.sonnet}`,
        resourceType: 'claude',
      };

    case 'opus':
      return {
        useClaude: true,
        model: `anthropic/${CLAUDE_MODELS.opus}`,
        resourceType: 'claude',
      };

    default:
      log.warn('Unknown model override, falling back to auto', { preferredModel });
      return null;
  }
}
