import { describe, expect, it } from 'vitest';
import type { Logged } from '../src/log/events';
import { isLoaded } from '../src/log/models';
import { hear, isModelWriting, takeAll } from '../src/log/store';
import { quality } from '../src/war/renderer';
import { Retreat, Sharing, gap } from '../src/war/share';

const none = { loaded: false, loading: false, writing: false };

describe('sharing the card with a model', () => {
  it('takes everything while there is no model', () => {
    expect(new Sharing().step(0.01, none)).toEqual({ tight: false, spare: false });
  });

  it('starts small, until it knows that no model is there', () => {
    const sharing = new Sharing();
    const unknown = { ...none, loaded: null };
    expect(sharing.step(0.01, unknown)).toEqual({ tight: true, spare: false });
    expect(sharing.step(0.5, none).tight).toBe(false);
    // nobody ever answers: then it does not wait for ever
    const alone = new Sharing();
    for (let i = 0; i < 40; i++) expect(alone.step(0.1, unknown).tight).toBe(true);
    for (let i = 0; i < 20; i++) alone.step(0.1, unknown);
    expect(alone.step(0.1, unknown).tight).toBe(false);
  });

  it('makes room before the model is there, and through the moment between loading and loaded', () => {
    const sharing = new Sharing();
    expect(sharing.step(0.01, { ...none, loading: true })).toEqual({ tight: true, spare: false });
    expect(sharing.step(0.3, none).tight).toBe(true);
    expect(sharing.step(0.01, { ...none, loaded: true }).tight).toBe(true);
    for (let i = 0; i < 600; i++) expect(sharing.step(0.1, { ...none, loaded: true })).toEqual({ tight: true, spare: false });
  });

  it('takes the room back when the model is gone', () => {
    const sharing = new Sharing();
    sharing.step(0.01, { ...none, loaded: true });
    for (let i = 0; i < 60; i++) sharing.step(0.1, none);
    expect(sharing.step(0.01, none).tight).toBe(false);
  });

  it('draws less while the model writes, and does not flicker between two calls', () => {
    const sharing = new Sharing();
    const at = (writing: boolean, dt = 0.01) => sharing.step(dt, { loaded: true, loading: false, writing }).spare;
    expect(at(true)).toBe(true);
    expect(at(false, 0.1)).toBe(true);
    expect(at(true)).toBe(true);
    expect(at(false, 0.5)).toBe(true);
    expect(at(false, 0.2)).toBe(false);
    expect(at(true)).toBe(true);
  });

  it('keeps the sizes when the model starts and stops writing, because changing them costs more than it saves', () => {
    const { rich: a, ...writing } = quality({ tight: true, spare: true });
    const { rich: b, ...resting } = quality({ tight: true, spare: false });
    expect(writing).toEqual(resting);
    expect([a, b]).toEqual([false, true]);
    expect(quality({ tight: false, spare: false }, 2e6).pixels).toBe(2e6);
    expect(writing.field).toBeLessThan(quality({ tight: false, spare: false }).field);
  });

  it('knows whether a model is there, and says when it does not', () => {
    const model = { loaded: null } as never;
    expect(isLoaded(null)).toBeNull();
    expect(isLoaded('LM Studio does not answer.')).toBeNull();
    expect(isLoaded({ managed: false })).toBeNull();
    expect(isLoaded({ managed: true, models: [model] })).toBe(false);
    expect(isLoaded({ managed: true, models: [model, { loaded: {} } as never] })).toBe(true);
  });
});

describe('how often the land is drawn', () => {
  const [alone, spare] = [{ tight: false, spare: false }, { tight: true, spare: true }];
  it('is often only while a hand moves it, and seldom while nothing happens', () => {
    expect(gap(alone, Infinity, false)).toBe(31);
    expect(gap(alone, Infinity, true)).toBe(19);
    expect(gap(alone, 1, true)).toBe(12);
    expect(gap(spare, 0, true)).toBe(31);
  });

  it('stops when the card can not keep up and nobody is at this page, until somebody is', () => {
    const page = new Retreat();
    const run = (dt: number, seconds: number, used = false) => {
      for (let t = 0; t < seconds; t += dt) page.step(dt, used);
      return page.back;
    };
    expect(run(0.033, 60)).toBe(false);
    expect(run(0.4, 60, true)).toBe(false);
    expect(run(0.4, 2)).toBe(false);
    expect(run(0.4, 3)).toBe(true);
    expect(run(0.033, 5)).toBe(true);
    expect(page.step(0.033, true)).toBe(false);
    for (let i = 0; i < 20; i++) page.step(30, false); // woken up again and again
    expect(page.back).toBe(false);
  });
});

describe('whether the model writes', () => {
  let seq = 0;
  const log = (...events: object[]) => takeAll(events.map((event) => ({ seq: ++seq, at_ms: seq, event }) as unknown as Logged));
  const run = (running: boolean) => hear({ status: { running, trouble: null, loading: null, reviewing: [] } });

  it('follows the calls in the log', () => {
    expect(isModelWriting()).toBe(false);
    log({ kind: 'mission_created', title: 'An order' }, { kind: 'task_created', mission: 1, title: 'A task', prompt: '' });
    run(true);
    // the first words, to see whether the model answers at all
    expect(isModelWriting()).toBe(true);
    log({ kind: 'task_transitioned', task: 2, to: { state: 'engaged', attempt: 4, since: 3 } }, { kind: 'attempt_started', task: 2 });
    expect(isModelWriting()).toBe(false);
    log({ kind: 'model_call_started', attempt: 4, model: 'm' });
    expect(isModelWriting()).toBe(true);
    log({ kind: 'model_call_ended', attempt: 4, finish: { finish: 'tool_calls' } }, { kind: 'tool_call_started', attempt: 4, tool: 'run_tests' });
    expect(isModelWriting()).toBe(false);
    log({ kind: 'tool_call_ended', attempt: 4, tool: 'run_tests', exit: 0, output: '' }, { kind: 'model_call_started', attempt: 4, model: 'm' });
    expect(isModelWriting()).toBe(true);
    log({ kind: 'attempt_ended', task: 2, attempt: 4, outcome: { outcome: 'passed' } }, { kind: 'task_transitioned', task: 2, to: { state: 'accomplished' } });
    run(false);
    expect(isModelWriting()).toBe(false);
  });
});
