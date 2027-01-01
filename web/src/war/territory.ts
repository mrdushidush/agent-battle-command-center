/**
 * Whose ground it is, as a small picture of the middle of the land: every part of the fortress
 * colours what lies around it, and where two meet the colours run into each other. The shaders
 * look it up, so a border is as soft on a large screen as on a small one.
 */
import type { Battle } from './battle';
import { CORE } from './land';
import { type Theatre, UNIT } from './theatre';

export const FIELD = 128;
/** How many parts one point of the picture listens to */
const NEAR = 4;
/** How far two colours reach into each other */
const SOFT = 1.6 * UNIT;

const fall = (from: number, to: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - from) / (to - from)));
  return 1 - t * t * (3 - 2 * t);
};

export class Territory {
  /** For each point: taken, lost, hit, and whether it belongs to a task at all */
  readonly pixels = new Float32Array(FIELD * FIELD * 4);
  private readonly who = new Uint8Array(FIELD * FIELD * NEAR);
  private readonly share = new Float32Array(FIELD * FIELD * NEAR);
  private readonly reach = new Float32Array(FIELD * FIELD);
  /** The state of each part, and as it was when the picture was painted */
  private readonly state: Float32Array;
  private readonly before: Float32Array;

  constructor({ pieces }: Theatre) {
    this.state = new Float32Array(pieces.length * 4);
    this.before = new Float32Array(pieces.length * 4).fill(-1);
    const best = new Float32Array(NEAR);
    for (let at = 0; at < FIELD * FIELD; at++) {
      const x = (((at % FIELD) + 0.5) / FIELD) * 2 * CORE - CORE;
      const y = ((Math.floor(at / FIELD) + 0.5) / FIELD) * 2 * CORE - CORE;
      best.fill(Infinity);
      pieces.forEach((p, i) => {
        const d = Math.hypot(x - p.x, y - p.y);
        for (let k = 0; k < NEAR; k++) {
          if (d >= best[k]) continue;
          best.copyWithin(k + 1, k, NEAR - 1);
          this.who.copyWithin(at * NEAR + k + 1, at * NEAR + k, at * NEAR + NEAR - 1);
          best[k] = d;
          this.who[at * NEAR + k] = i;
          break;
        }
      });
      const d = best[0];
      // measured from the nearest one, so that the numbers stay large enough far away from all of them
      let all = 0;
      for (let k = 0; k < NEAR; k++) all += this.share[at * NEAR + k] = Math.exp((d * d - best[k] * best[k]) / (2 * SOFT * SOFT));
      for (let k = 0; k < NEAR; k++) this.share[at * NEAR + k] /= all;
      this.reach[at] = fall(2.5 * UNIT, 7 * UNIT, d);
    }
  }

  /** Paints the picture anew if something has changed. True: it has. */
  paint(battle: Battle): boolean {
    const { state, before, who, share, reach, pixels } = this;
    for (let i = 0; i < battle.of.length; i++) {
      const slot = battle.of[i];
      const place = battle.places[slot];
      const task = battle.tasks.has(slot);
      state[i * 4] = task ? place.taken : 0;
      state[i * 4 + 1] = task ? place.lost : 0;
      state[i * 4 + 2] = task ? place.hit : 0;
      state[i * 4 + 3] = task ? 1 : 0;
    }
    if (state.every((v, i) => Math.abs(v - before[i]) < 0.004)) return false;
    before.set(state);
    for (let at = 0; at < FIELD * FIELD; at++)
      for (let n = 0; n < 4; n++) {
        let sum = 0;
        for (let k = at * NEAR; k < (at + 1) * NEAR; k++) sum += share[k] * state[who[k] * 4 + n];
        pixels[at * 4 + n] = sum * reach[at];
      }
    return true;
  }
}
