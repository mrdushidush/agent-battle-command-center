import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Battle, SHOT_COLOURS, SHOT_STRIDE, meets } from '../src/war/battle';
import type { WarAgent, WarTask } from '../src/war/board';
import { Pace } from '../src/war/pace';
import { SHIELD, UNIT, makeTheatre } from '../src/war/theatre';
import { SHOT } from '../src/war/units';
import { clockText } from '../src/war/wallScreen';
import { sameLuck } from './luck';

const war = (id: string, level: number, over: Partial<WarTask> = {}): WarTask => ({
  id, title: id, level, rated: true, phase: 'waiting', agentId: null, progress: 0, thrown: null, startedAt: null, finishedAt: null, createdAt: 0, ...over,
});
const coder: WarAgent = { id: 'coder-01', name: 'Coder', kind: 'coder' };
const allFinite = (list: ArrayLike<number>) => {
  for (let i = 0; i < list.length; i++) if (!Number.isFinite(list[i])) return false;
  return true;
};

describe('the size of the picture', () => {
  const draw = (pace: Pace, pictures: number, dt: number) => {
    for (let i = 0; i < pictures; i++) pace.step(dt, Math.min(5e6, pace.pixels));
  };

  it('stays as it is on a card that keeps up, also after a break', () => {
    const pace = new Pace();
    draw(pace, 300, 0.033);
    draw(pace, 5, 0.1);
    draw(pace, 300, 0.033);
    expect(pace.pixels).toBe(Infinity);
  });

  it('shrinks in steps on a card that does not, down to a smallest one', () => {
    const pace = new Pace();
    draw(pace, 50, 0.09);
    expect(pace.pixels).toBe(3e6);
    draw(pace, 2000, 0.09);
    expect(pace.pixels).toBe(1.1e6);
  });

  it('reacts after seconds, however few pictures there are in them, and forgets when there is room again', () => {
    const pace = new Pace();
    draw(pace, 9, 0.4); // 3.6 seconds of a card that is too full
    expect(pace.pixels).toBe(3e6);
    expect(pace.spent).toBe(false);
    draw(pace, 20, 0.4);
    expect(pace.spent).toBe(true);
    pace.reset();
    expect(pace.pixels).toBe(Infinity);
    draw(pace, 5, 0.4); // everything finds its place again
    draw(pace, 300, 0.033);
    for (let i = 0; i < 9; i++) {
      draw(pace, 1, 3600); // a computer that slept
      draw(pace, 60, 0.033);
    }
    expect(pace.pixels).toBe(Infinity);
    draw(pace, 3, 1.3); // and a card that needs more than a second for each
    expect(pace.pixels).toBe(3e6);
  });
});

describe('the wall screen', () => {
  it('writes a clock', () => {
    expect([0, 65, 3725, -4].map(clockText)).toEqual(['0:00', '1:05', '1:02:05', '0:00']);
  });
});

describe('the battle', () => {
  let battle: Battle;
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += 1 / 60) battle.step(1 / 60);
  };
  beforeEach(() => {
    battle = new Battle();
    battle.update([war('1', 2), war('2', 8)], [coder]);
    run(0.5);
  });
  const attack = (over: Partial<WarTask> = {}) => battle.update([war('1', 2, { phase: 'fighting', agentId: 'coder-01', ...over }), war('2', 8)], [coder]);

  it('sends the squad, raises the shield and looks there', () => {
    attack();
    run(6);
    const slot = battle.slots.get('1')!;
    expect(battle.focus).toBe(slot);
    expect(battle.shields.get(slot)!.k).toBeGreaterThan(0.8);
    // in front of what it breaks through first, and not under its shield
    const squad = battle.squads.get('coder-01')!;
    const aim = battle.under(slot);
    expect(Math.abs(squad.s - squad.to)).toBeLessThan(0.02);
    const far = Math.min(...squad.tanks.map((q) => Math.hypot(q.x - aim.x, q.y - aim.y)));
    expect(far).toBeGreaterThan(aim.size * SHIELD);
    expect(far).toBeLessThan(aim.size * SHIELD + 9 * UNIT);
  });

  /** What the crew fires in the next seconds: what it is, whose, and how far from the middle of the base it ends */
  const fired = (seconds: number) => {
    battle.shots.length = 0;
    run(seconds);
    const all = [];
    for (let i = 0; i < battle.shots.length; i += SHOT_STRIDE) {
      const s = battle.shots.slice(i, i + SHOT_STRIDE);
      if (s[11] === SHOT_COLOURS.bad) continue; // the fortress fires back
      const { over } = battle.shields.get(battle.slots.get('1')!)!;
      all.push({ shot: s[8], colour: s[11], far: Math.hypot(s[4] - over.x, s[5] - over.y, s[6] - over.z) / over.size, high: s[6] - over.z });
    }
    expect(allFinite(battle.shots)).toBe(true);
    return all;
  };

  it('writes every letter of the code on the wall, and also a few of them are worth a shell', () => {
    attack();
    run(6);
    attack({ phase: 'moving' }); // nobody fires now
    expect(fired(3)).toHaveLength(0);
    battle.write('1', 'a.py', 'x = [1,\n\t2]');
    const shells = fired(1.5);
    expect(battle.scripts.get('1')).toMatchObject({ text: 'x = [1,\n  2]', fired: 12 });
    expect(shells.length).toBeGreaterThan(0);
    expect(shells.every((s) => s.shot === SHOT.shell && s.colour === SHOT_COLOURS.coder)).toBe(true);
    expect(fired(3)).toHaveLength(0);
  });

  it('fires faster when more code comes, but never faster than five tanks can', () => {
    sameLuck();
    attack();
    run(6);
    attack({ phase: 'moving' });
    let [slow, fast] = [0, 0];
    for (let i = 0; i < 4; i++) {
      battle.write('1', 'a.py', 'x'.repeat(200));
      slow += fired(6).length;
      battle.write('1', 'a.py', 'x'.repeat(9000));
      fast += fired(6).length;
    }
    vi.restoreAllMocks();
    expect(slow).toBeGreaterThan(4 * 5);
    expect(fast).toBeGreaterThan(slow * 1.4);
    expect(fast).toBeLessThan(4 * 6 * 8);
  });

  it.each([
    ['scout', 'fighting', SHOT.round],
    ['coder', 'fighting', SHOT.shell],
    ['qa', 'testing', SHOT.rocket],
    ['cto', 'fighting', SHOT.rocket],
  ] as const)('gives the %s a weapon that ends on the shield, above the ground', (kind, phase, shot) => {
    battle.update([war('1', 5, { phase, agentId: kind })], [{ id: kind, name: kind, kind }]);
    run(8);
    const all = fired(30);
    expect(all.length).toBeGreaterThan(3);
    expect(all.every((s) => s.shot === shot && s.colour === SHOT_COLOURS[kind])).toBe(true);
    for (const s of all) {
      expect(s.far).toBeCloseTo(SHIELD, 4);
      expect(s.high).toBeGreaterThan(0);
    }
  });

  it('finds where a shot meets the shield', () => {
    const near = (dir: readonly number[], want: readonly number[]) => dir.forEach((v, i) => expect(v).toBeCloseTo(want[i], 5));
    near(meets([-3, 0, 0], [0, 0, 0], [0, 0, 0], 1), [-1, 0, 0]);
    near(meets([-3, 0.6, 0], [3, 0.6, 0], [0, 0, 0], 1), [-0.8, 0.6, 0]);
    near(meets([0, 0.5, 0], [3, 0.5, 0], [0, 0, 0], 1), [0, 1, 0]); // under the shield already
    near(meets([0, 3, 0], [3, 3, 0], [0, 0, 0], 1), [0, 1, 0]); // past it
    near(meets([0, 3, 0], [0, 6, 0], [0, 0, 0], 1), [0, 1, 0]); // away from it
  });

  it('knows how many shots are in the air, and forgets them when the story jumps', () => {
    attack();
    run(6);
    battle.write('1', 'a.py', 'x'.repeat(9000));
    let most = 0;
    for (let i = 0; i < 90; i++) {
      battle.step(1 / 60);
      most = Math.max(most, battle.inFlight);
    }
    expect(most).toBeGreaterThan(0);
    const before = battle.cuts;
    battle.cut();
    expect(battle.inFlight).toBe(0);
    expect(battle.cuts).toBe(before + 1);
  });

  it('celebrates a fortress once', () => {
    const events: string[] = [];
    attack();
    run(3);
    battle.onEvent = (e) => (e.kind === 'taken' || e.kind === 'lost') && events.push(e.kind);
    attack({ phase: 'taken' });
    attack({ phase: 'taken' });
    run(1);
    expect(events).toEqual(['taken']);
    const slot = battle.slots.get('1')!;
    expect(battle.places[slot].taken).toBeGreaterThan(0.9);
    run(6);
    expect(battle.shields.has(slot)).toBe(false);
    expect(battle.focus).toBe(-1);
  });

  it('gives the alarm and falls back after a loss, and forgets it on a second try', () => {
    attack();
    run(6);
    const squad = battle.squads.get('coder-01')!;
    const front = squad.s;
    attack({ phase: 'lost' });
    expect(battle.light.alarm).toBe(1);
    run(2);
    expect(squad.s).toBeLessThan(front - 0.08);
    const slot = battle.slots.get('1')!;
    expect(battle.places[slot].lost).toBeGreaterThan(0.9);
    attack();
    run(2);
    expect(battle.places[slot].lost).toBeLessThan(0.1);
  });

  it('puts the squad back in front of the fortress when a replay jumps back', () => {
    attack();
    run(6);
    const squad = battle.squads.get('coder-01')!;
    const front = squad.to;
    attack({ phase: 'lost' });
    run(2);
    expect(squad.s).toBeLessThan(front);
    battle.cut();
    attack();
    expect([squad.s, squad.to]).toEqual([front, front]);
  });

  it('shows old results without a fanfare', () => {
    const fresh = new Battle();
    const heard = vi.fn();
    fresh.onEvent = heard;
    fresh.update([war('1', 3, { phase: 'taken' }), war('2', 4, { phase: 'lost' })], [coder]);
    fresh.step(0.016);
    expect(heard).not.toHaveBeenCalled();
    expect(fresh.light.alarm).toBe(0);
  });

  it('clears the road for the squad that takes over', () => {
    const crew: WarAgent[] = [coder, { id: 'qa', name: 'QA', kind: 'qa' }];
    const at = (agentId: string, phase: WarTask['phase']) => battle.update([war('1', 2, { phase, agentId })], crew);
    at('coder-01', 'fighting');
    run(6);
    at('qa', 'testing');
    run(4);
    const [first, second] = [battle.squads.get('coder-01')!, battle.squads.get('qa')!];
    expect(Math.abs(second.s - second.to)).toBeLessThan(0.02);
    expect(second.s - first.s).toBeGreaterThan(0.25);
    // after the last one the squad stays for a moment, to celebrate
    at('qa', 'taken');
    run(4);
    expect(Math.abs(second.s - second.to)).toBeLessThan(0.02);
  });

  it('goes to where somebody is at work, and not to a task that waits for an answer', () => {
    const at = (phase: WarTask['phase'], agentId = phase === 'help' ? null : 'coder') => ({ phase, agentId });
    const now = (a: WarTask['phase'], b: WarTask['phase'], asks = false) => battle.update([war('1', 2, at(a)), war('2', 8, asks ? at(b, 'coder') : at(b))], [coder]);
    const looksAt = () => [...battle.slots].find(([, slot]) => slot === battle.focus)?.[0];
    now('help', 'waiting');
    run(30);
    expect(looksAt()).toBeUndefined();
    now('help', 'fighting');
    run(6);
    expect(looksAt()).toBe('2');
    now('fighting', 'fighting'); // and stays there while that one is at work
    run(6);
    expect(looksAt()).toBe('2');
    now('help', 'taken'); // then back to the whole land
    run(10);
    expect(looksAt()).toBeUndefined();
    now('help', 'help', true); // the crew itself asks something
    run(6);
    expect(looksAt()).toBe('2');
  });

  it('stays where a hand has put it, until somebody is at work', () => {
    attack({ phase: 'taken' });
    battle.lookAt(battle.slots.get('1')!, true);
    run(60);
    expect(battle.focus).toBe(battle.slots.get('1'));
    battle.lookAt(-1, true);
    battle.zoomBy(2);
    run(60);
    expect([battle.focus, battle.away]).toEqual([-1, true]);
    battle.zoomBy(0.1);
    expect(battle.away).toBe(false);
  });

  it('leaves the camera to the hand for a while', () => {
    battle.panBy(0.1, 0);
    attack();
    run(3);
    expect(battle.focus).toBe(-1);
    run(20);
    expect(battle.focus).toBe(battle.slots.get('1'));
  });

  it('forgets tasks and agents that are gone', () => {
    attack();
    battle.write('1', 'a.py', 'x');
    run(1);
    battle.update([], []);
    run(1);
    expect([battle.tasks.size, battle.squads.size, battle.shields.size, battle.scripts.size, battle.focus]).toEqual([0, 0, 0, 0, -1]);
  });

  it('keeps going for a long time without growing', () => {
    attack();
    battle.write('1', 'a.py', 'x = 1\n'.repeat(3000));
    run(120);
    expect(battle.shots.length).toBeLessThanOrEqual(12 * 2060);
    expect(allFinite(battle.shots)).toBe(true);
    expect(allFinite(Object.values(battle.camera))).toBe(true);
  });

  // ---------- the field
  it('leaves the room when the land is tilted, and not when it is only turned', () => {
    battle.turnBy(0.8, 0);
    expect([battle.outside, battle.away]).toEqual([false, true]);
    battle.turnBy(0, 0.02); // a hand is never quite steady
    expect(battle.outside).toBe(false);
    battle.turnBy(0, -0.5);
    run(3);
    expect(battle.outside).toBe(true);
    expect(battle.camera.out).toBe(1);
    expect(battle.camera.tilt).toBeLessThan(-0.2);
    battle.toTable();
    run(5);
    expect([battle.outside, battle.away, battle.camera.out]).toEqual([false, false, 0]);
    expect(Math.sin(battle.camera.turn)).toBeCloseTo(0, 2);
    expect(battle.camera.tilt).toBeCloseTo(0, 2);
  });

  it('never looks from below the ground, however far it is tilted and wherever it stands', () => {
    for (const seed of [15, 27, 1]) {
      battle.enter(makeTheatre(seed));
      const { reach, tilt } = battle.frame;
      for (let i = 0; i < 24; i++) {
        battle.turnBy(0.5, i % 8 === 7 ? 3 : -3);
        battle.zoomBy(i % 3 ? 1.5 : 0.3);
        battle.panBy(0.3 * Math.sin(i), 0.3 * Math.cos(i * 1.7));
        run(1);
        const c = battle.camera;
        const angle = tilt + c.tilt;
        const [far, high] = [(reach * Math.cos(angle)) / c.zoom, (reach * Math.sin(angle)) / c.zoom];
        const under = battle.theatre.height(c.x - far * Math.sin(c.turn), c.y - far * Math.cos(c.turn));
        expect(c.z + high, `fortress ${seed}, look ${i}`).toBeGreaterThan(under);
        expect(angle).toBeLessThan(Math.PI / 2 + 0.05);
        expect(allFinite(Object.values(c))).toBe(true);
      }
    }
  });

  it('attacks the next fortress too, when its only task has the same number of the target', () => {
    const first = makeTheatre(4);
    let second = makeTheatre(5);
    while (second.spots.length !== first.spots.length) second = makeTheatre(second.seed + 1);
    for (const theatre of [first, second]) {
      battle.enter(theatre);
      battle.update([war('1', 5, { phase: 'fighting', agentId: 'coder-01' })], [coder]);
      run(9);
      const slot = battle.slots.get('1')!;
      const { target, guns } = { target: battle.spots[slot], guns: battle.under(slot) };
      expect(battle.shields.get(slot)?.k).toBeGreaterThan(0.3);
      expect(battle.squads.get('coder-01')!.s).toBeGreaterThan(0.3);
      expect(guns.s).toBeLessThan(target.s); // it has something to break through first
    }
  });

  it('keeps every target where it is when the operator adds a task in the middle of the battle', () => {
    attack({ startedAt: 1 });
    run(1);
    const [one, two] = [battle.slots.get('1'), battle.slots.get('2')];
    battle.update([war('1', 9, { phase: 'fighting', agentId: 'coder-01', startedAt: 1 }), war('2', 1), war('3', 4)], [coder]);
    expect([battle.slots.get('1'), battle.slots.get('2')]).toEqual([one, two]);
    expect(battle.slots.size).toBe(3);
  });

  it('breaks through from the outside in: outposts, then the wall, then the target', () => {
    const only = (over: Partial<WarTask>) => battle.update([war('1', 5, over)], [coder, { id: 'scout', name: 'Scout', kind: 'scout' }, { id: 'qa', name: 'QA', kind: 'qa' }]);
    const at = () => battle.under(battle.slots.get('1')!);
    const silent = () => battle.beaten.filter((b) => b > 0.9).length;
    battle.enter(makeTheatre(4));
    const heart = battle.spots.length - 1;
    only({ phase: 'fighting', agentId: 'scout' });
    expect(battle.slots.get('1')).toBe(heart); // the only task of an order is the whole attack
    const first = at();
    run(8);
    only({ phase: 'fighting', agentId: 'coder-01' });
    const wall = at();
    run(8);
    const [early, standing] = [silent(), battle.beaten.filter((b) => b === 0).length];
    only({ phase: 'testing', agentId: 'qa' });
    const last = at();
    run(8);
    expect(silent()).toBeGreaterThan(early);
    expect(standing).toBeGreaterThan(0);
    expect(first.s).toBeLessThan(wall.s + 0.001);
    expect(wall.s).toBeLessThan(last.s);
    expect(Math.hypot(last.x - battle.spots[heart].x, last.y - battle.spots[heart].y)).toBeLessThan(1e-6);
    only({ phase: 'taken' });
    run(8);
    const guns = battle.theatre.pieces.flatMap((p, i) => (p.armed ? [battle.beaten[i]] : []));
    expect(Math.min(...guns)).toBeGreaterThan(0.9);
  });
});
