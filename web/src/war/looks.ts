/** How each kind of land looks: its light, its air, the colours of its ground, and what comes down from its sky */
import type { Ground } from './fort';
import type { Vec3 } from './land';

/** The mean colour of each ground picture, in the order of GROUNDS in surface.ts: soil, grass, rock, road, concrete, ash */
const MEANS: readonly Vec3[] = [[0.186, 0.15, 0.105], [0.11, 0.106, 0.048], [0.18, 0.162, 0.131], [0.062, 0.061, 0.055], [0.255, 0.244, 0.215], [0.074, 0.062, 0.052]];
type Pair = readonly [Vec3, Vec3];

export interface Look {
  /** How high the sun stands, as the sine, and its light */
  high: number;
  sun: Vec3;
  /** The soft light from above, and what the ground gives back */
  sky: Vec3;
  bounce: Vec3;
  /** The air at the horizon, the sky straight above, and how far one can see */
  haze: Vec3;
  top: Vec3;
  sight: number;
  /** How much the clouds take away */
  clouds: number;
  /** Two colours for each kind of ground, as factors on its picture */
  grounds: Pair[];
  /** How much of the land is grass, ash and snow */
  grass: number;
  ash: number;
  snow: number;
  /** 0: no water, 1: water, 2: lava. And its colour where it is deep */
  liquid: 0 | 1 | 2;
  deep: Vec3;
  /** On buildings, and on stones */
  walls: Vec3;
  stones: Vec3;
  /** In the air: colour, how many, how fast they sink (or rise), how large */
  air: { colour: Vec3; count: number; sinks: number; size: number };
}

const look = (of: Omit<Look, 'grounds'> & { soil: Pair; green?: Pair; rock: Pair; road: Pair; yard?: Pair; burnt?: Pair }): Look => {
  const { soil, green, rock, road, yard, burnt, ...rest } = of;
  const colours: Pair[] = [soil, green ?? [[0.1, 0.1, 0.045], [0.17, 0.155, 0.07]], rock, road, yard ?? [[0.17, 0.165, 0.15], [0.27, 0.26, 0.235]], burnt ?? [[0.05, 0.044, 0.04], [0.085, 0.074, 0.066]]];
  const over = (c: Vec3, i: number) => c.map((v, k) => v / MEANS[i][k]) as Vec3;
  return { ...rest, grounds: colours.map(([a, b], i) => [over(a, i), over(b, i)]) };
};
const times = (k: number, c: Vec3): Vec3 => [c[0] * k, c[1] * k, c[2] * k];

export const LOOKS: Record<Ground, Look> = {
  desert: look({
    high: 0.52, sun: times(4.7, [1, 0.87, 0.66]), sky: [0.25, 0.29, 0.37], bounce: [0.2, 0.15, 0.1], haze: [0.7, 0.57, 0.41], top: [0.13, 0.3, 0.62], sight: 1.5, clouds: 0.1,
    soil: [[0.3, 0.2, 0.108], [0.43, 0.305, 0.178]], rock: [[0.24, 0.16, 0.1], [0.37, 0.26, 0.17]], road: [[0.2, 0.142, 0.09], [0.27, 0.195, 0.125]], yard: [[0.21, 0.18, 0.14], [0.31, 0.27, 0.21]],
    grass: 0.07, ash: 0, snow: 0, liquid: 0, deep: [0, 0, 0], walls: [1.06, 0.98, 0.86], stones: [1.5, 1.12, 0.76], air: { colour: [0.9, 0.72, 0.48], count: 150, sinks: -0.02, size: 0.8 },
  }),
  steppe: look({
    high: 0.54, sun: times(4.8, [1, 0.89, 0.7]), sky: [0.23, 0.28, 0.37], bounce: [0.12, 0.11, 0.07], haze: [0.56, 0.56, 0.5], top: [0.11, 0.28, 0.62], sight: 1.7, clouds: 0.3,
    soil: [[0.16, 0.125, 0.078], [0.25, 0.2, 0.128]], green: [[0.105, 0.112, 0.04], [0.215, 0.187, 0.075]], rock: [[0.15, 0.13, 0.1], [0.25, 0.22, 0.175]], road: [[0.13, 0.105, 0.074], [0.19, 0.155, 0.11]],
    grass: 0.78, ash: 0, snow: 0, liquid: 1, deep: [0.01, 0.04, 0.045], walls: [1, 0.98, 0.9], stones: [1, 0.94, 0.8], air: { colour: [0.9, 0.84, 0.6], count: 110, sinks: -0.015, size: 0.7 },
  }),
  forest: look({
    high: 0.5, sun: times(4.7, [1, 0.9, 0.72]), sky: [0.2, 0.26, 0.32], bounce: [0.07, 0.085, 0.045], haze: [0.47, 0.54, 0.54], top: [0.11, 0.25, 0.5], sight: 1.35, clouds: 0.42,
    soil: [[0.1, 0.078, 0.052], [0.155, 0.122, 0.082]], green: [[0.045, 0.07, 0.023], [0.1, 0.118, 0.042]], rock: [[0.11, 0.105, 0.09], [0.19, 0.18, 0.155]], road: [[0.11, 0.09, 0.064], [0.165, 0.136, 0.098]],
    grass: 0.95, ash: 0, snow: 0, liquid: 1, deep: [0.006, 0.034, 0.034], walls: [0.94, 0.96, 0.9], stones: [0.9, 0.9, 0.82], air: { colour: [0.95, 0.92, 0.7], count: 90, sinks: 0.008, size: 0.7 },
  }),
  snow: look({
    high: 0.42, sun: times(3.5, [1, 0.91, 0.8]), sky: [0.25, 0.31, 0.43], bounce: [0.2, 0.22, 0.26], haze: [0.62, 0.68, 0.76], top: [0.13, 0.28, 0.58], sight: 1.15, clouds: 0.34,
    soil: [[0.14, 0.12, 0.1], [0.22, 0.195, 0.165]], rock: [[0.1, 0.104, 0.115], [0.18, 0.185, 0.2]], road: [[0.15, 0.135, 0.118], [0.24, 0.222, 0.205]], yard: [[0.16, 0.162, 0.168], [0.27, 0.275, 0.285]],
    grass: 0, ash: 0, snow: 1, liquid: 1, deep: [0.018, 0.05, 0.07], walls: [0.95, 0.97, 1.02], stones: [0.8, 0.84, 0.92], air: { colour: [0.95, 0.98, 1], count: 900, sinks: 0.09, size: 1.5 },
  }),
  canyon: look({
    high: 0.47, sun: times(4.9, [1, 0.83, 0.6]), sky: [0.22, 0.25, 0.35], bounce: [0.2, 0.11, 0.07], haze: [0.62, 0.45, 0.34], top: [0.13, 0.27, 0.56], sight: 1.4, clouds: 0.14,
    soil: [[0.27, 0.12, 0.064], [0.39, 0.2, 0.113]], rock: [[0.25, 0.098, 0.05], [0.4, 0.185, 0.1]], road: [[0.19, 0.1, 0.06], [0.27, 0.155, 0.096]], yard: [[0.2, 0.155, 0.125], [0.3, 0.24, 0.195]],
    grass: 0.06, ash: 0, snow: 0, liquid: 0, deep: [0, 0, 0], walls: [1.04, 0.94, 0.84], stones: [1.42, 0.68, 0.43], air: { colour: [0.9, 0.6, 0.4], count: 130, sinks: -0.02, size: 0.8 },
  }),
  coast: look({
    high: 0.55, sun: times(4.8, [1, 0.91, 0.74]), sky: [0.23, 0.3, 0.4], bounce: [0.12, 0.115, 0.08], haze: [0.56, 0.65, 0.7], top: [0.09, 0.28, 0.63], sight: 1.6, clouds: 0.34,
    soil: [[0.25, 0.205, 0.135], [0.37, 0.31, 0.21]], green: [[0.09, 0.107, 0.04], [0.19, 0.18, 0.08]], rock: [[0.17, 0.155, 0.125], [0.28, 0.26, 0.215]], road: [[0.15, 0.125, 0.09], [0.22, 0.185, 0.135]],
    grass: 0.66, ash: 0, snow: 0, liquid: 1, deep: [0.004, 0.045, 0.062], walls: [0.97, 0.98, 0.95], stones: [1, 0.96, 0.86], air: { colour: [0.9, 0.95, 1], count: 90, sinks: 0.005, size: 0.6 },
  }),
  volcano: look({
    high: 0.46, sun: times(4.1, [1, 0.74, 0.54]), sky: [0.21, 0.18, 0.2], bounce: [0.12, 0.06, 0.04], haze: [0.36, 0.235, 0.2], top: [0.12, 0.1, 0.13], sight: 1.15, clouds: 0.4,
    soil: [[0.082, 0.07, 0.065], [0.15, 0.13, 0.118]], rock: [[0.07, 0.06, 0.057], [0.14, 0.122, 0.114]], road: [[0.1, 0.085, 0.076], [0.16, 0.14, 0.125]], yard: [[0.15, 0.135, 0.125], [0.23, 0.21, 0.195]], burnt: [[0.05, 0.043, 0.041], [0.1, 0.087, 0.08]],
    grass: 0, ash: 0.6, snow: 0, liquid: 2, deep: [1, 0.25, 0.03], walls: [0.95, 0.88, 0.83], stones: [0.5, 0.44, 0.42], air: { colour: [1, 0.5, 0.25], count: 420, sinks: 0.035, size: 1 },
  }),
  city: look({
    high: 0.48, sun: times(4.2, [1, 0.88, 0.72]), sky: [0.23, 0.26, 0.31], bounce: [0.1, 0.095, 0.085], haze: [0.5, 0.49, 0.47], top: [0.2, 0.27, 0.37], sight: 1.2, clouds: 0.36,
    soil: [[0.13, 0.118, 0.098], [0.215, 0.195, 0.165]], green: [[0.085, 0.09, 0.042], [0.15, 0.14, 0.07]], rock: [[0.12, 0.115, 0.108], [0.2, 0.192, 0.18]], road: [[0.075, 0.072, 0.066], [0.115, 0.11, 0.1]],
    grass: 0.34, ash: 0.22, snow: 0, liquid: 0, deep: [0, 0, 0], walls: [0.93, 0.91, 0.89], stones: [0.95, 0.92, 0.88], air: { colour: [0.8, 0.76, 0.7], count: 170, sinks: 0.012, size: 0.8 },
  }),
};

/** Towards the sun, and the two sides of the picture that it sees. It stands a little to the side of whoever attacks from `from` (degrees), so that walls have a light and a dark side */
export function sunOver({ high }: Look, from: number): { key: Vec3; right: Vec3; up: Vec3 } {
  const a = ((-148 + 0.4 * (from + 90)) * Math.PI) / 180;
  const flat = Math.sqrt(1 - high * high);
  const key: Vec3 = [Math.cos(a) * flat, Math.sin(a) * flat, high];
  const right: Vec3 = [-Math.sin(a), Math.cos(a), 0];
  return { key, right, up: [-high * right[1], high * right[0], key[0] * right[1] - key[1] * right[0]] };
}
