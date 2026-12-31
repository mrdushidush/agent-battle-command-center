/**
 * One battle for the whole app. The war room and the map both show it, so a
 * squad is at the same place in both.
 */
import { useUIStore } from '../../store/uiState';
import { Battle } from './battle';
import { type WarAgent, selectTasks, squadKind, writtenCode } from './board';
import { type Contours, buildContours } from './contours';
import { type LandMesh, buildLand } from './mountain';

type State = ReturnType<typeof useUIStore.getState>;

export const battle = new Battle();
/** Which model worked on a task, as far as the log says */
export const models = new Map<string, string>();

export const warAgents = (agents: State['agents']): WarAgent[] =>
  agents.filter((a) => a.status !== 'offline').map((a) => ({ id: a.id, name: a.name, kind: squadKind(a) }));

/** A local model and these pictures share one graphics card, and the model comes first */
export const isLocalModelBusy = ({ tasks, agents }: Pick<State, 'tasks' | 'agents'>) =>
  tasks.some((t) => t.status === 'in_progress' && agents.find((a) => a.id === t.assignedAgentId)?.type === 'coder');

let users = 0;
let disconnect = () => {};
let lastLog: string | null = null;

function feed(state: State, before?: State) {
  if (!before || state.tasks !== before.tasks || state.agents !== before.agents || state.validationStatus !== before.validationStatus) {
    battle.update(selectTasks(state.tasks, state.validationStatus), warAgents(state.agents));
  }
  if (!before || state.executionLogs !== before.executionLogs) {
    const logs = state.executionLogs;
    for (const log of logs.slice(logs.findIndex((l) => l.id === lastLog) + 1)) {
      if (log.modelUsed) models.set(log.taskId, log.modelUsed);
      const code = writtenCode(log);
      if (code) battle.write(log.taskId, code.file, code.text);
    }
    lastLog = logs[logs.length - 1]?.id ?? null;
  }
}

/** Keeps the battle up to date while at least one view shows it */
export function connectBattle(): () => void {
  if (users++ === 0) {
    feed(useUIStore.getState());
    disconnect = useUIStore.subscribe(feed);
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
}
let terrain: Promise<Terrain> | null = null;

/** The mountain, worked out once in the background */
export function loadTerrain(): Promise<Terrain> {
  const here = (): Terrain => {
    const land = buildLand();
    return { land, contours: buildContours(land) };
  };
  return (terrain ??= new Promise((resolve) => {
    if (typeof Worker === 'undefined') return resolve(here());
    const worker = new Worker(new URL('./mountain.worker.ts', import.meta.url), { type: 'module' });
    const done = (t: Terrain) => {
      worker.terminate();
      resolve(t);
    };
    worker.onmessage = (e: MessageEvent<Terrain>) => done(e.data);
    worker.onerror = () => done(here());
  }));
}
