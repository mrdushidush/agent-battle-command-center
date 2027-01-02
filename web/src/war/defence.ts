/**
 * The other side: the guns of the fortress. While somebody is at work on a target, those that
 * still stand turn to the attackers and fire back, and miss by a little: that is scenery, like the
 * shots of the crew, and so is one that gets a single tank now and then. Only when the log says that
 * a check has failed do they get all of them, see `strike` and `Battle.repel`.
 */
import { isActive } from './board';
import { type Battle, SHOT_COLOURS, type Tank } from './battle';
import { type Vec3, clamp } from './land';
import { type Piece, type Theatre, UNIT } from './theatre';
import { SHOT, type Shot } from './units';

interface Gun {
  shot: Shot;
  burst: number;
  gap: number;
  /** Seconds until it fires again, shortest and longest */
  rest: [number, number];
  /** Where the shot leaves it, in the measure of the models: how far in front, how high, and how far to the sides */
  muzzle: [number, number, number];
  /** What its moving part turns around, when that is not its middle */
  pivot?: [number, number];
  /** It is built in, and only reaches what stands in front of it */
  fixed?: boolean;
  bow: number;
  /** It can also reach what flies */
  air?: boolean;
}
const GUNS: Partial<Record<string, Gun>> = {
  cannon: { shot: SHOT.shell, burst: 1, gap: 0, rest: [2.7, 4.1], muzzle: [2.4, 1.55, 0.1], bow: 0.014 },
  flak: { shot: SHOT.round, burst: 6, gap: 0.08, rest: [1.5, 2.6], muzzle: [1.5, 1.25, 0.1], bow: 0.002, air: true },
  sam: { shot: SHOT.rocket, burst: 2, gap: 0.3, rest: [4.6, 7], muzzle: [0.4, 0.8, 0.2], bow: 0.05 },
  bunker: { shot: SHOT.round, burst: 4, gap: 0.1, rest: [1.8, 3.1], muzzle: [1.15, 0.6, 0.3], bow: 0.001 },
  tower: { shot: SHOT.round, burst: 3, gap: 0.12, rest: [2.4, 3.8], muzzle: [0.4, 2.25, 0], bow: 0.001, air: true },
  outpost: { shot: SHOT.round, burst: 4, gap: 0.1, rest: [2, 3.4], muzzle: [0.35, 2.5, 0], pivot: [-0.28, 0.42], bow: 0.001, air: true },
  wallguns: { shot: SHOT.round, burst: 5, gap: 0.09, rest: [1.8, 3], muzzle: [0.9, 1.5, 1.4], bow: 0.001, fixed: true },
};
/** Seconds over a tenth of the land */
const FLIGHT = [0.5, 0.3, 1.1];
/** As far as they see and shoot, in the land's measure */
const SIGHT = 0.42;
/** More shots than this at a time, and nobody can follow the battle any more: in the quiet, and in a storm */
const IN_THE_AIR = [1, 9];
const IN_WRATH = 16;

interface Incoming {
  at: number;
  x: number;
  y: number;
  z: number;
  shot: Shot;
  /** In the earth, on armour, in the air, or right into this machine */
  on: 'earth' | 'armour' | 'air';
  kills: Tank | null;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const between = (a: number, b: number) => a + Math.random() * (b - a);

export class Defence {
  /** Where the moving part of each piece looks, against its own front */
  aims = new Float32Array(0);
  /** Until when they fire as fast as they can */
  wrath = 0;
  private waits = new Float32Array(0);
  private left = new Uint8Array(0);
  /** Whom each of them has in its sights */
  private whom = new Uint8Array(0);
  private incoming: Incoming[] = [];
  /** What is under attack defends itself when no gun around it is left */
  private garrison = { wait: 1, left: 0 };

  enter({ pieces }: Theatre) {
    this.aims = new Float32Array(pieces.length);
    this.waits = Float32Array.from(pieces, () => between(0.2, 3));
    this.left = new Uint8Array(pieces.length);
    this.whom = Uint8Array.from(pieces, (_, i) => i % 7);
    this.cut();
  }

  cut() {
    this.incoming = [];
    this.wrath = 0;
  }

  get inFlight() {
    return this.incoming.length;
  }

  step(b: Battle, dt: number) {
    this.land(b);
    const fights = [...b.squads.values()].filter((q) => {
      const task = b.tasks.get(q.slot);
      // while a person is asked, which can take days, nobody fires
      return task && isActive(task) && task.phase !== 'help';
    });
    const seen = fights.flatMap((q) => q.tanks.filter((t) => !t.down));
    const angry = b.clock < this.wrath;
    const most = angry ? IN_WRATH : IN_THE_AIR[0] + (IN_THE_AIR[1] - IN_THE_AIR[0]) * b.heat;
    let guarded = false;
    b.theatre.pieces.forEach((p, i) => {
      if (!p.armed) return;
      const near = seen.filter((t) => Math.hypot(t.x - p.x, t.y - p.y) < SIGHT);
      const target = near.length ? near[this.whom[i] % near.length] : null;
      // without anybody to look at they look slowly from side to side
      const look = target ? Math.atan2(target.y - p.y, target.x - p.x) - p.turn : Math.sin(b.clock * 0.17 + p.chance * 30) * 0.7;
      const off = wrap(look - this.aims[i]);
      if (b.beaten[i] >= 0.1) return;
      this.aims[i] += off * (1 - Math.exp(-dt * (angry ? 4.5 : 2.2)));
      const gun = GUNS[p.kind];
      if (!gun || !target) return;
      guarded = true;
      this.waits[i] -= dt * (angry ? 2.3 : b.tempo);
      if (this.waits[i] > 0) return;
      if (!this.left[i]) {
        // a gun that is not there yet, or too much in the air already: a moment later
        if (this.incoming.length >= most || Math.abs(gun.fixed ? wrap(look) : off) > (gun.fixed ? 1 : 0.14)) {
          this.waits[i] = 0.25;
          return;
        }
        this.left[i] = gun.burst;
      }
      const { drone } = b;
      const up = gun.air && drone.k > 0.6 && this.whom[i] % 2 === 0 && Math.hypot(drone.x - p.x, drone.y - p.y) < SIGHT;
      this.shoot(b, this.muzzle(p, i, gun), gun, up ? null : target, false);
      if (--this.left[i]) this.waits[i] = gun.gap;
      else {
        this.waits[i] = between(...gun.rest) * between(0.6, 1.4);
        this.whom[i]++;
      }
    });
    if (guarded || !seen.length) return;
    // nobody around it is left: then whoever sits in the target itself fires
    const own = this.garrison;
    own.wait -= dt * (angry ? 2 : b.tempo);
    if (own.wait > 0) return;
    const q = fights.find((f) => b.shields.get(f.slot)?.to);
    const standing = q?.tanks.filter((t) => !t.down) ?? [];
    if (!q || !standing.length || this.incoming.length >= most) return void (own.wait = 0.4);
    if (!own.left) own.left = 5;
    this.shoot(b, this.roof(b, q.slot, standing[own.left % standing.length]), { shot: SHOT.round, bow: 0.001 }, standing[own.left % standing.length], false);
    own.wait = --own.left ? 0.1 : between(1.2, 2.4);
  }

  /** The end of its barrel */
  private muzzle(p: Piece, i: number, { muzzle: [front, up, sides], pivot: [px, py] = [0, 0], fixed }: Gun): Vec3 {
    const a = p.turn + (fixed ? 0 : this.aims[i]);
    const side = between(-sides, sides) * (fixed ? p.wide : 1);
    const [c, s, u, v] = [Math.cos(p.turn), Math.sin(p.turn), Math.cos(a), Math.sin(a)];
    return [p.x + (c * px - s * py + u * front - v * side) * p.size, p.y + (s * px + c * py + v * front + u * side) * p.size, p.z + (up - 0.05) * p.size];
  }

  /** A window of the target on the side of the attackers */
  private roof(b: Battle, slot: number, tank: Tank): Vec3 {
    const spot = b.spots[slot];
    const a = Math.atan2(tank.y - spot.y, tank.x - spot.x) + between(-0.5, 0.5);
    return [spot.x + Math.cos(a) * spot.size, spot.y + Math.sin(a) * spot.size, spot.z + spot.high * between(0.3, 0.6)];
  }

  /** `at` null: at what flies. `kills`: this one does not miss */
  private shoot(b: Battle, from: Vec3, { shot, bow }: Pick<Gun, 'shot' | 'bow'>, at: Tank | null, kills: boolean) {
    const a = between(0, 2 * Math.PI);
    let to: Vec3;
    let on: Incoming['on'] = 'earth';
    if (!at) {
      on = 'air';
      const { x, y, z } = b.drone;
      to = [x + Math.cos(a) * between(0.6, 1.6) * UNIT, y + Math.sin(a) * between(0.6, 1.6) * UNIT, z + between(-0.6, 0.9) * UNIT];
    } else if (kills || (shot === SHOT.round && Math.random() < 0.16)) {
      on = 'armour';
      to = [at.x + Math.cos(a) * 0.25 * UNIT, at.y + Math.sin(a) * 0.25 * UNIT, at.z + 0.62 * UNIT];
    } else {
      const far = (shot === SHOT.round ? between(0.9, 2.2) : between(1.7, 3)) * UNIT;
      const [x, y] = [at.x + Math.cos(a) * far, at.y + Math.sin(a) * far];
      to = [x, y, b.theatre.height(x, y)];
    }
    const flight = FLIGHT[shot] * between(0.9, 1.1) * clamp(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.1, 0.4, 1.4);
    b.launch(from, to, flight, shot, bow * between(0.8, 1.25), SHOT_COLOURS.bad);
    this.incoming.push({ at: b.clock + flight, x: to[0], y: to[1], z: to[2], shot, on, kills: kills ? at : null });
  }

  /** The nearest gun hits this machine. Without one it comes out of the target itself. */
  strike(b: Battle, tank: Tank, slot: number) {
    const order = b.theatre.pieces
      .map((p, i) => ({ p, i, far: Math.hypot(p.x - tank.x, p.y - tank.y) * (p.kind === 'cannon' ? 0.5 : 1) }))
      .filter(({ p, i, far }) => p.armed && !GUNS[p.kind]?.fixed && GUNS[p.kind] && b.beaten[i] < 0.1 && far < SIGHT)
      .sort((x, y) => x.far - y.far)[0];
    let from: Vec3;
    if (order) {
      const { p, i } = order;
      this.aims[i] = wrap(Math.atan2(tank.y - p.y, tank.x - p.x) - p.turn);
      from = this.muzzle(p, i, GUNS[p.kind]!);
    } else from = this.roof(b, slot, tank);
    tank.doomed = true;
    this.shoot(b, from, { shot: SHOT.shell, bow: 0.008 }, tank, true);
  }

  /** Shots that have arrived */
  private land(b: Battle) {
    this.incoming = this.incoming.filter((h) => {
      if (h.at > b.clock) return true;
      const { x, y, z, shot, on } = h;
      b.onEvent?.({ kind: 'hit', slot: -1, shot, x, y, enemy: true });
      if (h.kills) b.burn(h.kills);
      else if (on === 'air') b.blasts.push({ x, y, z, size: 0.34 * UNIT, kind: 'flak' });
      else if (on === 'armour') b.blasts.push({ x, y, z, size: 0.22 * UNIT, kind: 'spark' });
      else if (shot !== SHOT.round || Math.random() < 0.6) b.blasts.push({ x, y, z, size: [between(0.5, 0.8), between(0.15, 0.25), between(0.7, 1)][shot] * UNIT, kind: 'dirt' });
      // whoever stands beside it feels it
      if (shot !== SHOT.round) for (const q of b.squads.values()) for (const t of q.tanks) if (!q.air && Math.hypot(t.x - x, t.y - y) < 3 * UNIT) t.spin += between(-1, 1) * 1.6;
      return false;
    });
  }
}
