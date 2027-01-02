/**
 * From the campaign to what stands on the war room's table.
 * Pure functions: the same input always gives the same board.
 */
import { type OrderView, type TaskView, isRunning, isWon, workerOf } from '../log/campaign';

/** What is happening to a task, as the war room shows it */
export type Phase = 'waiting' | 'moving' | 'fighting' | 'testing' | 'paused' | 'help' | 'taken' | 'lost' | 'stopped';
export type SquadKind = 'scout' | 'coder' | 'qa' | 'cto';

export interface WarTask {
  id: string;
  title: string;
  level: number;
  /** False: nobody rated it, and `level` is only a guess */
  rated: boolean;
  phase: Phase;
  agentId: string | null;
  /** How far the crew is, 0 to 1 */
  progress: number;
  /** A check has said no in this try: how many steps ago, and at whose work. Everything broken was repaired then. */
  thrown: { since: number; by: string | null } | null;
  startedAt: number | null;
  finishedAt: number | null;
  createdAt: number;
}

export interface WarAgent {
  id: string;
  name: string;
  kind: SquadKind;
}

/**
 * The crew. Each of them is one part of an attempt, so a squad on the road
 * means that this part is running. The CTO plans missions, which comes later.
 */
export const CREW: readonly WarAgent[] = [
  { id: 'scout', name: 'Scout', kind: 'scout' },
  { id: 'coder', name: 'Coder', kind: 'coder' },
  { id: 'qa', name: 'QA', kind: 'qa' },
  { id: 'cto', name: 'CTO', kind: 'cto' },
];

/** The level of a task without a rating */
const UNRATED = 3;

const busy = (p: Phase) => p === 'moving' || p === 'fighting' || p === 'testing' || p === 'help';
export const isActive = (t: WarTask) => busy(t.phase);

export function taskPhase(task: TaskView): Phase {
  if (task.asks) return 'help';
  switch (task.state) {
    case 'deployed':
      return 'moving';
    case 'engaged':
      return task.phase === 'measure' || task.phase === 'judge' || task.phase === 'veto' ? 'testing' : 'fighting';
    case 'awaiting_orders':
      return 'help';
    case 'holding':
    case 'commandeered':
      return 'paused';
    case 'queued':
      return 'waiting';
    default:
      return isWon(task) ? 'taken' : task.state === 'failed' ? 'lost' : 'stopped';
  }
}

function progress(task: TaskView): number {
  if (task.phase === 'localize') return 0.1;
  if (task.phase === 'change') return Math.min(0.7, 0.2 + task.steps * 0.05);
  return task.phase ? 0.85 : 0;
}

export const warTask = (task: TaskView): WarTask => ({
  id: String(task.id),
  title: task.title,
  level: task.level ?? UNRATED,
  rated: task.level !== null,
  phase: taskPhase(task),
  agentId: workerOf(task),
  progress: progress(task),
  thrown: task.thrown && { since: task.steps - task.thrown.steps, by: task.thrown.by },
  startedAt: task.startedAt,
  finishedAt: task.finishedAt,
  createdAt: task.createdAt,
});

/** When something happened to it last */
const touched = (t: TaskView) => t.finishedAt ?? t.startedAt ?? t.createdAt;

/**
 * Whose mission is on the table: the order that is being watched again, or the one somebody looks
 * at, or the one at work, or the last one. Null: there has never been an order.
 */
export function orderOnTable(tasks: readonly TaskView[], orders: readonly OrderView[], looked: number | null, watched: number | null): number | null {
  if (watched !== null) return watched;
  const task = tasks.find((t) => t.id === looked) ?? tasks.find(isRunning);
  if (task) return task.order;
  const planning = orders.find((o) => o.state === 'planning');
  if (planning) return planning.id;
  let [last, when]: [number | null, number] = [null, -Infinity];
  for (const t of tasks) if (touched(t) >= when) [last, when] = [t.order, touched(t)];
  for (const o of orders) if ((o.startedAt ?? 0) >= when) [last, when] = [o.id, o.startedAt ?? 0];
  return last;
}

/** The targets of a mission. What the operator stopped or threw away is neither won nor lost, and is no target. */
export const selectTasks = (tasks: readonly TaskView[], order: number | null): WarTask[] => tasks.filter((t) => t.order === order && taskPhase(t) !== 'stopped').map(warTask);
