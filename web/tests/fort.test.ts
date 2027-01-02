import { describe, expect, it } from 'vitest';
import type { OrderView, TaskView } from '../src/log/campaign';
import { orderOnTable } from '../src/war/board';
import { buildContours } from '../src/war/contours';
import { GROUNDS, LAND, type Pt } from '../src/war/fort';
import { CORE, LAND_EDGE, LAND_STRIDE, buildLand, buildWear } from '../src/war/land';
import { LOOKS } from '../src/war/looks';
import { MODELS, SKINS } from '../src/war/models';
import { THING_STRIDE, buildScatter } from '../src/war/scatter';
import { seedOf } from '../src/war/table';
import { SHIELD, type Theatre, UNIT, assignTargets, fronts, makeTheatre } from '../src/war/theatre';
import { Battle } from '../src/war/battle';
import { FIELD, Territory } from '../src/war/territory';

const broken = (list: ArrayLike<number>) => {
  for (let i = 0; i < list.length; i++) if (!Number.isFinite(list[i])) return true;
  return false;
};
const inside = ([x, y]: Pt, ring: readonly Pt[]) => {
  let odd = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [[ax, ay], [bx, by]] = [ring[i], ring[j]];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) odd = !odd;
  }
  return odd;
};

const all: Theatre[] = Array.from({ length: 60 }, (_, i) => makeTheatre(i * 7919 + 1));
const each = (check: (t: Theatre, name: string) => void) => all.forEach((t) => check(t, `fortress ${t.seed} (${t.ground}, ${t.fort.plan})`));

describe('every fortress', () => {
  it('has its guns and outposts outside, and everything that is worth something behind the wall', () => {
    each(({ fort }, name) => {
      const ring = fort.walls[0];
      const kinds = (test: (p: Pt) => boolean) => fort.parts.filter((p) => p.zone !== 'wall' && test([p.x, p.y])).map((p) => p.kind);
      const [within, without] = [kinds((p) => inside(p, ring)), kinds((p) => !inside(p, ring))];
      for (const kind of ['hq', 'radar', 'power', 'factory']) {
        expect(within, name).toContain(kind);
        expect(without, name).not.toContain(kind);
      }
      expect(without.filter((k) => ['cannon', 'flak', 'sam', 'bunker', 'outpost'].includes(k)).length, name).toBeGreaterThanOrEqual(6);
      expect(without, name).toContain('outpost');
      expect(fort.parts.filter((p) => p.kind === 'hq'), name).toHaveLength(1);
    });
  });

  it('has a way in that leads through the gate, and targets that lie deeper and deeper', () => {
    each(({ fort, spots, gate, length, way }, name) => {
      const door = fort.parts.find((p) => p.kind === 'gate' && p.size === 1)!;
      const at = way(gate);
      expect(Math.hypot(at[0] / UNIT - door.x, at[1] / UNIT - door.y), name).toBeLessThan(1.5);
      expect(spots.length, name).toBeGreaterThanOrEqual(8);
      expect(spots[spots.length - 1].kind, name).toBe('hq');
      spots.forEach((s, i) => {
        if (i) expect(s.depth, name).toBeGreaterThanOrEqual(spots[i - 1].depth);
        // the squads have a place in front of it, on the way
        expect(s.s, name).toBeGreaterThanOrEqual(0);
        expect(s.s, name).toBeLessThanOrEqual(length);
      });
    });
  });

  it('stands on dry ground, and lets nobody stand in somebody else', () => {
    each(({ fort, pieces }, name) => {
      for (const p of fort.parts) {
        if (fort.water !== null && p.zone !== 'wall') expect(fort.height(p.x, p.y), `${name}: ${p.kind}`).toBeGreaterThan(fort.water);
        expect(Math.hypot(p.x, p.y), name).toBeLessThan(LAND + 4);
        expect(MODELS, name).toHaveProperty(p.kind);
      }
      const large = pieces.filter((p) => p.spot >= 0);
      for (const a of large) for (const b of large) if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y) / UNIT, `${name}: ${a.kind}, ${b.kind}`).toBeGreaterThan(1.8);
    });
  });

  it('is the same one every time, and another one for every number', () => {
    const plain = ({ fort, spots }: Theatre) => JSON.stringify([fort.parts, fort.way, fort.things.length, spots]);
    for (const t of all.slice(0, 6)) expect(plain(makeTheatre(t.seed))).toBe(plain(t));
    expect(new Set(all.map(plain)).size).toBe(all.length);
    expect(new Set(all.map((t) => t.ground)).size).toBe(GROUNDS.length);
    expect(Object.keys(LOOKS).sort()).toEqual([...GROUNDS].sort());
  });

  it('belongs to its order, in every project', () => {
    const seeds = Array.from({ length: 400 }, (_, i) => seedOf(i + 1, 1_700_000_000_000));
    expect(new Set(seeds).size).toBeGreaterThan(395);
    expect(seedOf(12, 1_700_000_000_000)).toBe(seeds[11]);
    expect(seedOf(12, 1_700_000_900_000)).not.toBe(seeds[11]);
    for (const s of seeds) expect(Number.isInteger(s) && s > 0).toBe(true);
  });
});

describe.each(GROUNDS)('the land of the %s', (ground) => {
  const theatre = makeTheatre(all.find((t) => t.ground === ground)!.seed);
  const wear = buildWear(theatre);

  it('gives the graphics card only real numbers, and nothing beyond the horizon', () => {
    const land = buildLand(theatre, wear);
    expect(broken(land.vertices)).toBe(false);
    const corners = land.vertices.length / LAND_STRIDE;
    for (const i of land.indices) {
      if (i >= corners) throw new Error('a corner that does not exist');
      const [x, y] = [land.vertices[i * LAND_STRIDE], land.vertices[i * LAND_STRIDE + 1]];
      if (x * x + y * y >= LAND_EDGE ** 2) throw new Error('beyond the horizon');
    }
    // what lies lower than this is under the glass of the table
    let low = Infinity;
    for (let i = 2; i < land.vertices.length; i += LAND_STRIDE) low = Math.min(low, land.vertices[i]);
    expect(low / UNIT).toBeGreaterThan(-1.2);
    const lines = Object.values(buildContours(land)).filter((l) => typeof l !== 'number');
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(broken(l)).toBe(false);
  });

  it('has nothing on the road, in a building or under water', () => {
    const things = buildScatter(theatre);
    const way = Array.from({ length: 900 }, (_, i) => theatre.way((i / 899) * theatre.length));
    const solid = theatre.pieces.filter((p) => p.spot >= 0 && p.kind !== 'gate');
    for (const [name, list] of Object.entries(things)) {
      expect(MODELS).toHaveProperty(name);
      if (broken(list) || list.length % THING_STRIDE) throw new Error(`${name}: a broken number`);
      for (let i = 0; i < list.length; i += THING_STRIDE) {
        const [x, y] = [list[i], list[i + 1]];
        if (/^(pine|rock|tent|container|truck|ruin)/.test(name)) {
          if (way.some((p) => Math.hypot(x - p[0], y - p[1]) < 0.9 * UNIT)) throw new Error(`${name} stands on the road`);
          if (solid.some((p) => Math.hypot(x - p.x, y - p.y) < 0.9 * UNIT)) throw new Error(`${name} stands in a building`);
        }
        const { water } = theatre.fort;
        if (water !== null && name.startsWith('pine') && theatre.fort.height(x / UNIT, y / UNIT) < water) throw new Error(`${name} stands in the water`);
      }
    }
  });
});

it('has a surface for every model', () => {
  for (const m of Object.values(MODELS)) expect(m.layer).toBeLessThan(SKINS);
});

describe('which target a task gets', () => {
  const { spots } = all[0];
  const task = (id: number, level = 3, createdAt = 0, rated = true) => ({ id: String(id), level, rated, createdAt });

  it('is the headquarters for the last one of a plan, and for an order with one task', () => {
    expect(assignTargets([task(1)], spots).get('1')).toBe(spots.length - 1);
    const four = assignTargets([1, 2, 3, 4].map((i) => task(i)), spots);
    const slots = [1, 2, 3, 4].map((i) => four.get(String(i))!);
    expect(slots[3]).toBe(spots.length - 1);
    expect([...slots].sort((a, b) => a - b)).toEqual(slots); // from the outside in
    expect(new Set(slots).size).toBe(4);
  });

  it('is a harder one for a harder task', () => {
    const level = (l: number) => spots[assignTargets([task(1, l), task(2, 5)], spots).get('1')!].level;
    expect(level(9)).toBeGreaterThan(level(1) + 3);
  });

  it('never changes when more tasks come, and nobody shares one', () => {
    const plan = [1, 2, 3].map((i) => task(i, i * 2));
    const before = assignTargets(plan, spots);
    const later = assignTargets([...plan, task(9, 4, 90_000), task(10, 2, 95_001)], spots);
    for (const [id, slot] of before) expect(later.get(id)).toBe(slot);
    expect(new Set(later.values()).size).toBe(5);
    const many = assignTargets(Array.from({ length: 60 }, (_, i) => task(i + 1, 1 + (i % 10))), spots);
    expect(many.size).toBe(spots.length);
    expect(new Set(many.values()).size).toBe(spots.length);
  });

  it('stays the same once the attack has begun, whatever is added or rated then', () => {
    const before = assignTargets([task(1, 3, 0, false), task(2, 3, 0, false)], spots);
    const after = assignTargets([task(1, 9), task(2, 1), task(3, 5, 2000), task(4, 5, 9000)], spots, before);
    for (const [id, slot] of before) expect(after.get(id)).toBe(slot);
    expect(new Set(after.values()).size).toBe(4);
  });

  it('leaves no gun without a task that silences it', () => {
    each((t, name) => {
      const taken = [...assignTargets([1, 2, 3].map((i) => task(i, i * 3)), t.spots).values()];
      const { of, fronts: all } = fronts(t, taken);
      expect([...of].every((slot) => taken.includes(slot)), name).toBe(true);
      for (const f of all.values()) for (const aim of [f.guns, f.wall, f.target]) expect(aim.size * SHIELD, name).toBeGreaterThan(0);
    });
  });
});

it('colours the ground of a target in its own colour, and the rest not at all', () => {
  const battle = new Battle(all[1]);
  const field = new Territory(all[1]);
  const war = (phase: 'taken' | 'waiting') => [{ id: '1', title: 'a', level: 3, rated: true, phase, agentId: null, progress: 0, thrown: null, startedAt: null, finishedAt: null, createdAt: 0 }];
  const sum = (which: number) => field.pixels.reduce((n, v, i) => (i % 4 === which ? n + v : n), 0);
  battle.update(war('waiting'), []);
  battle.step(1 / 60);
  field.paint(battle);
  expect(field.pixels).toHaveLength(FIELD * FIELD * 4);
  expect(sum(0)).toBe(0);
  battle.update(war('taken'), []);
  for (let i = 0; i < 120; i++) battle.step(1 / 60);
  field.paint(battle);
  expect(sum(0)).toBeGreaterThan(10);
  expect(sum(1)).toBe(0);
  expect(CORE).toBeGreaterThan(LAND * UNIT);
});

describe('whose mission is on the table', () => {
  const task = (id: number, order: number, state: TaskView['state'], at: number) => ({ id, order, state, startedAt: at, finishedAt: null, createdAt: at }) as TaskView;
  const order = (id: number, state: OrderView['state'], startedAt: number) => ({ id, state, startedAt }) as OrderView;
  const tasks = [task(1, 10, 'accomplished', 100), task(2, 20, 'accomplished', 200)];

  it('is the one that is looked at, or at work, or the last one', () => {
    expect(orderOnTable([], [], null, null)).toBe(null);
    expect(orderOnTable(tasks, [], null, null)).toBe(20);
    expect(orderOnTable(tasks, [], 1, null)).toBe(10);
    expect(orderOnTable([...tasks, task(3, 30, 'engaged', 50)], [], null, null)).toBe(30);
    expect(orderOnTable(tasks, [order(40, 'planning', 300)], null, null)).toBe(40);
    expect(orderOnTable(tasks, [order(40, 'planned', 300)], null, null)).toBe(40);
    expect(orderOnTable(tasks, [order(40, 'planning', 300)], 1, 20)).toBe(20); // a replay shows its own
  });
});
