/**
 * The trucks of the fortress on their rounds. The one outside is the first thing that the attackers
 * shoot at, and those inside go up as soon as the gate has fallen. Scenery: they say nothing about a task.
 */
import type { Battle, Tank } from './battle';
import { type Theatre, UNIT } from './theatre';
import { SHOT } from './units';
import { SHOT_COLOURS } from './battle';

export interface Truck {
  model: 'truck' | 'truck2';
  /** Whether it drives inside the walls */
  inside: boolean;
  x: number;
  y: number;
  z: number;
  heading: number;
  chance: number;
  /** How far it has come on its round, and how fast it is, in the measure of the models */
  s: number;
  v: number;
  /** When somebody will fire at it, when that arrives, and when it was hit. 0: not yet */
  due: number;
  hit: number;
  gone: number;
}

type Path = (s: number) => [number, number];

/** A closed line, as a place for each distance */
function pathOf(round: readonly (readonly [number, number])[]): Path {
  const long = round.map((p, i) => Math.hypot(p[0] - round[(i + 1) % round.length][0], p[1] - round[(i + 1) % round.length][1]));
  const all = long.reduce((a, b) => a + b, 0);
  return (s) => {
    let far = ((s % all) + all) % all;
    let i = 0;
    while (far > long[i] && i < round.length - 1) far -= long[i++];
    const [a, b] = [round[i], round[(i + 1) % round.length]];
    const k = far / (long[i] || 1);
    return [(a[0] + (b[0] - a[0]) * k) * UNIT, (a[1] + (b[1] - a[1]) * k) * UNIT];
  };
}

export class Convoy {
  trucks: Truck[] = [];
  private paths: Path[] = [];
  private second: { at: number; x: number; y: number; z: number }[] = [];

  enter(theatre: Theatre) {
    const { rounds } = theatre.fort;
    this.paths = [];
    this.trucks = [];
    this.second = [];
    rounds.forEach((round, r) => {
      const path = pathOf(round);
      const all = round.reduce((sum, p, i) => sum + Math.hypot(p[0] - round[(i + 1) % round.length][0], p[1] - round[(i + 1) % round.length][1]), 0);
      // two inside, half a round apart
      for (let k = 0; k <= Math.min(r, 1); k++) {
        this.paths.push(path);
        this.trucks.push({ model: (r + k) % 2 ? 'truck2' : 'truck', inside: r > 0, x: 0, y: 0, z: 0, heading: 0, chance: 0.3 + 0.2 * this.trucks.length, s: 9 * r + (k * all) / 2, v: r ? 1.2 : 1.7, due: 0, hit: 0, gone: 0 });
      }
    });
    this.trucks.forEach((t, i) => this.put(theatre, t, i));
  }

  cut() {
    for (const t of this.trucks) Object.assign(t, { due: 0, hit: 0, gone: 0, v: t.inside ? 1.2 : 1.7 });
    this.second = [];
  }

  private put(theatre: Theatre, t: Truck, i: number) {
    const [[x, y], [u, v]] = [this.paths[i](t.s), this.paths[i](t.s + 1.1)];
    Object.assign(t, { x, y, z: theatre.height(x, y), heading: Math.atan2(v - y, u - x) });
  }

  /** Whether the time of this one has come */
  private lost(b: Battle, t: Truck) {
    return t.inside ? b.breached : b.attacked;
  }

  /** The page was opened, or a replay jumped, to after that: then they are gone, without a bang */
  settle(b: Battle) {
    for (const t of this.trucks) if (this.lost(b, t)) t.gone = -1;
  }

  step(b: Battle, dt: number) {
    const now = b.clock;
    this.trucks.forEach((t, i) => {
      if (t.gone) return;
      if (!t.due && this.lost(b, t)) t.due = now + 0.35 + this.trucks.slice(0, i).filter((o) => o.inside === t.inside).length * 0.55;
      // whoever is fired at stands on the brakes
      t.v = t.hit ? t.v * Math.exp(-dt * 6) : t.v;
      if (!b.calm) t.s += t.v * Math.min(dt, 0.1);
      this.put(b.theatre, t, i);
      if (t.due && !t.hit && now >= t.due) t.hit = now + this.aimAt(b, t);
      if (!t.hit || now < t.hit) return;
      t.gone = now;
      b.explode({ x: t.x, y: t.y, z: t.z + 0.3 * UNIT, size: 1.3 * UNIT, kind: 'fire' });
      b.wreck({ model: t.model, x: t.x, y: t.y, z: t.z, turn: t.heading, part: 0, chance: t.chance, size: 1, at: now, hop: 1 });
      // what it has loaded goes up a moment later
      this.second.push({ at: now + 0.42, x: t.x - Math.cos(t.heading) * 0.6 * UNIT, y: t.y - Math.sin(t.heading) * 0.6 * UNIT, z: t.z + 0.4 * UNIT });
    });
    this.second = this.second.filter((e) => {
      if (e.at > now) return true;
      b.explode({ x: e.x, y: e.y, z: e.z, size: 0.95 * UNIT, kind: 'fire' });
      return false;
    });
  }

  /** The nearest machine of the crew fires at it. Without one the fire of the gate reaches it. Answers how long that takes. */
  private aimAt(b: Battle, t: Truck): number {
    let [best, near]: [Tank | null, number] = [null, 0.6];
    for (const q of b.squads.values()) {
      if (q.slot < 0 || q.air > 0.3) continue;
      for (const tank of q.tanks) {
        const far = Math.hypot(tank.x - t.x, tank.y - t.y);
        if (!tank.down && far < near) [best, near] = [tank, far];
      }
    }
    if (!best) return 0.05;
    const flight = 0.18 + near * 1.4;
    const a = Math.atan2(t.y - best.y, t.x - best.x);
    // the brakes take it a little further
    const on = t.v / 6;
    const to = [t.x + Math.cos(t.heading) * on * UNIT, t.y + Math.sin(t.heading) * on * UNIT] as const;
    best.kick = 1;
    b.launch([best.x + Math.cos(a) * 1.5 * UNIT, best.y + Math.sin(a) * 1.5 * UNIT, best.z + 0.55 * UNIT], [to[0], to[1], t.z + 0.4 * UNIT], flight, SHOT.shell, 0.012, SHOT_COLOURS.coder);
    return flight;
  }
}
