import { describe, expect, it } from 'vitest';
import type { OrderView, TaskView } from '../src/log/campaign';
import type { Status } from '../src/log/events';
import { saying } from '../src/log/moment';
import { firstSentence, forYou } from '../src/ui/Desk';
import { seenHints } from '../src/ui/Hints';

const status = (now: Partial<Status> = {}) => ({ running: false, loading: null, reviewing: [], ...now }) as unknown as Status;
const task = (now: Partial<TaskView>) => ({ id: 1, state: 'engaged', phase: 'change', wrote: '', asks: null, startedAt: 5, ...now }) as TaskView;
const order = (state: OrderView['state']) => ({ id: 1, state }) as OrderView;
const say = (now: Partial<Parameters<typeof saying>[0]>) => saying({ running: undefined, planning: undefined, status: status(), loading: null, ...now });

describe('the line in the bar', () => {
  it('puts a question before everything else', () => {
    const asks = { seq: 1, command: 'rm x' } as TaskView['asks'];
    expect(say({ running: task({ asks }), status: status({ running: true }) })).toMatchObject({ tone: 'ask', text: 'A command waits for your answer' });
  });

  it('says who is at work and on what', () => {
    expect(say({ running: task({ phase: null }) })).toMatchObject({ who: 'scout', since: 5 });
    expect(say({ running: task({}) })).toMatchObject({ who: 'coder', text: 'writes the code' });
    expect(say({ running: task({ wrote: 'src/a.rs' }) }).text).toBe('works on src/a.rs');
    for (const phase of ['measure', 'judge', 'veto'] as const) expect(say({ running: task({ phase }) }).who).toBe('qa');
  });

  it('has words for the time when no task runs', () => {
    expect(say({ planning: order('planning') }).who).toBe('cto');
    expect(say({ loading: 'Qwen' }).text).toBe('Loading Qwen…');
    expect(say({ status: status({ running: true }) }).text).toBe('Getting the model ready…');
    expect(say({ status: status({ reviewing: [{ mission: 1, task: 1, by: 'Grok' }] }) }).text).toBe('Grok reads the result');
    expect(say({}).text).toBe('The crew is free');
  });
});

it('counts what only the operator can move on', () => {
  const tasks = [task({ state: 'awaiting_orders' }), task({ state: 'queued' }), task({ asks: { seq: 1, command: 'x' } as TaskView['asks'] })];
  expect(forYou({ tasks, orders: [order('asks'), order('planned'), order('failed'), order('planning'), order('closed')], ready: [task({})] })).toBe(6);
});

it('shortens a question to its first sentence', () => {
  expect(firstSentence('The tests do not pass. The check says:\n\n3 failed')).toBe('The tests do not pass.');
  expect(firstSentence('Which file is it? a.rs or b.rs')).toBe('Which file is it?');
  expect(firstSentence('v1.2 is old\nreally')).toBe('v1.2 is old');
  expect(firstSentence('')).toBe('');
});

it('remembers only hints that there are', () => {
  expect(seenHints(null)).toEqual([]);
  expect(seenHints('battle gone order')).toEqual(['order', 'battle']);
});
