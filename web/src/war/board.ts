/**
 * From the campaign to what stands on the war room's table.
 * Pure functions: the same input always gives the same board.
 */
import { type TaskView, isOver, isRunning, isWon } from '../log/campaign';
import { MAX_LEVEL, PEAK, PLACE_COUNT, SLOT_COUNT, slotLevel } from './mountain';

/** What is happening to a task, as the war room shows it */
export type Phase = 'waiting' | 'moving' | 'fighting' | 'testing' | 'paused' | 'help' | 'taken' | 'lost' | 'stopped';
export type SquadKind = 'scout' | 'coder' | 'qa' | 'cto';

export interface WarTask {
  id: string;
  title: string;
  level: number;
  /** False: nobody rated it, and `level` is only a size for the fortress */
  rated: boolean;
  phase: Phase;
  agentId: string | null;
  /** How far the crew is, 0 to 1 */
  progress: number;
  startedAt: number | null;
  finishedAt: number | null;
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

/** The size of a fortress whose task has no rating */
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

/** Who is at work on a task right now */
export function workerOf(task: TaskView): SquadKind | null {
  if (!isRunning(task)) return null;
  if (task.phase === 'change') return 'coder';
  return task.phase === null || task.phase === 'localize' ? 'scout' : 'qa';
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
  startedAt: task.startedAt,
  finishedAt: task.finishedAt,
});

/**
 * The tasks that get a place on the land. There is room for 41: whatever is
 * being worked on, then what waits, then the newest results. What the operator
 * stopped or threw away is neither won nor lost, and has no base.
 */
export function selectTasks(tasks: readonly TaskView[]): WarTask[] {
  const rank = (t: TaskView) => (isOver(t) ? 2 : t.state === 'queued' ? 1 : 0);
  return tasks
    .filter((t) => taskPhase(t) !== 'stopped')
    .sort((a, b) => rank(a) - rank(b) || (isOver(a) ? (b.finishedAt ?? 0) - (a.finishedAt ?? 0) : a.id - b.id))
    .slice(0, PLACE_COUNT)
    .map(warTask);
}

/**
 * Gives every task a slot: easy ones at the foot, hard ones near the top, the
 * first level 10 task on the peak. A task that has a slot keeps it. New tasks
 * are laid out together, so that a harder one never ends up below an easier one.
 */
export function assignSlots(tasks: readonly WarTask[], before: ReadonlyMap<string, number> = new Map()): Map<string, number> {
  const slots = new Map<string, number>();
  const taken = new Set<number>();
  const put = (t: WarTask, slot: number) => {
    slots.set(t.id, slot);
    taken.add(slot);
  };
  for (const t of tasks) {
    const slot = before.get(t.id);
    if (slot !== undefined && !taken.has(slot)) put(t, slot);
  }
  let fresh = tasks.filter((t) => !slots.has(t.id));
  const hardest = fresh.find((t) => t.level === MAX_LEVEL);
  if (hardest && !taken.has(PEAK)) put(hardest, PEAK);
  const free = Array.from({ length: SLOT_COUNT }, (_, i) => i).filter((i) => !taken.has(i));
  fresh = fresh.filter((t) => !slots.has(t.id));
  // the peak takes a lesser task only when everything else is full
  if (fresh.length > free.length && !taken.has(PEAK)) free.push(PEAK);
  fresh = fresh.slice(0, free.length).sort((a, b) => a.level - b.level);

  // The cheapest way to put the tasks, in order, on the free slots, in order.
  // best[i][j]: the first i tasks on the first j slots
  const best = [new Array<number>(free.length + 1).fill(0)];
  for (let i = 1; i <= fresh.length; i++) {
    const row = new Array<number>(free.length + 1).fill(Infinity);
    for (let j = i; j <= free.length; j++) {
      const wrongLevel = Math.abs(slotLevel(free[j - 1]) - fresh[i - 1].level);
      row[j] = Math.min(row[j - 1], best[i - 1][j - 1] + wrongLevel * SLOT_COUNT + j / free.length);
    }
    best.push(row);
  }
  for (let i = fresh.length, j = free.length; i > 0; j--) {
    if (best[i][j] === best[i][j - 1]) continue;
    put(fresh[--i], free[j - 1]);
  }
  return slots;
}
