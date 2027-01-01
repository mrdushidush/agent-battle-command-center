import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Battle } from '../src/war/battle';
import type { WarAgent, WarTask } from '../src/war/board';
import { Effects, FILM, MAX_SPRITES, SPRITE_STRIDE } from '../src/war/effects';
import { ROAD_LENGTH, buildLand, buildTrees, fortSize, heightAt, road, spots } from '../src/war/land';
import { MODELS, SKINS } from '../src/war/models';
import { THING_STRIDE, buildScatter, surveyor } from '../src/war/scatter';
import { LIGHTS } from '../src/war/surface';

const war = (over: Partial<WarTask> = {}): WarTask => ({
  id: 'a', title: 'a', level: 3, rated: true, phase: 'fighting', agentId: 'coder-01', progress: 0, startedAt: null, finishedAt: null, ...over,
});
const coder: WarAgent = { id: 'coder-01', name: 'Coder', kind: 'coder' };

describe('what lies on the land', () => {
  const land = buildLand();
  const things = buildScatter(land, buildTrees());

  it('knows the height of the finished land', () => {
    const at = surveyor(land);
    for (const spot of spots.slice(0, 40)) expect(Math.abs(at(spot.x, spot.y) - spot.z)).toBeLessThan(0.003);
  });

  it('keeps clear of the water, the road and the bases, and is the same every time', () => {
    const way = Array.from({ length: 1200 }, (_, i) => road((i / 1199) * ROAD_LENGTH));
    for (const [name, list] of Object.entries(things)) {
      expect(list.length % THING_STRIDE).toBe(0);
      expect(MODELS).toHaveProperty(name);
      // the small green may stand close to the road
      const away = name === 'grass' || name === 'bush' ? 0.007 : 0.0115;
      for (let i = 0; i < list.length; i += THING_STRIDE) {
        const [x, y, z, size] = list.subarray(i, i + 4);
        if (![x, y, z, size].every(Number.isFinite) || size <= 0) throw new Error(`${name}: a broken number`);
        if (heightAt(x, y) < 0) throw new Error(`${name} stands in the sea at ${x}, ${y}`);
        if (spots.some((s, slot) => Math.hypot(x - s.x, y - s.y) < 1.38 * fortSize(s.level, slot))) throw new Error(`${name} stands in a base at ${x}, ${y}`);
        if (way.some((p) => Math.hypot(x - p[0], y - p[1]) < away)) throw new Error(`${name} stands on the road at ${x}, ${y}`);
      }
    }
    expect(buildScatter(land, buildTrees())).toEqual(things);
  });

  it('puts old wrecks far from every base, so that nobody takes them for a loss', () => {
    for (const name of ['wreck1', 'wreck2', 'ruin1', 'ruin2'] as const) {
      const list = things[name]!;
      for (let i = 0; i < list.length; i += THING_STRIDE) {
        const near = Math.min(...spots.map((s, slot) => Math.hypot(list[i] - s.x, list[i + 1] - s.y) / fortSize(s.level, slot)));
        expect(near).toBeGreaterThan(1.85);
      }
    }
  });

  it('has a surface for every model', () => {
    for (const m of Object.values(MODELS)) expect(m.layer).toBeLessThan(SKINS);
  });
});

describe('a replay', () => {
  it('empties the places of tasks that were not there yet', () => {
    const battle = new Battle();
    battle.update([war({ phase: 'taken' }), war({ id: 'b', phase: 'lost', agentId: null })], [coder]);
    for (let i = 0; i < 120; i++) battle.step(1 / 60);
    expect(battle.places.filter((p) => p.taken > 0.9 || p.lost > 0.9)).toHaveLength(2);
    battle.ripple = { slot: 0, t: 0.2 };
    battle.light.hit = 1;
    battle.cut();
    expect([battle.ripple.slot, battle.light.hit, battle.shots.length]).toEqual([-1, 0, 0]);
    battle.update([], [coder]);
    battle.step(1 / 60);
    expect(battle.places.filter((p) => p.taken || p.lost)).toHaveLength(0);
  });
});

describe('fire and smoke', () => {
  let battle: Battle;
  let effects: Effects;
  beforeEach(() => {
    vi.spyOn(Math, 'random').mockReturnValue(0.4);
    battle = new Battle();
    effects = new Effects();
  });
  /** Runs the battle, and tells what has been seen of it */
  const run = (seconds: number) => {
    let [most, burnt, lamps] = [0, 0, 0];
    for (let t = 0; t < seconds; t += 1 / 60) {
      battle.step(1 / 60);
      effects.update(battle, 1 / 60);
      battle.shots.length = 0; // the renderer takes them
      most = Math.max(most, effects.count);
      lamps = Math.max(lamps, effects.lit);
      burnt += effects.scorches.length;
      effects.scorches.length = 0;
    }
    return { most, burnt, lamps };
  };
  const films = () => Array.from({ length: effects.count }, (_, i) => effects.sprites[i * SPRITE_STRIDE + 5]);

  it('shows nothing where nothing happens', () => {
    battle.update([war({ phase: 'waiting', agentId: null }), war({ id: 'b', phase: 'taken', agentId: null })], [coder]);
    expect(run(6)).toEqual({ most: 0, burnt: 0, lamps: 0 });
  });

  it('flashes at the barrel and blasts on the shield while code is written, and not without end', () => {
    battle.update([war()], [coder]);
    battle.write('a', 'a.rs', 'fn main() {} '.repeat(400));
    const seen = run(8);
    expect(seen.most).toBeGreaterThan(3);
    expect(seen.most).toBeLessThan(40);
    expect(seen.burnt).toBeGreaterThan(0);
    expect(seen.lamps).toBeGreaterThan(0);
    expect(seen.lamps).toBeLessThanOrEqual(LIGHTS);
  });

  it('blows a base up once when it falls, and then it is quiet again', () => {
    battle.update([war()], [coder]);
    run(3);
    battle.update([war({ phase: 'taken' })], [coder]);
    const fall = run(3);
    expect(fall.most).toBeGreaterThan(5);
    expect(fall.burnt).toBeGreaterThan(9);
    run(4);
    expect(run(3)).toEqual({ most: 0, burnt: 0, lamps: 0 });
  });

  it('lets a lost base burn as long as it is lost', () => {
    battle.update([war()], [coder]);
    run(2);
    battle.update([war({ phase: 'lost' })], [coder]);
    run(10);
    expect(films().filter((f) => f === FILM.plume).length).toBeGreaterThan(0);
    battle.update([war({ phase: 'waiting', agentId: null })], [coder]);
    run(6);
    expect(effects.count).toBe(0);
  });

  it('forgets everything when the story jumps, and stays calm for who asks for less motion', () => {
    battle.update([war()], [coder]);
    battle.write('a', 'a.rs', 'x'.repeat(4000));
    run(4);
    battle.cut();
    effects.update(battle, 0);
    expect([effects.count, effects.lit, effects.bursts.length, effects.scorches.length]).toEqual([0, 0, 0, 0]);
    battle.calm = true;
    battle.update([war()], [coder]);
    battle.write('a', 'a.rs', 'x'.repeat(4000));
    run(3);
    expect([effects.bursts.length, films().includes(FILM.blast)]).toEqual([0, false]);
  });

  it('never has more than the graphics card was told', () => {
    battle.update(Array.from({ length: 41 }, (_, i) => war({ id: `t${i}`, level: 1 + (i % 10), phase: 'lost', agentId: null })), [coder]);
    run(2);
    expect(effects.count).toBeLessThanOrEqual(MAX_SPRITES);
    for (const v of effects.sprites) if (!Number.isFinite(v)) throw new Error('a broken number');
  });
});

describe('the shaders', () => {
  it('ask whether a point is cut off before anything else: Direct3D fails otherwise, and the picture is gone', async () => {
    const all = { ...(await import('../src/war/shaders')), ...(await import('../src/war/surface')), ...(await import('../src/war/shots')) };
    const users = Object.entries(all).filter(([, s]) => typeof s === 'string' && /void main\(\)\{[^]*cut\(w\)/.test(s)) as [string, string][];
    expect(users.length).toBeGreaterThan(4);
    for (const [name, source] of users) expect(source.slice(source.indexOf('void main(){') + 12), name).toMatch(/^float \w+=cut\(w\)/);
  });
});
