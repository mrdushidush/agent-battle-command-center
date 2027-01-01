/**
 * Why a try came to nothing, in one sentence for people who don't program. It
 * is made from what was measured, so it also works for logs whose questions
 * were written for programmers.
 */
import type { TaskView } from './campaign';
import type { AttemptOutcome } from './events';

/** The operator stopped it, or the program ended under it. Whoever goes on from there is on the same try. The Rust side is `was_cut_short`. */
export const cutShort = ({ why }: AttemptOutcome) => why?.why === 'cancelled' || (why?.why === 'engine_error' && why.detail === 'orphaned by restart');

const UNTESTED = 'Nothing could test the work, so nobody knows if it is right.';
const WHY: Record<string, string> = {
  budget_exhausted: 'The crew was not done after as many steps as one try may have.',
  truncated_at_cap: 'The model thought for so long that no answer came.',
  reasoning_runaway: 'The model thought for so long that no answer came.',
  said_nothing: 'The model gave no answer.',
  context_overflow: 'The task got longer than the model can keep in mind.',
  failed_before_running: 'The code does not build, so nothing could be tested.',
  timeout: 'The tests were still running when their time was up.',
  engine_error: 'The connection to the model broke off.',
  no_checker_for_artifact: UNTESTED,
  nothing_to_run: UNTESTED,
  checker_not_on_host: UNTESTED,
  spawn_failed: UNTESTED,
};

/** One sentence about how a try ended, or nothing when there is none for it */
export function endedWords({ outcome, rung, detail, why }: AttemptOutcome, count?: { run: number; failed: number } | null): string {
  if (outcome === 'success') return '';
  if (rung === 'structural') return 'The crew says it is done, but it has changed nothing.';
  if (rung === 'acceptance') return count?.failed ? `${count.failed} of ${count.run} tests fail.` : 'The tests fail.';
  if (rung === 'standard') return "The work breaks the project's own rules.";
  // the same check also finds out whether it builds at all
  if (rung === 'veto') return detail?.startsWith('the tree does not build') ? 'The code does not build.' : 'Something in it looks like a trick to get past the tests.';
  if (why && cutShort({ outcome, why })) return why.why === 'cancelled' ? '' : 'ABCC was closed in the middle of it.';
  return WHY[why?.why ?? ''] ?? '';
}

/** The rest of a question stands in the story, next to the buttons */
export const firstSentence = (text: string) => /^.*?[.?!:](?=\s|$)/.exec(text)?.[0].replace(/:$/, '.') ?? text.split('\n')[0];

/** Why this task waits for a person */
export function stuckWords({ ended, tests, tries, question }: Pick<TaskView, 'ended' | 'tests' | 'tries' | 'question'>): string {
  const why = (ended && endedWords(ended, tests)) || firstSentence(question) || 'It needs your answer.';
  return tries > 1 ? `${why} That was try ${tries}.` : why;
}
