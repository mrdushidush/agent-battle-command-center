import { describe, expect, it } from 'vitest';
import { latest, newCampaign, results, take, toCome } from '../src/log/campaign';
import type { Event, Logged } from '../src/log/events';
import { missing, reviewerName } from '../src/log/reviewer';
import { currentVoice, hear, join, takeAll } from '../src/log/store';
import { answersText } from '../src/ui/Order';
import { doingText } from '../src/ui/Story';
import { taskPhase } from '../src/war/board';
import { nextToRead, readingTime, sentences } from '../src/log/sentences';
import realRun from './real-run.json';

const log = (...events: Event[]) => events.map((event, i): Logged => ({ seq: i + 1, at_ms: 1000 * (i + 1), event }));
const fold = (events: readonly Logged[]) => {
  const campaign = newCampaign();
  for (const e of events) take(campaign, e);
  return campaign;
};
const created: Event = { kind: 'task_created', mission: 1, title: 'a', prompt: 'do a' };
const started: Event = { kind: 'attempt_started', task: 1 };
const to = (state: string): Event => ({ kind: 'task_transitioned', task: 1, to: { state } }) as Event;
const ran = (tool: string, output: string, exit: number | null = null, unmeasured: object | null = null): Event => ({ kind: 'tool_call_ended', attempt: 2, tool, exit, output, unmeasured });
const lines = (...events: Event[]) => (fold(log(created, started, ...events)).feeds.get(1) ?? []).map(({ text, more, ok }) => ({ text, more, ok }));

describe('a review', () => {
  const won: Event[] = [created, started, to('accomplished')];
  const asked: Event = { kind: 'review_asked', mission: 7, task: 1, attempt: 2, by: 'Grok', files: ['a.rs'], left_out: ['b.rs'], bytes: 5200 };
  const serious = { place: 'a.rs:3', problem: 'It counts twice', shows: 'Two clicks, two counts.', serious: true };
  const made: Event = { kind: 'review_made', mission: 7, task: 1, attempt: 2, by: 'Grok', verdict: 'Nearly.', findings: [serious, { ...serious, serious: false }], spent: { ms: 49_400, micro_dollars: 8000 } };
  const back: Event = { kind: 'sent_back', task: 1, by: 'Grok', points: 'It counts twice' };

  it('belongs to the task whose work was read, and not to the order', () => {
    const campaign = fold(log(...won, asked));
    expect(campaign.orders.size).toBe(0);
    expect(campaign.tasks.get(1)?.review).toMatchObject({ by: 'Grok', attempt: 2, state: 'asked', leftOut: ['b.rs'], sentBack: false });
  });

  it('is told with what it found, what it took, and what came of it', () => {
    const campaign = fold(log(...won, asked, made, back));
    expect(campaign.tasks.get(1)?.review).toMatchObject({ state: 'made', verdict: 'Nearly.', sentBack: true });
    const told = campaign.feeds.get(1)!.slice(-3);
    expect(told.map(({ kind, text, ok }) => [kind, text, ok])).toEqual([
      ['part', 'Grok reads the work', null],
      ['say', 'Nearly.', false],
      ['part', 'Back to the crew, with what Grok found', null],
    ]);
    expect(told[0].more).toBe('Sent: a.rs (6 KB in all)\nToo long to send whole: b.rs');
    expect(told[1].more).toContain('Found 1 serious, 1 small (49 s, $0.008)\n\nSerious: It counts twice (a.rs:3)\nTwo clicks, two counts.');
    // the page tells the lines apart by their place in the log
    expect(new Set(told.map((l) => l.seq)).size).toBe(3);
  });

  it('that did not come says why, and the work is as good as before', () => {
    const task = fold(log(...won, { kind: 'review_failed', mission: 7, task: 1, attempt: 2, by: 'Grok', why: 'You skipped it.' })).tasks.get(1);
    expect(task).toMatchObject({ state: 'accomplished', review: { state: 'failed', why: 'You skipped it.' } });
  });

  it('says what is missing before anybody can read', () => {
    const nobody = { who: 'nobody', model: 'x', grok: { installed: true, signed_in: false }, claude: { signed_in: true, models: [{ id: 'x', name: 'Claude X', input: 1, output: 2 }] } } as const;
    expect(reviewerName(nobody)).toBe(null);
    expect(reviewerName({ ...nobody, who: 'claude' })).toBe('Claude X');
    expect(missing(nobody, 'nobody')).toBe('');
    expect(missing(nobody, 'grok')).toContain('grok login');
    expect(missing({ ...nobody, grok: { installed: false, signed_in: false } }, 'grok')).toContain('not on this computer');
    expect(missing(nobody, 'claude')).toBe('');
  });
});

describe('the feed', () => {
  it('tells a real run part by part, and ends with the result', () => {
    const feed = fold(realRun as unknown as Logged[]).feeds.get(2)!;
    expect(feed.filter((l) => l.kind === 'part').map((l) => l.text)).toEqual(['Scout looks around', 'Coder gets to work', 'QA reads the change']);
    expect(feed.filter((l) => l.kind === 'check').map((l) => l.ok)).toEqual([true, true, true]);
    expect(feed.at(-1)).toMatchObject({ kind: 'end', text: 'Won: every check passed', ok: true });
    expect(feed.every((l) => l.text.trim())).toBe(true);
  });

  it('says what a tool did in its own short words', () => {
    expect(
      lines(
        ran('read_file', 'src/lib.rs lines 1-59 of 59\n/// a'),
        ran('read_file', 'src/lib.rs lines 5-9 of 59\nx'),
        ran('list_files', '5 entries under . to depth 2\nsrc/'),
        ran('edit_file', 'edited src/lib.rs: replaced 1 occurrence at line 6; the file now has 29 lines\nlines 5-22 now read:\nfn a() {}'),
        ran('write_file', 'created src/b.rs (773 bytes, 44 lines)'),
        ran('bash', '$ cargo test\nexit 101 in 900 ms\n--- stdout ---\nno', 101),
        ran('run_tests', '$ cargo test\nexit 0 in 9 ms\ntest result: ok. 4 passed; 0 failed;\ntest result: ok. 2 passed; 0 failed;', 0),
        ran('bash', '$ python -m pytest -q\nexit 1 in 9 ms\n1 failed, 5 passed in 0.1s', 1),
        ran('bash', '$ cargo check\nexit 0 in 9 ms', 0),
        ran('bash', '$ date\nexit 1 in 9 ms', 1),
        ran('edit_file', 'edit_file: src/lib.rs: old_text appears 5 times', null, { why: 'failed_before_running' }),
      ),
    ).toEqual([
      { text: 'Read src/lib.rs', more: '/// a', ok: null },
      { text: 'Read src/lib.rs, lines 5 to 9', more: 'x', ok: null },
      { text: 'Looked into the project', more: 'src/', ok: null },
      { text: 'Changed src/lib.rs', more: 'fn a() {}', ok: null },
      { text: 'Wrote src/b.rs', more: '', ok: null },
      { text: 'The tests fail', more: '$ cargo test\nexit 101 in 900 ms\n--- stdout ---\nno', ok: false },
      { text: 'The tests pass: 6 of 6 passed', more: '$ cargo test\nexit 0 in 9 ms\ntest result: ok. 4 passed; 0 failed;\ntest result: ok. 2 passed; 0 failed;', ok: true },
      { text: 'The tests fail: 1 of 6 failed', more: '$ python -m pytest -q\nexit 1 in 9 ms\n1 failed, 5 passed in 0.1s', ok: false },
      { text: 'The code builds', more: '$ cargo check\nexit 0 in 9 ms', ok: true },
      { text: 'Ran date (it failed)', more: '$ date\nexit 1 in 9 ms', ok: false },
      { text: 'The change to src/lib.rs did not fit. It tries again.', more: 'edit_file: src/lib.rs: old_text appears 5 times', ok: false },
    ]);
  });

  it('does not call a pause a failure', () => {
    const cancelled: Event = { kind: 'attempt_ended', task: 1, attempt: 2, outcome: { outcome: 'uncertain', why: { why: 'cancelled' } } };
    expect(lines({ kind: 'control_requested', task: 1, control: { control: 'pause' } }, cancelled, to('holding')).map((l) => l.text)).toEqual([
      'You pressed Pause',
      'Paused. The work so far is kept.',
    ]);
  });
});

describe('a command that waits', () => {
  const asked: Event = { kind: 'permission_asked', task: 1, command: 'npm install x' };
  const after = (...events: Event[]) => fold(log(created, started, to('engaged'), asked, ...events));

  it('needs the operator until it is answered, and then the answer takes its place', () => {
    const open = after().tasks.get(1)!;
    expect(open.asks).toEqual({ seq: 4, command: 'npm install x' });
    expect(taskPhase(open)).toBe('help');
    const done = after({ kind: 'permission_answered', task: 1, asked: 4, allowed: false });
    expect(done.tasks.get(1)!.asks).toBeNull();
    expect(taskPhase(done.tasks.get(1)!)).toBe('fighting');
    expect(done.feeds.get(1)!.map((l) => l.text)).toEqual(['You refused: npm install x']);
  });

  it('ends with the try it belongs to', () => {
    expect(after({ kind: 'attempt_ended', task: 1, attempt: 2, outcome: { outcome: 'hard_failure' } }).tasks.get(1)!.asks).toBeNull();
  });
});

it('remembers what was pressed until it has happened', () => {
  const pause: Event = { kind: 'control_requested', task: 1, control: { control: 'pause' } };
  const pressed = [created, started, to('engaged'), pause];
  expect(fold(log(...pressed)).tasks.get(1)!.ordered).toBe('pause');
  expect(fold(log(...pressed, to('holding'))).tasks.get(1)!.ordered).toBeNull();
});

it('puts the pieces of one thought together', () => {
  expect(join([{ kind: 'thinking', text: 'Let ' }], [{ kind: 'thinking', text: 'me' }, { kind: 'writing', tool: 'bash' }, { kind: 'text', text: 'a' }])).toEqual([
    { kind: 'thinking', text: 'Let me' },
    { kind: 'writing', tool: 'bash' },
    { kind: 'text', text: 'a' },
  ]);
});

it('says what runs right now, also when the call was cut off', () => {
  expect(doingText('bash', '{"command":"cargo test"}')).toBe('Running cargo test');
  expect(doingText('git', '{"args":["status"]}')).toBe('Running git status');
  expect(doingText('read_file', '{"path":"src/lib.rs"}')).toBe('Reading src/lib.rs');
  expect(doingText('write_file', '{"path":"src/li')).toBe('write file');
});

it('stays on the task that was paused, although others are newer', () => {
  const campaign = fold(log(created, started, to('engaged'), { kind: 'task_created', mission: 1, title: 'b', prompt: 'b' }, to('holding')));
  const feedOf = (id: number) => campaign.feeds.get(id) ?? [];
  expect(latest([...campaign.tasks.values()], feedOf)?.id).toBe(1);
  expect(latest([], feedOf)).toBeUndefined();
});

it('shows the beginning of a long report, and the rest behind a click', () => {
  const say = (text: string): Event => ({ kind: 'claim_recorded', attempt: 2, claim: { by: 'Recon', text } });
  const long = `## Brief\n\n**What matters:**\n\n- **File:** \`src/lib.rs\`\n${'more words '.repeat(40)}`;
  expect(lines(say('Done.'), say(long), say('{"assessment":"It is fine.","findings":[]}'))).toEqual([
    { text: 'Done.', more: '', ok: null },
    { text: 'File: src/lib.rs', more: long.trim(), ok: null },
    { text: 'It is fine.', more: '', ok: null },
  ]);
});

it('says so when the model gave no answer', () => {
  const ended = (finish: { finish: string; content_empty?: boolean }): Event => ({ kind: 'model_call_ended', attempt: 2, finish });
  const texts = lines(ended({ finish: 'stop' }), ended({ finish: 'length', content_empty: false }), ended({ finish: 'length', content_empty: true }), ended({ finish: 'truncated' })).map((l) => l.text);
  expect(texts).toEqual(['Thought for too long and gave no answer.', 'The model broke off in the middle.']);
});

it('shows the command that runs, also when the page is opened in the middle of it', () => {
  const call = (tool: string, args: string) => ({ kind: 'call' as const, tool, arguments: args });
  const begins = (tool: string): Event => ({ kind: 'tool_call_started', attempt: 2, tool }) as Event;
  const answered: Event = { kind: 'model_call_ended', attempt: 2, finish: { finish: 'tool_calls' } };
  // the server sends the words of this turn first, then the whole log
  hear({ turn: 3 });
  hear({ said: [call('read_file', '{"path":"a"}'), call('bash', '{"command":"cargo test"}')] });
  takeAll(log(created, started, answered, begins('list_files'), ran('list_files', ''), answered, begins('read_file'), ran('read_file', ''), begins('bash')));
  expect(currentVoice().doing).toEqual(call('bash', '{"command":"cargo test"}'));
  takeAll(log(ran('bash', '', 0)).map((e) => ({ ...e, seq: e.seq + 100 })));
  expect(currentVoice().doing).toBeNull();
});

it('does not call an answered task paused', () => {
  const back = { kind: 'task_transitioned', task: 1, from: { state: 'awaiting_orders' }, to: { state: 'holding' } } as Event;
  expect(lines(back, { kind: 'control_requested', task: 1, control: { control: 'redirect', prompt: 'add a test' } } as Event).map((l) => l.text)).toEqual(['You said: add a test']);
});

it('asks in plain words, with the whole question behind a click', () => {
  const question = 'The structural rung refused this change. The change is snapshotted at 363b, and this is what the check said:\n\nthe attempt changed no file\n\nSay which.';
  const ask = (q: string): Event => ({ kind: 'operator_prompted', task: 1, question: q }) as Event;
  expect(lines(ask(question), ask('Which file?')).map(({ text, more }) => [text, more])).toEqual([
    ['It stopped and needs your answer. The check said: the attempt changed no file', question],
    ['Which file?', ''],
  ]);
});

it('tells what the operator did with finished work', () => {
  const move = (from: string, to: object) => ({ kind: 'task_transitioned', task: 1, from: { state: from }, to }) as Event;
  const words: Event = { kind: 'control_requested', task: 1, control: { control: 'redirect', prompt: 'and a third line' } };
  const turnedDown = move('accomplished', { state: 'aborted', reason: { reason: 'operator' } });
  // sent back is not paused
  expect(lines(words, move('accomplished', { state: 'holding' })).map((l) => l.text)).toEqual(['You said: and a third line']);
  expect(lines(turnedDown).map((l) => l.text)).toEqual(['You turned it down']);
  expect(lines({ kind: 'change_landed', task: 1, change: 'abcdef0123' }).map((l) => l.text)).toEqual(['Accepted: it is commit abcdef0 now']);
});

it('forgets a task that was ordered again', () => {
  const gone = { kind: 'task_transitioned', task: 1, from: { state: 'accomplished' }, to: { state: 'aborted', reason: { reason: 'superseded' } } } as Event;
  const campaign = fold(log(created, started, gone, { kind: 'task_created', mission: 1, title: 'the same', prompt: 'b' }));
  expect([...campaign.tasks.values()].map((t) => t.title)).toEqual(['the same']);
});

it('says what a check found, not only its name', () => {
  const check = (rung: string, exit: number, counts: { run: number; passed: number; failed: number } | null = null): Event => ({ kind: 'rung_recorded', attempt: 2, outcome: { outcome: 'measured', rung, exit, detail: '', counts } });
  expect(lines(check('acceptance', 0, { run: 6, passed: 6, failed: 0 }), check('acceptance', 1, { run: 6, passed: 4, failed: 2 }), check('veto', 1), check('new_one', 0)).map((l) => l.text)).toEqual([
    'The tests pass: 6 of 6 passed',
    'The tests fail: 2 of 6 failed',
    'Something in it looks like a trick',
    'new_one',
  ]);
});

it('says when a check was no better before the work', () => {
  const before = (outcome: object) => ({ kind: 'checked_before', task: 1, attempt: 2, outcome }) as Event;
  const said = lines(
    before({ outcome: 'measured', rung: 'standard', exit: 1, detail: 'an old fault' }),
    before({ outcome: 'unmeasured', rung: 'acceptance', why: { why: 'failed_before_running', detail: 'error[E0425]' } }),
    before({ outcome: 'measured', rung: 'standard', exit: 0, detail: '' }),
  );
  expect(said.map((l) => l.text)).toEqual(['The same check fails without this work, too', 'The same check fails without this work, too']);
  expect(said.map((l) => l.more)).toEqual(['an old fault', 'error[E0425]']);
});

describe('the words of the model', () => {
  it('become whole sentences, without code', () => {
    const text = '## Plan\n\nThe file has **one** function. I need to add `initials` after it.\n\n```rust\nfn a() { b(); }\n```\n- First I write the function and its tests.\nlet x = a && b;\nThen I run';
    expect(sentences(text)).toEqual(['The file has one function.', 'I need to add initials after it.', 'First I write the function and its tests.']);
    expect(sentences(`${text} all the tests.`).at(-1)).toBe('Then I run all the tests.');
    expect(sentences('Now I read the state of src/lib.rs and')).toEqual([]);
    expect(sentences('')).toEqual([]);
    const plan = 'I know enough now to plan it.\n{"summary": "A timer with a dark page. It counts down.", "tasks": [{"title": "Write the timer and test it", "what": "Create the file src/timer.js first.\\n\\nThen test that it says \\"done\\" at the end.", "level": 3}, {"title": "Put it on';
    expect(sentences(plan)).toEqual(['I know enough now to plan it.', 'A timer with a dark page.', 'Write the timer and test it', 'Create the file src/timer.js first.', "Then test that it says ''done'' at the end."]);
  });

  it('are left out when the model is far ahead', () => {
    const text = (many: number) => 'abcdef'.slice(0, many).replace(/./g, (c) => `This is sentence ${c}. `);
    const first = nextToRead(text(3), 0);
    expect(first?.text).toBe('This is sentence a.');
    expect(nextToRead(text(3), first!.end)?.text).toBe('This is sentence b.');
    const newest = nextToRead(text(6), first!.end);
    expect(newest?.text).toBe('This is sentence f.');
    expect(nextToRead(text(6), newest!.end)).toBeUndefined();
  });

  it('are read on from where the reader is, also when the model says something twice', () => {
    const again = 'I will read the file now.';
    const text = `${again} The tests are in the src folder. ${again}`;
    const read: string[] = [];
    for (let at = 0, s = nextToRead(text, at); s; at = s.end, s = nextToRead(text, at)) read.push(s.text);
    expect(read).toEqual([again, 'The tests are in the src folder.', again]);
  });

  it('are found in a thought of any length', () => {
    const long = `The first sentence counts here. ${'Then it goes on and on. '.repeat(900)}`;
    expect(sentences(long)[0]).toBe('The first sentence counts here.');
    const near = long.length - 30;
    expect(nextToRead(long, near)!.end).toBeGreaterThan(near);
  });

  it('stay long enough to read them', () => {
    expect(readingTime('Short one.')).toBeGreaterThanOrEqual(1800);
    expect(readingTime('a'.repeat(100))).toBeGreaterThan(4000);
    expect(readingTime('a'.repeat(900))).toBe(7000);
  });
});

it('follows an order from the first words to its tasks', () => {
  const plan = { kind: 'plan_made', mission: 1, summary: 'Two parts.', tasks: [{ title: 'one', prompt: 'a', level: 2 }, { title: 'two', prompt: 'b', level: 3 }] } as Event;
  const events: Event[] = [
    { kind: 'mission_created', title: 'More' },
    { kind: 'order_given', mission: 1, text: 'More, please' },
    { kind: 'mission_phase_entered', mission: 1, phase: 'plan' },
    { kind: 'claim_recorded', attempt: 1, claim: { by: 'Engineering', text: 'There is one file.' } },
    { kind: 'claim_recorded', attempt: 1, claim: { by: 'Engineering', text: '{"notes": "Two ways.", "questions": [{"question": "Which?"}]}' } },
    { kind: 'plan_asked', mission: 1, questions: [{ text: 'Which?', suggestions: ['this'] }] },
    { kind: 'plan_replied', mission: 1, text: 'Which?\nthis' },
    plan,
  ];
  const at = (n: number) => fold(log(...events.slice(0, n))).orders.get(1)?.state;
  expect([2, 3, 6, 7, 8].map(at)).toEqual(['waiting', 'planning', 'asks', 'waiting', 'planned']);
  const planned = fold(log(...events));
  expect(planned.orders.get(1)).toMatchObject({ title: 'More', summary: 'Two parts.', plan: [{ title: 'one' }, { title: 'two' }] });
  expect(planned.feeds.get(1)?.map((l) => l.text)).toEqual(['You ordered: More, please', 'CTO reads the repository', 'There is one file.', 'Which?', 'You said: Which?\nthis', 'The plan: 2 tasks']);
  // dropped while the plan was still being written: what comes after that changes nothing
  expect(fold(log(...events.slice(0, 3), { kind: 'order_closed', mission: 1, begun: false }, plan)).orders.get(1)?.state).toBe('closed');
});

it('shows the work of an order when the last of it is done', () => {
  const won = (task: number) => ({ kind: 'task_transitioned', task, to: { state: 'accomplished' } }) as Event;
  const task = { kind: 'task_created', mission: 1, title: 't', prompt: 'p' } as Event;
  const after = { kind: 'task_depends_on', task: 2, on: 1 } as Event;
  const ready = (...events: Event[]) => results([...fold(log(task, task, after, ...events)).tasks.values()]).map((t) => t.id);
  expect(ready(won(1))).toEqual([]);
  expect(ready(won(1), won(2))).toEqual([2]);
  const third = [task, { kind: 'task_depends_on', task: 3, on: 2 } as Event];
  const [created3, edge] = third;
  const campaign = fold(log(task, task, created3, after, edge, won(1), { kind: 'task_transitioned', task: 2, to: { state: 'aborted', reason: { reason: 'operator' } } }));
  expect(results([...campaign.tasks.values()])).toEqual([]);
  const waits = (n: number) => toCome([...fold(log(task, task, created3, after, edge)).tasks.values()], n).map((t) => t.id);
  expect([waits(1), waits(2), waits(3)]).toEqual([[2, 3], [3], []]);
  // went on without the second one
  expect(ready(won(1), { kind: 'task_transitioned', task: 2, to: { state: 'aborted', reason: { reason: 'operator' } } })).toEqual([1]);
});

it('sends each answer with its question', () => {
  const questions = ['Colour?', 'Size?'].map((text) => ({ text, suggestions: [] }));
  expect(answersText(questions, [' red '])).toBe('Colour?\nred\n\nSize?\nYou decide.');
});
