/** Which model everybody and everything has. The models themselves come from Blender, see models.ts */
import type { SquadKind } from './board';
import { type Model, MODELS, type ModelName } from './models';
import { MAX_LEVEL, clamp } from './mountain';

export interface Crew {
  model: ModelName;
  /** How many of them, and how large against the coder's tank */
  count: number;
  size: number;
  /** How high they fly, in the land's measure */
  air: number;
  /** The moving part: a gun that looks at the enemy, or a rotor */
  part: 'aim' | 'rotor';
  /** Where the shots leave it: how far in front, how high */
  muzzle: [number, number];
}

export const CREWS: Record<SquadKind, Crew> = {
  scout: { model: 'scout', count: 4, size: 0.92, air: 0, part: 'aim', muzzle: [0.8, 0.6] },
  coder: { model: 'tank', count: 5, size: 1, air: 0, part: 'aim', muzzle: [1.68, 0.55] },
  qa: { model: 'rockets', count: 4, size: 1, air: 0, part: 'aim', muzzle: [0.3, 1.1] },
  cto: { model: 'heli', count: 3, size: 1.15, air: 0.045, part: 'rotor', muzzle: [0.5, 0.2] },
};

const level = (n: number) => clamp(Math.round(n), 1, MAX_LEVEL);
export const baseModel = (n: number): Model => MODELS[`base${level(n)}` as ModelName];
/** This base has guns that turn to whoever attacks it; on the others a radar goes round */
export const hasGuns = (n: number) => level(n) === 2;
/** Height of a level's base, in units of its size */
export const fortHeight = (n: number) => baseModel(n).height;
