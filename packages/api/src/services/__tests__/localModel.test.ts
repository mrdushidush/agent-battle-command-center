import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { getModelRate, getModelTier } from '../costCalculator';
import { isLmStudioEnabled, localModelFor, localModelLabel } from '../localModel';
import { resolveModelOverride } from '../modelResolver';
import { OllamaOptimizer } from '../ollamaOptimizer';

describe('the local model', () => {
  const before = { ...process.env };
  beforeEach(() => {
    delete process.env.LMSTUDIO_URL;
    delete process.env.LMSTUDIO_MODEL;
  });
  afterEach(() => {
    process.env = { ...before };
  });

  it('is Ollama, with more context for hard tasks, unless LM Studio is set', () => {
    expect(isLmStudioEnabled()).toBe(false);
    expect(localModelFor(6.9)).toBe('qwen2.5-coder:16k');
    expect(localModelFor(7)).toBe('qwen2.5-coder:32k');
    expect(localModelLabel(3)).toBe('Ollama (free, 16K context)');
  });

  it('is the one LM Studio model for every task when LM Studio is set', () => {
    process.env.LMSTUDIO_URL = 'http://host.docker.internal:1234/v1';
    expect(localModelFor(1)).toBe('lm_studio/qwen3.6-35b-a3b-mtp@iq3_s');
    process.env.LMSTUDIO_MODEL = 'some-model@q4';
    expect(localModelFor(1)).toBe('lm_studio/some-model@q4');
    expect(localModelFor(9)).toBe('lm_studio/some-model@q4');
    expect(localModelLabel(9)).toBe('LM Studio (free, some-model@q4)');
    expect(resolveModelOverride('ollama', 9)).toEqual({ useClaude: false, model: 'lm_studio/some-model@q4', resourceType: 'ollama' });
  });

  it('costs nothing', () => {
    expect(getModelRate('lm_studio/qwen3.6-35b-a3b-mtp@iq3_s')).toEqual({ input: 0, output: 0 });
    expect(getModelTier('lm_studio/qwen3.6-35b-a3b-mtp@iq3_s')).toBe('free');
  });

  it('needs no rest between tasks in LM Studio', () => {
    const optimizer = new OllamaOptimizer({ emit: () => true } as never);
    expect(optimizer.isOllamaTask(5, 'coder')).toBe(true);
    process.env.LMSTUDIO_URL = 'http://host.docker.internal:1234/v1';
    expect(optimizer.isOllamaTask(5, 'coder')).toBe(false);
  });
});
