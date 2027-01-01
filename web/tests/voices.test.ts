import { existsSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Event, Logged } from '../src/log/events';
import { Radio, type Spoken, callFor, everyLine } from '../src/war/voices';
import realRun from './real-run.json';

const run = realRun as unknown as Logged[];
const logged = (event: Event): Logged => ({ seq: 1, at_ms: 0, event });
const won = logged({ kind: 'task_transitioned', task: 1, to: { state: 'accomplished' } });
const starts = logged({ kind: 'attempt_started', task: 1 });
const works = logged({ kind: 'attempt_phase_entered', attempt: 1, phase: 'change' });

/** A radio whose clock stands still until the test moves it, and whose lines end when the test says so */
function radio() {
  const said: Spoken[] = [];
  const clock = { now: 100 };
  let over = () => {};
  const it = new Radio(
    (line) => {
      said.push(line);
      return new Promise((done) => (over = done));
    },
    () => clock.now,
    () => 0,
  );
  const end = async () => {
    over();
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  return { it, said, clock, end };
}

describe('the radio', () => {
  it('has a file for every line, and a line for every file', () => {
    const lines = everyLine();
    expect(lines.filter((f) => !existsSync(`public${f}`))).toEqual([]);
    const files = readdirSync('public/voices', { recursive: true }).filter((f) => String(f).endsWith('.mp3'));
    expect(files.length).toBe(new Set(lines).size);
  });

  it('follows a real run: orders, work, checks, a win', () => {
    const calls = run.flatMap(({ event }) => callFor(event) ?? []).map(({ who, cue }) => `${who} ${cue}`);
    expect(calls.slice(0, 2)).toEqual(['scout orders', 'coder work']);
    expect(calls).toContain('qa check');
    expect(calls.at(-1)).toBe('coder won');
  });

  it('lets one voice speak at a time, and then only what came last', async () => {
    const { it: r, said, end } = radio();
    r.hear([starts]);
    r.hear([works]);
    r.hear([logged({ kind: 'review_asked', mission: 1, task: 1, attempt: 1, by: 'Grok', files: [], bytes: 1 })]);
    expect(said.map((l) => l.words)).toEqual(['Acknowledged']);
    await end();
    expect(said.map((l) => [l.who, l.words])).toEqual([
      ['scout', 'Acknowledged'],
      ['cto', 'Under review'],
    ]);
  });

  it('does not lose a win behind something small', async () => {
    const { it: r, said, end } = radio();
    r.hear([starts]);
    r.hear([won]);
    r.hear([works]);
    await end();
    expect(said.at(-1)?.words).toBe('Mission complete');
  });

  it('waits longer for a win than for anything else', async () => {
    const { it: r, said, clock, end } = radio();
    r.hear([starts]);
    r.hear([won]);
    clock.now += 9;
    await end();
    expect(said.at(-1)?.words).toBe('Mission complete');
  });

  it('carries nothing over when the page jumps to another moment', async () => {
    const { it: r, said, end } = radio();
    r.hear([starts]);
    r.hear([won]);
    r.forget();
    await end();
    expect(said.length).toBe(1);
    // the same words would be old news, had it not forgotten
    r.hear([starts]);
    expect(said.length).toBe(2);
  });

  it('says no old news, and nothing twice in a row', async () => {
    const { it: r, said, clock, end } = radio();
    r.hear([starts]);
    r.hear([works]);
    clock.now += 9;
    await end();
    expect(said.length).toBe(1);
    r.hear([starts]);
    expect(said.length).toBe(1);
    clock.now += 30;
    r.hear([starts]);
    expect(said.length).toBe(2);
    expect(said[1].words).not.toBe(said[0].words);
  });
});
