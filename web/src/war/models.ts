// Written by the script that packs the models. Don't change it by hand.
/** One machine or base: its corners in room/models.bin, the size of its numbers, its outline, and the line its moving part turns around */
export interface Model { first: number; count: number; scale: number; reach: number; height: number; pivot: [number, number] }

export const CORNER_BYTES = 24;
export const MODELS = {
  tank: { first: 0, count: 17250, scale: 1.68099, reach: 1.681, height: 1.02, pivot: [0.0, 0.0] },
  scout: { first: 17250, count: 9324, scale: 0.9781, reach: 0.985, height: 0.946, pivot: [0.04, 0.0] },
  rockets: { first: 26574, count: 16272, scale: 1.16164, reach: 1.086, height: 1.162, pivot: [-0.28, 0.0] },
  heli: { first: 42846, count: 6486, scale: 1.14211, reach: 1.143, height: 0.744, pivot: [0.0, 0.0] },
  ship: { first: 49332, count: 4428, scale: 1.60018, reach: 1.608, height: 0.916, pivot: [0.08, 0.0] },
  base1: { first: 53760, count: 18330, scale: 1.41514, reach: 1.213, height: 1.415, pivot: [0.0, 0.0] },
  base2: { first: 72090, count: 4818, scale: 1.21645, reach: 1.234, height: 0.82, pivot: [0.0, 0.0] },
  base3: { first: 76908, count: 20088, scale: 1.6966, reach: 1.245, height: 1.696, pivot: [0.02, 0.18] },
  base4: { first: 96996, count: 11982, scale: 1.11011, reach: 1.167, height: 1.1, pivot: [0.02, 0.1] },
  base5: { first: 108978, count: 14664, scale: 1.27816, reach: 1.278, height: 1.223, pivot: [0.0, 0.0] },
  base6: { first: 123642, count: 21792, scale: 1.48715, reach: 1.242, height: 1.487, pivot: [0.0, 0.0] },
  base7: { first: 145434, count: 19992, scale: 1.24012, reach: 1.317, height: 1.118, pivot: [0.78, -0.52] },
  base8: { first: 165426, count: 23736, scale: 1.84818, reach: 1.268, height: 1.848, pivot: [0.6, -0.53] },
  base9: { first: 189162, count: 19776, scale: 2.08621, reach: 1.316, height: 2.086, pivot: [0.0, 0.0] },
  base10: { first: 208938, count: 29004, scale: 3.17532, reach: 1.262, height: 3.175, pivot: [0.0, 0.0] },
} satisfies Record<string, Model>;
export type ModelName = keyof typeof MODELS;
