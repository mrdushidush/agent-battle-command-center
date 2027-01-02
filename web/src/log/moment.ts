/**
 * Which one thing the page is about right now, and the sentence about it in the bar.
 * Pure functions, so they can be tested.
 */
import { type OrderView, type TaskView, isReady } from './campaign';
import type { Status } from './events';

export interface Saying {
  /** The member of the crew it is about: the name is written in their colour */
  who: 'scout' | 'coder' | 'qa' | 'cto' | null;
  text: string;
  tone: 'plain' | 'ask' | 'busy';
  /** When it began, for the clock */
  since: number | null;
}

const WORK: Record<string, [NonNullable<Saying['who']>, string]> = {
  localize: ['scout', 'looks around'],
  change: ['coder', 'writes the code'],
  measure: ['qa', 'runs the tests'],
  judge: ['qa', 'reads the change'],
  veto: ['qa', 'looks for tricks'],
};

/** How long the page stays with a task that has just ended, in milliseconds: as long as its base burns */
export const STAY = 5000;

/** The task that ended a moment ago, while nobody has done anything with it yet */
export const justEnded = (tasks: readonly TaskView[], now: number): TaskView | undefined =>
  tasks.findLast((t) => (isReady(t) || t.state === 'failed') && t.finishedAt !== null && now - t.finishedAt < STAY);

/** The task that was at work last, when it stands still now: paused, stopped, or waiting for an answer. The page stays with it until somebody closes it. */
export const leftStanding = (tasks: readonly TaskView[], last: number | null): TaskView | undefined =>
  tasks.find((t) => t.id === last && (t.state === 'holding' || t.state === 'awaiting_orders' || t.state === 'aborted'));

/** An order that can't go on before the operator has answered */
export const waitsForAnswer = (orders: readonly OrderView[]): OrderView | undefined => orders.findLast((o) => o.state === 'asks' || o.state === 'planned');

/** The task of the last talk with the CTO that is not over */
export const talkedAbout = (tasks: readonly TaskView[]): TaskView | undefined => {
  const all = tasks.filter((t) => t.talk);
  return all.reduce<TaskView | undefined>((last, t) => (last && last.talk!.turn > t.talk!.turn ? last : t), undefined);
};

/** The task whose whole order QA reads right now */
export const readWhole = (tasks: readonly TaskView[], status: Status): TaskView | undefined => (status.running ? tasks.findLast((t) => t.whole?.state === 'reading') : undefined);

interface Now {
  running: TaskView | undefined;
  planning: OrderView | undefined;
  /** The stuck task that somebody talks about with the CTO */
  talk?: TaskView | undefined;
  /** The last task of an order that QA reads as a whole */
  whole?: TaskView | undefined;
  /** An order that waits for an answer */
  open: OrderView | undefined;
  /** How the task ended that has just ended, in one word */
  ended: string | null;
  /** The task that was left standing and is still open on the page */
  left: TaskView | undefined;
  /** A task is paused */
  held: boolean;
  status: Status;
  /** The name of the model that is being loaded */
  loading: string | null;
}

/** What happens right now, in one line */
export function saying({ running, planning, talk, whole, open, ended, left, held, status, loading }: Now): Saying {
  if (running?.asks) return { who: null, text: 'A command waits for your answer', tone: 'ask', since: null };
  if (running) {
    const [who, does] = WORK[running.phase ?? 'localize'] ?? WORK.localize;
    return { who, text: who === 'coder' && running.wrote ? `works on ${running.wrote}` : does, tone: 'busy', since: running.startedAt };
  }
  if (planning) return { who: 'cto', text: 'makes a plan', tone: 'busy', since: null };
  if (talk?.talk?.state === 'thinking' && status.running) return { who: 'cto', text: 'finds out what went wrong', tone: 'busy', since: null };
  if (ended) return { who: null, text: ended, tone: 'busy', since: null };
  if (whole) return { who: 'qa', text: 'reads the whole order', tone: 'busy', since: null };
  if (loading) return { who: null, text: `Loading ${loading}…`, tone: 'busy', since: null };
  if (status.running) return { who: null, text: 'Getting the model ready…', tone: 'busy', since: null };
  const reader = status.reviewing[0]?.by;
  if (reader) return { who: null, text: `${reader} reads the result`, tone: 'busy', since: null };
  if (open) return { who: null, text: open.state === 'asks' ? 'The CTO has a question for you' : 'A plan waits for your answer', tone: 'ask', since: null };
  if (talk?.talk?.state === 'answered') return { who: null, text: 'The CTO has answered you', tone: 'ask', since: null };
  if (left?.state === 'awaiting_orders') return { who: null, text: 'The crew waits for your answer', tone: 'ask', since: null };
  if (left?.state === 'aborted') return { who: null, text: 'Stopped', tone: 'plain', since: null };
  if (held) return { who: null, text: 'Paused', tone: 'ask', since: null };
  return { who: null, text: 'The crew is free', tone: 'plain', since: null };
}
