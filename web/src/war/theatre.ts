/**
 * One mission on the table: the fortress of an order in the land's own measure, its targets from
 * the outside in, and the way that leads past them. All of it follows from one number, so the
 * same order has the same fortress in every replay.
 */
import { type Fort, type Ground, type Pt, type Zone, makeFort } from './fort';
import { type Vec3, clamp } from './land';

/** What 1 in the measure of the models is on the land, where half the table is 1: half the length of a tank */
export const UNIT = 0.0165;
/** How far a shield reaches around what it protects */
export const SHIELD = 1.95;

/** What a task can stand for, and how hard a target it is */
const LEVELS: Record<string, number> = { outpost: 1, bunker: 2, barracks: 2, sam: 3, flak: 3, depot: 3, cannon: 4, pad: 4, gate: 5, radar: 5, silo: 7, factory: 7, power: 8, hq: 10 };
/** How much room each of them has around its middle, and how high it is, in the measure of the models */
const SIZES: Record<string, [number, number]> = {
  outpost: [1.7, 2.7], bunker: [1.4, 0.95], barracks: [2.1, 1.1], sam: [1.9, 1], flak: [1.6, 1.3], depot: [2.5, 2.4], cannon: [1.9, 2.1], pad: [2.3, 2.1], gate: [3.3, 3], radar: [2.4, 4.1], silo: [2.2, 2.7], factory: [3.5, 3.6], power: [3.3, 4.2], hq: [4.1, 6.4],
};
/** Everything that shoots, and falls silent before the rest falls */
const ARMED = new Set(['outpost', 'bunker', 'sam', 'flak', 'cannon', 'wallguns', 'tower', 'rampart']);

export interface Spot {
  kind: string;
  x: number;
  y: number;
  z: number;
  /** Against this all effects on it are measured; the shield is SHIELD times as large */
  size: number;
  high: number;
  /** Where along the way the squads stand when they attack it */
  s: number;
  /** How far in it lies, along the way */
  depth: number;
  level: number;
}

export interface Piece {
  kind: string;
  x: number;
  y: number;
  z: number;
  size: number;
  wide: number;
  turn: number;
  lean: number;
  chance: number;
  zone: Zone;
  armed: boolean;
  depth: number;
  /** The target that it is, or -1 */
  spot: number;
}

/** What is attacked first on the way to a target: where it stands, how large it is, and where the squads stand */
export type Aim = Pick<Spot, 'x' | 'y' | 'z' | 'size' | 's'>;

export interface Theatre {
  seed: number;
  ground: Ground;
  fort: Fort;
  pieces: Piece[];
  /** From the outside in; the last one is the headquarters */
  spots: Spot[];
  /** How long the way is, and where the gate stands on it */
  length: number;
  gate: number;
  /** A point of the way at a distance from its start */
  way: (s: number) => Vec3;
  height: (x: number, y: number) => number;
  /** Where the squads wait: how far along the way, and how far beside it */
  camps: { s: number; side: number }[];
}

/** A number between 0 and 1 that always belongs to the same place */
const own = (x: number, y: number) => {
  const q = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return q - Math.floor(q);
};

export function makeTheatre(seed: number, want?: Parameters<typeof makeFort>[1]): Theatre {
  const fort = makeFort(seed, want);
  const line = fort.way;
  const lengths = new Float32Array(line.length);
  line.forEach((p, i) => i && (lengths[i] = lengths[i - 1] + Math.hypot(p[0] - line[i - 1][0], p[1] - line[i - 1][1])));
  const total = lengths[line.length - 1];
  const at = (s: number): Pt => {
    const far = clamp(s, 0, total);
    let [a, b] = [0, line.length - 1];
    while (b - a > 1) {
      const m = (a + b) >> 1;
      if (lengths[m] <= far) a = m;
      else b = m;
    }
    const k = (far - lengths[a]) / (lengths[b] - lengths[a] || 1);
    return [line[a][0] + (line[b][0] - line[a][0]) * k, line[a][1] + (line[b][1] - line[a][1]) * k];
  };
  const height = (x: number, y: number) => {
    const h = fort.height(x / UNIT, y / UNIT);
    return (fort.water === null ? h : Math.max(h, fort.water)) * UNIT;
  };
  const way = (s: number): Vec3 => {
    const [x, y] = at(s / UNIT).map((v) => v * UNIT);
    return [x, y, height(x, y)];
  };

  /** Where the way passes nearest, and how near */
  const passes = (x: number, y: number) => {
    let [best, near] = [0, Infinity];
    for (let s = 0; s <= total; s += 0.5) {
      const p = at(s);
      const d = Math.hypot(p[0] - x, p[1] - y);
      if (d < near) [best, near] = [s, d];
    }
    return [best, near] as const;
  };
  const door = fort.parts.find((p) => p.kind === 'gate' && p.size === 1)!;
  const gate = passes(door.x, door.y)[0];
  /** The place on the way from which the squads can just reach it without standing under its shield */
  const stand = (x: number, y: number, room: number) => {
    const [nearest] = passes(x, y);
    const reach = room + 4.2;
    for (let s = Math.min(nearest, total); s > 0; s -= 0.5) {
      const p = at(s);
      if (Math.hypot(p[0] - x, p[1] - y) >= reach) return s;
    }
    return nearest;
  };

  const spots: (Spot & { part: number })[] = [];
  const depths = fort.parts.map((p) => {
    const [s, near] = passes(p.x, p.y);
    // whatever lies inside or behind the walls is reached through the gate
    return p.zone === 'out' && s < gate - 2 && near < 15 ? s : p.zone === 'wall' && p.size === 1 ? gate + Math.hypot(p.x - door.x, p.y - door.y) * 0.5 : gate + 2 + Math.hypot(p.x - door.x, p.y - door.y);
  });
  fort.parts.forEach((p, i) => {
    const outside = p.zone === 'out' && depths[i] < gate;
    if (!(p.kind in LEVELS) || p.size < 1 || !(outside || p.zone === 'in' || p.zone === 'heart' || i === fort.parts.indexOf(door))) return;
    const [room, high] = SIZES[p.kind];
    spots.push({ part: i, kind: p.kind, x: p.x * UNIT, y: p.y * UNIT, z: height(p.x * UNIT, p.y * UNIT), size: ((room + 1) * UNIT * p.size) / SHIELD, high: high * p.size * UNIT, s: stand(p.x, p.y, (room + 1) * p.size) * UNIT, depth: p.kind === 'hq' ? 1e3 : depths[i] * UNIT, level: LEVELS[p.kind] });
  });
  spots.sort((a, b) => a.depth - b.depth);

  const start = (() => {
    for (let s = 0; s < total; s += 0.5) if (Math.hypot(...at(s)) < 34) return s;
    return 0;
  })();
  return {
    seed, ground: fort.ground, fort, way, height, length: total * UNIT, gate: gate * UNIT,
    pieces: fort.parts.map((p, i) => ({
      kind: p.kind, x: p.x * UNIT, y: p.y * UNIT, z: height(p.x * UNIT, p.y * UNIT), size: p.size * UNIT, wide: p.wide, turn: (p.turn * Math.PI) / 180, lean: p.lean,
      chance: own(p.x, p.y), zone: p.zone, armed: ARMED.has(p.kind), depth: (p.kind === 'hq' ? 1e3 : depths[i]) * (p.kind === 'hq' ? 1 : UNIT), spot: spots.findIndex((q) => q.part === i),
    })),
    spots: spots.map(({ part: _, ...spot }) => spot),
    // on both sides of the road, the first ones nearest
    camps: [[6, -3.1], [6, 3.1], [-1.5, -3.4], [-1.5, 3.4]].map(([s, side]) => ({ s: (start + s) * UNIT, side: side * UNIT })),
  };
}

/** What a task needs to get a place */
export interface Claim { id: string; level: number; rated: boolean; createdAt: number }

/** Tasks that come within this time were made by one plan */
const TOGETHER = 5000;

/**
 * Gives every task of an order its target. The first ones lie outside, the last one of a plan is
 * the headquarters, and in between a harder task gets a larger building. Whatever comes later
 * gets a place that is still free, and whoever is in `kept` stays where it is. The same tasks
 * always get the same targets.
 */
export function assignTargets(tasks: readonly Claim[], spots: readonly Pick<Spot, 'level' | 'depth'>[], kept: ReadonlyMap<string, number> = new Map()): Map<string, number> {
  const out = new Map([...kept].filter(([id]) => tasks.some((t) => t.id === id)));
  const held = new Set(out.values());
  const free = spots.map((_, i) => i).filter((i) => !held.has(i));
  const heart = spots.length - 1;
  const sorted = tasks.filter((t) => !out.has(t.id)).sort((a, b) => Number(a.id) - Number(b.id) || a.createdAt - b.createdAt);
  const plans: Claim[][] = [];
  for (const t of sorted) {
    const last = plans[plans.length - 1];
    if (last && t.createdAt - last[0].createdAt < TOGETHER) last.push(t);
    else plans.push([t]);
  }
  plans.forEach((plan, round) => {
    let fresh = plan;
    if (round === 0 && free.includes(heart)) {
      out.set(plan[plan.length - 1].id, heart);
      free.splice(free.indexOf(heart), 1);
      fresh = plan.slice(0, -1);
    }
    fresh = fresh.slice(0, free.length);
    if (!fresh.length) return;
    // The cheapest way to put the tasks, in order, on the free targets, in order.
    // best[i][j]: the first i tasks on the first j targets
    const best = [new Array<number>(free.length + 1).fill(0)];
    for (let i = 1; i <= fresh.length; i++) {
      const row = new Array<number>(free.length + 1).fill(Infinity);
      const t = fresh[i - 1];
      for (let j = i; j <= free.length; j++) {
        const spot = spots[free[j - 1]];
        const wrongLevel = t.rated ? Math.abs(spot.level - t.level) : 0;
        // and spread over the whole depth of the fortress
        const wrongPlace = Math.abs((j - 0.5) / free.length - (i - 0.35) / fresh.length);
        row[j] = Math.min(row[j - 1], best[i - 1][j - 1] + wrongLevel + wrongPlace * 7);
      }
      best.push(row);
    }
    const used: number[] = [];
    for (let i = fresh.length, j = free.length; i > 0; j--) {
      if (best[i][j] === best[i][j - 1]) continue;
      out.set(fresh[--i].id, free[j - 1]);
      used.push(j - 1);
    }
    for (const j of used) free.splice(j, 1);
  });
  return out;
}

/** What one task has to break through: first the guns that stand before its target, then the wall if it is in the way, then the target itself */
export interface Front { guns: Aim; wall: Aim; target: Aim; /** Its guns, from the outside to the inside, and how many of them fall to the scouts. `second`: what falls when the code is written */ line: number[]; first: number; second: number[] }

/** Who breaks through what: every piece belongs to the first target that lies deeper */
export function fronts(theatre: Theatre, taken: readonly number[]): { of: Int16Array; fronts: Map<number, Front> } {
  const { pieces, spots } = theatre;
  const order = [...taken].sort((a, b) => spots[a].depth - spots[b].depth);
  const of = new Int16Array(pieces.length).fill(-1);
  const out = new Map<number, Front>();
  const aimAt = (i: number): Aim => spots[i];
  pieces.forEach((p, i) => {
    of[i] = p.spot >= 0 && taken.includes(p.spot) ? p.spot : (order.find((t) => spots[t].depth >= p.depth) ?? order[order.length - 1] ?? -1);
  });
  for (const slot of order) {
    const mine = pieces.map((_, i) => i).filter((i) => of[i] === slot && pieces[i].spot !== slot);
    const outer = mine.filter((i) => pieces[i].zone === 'out' && pieces[i].armed);
    const way = outer.filter((i) => pieces[i].spot >= 0).sort((a, b) => pieces[a].depth - pieces[b].depth);
    const door = mine.find((i) => pieces[i].kind === 'gate' && pieces[i].spot >= 0);
    const near = way.filter((i) => pieces[i].depth < theatre.gate);
    const target = aimAt(slot);
    const wall = door !== undefined ? aimAt(pieces[door].spot) : near.length > 1 ? aimAt(pieces[near[near.length - 1]].spot) : target;
    out.set(slot, {
      target,
      guns: near.length ? aimAt(pieces[near[0]].spot) : wall,
      wall,
      first: near.length ? Math.ceil(near.length / 2) : 0,
      line: [...near, ...mine.filter((i) => pieces[i].armed && !near.includes(i)).sort((a, b) => pieces[a].depth - pieces[b].depth)],
      second: mine.filter((i) => pieces[i].kind === 'gate'),
    });
  }
  return { of, fronts: out };
}
