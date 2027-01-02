/**
 * How a squad stands and fires for what it does right now. All of it is in the measure of the
 * models, where a tank is two long: how far ahead of the place of the squad, and how far beside it.
 */
import type { Deed } from '../log/step';
import { ROOM } from './fort';
import { type Theatre, UNIT } from './theatre';

export type Place = readonly [ahead: number, side: number];

/** On the road, and in the camp: two by two, and the fifth one in the middle behind them */
export const column = (j: number): Place => [-((j >> 1) * 2.18 + (j === 4 ? 0.17 : 0)), j === 4 ? 0 : j % 2 ? 0.74 : -0.74];

/** In front of the enemy. j: which one, n: of how many */
const FORMS: readonly ((j: number, n: number) => Place)[] = [
  // in a line
  (j, n) => [-0.45 * Math.abs(j - (n - 1) / 2), (j - (n - 1) / 2) * 2.5],
  // a wedge
  (j) => [-1.45 * ((j + 1) >> 1), (j % 2 ? 1 : -1) * 1.85 * ((j + 1) >> 1)],
  // one behind the other, each a little further to the side
  (j, n) => [-1.35 * j, (j - (n - 1) / 2) * 2.1],
  // two far out on the sides, and the others on the road
  (j) => (j < 2 ? [-0.7, j ? 5.1 : -5.1] : [-(j - 2) * 1.5, j === 4 ? 0 : j % 2 ? 1.15 : -1.15]),
  // two groups with the road between them
  (j) => [-(j >> 1) * 2.3 - (j % 2) * 0.6, (j % 2 ? 1 : -1) * (2.2 + (j >> 1) * 0.5)],
];

/** How far the squad goes ahead for it: to look around it keeps back, and against the wall it goes near */
const LEAD: Record<Deed, number> = { look: -2, write: -0.3, run: -1, test: 1.2, check: 0 };

/** Where this one stands for the n-th step of a try: never twice the same way one after the other */
export function stand(deed: Deed, step: number, j: number, n: number): Place {
  const [ahead, side] = deed === 'test' ? FORMS[0](j, n) : FORMS[step % FORMS.length](j, n);
  return [ahead + LEAD[deed], side * ((step * 7) % 3 === 1 ? -1 : 1)];
}

/** Things that a machine does not drive through */
const SOLID: Record<string, number> = { container: 1, tent: 1.5, hesco: 1.9, truck: 1.5, truck2: 1.5, pipes: 1.9, ruin1: 0.8, rock1: 0.6, rock2: 0.7, rock3: 0.5, slab: 0.9, sandbags: 1.4, hedgehog: 0.3, floodlight: 0.3, pine1: 0.2, pine2: 0.2, pine3: 0.2 };

/** Whether a machine can stand there: in no building, not in the water and not on a slope */
export function isFree({ fort }: Theatre, x: number, y: number): boolean {
  const [u, v] = [x / UNIT, y / UNIT];
  const near = (p: { x: number; y: number }, room: number) => Math.abs(p.x - u) < room && Math.hypot(p.x - u, p.y - v) < room;
  if (fort.parts.some((p) => near(p, (ROOM[p.kind] ?? 1.5) * p.size + 1))) return false;
  if (fort.things.some((t) => t.kind in SOLID && near(t, SOLID[t.kind] * t.size + 0.9))) return false;
  if (fort.water !== null && fort.height(u, v) < fort.water + 0.15) return false;
  const [a, b] = [fort.height(u + 1, v) - fort.height(u - 1, v), fort.height(u, v + 1) - fort.height(u, v - 1)];
  return Math.hypot(a, b) / 2 < 0.42;
}
