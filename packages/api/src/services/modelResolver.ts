/**
 * Model Resolver Service
 *
 * Resolves per-agent model overrides into concrete execution parameters.
 * When an agent has a preferredModel other than 'auto', this service
 * translates it into the useClaude/model/env/resourceType values needed
 * by the task executor.
 */

import type { ModelOverride } from '@abcc/shared';
import { localModelFor } from './localModel.js';
import type { ResourceType } from './resourcePool.js';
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
        model: 'anthropic/claude-haiku-4-5-20251001',
        resourceType: 'claude',
      };

    case 'sonnet':
      return {
        useClaude: true,
        model: 'anthropic/claude-sonnet-4-20250514',
        resourceType: 'claude',
      };

    case 'opus':
      return {
        useClaude: true,
        model: 'anthropic/claude-opus-4-5-20251101',
        resourceType: 'claude',
      };

    default:
      log.warn('Unknown model override, falling back to auto', { preferredModel });
      return null;
  }
}
