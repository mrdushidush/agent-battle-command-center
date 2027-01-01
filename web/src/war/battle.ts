/**
 * What moves in the war room: squads on the road, shots, shields, light and the
 * camera. No WebGL and no React here, so all of it can be tested.
 */
import { DEPTH, LAND_EDGE, type Vec3, clamp } from './land';
import { type SquadKind, type WarAgent, type WarTask, isActive } from './board';
import { type Aim, type Front, SHIELD, type Theatre, UNIT, assignTargets, fronts, makeTheatre } from './theatre';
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
  /** Where it is along the way, where it goes, and how fast */
  s: number;
  to: number;
  v: number;
  /** Its camp: how far along the way, and how far beside it */
  home: number;
  side: number;
  slot: number;
  idle: number;
  /** Seconds until the next shot, how many are left of this burst, and whose turn it is */
  wait: number;
  burst: number;
  gun: number;
  /** 0 on the ground, 1 in the air */
  air: number;
  /** How much it flies around the fortress instead of along the way */
  round: number;
  tanks: Tank[];
}
/** dir: from the middle of what is attacked to where it meets the shield */
export interface Hit { at: number; dir: Vec3; shot: Shot }
/** `over`: what it protects right now: first the guns outside, then the wall, then the target */
export interface Shield { k: number; to: number; bad: number; burst: number; hits: Hit[]; over: Aim }
export interface Ray { slot: number; t: number; colour: Vec3 }
export interface Wave { x: number; y: number; r: number; k: number; v: number }
/**
 * How a room frames the land: how large all of it is, how near the camera goes, and where a target
 * stands on the table. And where its camera stands: how far from the middle of the table, in the
 * measure of the land, and how steeply it looks down.
 */
export interface Frame { overview: number; close: number; x: number; y: number; reach: number; tilt: number }
/** The road and the tanks against the map, whose 1 is half the table's width */
export const TANK_SCALE = 0.72;
/** How far the land is lifted over the glass, so that rivers and hollows lie on it and not under it */
const GROUND = -1.3 * UNIT;
/** `turn` and `tilt` in radians; tilt is measured against the camera of the room. `out`: 0 is the table in its room, 1 the open field */
export interface Camera { turn: number; tilt: number; out: number; x: number; y: number; z: number; zoom: number }
/** How low and how steep a hand can tilt the land */
const LOWEST = 0.13;
const STEEPEST = 1.53;
/** A hand that only turns the land also moves a little up and down. Only more than this leaves the table. */
const SLACK = 0.07;
/** The code of one task: how much of it is on the wall so far. While it is written, the crew fires. */
export interface Script { file: string; text: string; fired: number; rate: number }
export type BattleEvent = { kind: 'taken' | 'lost'; slot: number } | { kind: 'fire' | 'hit'; slot: number; shot: Shot };

interface Place { taken: number; lost: number; hit: number; toTaken: number; toLost: number }
const untouched = (): Place => ({ taken: 0, lost: 0, hit: 0, toTaken: 0, toLost: 0 });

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

const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

const HOLD_AFTER_HAND = 20;
/** The fastest drive, in the land's measure a second: a tank is two UNIT long */
const FASTEST = 0.3;
/** From here on a squad fires */
const CLOSE = 0.06;
/** How far an attack has come when this part of the crew is at work on it */
const STAGE: Record<string, number> = { coder: 1, qa: 2 };
const MINT: Vec3 = [0.03, 1.1, 0.6];
const PINK: Vec3 = [1.2, 0.05, 0.35];

export class Battle {
  clock = 0;
  /** The fortress on the table */
  theatre: Theatre;
  /** Seconds since it went up */
  since = 99;
  tasks = new Map<number, WarTask>();
  slots = new Map<string, number>();
  /** Goes up when the fortresses have to be built again */
  revision = 0;
  /** One for each target of the fortress */
  places: Place[] = [];
  /** For each piece of the fortress: whose target it belongs to, or -1, and how far it is shot to pieces */
  of: Int16Array = new Int16Array(0);
  beaten = new Float32Array(0);
  private fronts = new Map<number, Front>();
  /** How far each task has come: 1 when the scouts are through, 2 when the code is written. It never goes back. */
  private readonly reached = new Map<string, number>();
  /** Explosions that no shot has made, for the renderer */
  blasts: { x: number; y: number; z: number; size: number }[] = [];
  readonly squads = new Map<string, Squad>();
  readonly shields = new Map<number, Shield>();
  readonly scripts = new Map<string, Script>();
  rays: Ray[] = [];
  waves: Wave[] = [];
  /** Shots since the renderer last looked */
  shots: number[] = [];
  frame: Frame = { overview: 0.86, close: 2.6, x: 0.16, y: -0.06, reach: 2.16, tilt: 0.61 };
  readonly camera: Camera = { turn: 0, tilt: 0, out: 0, x: 0, y: 0, z: GROUND, zoom: 0.86 };
  readonly aim: Camera = { turn: 0, tilt: 0, out: 0, x: 0, y: 0, z: GROUND, zoom: 0.86 };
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

  private hand = 0;
  /** How far up or down the hand has tilted the land, with the slack */
  private wish = 0;
  /** The camera goes along with what is attacked, until a hand moves the land */
  private follows = false;
  /** Somebody put the camera where it is, so only a fight takes it from there */
  private placed = false;
  private held = 0;
  private started = false;
  /** Which targets are taken by a task */
  private claimed = '';
  /** Which target each task of the order has got */
  private given: ReadonlyMap<string, number> = new Map();
  private coming: (Hit & { slot: number; over: Aim })[] = [];
  /** How often the story jumped to another moment */
  cuts = 0;

  constructor(theatre = makeTheatre(2)) {
    this.theatre = theatre;
    this.build();
  }
  get spots() {
    return this.theatre.spots;
  }

  /** Another order: its fortress goes up, and nothing of the last one carries over */
  enter(theatre: Theatre) {
    this.cut();
    this.theatre = theatre;
    this.since = 0;
    this.squads.clear();
    this.build();
    this.slots = new Map();
    this.hovered = -1;
    this.lookAt(-1);
    this.revision++;
  }

  private build() {
    this.places = this.spots.map(untouched);
    this.beaten = new Float32Array(this.theatre.pieces.length);
    this.reached.clear();
    this.claimed = '';
    this.given = new Map();
    this.share([]);
  }

  /** Which piece belongs to which target */
  private share(taken: readonly number[]) {
    const { of, fronts: all } = fronts(this.theatre, taken);
    this.of = of;
    this.fronts = all;
  }

  /** How many shots are in the air */
  get inFlight() {
    return this.coming.length;
  }

  /** The page jumps to another moment: what comes next stands there at once, and nothing of this moment carries over */
  cut() {
    this.tasks = new Map();
    this.scripts.clear();
    this.shields.clear();
    Object.assign(this, { rays: [], waves: [], coming: [], blasts: [], started: false });
    this.reached.clear();
    this.beaten.fill(0);
    this.cuts++;
    this.shots.length = 0;
    Object.assign(this.light, { alarm: 0, hit: 0 });
    this.ripple = { slot: -1, t: 9 };
    for (const squad of this.squads.values()) Object.assign(squad, { slot: -1, s: squad.home, to: squad.home, v: 0, idle: 99, burst: 0 });
  }

  /**
   * Takes over the newest state of the app. `order`: all tasks the order ever had, also those that
   * a replay has not come to yet, so that each of them has the same target at every moment.
   */
  update(tasks: readonly WarTask[], agents: readonly WarAgent[], order: readonly WarTask[] = tasks) {
    // as soon as somebody has begun, nobody moves any more, whatever is added or rated later
    const begun = order.some((t) => t.startedAt !== null || t.agentId !== null);
    const slots = assignTargets(order, this.spots, begun ? this.given : undefined);
    this.given = slots;
    const claimed = [...slots.values()].sort((a, b) => a - b).join();
    if (claimed !== this.claimed) {
      this.claimed = claimed;
      this.share([...slots.values()]);
    }
    const next = new Map<number, WarTask>();
    for (const t of tasks) {
      const slot = slots.get(t.id);
      if (slot === undefined) continue;
      next.set(slot, t);
      const stage = t.phase === 'taken' ? 2 : (STAGE[t.agentId ?? ''] ?? 0);
      if (stage > (this.reached.get(t.id) ?? 0)) this.reached.set(t.id, stage);
    }
    let rebuilt = next.size !== this.tasks.size;
    for (const [slot, t] of next) {
      const was = this.tasks.get(slot);
      const same = was?.id === t.id;
      if (!same || was.level !== t.level) rebuilt = true;
      if (!same) this.places[slot] = untouched();
      const done = t.phase === 'taken' || t.phase === 'lost';
      const fresh = same && was.phase !== t.phase;
      if (done && fresh) this.finish(slot, t.phase === 'taken');
      else if (done && !same) this.mark(slot, t.phase === 'taken'); // was already over when we first saw it
      else if (!done && (fresh || !same)) this.mark(slot, null);
    }
    // a replay goes back to before a task was there: then its place is empty again
    this.places.forEach((p, slot) => {
      if (!next.has(slot)) Object.assign(p, untouched());
    });
    for (const slot of this.shields.keys()) if (!next.has(slot)) this.shields.delete(slot);
    for (const id of this.scripts.keys()) if (!tasks.some((t) => t.id === id)) this.scripts.delete(id);
    this.slots = new Map([...slots].filter(([id, slot]) => next.get(slot)?.id === id));
    this.tasks = next;
    if (rebuilt) this.revision++;
    if (this.focus >= 0 && !next.has(this.focus)) this.lookAt(-1);
    if (this.hovered >= 0 && !next.has(this.hovered)) this.hovered = -1;
    this.updateSquads(agents);
    // whatever has happened already lies in ruins at once
    if (!this.started) this.theatre.pieces.forEach((_, i) => (this.beaten[i] = this.wrecked(i) ? 1 : 0));
    this.started = true;
  }

  /** Whether the crew has got past this piece */
  private wrecked(piece: number) {
    const slot = this.of[piece];
    const task = this.tasks.get(slot);
    if (!task) return false;
    if (task.phase === 'taken') return this.theatre.pieces[piece].armed || this.theatre.pieces[piece].kind === 'gate';
    const front = this.fronts.get(slot);
    const stage = this.reached.get(task.id) ?? 0;
    return !!front && ((stage >= 1 && front.first.includes(piece)) || (stage >= 2 && front.second.includes(piece)));
  }

  /** What this squad attacks: the scouts the guns outside, the coder the wall, and whoever comes after them the target */
  private aimOf(q: Squad): Aim | null {
    const front = this.fronts.get(q.slot);
    if (!front) return null;
    if (q.kind === 'scout') return (this.reached.get(this.tasks.get(q.slot)?.id ?? '') ?? 0) < 1 ? front.guns : front.wall;
    return q.kind === 'coder' && (this.reached.get(this.tasks.get(q.slot)?.id ?? '') ?? 0) < 2 ? front.wall : front.target;
  }

  /** What is under attack there right now, or the target itself */
  under(slot: number): Aim {
    const squad = [...this.squads.values()].find((q) => q.slot === slot);
    return (squad && this.aimOf(squad)) ?? this.spots[slot];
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
        const camp = this.theatre.camps[i % this.theatre.camps.length];
        squad = { id: agent.id, kind: agent.kind, s: camp.s, to: camp.s, v: 0, home: camp.s, side: camp.side, slot: -1, idle: 99, wait: 0, burst: 0, gun: 0, air: 0, round: 0, tanks: Array.from({ length: CREWS[agent.kind].count }, () => ({ x: 0, y: 0, z: 0, heading: 0, aim: 0, kick: 0 })) };
        this.squads.set(agent.id, squad);
        this.drive(squad, 9);
        for (const tank of squad.tanks) tank.aim = 0;
      }
      const slot = [...this.tasks].find(([, t]) => t.agentId === agent.id && isActive(t))?.[0] ?? -1;
      if (slot === squad.slot) {
        const aim = this.aimOf(squad);
        if (aim && this.tasks.get(slot)?.phase !== 'lost') squad.to = aim.s;
        return;
      }
      // whoever hands a task on makes room at once, and does not stay to watch
      const next = this.tasks.get(squad.slot);
      squad.idle = slot < 0 && next && isActive(next) ? 99 : 0;
      squad.slot = slot;
      if (slot >= 0) {
        squad.to = this.aimOf(squad)?.s ?? squad.home;
        if (!this.started) squad.s = squad.to; // the page was opened in the middle of a fight
      }
    });
  }

  private finish(slot: number, taken: boolean) {
    const spot = this.spots[slot];
    this.mark(slot, taken);
    this.places[slot].hit = 1.4;
    this.waves.push({ x: spot.x, y: spot.y, r: 0.03, k: taken ? 1.5 : 0.8, v: 0.42 });
    if (this.waves.length > 3) this.waves.shift();
    const shield = this.shields.get(slot);
    if (shield) Object.assign(shield, { to: 0, bad: taken ? 0 : 1, burst: taken ? 1 : 0, over: taken ? spot : shield.over });
    this.rays = this.rays.filter((r) => r.slot !== slot);
    this.rays.push({ slot, t: 0, colour: taken ? MINT : PINK });
    if (taken) this.ripple = { slot, t: 0 };
    else {
      this.light.alarm = 1;
      const squad = [...this.squads.values()].find((q) => q.slot === slot);
      if (squad) squad.to = Math.max(squad.home, squad.s - 0.2); // the squad falls back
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
  /** The camera is not on the whole land as the table shows it */
  get away() {
    return this.focus >= 0 || this.aim.zoom > this.frame.overview * 1.01 || this.aim.out > 0 || Math.abs(wrap(this.aim.turn)) > 0.02;
  }
  /** The land fills the screen, and the room is gone */
  get outside() {
    return this.aim.out > 0;
  }

  /** Brings the camera to this target; -1 shows all of the land */
  lookAt(slot: number, byHand = false) {
    this.placed = byHand || (this.placed && slot === this.focus);
    this.focus = slot;
    if (byHand) this.hand = HOLD_AFTER_HAND;
    this.held = 0;
    this.follows = slot >= 0;
    if (slot < 0) Object.assign(this.aim, { x: 0, y: 0, zoom: this.nearest(this.aim.tilt) });
    else {
      this.aim.zoom = Math.max(this.frame.close, this.nearest(this.aim.tilt));
      this.trackFocus();
    }
  }

  /** Back from the field to the table in the room, with all of the land on it */
  toTable() {
    Object.assign(this.aim, { tilt: 0, out: 0, turn: Math.round(this.camera.turn / (2 * Math.PI)) * 2 * Math.PI });
    this.wish = 0;
    this.lookAt(-1, true);
  }

  /** Keeps what is attacked where the panel on the left doesn't cover it */
  private trackFocus() {
    const { x, y } = this.under(this.focus);
    const { zoom, turn } = this.aim;
    const [u, v] = [this.frame.x / zoom, this.frame.y / zoom];
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    Object.assign(this.aim, this.inside(x - (u * c + v * s), y - (-u * s + v * c), zoom));
  }

  /** The smallest picture of the land: from low down one has to be nearer, or one would look at it from outside */
  private nearest(tilt: number) {
    return this.frame.overview + (1.9 - this.frame.overview) * (1 - smooth(0.2, 0.62, this.frame.tilt + tilt));
  }

  /** The nearest middle of the view from which the land still fills nearly all of the table */
  private inside(x: number, y: number, zoom: number) {
    const room = this.aim.out > 0 ? 0.62 : Math.max(0, LAND_EDGE - this.frame.overview / zoom);
    const far = Math.hypot(x, y / (this.aim.out > 0 ? 1 : DEPTH + (1 - DEPTH) * Math.abs(Math.sin(this.aim.turn))));
    const k = far > room ? room / far : 1;
    return { x: x * k, y: y * k };
  }

  /** The visitor moves the land with the mouse */
  panBy(dx: number, dy: number) {
    const to = this.inside(this.camera.x + dx, this.camera.y + dy, this.aim.zoom);
    Object.assign(this.aim, to);
    Object.assign(this.camera, to);
    this.byHand();
  }

  /** The visitor turns the land, or looks at it from above or from the side. That leads out of the room. */
  turnBy(turn: number, tilt: number) {
    this.aim.turn += turn;
    this.camera.turn += turn;
    const { tilt: own } = this.frame;
    this.wish = clamp(this.wish + tilt, LOWEST - own - SLACK, STEEPEST - own + SLACK);
    const beyond = Math.abs(this.wish) > SLACK ? this.wish - Math.sign(this.wish) * SLACK : 0;
    if (beyond) this.aim.out = 1;
    if (this.aim.out) this.aim.tilt = beyond;
    this.aim.zoom = Math.max(this.aim.zoom, this.nearest(this.aim.tilt));
    if (this.follows && this.focus >= 0) this.trackFocus();
    this.hand = HOLD_AFTER_HAND;
    this.placed = true;
  }

  zoomBy(factor: number) {
    const least = this.nearest(this.aim.tilt);
    const zoom = clamp(this.aim.zoom * factor, least, this.aim.out ? 7 : 3.4);
    this.aim.zoom = zoom;
    const far = zoom <= least && !this.aim.out;
    if (!far && this.follows && this.focus >= 0) this.trackFocus();
    else Object.assign(this.aim, far ? { x: 0, y: 0 } : this.inside(this.aim.x, this.aim.y, zoom));
    if (far) this.follows = false;
    this.hand = HOLD_AFTER_HAND;
    this.placed = true;
  }

  private byHand() {
    this.hand = HOLD_AFTER_HAND;
    this.placed = true;
    this.follows = false;
  }

  private direct(dt: number) {
    this.hand = Math.max(0, this.hand - dt);
    this.held = Math.max(0, this.held - dt);
    if (this.follows && this.focus >= 0) this.trackFocus();
    if (this.hand > 0 || this.held > 0) return;
    // only to where somebody is at work: a task that waits for the operator may wait for days
    const busy = (t?: WarTask) => !!t?.agentId && isActive(t);
    if (busy(this.tasks.get(this.focus))) {
      if (!this.follows) this.lookAt(this.focus);
      return;
    }
    const fight = [...this.tasks].find(([, t]) => busy(t))?.[0];
    if (fight !== undefined) this.lookAt(fight);
    else if (!this.placed && this.focus >= 0) this.lookAt(-1);
  }

  /** Moves the camera to where it should be, and never into a mountain */
  private moveCamera(dt: number) {
    const [c, a] = [this.camera, this.aim];
    for (const k of ['x', 'y', 'zoom'] as const) c[k] = follow(c[k], a[k], 2.1, dt);
    for (const k of ['turn', 'tilt'] as const) c[k] = follow(c[k], a[k], a.out ? 9 : 3.2, dt);
    c.out = a.out ? Math.min(1, c.out + dt * 1.9) : Math.max(0, c.out - dt * 1.7);
    const { reach, tilt } = this.frame;
    const over = (x: number, y: number) => this.theatre.height(x, y);
    c.z = follow(c.z, GROUND + (a.out ? Math.max(-0.01, over(c.x, c.y)) - GROUND : 0), 3, dt);
    if (c.out < 0.05) return;
    for (let i = 0; i < 24; i++) {
      const angle = tilt + c.tilt;
      const [far, high] = [(reach * Math.cos(angle)) / c.zoom, (reach * Math.sin(angle)) / c.zoom];
      if (c.z + high > over(c.x - far * Math.sin(c.turn), c.y - far * Math.cos(c.turn)) + 2.2 * UNIT) break;
      c.tilt += 0.03;
    }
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

    this.since += dt;
    this.moveCamera(dt);
    this.theatre.pieces.forEach((p, i) => {
      if (this.beaten[i] >= 1 || !this.wrecked(i)) return;
      // one after the other, and each with a blast
      if (this.beaten[i] === 0) {
        if (Math.random() > dt * 5) return;
        this.blasts.push({ x: p.x, y: p.y, z: p.z + 0.5 * p.size, size: p.size * between(0.75, 1.15) });
      }
      this.beaten[i] = Math.min(1, this.beaten[i] + dt * 2.2);
    });
    if (this.blasts.length > 64) this.blasts.length = 0; // nobody is drawing them

    this.places.forEach((p, i) => {
      p.taken = follow(p.taken, p.toTaken, 5, dt);
      p.lost = follow(p.lost, p.toLost, 5, dt);
      p.hit *= Math.exp(-dt * 3.2);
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

  /** Where a machine is that drives at this point of the way, so far beside its middle: in its camp, on the road, or close together in the gate */
  private lane(q: Squad, s: number, side: number): [number, number] {
    const { way, gate } = this.theatre;
    const [a, b] = [way(s), way(s + 0.008)];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const narrow = 1 - 0.42 * Math.exp(-(((s - gate) / (4 * UNIT)) ** 2));
    const off = side * narrow + q.side * (1 - smooth(0, 7 * UNIT, s - q.home + 2.5 * UNIT));
    return [a[0] - ((b[1] - a[1]) / long) * off, a[1] + ((b[0] - a[0]) / long) * off];
  }

  private drive(q: Squad, dt: number) {
    const { length, height, spots } = this.theatre;
    q.idle = q.slot < 0 ? q.idle + dt : 0;
    const looks = this.planning && q.kind === 'cto' && q.slot < 0;
    if (q.slot < 0 && q.idle > 8) q.to = q.home;
    q.v = follow(q.v, clamp((q.to - q.s) * 2.4, -FASTEST, FASTEST), 9, dt);
    q.s = clamp(q.s + q.v * Math.min(dt, 0.1), 0, length);
    const enemy = q.slot >= 0 && Math.abs(q.to - q.s) < CLOSE ? this.aimOf(q) : null;
    const crew = CREWS[q.kind];
    q.air = follow(q.air, crew.air && (looks || q.slot >= 0 || Math.abs(q.to - q.s) > 0.02) ? 1 : 0, 1.6, dt);
    const heart = spots[spots.length - 1];
    q.tanks.forEach((tank, j) => {
      const s = q.s - ((j >> 1) * 0.05 + (j === 4 ? 0.004 : 0)) * TANK_SCALE;
      const side = j === 4 ? 0 : (j % 2 ? 0.017 : -0.017) * TANK_SCALE * (1 + q.air);
      let [x, y] = this.lane(q, s, side);
      const [fx, fy] = this.lane(q, s + 0.01, side);
      let along = Math.atan2(fy - y, fx - x);
      if (crew.air) {
        // while the CTO plans, its helicopters fly around the fortress and look at it from all sides
        q.round = follow(q.round, looks ? 1 : 0, 0.35, dt / q.tanks.length);
        const a = this.clock * 0.2 + j * 0.24;
        const far = (0.36 + 0.04 * Math.sin(this.clock * 0.13 + j)) * q.round;
        x += (heart.x + Math.cos(a) * far - x) * q.round;
        y += (heart.y + Math.sin(a) * far - y) * q.round;
        if (q.round > 0.3) along = a + Math.PI / 2 + 0.25;
      }
      tank.x = x;
      tank.y = y;
      tank.z = height(x, y) + 0.0004 + q.air * (crew.air + 0.05 * q.round + 0.003 * Math.sin(this.clock * 1.7 + j * 2.1));
      const way = q.v < -0.05 ? along + Math.PI : along;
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
    if (!task || Math.abs(q.to - q.s) > CLOSE) return;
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
    const unit = UNIT * size;
    const side = between(-muzzle[2], muzzle[2]) * unit;
    const from: Vec3 = [tank.x + Math.cos(gun) * muzzle[0] * unit - Math.sin(gun) * side, tank.y + Math.sin(gun) * muzzle[0] * unit + Math.cos(gun) * side, tank.z + muzzle[1] * unit];
    const p = this.aimOf(q);
    if (!p) return;
    const u = p.size;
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
    this.coming.push({ at: this.clock + flight, slot: q.slot, dir, shot: arms.shot, over: p });
    tank.kick = 1;
    this.onEvent?.({ kind: 'fire', slot: q.slot, shot: arms.shot });
  }

  /** Shots that have arrived */
  private land() {
    this.coming = this.coming.filter((h) => {
      if (h.at > this.clock) return true;
      const shield = this.shields.get(h.slot);
      if (shield?.over === h.over) {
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
        if (!s) this.shields.set(slot, (s = { k: 0, to: 1, bad: 0, burst: 0, hits: [], over: this.under(slot) }));
        const script = this.scripts.get(t.id);
        const written = script ? script.fired / Math.max(1, script.text.length) : 0;
        const over = this.under(slot);
        if (s.over === over) Object.assign(s, { to: 1 - 0.62 * Math.max(t.progress, written * 0.8), bad: 0, burst: 0 });
        else if (s.k > 0.05) Object.assign(s, { to: 0, burst: 1 }); // this one is broken: the next one goes up over what comes next
        else Object.assign(s, { over, k: 0, hits: [] });
      }
      if (!s) continue;
      s.k = follow(s.k, s.to, s.to ? 4 : 2.2, dt);
      s.hits = s.hits.filter((h) => this.clock - h.at < 0.5);
      if (!s.to && s.k < 0.01 && !isActive(t)) this.shields.delete(slot);
    }
  }
}
