/** Which model everybody and everything has. The models themselves come from Blender, see models.ts */
import type { SquadKind } from './board';
import { type Model, MODELS, type ModelName } from './models';
import { MAX_LEVEL, clamp } from './land';

export interface Crew {
  model: ModelName;
  /** How many of them, and how large against the coder's tank */
  count: number;
  size: number;
  /** How high they fly, in the land's measure */
  air: number;
  /** The moving part: a gun that looks at the enemy, or a rotor */
  part: 'aim' | 'rotor';
  /** Where the shots leave it: how far in front, how high, and how far to the sides */
  muzzle: [number, number, number];
  arms: Arms;
  /** How far a shot pushes it back, in the land's measure */
  recoil: number;
}

/** What flies: a tank's shell, a round of a small cannon, a rocket. The numbers are for the shaders. */
export const SHOT = { shell: 0, round: 1, rocket: 2 } as const;
export type Shot = (typeof SHOT)[keyof typeof SHOT];
export interface Arms {
  shot: Shot;
  /** How many leave one after the other, and the seconds between them */
  burst: number;
  gap: number;
  /** All guns fire together, one after the other; otherwise a burst comes from one gun */
  salvo: boolean;
  /** Seconds until the next ones: while much is written, and while there is nothing to fire about */
  rest: [number, number];
  /** Shortest and longest flight in seconds over a tenth of the land, and how high the bow is */
  flight: [number, number];
  bow: [number, number];
  /** How steeply they come down on the shield, lowest and highest, in radians. Null: they fly where the gun points. */
  steep: [number, number] | null;
}
const ROCKETS: Arms = { shot: SHOT.rocket, burst: 8, gap: 0.11, salvo: true, rest: [1.5, 1.7], flight: [0.95, 1.2], bow: [0.05, 0.075], steep: [0.45, 1.05] };

export const CREWS: Record<SquadKind, Crew> = {
  scout: { model: 'scout', count: 4, size: 0.92, air: 0, part: 'aim', muzzle: [0.8, 0.6, 0.06], arms: { shot: SHOT.round, burst: 5, gap: 0.075, salvo: false, rest: [0.3, 0.8], flight: [0.28, 0.33], bow: [0.002, 0.005], steep: null }, recoil: 0.0005 },
  coder: { model: 'tank', count: 5, size: 1, air: 0, part: 'aim', muzzle: [1.68, 0.55, 0], arms: { shot: SHOT.shell, burst: 1, gap: 0, salvo: false, rest: [0.2, 1.1], flight: [0.42, 0.5], bow: [0.003, 0.007], steep: null }, recoil: 0.0026 },
  qa: { model: 'rockets', count: 4, size: 1, air: 0, part: 'aim', muzzle: [0.3, 1.1, 0.25], arms: ROCKETS, recoil: 0.001 },
  cto: { model: 'heli', count: 3, size: 1.15, air: 0.045, part: 'rotor', muzzle: [0.5, 0.2, 0.35], arms: { ...ROCKETS, burst: 2, gap: 0.25, bow: [0.005, 0.02] }, recoil: 0.0005 },
};

const level = (n: number) => clamp(Math.round(n), 1, MAX_LEVEL);
export const baseModel = (n: number): Model => MODELS[`base${level(n)}` as ModelName];
/** This base has guns that turn to whoever attacks it; on the others a radar goes round */
export const hasGuns = (n: number) => level(n) === 2;
/** Height of a level's base, in units of its size */
export const fortHeight = (n: number) => baseModel(n).height;
