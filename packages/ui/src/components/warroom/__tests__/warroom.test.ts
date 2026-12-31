import type { Agent, Task } from '@abcc/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Battle } from '../battle';
import { type WarAgent, type WarTask, assignSlots, selectTasks, squadKind, taskPhase, writtenCode } from '../board';
import { buildContours } from '../contours';
import { FORT_STRIDE, PEAK, PLACE_COUNT, SLOT_COUNT, buildForts, buildLand, buildTank, fortSize, slotLevel, spots } from '../mountain';
import { clockText } from '../wallScreen';

const war = (id: string, level: number, over: Partial<WarTask> = {}): WarTask => ({
  id, title: id, level, phase: 'waiting', agentId: null, progress: 0, startedAt: null, finishedAt: null, ...over,
});
const task = (id: string, over: Record<string, unknown> = {}) =>
  ({ id, title: id, status: 'pending', priority: 5, maxIterations: 10, currentIteration: 0, assignedAgentId: null, assignedAt: null, completedAt: null, createdAt: '2026-01-01T00:00:00Z', ...over }) as unknown as Task;
const coder: WarAgent = { id: 'coder-01', name: 'Coder', kind: 'coder' };
const allFinite = (list: ArrayLike<number>) => {
  for (let i = 0; i < list.length; i++) if (!Number.isFinite(list[i])) return false;
  return true;
};

describe('the mountain', () => {
  it('has 40 slots that get harder on the way up, and a peak', () => {
    expect(spots).toHaveLength(PLACE_COUNT);
    for (let i = 1; i < SLOT_COUNT; i++) {
      expect(slotLevel(i)).toBeGreaterThanOrEqual(slotLevel(i - 1));
      expect(spots[i].z).toBeGreaterThan(spots[i - 1].z);
    }
    expect(slotLevel(0)).toBe(1);
    expect(slotLevel(SLOT_COUNT - 1)).toBe(9);
    expect(slotLevel(PEAK)).toBe(10);
  });

  it('gives the graphics card only real numbers', () => {
    const land = buildLand();
    expect(allFinite(land.vertices)).toBe(true);
    expect(Math.max(...[...land.indices.slice(-600)])).toBeLessThan(land.vertices.length / 10);
    const contours = buildContours(land);
    expect(contours.minor.length).toBeGreaterThan(contours.major.length);
    expect(contours.major.length % 4).toBe(0);
    expect(allFinite(contours.minor)).toBe(true);
    expect(allFinite(buildTank())).toBe(true);
  });

  it('builds each fortress on its own slot, for every level', () => {
    for (let level = 1; level <= 10; level++) {
      const mesh = buildForts(new Map([[7, level]]));
      expect(allFinite(mesh)).toBe(true);
      const reach = fortSize(level, 7) * 2;
      for (let i = 0; i < mesh.length; i += FORT_STRIDE) {
        expect(Math.hypot(mesh[i] - spots[7].x, mesh[i + 1] - spots[7].y)).toBeLessThan(reach);
        expect(mesh[i + 10]).toBe(7);
      }
    }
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

  it('uses the right part of the mountain for a few tasks', () => {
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

describe('what the app says', () => {
  it('reads the state of a task', () => {
    expect(taskPhase(task('a'))).toBe('waiting');
    expect(taskPhase(task('a', { status: 'in_progress' }))).toBe('fighting');
    expect(taskPhase(task('a', { status: 'in_progress' }), { status: 'validating' })).toBe('testing');
    expect(taskPhase(task('a', { status: 'completed' }), { status: 'retrying' })).toBe('fighting');
    expect(taskPhase(task('a', { status: 'completed' }), { status: 'passed' })).toBe('taken');
    expect(taskPhase(task('a', { status: 'aborted' }))).toBe('lost');
    expect(taskPhase(task('a', { status: 'needs_human' }))).toBe('help');
  });

  it('shows the work first, then what waits, then the newest results', () => {
    const old = Array.from({ length: 60 }, (_, i) => task(`old${i}`, { status: 'completed', completedAt: new Date(1e12 + i * 1000) }));
    const chosen = selectTasks([...old, task('wait'), task('work', { status: 'in_progress', complexity: 8.6 })]);
    expect(chosen).toHaveLength(PLACE_COUNT);
    expect(chosen.slice(0, 3).map((t) => t.id)).toEqual(['work', 'wait', 'old59']);
    expect(chosen[0].level).toBe(9);
    expect(chosen[1].level).toBe(5);
  });

  it('keeps the level a task was attacked at', () => {
    const level = (over: Record<string, unknown>) => selectTasks([task('rated', over)])[0].level;
    expect(level({ priority: 9 })).toBe(9);
    expect(level({ status: 'completed', complexity: 5, complexitySource: 'actual' })).toBe(9);
    expect(selectTasks([task('never seen', { complexity: 5, complexitySource: 'actual' })])[0].level).toBe(5);
  });

  it('knows the squads', () => {
    expect(squadKind({ id: 'cto-01', type: 'qa' } as Agent)).toBe('cto');
    expect(squadKind({ id: 'qa-01', type: 'qa' } as Agent)).toBe('qa');
    expect(squadKind({ id: 'coder-01', type: 'coder' } as Agent)).toBe('coder');
  });

  it('finds the code in a log row, and only there', () => {
    const row = (action: string, actionInput: unknown) => ({ taskId: 't', action, actionInput });
    expect(writtenCode(row('file_write', { path: 'a.py', content: 'x = 1' }))).toEqual({ file: 'a.py', text: 'x = 1' });
    expect(writtenCode(row('file_write', '{"path":"a.py","content":"x = 1"}'))).toEqual({ file: 'a.py', text: 'x = 1' });
    expect(writtenCode(row('file_write', 'not json'))).toBeNull();
    expect(writtenCode(row('file_read', { path: 'a.py', content: 'x = 1' }))).toBeNull();
    expect(writtenCode(row('file_write', { path: 'a.py', content: '' }))).toBeNull();
    expect(writtenCode(row('file_write', null))).toBeNull();
  });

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
    expect(Math.abs(battle.squads.get('coder-01')!.s - (spots[slot].s - 0.125))).toBeLessThan(0.02);
  });

  it('fires every letter of the code, and nothing but the code', () => {
    attack();
    run(6);
    battle.shots.length = 0;
    battle.write('a', 'a.py', 'x = [1,\n\t2]');
    vi.spyOn(Math, 'random').mockReturnValue(0.99); // no dots in between
    run(3);
    const letters = [];
    for (let i = 0; i < battle.shots.length; i += 12) letters.push(String.fromCharCode(32 + battle.shots[i + 8]));
    vi.restoreAllMocks();
    expect(letters.join('')).toBe('x=[1,2]');
    expect(allFinite(battle.shots)).toBe(true);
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

  it('shows old results without a fanfare', () => {
    const fresh = new Battle();
    const heard = vi.fn();
    fresh.onEvent = heard;
    fresh.update([war('done', 3, { phase: 'taken' }), war('gone', 4, { phase: 'lost' })], [coder]);
    fresh.step(0.016);
    expect(heard).not.toHaveBeenCalled();
    expect(fresh.light.alarm).toBe(0);
  });

  it('leaves the camera to the hand for a while', () => {
    battle.turnBy(0.5);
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
