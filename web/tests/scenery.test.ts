import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Battle } from '../src/war/battle';
import type { WarAgent, WarTask } from '../src/war/board';
import { Effects, FILM, MAX_SPRITES, SPRITE_STRIDE } from '../src/war/effects';
import { LIGHTS } from '../src/war/surface';

const war = (over: Partial<WarTask> = {}): WarTask => ({
  id: '1', title: 'a', level: 3, rated: true, phase: 'fighting', agentId: 'coder-01', progress: 0, thrown: null, startedAt: null, finishedAt: null, createdAt: 0, ...over,
});
const coder: WarAgent = { id: 'coder-01', name: 'Coder', kind: 'coder' };

describe('a replay', () => {
  it('empties the places of tasks that were not there yet', () => {
    const battle = new Battle();
    battle.update([war({ phase: 'taken' }), war({ id: '2', phase: 'lost', agentId: null })], [coder]);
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
      most = Math.max(most, fire());
      lamps = Math.max(lamps, effects.lit);
      burnt += effects.scorches.length;
      effects.scorches.length = 0;
    }
    return { most, burnt, lamps };
  };
  /** What is not the white steam of the power plant, which rises as long as that stands */
  const fire = () => Array.from({ length: effects.count }, (_, i) => effects.sprites.slice(i * SPRITE_STRIDE, (i + 1) * SPRITE_STRIDE)).filter((p) => p[8] < 0.5).length;
  const films = () => Array.from({ length: effects.count }, (_, i) => effects.sprites[i * SPRITE_STRIDE + 5]);

  it('shows nothing where nothing happens', () => {
    battle.update([war({ phase: 'waiting', agentId: null })], [coder]);
    expect(run(6)).toEqual({ most: 0, burnt: 0, lamps: 0 });
  });

  it('lets the guns of a taken fortress smoke, without a flame', () => {
    battle.update([war({ phase: 'taken', agentId: null })], [coder]);
    const after = run(6);
    expect(after).toMatchObject({ burnt: 0, lamps: 0 });
    expect(after.most).toBeGreaterThan(0);
    expect(Math.min(...battle.theatre.pieces.flatMap((p, i) => (p.armed ? [battle.beaten[i]] : [])))).toBe(1);
  });

  it('flashes at the barrel and blasts on the shield while code is written, and not without end', () => {
    battle.update([war()], [coder]);
    battle.write('1', 'a.rs', 'fn main() {} '.repeat(400));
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
    expect(fire()).toBe(0);
  });

  it('forgets everything when the story jumps, and stays calm for who asks for less motion', () => {
    battle.update([war()], [coder]);
    battle.write('1', 'a.rs', 'x'.repeat(4000));
    run(4);
    battle.cut();
    effects.update(battle, 0);
    expect([fire(), effects.lit, effects.bursts.length, effects.scorches.length]).toEqual([0, 0, 0, 0]);
    battle.calm = true;
    battle.update([war()], [coder]);
    battle.write('1', 'a.rs', 'x'.repeat(4000));
    run(3);
    expect([effects.bursts.length, films().includes(FILM.blast)]).toEqual([0, false]);
  });

  it('never has more than the graphics card was told', () => {
    battle.update(Array.from({ length: 41 }, (_, i) => war({ id: `${i}`, level: 1 + (i % 10), phase: 'lost', agentId: null })), [coder]);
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
