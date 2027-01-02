/**
 * An enemy fortress, made from a number. The same number always gives the same one.
 *
 * The rules: everything that shoots stands outside or on the wall, everything
 * that is worth something stands inside, and the headquarters lies deepest. The
 * way in goes past the outposts, through the gate and ends there.
 *
 * Measures are those of the models: 1 is half the length of a tank, a wall is 4 long.
 */
export type Pt = [number, number];
export const GROUNDS = ['desert', 'steppe', 'forest', 'snow', 'canyon', 'coast', 'volcano', 'city'] as const;
export type Ground = (typeof GROUNDS)[number];
/** Outside, the wall itself, inside, and the headquarters */
export type Zone = 'out' | 'wall' | 'in' | 'heart';
export interface Part {
  kind: string;
  x: number;
  y: number;
  /** Degrees; 0 looks to the right */
  turn: number;
  size: number;
  /** How much longer than made, across its front: walls fill their side with it */
  wide: number;
  zone: Zone;
  /** A little askew, like everything that stands for years: nose down, as a slope */
  lean: number;
}
/** What lies, grows or stands around. Only scenery. */
export interface Thing {
  kind: string;
  x: number;
  y: number;
  turn: number;
  size: number;
  /** How deep it sits in the ground */
  sink: number;
}
export interface Fort {
  seed: number;
  ground: Ground;
  plan: string;
  /** Where the attack comes from, and where the gate looks, in degrees */
  from: number;
  front: number;
  /** From new (0) to old and patched (1) */
  age: number;
  walls: Pt[][];
  parts: Part[];
  /** From the far end of the land to the headquarters */
  way: Pt[];
  /** Side roads to the large buildings */
  roads: Pt[][];
  /** Where trucks drive in a circle all day, and where wheels have left their marks */
  rounds: Pt[][];
  ruts: Pt[][];
  things: Thing[];
  /** Height and how much of it is bare rock, at any point */
  land: (x: number, y: number) => [number, number];
  height: (x: number, y: number) => number;
  /** How high water or lava stands, if there is any */
  water: number | null;
}

/** The lowest dry land */
const LOW = -0.8;
/** As far as the fortress and everything that belongs to it goes, and as far as the land goes */
export const LAND = 36;
export const HORIZON = 103;
const PLANS = ['square', 'long', 'hexagon', 'octagon', 'star', 'broken', 'keep', 'bay'] as const;

/** How much room each of them needs around its middle */
export const ROOM: Record<string, number> = {
  hq: 4.1, power: 3.3, factory: 3.7, radar: 2.3, silo: 2.2, depot: 2.5, barracks: 2.1, pad: 2.3,
  cannon: 1.7, flak: 1.6, sam: 1.9, bunker: 1.3, outpost: 1.7, tower: 1.3, rampart: 2.2, gate: 4.2, wall: 2.1,
};
const GATE = 8.1;
const WALL = 4.1;

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const polar = (r: number, d: number): Pt => [r * Math.cos(rad(d)), r * Math.sin(rad(d))];

function dice(seed: number) {
  let a = (seed * 2654435761) >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (lo: number, hi: number) => lo + (hi - lo) * next();
  const pick = <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)];
  return { next, between, pick };
}

function noiseFrom(seed: number) {
  const at = (x: number, y: number) => {
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1274126177)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const one = (x: number, y: number) => {
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const [u, v] = [smooth(0, 1, x - i), smooth(0, 1, y - j)];
    const low = at(i, j) * (1 - u) + at(i + 1, j) * u;
    return low * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
  };
  /** Around 0.5, from large to small */
  const soft = (x: number, y: number) =>
    one(x, y) * 0.53 + one(x * 2.1 + 7, y * 2.1 + 3) * 0.27 + one(x * 4.3 + 1, y * 4.3 + 9) * 0.13 + one(x * 8.9, y * 8.9) * 0.07;
  const ridge = (x: number, y: number) => 1 - Math.abs(2 * soft(x, y) - 1);
  return { one, soft, ridge };
}

/** How far a point is from a line of points. This runs millions of times, so it makes no arrays */
function off(p: Pt, line: Pt[]): number {
  const x = p[0];
  const y = p[1];
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    let t = ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const u = x - a[0] - dx * t;
    const v = y - a[1] - dy * t;
    const d = u * u + v * v;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}
const closed = (ring: Pt[]): Pt[] => [...ring, ring[0]];
function inside(p: Pt, ring: Pt[]): boolean {
  let is = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) is = !is;
  }
  return is;
}
/** Below 0 inside */
const loops = new WeakMap<Pt[], Pt[]>();
const depth = (p: Pt, ring: Pt[]) => {
  let loop = loops.get(ring);
  if (!loop) loops.set(ring, (loop = closed(ring)));
  return off(p, loop) * (inside(p, ring) ? -1 : 1);
};

/** The corners around 0, against the clock. The side with the gate is the first one and looks to 0 degrees */
function outline(plan: string, d: ReturnType<typeof dice>): Pt[] {
  const even = (n: number, r: number, squeeze = 1): Pt[] =>
    Array.from({ length: n }, (_, i) => {
      const [x, y] = polar(r, (i - 0.5) * (360 / n));
      return [x, y * squeeze];
    });
  switch (plan) {
    case 'square': {
      const [a, b] = [d.between(13.5, 15.5), d.between(13, 15)];
      return [[a, -b], [a, b], [-a, b], [-a, -b]];
    }
    case 'long': {
      const [a, b, c] = [d.between(17, 19), d.between(10.5, 11.5), d.between(3.5, 5)];
      return [[a, -b + c], [a, b - c], [a - c, b], [-a + c, b], [-a, b - c], [-a, -b + c], [-a + c, -b], [a - c, -b]];
    }
    case 'hexagon':
      return even(6, d.between(16.5, 18), d.between(0.92, 1));
    case 'octagon':
      return even(8, d.between(16.5, 17.8));
    case 'star': {
      // a pentagon with an arrowhead on each corner
      const [n, r] = [5, 15];
      const ring: Pt[] = [];
      for (let i = 0; i < n; i++) {
        const mid = (i - 0.5) * (360 / n);
        ring.push(polar(r, mid - 15), polar(r + 6, mid), polar(r, mid + 15));
      }
      return [...ring.slice(2), ...ring.slice(0, 2)];
    }
    case 'broken': {
      // no two sides alike
      const turns = [-27, 27, 74, 118, 163, 205, 250, 292];
      return turns.map((t, i) => polar(d.between(14, 18.5) + (i < 2 ? 1 : 0), t + (i < 2 ? 0 : d.between(-9, 9))));
    }
    case 'keep': {
      const [a, b, c] = [d.between(14.5, 16), d.between(14, 15.5), 5.5];
      return [[a, -b + c], [a, b - c], [a - c, b], [-a, b], [-a, -b], [a - c, -b]];
    }
    default: {
      // open to the back, where the sea or the rock is
      const [a, b] = [d.between(13, 14.5), d.between(13, 15)];
      return [[a, -b * 0.55], [a, b * 0.55], [a - 6, b], [-a, b], [-a, -b], [a - 6, -b]];
    }
  }
}

/** What no base is without */
const MUST: [string, Zone, number][] = [['power', 'in', 1], ['factory', 'in', 1], ['radar', 'in', 1], ['cannon', 'out', 4], ['outpost', 'out', 1]];

export function makeFort(seed: number, want: { ground?: Ground; plan?: string } = {}): Fort {
  let fort = build(seed, seed, want);
  // Not every throw of the dice leaves room for everything
  for (let i = 1; i < 12 && !MUST.every(([kind, zone, count]) => fort.parts.filter((p) => p.kind === kind && p.zone === zone).length >= count); i++)
    fort = build(seed, seed + i * 100_003, { ground: fort.ground, plan: fort.plan.split(',')[0] });
  return fort;
}

function build(name: number, seed: number, want: { ground?: Ground; plan?: string }): Fort {
  const d = dice(seed + 1);
  const n = noiseFrom(seed + 11);
  const ground = want.ground ?? d.pick(GROUNDS);
  const plan = want.plan ?? (ground === 'coast' ? 'bay' : d.pick(PLANS.slice(0, 7)));
  // From the near side, a little from the left or the right
  const from = -90 + d.between(-62, 62);
  const front = from + d.between(-9, 9);
  const [cos, sin] = [Math.cos(rad(front)), Math.sin(rad(front))];
  const back = polar(4.5, from + 180);
  const place = ([x, y]: Pt): Pt => [back[0] + x * cos - y * sin, back[1] + x * sin + y * cos];
  // A little closer together than drawn: a base is full
  const ring = outline(plan, d).map(([x, y]): Pt => [x * 0.94, y * 0.94]).map(place);
  const parts: Part[] = [];
  const add = (kind: string, [x, y]: Pt, turn: number, zone: Zone, size = 1, wide = 1) => parts.push({ kind, x, y, turn, zone, size, wide, lean: 0 });

  // ---- the walls: the gate in the first side, towers on the corners
  const walls: Pt[][] = [];
  const open = plan === 'bay';
  const wallUp = (corners: Pt[], gate: number, scale: number, leave = -1): Pt => {
    let way: Pt = [0, 0];
    walls.push(leave < 0 ? closed(corners) : [...corners.slice(leave + 1), ...corners.slice(0, leave + 1)]);
    corners.forEach((a, i) => {
      const b = corners[(i + 1) % corners.length];
      const long = dist(a, b);
      const along: Pt = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
      const out = deg(Math.atan2(-along[0], along[1]));
      const at = (s: number): Pt => [a[0] + along[0] * s, a[1] + along[1] * s];
      add('tower', a, out, 'wall', scale * (scale < 1 ? 0.95 : 1));
      if (i === leave) return;
      const fill = (s: number, e: number) => {
        const count = Math.max(1, Math.round((e - s) / (WALL * scale)));
        const each = (e - s) / count;
        if (e - s < 0.6) return;
        for (let k = 0; k < count; k++)
          add(d.next() < 0.34 ? 'wallguns' : 'wall', at(s + each * (k + 0.5)), out, 'wall', scale, each / (WALL * scale));
      };
      const edge = 0.5 * scale;
      if (i === gate) {
        const half = (GATE * scale) / 2;
        add('gate', at(long / 2), out, 'wall', scale);
        fill(edge, long / 2 - half);
        fill(long / 2 + half, long - edge);
        way = at(long / 2);
      } else fill(edge, long - edge);
    });
    return way;
  };
  const gate = wallUp(ring, 0, 1, open ? 3 : -1);

  // ---- inside: the headquarters deepest, behind a second wall if there is one
  const free: { at: Pt; room: number }[] = [];
  const fits = (at: Pt, room: number, far = 0.35) => free.every((o) => dist(o.at, at) > o.room + room + far);
  const hold = (at: Pt, room: number) => free.push({ at, room });
  const double = ['square', 'keep', 'octagon', 'hexagon'].includes(plan) && d.next() < 0.75;
  let deep = plan === 'long' ? -11 : double ? -6 : plan === 'star' ? -5 : open ? -8.6 : -7;
  const aside0 = d.between(-1.5, 1.5) * (double ? 0.6 : 1.6);
  // A second wall needs a way between it and the first
  while (double && deep < 0 && [[-6.7, 3.7], [-6.7, -3.7], [-5.4, 6.7], [-5.4, -6.7], [6.7, 5.8], [6.7, -5.8]].some(([x, y]) => depth(place([deep + x, aside0 + y]), ring) > -2.9)) deep += 0.25;
  const hq = place([deep, aside0]);
  const roads: Pt[][] = [];
  let inner: Pt[] | null = null;
  add('hq', hq, front, 'heart');
  const main: Pt[] = [];
  if (double) {
    const r = 6.7;
    inner = [[r, -r * 0.86], [r, r * 0.86], [-r * 0.8, r], [-r, r * 0.55], [-r, -r * 0.55], [-r * 0.8, -r]].map(([x, y]) => {
      const t = rad(front);
      return [hq[0] + x * Math.cos(t) - y * Math.sin(t), hq[1] + x * Math.sin(t) + y * Math.cos(t)] as Pt;
    });
    const second = wallUp(inner, 0, 0.72);
    hold(hq, 8.1);
    main.push(hq, second, gate);
  } else {
    hold(hq, ROOM['hq']);
    main.push(hq, gate);
  }
  const clear = (at: Pt, room: number) => roads.every((road) => off(at, road) > room + 0.75) && off(at, main) > room + 0.95;
  const worthy = ['power', 'factory', 'radar', 'silo', 'depot', 'pad', 'barracks', 'barracks', 'barracks'];
  /** The best of many places for it, by `worth` */
  const settle = (kind: string, zone: Zone, worth: (at: Pt) => number, where: () => Pt, turn: (at: Pt) => number, edge: number, tries = 500): Pt | null => {
    const room = ROOM[kind];
    let [best, most]: [Pt | null, number] = [null, -Infinity];
    for (let i = 0; i < tries; i++) {
      const at = where();
      if (zone === 'in' && depth(at, ring) > -(room + edge)) continue;
      if (zone === 'out' && (depth(at, ring) < room + edge || Math.hypot(...at) > LAND - 4.5)) continue;
      if (!fits(at, room) || !clear(at, room)) continue;
      const w = worth(at) + d.next() * 1.5;
      if (w > most) [best, most] = [at, w];
    }
    if (!best) return null;
    add(kind, best, turn(best), zone, zone === 'in' && worthy.includes(kind) ? 1.1 : 1);
    hold(best, room);
    return best;
  };
  const anywhere = (): Pt => [back[0] + d.between(-21, 21), back[1] + d.between(-21, 21)];
  const square = () => front + d.pick([0, 90, 180, 270]);
  const deepness = (at: Pt) => dist(at, gate) * 0.55 - dist(at, hq) * 0.22;
  // The big ones first, and another one in front of the rest each time
  const second = d.pick(['factory', 'power', 'depot', 'radar', 'silo']);
  for (const kind of [...worthy, second]) {
    const at = settle(kind, 'in', deepness, anywhere, square, kind === 'power' || kind === 'factory' ? 0.5 : 0.7);
    if (at && ['factory', 'depot', 'pad', 'power'].includes(kind)) {
      // a side road to it
      const [a, b] = [main[main.length - 1], main[main.length - 2]];
      const long = dist(a, b);
      const t = clamp(((at[0] - a[0]) * (b[0] - a[0]) + (at[1] - a[1]) * (b[1] - a[1])) / long ** 2, 0.16, 0.86);
      roads.push([[a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], at]);
    }
  }
  const toFront = () => front;
  for (const kind of ['sam', 'flak', 'flak', 'bunker', 'sam', 'bunker']) settle(kind, 'in', (at) => -Math.abs(dist(at, gate) - 9), anywhere, toFront, 0.3, 260);

  // ---- outside: a belt of guns where the attack comes from, outposts further out
  const rim = polar(LAND + 2, from);
  const bend = polar(d.between(1.5, 4) * d.pick([-1, 1]), from + 90);
  const far = [HORIZON - 1, 84, 66, 50].map((r, i) => polar(r, from + d.between(-7, 7) * (1 - i / 5)));
  const middle: Pt = [(rim[0] + gate[0]) / 2 + bend[0], (rim[1] + gate[1]) / 2 + bend[1]];
  const before = place([ring[0][0] === 0 ? 0 : dist(gate, back) + 5, 0]);
  const way = curve([...far, rim, middle, before, gate, ...main.slice(0, -1).reverse()]);
  main.splice(0, main.length, ...way);
  // ---- the land
  const age = d.next();
  const rough = { desert: 1.3, steppe: 1.0, forest: 1.5, snow: 2.0, canyon: 1.6, coast: 1.1, volcano: 2.0, city: 0.4 }[ground];
  /** How high the land rises towards the horizon */
  const ranges = { desert: 7, steppe: 6, forest: 11, snow: 20, canyon: 13, coast: 7, volcano: 18, city: 3 }[ground];
  const sea = ground === 'coast';
  const river = (ground === 'forest' || ground === 'steppe') && d.next() < 0.7;
  const wet = sea || river || (ground === 'snow' && d.next() < 0.4);
  const lava = ground === 'volcano';
  // The river runs across the way in, between the gate and the edge
  const flow = d.between(9.5, 11.5);
  const stream = (x: number, y: number) => {
    const [u, v] = [(x - back[0]) * cos + (y - back[1]) * sin, -(x - back[0]) * sin + (y - back[1]) * cos];
    return u - (dist(gate, back) + flow) - (n.soft(v * 0.05 + 3, 1) - 0.5) * 9 + v * v * 0.009;
  };
  const allRoads = [way, ...roads];
  // far from the fortress only the way itself matters, and that one in large steps
  const coarse = way.filter((_, i) => i % 5 === 0 || i === way.length - 1);
  const toRoad = (p: Pt, r: number) => (r > LAND + 6 ? off(p, coarse) : Math.min(...allRoads.map((line, i) => off(p, line) * (i ? 1.25 : 1))));
  const shape = (x: number, y: number): [number, number] => {
    const p: Pt = [x, y];
    const r = Math.hypot(x, y);
    const away = r > LAND + 6 ? r - 20 : Math.max(0, depth(p, ring) - 1.5);
    const calm = smooth(1, 15, away);
    const behind = -(x * Math.cos(rad(from)) + y * Math.sin(rad(from))) / LAND;
    const near = toRoad(p, r);
    let h = (n.soft(x * 0.06, y * 0.06) - 0.5) * 3.2 * rough * calm + (n.soft(x * 0.35, y * 0.35) - 0.5) * 0.28 * (0.25 + calm);
    let stone = smooth(0.62, 0.72, n.soft(x * 0.11 + 5, y * 0.11)) * calm * 0.6;
    if (ground === 'canyon' || ground === 'snow' || ground === 'volcano') {
      // rock walls around the sides and the back, open where the attack comes from
      const rise = smooth(-0.35, 0.35, behind) * smooth(5, 14, away + (n.soft(x * 0.13, y * 0.13) - 0.5) * 9);
      const peak = ground === 'canyon' ? 5.5 + 2.5 * smooth(0.5, 0.6, n.soft(x * 0.09, y * 0.09)) : 3 + 8 * (n.ridge(x * 0.1, y * 0.1) - 0.45);
      const step = ground === 'canyon' ? (Math.round(rise * 3) / 3) * 0.75 + rise * 0.25 : rise;
      h += step * Math.max(0, peak);
      stone = Math.max(stone, smooth(0.05, 0.4, rise));
    }
    if (ground === 'desert') h += (n.ridge(x * 0.07 + y * 0.03, y * 0.05) - 0.6) * 1.9 * calm;
    // mountains at the horizon, and a gap where the road comes from
    const distant = smooth(40, 88, r) * smooth(3, 24, near);
    if (distant > 0) {
      const high = ranges * distant * (0.25 + 1.5 * Math.max(0, n.ridge(x * 0.028 + 9, y * 0.028) - 0.42));
      h += high;
      stone = Math.max(stone, smooth(4, 9, high));
    }
    if (sea) {
      // behind the open side
      const u = (x - back[0]) * cos + (y - back[1]) * sin;
      const shore = -16.5 - (n.soft(y * 0.09, x * 0.09) - 0.5) * 6;
      const drop = smooth(1.5, -3.5, u - shore);
      h = h * (1 - drop) - 2.6 * drop;
      stone = Math.max(stone * (1 - drop), smooth(2.5, 0, Math.abs(u - shore)) * 0.9);
    }
    if (river) {
      const s = Math.abs(stream(x, y));
      const bed = smooth(3.4, 1.3, s);
      const ford = smooth(3.4, 1.7, near);
      h = h * (1 - bed) + (-1.5 + 1.15 * ford) * bed;
      stone = Math.max(stone, smooth(4.2, 2.6, s) * 0.8);
    }
    if (lava) {
      const s = Math.abs(stream(x, y) * 0.8 + 1) + (near < 4 ? 9 : 0);
      const bed = smooth(2.4, 0.9, s);
      h = h * (1 - bed) - 1.3 * bed;
    }
    if (near < 3.4 && !(river && Math.abs(stream(x, y)) < 3.4)) h *= 1 - smooth(3.2, 1.1, near) * 0.75;
    return [h, stone];
  };
  const water = wet || lava ? -0.62 : null;
  /** Whether something of this size can stand here: dry, and not on a slope */
  const firm = (at: Pt, room: number) => {
    const all = [0, 60, 120, 180, 240, 300].map((t) => shape(at[0] + room * Math.cos(rad(t)), at[1] + room * Math.sin(rad(t)))[0]);
    return (water === null || Math.min(...all) > water + 0.3) && Math.max(...all) - Math.min(...all) < 1.5;
  };

  // ---- outside: guns on both sides of the gate, a belt around the walls, outposts further out
  const stand = (kind: string, at: Pt, turn: number): boolean => {
    const room = ROOM[kind];
    if (depth(at, ring) < room + 0.7 || Math.hypot(...at) > LAND - 4 || !fits(at, room, 0.2) || !clear(at, room) || !firm(at, room)) return false;
    add(kind, at, turn, 'out');
    hold(at, room);
    return true;
  };
  /** From the gate: so far ahead, and so far to the side */
  const ahead = (u: number, v: number): Pt => [gate[0] + u * cos - v * sin, gate[1] + u * sin + v * cos];
  /** The same on both sides of the way in, as near as possible to where they belong */
  const pair = (kind: string, far: number, aside: number, outward = 14) => {
    for (const s of [-1, 1])
      for (let i = 0; i < 60; i++) {
        const at = ahead(far + (i / 60) * d.between(-3, 4), s * (aside + (i / 60) * d.between(-2.5, 6)));
        if (stand(kind, at, front + s * outward + d.between(-5, 5))) break;
      }
  };
  pair('cannon', 5, 6.2);
  pair('bunker', 8.2, 3.6);
  pair('outpost', 12, 8.5, 30);
  pair('sam', 4.6, 11, 30);
  pair('rampart', 11.5, 3.9, 0);
  pair('rampart', 9.3, 9.6, 12);
  // and all around, where the walls leave room
  const belt = d.pick([0, 20]);
  const circle = ['cannon', 'flak', 'cannon', 'outpost', 'flak', 'cannon', 'bunker', 'cannon', 'sam', 'flak'];
  circle.forEach((kind, i) => {
    const t = front + belt + 55 + (i / (circle.length - 1)) * 250;
    for (let k = 0; k < 40; k++) {
      const [c, q] = [Math.cos(rad(t + d.between(-9, 9))), Math.sin(rad(t + d.between(-9, 9)))];
      let r = 6;
      while (depth([back[0] + c * r, back[1] + q * r], ring) < ROOM[kind] + 1.1 + k * 0.08 && r < 60) r += 0.4;
      if (stand(kind, [back[0] + c * r, back[1] + q * r], t)) break;
    }
  });
  // the ground under them is flat
  const pads = parts.filter((o) => o.zone === 'out').map(({ x, y, kind }) => ({ x, y, room: ROOM[kind], h: shape(x, y)[0] }));
  const land = (x: number, y: number): [number, number] => {
    let [h, stone] = shape(x, y);
    for (const p of pads) {
      const far = Math.hypot(x - p.x, y - p.y);
      if (far < p.room * 2.9) h += (p.h - h) * smooth(p.room * 2.9, p.room * 1.05, far);
    }
    // dry land never goes lower than the glass it lies on
    if (water === null && h < 1) h = LOW + Math.log(1 + Math.exp((h - LOW) * 3)) / 3;
    return [h, stone];
  };
  const height = (x: number, y: number) => land(x, y)[0];

  const fort: Fort = {
    seed: name, ground, plan: double ? `${plan}, two walls` : plan, from, front, age, walls, parts, way, roads, rounds: [], ruts: [], things: [], land, height, water,
  };
  settleIn(fort, d, n, { ring, gate, hq, free, clear: (at, room) => roads.every((road) => off(at, road) > room + 0.95) && off(at, way) > room + 1.1, stream: river ? stream : null, sea });
  return fort;
}

interface Site {
  ring: Pt[];
  gate: Pt;
  hq: Pt;
  /** What stands already */
  free: { at: Pt; room: number }[];
  clear: (at: Pt, room: number) => boolean;
  stream: ((x: number, y: number) => number) | null;
  sea: boolean;
}

/** What makes a place of it where somebody lives: people leave things around, walls sink and get patched, and plants come back */
function settleIn(fort: Fort, d: ReturnType<typeof dice>, n: ReturnType<typeof noiseFrom>, { ring, gate, hq, free, clear, stream, sea }: Site) {
  const { parts, things, way, roads, front, age, water, height } = fort;
  const taken: { at: Pt; room: number }[] = [];
  const lies = (at: Pt, room: number) => taken.some((o) => dist(o.at, at) < o.room + room);
  const stands = (at: Pt, room: number) => free.some((o) => dist(o.at, at) < o.room + room);
  const dry = (at: Pt, more = 0.3) => water === null || height(...at) > water + more;
  const drop = (kind: string, [x, y]: Pt, turn: number, size = 1, room = 0.4, sink = 0) => {
    things.push({ kind, x, y, turn, size, sink });
    if (room) taken.push({ at: [x, y], room });
  };
  const step = (at: Pt, turn: number, far: number): Pt => [at[0] + far * Math.cos(rad(turn)), at[1] + far * Math.sin(rad(turn))];
  /** Inside the walls, where nothing stands and nobody drives */
  const yard = (at: Pt, room: number, wall = 1.1) => depth(at, ring) < -(room + wall) && !stands(at, room) && clear(at, room) && !lies(at, room);

  // ---- years: nothing stands quite straight any more
  for (const p of parts) {
    const much = p.zone === 'out' ? 1 : p.kind === 'tower' ? 0.45 : p.kind.startsWith('wall') ? 0.22 : 0;
    if (!much) continue;
    p.turn += d.between(-4, 4) * much * (0.4 + age);
    p.lean = d.between(-0.035, 0.035) * much * (0.3 + age);
  }
  // an old one was broken open once, far from the gate, and nobody has built it up again
  const side = parts.filter((p) => p.kind === 'wall' && p.size === 1 && p.zone === 'wall' && dist([p.x, p.y], gate) > 12);
  if (age > 0.45 && side.length) {
    const hole = d.pick(side);
    hole.kind = 'breach';
    const at: Pt = [hole.x, hole.y];
    drop('rubble', step(at, hole.turn, 1.5), hole.turn + d.between(-40, 40), 1.1, 1.1, 0.05);
    drop('rubble', step(step(at, hole.turn, -1.4), hole.turn + 90, d.between(-1, 1)), d.between(0, 360), 0.8, 0.9, 0.05);
    drop('barrier', step(step(at, hole.turn, -2.1), hole.turn + 90, 0.9), hole.turn + 90, 1, 0.5);
    drop('barrier', step(step(at, hole.turn, -2.2), hole.turn + 90, -0.9), hole.turn + 82, 1, 0.5);
  }
  // ---- who lives here
  const beside = (p: Part, reach: number, turn: number, aside = 0) => step(step([p.x, p.y], p.turn + turn, reach), p.turn + turn + 90, aside);
  for (const p of parts) {
    const room = (ROOM[p.kind] ?? 1) * p.size;
    /** Against the sides of a building, in little groups */
    const around = (kinds: string[], count: number) => {
      for (let i = 0, put = 0; i < 40 && put < count; i++) {
        const t = d.pick([0, 90, 180, 270]);
        const at = beside(p, room + 0.45, t, d.between(-0.7, 0.7) * room);
        const kind = d.pick(kinds);
        const need = kind === 'tarps' ? 0.95 : kind === 'container' ? 1 : 0.4;
        if (!yard(at, need, 0.5) && !(free.length && depth(at, ring) < -0.9 && clear(at, need) && !lies(at, need) && free.every((o) => dist(o.at, at) > o.room * 0.9 + need * 0.6))) continue;
        drop(kind, at, p.turn + t + d.between(-9, 9), 1, need);
        put++;
        if (d.next() < 0.55) {
          const next = step(at, p.turn + t + 90, d.pick([-1, 1]) * d.between(0.8, 1.1));
          if (clear(next, 0.4) && !lies(next, 0.3)) drop(d.pick(['crates', 'barrels']), next, d.between(0, 360), d.between(0.85, 1), 0.4);
        }
      }
    };
    if (p.kind === 'hq') for (const s of [-1, 1]) drop('flag', beside(p, room + 0.25, 0, s * 2.6), d.between(-25, 25) + front, 1.15, 0.3);
    if (p.kind === 'gate' && p.size === 1) for (const s of [-1, 1]) drop('flag', beside(p, 1.5, 0, s * 3.6), d.between(-25, 25) + front, 0.95, 0.3);
    if (p.kind === 'outpost' && d.next() < 0.6) drop('flag', beside(p, 1.25, 150), d.between(0, 360), 0.75, 0.2);
    if (p.kind === 'factory' || p.kind === 'depot') around(['tarps', 'crates', 'container', 'barrels'], 4);
    if (p.kind === 'barracks') around(['crates', 'tarps', 'barrels'], 2);
    if (p.kind === 'power' || p.kind === 'silo') around(['barrels', 'crates'], 2);
    // whoever shoots digs in
    if (p.zone !== 'out') continue;
    const dig = (kind: string, turn: number, reach: number, room2: number) => {
      const at = beside(p, reach, turn);
      if (depth(at, ring) > 1.4 && clear(at, room2) && !lies(at, room2) && dry(at) && free.every((o) => dist(o.at, [p.x, p.y]) < 0.1 || dist(o.at, at) > o.room + 0.3)) drop(kind, at, p.turn + turn, 1, room2);
    };
    if (p.kind === 'bunker' || p.kind === 'cannon' || p.kind === 'flak') {
      dig('sandbags', d.between(-24, 24), room + 0.75, 1.2);
      if (d.next() < 0.5) dig('sandbags', d.pick([-78, 78]) + d.between(-9, 9), room + 0.7, 1.2);
    }
    if (p.kind === 'outpost' || p.kind === 'sam') dig('hesco', d.between(-18, 18), room + 1.1, 1.6);
    if (d.next() < 0.6) dig(d.pick(['crates', 'barrels']), 180 + d.between(-50, 50), room + 0.5, 0.45);
  }
  // pipes from the power plant to the factory, as long as they don't cross a road
  const [plant, works] = ['power', 'factory'].map((kind) => parts.find((p) => p.kind === kind));
  if (plant && works) {
    const [a, b]: Pt[] = [[plant.x, plant.y], [works.x, works.y]];
    const turn = deg(Math.atan2(b[1] - a[1], b[0] - a[0]));
    const [start, long] = [ROOM.power * 0.95, dist(a, b) - ROOM.power * 0.95 - ROOM.factory * 0.95];
    const count = Math.round(long / 4);
    for (let i = 0; i < count; i++) {
      const at = step(a, turn, start + (i + 0.5) * (long / count));
      if (clear(at, 0.6) && free.every((o) => dist(o.at, a) < 0.1 || dist(o.at, b) < 0.1 || dist(o.at, at) > o.room + 0.6) && !lies(at, 0.6)) {
        drop('pipes', at, turn - 90, 1, 0);
        for (const k of [-1.3, 0, 1.3]) taken.push({ at: step(at, turn, k), room: 0.6 });
      }
    }
  }
  // trucks stand beside the roads, in the direction they drive
  const lanes = [...roads, way.slice(-14)];
  for (let i = 0, put = 0; i < 200 && put < 5; i++) {
    const line = d.pick(lanes);
    const k = Math.floor(d.next() * (line.length - 1));
    const [a, b] = [line[k], line[k + 1]];
    const turn = deg(Math.atan2(b[1] - a[1], b[0] - a[0]));
    const t = d.next();
    const at = step([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], turn + 90, d.pick([-1, 1]) * d.between(2, 2.4));
    if (depth(at, ring) > -2.2 || stands(at, 1.1) || lies(at, 1.3) || [way, ...roads].some((line) => off(at, line) < 1.85)) continue;
    drop(d.pick(['truck', 'truck', 'truck2']), at, turn + d.pick([0, 180]) + d.between(-7, 7), 1, 1.5);
    put++;
  }
  // lamps look into the yard from the corners
  ring.forEach((corner) => {
    const turn = deg(Math.atan2(hq[1] - corner[1], hq[0] - corner[0]));
    const at = step(corner, turn, 2.6);
    if (d.next() < 0.75 && depth(at, ring) < -1.2 && !stands(at, 0.3) && clear(at, 0.3) && !lies(at, 0.4)) drop('floodlight', at, turn, 1, 0.5);
  });
  // tents in a row, where there is room for them
  for (let i = 0, rows = 0; i < 160 && rows < 2; i++) {
    const at: Pt = [hq[0] + d.between(-20, 20), hq[1] + d.between(-20, 20)];
    const turn = front + d.pick([0, 90]);
    const row = [0, 1, 2].map((k) => step(at, turn + 90, (k - 1) * 2.3)).filter((p) => yard(p, 1.25, 0.9));
    if (row.length < 2) continue;
    for (const p of row) drop('tent', p, turn + d.between(-4, 4), 1, 1.25);
    rows++;
  }
  for (let i = 0, put = 0; i < 700 && put < 34; i++) {
    const at: Pt = [hq[0] + d.between(-24, 24), hq[1] + d.between(-24, 24)];
    const kind = d.pick(['crates', 'barrels', 'lamp', 'container', 'crates', 'barrier', 'lamp', 'tarps']);
    const room = kind === 'container' ? 1 : kind === 'tarps' ? 0.95 : 0.35;
    // people put things down where others are
    if (!yard(at, room, 0.7) || (kind !== 'lamp' && i < 400 && !stands(at, room + 1.1) && !lies(at, room + 0.9))) continue;
    drop(kind, at, front + d.pick([0, 90, 180, 270]) + d.between(-8, 8), 1, room);
    put++;
  }

  // ---- outside: a wire around everything, traces of earlier attacks
  if (d.next() < 0.7) {
    const middle: Pt = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
    const reach = d.between(6.2, 7.6);
    let last: Pt | null = null;
    for (let t = 0; t <= 360; t += 1) {
      let r = 8;
      const dir = (far: number) => step(middle, t, far);
      while (depth(dir(r), ring) < reach && r < 60) r += 0.5;
      const at = dir(r);
      if (!last) last = at;
      if (dist(last, at) < 4) continue;
      const mid: Pt = [(last[0] + at[0]) / 2, (last[1] + at[1]) / 2];
      const turn = deg(Math.atan2(at[1] - last[1], at[0] - last[0])) - 90;
      last = at;
      if (d.next() < 0.14 || Math.hypot(...mid) > LAND - 2 || !dry(mid) || off(mid, way) < 3.4 || stands(mid, 1.5) || Math.abs(height(...step(mid, turn + 90, 2)) - height(...step(mid, turn - 90, 2))) > 0.9) continue;
      drop('fence', mid, turn, 1, 0.3);
    }
  }
  for (let i = 0; i < 46; i++) {
    const k = Math.floor(d.between(0.3, 0.78) * (way.length - 2));
    const [a, b] = [way[k], way[k + 1]];
    const at = step(a, deg(Math.atan2(b[1] - a[1], b[0] - a[0])) + 90, d.pick([-1, 1]) * d.between(1.7, 5.2));
    const kind = d.pick(['hedgehog', 'hedgehog', 'hedgehog', 'barrier', 'wreck1', 'wreck2', 'rubble']);
    const room = kind.startsWith('wreck') ? 1.2 : kind === 'rubble' ? 1.1 : 0.45;
    if (depth(at, ring) < 2.5 || Math.hypot(...at) > LAND - 1 || !clear(at, room) || stands(at, room) || lies(at, room + 0.2) || !dry(at)) continue;
    drop(kind, at, d.between(0, 360), 1, room, kind === 'rubble' ? 0.06 : 0.02);
  }

  grow(fort, d, n, { ring, free, clear, stream, sea, lies }, drop, dry);
  drive(fort, d, ring, gate);
}

type Drop = (kind: string, at: Pt, turn: number, size?: number, room?: number, sink?: number) => void;
interface Plot extends Pick<Site, 'ring' | 'free' | 'clear' | 'stream' | 'sea'> {
  lies: (at: Pt, room: number) => boolean;
}
/**
 * How plants and stones spread on each ground. Woods: how many groups near the fortress and as far
 * as one can see, how many trees in each, and how large they are. Then groups of stones, patches
 * of grass, and groups of dry scrub.
 */
const WILD: Record<Ground, { trees: string[]; woods: [number, number]; many: [number, number]; tall: [number, number]; stones: [number, number]; grass: number; scrub: number }> = {
  desert: { trees: ['deadtree'], woods: [7, 10], many: [1, 3], tall: [1.1, 1.8], stones: [13, 46], grass: 14, scrub: 26 },
  steppe: { trees: ['pine1', 'pine2'], woods: [7, 34], many: [4, 9], tall: [1.4, 2.4], stones: [7, 30], grass: 62, scrub: 30 },
  forest: { trees: ['pine1', 'pine1', 'pine2', 'pine3'], woods: [24, 92], many: [7, 15], tall: [1.5, 3], stones: [8, 30], grass: 34, scrub: 24 },
  snow: { trees: ['pine1', 'pine2', 'pine3'], woods: [15, 60], many: [5, 12], tall: [1.5, 2.9], stones: [8, 40], grass: 0, scrub: 5 },
  canyon: { trees: ['deadtree'], woods: [6, 12], many: [1, 3], tall: [1.1, 1.9], stones: [15, 52], grass: 16, scrub: 24 },
  coast: { trees: ['pine1', 'pine3'], woods: [10, 36], many: [3, 8], tall: [1.4, 2.4], stones: [12, 34], grass: 46, scrub: 26 },
  volcano: { trees: ['deadtree'], woods: [7, 14], many: [1, 4], tall: [1.1, 2], stones: [18, 56], grass: 0, scrub: 5 },
  city: { trees: ['deadtree'], woods: [8, 10], many: [1, 3], tall: [1.2, 2], stones: [6, 14], grass: 24, scrub: 22 },
};

/** Nature doesn't sprinkle: trees stand in woods, stones lie where a large one broke, and grass follows the water and the foot of the walls */
function grow(fort: Fort, d: ReturnType<typeof dice>, n: ReturnType<typeof noiseFrom>, { ring, free, clear, stream, sea, lies }: Plot, drop: Drop, dry: (at: Pt, more?: number) => boolean) {
  const { ground, way, parts, water, height, front } = fort;
  const wild = WILD[ground];
  const near = (at: Pt) => Math.hypot(...at) < LAND + 2;
  const wayFar = way.filter((_, i) => i % 5 === 0 || i === way.length - 1);
  /** Whether something wild of this size can be here; `gap`: how far from the walls */
  const open = (at: Pt, room: number, gap: number) => {
    const r = Math.hypot(...at);
    if (r > HORIZON - 4) return false;
    if (!near(at)) return off(at, wayFar) > 2.4 + room && dry(at);
    return depth(at, ring) > gap + room && off(at, way) > 1.5 + room && free.every((o) => dist(o.at, at) > o.room + room) && !lies(at, room * 0.8) && dry(at);
  };
  const around = (at: Pt, far: number): Pt => {
    const [r, t] = [Math.sqrt(d.next()) * far, d.between(0, 360)];
    return [at[0] + r * Math.cos(rad(t)), at[1] + r * Math.sin(rad(t))];
  };
  const somewhere = (out: boolean): Pt => (out ? polar(d.between(LAND + 3, HORIZON - 8), d.between(0, 360)) : polar(Math.sqrt(d.between(0.25, 1)) * LAND, d.between(0, 360)));
  /** Where plants like it: in hollows, and near water but not in it */
  const damp = (at: Pt) => n.soft(at[0] * 0.07 + 3, at[1] * 0.07) + (stream && Math.abs(stream(...at)) < 8 ? 0.16 : 0);
  const steep = ([x, y]: Pt) => Math.hypot(height(x + 0.5, y) - height(x - 0.5, y), height(x, y + 0.5) - height(x, y - 0.5));
  /** The best of a few places, by `worth` */
  const choose = (out: boolean, worth: (at: Pt) => number) => {
    let [best, most]: [Pt, number] = [somewhere(out), -9];
    for (let i = 0; i < 6; i++) {
      const at = somewhere(out);
      const w = worth(at) + d.next() * 0.12;
      if (w > most) [best, most] = [at, w];
    }
    return best;
  };

  for (const out of [false, true]) {
    for (let w = 0; w < wild.woods[out ? 1 : 0]; w++) {
      const middle = choose(out, damp);
      const many = Math.round(d.between(...wild.many) * (out ? 1.15 : 1));
      const far = (out ? 1.5 : 1) * (1.2 + Math.sqrt(many) * 1.25);
      const own: Pt[] = [];
      for (let i = 0; i < many * 4 && own.length < many; i++) {
        const at = around(middle, far);
        // the small ones stand at the edge of a wood
        const edge = dist(at, middle) / far;
        const size = d.between(...wild.tall) * (1.1 - 0.42 * edge * d.next());
        if (!open(at, 0.3 * size, wild.trees[0] === 'deadtree' ? 2.4 : 4.2) || own.some((o) => dist(o, at) < 0.42 * size + 0.35) || steep(at) > 0.8 + d.next() * 0.5) continue;
        drop(d.pick(wild.trees), at, d.between(0, 360), size, out ? 0 : 0.2 * size, 0.04);
        own.push(at);
      }
      if (out || !own.length) continue;
      for (let i = d.between(1, 4); i > 0; i--) {
        const at = around(d.pick(own), 1.5);
        if (open(at, 0.2, 1.6)) drop(d.pick(['bush', 'scrub']), at, d.between(0, 360), d.between(0.6, 1.05), 0, 0.03);
      }
    }
    // stones: a large one, and what has broken off it
    for (let g = 0; g < wild.stones[out ? 1 : 0]; g++) {
      const middle = choose(out, (at) => steep(at) * 0.6 + Math.hypot(...at) * 0.004);
      const large = d.between(1.3, 2.5) * (out ? 1.7 : 1);
      const kinds = ['rock1', 'rock2', 'rock3', ...(ground === 'canyon' || ground === 'volcano' ? ['slab'] : [])];
      for (let i = d.between(3, 7); i > 0; i--) {
        const first = i > 0 && !lies(middle, 0.1) && open(middle, large * 0.45, 2.4);
        const size = first ? large : large * d.between(0.16, 0.5);
        const at = first ? middle : around(middle, large * 1.35);
        if (open(at, 0.42 * size, 1.8)) drop(d.pick(kinds), at, d.between(0, 360), size, 0.36 * size, size * d.between(0.1, 0.24));
      }
    }
  }
  for (let p = 0; p < wild.grass; p++) {
    const [middle, far] = [choose(false, damp), d.between(1.5, 4.5)];
    for (let i = far * 7; i > 0; i--) {
      const at = around(middle, far);
      if (open(at, 0.1, 0.5)) drop('grass', at, d.between(0, 360), d.between(0.75, 1.6), 0, 0.02);
    }
  }
  for (let p = 0; p < wild.scrub; p++) {
    const middle = choose(false, damp);
    for (let i = d.between(2, 6); i > 0; i--) {
      const at = around(middle, 2.6);
      if (open(at, 0.3, 1.5)) drop(d.next() < 0.7 ? 'scrub' : 'bush', at, d.between(0, 360), d.between(0.5, 1.05), 0.2, 0.03);
    }
  }
  // weeds where nobody walks: at the foot of the walls
  if (wild.grass)
    for (const wall of parts.filter((p) => p.kind.startsWith('wall') && p.size === 1))
      for (const s of [-1.4, -0.3, 0.9]) {
        if (d.next() > 0.55) continue;
        const [t, far] = [rad(wall.turn), d.between(0.75, 1.15) * (d.next() < 0.25 ? -1 : 1)];
        const at: Pt = [wall.x + Math.cos(t) * far - Math.sin(t) * s, wall.y + Math.sin(t) * far + Math.cos(t) * s];
        if (clear(at, 0.3) && free.every((o) => dist(o.at, at) > o.room + 0.1)) drop(d.next() < 0.3 ? 'scrub' : 'grass', at, d.between(0, 360), d.between(0.45, 0.85), 0, 0.02);
      }
  if (water !== null && (stream || sea))
    for (let i = 0, put = 0; i < 2600 && put < 54; i++) {
      const at = somewhere(false);
      const h = height(...at) - water;
      if (h < -0.12 || h > 0.3 || off(at, way) < 3 || depth(at, ring) < 1) continue;
      drop('reeds', at, d.between(0, 360), d.between(0.7, 1.25), 0, 0.05);
      put++;
    }
  if (ground === 'volcano')
    for (let g = 0; g < 5; g++) {
      const middle = somewhere(false);
      for (let i = 0; i < 7; i++) {
        const at = around(middle, 2.2);
        if (open(at, 0.4, 3)) drop(d.pick(['crystal1', 'crystal2', 'crystal3']), at, d.between(0, 360), d.between(0.5, 1.5), 0.4, 0.05);
      }
    }
  if (ground === 'city') {
    // streets in a grid: what is left of the houses still stands in rows
    const [c, s] = [Math.cos(rad(front + 8)), Math.sin(rad(front + 8))];
    for (let u = -12; u <= 12; u++)
      for (let v = -12; v <= 12; v++) {
        const [a, b] = [u * 6.4 + d.between(-0.6, 0.6), v * 5.6 + d.between(-0.6, 0.6)];
        const at: Pt = [a * c - b * s, a * s + b * c];
        const size = d.between(1.5, 2.9);
        if (d.next() < 0.24 || !open(at, size * 0.75, 3)) continue;
        drop(d.pick(['ruin1', 'ruin2']), at, front + 8 + d.pick([0, 90, 180, 270]) + d.between(-3, 3), size, size * 0.72, 0.06);
        if (near(at) && d.next() < 0.6) {
          const heap = around(at, size + 0.9);
          if (open(heap, 0.9, 2.2)) drop('rubble', heap, d.between(0, 360), d.between(0.7, 1.15), 0.9, 0.06);
        }
      }
  }
}

/** Where wheels go: the rounds of the patrols, and the marks that years of driving have left */
function drive(fort: Fort, d: ReturnType<typeof dice>, ring: Pt[], gate: Pt) {
  const { way, roads, rounds, ruts, parts, things } = fort;
  let at = 0;
  way.forEach((p, i) => void (dist(p, gate) < dist(way[at], gate) && (at = i)));
  /** Out on one side of the road and back on the other */
  const round = (line: Pt[]) => {
    const lane = (s: number) =>
      line.map((p, i): Pt => {
        const [a, b] = [line[Math.max(0, i - 1)], line[Math.min(line.length - 1, i + 1)]];
        const long = dist(a, b) || 1;
        return [p[0] - ((b[1] - a[1]) / long) * s, p[1] + ((b[0] - a[0]) / long) * s];
      });
    if (line.length > 3) rounds.push([...lane(-0.82), ...lane(0.82).reverse()]);
  };
  const long = (line: Pt[]) => line.slice(1).reduce((s, p, i) => s + dist(p, line[i]), 0);
  /** The part of the way from so far before the gate to so far behind it */
  const piece = (from: number, to: number) => {
    let s = -long(way.slice(0, at + 1));
    return way.filter((p, i) => {
      if (i) s += dist(p, way[i - 1]);
      return s >= from && s <= to;
    });
  };
  const inner = parts.find((p) => p.kind === 'gate' && p.size < 1);
  const deep = inner ? dist([inner.x, inner.y], gate) - 2 : long(way.slice(at)) - 6.5;
  round(piece(-15, -2.8));
  if (deep > 7) round(piece(1.8, deep));

  // from the road to whatever stands beside it, never twice the same way
  const swing = (from: Pt, to: Pt, out: number): Pt[] => {
    const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
    return Array.from({ length: 13 }, (_, i) => {
      const t = i / 12;
      const s = Math.sin(t * Math.PI) * out;
      return [from[0] + dx * t - dy * s, from[1] + dy * t + dx * s] as Pt;
    });
  };
  const nearest = (p: Pt) => [way, ...roads].flat().reduce((a, b) => (dist(a, p) < dist(b, p) ? a : b));
  for (const t of things) if (t.kind.startsWith('truck')) ruts.push(swing(nearest([t.x, t.y]), [t.x, t.y], d.between(-0.25, 0.25)));
  for (const p of parts) {
    if (!['depot', 'factory', 'pad', 'barracks', 'outpost', 'sam', 'cannon'].includes(p.kind)) continue;
    const from = nearest([p.x, p.y]);
    if (dist(from, [p.x, p.y]) < 16) for (let i = 0; i < 2; i++) ruts.push(swing(from, [p.x + d.between(-1, 1), p.y + d.between(-1, 1)], d.between(-0.3, 0.3)));
  }
  for (const line of [way.slice(Math.max(0, at - 30)), ...roads])
    for (const s of [-0.55, 0.1, 0.6]) ruts.push(line.map(([x, y], i): Pt => [x + s * Math.sin(i * 0.5 + s * 9) * 0.5 + s * 0.4, y + s * Math.cos(i * 0.4 + s * 5) * 0.5]));
  // and around the walls, where the guards drive at night
  const middle: Pt = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
  const track: Pt[] = [];
  for (let t = 0; t <= 360; t += 5) {
    let r = 8;
    const dir = (far: number): Pt => [middle[0] + far * Math.cos(rad(t)), middle[1] + far * Math.sin(rad(t))];
    while (depth(dir(r), ring) < 5.3 + 0.5 * Math.sin(t * 0.13) && r < 60) r += 0.4;
    track.push(dir(r));
  }
  ruts.push(track);
}

/** Soft corners through the same points */
function curve(points: Pt[]): Pt[] {
  const out: Pt[] = [];
  const at = (i: number) => points[clamp(i, 0, points.length - 1)];
  for (let i = 0; i < points.length - 1; i++)
    for (let k = 0; k < 10; k++) {
      const t = k / 10;
      const [a, b, c, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      const one = (q: 0 | 1) =>
        0.5 * (2 * b[q] + (c[q] - a[q]) * t + (2 * a[q] - 5 * b[q] + 4 * c[q] - e[q]) * t * t + (3 * b[q] - a[q] - 3 * c[q] + e[q]) * t ** 3);
      out.push([one(0), one(1)]);
    }
  out.push(points[points.length - 1]);
  return out;
}
