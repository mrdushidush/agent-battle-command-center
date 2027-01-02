import { describe, expect, it } from 'vitest';
import { isTalking, newCampaign, take } from '../src/log/campaign';
import type { Event, Logged, Status } from '../src/log/events';
import { saying, talkedAbout } from '../src/log/moment';
import { warTask } from '../src/war/board';

const log = (...events: Event[]) => events.map((event, i): Logged => ({ seq: i + 1, at_ms: 1000 * (i + 1), event }));
const fold = (...events: Event[]) => {
  const campaign = newCampaign();
  for (const logged of log(...events)) take(campaign, logged);
  return campaign;
};
const TASK = 2;
const moved = (state: string) => ({ kind: 'task_transitioned', task: TASK, to: { state } }) as Event;
/** A try that failed a check, and the crew waits for an answer. The next event is number 10. */
const STUCK: Event[] = [
  { kind: 'mission_created', title: 'm' },
  { kind: 'task_created', mission: 1, title: 't', prompt: 'p' },
  moved('engaged'),
  { kind: 'attempt_started', task: TASK },
  { kind: 'attempt_phase_entered', attempt: 4, phase: 'change' },
  { kind: 'tool_call_ended', attempt: 4, tool: 'edit_file', exit: null, output: 'edited a.rs: x' },
  { kind: 'rung_recorded', attempt: 4, outcome: { outcome: 'measured', rung: 'acceptance', exit: 1, detail: 'no' } },
  { kind: 'attempt_ended', task: TASK, attempt: 4, outcome: { outcome: 'refused', rung: 'acceptance' } },
  moved('awaiting_orders'),
];
const said = (text: string): Event => ({ kind: 'talk_said', task: TASK, text });
const answered = (turn: number, proposal = ''): Event => ({ kind: 'talk_answered', task: TASK, turn, text: 'It counts **wrong**.', proposal });
const calls = (turn: number): Event => ({ kind: 'model_call_started', attempt: turn, model: 'm' });
const view = (...events: Event[]) => fold(...STUCK, ...events).tasks.get(TASK)!;

describe('a talk with the CTO', () => {
  it('goes from the question to the answer, and from there to what the crew is told', () => {
    expect(view().talk).toBeNull();
    expect(view(said('')).talk).toMatchObject({ turn: 10, state: 'waiting' });
    expect(view(said(''), calls(10)).talk?.state).toBe('thinking');
    const open = view(said(''), calls(10), answered(10));
    expect(open.talk).toMatchObject({ state: 'answered', proposal: '', said: [{ who: 'you', text: '' }, { who: 'cto' }] });
    const clear = view(said(''), answered(10), said('Then right'), answered(12, 'Count right.'));
    expect(clear.talk).toMatchObject({ proposal: 'Count right.', said: { length: 4 } });
    expect(view(said(''), { kind: 'talk_failed', task: TASK, turn: 10, why: 'no' }).talk).toMatchObject({ state: 'failed', trouble: 'no' });
  });

  it('knows when the CTO holds the work for done, and closing it is no new try', () => {
    expect(view(said(''), answered(10)).talk?.done).toBe(false);
    expect(view(said(''), { ...answered(10), done: true } as Event).talk?.done).toBe(true);
    const closing = [{ kind: 'task_transitioned', task: TASK, from: { state: 'awaiting_orders' }, to: { state: 'holding' } }, { kind: 'control_requested', task: TASK, control: { control: 'close' } }, moved('deployed'), moved('engaged'), { kind: 'attempt_started', task: TASK, cause: { cause: 'close', of: 4 } }, { kind: 'attempt_phase_entered', attempt: 14, phase: 'measure' }] as Event[];
    const task = view(...closing);
    expect(task.tries).toBe(1);
    expect(task.ordered).toBe('close'); // and nobody can pause it
    // QA is at it on the battlefield
    expect(warTask(task)).toMatchObject({ phase: 'testing', agentId: 'qa' });
    const lines = fold(...STUCK, ...closing).feeds.get(TASK)!.filter((l) => l.seq > STUCK.length).map((l) => l.text);
    expect(lines).toEqual(['You said that it is done', 'QA runs the checks']);
  });

  it('is over when the operator leaves it or the task moves, and an answer that comes later changes nothing', () => {
    expect(view(said(''), { kind: 'talk_closed', task: TASK }, answered(10, 'x')).talk).toBeNull();
    expect(view(said(''), moved('holding'), answered(10, 'x')).talk).toBeNull();
    const again = view(said('a'), { kind: 'talk_closed', task: TASK }, said('b'), answered(10, 'x'));
    expect(again.talk).toMatchObject({ turn: 12, state: 'waiting', proposal: '' });
  });

  it('is no work of the crew: its steps and its model do not count for the task', () => {
    const before = view();
    const after = view(said(''), calls(10), { kind: 'tool_call_ended', attempt: 10, tool: 'read_file', exit: null, output: 'a.rs lines 1-2 of 2' });
    expect([after.steps, after.model, after.finishedAt, after.tries]).toEqual([before.steps, before.model, before.finishedAt, before.tries]);
    expect(isTalking(after)).toBe(true);
  });

  it('stands in the story of the task', () => {
    const lines = (...events: Event[]) => fold(...STUCK, ...events).feeds.get(TASK)!.filter((l) => l.seq > STUCK.length).map((l) => l.text);
    expect(
      lines(
        said(''),
        calls(10),
        { kind: 'tool_call_ended', attempt: 10, tool: 'read_file', exit: null, output: 'a.rs lines 1-2 of 2' },
        { kind: 'claim_recorded', attempt: 10, claim: { by: 'Engineering', text: 'The sum is off.' } },
        calls(10),
        { kind: 'claim_recorded', attempt: 10, claim: { by: 'Engineering', text: '{"notes": "", "to_the_operator": "x"}' } },
        answered(10, 'Count right.'),
        { kind: 'control_requested', task: TASK, control: { control: 'redirect', prompt: 'Count right.' } },
      ),
    ).toEqual(['You asked the CTO what went wrong', 'CTO reads the work', 'Read a.rs', 'Made notes about it', 'CTO: It counts wrong.', 'The CTO wants to tell the crew something', 'You agreed, and the crew goes on with that']);
    expect(lines(said('Why?'), { kind: 'talk_closed', task: TASK }, calls(10), answered(10))).toEqual(['You to the CTO: Why?', 'You left the talk']);
  });

  it('is in the bar, and the last one counts', () => {
    const say = (running: boolean, ...events: Event[]) =>
      saying({ running: undefined, planning: undefined, open: undefined, ended: null, left: undefined, held: false, loading: null, status: { running, reviewing: [] } as unknown as Status, talk: talkedAbout([...fold(...STUCK, ...events).tasks.values()]) });
    expect(say(true, said(''), calls(10))).toMatchObject({ who: 'cto', tone: 'busy' });
    expect(say(false, said(''), answered(10))).toMatchObject({ text: 'The CTO has answered you', tone: 'ask' });
    expect(say(false).text).toBe('The crew is free');
  });
});

it('remembers the last check that said no, so that the land looks the same after the page was opened again', () => {
  expect(warTask(view()).thrown).toEqual({ since: 0, by: 'coder' });

  const next = fold(...STUCK, moved('engaged'), { kind: 'attempt_started', task: TASK }, { kind: 'tool_call_ended', attempt: 11, tool: 'edit_file', exit: null, output: 'edited a.rs: x' });
  expect(warTask(next.tasks.get(TASK)!).thrown).toEqual({ since: 1, by: 'coder' });
  expect(warTask(fold(...STUCK.slice(0, 6)).tasks.get(TASK)!).thrown).toBeNull();
});
