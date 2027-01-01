import { describe, expect, it } from 'vitest';
import { FIELDS, type Model, facts, inOrder, sameSettings, unset, withField } from '../src/log/models';

const model = (key: string, more: Partial<Model> = {}): Model => ({
  key,
  name: key,
  size: 13_609_247_424,
  largest_context: 262_144,
  tools: true,
  thinking: ['off', 'on'],
  thinks: 'on',
  loaded: null,
  as_set: true,
  settings: {},
  ...more,
});
const field = (name: string) => FIELDS.find((f) => f.name === name)!;
const ours = { longest_answer: 16_384, longest_thinking: 50_000 };

it('puts the loaded model first, then the last one, and those without tools at the end', () => {
  const models = [model('a', { tools: false }), model('c'), model('b'), model('last'), model('here', { loaded: {} })];
  expect(inOrder({ managed: true, last: 'last', models }).map((m) => m.key)).toEqual(['here', 'last', 'b', 'c', 'a']);
  expect(inOrder({ managed: false })).toEqual([]);
});

it('says in short what a model is', () => {
  expect(facts(model('a'))).toBe('13.6 GB · up to 262,144 tokens');
  expect(facts(model('a', { tools: false, largest_context: 0 }))).toBe('13.6 GB · not made for tools');
});

describe('an empty field', () => {
  it('says what counts instead', () => {
    const loaded = model('a', { loaded: { context_length: 32_000, flash_attention: true } });
    expect(unset(field('context_length'), loaded, ours)).toBe('as in LM Studio (32,000)');
    expect(unset(field('flash_attention'), loaded, ours)).toBe('as in LM Studio (on)');
    expect(unset(field('context_length'), model('a'), ours)).toBe('as in LM Studio');
    // what it is loaded with came from us, so it says nothing about LM Studio's own
    expect(unset(field('context_length'), { ...loaded, settings: { context_length: 32_000 } }, ours)).toBe('as in LM Studio');
    expect(unset(field('thinking'), model('a'), ours)).toBe('as in LM Studio (on)');
    expect(unset(field('longest_answer'), model('a'), ours)).toBe('16,384 (ABCC)');
    expect(unset(field('temperature'), model('a'), ours)).toBe('0 (ABCC)');
  });

  it('is left out, so that nothing is sent', () => {
    const set = withField(withField({}, 'temperature', 0), 'flash_attention', false);
    expect(set).toEqual({ temperature: 0, flash_attention: false });
    expect(withField(set, 'temperature', undefined)).toEqual({ flash_attention: false });
    expect(withField(set, 'temperature', Number.NaN)).toEqual({ flash_attention: false });
    expect(withField({ thinking: 'off' }, 'thinking', '')).toEqual({});
    expect(sameSettings({ temperature: 0 }, {})).toBe(false);
    expect(sameSettings({ temperature: 0, top_k: 3 }, { top_k: 3, temperature: 0 })).toBe(true);
  });
});
