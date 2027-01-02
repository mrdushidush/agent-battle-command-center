/**
 * The battle on the table, fed by the log. The war room and the minimap both
 * show it, so a squad is at the same place in both. One order is one mission:
 * it has a fortress of its own, and only its tasks are on the table.
 */
import { type Snapshot, allEvents, current, onCut, onNews, onWritten, present, subscribe, taskOf, watchedOrder } from '../log/store';
import { type Written, isOver } from '../log/campaign';
import type { Logged } from '../log/events';
import { stepOf } from '../log/step';
import { Battle } from './battle';
import { CREW, orderOnTable, selectTasks, warTask } from './board';
import { type Terrain, buildTerrain } from './terrain';
import { type Theatre, makeTheatre } from './theatre';

/** The fortress that stands there before anybody has given an order */
const FIRST = 2;
export const battle = new Battle(makeTheatre(FIRST));

/** Code from the past is on the wall at once; only new code is written there letter by letter, and fired about */
function write({ task, file, text }: Written, old: boolean) {
  battle.write(String(task), file, text);
  const script = battle.scripts.get(String(task));
  const view = current().tasks.find((t) => t.id === task);
  if (script && (old || !view || isOver(view))) script.fired = script.text.length;
}

/** What the crew does step by step: it looks, it writes, it tries the tests */
function hear(news: readonly Logged[]) {
  for (const { event } of news) {
    const step = stepOf(event);
    const task = step && 'attempt' in event ? taskOf(event.attempt) : undefined;
    if (step && task !== undefined) battle.act(String(task), step);
  }
}

// ---------- the land of each mission
/** A fortress with its land, as soon as both are there */
export interface Stage {
  theatre: Theatre;
  terrain: Terrain;
}
let stage: Stage | null = null;
const watchers = new Set<(s: Stage) => void>();
/** Calls this for the land on the table, and for every other one that comes after it */
export function onStage(tell: (s: Stage) => void): () => void {
  if (stage) tell(stage);
  watchers.add(tell);
  return () => void watchers.delete(tell);
}

/** The last few, for the way back. Each is 20 MB, so not all of them. */
const KEPT = 3;
const lands = new Map<number, Promise<Terrain>>();

/** The land of a mission, worked out in the background */
function terrainOf(seed: number): Promise<Terrain> {
  let land = lands.get(seed);
  lands.delete(seed);
  land ??= new Promise<Terrain>((resolve) => {
    const here = () => resolve(buildTerrain(makeTheatre(seed)));
    if (typeof Worker === 'undefined') return here();
    const worker = new Worker(new URL('./land.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<Terrain>) => {
      worker.terminate();
      resolve(e.data);
    };
    worker.onerror = () => {
      worker.terminate();
      here();
    };
    worker.postMessage(seed);
  });
  lands.set(seed, land);
  for (const old of lands.keys()) if (lands.size > KEPT) lands.delete(old);
  return land;
}

/** Every order has its own fortress, and no two projects have the same ones in the same order */
export function seedOf(order: number | null, started: number): number {
  if (order === null) return FIRST;
  let h = (order ^ Math.floor(started / 1000)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  return 1 + ((h ^ (h >>> 16)) >>> 0) % 999983;
}

/** The land that is on its way to the table */
let coming: number | null = null;
function prepare(seed: number) {
  if (stage?.theatre.seed === seed) {
    coming = null;
    return true;
  }
  if (coming === seed) return false;
  coming = seed;
  void terrainOf(seed).then((terrain) => {
    if (coming !== seed) return;
    coming = null;
    const theatre = battle.theatre.seed === seed ? battle.theatre : makeTheatre(seed);
    // the fortress and its land change in the same moment
    battle.enter(theatre);
    stage = { theatre, terrain };
    for (const tell of watchers) tell(stage);
    feed(true);
  });
  return false;
}

// ---------- what is on it
/** The task that the page tells about: the table shows its order */
let looked: number | null = null;
/** Where the camera should go as soon as it can. Undefined: nowhere */
let wanted: number | null | undefined;
let pointed = true;

/** Puts the mission of this task on the table; null: whatever is at work, or was last */
export function showOrderOf(task: number | null) {
  if (looked === task) return;
  looked = task;
  if (users) feed(true);
}

/** Brings the camera to the target of a task; null shows all of the land. `byHand`: somebody asked for it, so it stays there for a while */
export function lookAt(task: number | null, byHand = true) {
  wanted = task;
  pointed = byHand;
  settle();
}
function settle() {
  if (wanted === undefined || coming !== null) return;
  const slot = wanted === null ? -1 : battle.slots.get(String(wanted));
  if (slot === undefined) return;
  wanted = undefined;
  battle.lookAt(slot, pointed);
}

/** For the scripts that take pictures: this fortress and no other */
let only: number | undefined;

/** The order whose mission is on the table */
let mission: number | null = null;
export const missionNow = () => current().orders.find((o) => o.id === mission);

let users = 0;
let seen: Snapshot['tasks'] | null = null;
function feed(again = false) {
  const { tasks, orders, live, status, replaying } = current();
  // The past goes up in one piece. Shown bit by bit, every old battle would
  // be fought again each time the page is opened.
  if (!live) return;
  const order = orderOnTable(tasks, orders, looked, watchedOrder());
  const ready = prepare(only ?? seedOf(order, allEvents()[0]?.at_ms ?? 0));
  const atWork = ready && (status.running || replaying);
  battle.planning = atWork && orders.some((o) => o.state === 'planning' && o.id === order);
  battle.looking = atWork && tasks.some((t) => t.order === order && t.talk?.state === 'thinking');
  if (!ready) return;
  // not before its land is there: until then the table shows the one before, and the wall tells about that
  mission = order;
  if (tasks === seen && !again) return;
  seen = tasks;
  // also the tasks that a replay has not come to yet: each has the same target all the time
  const all = present().tasks.filter((t) => t.order === order);
  battle.update(selectTasks(tasks, order), CREW, all.map(warTask));
  settle();
}

/** So long the room waits for the log before it shows a land without any order */
const PATIENCE = 1500;
let disconnect = () => {};

/** Keeps the battle up to date while at least one view shows it */
export function connectBattle(): () => void {
  if (users++ === 0) {
    seen = null;
    feed();
    const timer = setTimeout(() => stage || coming !== null || prepare(FIRST), PATIENCE);
    const stops = [subscribe(() => feed()), onWritten(write), onNews(hear), onCut(() => battle.cut()), () => clearTimeout(timer)];
    disconnect = () => stops.forEach((stop) => stop());
  }
  return () => {
    if (--users === 0) disconnect();
  };
}

let last = 0;
/** Moves the battle on. Every view calls this; time only passes once. */
export function stepBattle(now: number) {
  if (now - last < 1) return;
  battle.step(Math.min(0.1, (now - last) / 1000));
  last = now;
}

// for the scripts that take pictures of the room while somebody works on it
if (import.meta.env.DEV)
  Object.assign(globalThis, {
    battle,
    stage: (seed: number) => {
      only = seed;
      feed(true);
    },
  });
