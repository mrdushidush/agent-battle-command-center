import { describe, expect, it } from 'vitest';
import { type TaskView, editedCode, writtenFile, isReady, isRunning, newCampaign, take } from '../src/log/campaign';
import type { Event, Logged } from '../src/log/events';
import { reader } from '../src/log/follow';
import { type Phase, selectTasks, taskPhase, warTask, workerOf } from '../src/war/board';
import { PLACE_COUNT } from '../src/war/land';
import realRun from './real-run.json';

const run = realRun as unknown as Logged[];
const log = (...events: Event[]) => events.map((event, i): Logged => ({ seq: i + 1, at_ms: 1000 * (i + 1), event }));
const fold = (events: readonly Logged[]) => {
  const campaign = newCampaign();
  const code = events.flatMap((e) => take(campaign, e) ?? []);
  return { campaign, code, tasks: [...campaign.tasks.values()] };
};
const created: Event = { kind: 'task_created', mission: 1, title: 'a', prompt: 'do a' };

describe('a real run of two tasks', () => {
  const { tasks, code } = fold(run);

  it('ends with two won tasks that wait to be landed', () => {
    expect(tasks.map((t) => t.state)).toEqual(['accomplished', 'accomplished']);
    expect(tasks.every(isReady)).toBe(true);
    for (const t of tasks) {
      expect(t.checks).toEqual([{ name: 'structural', ok: true }, { name: 'acceptance', ok: true }, { name: 'veto', ok: true }]);
      expect(t).toMatchObject({ tries: 1, trouble: '', level: null, model: 'qwen3.6-35b-a3b-mtp@iq3_s' });
      expect(t.finishedAt! - t.startedAt!).toBeGreaterThan(30_000);
    }
  });

  it('brings the code of every edit, as it stands in the file', () => {
    expect(code.map((c) => c.file)).toEqual(Array(4).fill('src/lib.rs'));
    expect(code[0].text).toMatch(/^\/\/\/ Clamp a value to the range/);
    expect(code[0].text).toContain('pub fn clamp_to(value: i32, low: i32, high: i32) -> i32 {');
  });

  it('shows the crew at work in the order it really worked', () => {
    const campaign = newCampaign();
    const seen: string[] = [];
    for (const event of run) {
      take(campaign, event);
      const task = campaign.tasks.get(2);
      const now = task && `${taskPhase(task)} ${workerOf(task)}`;
      if (now && now !== seen.at(-1)) seen.push(now);
    }
    expect(seen).toEqual(['waiting null', 'moving scout', 'fighting scout', 'fighting coder', 'testing qa', 'taken null']);
  });

  it('is the same whether it comes live, at once, or twice', () => {
    const campaign = newCampaign();
    for (const event of [...run.slice(0, 40), ...run]) take(campaign, event);
    expect([...campaign.tasks.values()]).toEqual(tasks);
  });
});

describe('what becomes of a task', () => {
  const to = (state: object): Event => ({ kind: 'task_transitioned', task: 1, to: state }) as Event;
  const after = (...events: Event[]) => fold(log(created, ...events)).tasks[0];

  it.each<[object, Phase]>([
    [{ state: 'queued' }, 'waiting'],
    [{ state: 'deployed' }, 'moving'],
    [{ state: 'engaged' }, 'fighting'],
    [{ state: 'awaiting_orders' }, 'help'],
    [{ state: 'holding' }, 'paused'],
    [{ state: 'commandeered' }, 'paused'],
    [{ state: 'accomplished' }, 'taken'],
    [{ state: 'failed' }, 'lost'],
    [{ state: 'aborted', reason: { reason: 'operator' } }, 'stopped'],
    [{ state: 'aborted', reason: { reason: 'completed_by_operator' } }, 'taken'],
  ])('%o is shown as %s', (state, phase) => {
    expect(taskPhase(after(to(state)))).toBe(phase);
  });

  it('forgets the first try when the second one starts', () => {
    const red: Event = { kind: 'rung_recorded', attempt: 2, outcome: { outcome: 'measured', rung: 'acceptance', exit: 101, detail: '' } };
    const lost: Event = { kind: 'attempt_ended', task: 1, attempt: 2, outcome: { outcome: 'refused', rung: 'acceptance', detail: '' } };
    const start: Event = { kind: 'attempt_started', task: 1 };
    const first = after(start, red, lost);
    expect(first).toMatchObject({ tries: 1, trouble: 'acceptance', checks: [{ name: 'acceptance', ok: false }] });
    expect(after(start, red, lost, start)).toMatchObject({ tries: 2, trouble: '', checks: [], startedAt: 5000 });
  });

  it('stops the clock when the try ends, not when somebody answers', () => {
    const lost: Event = { kind: 'attempt_ended', task: 1, attempt: 3, outcome: { outcome: 'refused', rung: 'structural', detail: '' } };
    const tried = [to({ state: 'deployed' }), { kind: 'attempt_started', task: 1 } as Event, lost, to({ state: 'awaiting_orders' })];
    expect(after(...tried)).toMatchObject({ startedAt: 3000, finishedAt: 4000 });
    expect(after(...tried, to({ state: 'queued' }))).toMatchObject({ startedAt: null, finishedAt: null });
    expect(after(...tried, to({ state: 'queued' }), to({ state: 'deployed' }))).toMatchObject({ startedAt: 7000, finishedAt: null });
  });

  it('takes what goes on after a pause for the same try, and leaves the pause out of its time', () => {
    const start: Event = { kind: 'attempt_started', task: 1 };
    const paused: Event = { kind: 'attempt_ended', task: 1, attempt: 2, outcome: { outcome: 'uncertain', why: { why: 'cancelled' } } };
    const before = [to({ state: 'deployed' }), start, paused, to({ state: 'holding' })];
    expect(after(...before)).toMatchObject({ tries: 1, startedAt: 3000, finishedAt: 4000, cut: 1000 });
    expect(after(...before, to({ state: 'deployed' }))).toMatchObject({ startedAt: 5000, finishedAt: null });
    expect(after(...before, to({ state: 'deployed' }), start)).toMatchObject({ tries: 1, startedAt: 6000, cut: null });
    expect(after(...before, start, { ...paused, outcome: { outcome: 'refused', rung: 'structural' } }, start).tries).toBe(2);
  });

  it('does not count a check that could not run as passed', () => {
    const open: Event = { kind: 'rung_recorded', attempt: 2, outcome: { outcome: 'unmeasured', rung: 'acceptance', why: { why: 'checker_not_on_host' } } };
    expect(after({ kind: 'attempt_started', task: 1 }, open).checks).toEqual([{ name: 'acceptance', ok: null }]);
  });

  it('keeps the question only while it is open, and the commit for good', () => {
    const ask: Event = { kind: 'operator_prompted', task: 1, question: 'Which one?' };
    expect(after(to({ state: 'awaiting_orders' }), ask).question).toBe('Which one?');
    expect(after(to({ state: 'awaiting_orders' }), ask, to({ state: 'queued' })).question).toBe('');
    const landed = after(to({ state: 'accomplished' }), { kind: 'change_landed', task: 1, change: 'abc1234' });
    expect([landed.landed, isReady(landed)]).toEqual(['abc1234', false]);
  });

  it('knows a rated task from one that nobody rated', () => {
    expect(warTask(after())).toMatchObject({ level: 3, rated: false });
    expect(warTask(after({ kind: 'task_rated', task: 1, level: 9, by: 'x' }))).toMatchObject({ level: 9, rated: true });
  });

  it('passes over events it does not know', () => {
    const odd = { kind: 'from_the_future', task: 1, attempt: 99 } as unknown as Event;
    expect(after(odd)).toEqual(after());
    expect(fold(log(odd)).tasks).toEqual([]);
  });
});

describe('the board', () => {
  it('has the work first, then what waits, then the newest results', () => {
    const base = fold(log(created)).tasks[0];
    const old = Array.from({ length: 60 }, (_, i): TaskView => ({ ...base, id: i + 10, state: 'accomplished', finishedAt: 1000 * i }));
    const chosen = selectTasks([...old, { ...base, id: 1 }, { ...base, id: 2, state: 'engaged' }]);
    expect(chosen).toHaveLength(PLACE_COUNT);
    expect(chosen.slice(0, 3).map((t) => t.id)).toEqual(['2', '1', '69']);
    expect(isRunning({ ...base, state: 'engaged' })).toBe(true);
  });
});

describe('the stream', () => {
  it('can be cut anywhere', () => {
    const text = 'id: 1\ndata: {"seq":1}\n\n:\n\nevent: live\ndata: 1\n\n';
    const whole = [{ name: 'message', data: { seq: 1 } }, { name: 'live', data: 1 }];
    for (let cut = 0; cut <= text.length; cut++) {
      const { push } = reader();
      expect([...push(text.slice(0, cut)), ...push(text.slice(cut))]).toEqual(whole);
    }
  });
});

describe('edited code', () => {
  it('knows the file even when the log does not have the code', () => {
    expect(writtenFile('edit_file', 'edited src/lib.rs: replaced 1 occurrence at line 13; the file now has 41 lines')).toBe('src/lib.rs');
    expect(writtenFile('write_file', 'replaced src/my file.rs (773 bytes, 44 lines)')).toBe('src/my file.rs');
    expect(writtenFile('write_file', 'created a.rs (1 bytes, 1 lines)')).toBe('a.rs');
    expect(writtenFile('read_file', 'edited src/lib.rs: x')).toBe('');
    expect(writtenFile('edit_file')).toBe('');
  });

  it('is the whole of what was written, also when the tool only says where', () => {
    const c = newCampaign();
    const events = [
      { kind: 'task_created', mission: 1, title: 'a', prompt: 'a' },
      { kind: 'attempt_started', task: 1 },
      { kind: 'tool_call_ended', attempt: 2, tool: 'write_file', exit: null, output: 'created src/a.rs (20 bytes, 2 lines)', wrote: 'fn a() {\n}\n' },
    ] as Event[];
    const written = events.map((event, i) => take(c, { seq: i + 1, at_ms: i, event }));
    expect(written).toEqual([null, null, { task: 1, file: 'src/a.rs', text: 'fn a() {\n}' }]);
  });

  it('is taken from an edit that worked, and from nothing else', () => {
    const said = 'edited src/a b.ts: replaced 1 occurrence at line 2; the file now has 3 lines\nlines 1-3 now read:\nlet a = 1;\n  let b = 2;\n';
    expect(editedCode('edit_file', said)).toEqual({ file: 'src/a b.ts', text: 'let a = 1;\n  let b = 2;' });
    expect(editedCode('read_file', said)).toBeNull();
    expect(editedCode('edit_file', 'edit_file: old_string was not found')).toBeNull();
    expect(editedCode('edit_file')).toBeNull();
  });
});
