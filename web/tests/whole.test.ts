import { describe, expect, it } from 'vitest';
import { newCampaign, take } from '../src/log/campaign';
import type { Event, Finding, Logged, Status } from '../src/log/events';
import { pointsOf } from '../src/log/feed';
import { readWhole, saying } from '../src/log/moment';
import { callFor } from '../src/war/voices';

const [ONE, TWO, TRY] = [3, 4, 5];
const moved = (task: number, state: string) => ({ kind: 'task_transitioned', task, to: { state } }) as Event;
/** An order of two tasks, both won. The next event is number 8. */
const DONE: Event[] = [
  { kind: 'mission_created', title: 'm' },
  { kind: 'order_given', mission: 1, text: 'both' },
  { kind: 'task_created', mission: 1, title: 'one', prompt: 'p' },
  { kind: 'task_created', mission: 1, title: 'two', prompt: 'p' },
  { kind: 'attempt_started', task: TWO },
  moved(ONE, 'accomplished'),
  moved(TWO, 'accomplished'),
];
const asked: Event = { kind: 'whole_asked', mission: 1, task: TWO, attempt: TRY };
const wrong: Finding = { place: 'a.rs:3', problem: 'The list is never saved.', shows: 'Close it, and it is gone.', serious: true };
const read = (findings: Finding[], why?: string): Event => ({ kind: 'whole_read', mission: 1, task: TWO, attempt: TRY, verdict: why ? '' : 'Nearly.', findings, ...(why && { why }) });
const fold = (...events: Event[]) => {
  const campaign = newCampaign();
  [...DONE, ...events].forEach((event, i) => take(campaign, { seq: i + 1, at_ms: 1000 * (i + 1), event } as Logged));
  return campaign;
};
const whole = (...events: Event[]) => fold(...events).tasks.get(TWO)!.whole;
const status = (running: boolean) => ({ running, trouble: null, loading: null, reviewing: [] }) as Status;

describe('QA on a whole order', () => {
  it('is filed under the last task, and a new try begins without it', () => {
    expect(whole()).toBeNull();
    expect(whole(asked)?.state).toBe('reading');
    expect(whole(asked, read([wrong]))).toMatchObject({ state: 'read', verdict: 'Nearly.', findings: [wrong] });
    expect(whole(asked, read([], 'It was stopped.'))).toMatchObject({ state: 'failed', why: 'It was stopped.' });
    expect(whole(asked, read([wrong]), { kind: 'attempt_started', task: TWO })).toBeNull();
    expect(fold(asked).tasks.get(ONE)!.whole).toBeNull();
    // the program was closed in the middle, and the next run reads it again
    expect(whole(asked, { kind: 'run_started' })).toBeNull();
    expect(whole(asked, read([]), { kind: 'run_started' })?.state).toBe('read');
  });

  it('is what the bar tells about while the crew is at it, and not after the program broke off', () => {
    const tasks = [...fold(asked).tasks.values()];
    const now = { running: undefined, planning: undefined, open: undefined, ended: null, left: undefined, held: false, loading: null, status: status(true) };
    expect(saying({ ...now, whole: readWhole(tasks, status(true)) })).toMatchObject({ who: 'qa', text: 'reads the whole order' });
    expect(readWhole(tasks, status(false))).toBeUndefined();
    expect(readWhole([...fold(asked, read([])).tasks.values()], status(true))).toBeUndefined();
  });

  it('stands in the feed with what it found, and none of its own steps do', () => {
    const calls: Event = { kind: 'claim_recorded', attempt: 8, claim: { by: 'Commandos', text: '{"notes":""}' } } as Event;
    const feed = fold(asked, calls, read([wrong])).feeds.get(TWO)!;
    expect(feed.at(-2)).toMatchObject({ kind: 'part', text: 'QA reads the whole order' });
    expect(feed.at(-1)).toMatchObject({ kind: 'say', text: 'Nearly.', ok: false });
    expect(feed.at(-1)?.more).toContain('Serious: The list is never saved. (a.rs:3)');
    expect(fold(asked, read([])).feeds.get(TWO)!.at(-1)).toMatchObject({ ok: true, more: 'Found nothing wrong' });
  });

  it('goes back in words that the crew can work with', () => {
    expect(pointsOf([wrong, { place: '', problem: 'b', shows: '', serious: false }])).toBe('1. a.rs:3: The list is never saved.\n   Close it, and it is gone.\n2. b');
  });

  it('is said over the radio', () => {
    expect(callFor(asked)).toEqual({ who: 'qa', cue: 'check' });
    expect(callFor(read([wrong]))).toEqual({ who: 'qa', cue: 'stuck' });
    expect(callFor(read([]))).toEqual({ who: 'qa', cue: 'progress' });
    expect(callFor(read([], 'It was stopped.'))).toBeNull();
  });
});
