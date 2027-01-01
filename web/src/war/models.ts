// Written by the script that packs the models. Don't change it by hand.
/** One machine, base or thing: its corners in room/models.bin, the size of its numbers, its outline, the line its moving part turns around, and the picture with its surface */
export interface Model { first: number; count: number; scale: number; reach: number; height: number; pivot: [number, number]; layer: number }

export const CORNER_BYTES = 24;
/** How many pictures of surfaces there are: room/skin-NN-c.avif (colour) and -n.avif (normal) */
export const SKINS = 13;
export const SKIN_SIZE = 2048;
/** The materials, in the order of their numbers in the corners; + 16 for the moving part */
export const MATERIALS = ['hull', 'dark', 'glow', 'window', 'team', 'metal', 'stone', 'roof', 'earth', 'wood', 'rust', 'plant'] as const;
export const MODELS = {
  tank: { first: 0, count: 34800, scale: 1.68373, reach: 1.684, height: 1.022, pivot: [0.0, 0.0], layer: 10 },
  scout: { first: 34800, count: 18960, scale: 0.99913, reach: 1.022, height: 0.946, pivot: [0.04, 0.0], layer: 10 },
  rockets: { first: 53760, count: 30384, scale: 1.16164, reach: 1.107, height: 1.162, pivot: [-0.28, 0.0], layer: 10 },
  heli: { first: 84144, count: 13944, scale: 1.12911, reach: 1.13, height: 0.856, pivot: [0.0, 0.0], layer: 10 },
  ship: { first: 98088, count: 9396, scale: 2.05162, reach: 2.062, height: 0.972, pivot: [0.08, 0.0], layer: 11 },
  base1: { first: 107484, count: 39846, scale: 1.44614, reach: 1.213, height: 1.446, pivot: [-0.08, 0.1], layer: 0 },
  base2: { first: 147330, count: 25770, scale: 1.21645, reach: 1.234, height: 0.836, pivot: [0.0, 0.0], layer: 1 },
  base3: { first: 173100, count: 39294, scale: 1.6966, reach: 1.315, height: 1.696, pivot: [0.02, 0.18], layer: 2 },
  base4: { first: 212394, count: 37602, scale: 1.17012, reach: 1.175, height: 1.104, pivot: [0.02, 0.1], layer: 3 },
  base5: { first: 249996, count: 34872, scale: 1.27816, reach: 1.278, height: 1.223, pivot: [0.0, 0.0], layer: 4 },
  base6: { first: 284868, count: 49392, scale: 1.48715, reach: 1.304, height: 1.487, pivot: [0.0, 0.0], layer: 5 },
  base7: { first: 334260, count: 43032, scale: 1.24012, reach: 1.317, height: 1.146, pivot: [0.78, -0.52], layer: 6 },
  base8: { first: 377292, count: 52056, scale: 1.85219, reach: 1.312, height: 1.852, pivot: [0.6, -0.53], layer: 7 },
  base9: { first: 429348, count: 74922, scale: 2.08821, reach: 1.327, height: 2.088, pivot: [-0.1, -0.1], layer: 8 },
  base10: { first: 504270, count: 84348, scale: 3.17532, reach: 1.332, height: 3.175, pivot: [0.0, 0.0], layer: 9 },
  rock1: { first: 588618, count: 528, scale: 0.59274, reach: 0.632, height: 0.526, pivot: [0.0, 0.0], layer: 11 },
  rock2: { first: 589146, count: 504, scale: 0.69563, reach: 0.75, height: 0.315, pivot: [0.0, 0.0], layer: 11 },
  rock3: { first: 589650, count: 594, scale: 0.87139, reach: 0.516, height: 0.871, pivot: [0.0, 0.0], layer: 11 },
  slab: { first: 590244, count: 648, scale: 0.87543, reach: 0.91, height: 0.32, pivot: [0.0, 0.0], layer: 11 },
  deadtree: { first: 590892, count: 2142, scale: 1.3084, reach: 0.481, height: 1.308, pivot: [0.0, 0.0], layer: 11 },
  bush: { first: 593034, count: 3324, scale: 0.33064, reach: 0.341, height: 0.331, pivot: [0.0, 0.0], layer: 11 },
  grass: { first: 596358, count: 546, scale: 0.23146, reach: 0.254, height: 0.193, pivot: [0.0, 0.0], layer: 11 },
  hedgehog: { first: 596904, count: 528, scale: 0.36117, reach: 0.339, height: 0.361, pivot: [0.0, 0.0], layer: 11 },
  barrier: { first: 597432, count: 918, scale: 0.56107, reach: 0.699, height: 0.36, pivot: [0.0, 0.0], layer: 11 },
  barrels: { first: 598350, count: 3612, scale: 0.32792, reach: 0.351, height: 0.297, pivot: [0.0, 0.0], layer: 11 },
  crates: { first: 601962, count: 1140, scale: 0.37254, reach: 0.432, height: 0.277, pivot: [0.0, 0.0], layer: 11 },
  pole: { first: 603102, count: 2562, scale: 1.70017, reach: 0.311, height: 1.7, pivot: [0.0, 0.0], layer: 11 },
  lamp: { first: 605664, count: 1212, scale: 1.35013, reach: 0.383, height: 1.35, pivot: [0.0, 0.0], layer: 12 },
  wreck1: { first: 606876, count: 5910, scale: 1.44446, reach: 1.978, height: 0.491, pivot: [0.0, 0.0], layer: 12 },
  wreck2: { first: 612786, count: 4002, scale: 0.82008, reach: 0.88, height: 0.702, pivot: [0.0, 0.0], layer: 12 },
  ruin1: { first: 616788, count: 3114, scale: 1.10011, reach: 0.817, height: 1.1, pivot: [0.0, 0.0], layer: 12 },
  ruin2: { first: 619902, count: 1968, scale: 0.57151, reach: 0.592, height: 0.565, pivot: [0.0, 0.0], layer: 12 },
  container: { first: 621870, count: 2634, scale: 0.90509, reach: 0.93, height: 0.612, pivot: [0.0, 0.0], layer: 12 },
  crystal1: { first: 624504, count: 1152, scale: 0.50389, reach: 0.272, height: 0.504, pivot: [0.0, 0.0], layer: 12 },
  crystal2: { first: 625656, count: 2004, scale: 1.07361, reach: 0.456, height: 1.073, pivot: [0.0, 0.0], layer: 12 },
  crystal3: { first: 627660, count: 2376, scale: 0.58006, reach: 0.68, height: 0.295, pivot: [0.0, 0.0], layer: 12 },
  pine1: { first: 630036, count: 8160, scale: 1.0401, reach: 0.402, height: 1.04, pivot: [0.0, 0.0], layer: 12 },
  pine2: { first: 638196, count: 5310, scale: 1.04013, reach: 0.322, height: 1.04, pivot: [0.0, 0.0], layer: 12 },
  pine3: { first: 643506, count: 5766, scale: 1.0401, reach: 0.445, height: 1.04, pivot: [0.0, 0.0], layer: 12 },
  far1: { first: 649272, count: 1356, scale: 1.0401, reach: 0.39, height: 1.04, pivot: [0.0, 0.0], layer: 12 },
} satisfies Record<string, Model>;
export type ModelName = keyof typeof MODELS;
