/**
 * The theatre on the war room's table: flat land, a road from the near coast
 * to the far side, slots for fortresses beside the road, and the squads' tank.
 * Geometry only, no WebGL, so it can run in a worker and be tested without a
 * graphics card.
 *
 * Land coordinates: half the table's width is 1, the oval is
 * x*x + (y/DEPTH)^2 <= 1, y goes away from the camera, z is height.
 */

export type Vec3 = [number, number, number];

/** Slots along the road. The last target is one more, at index SLOT_COUNT. */
export const SLOT_COUNT = 40;
export const PEAK = SLOT_COUNT;
export const PLACE_COUNT = SLOT_COUNT + 1;
export const MAX_LEVEL = 10;
/** Half the depth of the table, in units where half the width is 1. */
export const DEPTH = 0.51;

export interface Spot {
  x: number;
  y: number;
  z: number;
  /** Where the slot is along the road */
  s: number;
  /** The difficulty that belongs here: 1 at the coast, 10 at the last target */
  level: number;
  /** Direction from the middle of the table */
  angle: number;
}

const TAU = Math.PI * 2;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
export const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Distance from a point to the oval rim, along the ray from the middle. */
const rimGap = (x: number, y: number) => {
  const r = Math.hypot(x, y / DEPTH);
  if (r < 1e-6) return DEPTH;
  return Math.hypot(x, y) * (1 - r) / r;
};

// ---------- the land's height, before roads and pads
const coastY = (x: number) =>
  -0.420 + 0.026 * Math.sin(x * 6.4) + 0.016 * Math.sin(x * 14.0 + 0.7) + 0.012 * Math.sin(x * 2.6 - 0.5);
const riverY = (x: number) => -0.015 + 0.155 * Math.sin(x * 2.35) + 0.048 * Math.sin(x * 5.4 + 1.1);

const lattice = (() => {
  let seed = 11;
  const out = new Float32Array(4096);
  for (let i = 0; i < out.length; i++) {
    seed = (seed * 16807) % 2147483647;
    out[i] = seed / 2147483647;
  }
  return out;
})();
const noise = (x: number, y: number) => {
  const i = Math.floor(x);
  const j = Math.floor(y);
  let f = x - i;
  let g = y - j;
  f = f * f * (3 - 2 * f);
  g = g * g * (3 - 2 * g);
  const q = (a: number, b: number) => lattice[((i + a) & 63) + ((j + b) & 63) * 64];
  return mix(mix(q(0, 0), q(1, 0), f), mix(q(0, 1), q(1, 1), f), g);
};
const ridge = (x: number, y: number) => {
  const a = 1 - Math.abs(2 * noise(x, y) - 1);
  const b = 1 - Math.abs(2 * noise(x * 2.03 + 4.1, y * 2.03 + 1.7) - 1);
  return a * a * 0.65 + b * b * 0.35;
};

/** Raw height. Sea is below 0, the river bed is a shallow cut, the far ridge stays under 0.06. */
export const heightAt = (x: number, y: number) => {
  const shore = coastY(x);
  if (y < shore - 0.012) return -0.006 - 0.002 * smooth(shore - 0.012, shore - 0.08, y);
  const inland = smooth(shore - 0.012, shore + 0.03, y);
  const river = Math.exp(-((y - riverY(x)) ** 2) / 0.00055);
  const hills = 0.012 * ridge(x * 2.4 + 2.0, y * 3.1 + 1.0) * smooth(-0.20, 0.10, y) * smooth(0.46, 0.28, y);
  const woods = 0.0045 * (noise(x * 18.0 + 3.0, y * 22.0 + 5.0) - 0.45) * smooth(shore + 0.02, shore + 0.08, y);
  const fields = 0.003 * Math.sin(x * 28.0) * Math.sin(y * 36.0) * smooth(-0.22, -0.05, y) * smooth(0.30, 0.12, y);
  const back = 0.016 * ridge(x * 3.2 + 8.0, y * 4.0) * smooth(0.34, 0.46, y);
  const rise = 0.011 + 0.022 * smooth(-0.36, 0.34, y);
  let h = rise + hills + woods + fields + back;
  h = mix(h, 0.002, river * 0.92);
  return mix(-0.006, h, inland);
};

// ---------- the road: one serpentine, measured by its length
/** Found by a search for the road that leaves every fortress the most room; the tests hold the distances */
const WAY: readonly (readonly [number, number])[] = [
  [0.515, -0.396], [0.414, -0.368], [0.180, -0.392], [-0.075, -0.347], [-0.250, -0.381], [-0.385, -0.363],
  [-0.585, -0.325], [-0.691, -0.223], [-0.684, -0.148], [-0.569, -0.113], [-0.373, -0.156], [-0.098, -0.132],
  [0.123, -0.147], [0.318, -0.115], [0.559, -0.138], [0.728, -0.104], [0.824, -0.011], [0.767, 0.075],
  [0.655, 0.099], [0.387, 0.062], [0.121, 0.115], [-0.121, 0.110], [-0.364, 0.140], [-0.544, 0.093],
  [-0.675, 0.134], [-0.721, 0.184], [-0.656, 0.262], [-0.493, 0.294], [-0.336, 0.294], [-0.132, 0.361],
  [0.099, 0.319], [0.323, 0.337], [0.551, 0.301],
];
const ROAD_STEPS = 2400;

const knot = (i: number) => WAY[clamp(i, 0, WAY.length - 1)];
/** Centripetal Catmull-Rom, so the heading stays continuous and the bends stay round. */
const curve = (seg: number, t: number): [number, number] => {
  const p0 = knot(seg - 1);
  const p1 = knot(seg);
  const p2 = knot(seg + 1);
  const p3 = knot(seg + 2);
  const d = (a: readonly [number, number], b: readonly [number, number]) => Math.hypot(b[0] - a[0], b[1] - a[1]) ** 0.5 || 1e-4;
  const t0 = 0;
  const t1 = t0 + d(p0, p1);
  const t2 = t1 + d(p1, p2);
  const t3 = t2 + d(p2, p3);
  const u = mix(t1, t2, t);
  const lerp = (a: readonly [number, number], b: readonly [number, number], ta: number, tb: number): [number, number] => {
    const k = (u - ta) / (tb - ta || 1e-6);
    return [mix(a[0], b[0], k), mix(a[1], b[1], k)];
  };
  const a1 = lerp(p0, p1, t0, t1);
  const a2 = lerp(p1, p2, t1, t2);
  const a3 = lerp(p2, p3, t2, t3);
  const b1 = lerp(a1, a2, t0, t2);
  const b2 = lerp(a2, a3, t1, t3);
  return lerp(b1, b2, t1, t2);
};

const samples = new Float32Array((ROAD_STEPS + 1) * 2);
const lengths = new Float32Array(ROAD_STEPS + 1);
for (let i = 0; i <= ROAD_STEPS; i++) {
  const u = (i / ROAD_STEPS) * (WAY.length - 1);
  const seg = Math.min(WAY.length - 2, Math.floor(u));
  const [x, y] = curve(seg, u - seg);
  samples[i * 2] = x;
  samples[i * 2 + 1] = y;
  if (i) lengths[i] = lengths[i - 1] + Math.hypot(x - samples[i * 2 - 2], y - samples[i * 2 - 1]);
}
export const ROAD_LENGTH = lengths[ROAD_STEPS];

const roadTime = (distance: number) => {
  const s = clamp(distance, 0, ROAD_LENGTH);
  let a = 0;
  let b = ROAD_STEPS;
  while (b - a > 1) {
    const m = (a + b) >> 1;
    if (lengths[m] <= s) a = m;
    else b = m;
  }
  return a + (s - lengths[a]) / (lengths[b] - lengths[a] || 1);
};

/** The point of the road at a distance from its start */
export const road = (distance: number): Vec3 => {
  const t = roadTime(distance);
  const i = Math.min(ROAD_STEPS - 1, Math.floor(t));
  const k = t - i;
  const x = mix(samples[i * 2], samples[i * 2 + 2], k);
  const y = mix(samples[i * 2 + 1], samples[i * 2 + 3], k);
  return [x, y, Math.max(0.012, heightAt(x, y))];
};

const headingAt = (distance: number) => {
  const a = road(Math.max(0, distance - 0.004));
  const b = road(Math.min(ROAD_LENGTH, distance + 0.004));
  return Math.atan2(b[1] - a[1], b[0] - a[0]);
};

// ---------- the slots
export const slotLevel = (slot: number) =>
  slot >= PEAK ? MAX_LEVEL : 1 + Math.min(8, Math.floor((slot * 9) / SLOT_COUNT));

/** The map does not turn. Kept so the old camera code still compiles. */
export const FRONT = 0;

export const fortSize = (level: number, slot: number) =>
  slot >= PEAK ? 0.050 : 0.036 + 0.001 * clamp(level, 1, MAX_LEVEL);

const slotZ = (slot: number) => (slot >= PEAK ? 0.05 : 0.013 + slot * 0.0008);

/** Beside the road, on the side away from the camera, so that the squads stand in front of it. In a bend it is the outer side, near the rim the inner one. */
const placeSlot = (s: number, slot: number): Spot => {
  const p = road(s);
  const heading = headingAt(s);
  const level = slotLevel(slot);
  const size = fortSize(level, slot);
  const off = size * 1.45;
  const outer = Math.sin(heading) * p[0] > 0 ? -1 : 1;
  const far = Math.cos(heading) >= 0 ? 1 : -1;
  const sides = Math.abs(Math.cos(heading)) < 0.95 ? [outer, far, -outer] : [far, -far];
  const places = sides.map((sign) => [p[0] - Math.sin(heading) * sign * off, p[1] + Math.cos(heading) * sign * off] as const);
  const [x, y] = places.find((q) => rimGap(...q) > 1.25 * size) ?? places[0];
  return { x, y, z: slotZ(slot), s, level, angle: Math.atan2(y, x) };
};

const SLOT_GAP = (ROAD_LENGTH - 0.27) / (SLOT_COUNT - 1);
export const spots: Spot[] = Array.from({ length: SLOT_COUNT }, (_, i) => placeSlot(0.13 + i * SLOT_GAP, i));
// the last target stands where the road ends
{
  const [x, y] = road(ROAD_LENGTH);
  const heading = headingAt(ROAD_LENGTH);
  spots.push({ x: x + Math.cos(heading) * 0.085, y: y + Math.sin(heading) * 0.085 + 0.02, z: slotZ(PEAK), s: ROAD_LENGTH, level: MAX_LEVEL, angle: 0 });
}

// ---------- the land
/** 14 numbers per corner: place, normal, [to the road, along the road, nearest slot, how far], [occlusion, sun, second nearest slot, how far] */
export const LAND_STRIDE = 14;

export interface LandMesh {
  /** `LAND_STRIDE` numbers per corner */
  vertices: Float32Array;
  indices: Uint32Array;
}

/** The land goes on behind the rim of the table, so that the camera never runs off it */
export const LAND_EDGE = 1.28;
const ROWS = 340;
const COLS = 700;
const ROAD_CELL = 0.05;

export function buildLand(): LandMesh {
  const buckets = new Map<number, number[]>();
  const key = (ix: number, iy: number) => ix * 4096 + iy;
  for (let i = 0; i <= ROAD_STEPS; i++) {
    const ix = Math.floor(samples[i * 2] / ROAD_CELL);
    const iy = Math.floor(samples[i * 2 + 1] / ROAD_CELL);
    const k = key(ix, iy);
    const list = buckets.get(k);
    if (list) list.push(i);
    else buckets.set(k, [i]);
  }
  const nearestRoad = (x: number, y: number): [number, number] => {
    const ix = Math.floor(x / ROAD_CELL);
    const iy = Math.floor(y / ROAD_CELL);
    let best = 9;
    let along = 0;
    let at = 0;
    for (let oy = -3; oy <= 3; oy++) {
      for (let ox = -3; ox <= 3; ox++) {
        const list = buckets.get(key(ix + ox, iy + oy));
        if (!list) continue;
        for (const i of list) {
          const d = Math.hypot(x - samples[i * 2], y - samples[i * 2 + 1]);
          if (d < best) {
            best = d;
            at = i;
          }
        }
      }
    }
    // exactly, against the two pieces of road that meet there; the sign says which side
    let [near, side] = [9, 1];
    for (const k of [Math.max(0, at - 1), Math.min(ROAD_STEPS - 1, at)]) {
      const [ax, ay] = [samples[k * 2], samples[k * 2 + 1]];
      const [ux, uy] = [samples[k * 2 + 2] - ax, samples[k * 2 + 3] - ay];
      const t = clamp(((x - ax) * ux + (y - ay) * uy) / (ux * ux + uy * uy || 1e-12));
      const d = Math.hypot(x - ax - ux * t, y - ay - uy * t);
      if (d >= near) continue;
      near = d;
      side = ux * (y - ay) - uy * (x - ax) < 0 ? -1 : 1;
      along = lengths[k] + t * (lengths[k + 1] - lengths[k]);
    }
    return [best > 8 ? best : side * near, along];
  };
  /** The nearest two: between them the colours of both meet */
  const nearestSlots = (x: number, y: number): [number, number, number, number] => {
    let [best, d, next, e] = [0, 99, 0, 99];
    for (let i = 0; i < PLACE_COUNT; i++) {
      const q = (x - spots[i].x) ** 2 + (y - spots[i].y) ** 2;
      if (q < d) [next, e, best, d] = [best, d, i, q];
      else if (q < e) [next, e] = [i, q];
    }
    return [best, Math.sqrt(d), next, Math.sqrt(e)];
  };

  const wide = COLS + 1;
  const tall = ROWS + 1;
  const grid = new Float32Array(wide * tall);
  const roadAt = new Float32Array(wide * tall * 2);
  const slotAt = new Float32Array(wide * tall * 2);
  const nextAt = new Float32Array(wide * tall * 2);
  const px = new Float32Array(wide * tall);
  const py = new Float32Array(wide * tall);

  for (let j = 0; j < tall; j++) {
    const y = mix(-DEPTH * LAND_EDGE, DEPTH * LAND_EDGE, j / ROWS);
    const half = Math.max(0.012, Math.sqrt(Math.max(0, 1 - (y / (DEPTH * LAND_EDGE)) ** 2)) * LAND_EDGE);
    for (let i = 0; i < wide; i++) {
      const x = mix(-half, half, i / COLS);
      const at = j * wide + i;
      px[at] = x;
      py[at] = y;
      const [toRoad, along] = nearestRoad(x, y);
      const [id, d, next, e] = nearestSlots(x, y);
      let h = heightAt(x, y);
      const onRoad = Math.abs(toRoad);
      if (h < 0.010 && onRoad < 0.028) h = 0.014; // a bridge or a ford, so the road does not sink
      h = mix(h, Math.max(0.012, heightAt(x, y)), smooth(0.034, 0.016, onRoad));
      const pad = fortSize(spots[id].level, id) * (id === PEAK ? 1.45 : 1.20);
      h = mix(h, spots[id].z, smooth(pad * 1.45, pad, d));
      grid[at] = h;
      roadAt[at * 2] = toRoad;
      roadAt[at * 2 + 1] = along;
      slotAt[at * 2] = id;
      slotAt[at * 2 + 1] = d;
      nextAt[at * 2] = next;
      nextAt[at * 2 + 1] = e;
    }
  }

  // sight line toward the camera: it rises 0.55 per unit as y falls
  for (let n = 0; n < PLACE_COUNT; n++) {
    const spot = spots[n];
    const size = fortSize(spot.level, n);
    for (let at = 0; at < grid.length; at++) {
      const ahead = spot.y - py[at];
      if (ahead < 0.012) continue;
      if (Math.abs(px[at] - spot.x) > size * 1.9) continue;
      const top = spot.z + ahead * 0.55;
      if (grid[at] > top) grid[at] = top;
    }
  }
  for (let at = 0; at < grid.length; at++) {
    const id = slotAt[at * 2];
    const d = slotAt[at * 2 + 1];
    const pad = fortSize(spots[id].level, id) * (id === PEAK ? 1.45 : 1.20);
    grid[at] = mix(grid[at], spots[id].z, smooth(pad * 1.45, pad, d));
  }

  const gridAt = (i: number, j: number) => grid[clamp(j, 0, ROWS) * wide + clamp(i, 0, COLS)];
  const sun = (() => {
    const l = Math.hypot(-0.84, -0.46, 0.13);
    return [-0.84 / l, -0.46 / l, 0.13 / l] as const;
  })();

  const vertices = new Float32Array(wide * tall * LAND_STRIDE);
  const indices = new Uint32Array(ROWS * COLS * 6);
  for (let j = 0; j < tall; j++) {
    for (let i = 0; i < wide; i++) {
      const at = j * wide + i;
      const h = grid[at];
      let rise = 0;
      for (const [di, dj] of [[4, 0], [-4, 0], [0, 3], [0, -3], [4, 3], [4, -3], [-4, 3], [-4, -3]] as const) {
        rise += Math.max(0, gridAt(i + di, j + dj) - h);
      }
      const id = slotAt[at * 2];
      const d = slotAt[at * 2 + 1];
      const pad = fortSize(spots[id].level, id) * 1.2;
      const occ = clamp(1 - rise / 0.045) * mix(0.45, 1, smooth(pad, pad * 2.1, d));
      let lit = 1;
      if (h > 0) {
        for (let s = 1; s <= 16; s++) {
          const dist = s * 0.018;
          const sx = px[at] + sun[0] * dist;
          const sy = py[at] + sun[1] * dist;
          const fi = Math.round(((sx / Math.max(0.012, Math.sqrt(Math.max(0, 1 - (sy / (DEPTH * LAND_EDGE)) ** 2)) * LAND_EDGE) + 1) * 0.5) * COLS);
          const fj = Math.round(((sy / (DEPTH * LAND_EDGE) + 1) * 0.5) * ROWS);
          const hz = h + (sun[2] / Math.hypot(sun[0], sun[1])) * dist;
          lit = Math.min(lit, clamp(1.4 + (hz - gridAt(fi, fj)) / 0.005, 0.1));
        }
      }
      vertices.set([px[at], py[at], h, 0, 0, 1, roadAt[at * 2], roadAt[at * 2 + 1], id, d, occ, lit, nextAt[at * 2], nextAt[at * 2 + 1]], at * LAND_STRIDE);
    }
  }

  const at = (i: number, j: number) => (clamp(j, 0, ROWS) * wide + clamp(i, 0, COLS)) * LAND_STRIDE;
  for (let j = 0; j < tall; j++) {
    for (let i = 0; i < wide; i++) {
      const out = at(i, j + 1);
      const back = at(i, j - 1);
      const right = at(i + 1, j);
      const left = at(i - 1, j);
      const d = (p: number, q: number, k: number) => vertices[p + k] - vertices[q + k];
      const n = [
        d(right, left, 1) * d(out, back, 2) - d(right, left, 2) * d(out, back, 1),
        d(right, left, 2) * d(out, back, 0) - d(right, left, 0) * d(out, back, 2),
        d(right, left, 0) * d(out, back, 1) - d(right, left, 1) * d(out, back, 0),
      ];
      const length = Math.hypot(n[0], n[1], n[2]) || 1;
      const sign = n[2] < 0 ? -1 : 1;
      vertices.set([(sign * n[0]) / length, (sign * n[1]) / length, (sign * n[2]) / length], at(i, j) + 3);
      if (j < ROWS && i < COLS) {
        const a = j * wide + i;
        const b = a + 1;
        const c = a + wide;
        indices.set([a, c, b, b, c, c + 1], (j * COLS + i) * 6);
      }
    }
  }
  return { vertices, indices };
}

// ---------- building with quads
/** 12 numbers per corner: place, normal, [place on its face, size of the face], [slot, material] */
export const FORT_STRIDE = 12;
/** Materials: 0 wall with windows, 1 plain, 2 glowing trim, 3 roof without edge lines */
interface PartOptions {
  turn?: number;
  top?: number;
  topY?: number;
  kind?: number;
  cap?: number | boolean;
  rot?: number;
}

function createKit() {
  const out: number[] = [];
  const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const len = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
  // every corner knows where it is on its face, so that edges stay sharp at any size
  const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3, kind = 0) => {
    const w = (len(sub(b, a)) + len(sub(c, d))) / 2;
    const h = (len(sub(d, a)) + len(sub(c, b))) / 2;
    const p = sub(c, a);
    const q = sub(d, b);
    const n: Vec3 = [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
    const l = len(n) || 1;
    const put = (v: Vec3, s: number, t: number) =>
      out.push(v[0], v[1], v[2], n[0] / l, n[1] / l, n[2] / l, s, t, w, h, 0, kind);
    put(a, 0, 0);
    put(b, 1, 0);
    put(c, 1, 1);
    put(a, 0, 0);
    put(c, 1, 1);
    put(d, 0, 1);
  };
  const box = (x: number, y: number, z: number, w: number, d: number, h: number, o: PartOptions = {}) => {
    const { turn = 0, top = 1, topY = top, kind = 0, cap = 1 } = o;
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    const corner = (a: number, b: number, up: number): Vec3 => {
      const u = ((a * w) / 2) * (up ? top : 1);
      const v = ((b * d) / 2) * (up ? topY : 1);
      return [x + u * c - v * s, y + u * s + v * c, z + (up ? h : 0)];
    };
    const round: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    round.forEach((a, i) => {
      const b = round[(i + 1) % 4];
      quad(corner(...a, 0), corner(...b, 0), corner(...b, 1), corner(...a, 1), kind);
    });
    quad(corner(-1, -1, 1), corner(1, -1, 1), corner(1, 1, 1), corner(-1, 1, 1), Number(cap));
  };
  const tube = (x: number, y: number, z0: number, z1: number, r0: number, r1: number, sides: number, o: PartOptions = {}) => {
    const { rot = 0.5, kind = 0, cap = true } = o;
    const p = (i: number, r: number, z: number): Vec3 => [
      x + r * Math.cos(((i + rot) / sides) * TAU),
      y + r * Math.sin(((i + rot) / sides) * TAU),
      z,
    ];
    for (let i = 0; i < sides; i++) {
      quad(p(i, r0, z0), p(i + 1, r0, z0), p(i + 1, r1, z1), p(i, r1, z1), kind);
      if (cap && r1 > 0.02) quad(p(i, r1, z1), p(i + 1, r1, z1), [x, y, z1], [x, y, z1], 3);
    }
  };
  const dome = (x: number, y: number, z: number, r: number) => {
    for (let i = 0; i < 4; i++) {
      const a = ((i / 4) * Math.PI) / 2;
      const b = (((i + 1) / 4) * Math.PI) / 2;
      tube(x, y, z + r * Math.sin(a), z + r * Math.sin(b), r * Math.cos(a), r * Math.cos(b), 12, { kind: 1, cap: false });
    }
  };
  const mast = (x: number, y: number, z: number, h: number, w = 0.035) => box(x, y, z, w, w, h, { kind: 2, top: 0.3 });
  /** A wall with corners; the gate is the side that is left out */
  const wall = (sides: number, r: number, h: number, thick: number, rot = 0.5, gate = -1) => {
    for (let i = 0; i < sides; i++) {
      if (i === gate) continue;
      const m = ((i + rot + 0.5) / sides) * TAU;
      const q = r * Math.cos(Math.PI / sides);
      box(q * Math.cos(m), q * Math.sin(m), 0, thick, 2 * r * Math.sin(Math.PI / sides), h, { turn: m, kind: 1, top: 0.8 });
    }
  };
  /** Round towers on the corners of a wall */
  const towers = (sides: number, r: number, thick: number, h: number, rot = 0.5, roof = 0.35) => {
    for (let i = 0; i < sides; i++) {
      const a = ((i + rot) / sides) * TAU;
      const x = r * Math.cos(a);
      const y = r * Math.sin(a);
      tube(x, y, 0, h, thick, thick * 0.86, 8);
      tube(x, y, h, h + roof, thick * 1.12, 0.01, 8, { kind: 1, cap: false });
    }
  };
  return { out, box, tube, dome, mast, wall, towers };
}
type Kit = ReturnType<typeof createKit>;

/** One building per level of difficulty, from a watchtower (1) to the citadel on the peak (10) */
const FORTS: ((k: Kit) => void)[] = [
  // 1: watchtower
  (k) => {
    k.box(0, 0, 0, 1.3, 1.3, 0.16, { kind: 1, top: 0.92 });
    k.box(0, 0, 0.16, 0.62, 0.62, 1.05, { top: 0.74 });
    k.tube(0, 0, 1.21, 1.27, 0.56, 0.6, 8, { kind: 1 });
    k.tube(0, 0, 1.27, 1.55, 0.42, 0.4, 8);
    k.tube(0, 0, 1.55, 1.75, 0.52, 0.04, 8, { kind: 1, cap: false });
    k.mast(0, 0, 1.75, 0.6);
  },
  // 2: gun bunker
  (k) => {
    k.tube(0, 0, 0, 0.42, 1.12, 0.84, 8, { kind: 1 });
    k.tube(0, 0, 0.42, 0.78, 0.52, 0.44, 8);
    for (const a of [-0.35, 0.35]) k.box(0.62, a * 0.5, 0.56, 0.95, 0.07, 0.07, { kind: 2 });
    k.box(-0.72, 0, 0.2, 0.5, 0.7, 0.55, { top: 0.8 });
    k.mast(-0.72, 0, 0.75, 0.7);
  },
  // 3: radar station
  (k) => {
    k.box(-0.42, 0, 0, 0.8, 1.5, 0.55, { top: 0.94 });
    k.box(-0.42, -0.42, 0.55, 0.5, 0.36, 0.22);
    k.tube(0.52, 0.1, 0, 1.25, 0.26, 0.17, 6);
    k.tube(0.52, 0.1, 1.25, 1.36, 0.1, 0.16, 12, { kind: 1 });
    k.tube(0.52, 0.1, 1.36, 1.66, 0.16, 0.62, 14, { kind: 1, cap: false });
    k.mast(0.52, 0.1, 1.4, 0.55);
    k.box(0.5, -0.72, 0, 0.7, 0.4, 0.32);
  },
  // 4: barracks
  (k) => {
    for (const y of [-0.72, 0, 0.72]) {
      k.box(-0.12, y, 0, 1.35, 0.44, 0.42);
      k.box(-0.12, y, 0.42, 1.35, 0.44, 0.22, { topY: 0.08, top: 1, kind: 1 });
    }
    k.tube(0.92, -0.55, 0, 1.2, 0.22, 0.18, 6);
    k.tube(0.92, -0.55, 1.2, 1.42, 0.3, 0.26, 6);
    k.mast(0.92, -0.55, 1.42, 0.45);
    k.box(0.92, 0.5, 0, 0.36, 0.9, 0.5);
    k.wall(4, 1.62, 0.2, 0.07, 0.5, 0);
  },
  // 5: keep with four towers
  (k) => {
    k.wall(4, 1.52, 0.55, 0.16, 0.5);
    k.towers(4, 1.52, 0.26, 0.92, 0.5, 0.36);
    k.box(0, 0, 0, 1.0, 1.0, 0.95, { top: 0.88 });
    k.box(0, 0, 0.95, 0.66, 0.66, 0.55, { top: 0.9 });
    k.tube(0, 0, 1.5, 1.86, 0.46, 0.03, 4, { kind: 1, cap: false });
    k.mast(0, 0, 1.8, 0.5);
    k.box(0, -1.06, 0, 0.44, 0.28, 0.72);
  },
  // 6: power plant
  (k) => {
    const z = [0, 0.35, 0.72, 1.05, 1.25];
    const r = [0.48, 0.37, 0.3, 0.3, 0.335];
    for (const [x, y] of [[-0.62, 0.52], [-0.62, -0.52], [0.28, 0.74]]) {
      for (let i = 0; i < 4; i++) k.tube(x, y, z[i], z[i + 1], r[i], r[i + 1], 14, { kind: 1, cap: false });
    }
    k.box(0.55, -0.42, 0, 1.1, 0.85, 0.62);
    k.box(0.42, -0.42, 0.62, 0.6, 0.5, 0.34);
    k.tube(1.02, 0.42, 0, 1.75, 0.11, 0.075, 8, { kind: 1 });
    k.tube(1.02, 0.42, 1.5, 1.56, 0.13, 0.13, 8, { kind: 2 });
    k.box(0.1, 0.1, 0.28, 1.5, 0.08, 0.08, { kind: 2 });
    k.wall(6, 1.62, 0.16, 0.06, 0);
  },
  // 7: six-sided fortress
  (k) => {
    k.wall(6, 1.58, 0.62, 0.18, 0, 3);
    k.towers(6, 1.58, 0.25, 1.05, 0, 0.4);
    k.tube(0, 0, 0, 0.95, 0.92, 0.8, 6, { rot: 0 });
    k.tube(0, 0, 0.95, 1.55, 0.6, 0.5, 6, { rot: 0 });
    k.tube(0, 0, 1.55, 2.0, 0.34, 0.28, 6, { rot: 0 });
    k.tube(0, 0, 2.0, 2.4, 0.36, 0.02, 6, { rot: 0, kind: 1, cap: false });
    k.mast(0, 0, 2.3, 0.5);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU;
      k.box(1.18 * Math.cos(a), 1.18 * Math.sin(a), 0.3, 0.75, 0.09, 0.1, { turn: a, kind: 1 });
    }
  },
  // 8: rocket base
  (k) => {
    k.wall(8, 1.66, 0.42, 0.12, 0.5, 6);
    for (const [x, y] of [[-0.72, 0.44], [-0.72, -0.5]]) {
      k.tube(x, y, 0, 0.3, 0.52, 0.5, 12);
      k.dome(x, y, 0.3, 0.5);
    }
    for (const [x, y] of [[0.34, 0.5], [0.34, -0.44], [1.02, 0.04]]) {
      k.tube(x, y, 0, 0.14, 0.36, 0.32, 8, { kind: 1 });
      k.tube(x, y, 0.14, 1.42, 0.145, 0.145, 10, { kind: 1 });
      k.tube(x, y, 1.42, 1.86, 0.145, 0.01, 10, { kind: 1, cap: false });
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * TAU;
        k.box(x + 0.21 * Math.cos(a), y + 0.21 * Math.sin(a), 0.14, 0.18, 0.02, 0.34, { turn: a, kind: 1, top: 0.4 });
      }
    }
    k.box(0.66, 0.04, 0, 0.22, 0.22, 2.25, { top: 0.7 });
    k.box(0.5, 0.28, 1.05, 0.42, 0.06, 0.06, { turn: 1.9, kind: 2 });
    k.mast(0.66, 0.04, 2.25, 0.5);
    k.towers(4, 1.66, 0.16, 0.75, 0.5, 0.2);
  },
  // 9: castle in four steps
  (k) => {
    k.wall(8, 1.72, 0.52, 0.16, 0.5, 6);
    k.towers(8, 1.72, 0.22, 0.95, 0.5, 0.42);
    const z = [0, 0.62, 1.16, 1.72, 2.3];
    const r = [1.18, 0.92, 0.68, 0.46];
    for (let i = 0; i < 4; i++) {
      k.tube(0, 0, z[i], z[i + 1], r[i], r[i] * 0.9, 8);
      if (i === 3) continue;
      for (let j = 0; j < 8; j += 1 + (i % 2)) {
        const a = ((j + 0.5) / 8) * TAU;
        const q = r[i] * 0.86;
        k.tube(q * Math.cos(a), q * Math.sin(a), z[i + 1] - 0.05, z[i + 1] + 0.3, 0.075, 0.06, 6, { kind: 1 });
        k.tube(q * Math.cos(a), q * Math.sin(a), z[i + 1] + 0.3, z[i + 1] + 0.52, 0.085, 0.005, 6, { kind: 1, cap: false });
      }
    }
    k.tube(0, 0, 2.3, 3.35, 0.3, 0.02, 8, { kind: 1, cap: false });
    k.mast(0, 0, 3.2, 0.5);
  },
  // 10: the citadel
  (k) => {
    k.wall(12, 1.62, 0.42, 0.14, 0.5, 9);
    k.towers(6, 1.62, 0.2, 1.0, 0.5, 0.5);
    const z = [0, 0.7, 1.35, 2.0, 2.7, 3.4];
    const r = [1.12, 0.92, 0.74, 0.56, 0.4];
    for (let i = 0; i < 5; i++) {
      k.tube(0, 0, z[i], z[i + 1], r[i], r[i] * 0.88, 12);
      k.tube(0, 0, z[i + 1] - 0.05, z[i + 1] + 0.02, r[i] * 0.98, r[i] * 0.98, 12, { kind: 2 });
    }
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU;
      k.box(1.05 * Math.cos(a), 1.05 * Math.sin(a), 0, 0.3, 0.16, 2.6, { turn: a, top: 0.35, kind: 1 });
    }
    k.tube(0, 0, 3.4, 5.3, 0.26, 0.01, 8, { kind: 1, cap: false });
    k.mast(0, 0, 5.1, 0.7);
  },
];

/** Height of each level's building, in units of its size */
const FORT_HEIGHTS = [2.35, 1.45, 1.95, 1.87, 2.3, 1.75, 2.8, 2.75, 3.7, 5.8];
const levelIndex = (level: number) => clamp(Math.round(level), 1, MAX_LEVEL) - 1;
export const fortHeight = (level: number) => FORT_HEIGHTS[levelIndex(level)];

const shapes: (Float32Array | undefined)[] = [];
const fortShape = (level: number) => {
  const i = levelIndex(level);
  return (shapes[i] ??= (() => {
    const kit = createKit();
    FORTS[i](kit);
    return new Float32Array(kit.out);
  })());
};

/** The fortresses that stand on the mountain right now, as one list of triangles */
export function buildForts(levels: ReadonlyMap<number, number>): Float32Array {
  let size = 0;
  for (const level of levels.values()) size += fortShape(level).length;
  const out = new Float32Array(size);
  let o = 0;
  for (const [slot, level] of levels) {
    const shape = fortShape(level);
    const spot = spots[slot];
    const u = fortSize(level, slot);
    const turn = spot.angle + (((slot * 2.4) % 0.5) - 0.25);
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    for (let i = 0; i < shape.length; i += FORT_STRIDE, o += FORT_STRIDE) {
      out[o] = spot.x + (shape[i] * c - shape[i + 1] * s) * u;
      out[o + 1] = spot.y + (shape[i] * s + shape[i + 1] * c) * u;
      out[o + 2] = spot.z - 0.002 + shape[i + 2] * u;
      out[o + 3] = shape[i + 3] * c - shape[i + 4] * s;
      out[o + 4] = shape[i + 3] * s + shape[i + 4] * c;
      for (let k = 5; k < 10; k++) out[o + k] = shape[i + k];
      out[o + 10] = slot;
      out[o + 11] = shape[i + 11];
    }
  }
  return out;
}

export function buildTank(): Float32Array {
  const k = createKit();
  k.box(0, 0, 0.14, 1.5, 0.66, 0.2, { top: 0.86, kind: 1 });
  k.box(0, 0.42, 0.04, 1.62, 0.22, 0.24, { kind: 1, top: 0.9 });
  k.box(0, -0.42, 0.04, 1.62, 0.22, 0.24, { kind: 1, top: 0.9 });
  k.tube(-0.08, 0, 0.34, 0.58, 0.36, 0.26, 8, { kind: 1 });
  k.box(0.7, 0, 0.42, 1.15, 0.075, 0.075, { kind: 2 });
  k.box(1.3, 0, 0.405, 0.16, 0.11, 0.11, { kind: 2 });
  k.box(-0.72, 0, 0.28, 0.1, 0.5, 0.12, { kind: 2 });
  k.mast(-0.3, 0.16, 0.58, 0.45, 0.03);
  return new Float32Array(k.out);
}
