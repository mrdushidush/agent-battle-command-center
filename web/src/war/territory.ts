/**
 * Whose ground it is, as a small picture of the land: every base colours what
 * lies around it, and where two meet the colours run into each other. The
 * shaders look it up, so a border is as soft on a large screen as on a small one.
 */
import { DEPTH, LAND_EDGE, PLACE_COUNT, spots } from './mountain';

export const FIELD_WIDTH = 192;
export const FIELD_HEIGHT = 98;
/** How many bases one point of the picture listens to */
const NEAR = 4;
/** How far two colours reach into each other */
const SOFT = 0.03;

const fall = (from: number, to: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - from) / (to - from)));
  return 1 - t * t * (3 - 2 * t);
};

export class Territory {
  /** For each point: taken, lost, hit, built up */
  readonly pixels = new Float32Array(FIELD_WIDTH * FIELD_HEIGHT * 4);
  private readonly who = new Uint8Array(FIELD_WIDTH * FIELD_HEIGHT * NEAR);
  private readonly share = new Float32Array(FIELD_WIDTH * FIELD_HEIGHT * NEAR);
  private readonly reach = new Float32Array(FIELD_WIDTH * FIELD_HEIGHT * 3);
  private readonly before = new Float32Array(PLACE_COUNT * 4).fill(-1);

  constructor() {
    for (let at = 0; at < FIELD_WIDTH * FIELD_HEIGHT; at++) {
      const x = (((at % FIELD_WIDTH) + 0.5) / FIELD_WIDTH) * 2 * LAND_EDGE - LAND_EDGE;
      const y = ((Math.floor(at / FIELD_WIDTH) + 0.5) / FIELD_HEIGHT) * 2 * DEPTH * LAND_EDGE - DEPTH * LAND_EDGE;
      const near = spots
        .map((s, i) => [i, Math.hypot(x - s.x, y - s.y)] as const)
        .sort((a, b) => a[1] - b[1])
        .slice(0, NEAR);
      const d = near[0][1];
      // measured from the nearest one, so that the numbers stay large enough far away from all of them
      const weights = near.map(([, e]) => Math.exp((d * d - e * e) / (2 * SOFT * SOFT)));
      const all = weights.reduce((a, b) => a + b, 0);
      near.forEach(([i], k) => {
        this.who[at * NEAR + k] = i;
        this.share[at * NEAR + k] = weights[k] / all;
      });
      this.reach.set([fall(0.045, 0.2, d), fall(0.02, 0.13, d), fall(0.03, 0.14, d)], at * 3);
    }
  }

  /** Four numbers per base: taken, lost, hit, built up. False when nothing is new. */
  paint(state: Float32Array): boolean {
    if (state.every((v, i) => Math.abs(v - this.before[i]) < 0.002)) return false;
    this.before.set(state);
    const { pixels, who, share, reach } = this;
    for (let at = 0; at < pixels.length / 4; at++) {
      let [taken, lost, hit, up] = [0, 0, 0, 0];
      for (let k = at * NEAR; k < (at + 1) * NEAR; k++) {
        const s = who[k] * 4;
        taken += share[k] * state[s];
        lost += share[k] * state[s + 1];
        hit += share[k] * state[s + 2];
        up += share[k] * state[s + 3];
      }
      pixels[at * 4] = taken * reach[at * 3];
      pixels[at * 4 + 1] = lost * reach[at * 3];
      pixels[at * 4 + 2] = hit * reach[at * 3 + 1];
      pixels[at * 4 + 3] = up * reach[at * 3 + 2];
    }
    return true;
  }
}
