import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Battle, SHIELD, SHOT_COLOURS, SHOT_STRIDE, TANK_SCALE, meets } from '../src/war/battle';
import { type WarAgent, type WarTask, assignSlots } from '../src/war/board';
import { buildContours } from '../src/war/contours';
import { CORNER_BYTES, MODELS } from '../src/war/models';
import { Pace } from '../src/war/pace';
import { FIELD_HEIGHT, FIELD_WIDTH, Territory } from '../src/war/territory';
import { DEPTH, LAND_EDGE, LAND_STRIDE, PEAK, PLACE_COUNT, ROAD_LENGTH, SLOT_COUNT, TREE_STRIDE, buildLand, buildTrees, fortSize, heightAt, road, slotLevel, spots } from '../src/war/land';
import { CREWS, SHOT, baseModel } from '../src/war/units';
import { clockText } from '../src/war/wallScreen';

const war = (id: string, level: number, over: Partial<WarTask> = {}): WarTask => ({
  id, title: id, level, rated: true, phase: 'waiting', agentId: null, progress: 0, startedAt: null, finishedAt: null, ...over,
});
const coder: WarAgent = { id: 'coder-01', name: 'Coder', kind: 'coder' };
const allFinite = (list: ArrayLike<number>) => {
  for (let i = 0; i < list.length; i++) if (!Number.isFinite(list[i])) return false;
  return true;
};

describe('the land', () => {
  it('has 40 slots that get harder along the road, and a last target', () => {
    expect(spots).toHaveLength(PLACE_COUNT);
    for (let i = 1; i < SLOT_COUNT; i++) {
      expect(slotLevel(i)).toBeGreaterThanOrEqual(slotLevel(i - 1));
      expect(spots[i].z).toBeGreaterThan(spots[i - 1].z);
    }
    expect(slotLevel(0)).toBe(1);
    expect(slotLevel(SLOT_COUNT - 1)).toBe(9);
    expect(slotLevel(PEAK)).toBe(10);
  });

  it('keeps every fortress clear of the others, of the road and of the rim', () => {
    spots.forEach((a, i) => {
      const size = fortSize(a.level, i);
      spots.slice(i + 1).forEach((b, j) => {
        const need = 2.6 * Math.max(size, fortSize(b.level, i + 1 + j));
        if (Math.hypot(a.x - b.x, a.y - b.y) < need) throw new Error(`slots ${i} and ${i + 1 + j} touch`);
      });
      for (let s = 0; s <= ROAD_LENGTH; s += 0.004) {
        const [x, y] = road(s);
        if (i !== PEAK && Math.hypot(a.x - x, a.y - y) < 1.2 * size) throw new Error(`slot ${i} stands on the road at ${s}`);
      }
      for (let t = 0; t < 2 * Math.PI; t += 0.01) {
        if (Math.hypot(a.x - Math.cos(t), a.y - DEPTH * Math.sin(t)) < 1.2 * size) throw new Error(`slot ${i} stands on the rim`);
      }
      expect(Math.hypot(a.x, a.y / DEPTH)).toBeLessThan(1);
    });
  });

  it('gives the graphics card only real numbers', () => {
    const land = buildLand();
    expect(allFinite(land.vertices)).toBe(true);
    expect(Math.max(...[...land.indices.slice(-600)])).toBeLessThan(land.vertices.length / LAND_STRIDE);
    const contours = buildContours(land);
    expect(contours.minor.length).toBeGreaterThan(contours.major.length);
    expect(contours.major.length % 4).toBe(0);
    expect(allFinite(contours.minor)).toBe(true);
  });

  it('gives every fortress flat ground of its own, and nothing in front of it', () => {
    const { vertices } = buildLand();
    spots.slice(0, PEAK).forEach((spot, slot) => {
      const size = fortSize(spot.level, slot);
      let under = 0;
      for (let i = 0; i < vertices.length; i += LAND_STRIDE) {
        const [x, y, z] = [vertices[i] - spot.x, vertices[i + 1] - spot.y, vertices[i + 2] - spot.z];
        const [ahead, side] = [-y, Math.abs(x)]; // the camera stands at -y
        if (Math.hypot(x, y) < size) {
          under++;
          if (Math.abs(vertices[i + 10] - Math.hypot(x, y)) > 1e-5 || Math.abs(z) > 0.02) throw new Error(`slot ${slot} stands on the ground of another, ${z} off`);
        } else if (ahead > 0.04 && side < size && z > ahead * 0.38 + 0.012) throw new Error(`something ${z} high stands ${ahead} in front of slot ${slot}`);
      }
      expect(under).toBeGreaterThan(20);
    });
  });

  it('has a model for every level and every member of the crew, and all corners of them', () => {
    const corners = inflateSync(readFileSync(new URL('../public/room/models.bin', import.meta.url)));
    let next = 0;
    for (const m of Object.values(MODELS)) {
      expect(m.first).toBe(next);
      expect(m.count % 3).toBe(0);
      next += m.count;
    }
    expect(corners.length).toBe(next * CORNER_BYTES);
    for (let level = 1; level <= 10; level++) expect(baseModel(level).reach).toBeLessThan(1.34); // or it stands in its neighbour
    for (const crew of Object.values(CREWS)) expect(MODELS[crew.model].count).toBeGreaterThan(1000);
  });

  it('plants woods on dry ground, and not in a base', () => {
    const trees = buildTrees();
    expect(trees.length / TREE_STRIDE).toBeGreaterThan(800);
    for (let i = 0; i < trees.length; i += TREE_STRIDE) {
      const [x, y] = trees.subarray(i, i + TREE_STRIDE);
      if (heightAt(x, y) < 0 || spots.some((s, slot) => Math.hypot(x - s.x, y - s.y) < 1.4 * fortSize(s.level, slot))) throw new Error(`a tree stands at ${x}, ${y}`);
    }
  });

  it('colours the ground of every base in its own colour, and nothing twice', () => {
    const territory = new Territory();
    const state = new Float32Array(PLACE_COUNT * 4);
    spots.forEach((_, i) => state.set([i % 2, 1 - (i % 2), 0, 1], i * 4));
    expect(territory.paint(state)).toBe(true);
    expect(territory.paint(state)).toBe(false);
    spots.forEach((s, i) => {
      const column = Math.floor(((s.x + LAND_EDGE) / (2 * LAND_EDGE)) * FIELD_WIDTH);
      const row = Math.floor(((s.y + DEPTH * LAND_EDGE) / (2 * DEPTH * LAND_EDGE)) * FIELD_HEIGHT);
      const [taken, lost] = territory.pixels.subarray((row * FIELD_WIDTH + column) * 4);
      expect(i % 2 ? taken : lost).toBeGreaterThan(0.95);
      expect(i % 2 ? lost : taken).toBeLessThan(0.05);
    });
    expect(Math.max(...territory.pixels)).toBeLessThanOrEqual(1.0001);
  });
});

describe('which slot a task gets', () => {
  it('puts harder tasks higher, also when a level has more tasks than slots', () => {
    const levels = [9, 9, 9, 9, 9, 9, 1, 1, 1, 4, 4, 4, 4, 4, 4, 4, 2, 2, 3, 3, 3, 3, 3, 3, 5, 6, 7, 8, 5, 6, 7, 8, 5, 6, 7, 8, 5, 6, 7, 8];
    const tasks = levels.map((level, i) => war(`t${i}`, level));
    const slots = assignSlots(tasks);
    expect(new Set(slots.values()).size).toBe(40);
    const byslot = tasks.map((t) => [slots.get(t.id)!, t.level]).sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < byslot.length; i++) expect(byslot[i][1]).toBeGreaterThanOrEqual(byslot[i - 1][1]);
  });

  it('uses the right part of the land for a few tasks', () => {
    const slots = assignSlots([war('easy', 1), war('middle', 5), war('hard', 9), war('huge', 10)]);
    expect(slotLevel(slots.get('easy')!)).toBe(1);
    expect(slotLevel(slots.get('middle')!)).toBe(5);
    expect(slotLevel(slots.get('hard')!)).toBe(9);
    expect(slots.get('huge')).toBe(PEAK);
  });

  it('never moves a task that has a slot', () => {
    const before = assignSlots([war('a', 3), war('b', 3)]);
    const after = assignSlots([war('c', 3), war('b', 3), war('d', 1), war('a', 3)], before);
    expect(after.get('a')).toBe(before.get('a'));
    expect(after.get('b')).toBe(before.get('b'));
    expect(new Set(after.values()).size).toBe(4);
  });

  it('fills all 41 places and leaves the rest out', () => {
    const slots = assignSlots(Array.from({ length: 60 }, (_, i) => war(`t${i}`, 6)));
    expect(slots.size).toBe(PLACE_COUNT);
    expect(new Set(slots.values()).size).toBe(PLACE_COUNT);
    expect(assignSlots([]).size).toBe(0);
  });

  it('puts a second level 10 task beside the peak, not on it', () => {
    const slots = assignSlots([war('one', 10), war('two', 10)]);
    expect(slots.get('one')).toBe(PEAK);
    expect(slots.get('two')).toBeLessThan(PEAK);
    expect(slotLevel(slots.get('two')!)).toBe(9);
  });
});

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
    battle.update([war('a', 2), war('b', 8)], [coder]);
    run(0.5);
  });
  const attack = (over: Partial<WarTask> = {}) => battle.update([war('a', 2, { phase: 'fighting', agentId: 'coder-01', ...over }), war('b', 8)], [coder]);

  it('sends the squad, raises the shield and looks there', () => {
    attack();
    run(6);
    const slot = battle.slots.get('a')!;
    expect(battle.focus).toBe(slot);
    expect(battle.shields.get(slot)!.k).toBeGreaterThan(0.8);
    expect(Math.abs(battle.squads.get('coder-01')!.s - (spots[slot].s - 0.125 * TANK_SCALE))).toBeLessThan(0.02);
  });

  /** What is fired in the next seconds: what it is, whose, and how far from the middle of the base it ends */
  const fired = (seconds: number) => {
    battle.shots.length = 0;
    run(seconds);
    const all = [];
    for (let i = 0; i < battle.shots.length; i += SHOT_STRIDE) {
      const s = battle.shots.slice(i, i + SHOT_STRIDE);
      const spot = spots[battle.slots.get('a')!];
      all.push({ shot: s[8], colour: s[11], far: Math.hypot(s[4] - spot.x, s[5] - spot.y, s[6] - spot.z), high: s[6] - spot.z });
    }
    expect(allFinite(battle.shots)).toBe(true);
    return all;
  };

  it('writes every letter of the code on the wall, and also a few of them are worth a shell', () => {
    attack();
    run(6);
    attack({ phase: 'moving' }); // nobody fires now
    expect(fired(3)).toHaveLength(0);
    battle.write('a', 'a.py', 'x = [1,\n\t2]');
    const shells = fired(1.5);
    expect(battle.scripts.get('a')).toMatchObject({ text: 'x = [1,\n  2]', fired: 12 });
    expect(shells.length).toBeGreaterThan(0);
    expect(shells.every((s) => s.shot === SHOT.shell && s.colour === SHOT_COLOURS.coder)).toBe(true);
    expect(fired(3)).toHaveLength(0);
  });

  it('fires faster when more code comes, but never faster than five tanks can', () => {
    attack();
    run(6);
    attack({ phase: 'moving' });
    battle.write('a', 'a.py', 'x'.repeat(200));
    const slow = fired(6).length;
    battle.write('a', 'a.py', 'x'.repeat(9000));
    const fast = fired(6).length;
    expect(slow).toBeGreaterThan(5);
    expect(fast).toBeGreaterThan(slow * 1.5);
    expect(fast).toBeLessThan(6 * 7);
  });

  it.each([
    ['scout', 'fighting', SHOT.round],
    ['coder', 'fighting', SHOT.shell],
    ['qa', 'testing', SHOT.rocket],
    ['cto', 'fighting', SHOT.rocket],
  ] as const)('gives the %s a weapon that ends on the shield, above the ground', (kind, phase, shot) => {
    battle.update([war('a', 5, { phase, agentId: kind })], [{ id: kind, name: kind, kind }]);
    run(8);
    const all = fired(6);
    expect(all.length).toBeGreaterThan(3);
    expect(all.every((s) => s.shot === shot && s.colour === SHOT_COLOURS[kind])).toBe(true);
    const radius = fortSize(5, battle.slots.get('a')!) * SHIELD;
    for (const s of all) {
      expect(s.far).toBeCloseTo(radius, 5);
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
    battle.write('a', 'a.py', 'x'.repeat(9000));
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
    battle.onEvent = (e) => e.kind !== 'fire' && e.kind !== 'hit' && events.push(e.kind);
    attack({ phase: 'taken' });
    attack({ phase: 'taken' });
    run(1);
    expect(events).toEqual(['taken']);
    const slot = battle.slots.get('a')!;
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
    const slot = battle.slots.get('a')!;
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
    fresh.update([war('done', 3, { phase: 'taken' }), war('gone', 4, { phase: 'lost' })], [coder]);
    fresh.step(0.016);
    expect(heard).not.toHaveBeenCalled();
    expect(fresh.light.alarm).toBe(0);
  });

  it('clears the road for the squad that takes over', () => {
    const crew: WarAgent[] = [coder, { id: 'qa', name: 'QA', kind: 'qa' }];
    const at = (agentId: string, phase: WarTask['phase']) => battle.update([war('a', 2, { phase, agentId })], crew);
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
    const now = (a: WarTask['phase'], b: WarTask['phase'], asks = false) => battle.update([war('a', 2, at(a)), war('b', 8, asks ? at(b, 'coder') : at(b))], [coder]);
    const looksAt = () => [...battle.slots].find(([, slot]) => slot === battle.focus)?.[0];
    now('help', 'waiting');
    run(30);
    expect(looksAt()).toBeUndefined();
    now('help', 'fighting');
    run(6);
    expect(looksAt()).toBe('b');
    now('fighting', 'fighting'); // and stays there while that one is at work
    run(6);
    expect(looksAt()).toBe('b');
    now('help', 'taken'); // then back to the whole land
    run(10);
    expect(looksAt()).toBeUndefined();
    now('help', 'help', true); // the crew itself asks something
    run(6);
    expect(looksAt()).toBe('b');
  });

  it('stays where a hand has put it, until somebody is at work', () => {
    attack({ phase: 'taken' });
    battle.lookAt(battle.slots.get('a')!, true);
    run(60);
    expect(battle.focus).toBe(battle.slots.get('a'));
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
    expect(battle.focus).toBe(battle.slots.get('a'));
  });

  it('forgets tasks and agents that are gone', () => {
    attack();
    battle.write('a', 'a.py', 'x');
    run(1);
    battle.update([], []);
    run(1);
    expect([battle.tasks.size, battle.squads.size, battle.shields.size, battle.scripts.size, battle.focus]).toEqual([0, 0, 0, 0, -1]);
  });

  it('keeps going for a long time without growing', () => {
    attack();
    battle.write('a', 'a.py', 'x = 1\n'.repeat(3000));
    run(120);
    expect(battle.shots.length).toBeLessThanOrEqual(12 * 2060);
    expect(allFinite(battle.shots)).toBe(true);
    expect(allFinite(Object.values(battle.camera))).toBe(true);
  });
});
