import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Event } from '../src/log/events';
import { type Step, stepOf } from '../src/log/step';
import { Battle, type BattleEvent, SHOT_COLOURS, SHOT_STRIDE } from '../src/war/battle';
import type { SquadKind, WarAgent, WarTask } from '../src/war/board';
import { isFree, stand } from '../src/war/drill';
import { ROOM } from '../src/war/fort';
import { UNIT, makeTheatre } from '../src/war/theatre';
import { SHOT } from '../src/war/units';
import { sameLuck } from './luck';

const crew: WarAgent[] = (['scout', 'coder', 'qa', 'cto'] as const).map((kind) => ({ id: kind, name: kind, kind }));
const TEST: Step = { deed: 'test', over: false, ok: null };
const ended = (ok: boolean): Step => ({ deed: 'test', over: true, ok });

describe('a step of the log', () => {
  const call = (tool: string, output: string, exit: number | null = null) => stepOf({ kind: 'tool_call_ended', attempt: 1, tool, exit, output } as Event);

  it('is a look, a change, a command or a try of the tests', () => {
    expect(call('read_file', 'src/lib.rs lines 1-14 of 14')).toEqual({ deed: 'look', over: true, ok: null });
    expect(call('edit_file', 'edited src/lib.rs: replaced 1 occurrence')).toMatchObject({ deed: 'write' });
    expect(call('bash', '$ pwd && ls\n/workspace', 0)).toEqual({ deed: 'run', over: true, ok: true });
    expect(call('bash', '$ cd /workspace && cargo test 2>&1\nerror', 101)).toEqual({ deed: 'test', over: true, ok: false });
    expect(call('run_tests', '$ cargo test\n6 passed', 0)).toEqual({ deed: 'test', over: true, ok: true });
  });

  it('knows that the tests begin, and nothing about how a command ends that never ran', () => {
    expect(stepOf({ kind: 'tool_call_started', attempt: 1, tool: 'run_tests' } as Event)).toEqual(TEST);
    expect(stepOf({ kind: 'tool_call_started', attempt: 1, tool: 'bash' } as Event)).toBeNull();
    expect(call('bash', 'the operator said no to this command')).toMatchObject({ deed: 'run', ok: null });
    expect(stepOf({ kind: 'attempt_phase_entered', attempt: 1, phase: 'change' } as Event)).toBeNull();
  });

  it('is also a check at the end that says no; one that says yes, or that could not be made, is nothing', () => {
    const rung = (outcome: object) => stepOf({ kind: 'rung_recorded', attempt: 1, outcome: { rung: 'acceptance', ...outcome } } as Event);
    expect(rung({ outcome: 'measured', exit: 101, detail: '' })).toEqual({ deed: 'check', over: true, ok: false });
    expect(rung({ outcome: 'measured', exit: 0, detail: '' })).toBeNull();
    expect(rung({ outcome: 'unmeasured', why: { why: 'timeout' } })).toBeNull();
  });
});

describe('the fight', () => {
  let battle: Battle;
  let heard: BattleEvent[];
  const run = (seconds: number, each = () => {}) => {
    for (let t = 0; t < seconds; t += 1 / 30) {
      battle.step(1 / 30);
      each();
    }
  };
  const only = (agentId: SquadKind | null, phase: WarTask['phase'] = 'fighting') =>
    battle.update([{ id: '1', title: '1', level: 5, rated: true, phase, agentId, progress: 0, thrown: null, startedAt: 1, finishedAt: null, createdAt: 0 }], crew);
  const squad = (kind: SquadKind) => battle.squads.get(kind)!;
  const standing = () => squad('coder').tanks.filter((t) => !t.down).length;
  /** How many shots were fired, of the fortress and of each weapon of the crew */
  const count = (seconds: number) => {
    battle.shots.length = 0;
    run(seconds);
    const all = { enemy: 0, shell: 0, rocket: 0 };
    for (let i = 0; i < battle.shots.length; i += SHOT_STRIDE) {
      if (battle.shots[i + 11] === SHOT_COLOURS.bad) all.enemy++;
      else if (battle.shots[i + 8] === SHOT.rocket) all.rocket++;
      else if (battle.shots[i + 8] === SHOT.shell) all.shell++;
    }
    return all;
  };
  beforeEach(() => {
    sameLuck();
    battle = new Battle(makeTheatre(4));
    heard = [];
    battle.onEvent = (e) => heard.push(e);
  });
  afterEach(() => void vi.restoreAllMocks());
  /** The guns that guard the target, and how many of them still fire */
  const guns = () => battle.theatre.pieces.map((p, i) => ({ p, i })).filter(({ p, i }) => p.armed && battle.of[i] === battle.slots.get('1'));
  const silent = () => guns().filter(({ i }) => battle.beaten[i] > 0.5).length;
  const gate = () => battle.theatre.pieces.findIndex((p) => p.kind === 'gate' && p.size === UNIT);
  const STEP: Step = { deed: 'write', over: true, ok: null };

  it('has two sides', () => {
    only('coder');
    run(8);
    const { enemy, shell } = count(40);
    expect(enemy).toBeGreaterThan(25);
    expect(shell).toBeGreaterThan(15);
  });

  it('gets quiet, and then it breaks loose again', () => {
    only('coder');
    run(10);
    const seconds = Array.from({ length: 90 }, () => count(1)).map(({ enemy, shell }) => enemy + shell);
    const windows = seconds.slice(2).map((_, i) => seconds[i] + seconds[i + 1] + seconds[i + 2]).sort((a, b) => a - b);
    expect(windows[8]).toBeLessThan(windows[windows.length - 9] / 3);
  });

  it('loses a tank or two now and then, but three always go on, and others take their place', () => {
    only('coder');
    run(6);
    const seen: number[] = [];
    run(120, () => seen.push(standing()));
    const lost = battle.wrecks.filter((w) => w.model === 'tank').length;
    expect(lost).toBeGreaterThanOrEqual(3);
    expect(lost).toBeLessThanOrEqual(14);
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(3);
    // most of the time all of them are there
    expect(seen.filter((n) => n === 5).length / seen.length).toBeGreaterThan(0.4);
    only('scout');
    run(60);
    expect(squad('scout').tanks.every((t) => !t.down)).toBe(true);
  });

  it('breaks one gun after the other, step by step, and the gate only when the code is written', () => {
    only('scout');
    run(8);
    const all = guns().length;
    only('coder');
    run(6);
    const before = silent();
    for (let i = 0; i < 6; i++) battle.act('1', STEP);
    run(5);
    const after = silent();
    expect(after).toBeGreaterThan(before);
    for (let i = 0; i < 40; i++) battle.act('1', STEP);
    run(9);
    expect(silent()).toBeGreaterThanOrEqual(after);
    expect(silent()).toBeLessThan(all); // some of them fire to the end
    expect(battle.breached).toBe(false);
    only('qa', 'testing');
    run(9);
    expect([silent(), battle.breached]).toEqual([all, true]);
  });

  it.each([['scout', 'fighting'], ['coder', 'fighting'], ['qa', 'testing']] as const)('fires back at the %s, whatever has fallen already', (kind, phase) => {
    only(kind, phase);
    run(9);
    expect(count(20).enemy).toBeGreaterThan(6);
  });

  it('is quiet when nobody attacks, and while a person is asked', () => {
    only(null, 'waiting');
    expect(count(10)).toEqual({ enemy: 0, shell: 0, rocket: 0 });
    only('coder');
    run(8);
    only('coder', 'help');
    run(2);
    expect(count(10).enemy).toBe(0);
  });

  it('destroys the whole wave when the tests fail, repairs everything, and a new wave comes up', () => {
    only('coder');
    run(6);
    for (let i = 0; i < 8; i++) battle.act('1', STEP);
    run(5);
    expect(silent()).toBeGreaterThan(1);
    battle.act('1', TEST);
    run(1);
    battle.act('1', ended(false));
    run(3);
    expect(standing()).toBe(0);
    expect(battle.wrecks.filter((w) => w.model === 'tank').length).toBeGreaterThanOrEqual(5);
    expect(heard.some((e) => e.kind === 'blast')).toBe(true);
    run(5);
    expect(standing()).toBe(5);
    expect(silent()).toBe(0);
    expect(Math.max(...battle.beaten)).toBe(0);
    run(4);
    const { s, home, tanks } = squad('coder');
    expect(tanks.filter((t) => !t.down && s + t.ahead > (s + home) / 2).length).toBeGreaterThanOrEqual(3);
    run(5);
    // they stand beside the wrecks of the last wave, as long as there is room
    const inside = tanks.filter((t) => !t.down && t.v < 0.01 && battle.wrecks.some((w) => Math.hypot(w.x - t.x, w.y - t.y) < UNIT));
    expect(inside.length).toBeLessThanOrEqual(2);
    for (let i = 0; i < 6; i++) battle.act('1', STEP);
    run(6);
    expect(silent()).toBeGreaterThan(0); // and it goes on from the start
  });

  it.each([['first', true], ['a moment later', false]])('does the same when a check of QA fails, and the log tells it %s', (_, first) => {
    only('qa', 'testing');
    run(12);
    expect([battle.breached, silent()]).toEqual([true, guns().length]);
    const NO: Step = { deed: 'check', over: true, ok: false };
    if (first) battle.act('1', NO);
    only('scout'); // the next try
    if (!first) battle.act('1', NO);
    run(3);
    expect(squad('qa').tanks.filter((t) => !t.down)).toHaveLength(0);
    run(6);
    expect([battle.breached, silent()]).toEqual([false, 0]);
    expect(squad('qa').tanks.every((t) => !t.down)).toBe(true);
    only('coder');
    run(8);
    expect(silent()).toBeGreaterThan(0);
    only('qa', 'testing');
    run(12);
    expect(battle.beaten[gate()]).toBe(1);
  });

  it('holds out however often the tests fail', () => {
    only('coder');
    run(8);
    for (let i = 0; i < 9; i++) {
      battle.act('1', ended(false));
      run(1);
    }
    run(9);
    expect(standing()).toBeGreaterThanOrEqual(3); // one or two may have had bad luck since then
    only('coder', 'lost');
    run(3);
    expect(standing()).toBeLessThan(5);
    expect(battle.wrecks.length).toBeLessThanOrEqual(14);
  });

  it('runs against the wall while the tests run, and the rockets of QA join in from the camp', () => {
    only('coder');
    run(8);
    const calm = count(6);
    expect(calm.rocket).toBe(0);
    battle.act('1', TEST);
    const storm = count(6);
    expect(storm.shell).toBeGreaterThan(calm.shell * 2);
    expect(storm.rocket).toBe(8);
    expect(Math.abs(squad('qa').s - squad('qa').home)).toBeLessThan(0.01);
    battle.act('1', ended(true));
    run(3);
    expect(count(6).shell).toBeLessThan(storm.shell);
  });

  it('goes on for as long as they run, and stops when the log says so or goes on without a word', () => {
    only('coder');
    run(8);
    battle.act('1', TEST);
    const first = count(6);
    run(24);
    const late = count(18);
    expect(late.shell / 3).toBeGreaterThan(first.shell * 0.75);
    expect(late.rocket).toBeGreaterThanOrEqual(8);
    battle.act('1', ended(true));
    run(5);
    expect(count(6).shell).toBeLessThan(first.shell);
    // broken off: the next step comes without an end of the tests
    battle.act('1', TEST);
    run(2);
    battle.act('1', { deed: 'look', over: false, ok: null });
    run(1);
    const after = count(18);
    expect(after.shell / 3).toBeLessThan(first.shell * 0.75);
    expect(after.rocket).toBe(0);
  });

  it('sends a small one ahead when the crew reads, and it comes back', () => {
    only('coder');
    run(8);
    expect(battle.drone.k).toBe(0);
    battle.act('1', { deed: 'look', over: true, ok: null });
    run(3);
    expect(battle.drone.k).toBe(1);
    const over = battle.under(battle.slots.get('1')!);
    expect(Math.hypot(battle.drone.x - over.x, battle.drone.y - over.y)).toBeLessThan(0.2);
    run(8);
    expect(battle.drone.k).toBe(0);
  });

  it('stands another way for every step, and never in a building or in the water', () => {
    expect(new Set([0, 1, 2, 3, 4].map((n) => stand('write', n, 1, 5).join())).size).toBe(5);
    for (const seed of [1, 7, 15, 22, 44]) {
      battle.enter(makeTheatre(seed));
      only('coder');
      run(9);
      const places = new Set<string>();
      for (let i = 0; i < 6; i++) {
        battle.act('1', { deed: (['write', 'look', 'run'] as const)[i % 3], over: true, ok: null });
        run(5);
        const { tanks } = squad('coder');
        places.add(tanks.map((t) => `${Math.round(t.ahead / UNIT)},${Math.round(t.side / UNIT)}`).join(' '));
        for (const t of tanks)
          for (const p of battle.theatre.pieces)
            expect(Math.hypot(t.x - p.x, t.y - p.y), `fortress ${seed}, ${p.kind}`).toBeGreaterThan((ROOM[p.kind] ?? 1) * p.size * (p.kind === 'gate' ? 0 : 0.75));
      }
      expect(places.size, `fortress ${seed}`).toBeGreaterThan(3);
    }
  }, 20_000);

  it('knows where a machine can stand', () => {
    const { theatre } = battle;
    const { x, y } = theatre.spots[theatre.spots.length - 1];
    expect(isFree(theatre, x, y)).toBe(false);
    const [u, v] = theatre.way(battle.squads.size ? 0 : 0.2);
    expect(isFree(theatre, u, v)).toBe(true);
  });

  it('blows the trucks up: the one outside first, and those inside when the gate has fallen', () => {
    const left = (inside: boolean) => battle.convoy.trucks.filter((t) => t.inside === inside && !t.gone).length;
    only(null, 'waiting');
    run(5);
    const [outside, inside] = [left(false), left(true)];
    expect([outside, inside]).toEqual([1, 2]);
    only('coder');
    run(12);
    expect([battle.breached, left(false), left(true)]).toEqual([false, 0, 2]);
    only('qa', 'testing'); // the code is written: the crew is through the wall
    run(12);
    expect([battle.breached, left(true)]).toEqual([true, 0]);
    expect(battle.wrecks.filter((w) => w.model.startsWith('truck'))).toHaveLength(3);
  });

  it('sends new trucks when the gate has been repaired, and blows those up as well', () => {
    const left = () => battle.convoy.trucks.filter((t) => t.inside && !t.gone).length;
    only('coder');
    only('qa', 'testing');
    run(12);
    expect([battle.breached, left()]).toEqual([true, 0]);
    battle.act('1', { deed: 'check', over: true, ok: false });
    only(null, 'help');
    run(12);
    expect([battle.breached, left()]).toEqual([false, 2]);
    only('coder');
    only('qa', 'testing');
    run(14);
    expect([battle.breached, left()]).toEqual([true, 0]);
  });

  it('still has whole guns when the page is opened after a failed check, and ruins as many as were lost since then', () => {
    const open = (thrown: WarTask['thrown'], agentId: SquadKind | null = 'coder') => {
      battle.cut();
      battle.update([{ id: '1', title: '1', level: 5, rated: true, phase: 'fighting', agentId, progress: 0.7, thrown, startedAt: 1, finishedAt: null, createdAt: 0 }], crew);
      return silent();
    };
    const before = open(null);
    expect(before).toBeGreaterThan(1);
    expect(open({ since: 0, by: 'coder' })).toBe(0);
    expect(open({ since: 0, by: 'qa' }, null)).toBe(0);
    const since = open({ since: 6, by: 'coder' });
    expect(since).toBeGreaterThan(0);
    expect(since).toBeLessThan(before);
  });

  it('shows no old battle again: what has fallen lies there without a bang', () => {
    only(null, 'taken');
    run(4);
    expect(battle.convoy.trucks.every((t) => t.gone)).toBe(true);
    expect([heard.length, battle.wrecks.length, battle.blasts.length]).toEqual([0, 0, 0]);
  });

  it('keeps its numbers in order for a long time, at any speed of the pictures', () => {
    only('coder');
    for (const dt of [1 / 240, 1 / 30, 0.1]) {
      for (let i = 0; i < 300; i++) {
        if (i % 60 === 0) battle.act('1', i % 120 ? ended(false) : TEST);
        battle.step(dt);
      }
      for (const q of battle.squads.values()) for (const t of q.tanks) for (const v of [t.x, t.y, t.z, t.heading, t.aim, t.ahead, t.side, t.v]) expect(Number.isFinite(v)).toBe(true);
      for (const t of squad('coder').tanks) expect(Math.abs(t.lean)).toBeLessThan(0.61);
    }
    battle.cut();
    expect([battle.inFlight, battle.wrecks.length, battle.drone.k]).toEqual([0, 0, 0]);
  });
});
