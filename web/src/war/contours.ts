import { LAND_STRIDE, type LandMesh } from './land';
import { UNIT } from './theatre';

/** Lines of equal height, seen from above. Four numbers per piece: x, y, x, y */
export interface Contours {
  minor: Float32Array;
  /** Every fourth line */
  major: Float32Array;
}

/** From one line to the next */
const STEP = 0.8 * UNIT;
/** The small map ends here */
export const MAP_EDGE = 0.64;

export function buildContours({ vertices, indices }: LandMesh): Contours {
  const out: [number[], number[]] = [[], []];
  const height = (i: number) => vertices[i * LAND_STRIDE + 2] / STEP;
  for (let t = 0; t < indices.length; t += 3) {
    const corners = [indices[t], indices[t + 1], indices[t + 2]];
    const first = corners[0] * LAND_STRIDE;
    if (Math.abs(vertices[first]) > MAP_EDGE || Math.abs(vertices[first + 1]) > MAP_EDGE) continue;
    const heights = corners.map(height);
    const low = Math.ceil(Math.min(...heights));
    const high = Math.floor(Math.max(...heights));
    for (let level = low; level <= high; level++) {
      const ends: number[] = [];
      for (let e = 0; e < 3; e++) {
        const a = corners[e];
        const b = corners[(e + 1) % 3];
        const ha = heights[e];
        const hb = heights[(e + 1) % 3];
        if (ha < level === hb < level) continue;
        const k = (level - ha) / (hb - ha);
        ends.push(
          vertices[a * LAND_STRIDE] + (vertices[b * LAND_STRIDE] - vertices[a * LAND_STRIDE]) * k,
          vertices[a * LAND_STRIDE + 1] + (vertices[b * LAND_STRIDE + 1] - vertices[a * LAND_STRIDE + 1]) * k,
        );
      }
      if (ends.length === 4) out[level % 4 ? 0 : 1].push(...ends);
    }
  }
  return { minor: new Float32Array(out[0]), major: new Float32Array(out[1]) };
}
