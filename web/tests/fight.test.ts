import { beforeEach, describe, expect, it } from 'vitest';
import type { Event } from '../src/log/events';
import { type Step, stepOf } from '../src/log/step';
import { Battle, type BattleEvent, SHOT_COLOURS, SHOT_STRIDE } from '../src/war/battle';
import type { SquadKind, WarAgent, WarTask } from '../src/war/board';
import { isFree, stand } from '../src/war/drill';
import { ROOM } from '../src/war/fort';
import { UNIT, makeTheatre } from '../src/war/theatre';
import { SHOT } from '../src/war/units';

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
});

describe('the fight', () => {
  let battle: Battle;
  let heard: BattleEvent[];
  const run = (seconds: number, each = () => {}) => {
    for (let t = 0; t < seconds; t += 1 / 60) {
      battle.step(1 / 60);
      each();
    }
  };
  const only = (agentId: SquadKind | null, phase: WarTask['phase'] = 'fighting') =>
    battle.update([{ id: '1', title: '1', level: 5, rated: true, phase, agentId, progress: 0, startedAt: 1, finishedAt: null, createdAt: 0 }], crew);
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
    battle = new Battle(makeTheatre(4));
    heard = [];
    battle.onEvent = (e) => heard.push(e);
  });

  it('has two sides, and the fortress only misses as long as nothing has failed', () => {
    only('coder');
    run(8);
    const { enemy, shell } = count(40);
    expect(enemy).toBeGreaterThan(25);
    expect(shell).toBeGreaterThan(15);
    expect(standing()).toBe(5);
    expect(battle.wrecks.filter((w) => w.model === 'tank')).toHaveLength(0);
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

  it('strikes back when the tests fail: a tank burns, the others give way, and another one comes up', () => {
    only('coder');
    run(8);
    battle.act('1', TEST);
    run(1);
    const far = () => Math.max(...squad('coder').tanks.filter((t) => !t.down).map((t) => t.ahead));
    const before = far();
    battle.act('1', ended(false));
    run(2.6);
    expect(standing()).toBe(4);
    expect(far()).toBeLessThan(before - 1.5 * UNIT);
    expect(battle.wrecks.filter((w) => w.model === 'tank')).toHaveLength(1);
    expect(heard.some((e) => e.kind === 'blast')).toBe(true);
    run(14);
    expect(standing()).toBe(5);
    expect(squad('coder').tanks.every((t) => t.ahead > -12 * UNIT)).toBe(true);
  });

  it('never loses the last two, however often the tests fail', () => {
    only('coder');
    run(8);
    let least = 5;
    for (let i = 0; i < 9; i++) {
      battle.act('1', ended(false));
      run(1, () => (least = Math.min(least, standing())));
    }
    expect(least).toBeGreaterThanOrEqual(2);
    expect(least).toBeLessThan(4);
    only('coder', 'lost');
    run(3);
    expect(standing()).toBeGreaterThanOrEqual(2);
    expect(battle.wrecks.length).toBeLessThanOrEqual(9);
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
    expect(standing()).toBe(5);
    expect(count(6).shell).toBeLessThan(storm.shell);
  });

  it('goes on for as long as they run, and stops when the log says so or goes on without a word', () => {
    only('coder');
    run(8);
    const calm = count(6);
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
    expect(after.shell / 3).toBeLessThan(calm.shell * 2);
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
  });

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
