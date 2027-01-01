/**
 * The land around a fortress, as corners and triangles, and a picture of what people have done to
 * the ground. Geometry only, no WebGL, so it can run in a worker and be tested without a graphics card.
 *
 * Land coordinates: half the table's width is 1, x goes to the right, y away from the camera, z up.
 */
import type { Pt } from './fort';
import { type Theatre, UNIT } from './theatre';

export type Vec3 = [number, number, number];
export const MAX_LEVEL = 10;
/** Half the depth of the table, in units where half the width is 1. */
export const DEPTH = 0.51;
/** The land is round and goes on to the horizon */
export const LAND_EDGE = 1.7;
/** Half the side of the square in the middle where the fortress stands, and all pictures of the ground end */
export const CORE = 0.7;

export const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** 11 numbers per corner: place, normal, [to the way, along the way], [how open it lies, bare rock, how deep the water is] */
export const LAND_STRIDE = 11;

export interface LandMesh {
  /** `LAND_STRIDE` numbers per corner */
  vertices: Float32Array;
  indices: Uint32Array;
  /** Corners per side of the grid */
  side: number;
}

const FINE = 356;
const WIDE = 52;
/** Where the lines of the grid are: close together around the fortress, and further and further apart towards the horizon */
const LINES = (() => {
  const out: number[] = [];
  const grow = 1.0405;
  const first = (2 * CORE) / FINE;
  const far: number[] = [];
  for (let i = 0, x = CORE, d = first; i < WIDE; i++) far.push((x += d *= grow * (1 + i * 0.0012)));
  const k = (LAND_EDGE + 0.01 - CORE) / (far[WIDE - 1] - CORE);
  const outer = far.map((x) => CORE + (x - CORE) * k);
  for (let i = WIDE - 1; i >= 0; i--) out.push(-outer[i]);
  for (let i = 0; i <= FINE; i++) out.push(-CORE + first * i);
  out.push(...outer);
  return new Float32Array(out);
})();

export function buildLand({ fort, way, length }: Theatre, wear: Wear): LandMesh {
  const side = LINES.length;
  const size = side * side;
  const ground = new Float32Array(size);
  const rock = new Float32Array(size);
  const water = fort.water === null ? -Infinity : fort.water * UNIT;
  for (let j = 0; j < side; j++)
    for (let i = 0; i < side; i++) {
      const [x, y] = [LINES[i], LINES[j]];
      // the corners of the square lie behind the horizon
      if (x * x + y * y > (LAND_EDGE + 0.05) ** 2) continue;
      const [h, stone] = fort.land(x / UNIT, y / UNIT);
      // earth has gathered at the foot of the walls
      const foot = at(wear, x, y, 0) * (1 - at(wear, x, y, 2)) * (1 - at(wear, x, y, 1));
      ground[j * side + i] = (h + 0.16 * smooth(0.35, 0.95, foot)) * UNIT;
      rock[j * side + i] = stone;
    }

  // the way in small steps, in cells, so that asking is quick
  const cell = 0.06;
  const key = (x: number, y: number) => Math.floor(x / cell + 64) * 256 + Math.floor(y / cell + 64);
  const steps = new Map<number, [number, number, number, number, number][]>();
  for (let s = 0; s <= length; s += 0.004) {
    const [a, b] = [way(s), way(s + 0.006)];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const k = key(a[0], a[1]);
    const list = steps.get(k);
    const one: [number, number, number, number, number] = [a[0], a[1], s, (b[0] - a[0]) / long, (b[1] - a[1]) / long];
    if (list) list.push(one);
    else steps.set(k, [one]);
  }
  /** How far to the side of the way, and where along it */
  const beside = (x: number, y: number): [number, number] => {
    let [best, side, along] = [9, 9, 0];
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (const [px, py, s, ux, uy] of steps.get(key(x + a * cell, y + b * cell)) ?? []) {
          const d = (x - px) ** 2 + (y - py) ** 2;
          if (d >= best) continue;
          best = d;
          side = ux * (y - py) - uy * (x - px);
          along = s + ux * (x - px) + uy * (y - py);
        }
    return [clamp(side, -9, 9), along];
  };

  const vertices = new Float32Array(size * LAND_STRIDE);
  const top = (i: number, j: number) => Math.max(water, ground[clamp(j, 0, side - 1) * side + clamp(i, 0, side - 1)]);
  for (let j = 0; j < side; j++)
    for (let i = 0; i < side; i++) {
      const k = j * side + i;
      const [x, y] = [LINES[i], LINES[j]];
      const h = top(i, j);
      const [l, r, u, d] = [Math.max(0, i - 1), Math.min(side - 1, i + 1), Math.min(side - 1, j + 1), Math.max(0, j - 1)];
      const nx = -(top(r, j) - top(l, j)) / (LINES[r] - LINES[l]);
      const ny = -(top(i, u) - top(i, d)) / (LINES[u] - LINES[d]);
      const long = Math.hypot(nx, ny, 1);
      let rise = 0;
      for (const [di, dj] of [[4, 0], [-4, 0], [0, 4], [0, -4], [3, 3], [3, -3], [-3, 3], [-3, -3]] as const) rise += Math.max(0, top(i + di, j + dj) - h);
      const [toWay, along] = Math.abs(x) < CORE + 0.9 && Math.abs(y) < CORE + 0.9 ? beside(x, y) : [9, 0];
      vertices.set([x, y, h, nx / long, ny / long, 1 / long, toWay, along, clamp(1 - rise / 0.16), rock[k], Math.max(0, water - ground[k])], k * LAND_STRIDE);
    }

  const indices: number[] = [];
  const inside = (i: number, j: number) => LINES[i] ** 2 + LINES[j] ** 2 < LAND_EDGE ** 2;
  for (let j = 0; j + 1 < side; j++)
    for (let i = 0; i + 1 < side; i++) {
      if (!inside(i, j) || !inside(i + 1, j) || !inside(i, j + 1) || !inside(i + 1, j + 1)) continue;
      const a = j * side + i;
      const [b, c, d] = [a + 1, a + side, a + side + 1];
      // the shorter way across a step keeps ridges sharp
      if (Math.abs(top(i, j) - top(i + 1, j + 1)) < Math.abs(top(i + 1, j) - top(i, j + 1))) indices.push(a, b, d, a, d, c);
      else indices.push(a, b, c, b, d, c);
    }
  return { vertices, indices: new Uint32Array(indices), side };
}

// ---------- what people have done to the ground
/** A picture of the middle of the land. Four numbers per point, 0 to 255: how near a wall or a building is, how near a road, whether it lies inside, and how much wheels have dug in */
export interface Wear { side: number; pixels: Uint8Array }
export const WEAR_SIDE = 768;
/** From here on, in the measure of the models, neither walls nor roads leave a mark */
export const WEAR_FAR = 3.5;

/** One number of the picture, 0 to 1, between its points */
function at({ side, pixels }: Wear, x: number, y: number, which: number): number {
  const u = ((x / CORE) * 0.5 + 0.5) * side - 0.5;
  const v = ((y / CORE) * 0.5 + 0.5) * side - 0.5;
  const [i, j] = [Math.floor(u), Math.floor(v)];
  if (i < 0 || j < 0 || i >= side - 1 || j >= side - 1) return 0;
  const [f, g] = [u - i, v - j];
  const q = (a: number, b: number) => pixels[((j + b) * side + i + a) * 4 + which];
  return ((q(0, 0) * (1 - f) + q(1, 0) * f) * (1 - g) + (q(0, 1) * (1 - f) + q(1, 1) * f) * g) / 255;
}

/** What each building covers of the ground: half its length and half its width, in the measure of the models. 0: round */
const FEET: Record<string, [number, number]> = {
  wall: [0.5, 2.05], wallguns: [0.55, 2.05], breach: [0.5, 2.05], gate: [0.7, 4.05], tower: [1.25, 0], hq: [3.7, 0], power: [2.9, 2.7], factory: [3.1, 2.5], radar: [1.9, 1.6], silo: [1.9, 0], depot: [2.1, 2], barracks: [1.3, 1.8], pad: [2.1, 0], cannon: [1.35, 0], flak: [1.2, 0], sam: [1.4, 1.2], bunker: [1, 0], outpost: [1.4, 0], rampart: [0.6, 2],
};

export function buildWear({ fort }: Theatre): Wear {
  const side = WEAR_SIDE;
  const pixels = new Uint8Array(side * side * 4);
  /** One point of the picture in the measure of the models */
  const step = (2 * CORE) / UNIT / side;
  const from = -CORE / UNIT + step / 2;
  const grid = (v: number) => (v - from) / step;
  /** Everything around a box of points: `d` says how far away it is */
  const spread = (x0: number, y0: number, x1: number, y1: number, far: number, which: number, strength: (x: number, y: number) => number) => {
    const [i0, i1] = [Math.max(0, Math.ceil(grid(Math.min(x0, x1) - far))), Math.min(side - 1, Math.floor(grid(Math.max(x0, x1) + far)))];
    const [j0, j1] = [Math.max(0, Math.ceil(grid(Math.min(y0, y1) - far))), Math.min(side - 1, Math.floor(grid(Math.max(y0, y1) + far)))];
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const k = (j * side + i) * 4 + which;
        const v = strength(from + i * step, from + j * step) * 255;
        if (v > pixels[k]) pixels[k] = v;
      }
  };
  for (const p of fort.parts) {
    const [hx, hy] = FEET[p.kind] ?? [1, 0];
    const [c, s] = [Math.cos((p.turn * Math.PI) / 180), Math.sin((p.turn * Math.PI) / 180)];
    const reach = Math.hypot(hx, hy) * p.size;
    spread(p.x - reach, p.y - reach, p.x + reach, p.y + reach, WEAR_FAR, 0, (x, y) => {
      const [dx, dy] = [x - p.x, y - p.y];
      const far = hy ? Math.hypot(Math.max(0, Math.abs(dx * c + dy * s) - hx * p.size), Math.max(0, Math.abs(dy * c - dx * s) - hy * p.size * p.wide)) : Math.max(0, Math.hypot(dx, dy) - hx * p.size);
      return 1 - far / WEAR_FAR;
    });
  }
  const line = (points: readonly Pt[], far: number, which: number, strength: (d: number) => number) => {
    for (let i = 1; i < points.length; i++) {
      const [[ax, ay], [bx, by]] = [points[i - 1], points[i]];
      const [ux, uy] = [bx - ax, by - ay];
      const long = ux * ux + uy * uy || 1;
      spread(ax, ay, bx, by, far, which, (x, y) => {
        const t = clamp(((x - ax) * ux + (y - ay) * uy) / long);
        return strength(Math.hypot(x - ax - ux * t, y - ay - uy * t));
      });
    }
  };
  for (const road of [fort.way, ...fort.roads]) line(road, WEAR_FAR, 1, (d) => 1 - d / WEAR_FAR);
  // two wheels, and a round of the guards that is deeper than a single drive
  fort.ruts.forEach((rut, i) => line(rut, 0.75, 3, (d) => smooth(0.2, 0.06, Math.abs(d - 0.42)) * (0.4 + 0.5 * ((i * 0.618) % 1))));
  for (const round of fort.rounds) line([...round, round[0]], 0.75, 3, (d) => smooth(0.24, 0.08, Math.abs(d - 0.42)) * 0.85);

  // inside the walls
  const ring = fort.walls[0];
  for (let j = 0; j < side; j++) {
    const y = from + j * step;
    const cuts: number[] = [];
    // a base by the sea is open on one side: the line closes itself there
    for (let i = 0; i < ring.length; i++) {
      const [a, b] = [ring[i], ring[(i + 1) % ring.length]];
      if (a[1] > y !== b[1] > y) cuts.push(((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]);
    }
    cuts.sort((a, b) => a - b);
    for (let c = 0; c + 1 < cuts.length; c += 2) for (let i = Math.max(0, Math.ceil(grid(cuts[c]))); i <= Math.min(side - 1, Math.floor(grid(cuts[c + 1]))); i++) pixels[(j * side + i) * 4 + 2] = 255;
  }
  return { side, pixels };
}
