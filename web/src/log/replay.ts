/**
 * Watching an order again. The log has every moment of it, so a replay is the
 * same page with an older end of the log, and nothing is recorded for it.
 */
import type { Logged } from './events';

/** A wait longer than this is cut short: nothing happens in it */
export const LONGEST_WAIT = 4000;

export interface Run {
  title: string;
  /** Its first and its last event, as places in the list of events */
  from: number;
  to: number;
  /** When each of these events comes, in milliseconds from the start, with the long waits cut */
  moments: number[];
}

/**
 * What of the log belongs to an order, from the moment its first task began:
 * there is nothing to see of a plan. `id` is its mission, or a task that was
 * given without an order.
 */
export function runOf(log: readonly Logged[], id: number): Run | null {
  const tasks = new Set<number>();
  const attempts = new Set<number>();
  let mission = 0;
  let title = '';
  let from = -1;
  let to = -1;
  log.forEach(({ seq, event }, i) => {
    if (seq === id && event.kind === 'mission_created') mission = id;
    if (seq === id && 'title' in event) title = event.title;
    if (event.kind === 'task_created' && (seq === id || event.mission === mission)) tasks.add(seq);
    if (event.kind === 'attempt_started' && tasks.has(event.task)) attempts.add(seq);
    const of = 'task' in event ? tasks.has(event.task) : 'mission' in event ? event.mission === mission : 'attempt' in event && (attempts.has(event.attempt) || event.attempt === mission);
    if (!of) return;
    // the crew is sent out a moment before the attempt
    if (from < 0 && (event.kind === 'attempt_started' || (event.kind === 'task_transitioned' && event.to.state === 'deployed'))) from = i;
    // accepted days later is no part of the fight
    if (from >= 0 && event.kind !== 'change_landed') to = i;
  });
  if (from < 0) return null;
  const moments = [0];
  for (let i = from + 1; i <= to; i++) moments.push(moments[i - from - 1] + Math.min(LONGEST_WAIT, Math.max(0, log[i].at_ms - log[i - 1].at_ms)));
  return { title, from, to, moments };
}

/** How many of its events have come by this moment */
export function comeBy(run: Run, at: number): number {
  let low = 0;
  let high = run.moments.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (run.moments[middle] <= at) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The time on the clock back then. In a wait that was cut, the clock runs faster. */
export function clockAt(log: readonly Logged[], run: Run, at: number): number {
  const n = Math.min(comeBy(run, at), run.moments.length - 1);
  const before = log[run.from + n - 1].at_ms;
  const wait = run.moments[n] - run.moments[n - 1];
  return wait > 0 ? before + ((at - run.moments[n - 1]) / wait) * (log[run.from + n].at_ms - before) : before;
}
