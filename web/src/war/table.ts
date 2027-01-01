/**
 * The battle on the table, fed by the log. The war room and the minimap both
 * show it, so a squad is at the same place in both.
 */
import { type Snapshot, current, onCut, onWritten, present, subscribe } from '../log/store';
import { type Written, isOver, isRunning } from '../log/campaign';
import { Battle } from './battle';
import { CREW, selectTasks } from './board';
import { type Contours, buildContours } from './contours';
import { type LandMesh, buildLand, buildTrees } from './land';
import { type Scatter, buildScatter } from './scatter';

export const battle = new Battle();
// for the scripts that take pictures of the room while somebody works on it
if (import.meta.env.DEV) Object.assign(globalThis, { battle });

/** A local model and these pictures share one graphics card, and the model comes first */
export function isModelBusy(): boolean {
  const { tasks, status, orders } = present();
  return tasks.some(isRunning) || (status.running && orders.some((o) => o.state === 'planning'));
}

/** Code from the past is on the wall at once; only new code is fired letter by letter */
function write({ task, file, text }: Written, old: boolean) {
  battle.write(String(task), file, text);
  const script = battle.scripts.get(String(task));
  const view = current().tasks.find((t) => t.id === task);
  if (script && (old || !view || isOver(view))) script.fired = script.text.length;
}

let users = 0;
let disconnect = () => {};

/** Keeps the battle up to date while at least one view shows it */
export function connectBattle(): () => void {
  if (users++ === 0) {
    let seen: Snapshot['tasks'] | null = null;
    const feed = () => {
      const { tasks, orders, live, status, replaying } = current();
      battle.planning = (status.running || replaying) && orders.some((o) => o.state === 'planning');
      // The past goes up in one piece. Shown bit by bit, every old battle would
      // be fought again each time the page is opened.
      if (!live || tasks === seen) return;
      seen = tasks;
      battle.update(selectTasks(tasks), CREW);
    };
    feed();
    const stops = [subscribe(feed), onWritten(write), onCut(() => battle.cut())];
    disconnect = () => stops.forEach((stop) => stop());
  }
  return () => {
    if (--users === 0) disconnect();
  };
}

let last = 0;
/** Moves the battle on. Every view calls this; time only passes once. */
export function stepBattle(now: number) {
  if (now - last < 8) return;
  battle.step(Math.min(0.1, (now - last) / 1000));
  last = now;
}

export interface Terrain {
  land: LandMesh;
  contours: Contours;
  trees: Float32Array;
  things: Scatter;
}
let terrain: Promise<Terrain> | null = null;

/** The land, worked out once in the background */
export function loadTerrain(): Promise<Terrain> {
  const here = (): Terrain => {
    const land = buildLand();
    const trees = buildTrees();
    return { land, contours: buildContours(land), trees, things: buildScatter(land, trees) };
  };
  return (terrain ??= new Promise((resolve) => {
    if (typeof Worker === 'undefined') return resolve(here());
    const worker = new Worker(new URL('./land.worker.ts', import.meta.url), { type: 'module' });
    const done = (t: Terrain) => {
      worker.terminate();
      resolve(t);
    };
    worker.onmessage = (e: MessageEvent<Terrain>) => done(e.data);
    worker.onerror = () => done(here());
  }));
}
