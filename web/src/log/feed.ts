/**
 * What happened to a task, line by line, in words. Folded from the same events
 * as the campaign, so the lines are the same live and after a reload.
 */
import { type TaskView, onlyChecks } from './campaign';
import type { AttemptPhase, Control, Finding, Logged, Spent } from './events';
import { plainText, sentences } from './sentences';
import { endedWords } from './stuck';

export interface Line {
  seq: number;
  at: number;
  kind: 'part' | 'step' | 'say' | 'check' | 'you' | 'ask' | 'end';
  text: string;
  /** What is behind a click: the output of a command, the code of a change */
  more: string;
  /** Null when there is nothing to pass or fail, or nobody could tell */
  ok: boolean | null;
  /** Only looking: nothing to notice */
  quiet?: boolean;
}

const PART: Record<AttemptPhase, string> = {
  localize: 'Scout looks around',
  change: 'Coder gets to work',
  measure: 'QA runs the checks',
  veto: 'QA looks for tricks',
  judge: 'QA reads the change',
};

/** What each check says when it passes, when it fails, and its name when it could not run */
export const CHECK: Record<string, [string, string, string]> = {
  structural: ['The change is there and in one piece', 'There is no change that could be used', 'The look at the change'],
  acceptance: ['The tests pass', 'The tests fail', 'The tests'],
  standard: ["It follows the project's own rules", "It breaks the project's own rules", "The project's own rules"],
  veto: ['No tricks found', 'Something in it looks like a trick', 'The look for tricks'],
};

const YOU: Record<Exclude<Control['control'], 'redirect'>, string> = {
  pause: 'You pressed Pause',
  halt: 'You stopped this try and kept its work',
  kill: 'You pressed Stop',
  resume: 'You pressed Continue',
  close: 'You said that it is done',
};

const cut = (text: string) => {
  const end = text.indexOf('\n');
  return end < 0 ? [text, ''] : [text.slice(0, end), text.slice(end + 1)];
};

/** "6 of 6 passed", from what cargo, pytest and the others print; empty when it is not there */
export function testCount(output: string): string {
  const sum = (word: string) => [...output.matchAll(new RegExp(`(\\d+) ${word}`, 'g'))].reduce((all, m) => all + Number(m[1]), 0);
  const [passed, failed] = [sum('passed'), sum('failed')];
  return passed + failed === 0 ? '' : failed ? `${failed} of ${passed + failed} failed` : `${passed} of ${passed} passed`;
}

export const TESTS = /\b(cargo (test|t)|pytest|unittest|go test|vitest|jest|(npm|pnpm|yarn)( run)? test)\b/;
const BUILDS = /\b(cargo (check|build|clippy)|tsc|go (build|vet)|(npm|pnpm|yarn)( run)? build)\b/;

/** "49 s, $0.01". Nothing about money when nobody is billed. */
export function spentText({ ms, micro_dollars }: Spent): string {
  const seconds = Math.round(ms / 1000);
  const time = seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
  return micro_dollars === undefined ? time : `${time}, $${(micro_dollars / 1e6).toFixed(micro_dollars < 10_000 ? 3 : 2)}`;
}

/** "2 serious, 1 small" */
export function countText(findings: readonly Finding[]): string {
  const serious = findings.filter((f) => f.serious).length;
  const small = findings.length - serious;
  return [serious && `${serious} serious`, small && `${small} small`].filter(Boolean).join(', ');
}

type Said = Pick<Line, 'text' | 'more'> & { quiet?: boolean };

/** What the tools answer, in words. The first line of an answer is its summary. */
function step(tool: string, output: string, ok: boolean | null, ran: boolean): Said {
  const [first, more] = cut(output);
  const read = /^(.+) lines (\d+)-(\d+) of (\d+)$/.exec(first);
  if (read) {
    const all = read[2] === '1' && read[3] === read[4];
    return { text: `Read ${read[1]}${all ? '' : `, lines ${read[2]} to ${read[3]}`}`, more, quiet: true };
  }
  const list = /^(\d+) entr\w+ under (\S+)/.exec(first);
  if (list) return { text: `Looked into ${list[2] === '.' ? 'the project' : list[2]}`, more: more || first, quiet: true };
  const wrote = /^(edited|created|replaced) (.+?)(?:: | \(\d)/.exec(first);
  if (wrote) return { text: `${wrote[1] === 'created' ? 'Wrote' : 'Changed'} ${wrote[2]}`, more: more.replace(/^lines \d+-\d+ now read:\n/, '') };
  if (first.startsWith('abcc: duplicate tool result')) return { text: 'Looked at the same thing again', more: '', quiet: true };
  if (/^(?:bash: )?there is no folder /.test(first)) return { text: 'Looked for a folder that is not there', more: output, quiet: true };
  if (/^(?:\w+: )?the operator said no to this command/.test(first)) return { text: 'It did not run, because you said no', more: output, quiet: true };
  const missed = /^(?:edit_file|write_file|apply_patch): (?:([^:\s]+): )?/.exec(first);
  if (missed && !ran) return { text: `The change${missed[1] ? ` to ${missed[1]}` : ''} did not fit. It tries again.`, more: output };
  const command = /^\$ (.+)$/.exec(first)?.[1];
  if (command && ok !== null) {
    if (TESTS.test(command)) return { text: `${ok ? 'The tests pass' : 'The tests fail'}${testCount(more) && `: ${testCount(more)}`}`, more: output };
    if (BUILDS.test(command)) return { text: ok ? 'The code builds' : 'The code does not build yet', more: output };
    return { text: `Ran ${command}${ok ? '' : ' (it failed)'}`, more: output };
  }
  return { text: first || tool.replaceAll('_', ' '), more };
}

/** The reviewer answers in a fixed form; everybody else in sentences */
function said(text: string): string {
  try {
    // the Rust side is `Review` in `crates/abcc-gate/src/judge.rs`
    const { assessment, findings } = JSON.parse(text) as { assessment?: string; findings?: { at?: string; defect?: string }[] };
    if (assessment) return [assessment, ...(findings ?? []).map((f) => `- ${f.defect ?? JSON.stringify(f)}${f.at ? ` (${f.at})` : ''}`)].join('\n');
  } catch {
    /* sentences */
  }
  return text.trim();
}

/** The CTO answers in a fixed form as well */
const isForm = (text: string) => /^\s*\{\s*"/.test(text) && /"(questions|tasks|to_the_operator)"\s*:/.test(text);

/** A report can be long. Its beginning is enough in the feed, the rest is behind a click. */
const SHORT = 180;
function report(text: string): { text: string; more: string } {
  if (text.length <= SHORT && text.split('\n').length <= 3) return { text: plainText(text), more: '' };
  // a heading, or a line that only announces a list, says less than what comes after it
  const lines = text.split('\n').map(plainText);
  const first = sentences(text).find((s) => s.length > 40) ?? lines.find((l, i) => l && !l.endsWith(':') && !/^\s*#/.test(text.split('\n')[i])) ?? lines[0];
  return { text: first.length > SHORT ? `${first.slice(0, SHORT).trimEnd()}…` : first, more: text };
}

const foundText = (findings: readonly Finding[]) => (findings.length ? `Found ${countText(findings)}` : 'Found nothing wrong');
const findingText = (f: Finding) => `${f.serious ? 'Serious' : 'Small'}: ${f.problem}${f.place && ` (${f.place})`}${f.shows && `\n${f.shows}`}`;
/** What the crew is told when the operator sends the work back with these */
export const pointsOf = (findings: readonly Finding[]) => findings.map((f, i) => `${i + 1}. ${f.place && `${f.place}: `}${f.problem}${f.shows && `\n   ${f.shows}`}`).join('\n');

/** How a task comes to rest. Waiting for the operator has its own line, with the question. */
const REST: Record<string, [string, boolean | null]> = {
  accomplished: ['Won: every check passed', true],
  failed: ['Lost', false],
  holding: ['Paused. The work so far is kept.', null],
};

/** Adds what this event has to say, if anything. `of`: the task it happened to, before and after it. */
export function tell(feed: Line[], { seq, at_ms, event }: Logged, of?: { task: TaskView; before: TaskView }) {
  const add = (kind: Line['kind'], text: string, more = '', ok: boolean | null = null) => feed.push({ seq, at: at_ms, kind, text, more, ok });
  switch (event.kind) {
    case 'attempt_started':
      if (onlyChecks(event)) break;
      if (of?.before.cut != null) add('part', 'The crew goes on from there');
      else if (of && of.task.tries > 1) add('part', `Try ${of.task.tries}`);
      break;
    case 'mission_phase_entered':
      if (event.phase === 'plan') add('part', 'CTO reads the repository');
      break;
    case 'order_given':
      add('you', `You ordered: ${event.text}`);
      break;
    case 'plan_asked':
      add('ask', event.questions.map((q) => q.text).join('\n'));
      break;
    case 'plan_replied':
      add('you', event.text ? `You said: ${event.text}` : 'You let it try again');
      break;
    case 'plan_made':
      add('end', `The plan: ${event.tasks.length === 1 ? '1 task' : `${event.tasks.length} tasks`}`, event.tasks.map((t, i) => `${i + 1}. ${t.title}`).join('\n'), true);
      break;
    case 'plan_failed':
      add('end', 'There is no plan', event.why, false);
      break;
    case 'attempt_phase_entered':
      add('part', PART[event.phase]);
      break;
    case 'tool_call_ended': {
      const ok = event.unmeasured ? false : event.exit === null ? null : event.exit === 0;
      const { text, more, quiet } = step(event.tool, event.output ?? '', ok, !event.unmeasured);
      feed.push({ seq, at: at_ms, kind: 'step', text, more: more.trimEnd(), ok, ...(quiet && { quiet }) });
      break;
    }
    case 'model_call_ended':
      // Nobody should think that a change was reviewed when the reviewer said nothing.
      if (event.finish.content_empty) add('say', 'Thought for too long and gave no answer.');
      else if (event.finish.finish === 'truncated') add('say', 'The model broke off in the middle.');
      break;
    case 'claim_recorded':
      // a plan and an answer are events of their own
      if (event.claim.text.trim() && !isForm(event.claim.text)) {
        // in a talk these are the CTO's notes, and the answer is what counts
        if (of?.task.talk) {
          feed.push({ seq, at: at_ms, kind: 'step', text: 'Made notes about it', more: event.claim.text.trim(), ok: null, quiet: true });
          break;
        }
        const { text, more } = report(said(event.claim.text));
        add('say', text, more);
      }
      break;
    case 'phase_ended':
      if (event.by === 'Commandos' && feed.at(-1)?.kind === 'part') add('say', 'Gave no answer, so nobody has reviewed this.');
      break;
    case 'rung_recorded': {
      const { outcome } = event;
      const [good, bad, name] = CHECK[outcome.rung] ?? [outcome.rung, outcome.rung, outcome.rung];
      if (outcome.outcome === 'measured') {
        const { run = 0, failed = 0 } = outcome.counts ?? {};
        const count = !run ? '' : failed ? `: ${failed} of ${run} failed` : `: ${run} of ${run} passed`;
        add('check', (outcome.exit === 0 ? good : bad) + count, outcome.detail, outcome.exit === 0);
      } else add('check', `${name} could not run (${outcome.why.why.replaceAll('_', ' ')})`);
      break;
    }
    case 'checked_before': {
      const { outcome } = event;
      // the same question as `Outcome::fault` in Rust
      const failed = outcome.outcome === 'measured' ? outcome.exit !== 0 : outcome.why.why === 'failed_before_running';
      if (failed) add('check', 'The same check fails without this work, too', outcome.outcome === 'measured' ? outcome.detail : outcome.why.detail);
      break;
    }
    case 'permission_asked':
      add('ask', `Asked to run: ${event.command}`);
      break;
    case 'permission_answered': {
      const at = feed.findLastIndex((l) => l.seq === event.asked);
      const command = feed[at]?.text.replace('Asked to run: ', '') ?? 'the command';
      const line: Line = { seq, at: at_ms, kind: 'you', text: `You ${event.allowed ? 'allowed' : 'refused'}: ${command}`, more: '', ok: event.allowed };
      if (at >= 0) feed.splice(at, 1);
      feed.push(line);
      break;
    }
    case 'model_call_started':
      if (of?.task.talk?.state === 'thinking' && of.before.talk?.state === 'waiting') add('part', 'CTO reads the work');
      break;
    case 'talk_said':
      add('you', event.text ? `You to the CTO: ${event.text}` : of?.before.talk ? 'You asked the CTO once more' : 'You asked the CTO what went wrong');
      break;
    case 'talk_answered':
      if (of?.before.talk?.turn !== event.turn) break;
      add('say', `CTO: ${plainText(event.text)}`);
      if (event.proposal) add('ask', 'The CTO wants to tell the crew something', event.proposal);
      break;
    case 'talk_failed':
      if (of?.before.talk?.turn === event.turn) add('end', 'The CTO gave no answer', event.why, false);
      break;
    case 'talk_closed':
      add('you', 'You left the talk');
      break;
    case 'control_requested':
      if (event.control.control === 'redirect' && event.control.prompt === of?.before.talk?.proposal) {
        add('you', 'You agreed, and the crew goes on with that', event.control.prompt);
        break;
      }
      add('you', event.control.control === 'redirect' ? `You said: ${event.control.prompt}` : YOU[event.control.control]);
      break;
    case 'attempt_ended': {
      const { outcome, rung, why, detail } = event.outcome;
      if (outcome === 'success' || why?.why === 'cancelled') break;
      const words = endedWords(event.outcome, of?.task.tests) || `This try ended: ${(rung ?? why?.why ?? outcome).replaceAll('_', ' ')}`;
      add('end', words, detail ?? why?.detail ?? '', false);
      break;
    }
    case 'operator_prompted': {
      // why it stopped stands in the line before this one, and a short question stands for itself
      const short = report(event.question);
      if (short.more) add('ask', 'It waits for you now.', event.question);
      else add('ask', short.text);
      break;
    }
    case 'task_transitioned': {
      const { to } = event;
      if (to.state === 'aborted') {
        const byHand = 'reason' in to && to.reason.reason === 'completed_by_operator';
        // work that passed and was turned down, or that nobody finished
        add('end', byHand ? 'Accepted by you' : event.from?.state === 'accomplished' ? 'You turned it down' : 'Stopped', '', byHand);
      } else if (to.state === 'holding' && ((event.from && event.from.state !== 'engaged') || of?.before.ordered === 'redirect')) {
        // on its way back to work, with the words that were just said
      } else if (REST[to.state]) add('end', REST[to.state][0], '', REST[to.state][1]);
      break;
    }
    case 'review_asked':
      add('part', `${event.by} reads the work`, [`Sent: ${event.files.join(', ') || 'the change'} (${Math.ceil(event.bytes / 1000)} KB in all)`, event.left_out?.length && `Too long to send whole: ${event.left_out.join(', ')}`].filter(Boolean).join('\n'));
      break;
    case 'review_made': {
      const { findings, verdict, spent } = event;
      add('say', verdict, [`${foundText(findings)} (${spentText(spent)})`, ...findings.map(findingText)].join('\n\n'), findings.every((f) => !f.serious));
      break;
    }
    case 'whole_asked':
      add('part', 'QA reads the whole order');
      break;
    case 'whole_read':
      if (event.why) add('end', `QA has no report on the whole order: ${event.why}`);
      else add('say', event.verdict, [foundText(event.findings), ...event.findings.map(findingText)].join('\n\n'), event.findings.every((f) => !f.serious));
      break;
    case 'review_failed':
      add('end', `Nobody reviewed it: ${event.why}`);
      break;
    case 'sent_back':
      add('part', `Back to the crew, with what ${event.by} found`, event.points);
      break;
    case 'change_landed':
      add('end', `Accepted: it is commit ${event.change.slice(0, 7)} now`, '', true);
      break;
  }
}
