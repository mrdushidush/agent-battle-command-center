/**
 * What moves in the war room: squads on the road, shots, shields, light and the
 * camera. No WebGL and no React here, so all of it can be tested.
 */
import {
  DEPTH, LAND_EDGE, PEAK, type Vec3, PLACE_COUNT, ROAD_LENGTH, clamp, fortSize, road, spots,
} from './land';
import { type SquadKind, type WarAgent, type WarTask, assignSlots, isActive } from './board';
import { CREWS, type Shot } from './units';
import { STAY } from '../log/moment';

/** As long as the page stays with a base that falls, in seconds */
const FALL = STAY / 1000;

/** Numbers per shot: from (3), when, to (3), how long, what it is, bow, chance, colour */
export const SHOT_STRIDE = 12;
export const SHOT_COLOURS: Record<SquadKind | 'bad', number> = { coder: 0, qa: 1, cto: 2, bad: 3, scout: 4 };

/** One machine of a squad. aim: where its gun looks, against its own front */
export interface Tank { x: number; y: number; z: number; heading: number; aim: number; kick: number }
export interface Squad {
  id: string;
  kind: SquadKind;
  /** Where it is along the road, where it goes, and how fast */
  s: number;
  to: number;
  v: number;
  home: number;
  slot: number;
  idle: number;
  /** Seconds until the next shot, how many are left of this burst, and whose turn it is */
  wait: number;
  burst: number;
  gun: number;
  /** 0 on the ground, 1 in the air */
  air: number;
  tanks: Tank[];
}
/** dir: from the middle of the base to where it meets the shield */
export interface Hit { at: number; dir: Vec3; shot: Shot }
export interface Shield { k: number; to: number; bad: number; burst: number; hits: Hit[] }
export interface Ray { slot: number; t: number; colour: Vec3 }
export interface Wave { x: number; y: number; r: number; k: number; v: number }
/** How a room frames the land: how large all of it is, how near the camera goes, and where a target stands on the table */
export interface Frame { overview: number; close: number; x: number; y: number }
/** The road and the tanks against the map, whose 1 is half the table's width */
export const TANK_SCALE = 0.72;
/** Half the length of a tank */
export const MACHINE = 0.0165;
/** How far the land is lifted, so that the sea and the rivers lie on the glass and not under it */
const GROUND = -0.01;
export interface Camera { turn: number; x: number; y: number; z: number; zoom: number }
/** The code of one task: how much of it is on the wall so far. While it is written, the crew fires. */
export interface Script { file: string; text: string; fired: number; rate: number }
export type BattleEvent = { kind: 'taken' | 'lost'; slot: number } | { kind: 'fire' | 'hit'; slot: number; shot: Shot };
/** How large the shield over a base is, against the base */
export const SHIELD = 1.95;

interface Place { taken: number; lost: number; hit: number; up: number; toTaken: number; toLost: number }

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const follow = (now: number, to: number, speed: number, dt: number) => now + (to - now) * (1 - Math.exp(-dt * speed));
const between = (a: number, b: number) => a + Math.random() * (b - a);

/** Where a straight shot at `target` meets the shield, as a direction from its middle */
export function meets(from: Vec3, target: Vec3, middle: Vec3, radius: number): Vec3 {
  const o = from.map((v, i) => v - middle[i]);
  const way = target.map((v, i) => v - from[i]);
  const long = Math.hypot(...way);
  const b = (o[0] * way[0] + o[1] * way[1] + o[2] * way[2]) / long;
  const out = Math.hypot(...o);
  const root = b * b - out * out + radius * radius;
  // a gun under the shield, or a shot past it: the side that looks at the gun
  const t = out > radius && root > 0 ? -b - Math.sqrt(root) : 0;
  const at = t > 0 ? o.map((v, i) => v + (way[i] / long) * t) : o;
  const k = Math.hypot(...at) || 1;
  return [at[0] / k, at[1] / k, at[2] / k];
}

const HOLD_AFTER_HAND = 20;
const MINT: Vec3 = [0.03, 1.1, 0.6];
const PINK: Vec3 = [1.2, 0.05, 0.35];

export class Battle {
  clock = 0;
  tasks = new Map<number, WarTask>();
  slots = new Map<string, number>();
  /** Goes up when the fortresses have to be built again */
  revision = 0;
  readonly places: Place[] = Array.from({ length: PLACE_COUNT }, () => ({ taken: 0, lost: 0, hit: 0, up: 0, toTaken: 0, toLost: 0 }));
  readonly squads = new Map<string, Squad>();
  readonly shields = new Map<number, Shield>();
  readonly scripts = new Map<string, Script>();
  rays: Ray[] = [];
  waves: Wave[] = [];
  /** Shots since the renderer last looked */
  shots: number[] = [];
  frame: Frame = { overview: 1, close: 2.8, x: 0.14, y: -0.06 };
  readonly camera: Camera = { turn: 0, x: 0, y: 0, z: 0, zoom: 1 };
  readonly aim: Camera = { turn: 0, x: 0, y: 0, z: GROUND, zoom: 1 };
  readonly light = { alarm: 0, hit: 0 };
  /** The last fortress that fell: the wave of light through the room starts there */
  ripple = { slot: -1, t: 9 };
  /** The fortress the camera and the wall screen are on, or -1 for the whole land */
  focus = -1;
  hovered = -1;
  calm = false;
  /** The CTO makes a plan: its helicopters look at the whole land */
  planning = false;
  onEvent: ((e: BattleEvent) => void) | null = null;

  /** The place every task ever had. In a replay some are gone for a while, and they come back to it. */
  private readonly known = new Map<string, number>();
  private hand = 0;
  /** Somebody put the camera where it is, so only a fight takes it from there */
  private placed = false;
  private held = 0;
  private started = false;
  private coming: (Hit & { slot: number })[] = [];
  /** How often the story jumped to another moment */
  cuts = 0;
  /** How many shots are in the air */
  get inFlight() {
    return this.coming.length;
  }

  /** The page jumps to another moment: what comes next stands there at once, and nothing of this moment carries over */
  cut() {
    this.tasks = new Map();
    this.scripts.clear();
    this.shields.clear();
    Object.assign(this, { rays: [], waves: [], coming: [], started: false });
    this.cuts++;
    this.shots.length = 0;
    Object.assign(this.light, { alarm: 0, hit: 0 });
    this.ripple = { slot: -1, t: 9 };
    for (const squad of this.squads.values()) Object.assign(squad, { slot: -1, s: squad.home, to: squad.home, v: 0, idle: 99, burst: 0 });
  }

  /** Takes over the newest state of the app */
  update(tasks: readonly WarTask[], agents: readonly WarAgent[]) {
    const slots = assignSlots(tasks, this.known);
    for (const [id, slot] of slots) this.known.set(id, slot);
    const next = new Map<number, WarTask>();
    for (const t of tasks) {
      const slot = slots.get(t.id);
      if (slot !== undefined) next.set(slot, t);
    }
    let rebuilt = next.size !== this.tasks.size;
    for (const [slot, t] of next) {
      const was = this.tasks.get(slot);
      const same = was?.id === t.id;
      if (!same || was.level !== t.level) rebuilt = true;
      if (!same) Object.assign(this.places[slot], { taken: 0, lost: 0, hit: 0, up: 0, toTaken: 0, toLost: 0 });
      const done = t.phase === 'taken' || t.phase === 'lost';
      const fresh = same && was.phase !== t.phase;
      if (done && fresh) this.finish(slot, t.phase === 'taken');
      else if (done && !same) this.mark(slot, t.phase === 'taken'); // was already over when we first saw it
      else if (!done && (fresh || !same)) this.mark(slot, null);
    }
    // a replay goes back to before a task was there: then its place is empty again
    this.places.forEach((p, slot) => {
      if (!next.has(slot)) Object.assign(p, { taken: 0, lost: 0, hit: 0, up: 0, toTaken: 0, toLost: 0 });
    });
    for (const slot of this.shields.keys()) if (!next.has(slot)) this.shields.delete(slot);
    for (const id of this.scripts.keys()) if (!slots.has(id)) this.scripts.delete(id);
    this.slots = slots;
    this.tasks = next;
    if (rebuilt) this.revision++;
    if (this.focus >= 0 && !next.has(this.focus)) this.lookAt(-1);
    if (this.hovered >= 0 && !next.has(this.hovered)) this.hovered = -1;
    this.updateSquads(agents);
    this.started = true;
  }

  private mark(slot: number, taken: boolean | null) {
    this.places[slot].toTaken = taken === true ? 1 : 0;
    this.places[slot].toLost = taken === false ? 1 : 0;
  }

  private updateSquads(agents: readonly WarAgent[]) {
    const ids = new Set(agents.map((a) => a.id));
    for (const id of this.squads.keys()) if (!ids.has(id)) this.squads.delete(id);
    agents.forEach((agent, i) => {
      let squad = this.squads.get(agent.id);
      if (!squad) {
        const home = 0.12 + i * 0.17;
        squad = { id: agent.id, kind: agent.kind, s: home, to: home, v: 0, home, slot: -1, idle: 99, wait: 0, burst: 0, gun: 0, air: 0, tanks: Array.from({ length: CREWS[agent.kind].count }, () => ({ x: 0, y: 0, z: 0, heading: 0, aim: 0, kick: 0 })) };
        this.squads.set(agent.id, squad);
        this.drive(squad, 9);
      }
      const slot = [...this.tasks].find(([, t]) => t.agentId === agent.id && isActive(t))?.[0] ?? -1;
      if (slot === squad.slot) return;
      // whoever hands a task on makes room at once, and does not stay to watch
      const next = this.tasks.get(squad.slot);
      squad.idle = slot < 0 && next && isActive(next) ? 99 : 0;
      squad.slot = slot;
      if (slot >= 0) {
        squad.to = slot === PEAK ? ROAD_LENGTH - 0.02 : spots[slot].s - 0.125 * TANK_SCALE;
        if (!this.started) squad.s = squad.to; // the page was opened in the middle of a fight
      }
    });
  }

  private finish(slot: number, taken: boolean) {
    const spot = spots[slot];
    this.mark(slot, taken);
    this.places[slot].hit = 1.4;
    this.waves.push({ x: spot.x, y: spot.y, r: 0.03, k: taken ? 1.5 : 0.8, v: 0.42 });
    if (this.waves.length > 3) this.waves.shift();
    const shield = this.shields.get(slot);
    if (shield) Object.assign(shield, { to: 0, bad: taken ? 0 : 1, burst: taken ? 1 : 0 });
    this.rays = this.rays.filter((r) => r.slot !== slot);
    this.rays.push({ slot, t: 0, colour: taken ? MINT : PINK });
    if (taken) this.ripple = { slot, t: 0 };
    else {
      this.light.alarm = 1;
      const squad = [...this.squads.values()].find((q) => q.slot === slot);
      if (squad) squad.to = Math.max(squad.home, spot.s - 0.27); // the squad falls back
    }
    const script = this.scriptOf(slot);
    if (script) script.fired = script.text.length;
    if (slot === this.focus) this.held = FALL;
    this.onEvent?.({ kind: taken ? 'taken' : 'lost', slot });
  }

  /** An agent wrote code: it runs across the wall, and the faster it comes, the faster the crew fires */
  write(taskId: string, file: string, text: string) {
    const clean = text.replace(/\t/g, '  ').replace(/\r/g, '');
    // long files go faster, so that the screen never falls far behind the agent
    this.scripts.set(taskId, { file, text: clean, fired: 0, rate: clamp(clean.length / 9, 24, 420) });
    // also a few letters are worth a shot
    for (const q of this.squads.values()) if (this.tasks.get(q.slot)?.id === taskId) q.wait = Math.min(q.wait, 0.05);
  }

  scriptOf(slot: number) {
    const task = this.tasks.get(slot);
    return task && this.scripts.get(task.id);
  }

  // ---------- the camera
  /** The camera is not on the whole land */
  get away() {
    return this.focus >= 0 || this.aim.zoom > this.frame.overview * 1.01;
  }

  /** Brings the camera to this fortress; -1 shows all of the land */
  lookAt(slot: number, byHand = false) {
    this.placed = byHand || (this.placed && slot === this.focus);
    this.focus = slot;
    if (byHand) this.hand = HOLD_AFTER_HAND;
    this.held = 0;
    const { overview, close, x, y } = this.frame;
    if (slot < 0) {
      Object.assign(this.aim, { x: 0, y: 0, zoom: overview });
      return;
    }
    const p = spots[slot];
    Object.assign(this.aim, { zoom: close, ...this.inside(p.x - x / close, p.y - y / close, close) });
  }

  /** The nearest middle of the view from which the land still fills nearly all of the table */
  private inside(x: number, y: number, zoom: number) {
    const room = Math.max(0, LAND_EDGE - this.frame.overview / zoom);
    const far = Math.hypot(x, y / DEPTH);
    const k = far > room ? room / far : 1;
    return { x: x * k, y: y * k };
  }

  /** The visitor moves the land with the mouse */
  panBy(dx: number, dy: number) {
    const to = this.inside(this.camera.x + dx, this.camera.y + dy, this.aim.zoom);
    Object.assign(this.aim, to);
    Object.assign(this.camera, to);
    this.hand = HOLD_AFTER_HAND;
    this.placed = true;
  }

  zoomBy(factor: number) {
    const { overview, close } = this.frame;
    const zoom = clamp(this.aim.zoom * factor, overview, Math.max(close * 1.25, 3.2));
    this.aim.zoom = zoom;
    this.hand = HOLD_AFTER_HAND;
    this.placed = true;
    Object.assign(this.aim, zoom <= overview ? { x: 0, y: 0 } : this.inside(this.aim.x, this.aim.y, zoom));
  }

  private direct(dt: number) {
    this.hand = Math.max(0, this.hand - dt);
    this.held = Math.max(0, this.held - dt);
    if (this.hand > 0 || this.held > 0) return;
    // only to where somebody is at work: a task that waits for the operator may wait for days
    const busy = (t?: WarTask) => !!t?.agentId && isActive(t);
    if (busy(this.tasks.get(this.focus))) return;
    const fight = [...this.tasks].find(([, t]) => busy(t))?.[0];
    if (fight !== undefined) this.lookAt(fight);
    else if (!this.placed && this.focus >= 0) this.lookAt(-1);
  }

  // ---------- one step of time
  step(dt: number) {
    this.clock += dt;
    this.direct(dt);
    for (const squad of this.squads.values()) {
      this.drive(squad, dt);
      this.fire(squad, dt);
    }
    this.shield(dt);
    this.land();
    if (this.shots.length > SHOT_STRIDE * 2048) this.shots.length = 0; // nobody is drawing them

    const c = this.camera;
    const a = this.aim;
    for (const k of ['x', 'y', 'z', 'zoom'] as const) c[k] = follow(c[k], a[k], 2.1, dt);

    this.places.forEach((p, i) => {
      p.taken = follow(p.taken, p.toTaken, 5, dt);
      p.lost = follow(p.lost, p.toLost, 5, dt);
      p.hit *= Math.exp(-dt * 3.2);
      if (this.tasks.has(i)) p.up = Math.min(1, p.up + dt * 0.9);
      // a fortress that needs a person calls for one
      if (this.tasks.get(i)?.phase === 'help') p.hit = Math.max(p.hit, 0.55 + 0.45 * Math.sin(this.clock * 5));
    });
    for (const w of this.waves) {
      w.r += w.v * dt;
      w.k *= Math.exp(-dt * 1.3);
    }
    this.waves = this.waves.filter((w) => w.k > 0.02);
    for (const r of this.rays) r.t += dt;
    this.rays = this.rays.filter((r) => r.t < FALL);
    this.ripple.t += dt;
    this.light.alarm *= Math.exp(-dt * 0.75);
    this.light.hit *= Math.exp(-dt * 3);
  }

  private drive(q: Squad, dt: number) {
    q.idle = q.slot < 0 ? q.idle + dt : 0;
    const looks = this.planning && q.kind === 'cto' && q.slot < 0;
    if (looks) q.to = ROAD_LENGTH * (0.5 - 0.46 * Math.cos(this.clock * 0.22));
    else if (q.slot < 0 && q.idle > 8) q.to = q.home;
    q.v = follow(q.v, clamp((q.to - q.s) * 2.4, -3.2, 3.2), 9, dt);
    q.s = clamp(q.s + q.v * Math.min(dt, 0.1), 0, ROAD_LENGTH);
    const enemy = q.slot >= 0 && Math.abs(q.to - q.s) < 0.12 ? spots[q.slot] : null;
    const crew = CREWS[q.kind];
    q.air = follow(q.air, crew.air && (looks || q.slot >= 0 || Math.abs(q.to - q.s) > 0.02) ? 1 : 0, 1.6, dt);
    q.tanks.forEach((tank, j) => {
      const s = q.s - ((j >> 1) * 0.05 + (j === 4 ? 0.004 : 0)) * TANK_SCALE;
      const side = j === 4 ? 0 : (j % 2 ? 0.017 : -0.017) * TANK_SCALE * (1 + q.air);
      const a = road(s);
      const b = road(s + 0.01);
      const along = Math.atan2(b[1] - a[1], b[0] - a[0]);
      tank.x = a[0] - Math.sin(along) * side;
      tank.y = a[1] + Math.cos(along) * side;
      tank.z = a[2] + 0.001 + q.air * (crew.air + 0.003 * Math.sin(this.clock * 1.7 + j * 2.1));
      const way = q.v < -0.25 ? along + Math.PI : along;
      const look = enemy ? Math.atan2(enemy.y - tank.y, enemy.x - tank.x) : way;
      // what has a turret keeps to the road and turns its gun, the others turn as a whole
      const want = crew.part === 'aim' ? way + wrap(look - way) * 0.35 : look;
      tank.heading += wrap(want - tank.heading) * (1 - Math.exp(-dt * 5));
      tank.aim += wrap(look - tank.heading - tank.aim) * (1 - Math.exp(-dt * 4));
      tank.kick *= Math.exp(-dt * 14);
    });
  }

  private fire(q: Squad, dt: number) {
    const task = this.tasks.get(q.slot);
    if (!task || Math.abs(q.to - q.s) > 0.12) return;
    const script = this.scripts.get(task.id);
    const writes = !!script && script.fired < script.text.length;
    if (writes) script.fired = Math.min(script.text.length, script.fired + script.rate * dt);
    // code that is written, a model that is still thinking, work that is being checked: how it ends nobody knows yet
    if (!writes && task.phase !== 'fighting' && task.phase !== 'testing') return;
    const { arms } = CREWS[q.kind];
    for (q.wait -= dt; q.wait <= 0; ) {
      if (q.burst <= 0) {
        q.burst = arms.burst;
        q.gun++;
      }
      this.shoot(q);
      const [fast, slow] = arms.rest;
      const rest = writes ? fast + (slow - fast) * 0.5 * (1 - script.rate / 420) : slow;
      q.wait += --q.burst > 0 ? arms.gap : rest * between(0.75, 1.25);
    }
  }

  private shoot(q: Squad) {
    const { muzzle, size, part, arms } = CREWS[q.kind];
    const tank = q.tanks[(q.gun + (arms.salvo ? q.burst : 0)) % q.tanks.length];
    const gun = part === 'aim' ? tank.heading + tank.aim : tank.heading;
    const unit = MACHINE * size;
    const side = between(-muzzle[2], muzzle[2]) * unit;
    const from: Vec3 = [tank.x + Math.cos(gun) * muzzle[0] * unit - Math.sin(gun) * side, tank.y + Math.sin(gun) * muzzle[0] * unit + Math.cos(gun) * side, tank.z + muzzle[1] * unit];
    const p = spots[q.slot];
    const u = fortSize(this.tasks.get(q.slot)?.level ?? p.level, q.slot);
    const r = u * SHIELD;
    let dir: Vec3;
    if (arms.steep) {
      const a = Math.atan2(tank.y - p.y, tank.x - p.x) + between(-0.5, 0.5);
      const up = between(...arms.steep);
      dir = [Math.cos(a) * Math.cos(up), Math.sin(a) * Math.cos(up), Math.sin(up)];
    } else dir = meets(from, [p.x + between(-0.6, 0.6) * u, p.y + between(-0.6, 0.6) * u, p.z + between(0.15, 0.95) * u], [p.x, p.y, p.z], r);
    const to: Vec3 = [p.x + dir[0] * r, p.y + dir[1] * r, p.z + dir[2] * r];
    const flight = between(...arms.flight) * clamp(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.1, 0.4, 1.3);
    this.shots.push(...from, this.clock, ...to, flight, arms.shot, between(...arms.bow), Math.random(), SHOT_COLOURS[q.kind]);
    this.coming.push({ at: this.clock + flight, slot: q.slot, dir, shot: arms.shot });
    tank.kick = 1;
    this.onEvent?.({ kind: 'fire', slot: q.slot, shot: arms.shot });
  }

  /** Shots that have arrived */
  private land() {
    this.coming = this.coming.filter((h) => {
      if (h.at > this.clock) return true;
      const shield = this.shields.get(h.slot);
      if (shield) {
        shield.hits.unshift(h);
        shield.hits.length = Math.min(8, shield.hits.length);
      }
      const place = this.places[h.slot];
      place.hit = Math.min(1, place.hit + 0.1);
      this.light.hit = Math.min(1, this.light.hit + 0.12);
      this.onEvent?.({ kind: 'hit', slot: h.slot, shot: h.shot });
      return false;
    });
  }

  private shield(dt: number) {
    for (const [slot, t] of this.tasks) {
      let s = this.shields.get(slot);
      if (isActive(t)) {
        if (!s) this.shields.set(slot, (s = { k: 0, to: 1, bad: 0, burst: 0, hits: [] }));
        const script = this.scripts.get(t.id);
        const written = script ? script.fired / Math.max(1, script.text.length) : 0;
        Object.assign(s, { to: 1 - 0.62 * Math.max(t.progress, written * 0.8), bad: 0, burst: 0 });
      }
      if (!s) continue;
      s.k = follow(s.k, s.to, s.to ? 4 : 2.2, dt);
      s.hits = s.hits.filter((h) => this.clock - h.at < 0.5);
      if (!s.to && s.k < 0.01) this.shields.delete(slot);
    }
  }
}
