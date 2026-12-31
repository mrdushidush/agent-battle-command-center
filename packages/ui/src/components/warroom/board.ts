/**
 * From the app's tasks and agents to what stands on the war room's table.
 * Pure functions: the same input always gives the same board.
 */
import type { Agent, Task } from '@abcc/shared';
import { MAX_LEVEL, PEAK, PLACE_COUNT, SLOT_COUNT, clamp, slotLevel } from './mountain';

/** What is happening to a task, as the war room shows it */
export type Phase = 'waiting' | 'moving' | 'fighting' | 'testing' | 'help' | 'taken' | 'lost';
export type SquadKind = 'coder' | 'qa' | 'cto';

export interface WarTask {
  id: string;
  title: string;
  level: number;
  phase: Phase;
  agentId: string | null;
  /** How far the agent is, 0 to 1 */
  progress: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface WarAgent {
  id: string;
  name: string;
  kind: SquadKind;
}

type Validation = Record<string, { status: string } | undefined>;

const time = (d: Date | string | null | undefined) => (d ? new Date(d).getTime() || null : null);
const busy = (p: Phase) => p !== 'waiting' && p !== 'taken' && p !== 'lost';

export const isActive = (t: WarTask) => busy(t.phase);

export function squadKind(agent: Pick<Agent, 'id' | 'type'>): SquadKind {
  if (agent.id.startsWith('cto')) return 'cto';
  return agent.type === 'coder' ? 'coder' : 'qa';
}

/** The router's complexity score if there is one, otherwise the priority */
export function taskLevel(task: Task): number {
  const { complexity, complexitySource } = task as Task & { complexity?: number | null; complexitySource?: string | null };
  // When a task ends, the server replaces its rating with one worked out from
  // how it went. The fortress keeps the level it was attacked at.
  if (complexitySource === 'actual' && ratings.has(task.id)) return ratings.get(task.id)!;
  const level = clamp(Math.round(complexity ?? task.priority ?? 5), 1, MAX_LEVEL);
  ratings.set(task.id, level);
  return level;
}
const ratings = new Map<string, number>();

export function taskPhase(task: Task, validation?: { status: string }): Phase {
  switch (task.status) {
    case 'assigned':
      return 'moving';
    case 'in_progress':
      return validation?.status === 'validating' ? 'testing' : 'fighting';
    case 'needs_human':
      return 'help';
    case 'completed':
      return validation?.status === 'validating' ? 'testing' : validation?.status === 'retrying' ? 'fighting' : 'taken';
    case 'failed':
    case 'aborted':
      return 'lost';
    default:
      return 'waiting';
  }
}

/**
 * The tasks that get a place on the mountain. There is room for 41: whatever is
 * being worked on, then what waits, then the newest results.
 */
export function selectTasks(tasks: readonly Task[], validation: Validation = {}): WarTask[] {
  const all = tasks.map((task) => ({
    created: time(task.createdAt) ?? 0,
    war: {
      id: task.id,
      title: task.title,
      level: taskLevel(task),
      phase: taskPhase(task, validation[task.id]),
      agentId: task.assignedAgentId,
      progress: clamp((task.currentIteration || 0) / (task.maxIterations || 10)),
      startedAt: time(task.assignedAt),
      finishedAt: time(task.completedAt),
    } satisfies WarTask,
  }));
  const rank = (t: WarTask) => (busy(t.phase) ? 0 : t.phase === 'waiting' ? 1 : 2);
  all.sort(
    (a, b) =>
      rank(a.war) - rank(b.war) ||
      (rank(a.war) === 2 ? (b.war.finishedAt ?? b.created) - (a.war.finishedAt ?? a.created) : a.created - b.created),
  );
  return all.slice(0, PLACE_COUNT).map((t) => t.war);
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

interface LogRow {
  taskId: string;
  action: string;
  actionInput: unknown;
}

/** The code an agent wrote in one step, if the step wrote any */
export function writtenCode(log: LogRow): { file: string; text: string } | null {
  if (!/write|edit|create/i.test(log.action)) return null;
  let input = log.actionInput;
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input);
    } catch {
      return null;
    }
  }
  if (!input || typeof input !== 'object') return null;
  const o = input as Record<string, unknown>;
  const text = [o.content, o.code, o.new_text, o.new_string, o.new_content].find((v) => typeof v === 'string' && v.trim());
  const file = [o.path, o.file_path, o.filename].find((v) => typeof v === 'string');
  return typeof text === 'string' ? { file: typeof file === 'string' ? file : '', text } : null;
}
