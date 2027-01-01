/**
 * What grows and lies on the land: woods, rocks, grass, crystals, poles along the
 * road, a few ruins. Only scenery: none of it says anything about a task, so it is the
 * same in every battle. Wrecks and ruins are old and stand far from every base, so that
 * nobody takes them for a loss. Geometry only, no WebGL.
 */
import { DEPTH, LAND_EDGE, LAND_STRIDE, type LandMesh, PLACE_COUNT, ROAD_LENGTH, clamp, fortSize, heightAt, riverY, road, spots } from './land';
import type { ModelName } from './models';

/** 8 numbers per thing: place (3), size, turn (cos, sin), chance, how far it leans */
export const THING_STRIDE = 8;
export type Scatter = Partial<Record<ModelName, Float32Array>>;

/** Half the length of a tank: the measure of all models that are no base */
const UNIT = 0.0165;

/** The height of the finished land, with its road and its level places, at any point */
export function surveyor({ vertices, columns, rows }: LandMesh) {
  const wide = columns + 1;
  return (x: number, y: number) => {
    const b = clamp((y / (DEPTH * LAND_EDGE) + 1) * 0.5 * rows, 0, rows - 1e-3);
    const j = Math.floor(b);
    const at = (row: number) => {
      const first = row * wide * LAND_STRIDE;
      const half = -vertices[first];
      const a = clamp((x / half + 1) * 0.5 * columns, 0, columns - 1e-3);
      const i = Math.floor(a);
      const k = first + i * LAND_STRIDE + 2;
      return vertices[k] + (vertices[k + LAND_STRIDE] - vertices[k]) * (a - i);
    };
    return at(j) + (at(j + 1) - at(j)) * (b - j);
  };
}

export function buildScatter(land: LandMesh, woods: Float32Array): Scatter {
  let seed = 77;
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const ground = surveyor(land);
  const out = new Map<ModelName, number[]>();
  const put = (model: ModelName, x: number, y: number, size: number, turn = chance() * 6.2832, lean = 0) => {
    const list = out.get(model) ?? [];
    if (!out.has(model)) out.set(model, list);
    list.push(x, y, ground(x, y), size, Math.cos(turn), Math.sin(turn), chance(), lean);
  };

  // the road in small steps, in cells, so that asking is quick
  const cell = 0.04;
  const way = new Map<number, [number, number][]>();
  const key = (x: number, y: number) => Math.floor(x / cell + 64) * 256 + Math.floor(y / cell + 64);
  for (let s = 0; s <= ROAD_LENGTH; s += 0.006) {
    const [x, y] = road(s);
    const k = key(x, y);
    const list = way.get(k);
    if (list) list.push([x, y]);
    else way.set(k, [[x, y]]);
  }
  const toRoad = (x: number, y: number) => {
    let best = 9;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const p of way.get(key(x + a * cell, y + b * cell)) ?? []) best = Math.min(best, Math.hypot(x - p[0], y - p[1]));
    return best;
  };
  /** How far outside the nearest base, in sizes of that base */
  const toBase = (x: number, y: number) => {
    let best = 99;
    for (let i = 0; i < PLACE_COUNT; i++) best = Math.min(best, Math.hypot(x - spots[i].x, y - spots[i].y) / fortSize(spots[i].level, i));
    return best;
  };
  const dry = (x: number, y: number) => heightAt(x, y) > 0.007 && Math.abs(y - riverY(x)) > 0.026;
  const free = (x: number, y: number, away = 0.014, base = 1.55) => dry(x, y) && toRoad(x, y) > away && toBase(x, y) > base;
  const anywhere = (): [number, number] => {
    for (;;) {
      const [x, y] = [(chance() * 2 - 1) * LAND_EDGE, (chance() * 2 - 1) * LAND_EDGE * DEPTH];
      if (Math.hypot(x, y / DEPTH) < LAND_EDGE * 0.98) return [x, y];
    }
  };
  /** A place for something rare, or null when there is none */
  const find = (away: number, base: number): [number, number] | null => {
    for (let i = 0; i < 400; i++) {
      const p = anywhere();
      if (free(...p, away, base)) return p;
    }
    return null;
  };

  const pines = ['pine1', 'pine1', 'pine2', 'pine3'] as const;
  for (let i = 0; i < woods.length; i += 4) {
    const [x, y, , size] = woods.subarray(i, i + 4);
    put(pines[Math.floor(chance() * 4)], x, y, size * (1.25 + 0.7 * chance()));
    // at the foot of the trees
    if (chance() < 0.25) put('bush', x + (chance() - 0.5) * 0.016, y + (chance() - 0.5) * 0.016, UNIT * (0.35 + 0.35 * chance()));
  }
  for (let i = 0; i < 9000; i++) {
    const [x, y] = anywhere();
    // grass grows in patches
    if (Math.sin(x * 31 + 2) * Math.sin(y * 43 + 1) + 0.5 * Math.sin(x * 77 + y * 59) < chance() * 0.9 - 0.25 || !free(x, y, 0.0085, 1.42)) continue;
    put('grass', x, y, UNIT * (0.55 + 0.75 * chance()));
  }
  const rocks = ['rock1', 'rock2', 'rock3'] as const;
  for (let i = 0; i < 1500; i++) {
    const [x, y] = anywhere();
    const steep = Math.hypot(ground(x + 0.006, y) - ground(x - 0.006, y), ground(x, y + 0.006) - ground(x, y - 0.006)) / 0.012;
    const bank = Math.abs(Math.abs(y - riverY(x)) - 0.032) < 0.008;
    if (!free(x, y, 0.0125, 1.5) || chance() > 0.10 + steep * 2.2 + (bank ? 0.5 : 0)) continue;
    put(rocks[Math.floor(chance() * 3)], x, y, UNIT * (0.22 + 0.75 * chance() ** 3));
  }
  for (let i = 0; i < 70; i++) {
    const p = find(0.03, 1.9);
    if (p && ground(...p) > 0.02) put('slab', ...p, UNIT * (0.7 + 0.8 * chance()));
  }
  for (let i = 0; i < 90; i++) {
    const p = find(0.02, 1.7);
    if (p) put('deadtree', ...p, UNIT * (0.55 + 0.4 * chance()), undefined, (chance() - 0.5) * 0.3);
  }
  // fields of crystals: what both sides want
  for (let f = 0; f < 11; f++) {
    const p = find(0.045, 2.1);
    if (!p) continue;
    for (let i = 0; i < 16; i++) {
      const [a, r] = [chance() * 6.2832, 0.036 * Math.sqrt(chance())];
      const [x, y] = [p[0] + Math.cos(a) * r, p[1] + Math.sin(a) * r * 0.8];
      if (!free(x, y, 0.018, 1.6)) continue;
      put(i % 5 === 0 ? 'crystal2' : i % 2 ? 'crystal1' : 'crystal3', x, y, UNIT * (0.35 + 0.55 * chance()) * (1.25 - r * 16));
    }
  }
  // poles along the road, and now and then something that was left there
  const left = ['barrels', 'crates', 'barrier', 'hedgehog', 'container', 'barrier', 'hedgehog'] as const;
  let n = 0;
  for (let s = 0.05; s < ROAD_LENGTH - 0.05; s += 0.058, n++) {
    const [a, b] = [road(s), road(s + 0.01)];
    const along = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const beside = (far: number): [number, number] => [a[0] - Math.sin(along) * far, a[1] + Math.cos(along) * far];
    const pole = beside(0.019);
    if (dry(...pole) && toBase(...pole) > 1.45) put(n % 6 === 5 ? 'lamp' : 'pole', ...pole, UNIT * 0.8, along + Math.PI / 2, (chance() - 0.5) * 0.1);
    const thing = beside(-0.0195 - 0.004 * chance());
    if (n % 3 === 1 && dry(...thing) && toBase(...thing) > 1.5) put(left[Math.floor(n / 3) % left.length], ...thing, UNIT * 0.72, along + (chance() - 0.5) * 0.8);
  }
  // an old village here and there, and wrecks that have rusted for years
  for (let v = 0; v < 5; v++) {
    const p = find(0.032, 2.3);
    if (!p) continue;
    for (let i = 0; i < 5; i++) {
      const [x, y] = [p[0] + (chance() - 0.5) * 0.07, p[1] + (chance() - 0.5) * 0.05];
      if (free(x, y, 0.022, 1.9)) put(i % 2 ? 'ruin2' : 'ruin1', x, y, UNIT * (0.85 + 0.3 * chance()));
    }
  }
  for (let i = 0; i < 9; i++) {
    const p = find(0.03, 2.4);
    if (p) put(i % 2 ? 'wreck2' : 'wreck1', ...p, UNIT * 0.8);
  }
  return Object.fromEntries([...out].map(([name, list]) => [name, new Float32Array(list)]));
}
