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
export const riverY = (x: number) => -0.015 + 0.155 * Math.sin(x * 2.35) + 0.048 * Math.sin(x * 5.4 + 1.1);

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
/** 11 numbers per corner: place, normal, [to the road, along the road], [occlusion, sun, how far to the nearest base] */
export const LAND_STRIDE = 11;

export interface LandMesh {
  /** `LAND_STRIDE` numbers per corner */
  vertices: Float32Array;
  indices: Uint32Array;
  /** The corners lie in rows from front to back, each one as wide as the land is there */
  columns: number;
  rows: number;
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
  const nearestSlot = (x: number, y: number): [number, number] => {
    let [best, d] = [0, 99];
    for (let i = 0; i < PLACE_COUNT; i++) {
      const q = (x - spots[i].x) ** 2 + (y - spots[i].y) ** 2;
      if (q < d) [best, d] = [i, q];
    }
    return [best, Math.sqrt(d)];
  };

  const wide = COLS + 1;
  const tall = ROWS + 1;
  const grid = new Float32Array(wide * tall);
  const roadAt = new Float32Array(wide * tall * 2);
  const slotAt = new Float32Array(wide * tall * 2);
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
      const [id, d] = nearestSlot(x, y);
      let h = heightAt(x, y);
      const onRoad = Math.abs(toRoad);
      // the road does not sink: it crosses the river on a dam and keeps above the sea
      h = mix(h, Math.max(0.012, h), smooth(0.05, 0.017, onRoad));
      const pad = fortSize(spots[id].level, id) * 1.34;
      h = mix(h, spots[id].z, smooth(pad * 1.45, pad, d));
      grid[at] = h;
      roadAt[at * 2] = toRoad;
      roadAt[at * 2 + 1] = along;
      slotAt[at * 2] = id;
      slotAt[at * 2 + 1] = d;
    }
  }

  // sight line toward the camera: it rises 0.55 per unit as y falls
  for (let n = 0; n < PLACE_COUNT; n++) {
    const spot = spots[n];
    const size = fortSize(spot.level, n);
    for (let at = 0; at < grid.length; at++) {
      const ahead = spot.y - py[at];
      if (ahead < 0.012) continue;
      const aside = Math.abs(px[at] - spot.x);
      if (aside > size * 2.6) continue;
      const top = spot.z + ahead * 0.55 + 0.05 * smooth(size * 1.4, size * 2.6, aside);
      if (grid[at] > top) grid[at] = top;
    }
  }
  for (let at = 0; at < grid.length; at++) {
    const id = slotAt[at * 2];
    const d = slotAt[at * 2 + 1];
    const pad = fortSize(spots[id].level, id) * 1.34;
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
      const pad = fortSize(spots[id].level, id) * 1.3;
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
      vertices.set([px[at], py[at], h, 0, 0, 1, roadAt[at * 2], roadAt[at * 2 + 1], occ, lit, d], at * LAND_STRIDE);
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
  return { vertices, indices, columns: COLS, rows: ROWS };
}

// ---------- trees
/** 4 numbers per tree: place, height. They keep clear of the road, the water and the bases */
export const TREE_STRIDE = 4;

export function buildTrees(): Float32Array {
  let seed = 5;
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const out: number[] = [];
  for (let n = 0; n < 26000; n++) {
    const x = (chance() * 2 - 1) * LAND_EDGE;
    const y = (chance() * 2 - 1) * LAND_EDGE * DEPTH;
    const size = 0.006 + 0.005 * chance();
    const luck = chance();
    if (Math.hypot(x, y / DEPTH) > LAND_EDGE * 0.99) continue;
    // woods, not single trees: thick in the middle of a wood, thin at its edge
    if (noise(x * 7 + 9, y * 9 + 4) * 0.7 + noise(x * 21 + 2, y * 25 + 8) * 0.3 < 0.52 + 0.16 * luck) continue;
    const z = heightAt(x, y);
    if (z < 0.007 || Math.abs(y - riverY(x)) < 0.03) continue;
    let near = 99;
    let slot = 0;
    for (let i = 0; i < PLACE_COUNT; i++) {
      const far = Math.hypot(x - spots[i].x, y - spots[i].y);
      if (far < near) [near, slot] = [far, i];
    }
    if (near < fortSize(spots[slot].level, slot) * 1.75) continue;
    let clear = true;
    for (let i = 0; clear && i <= ROAD_STEPS; i += 8) clear = Math.hypot(x - samples[i * 2], y - samples[i * 2 + 1]) > 0.02;
    if (clear) out.push(x, y, z - 0.001, size);
  }
  return new Float32Array(out);
}
