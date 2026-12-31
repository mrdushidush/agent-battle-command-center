/**
 * What happened to a task, line by line, in words. Folded from the same events
 * as the campaign, so the lines are the same live and after a reload.
 */
import type { AttemptPhase, Control, Logged } from './events';

export interface Line {
  seq: number;
  at: number;
  kind: 'part' | 'step' | 'say' | 'check' | 'you' | 'ask' | 'end';
  text: string;
  /** What is behind a click: the output of a command, the code of a change */
  more: string;
  /** Null when there is nothing to pass or fail, or nobody could tell */
  ok: boolean | null;
}

const PART: Record<AttemptPhase, string> = {
  localize: 'Scout looks around',
  change: 'Coder gets to work',
  measure: 'QA runs the checks',
  veto: 'QA looks for tricks',
  judge: 'QA reads the change',
};

const CHECK: Record<string, string> = {
  structural: 'The change is there and in one piece',
  acceptance: 'Tests',
  standard: "The project's own rules",
  veto: 'No tricks found',
};

const YOU: Record<Exclude<Control['control'], 'redirect'>, string> = {
  pause: 'You pressed Pause',
  halt: 'You stopped this try and kept its work',
  kill: 'You pressed Stop',
  resume: 'You pressed Continue',
};

const cut = (text: string) => {
  const end = text.indexOf('\n');
  return end < 0 ? [text, ''] : [text.slice(0, end), text.slice(end + 1)];
};

/** What the tools answer, said shorter. The first line of an answer is its summary. */
function step(tool: string, output: string): { text: string; more: string } {
  const [first, more] = cut(output);
  const read = /^(.+) lines (\d+)-(\d+) of (\d+)$/.exec(first);
  if (read) {
    const all = read[2] === '1' && read[3] === read[4];
    return { text: `Read ${read[1]}${all ? '' : `, lines ${read[2]} to ${read[3]}`}`, more };
  }
  const list = /^(\d+) entr\w+ under (\S+)/.exec(first);
  if (list) return { text: `Looked into ${list[2] === '.' ? 'the project' : list[2]}: ${list[1]} files and folders`, more };
  const wrote = /^(edited|created|replaced) (.+?)(?:: | \(\d)/.exec(first);
  if (wrote) return { text: `${wrote[1] === 'created' ? 'Wrote' : 'Changed'} ${wrote[2]}`, more: more.replace(/^lines \d+-\d+ now read:\n/, '') };
  return { text: first || tool.replaceAll('_', ' '), more };
}

/** The reviewer answers in a fixed form; everybody else in sentences */
function said(text: string): string {
  try {
    const { assessment, findings } = JSON.parse(text) as { assessment?: string; findings?: { what?: string; claim?: string }[] };
    if (assessment) return [assessment, ...(findings ?? []).map((f) => `- ${f.what ?? f.claim ?? JSON.stringify(f)}`)].join('\n');
  } catch {
    /* sentences */
  }
  return text.trim();
}

/** A report can be long. Its beginning is enough in the feed, the rest is behind a click. */
const SHORT = 180;
function report(text: string): { text: string; more: string } {
  if (text.length <= SHORT && text.split('\n').length <= 3) return { text, more: '' };
  // a heading, or a line that only announces a list, says less than what comes after it
  const lines = text.split('\n').map((l) => l.replace(/^[#>\s]+|[*`]{1,3}/g, '').trim());
  const first = lines.find((l, i) => l && !l.endsWith(':') && !/^#/.test(text.split('\n')[i]))?.replace(/^[-*] /, '') ?? lines[0];
  return { text: first.length > SHORT ? `${first.slice(0, SHORT).trimEnd()}…` : first, more: text };
}

/** The question is written for a log. What stopped the work is in it, and that is what matters here. */
function asked(question: string): string {
  const said = question.split('what the check said:')[1]?.trim().split('\n')[0];
  return said ? `It stopped and needs your answer. The check said: ${said}` : report(question).text;
}

/** How a task comes to rest. Waiting for the operator has its own line, with the question. */
const REST: Record<string, [string, boolean | null]> = {
  accomplished: ['Won: every check passed', true],
  failed: ['Lost', false],
  holding: ['Paused. The work so far is kept.', null],
};

/** Adds what this event has to say, if anything. `tries` counts the task's attempts so far. */
export function tell(feed: Line[], { seq, at_ms, event }: Logged, tries: number) {
  const add = (kind: Line['kind'], text: string, more = '', ok: boolean | null = null) => feed.push({ seq, at: at_ms, kind, text, more, ok });
  switch (event.kind) {
    case 'attempt_started':
      if (tries > 1) add('part', `Try ${tries}`);
      break;
    case 'attempt_phase_entered':
      add('part', PART[event.phase]);
      break;
    case 'tool_call_ended': {
      const { text, more } = step(event.tool, event.output ?? '');
      add('step', text, more.trimEnd(), event.unmeasured ? false : event.exit === null ? null : event.exit === 0);
      break;
    }
    case 'model_call_ended':
      // Nobody should think that a change was reviewed when the reviewer said nothing.
      if (event.finish.content_empty) add('say', 'Thought for too long and gave no answer.');
      else if (event.finish.finish === 'truncated') add('say', 'The model broke off in the middle.');
      break;
    case 'claim_recorded':
      if (event.claim.text.trim()) {
        const { text, more } = report(said(event.claim.text));
        add('say', text, more);
      }
      break;
    case 'rung_recorded': {
      const { outcome } = event;
      const name = CHECK[outcome.rung] ?? outcome.rung;
      if (outcome.outcome === 'measured') add('check', name, outcome.detail, outcome.exit === 0);
      else add('check', `${name}: could not be checked (${outcome.why.why.replaceAll('_', ' ')})`);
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
    case 'control_requested':
      add('you', event.control.control === 'redirect' ? `You said: ${event.control.prompt}` : YOU[event.control.control]);
      break;
    case 'attempt_ended': {
      const { outcome, rung, why } = event.outcome;
      const reason = (rung ?? why?.why ?? outcome).replaceAll('_', ' ');
      if (outcome !== 'success' && why?.why !== 'cancelled') add('end', `This try ended: ${reason}`, event.outcome.detail ?? why?.detail ?? '', false);
      break;
    }
    case 'operator_prompted': {
      const text = asked(event.question);
      add('ask', text, text === event.question ? '' : event.question);
      break;
    }
    case 'task_transitioned': {
      const { to } = event;
      if (to.state === 'aborted') {
        const byHand = 'reason' in to && to.reason.reason === 'completed_by_operator';
        add('end', byHand ? 'Accepted by you' : 'Stopped', '', byHand);
      } else if (to.state === 'holding' && event.from?.state === 'awaiting_orders') {
        // on its way back to work, with the answer that comes next
      } else if (REST[to.state]) add('end', REST[to.state][0], '', REST[to.state][1]);
      break;
    }
    case 'change_landed':
      add('end', `Landed as ${event.change.slice(0, 7)}`, '', true);
      break;
  }
}
