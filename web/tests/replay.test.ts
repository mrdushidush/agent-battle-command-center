import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Event, Logged } from '../src/log/events';
import { LONGEST_WAIT, clockAt, comeBy, runOf } from '../src/log/replay';
import { median, statistics } from '../src/log/statistics';
import { changeReplay, current, onCut, onNews, onWritten, seek, stopWatching, takeAll, watch } from '../src/log/store';
import realRun from './real-run.json';

const run = realRun as unknown as Logged[];
/** Each event with the second it happens in */
const log = (...events: [number, Event][]): Logged[] => events.map(([second, event], i) => ({ seq: i + 1, at_ms: second * 1000, event }));
const to = (task: number, state: string): Event => ({ kind: 'task_transitioned', task, to: { state } }) as Event;
const spent = { ms: 90_000, tokens_in: 1000, tokens_out: 200, micro_dollars: 20_000 };

/** An order of two tasks: the first won at once, the second sent back by a reviewer, and lost */
const order = log(
  [0, { kind: 'mission_created', title: 'Two files' }],
  [0, { kind: 'order_given', mission: 1, text: 'Two files' }],
  [5, { kind: 'mission_phase_entered', mission: 1, phase: 'plan' }],
  [9, { kind: 'plan_made', mission: 1, summary: '', tasks: [] }],
  [600, { kind: 'task_created', mission: 1, title: 'a', prompt: 'a' }],
  [600, { kind: 'task_rated', task: 5, level: 2, by: 'cto' }],
  [600, { kind: 'task_created', mission: 1, title: 'b', prompt: 'b' }],
  [600, { kind: 'order_closed', mission: 1, begun: true }],
  [601, { kind: 'attempt_started', task: 5 }],
  [602, { kind: 'model_call_started', attempt: 9, model: 'qwen' }],
  [612, { kind: 'model_call_ended', attempt: 9, finish: { finish: 'stop' }, usage: { prompt_tokens: 50, completion_tokens: 400 }, ttfb_ms: 2000, elapsed_ms: 10_000 }],
  [615, { kind: 'tool_call_ended', attempt: 9, tool: 'write_file', exit: null, output: 'created a.rs (9 bytes, 1 lines)', wrote: 'fn a() {}' }],
  [621, { kind: 'attempt_ended', task: 5, attempt: 9, outcome: { outcome: 'success' } }],
  [621, to(5, 'accomplished')],
  [622, { kind: 'attempt_started', task: 7 }],
  [632, { kind: 'attempt_ended', task: 7, attempt: 15, outcome: { outcome: 'success' } }],
  [632, to(7, 'accomplished')],
  [633, { kind: 'review_asked', mission: 1, task: 7, attempt: 15, by: 'Grok', files: [], bytes: 9 }],
  [723, { kind: 'review_made', mission: 1, task: 7, attempt: 15, by: 'Grok', verdict: 'no', findings: [{ place: '', problem: '', shows: '', serious: true }], spent }],
  [723, { kind: 'sent_back', task: 7, by: 'Grok', points: '' }],
  [724, { kind: 'attempt_started', task: 7 }],
  [744, { kind: 'attempt_ended', task: 7, attempt: 21, outcome: { outcome: 'refused' } }],
  [744, to(7, 'failed')],
  [9000, { kind: 'change_landed', task: 5, change: 'abc' }],
);

it('cuts the waits, and nothing else', () => {
  const whole = runOf(order, 1)!;
  expect([whole.title, whole.from, whole.to]).toEqual(['Two files', 8, 22]);
  // the ten seconds of the model are four here
  expect(whole.moments.slice(0, 3)).toEqual([0, 1000, 1000 + LONGEST_WAIT]);
  expect(comeBy(whole, 0)).toBe(1);
  expect(comeBy(whole, 4999)).toBe(2);
  expect(comeBy(whole, 1e9)).toBe(whole.moments.length);
  // half of the cut wait is half of the real one
  expect(clockAt(order, whole, 3000)).toBe(607_000);
  expect(clockAt(order, whole, whole.moments.at(-1)!)).toBe(744_000);
});

it('finds a task that was given without an order', () => {
  const first = run.find((e) => e.event.kind === 'task_created')!;
  const only = runOf(run, first.seq)!;
  const last = run[only.to].event;
  expect(last.kind === 'task_transitioned' && last.to.state).toBe('accomplished');
  expect(run.slice(only.from, only.to).some((e) => e.event.kind === 'attempt_started' && e.event.task !== first.seq)).toBe(false);
  expect(runOf(run, 99_999)).toBeNull();
});

it('counts what the log says', () => {
  const all = statistics(order);
  expect(all.all).toEqual({ won: 1, lost: 1, stopped: 0, open: 0, atOnce: 1, times: [20_000, 30_000] });
  expect([all.accepted, all.worked, all.read, all.written]).toEqual([1, 50_000, 50, 400]);
  expect([...all.levels.keys()]).toEqual([2, 0]);
  // ten seconds, of which it took two to begin
  expect(all.models).toEqual([{ name: 'qwen', won: 1, lost: 0, stopped: 0, open: 0, atOnce: 1, times: [20_000], written: 400, writing: 8000 }]);
  expect(all.reviewers).toEqual([{ name: 'Grok', read: 1, clean: 0, sentBack: 1, failed: 0, ms: 90_000, tokens: 1200, microDollars: 20_000 }]);
  expect(all.orders).toEqual([{ id: 1, title: 'Two files', endedAt: 744_000, worked: 50_000, tries: 3, tasks: 2, end: 'lost', accepted: false }]);
  expect([median([]), median([3, 1, 2]), median([1, 2, 3, 4])]).toEqual([null, 2, 2.5]);
});

it('does not hide a task that used up its tries and asks', () => {
  const asks = log(
    [0, { kind: 'mission_created', title: 'Too hard' }],
    [0, { kind: 'task_created', mission: 1, title: 'Too hard', prompt: '' }],
    [1, { kind: 'attempt_started', task: 2 }],
    [31, { kind: 'attempt_ended', task: 2, attempt: 3, outcome: { outcome: 'refused' } }],
    [31, to(2, 'awaiting_orders')],
  );
  const all = statistics(asks);
  expect(all.all).toEqual({ won: 0, lost: 0, stopped: 0, open: 1, atOnce: 0, times: [] });
  expect(all.orders[0].end).toBe('open');
});

it('has the same wins as the page on a real run', () => {
  const all = statistics(run);
  expect([all.all.won, all.all.lost, all.orders.length]).toEqual([2, 0, 2]);
  expect(all.orders[0].endedAt).toBeGreaterThan(all.orders[1].endedAt);
});

beforeEach(() => void vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }));
afterEach(() => void vi.useRealTimers());

it('shows an order again, and comes back to the present', () => {
  vi.stubGlobal('window', globalThis);
  const heard: string[] = [];
  let cuts = 0;
  let code: string[] = [];
  const stops = [
    onNews((news) => heard.push(...news.map((n) => n.event.kind))),
    onCut(() => {
      cuts++;
      code = [];
    }),
    onWritten((w, old) => code.push(`${w.file} ${old}`)),
  ];
  takeAll(order);
  const states = () => current().tasks.map((t) => t.state);
  expect(states()).toEqual(['accomplished', 'failed']);

  expect(watch(1)).toBe(true);
  // the first task has just begun
  expect([current().replaying, states()]).toEqual([true, ['queued', 'queued']]);
  // a second of it, at double speed
  vi.advanceTimersByTime(500);
  expect(heard).toEqual(['model_call_started']);

  // what happens meanwhile is for later
  takeAll([{ seq: 25, at_ms: 9_001_000, event: { kind: 'task_created', mission: 1, title: 'c', prompt: 'c' } }]);
  expect(heard).toEqual(['model_call_started']);
  expect(states()).toEqual(['queued', 'queued']);

  changeReplay({ playing: false });
  seek(1e9);
  vi.advanceTimersByTime(5000);
  expect(states()).toEqual(['accomplished', 'failed']);
  expect(current().tasks[0].landed).toBe('');
  expect(code).toEqual(['a.rs true']);
  const before = cuts;
  stopWatching();
  expect([current().replaying, states(), cuts]).toEqual([false, ['accomplished', 'failed', 'queued'], before + 1]);
  // the wall is empty after the cut, so the code comes once more
  expect(code).toEqual(['a.rs true']);
  stops.forEach((stop) => stop());
});
