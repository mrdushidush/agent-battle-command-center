/**
 * Fire, smoke, flashes and what they leave in the ground. All of it follows what the battle
 * reports: a shot that leaves, a shot that arrives, a base that falls, one that is lost, a shield
 * that wears down. Nothing burns for show: what rises over a fortress that nobody attacks is the
 * steam of its power plant. No WebGL here, so it can be tested.
 */
import { type Battle, type Blast, SHOT_STRIDE } from './battle';
import { type Vec3, clamp } from './land';
import { LIGHTS } from './surface';
import { type Aim, SHIELD, UNIT } from './theatre';
import { SHOT } from './units';

/** 12 numbers per sprite: place (3), size, age (0 to 1), film, chance, heat, colour of the smoke (3), how thick */
export const SPRITE_STRIDE = 12;
export const MAX_SPRITES = 160;
/** The films: a blast, and a fire with its column of smoke */
export const FILM = { blast: 0, plume: 1 } as const;

interface Puff { x: number; y: number; z: number; size: number; at: number; long: number; chance: number; heat: number; thick: number; light: number; smoke: Vec3 }
/** Sparks that fly out of a blast */
export interface Burst { x: number; y: number; z: number; size: number; at: number; long: number; chance: number }
/** A burnt place on the ground */
export interface Scorch { x: number; y: number; size: number; k: number }
interface Flash { x: number; y: number; z: number; k: number; colour: Vec3 }

const SMOKE: Vec3 = [0.13, 0.118, 0.108];
const SOOT: Vec3 = [0.13, 0.115, 0.105];
const STEAM: Vec3 = [0.5, 0.51, 0.52];
/** Where the cooling towers of a power plant end, in the measure of the models */
const TOWERS: readonly Vec3[] = [[-1.52, 1.18, 2.5], [-1.52, -1.18, 2.5]];
/** What a gun and a rocket leave where they were fired: powder and dust, not oil */
const POWDER: Vec3 = [0.3, 0.275, 0.24];
const FIRE: Vec3 = [1, 0.46, 0.13];
/** Earth that a shell throws up, the cloud that hides whoever gives way, and a shell that bursts in the air */
const EARTH: Vec3 = [0.2, 0.155, 0.11];
const CLOUD: Vec3 = [0.56, 0.56, 0.55];
const FLAK: Vec3 = [0.07, 0.068, 0.07];
/** So many seconds a wreck smokes, and so many of them it is in flames */
const SMOKES = 14;
const BURNS = 8;
/** What a shot does where it arrives, in the order of SHOT: the smallest blast, how much larger it can be, and its light */
const BLASTS = [
  [0.013, 0.008, 0.9],
  [0.0035, 0.002, 0.35],
  [0.017, 0.01, 1.2],
] as const;
/** More than this many clouds at a time hide the base */
const AT_ONCE = 30;

export class Effects {
  readonly sprites = new Float32Array(MAX_SPRITES * SPRITE_STRIDE);
  count = 0;
  readonly lights = new Float32Array(LIGHTS * 4);
  readonly lightColours = new Float32Array(LIGHTS * 3);
  lit = 0;
  bursts: Burst[] = [];
  /** New burnt places since the renderer last looked */
  scorches: Scorch[] = [];
  private puffs: Puff[] = [];
  private flashes: Flash[] = [];
  private seen = 0;
  private cuts = -1;
  /** Bases whose fall has been shown up to this moment of it */
  private readonly falls = new Map<number, number>();
  private seed = 9;

  private chance() {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  private blast(at: number, x: number, y: number, z: number, size: number, light: number, sparks = true) {
    const long = 1.1 + size * 26 + this.chance() * 0.35;
    this.puffs.push({ x, y, z, size, at, long, chance: this.chance(), heat: 1, thick: 0.95, light, smoke: SMOKE });
    if (sparks) this.bursts.push({ x, y, z, size, at, long: 0.75 + this.chance() * 0.35, chance: this.chance() });
  }

  private burst(now: number, { kind, x, y, z, size }: Blast) {
    const chance = this.chance();
    const puff = (long: number, heat: number, thick: number, light: number, smoke: Vec3, large = size) => this.puffs.push({ x, y, z, size: large, at: now, long, chance, heat, thick, light, smoke });
    switch (kind) {
      case 'fire':
        this.blast(now, x, y, z, size, 1.3);
        this.scorches.push({ x, y, size: size * 1.1, k: 0.7 });
        break;
      case 'dirt':
        if (this.puffs.length >= AT_ONCE) return;
        puff(0.9 + size * 30, 0.16, 0.95, 0.45, EARTH, size * 1.5);
        if (size > 0.4 * UNIT) this.scorches.push({ x, y, size: size * 0.9, k: 0.4 });
        break;
      case 'spark':
        this.bursts.push({ x, y, z, size: size * 1.7, at: now, long: 0.4 + 0.2 * chance, chance });
        this.flashes.push({ x, y, z, k: 0.7, colour: FIRE });
        break;
      case 'flak':
        if (this.puffs.length < AT_ONCE) puff(1.3, 0.35, 0.8, 0.5, FLAK);
        break;
      default:
        puff(3.4, 0, 0.55, 0, CLOUD);
    }
  }

  /** One step. Call it before the renderer empties battle.shots: every new shot flashes */
  update(battle: Battle, dt: number) {
    const now = battle.clock;
    if (this.cuts !== battle.cuts) {
      // another moment of the story: nothing of this one goes on burning
      this.cuts = battle.cuts;
      this.puffs = [];
      this.bursts = [];
      this.flashes = [];
      this.scorches = [];
      this.falls.clear();
      this.seen = now;
    }

    // shots that leave: a flash at the barrel
    for (const f of this.flashes) f.k *= Math.exp(-dt * 17);
    this.flashes = this.flashes.filter((f) => f.k > 0.04);
    if (!battle.calm) {
      for (let i = Math.max(0, battle.shots.length - SHOT_STRIDE * 6); i < battle.shots.length; i += SHOT_STRIDE) {
        const [x, y, z] = battle.shots.slice(i, i + 3);
        const shot = battle.shots[i + 8];
        const k = shot === SHOT.round ? 0.5 : 1;
        const near = this.flashes.find((f) => Math.hypot(f.x - x, f.y - y) < 0.02);
        if (near) Object.assign(near, { x, y, z, k: Math.max(k, near.k) });
        else this.flashes.push({ x, y, z, k, colour: FIRE });
        // a gun leaves a little cloud at its mouth, a rocket a larger one behind the launcher
        if (shot !== SHOT.round && this.puffs.length < AT_ONCE)
          this.puffs.push({ x, y, z: z - 0.002, size: shot === SHOT.rocket ? 0.0115 : 0.0066, at: now, long: shot === SHOT.rocket ? 1.9 : 1.1, chance: this.chance(), heat: 0, thick: 0.75, light: 0, smoke: POWDER });
      }
    }

    // shots that arrive: a small blast on the shield, and now and then a burnt place under it
    let latest = this.seen;
    for (const shield of battle.shields.values()) {
      const spot = shield.over;
      const r = spot.size * SHIELD * 0.96;
      for (const hit of shield.hits) {
        if (hit.at <= this.seen) continue;
        latest = Math.max(latest, hit.at);
        if (battle.calm || this.puffs.length >= AT_ONCE) continue;
        const [least, more, light] = BLASTS[hit.shot];
        const size = least + more * this.chance() ** 2;
        const [x, y, z] = [spot.x + hit.dir[0] * r, spot.y + hit.dir[1] * r, spot.z + hit.dir[2] * r];
        this.blast(now, x, y, z, size, light);
        if (hit.shot !== SHOT.round && hit.dir[2] < 0.45) this.scorches.push({ x, y, size: size * 0.8, k: 0.35 + 0.3 * this.chance() });
      }
    }
    this.seen = latest;
    // whatever the crew has got past, and what the fortress has hit or just missed
    for (const b of battle.blasts) if (!battle.calm) this.burst(now, b);
    battle.blasts.length = 0;

    // a base that falls goes up in a chain of blasts, one that is lost burns
    const falling = new Set<number>();
    for (const ray of battle.rays) {
      falling.add(ray.slot);
      const spot = battle.spots[ray.slot];
      const u = spot.size;
      const before = this.falls.get(ray.slot) ?? 0;
      this.falls.set(ray.slot, ray.t);
      if (battle.calm) continue;
      const n = 11;
      for (let i = 0; i < n; i++) {
        const when = i === 0 ? 0.001 : 0.1 + (i / n) ** 1.25 * 1.9;
        if (when <= before || when > ray.t) continue;
        const a = i * 2.4 + ray.slot;
        const far = i === 0 ? 0 : u * (0.35 + 0.75 * this.chance());
        const size = u * (i === 0 ? 1.6 : 0.5 + 0.6 * this.chance());
        const [x, y] = [spot.x + Math.cos(a) * far, spot.y + Math.sin(a) * far * 0.8];
        this.blast(now, x, y, spot.z + u * (i === 0 ? 0.08 : 0.35 * this.chance()), size, i === 0 ? 3.6 : 1.4);
        this.scorches.push({ x, y, size: size * 1.05, k: 0.75 });
      }
    }
    for (const slot of this.falls.keys()) if (!falling.has(slot)) this.falls.delete(slot);

    this.puffs = this.puffs.filter((p) => now - p.at < p.long);
    this.bursts = this.bursts.filter((b) => now - b.at < b.long);
    this.collect(battle);
  }

  private collect(battle: Battle) {
    const now = battle.clock;
    const list: number[][] = [];
    const lamps: { x: number; y: number; z: number; r: number; k: number; colour: Vec3 }[] = [];
    for (const p of this.puffs) {
      const age = (now - p.at) / p.long;
      list.push([p.x, p.y, p.z, p.size, age, FILM.blast, p.chance, p.heat, ...p.smoke, p.thick * clamp((1 - age) * 2.2)]);
      const glow = clamp(1 - age * 3.4) * clamp((now - p.at) * 40);
      if (glow > 0.02) lamps.push({ x: p.x, y: p.y, z: p.z + p.size * 0.6, r: 0.05 + p.size * 4.2, k: p.light * glow * 4.2, colour: FIRE });
    }
    /** A fire that goes on: two films, half a round apart, that take turns */
    const plume = (spot: Pick<Aim, 'x' | 'y' | 'z'>, slot: number, size: number, thick: number, heat: number, dx: number, dy: number, colour: Vec3) => {
      for (const half of [0, 0.5]) {
        const age = (now * 0.24 + slot * 0.37 + dx * 31 + half) % 1;
        list.push([spot.x + dx, spot.y + dy, spot.z + 0.002, size, age, FILM.plume, (slot * 0.618 + half) % 1, heat, ...colour, thick * (1 - Math.abs(age * 2 - 1)) ** 0.7]);
      }
      const flicker = battle.calm ? 1 : 0.8 + 0.2 * Math.sin(now * 11 + slot) * Math.sin(now * 7.3 + slot * 3);
      if (heat > 0.05) lamps.push({ x: spot.x + dx, y: spot.y + dy, z: spot.z + size * 0.5, r: size * 4.5, k: heat * 2.6 * flicker, colour: FIRE });
    };
    battle.wrecks.forEach((w, i) => {
      const left = 1 - (now - w.at) / SMOKES;
      if (left > 0 && !battle.calm) plume({ x: w.x, y: w.y, z: w.z + 0.8 * UNIT }, i + 3, (1.5 + 0.8 * left) * UNIT, 0.95 * left ** 0.5, clamp((1 - (now - w.at) / BURNS) * 2), 0, 0, SOOT);
    });
    for (const slot of battle.tasks.keys()) {
      const spot = battle.spots[slot];
      const u = spot.size;
      const shield = battle.shields.get(slot);
      const gone = battle.places[slot].lost;
      // one that is still going up is not worn. A worn one smokes, only a lost one is in flames
      const worn = shield && !shield.bad && shield.to > 0 ? clamp((0.9 - Math.max(shield.k, shield.to)) * 1.7) : 0;
      if (gone > 0.05) {
        // on the side that was attacked: in the middle of a large building nobody would see the flames
        const [ax, ay] = battle.theatre.way(spot.s);
        const far = Math.hypot(ax - spot.x, ay - spot.y) || 1;
        const [dx, dy] = [((ax - spot.x) / far) * u, ((ay - spot.y) / far) * u];
        plume({ ...spot, z: spot.z + spot.high * 0.34 }, slot, u * 1.35, gone, gone * 0.95, dx * 0.72, dy * 0.72, SOOT);
        plume(spot, slot, u * 0.85, gone * 0.9, gone * 0.85, dx * 1.2 - dy * 0.55, dy * 1.2 + dx * 0.55, SOOT);
      } else if (worn > 0.02) plume(shield!.over, slot, shield!.over.size * (0.32 + 0.34 * worn), worn * 0.7, 0, u * 0.3, -u * 0.1, SOOT);
    }
    battle.theatre.pieces.forEach((p, i) => {
      // a gun that was shot to pieces goes on smoking a little
      if (p.armed && battle.beaten[i] > 0.5 && i % 3 === 0) plume(p, i, p.size * 1.1, 0.5, 0, 0, 0, SOOT);
      if (p.kind !== 'power') return;
      const place = battle.places[battle.of[i]];
      if (place && place.taken + place.lost > 0.3) return;
      const [c, s] = [Math.cos(p.turn), Math.sin(p.turn)];
      TOWERS.forEach(([x, y, z], j) => plume({ x: p.x + (x * c - y * s) * p.size, y: p.y + (x * s + y * c) * p.size, z: p.z + z * p.size }, i + j * 5, 1.35 * UNIT, 0.5, 0, 0, 0, STEAM));
    });
    for (const f of this.flashes) lamps.push({ x: f.x, y: f.y, z: f.z, r: 0.06, k: f.k * 2.6, colour: f.colour });

    // from the back to the front: smoke hides what is behind it
    const [away, aside] = [Math.cos(battle.camera.turn), Math.sin(battle.camera.turn)];
    const depth = (p: number[]) => p[0] * aside + p[1] * away;
    list.sort((a, b) => depth(b) - depth(a));
    this.count = Math.min(MAX_SPRITES, list.length);
    for (let i = 0; i < this.count; i++) this.sprites.set(list[i], i * SPRITE_STRIDE);
    lamps.sort((a, b) => b.k * b.r - a.k * a.r);
    this.lit = Math.min(LIGHTS, lamps.length);
    for (let i = 0; i < this.lit; i++) {
      const { x, y, z, r, k, colour } = lamps[i];
      this.lights.set([x, y, z, r], i * 4);
      this.lightColours.set(colour.map((c) => c * k), i * 3);
    }
  }
}
