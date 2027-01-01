/**
 * Which one thing the page is about right now, and the sentence about it in the bar.
 * Pure functions, so they can be tested.
 */
import type { OrderView, TaskView } from './campaign';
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

/** What happens right now, in one line */
export function saying({ running, planning, status, loading }: { running: TaskView | undefined; planning: OrderView | undefined; status: Status; /** The name of the model that is being loaded */ loading: string | null }): Saying {
  if (running?.asks) return { who: null, text: 'A command waits for your answer', tone: 'ask', since: null };
  if (running) {
    const [who, does] = WORK[running.phase ?? 'localize'] ?? WORK.localize;
    return { who, text: who === 'coder' && running.wrote ? `works on ${running.wrote}` : does, tone: 'busy', since: running.startedAt };
  }
  if (planning) return { who: 'cto', text: 'makes a plan', tone: 'busy', since: null };
  if (loading) return { who: null, text: `Loading ${loading}…`, tone: 'busy', since: null };
  if (status.running) return { who: null, text: 'Getting the model ready…', tone: 'busy', since: null };
  const reader = status.reviewing[0]?.by;
  if (reader) return { who: null, text: `${reader} reads the result`, tone: 'busy', since: null };
  return { who: null, text: 'The crew is free', tone: 'plain', since: null };
}
