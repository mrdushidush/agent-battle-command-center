/** What the fortress' own scenery becomes on the graphics card: one list per model. Only scenery: none of it says anything about a task. */
import { MODELS, type ModelName } from './models';
import { type Theatre, UNIT } from './theatre';

/** 8 numbers per thing: place (3), size, turn (cos, sin), chance, how far it leans */
export const THING_STRIDE = 8;
export type Scatter = Partial<Record<ModelName, Float32Array>>;

/** What stands straight because people put it up */
const UPRIGHT = new Set(['container', 'pipes', 'hesco', 'sandbags', 'tent', 'truck', 'truck2', 'crates', 'tarps', 'rubble', 'rock1', 'rock2', 'rock3', 'slab', 'ruin1', 'ruin2']);

export function buildScatter({ fort }: Theatre): Scatter {
  let seed = 77;
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const out = new Map<ModelName, number[]>();
  for (const { kind, x, y, turn, size, sink } of fort.things) {
    if (!(kind in MODELS)) throw new Error(`No model for ${kind}`);
    const model = kind as ModelName;
    const list = out.get(model) ?? [];
    if (!out.has(model)) out.set(model, list);
    const a = (turn * Math.PI) / 180;
    list.push(x * UNIT, y * UNIT, (fort.height(x, y) - sink) * UNIT, size * UNIT, Math.cos(a), Math.sin(a), chance(), UPRIGHT.has(kind) ? 0 : (chance() - 0.5) * 0.12);
  }
  return Object.fromEntries([...out].map(([name, list]) => [name, new Float32Array(list)]));
}
