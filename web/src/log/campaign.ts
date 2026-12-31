/**
 * From the log to what is going on. A plain fold: the same events always give
 * the same campaign, whether they arrive live or all at once.
 */
import type { AttemptPhase, Event, Logged, TaskState } from './events';

export interface Check {
  name: string;
  /** null: it could not be measured, which is not the same as passed */
  ok: boolean | null;
}

export interface TaskView {
  id: number;
  title: string;
  prompt: string;
  state: TaskState['state'];
  /** Why it ended when nobody won it: the operator finished or stopped it */
  reason: string | null;
  /** 1 to 10, or null as long as nobody rated it */
  level: number | null;
  phase: AttemptPhase | null;
  tries: number;
  model: string;
  /** Tool calls of the running attempt */
  steps: number;
  /** The file this attempt wrote last */
  wrote: string;
  checks: Check[];
  /** What the attempt ended with, when it was no success */
  trouble: string;
  question: string;
  /** The commit, once the work is on the branch */
  landed: string;
  createdAt: number;
  /** Of the newest attempt. Null while the task waits for its turn. */
  startedAt: number | null;
  finishedAt: number | null;
}

/** Code that has just been written, for the squad to fire */
export interface Written {
  task: number;
  file: string;
  text: string;
}

export interface Campaign {
  seq: number;
  tasks: Map<number, TaskView>;
  /** Which task an attempt belongs to */
  attempts: Map<number, number>;
}

export const newCampaign = (): Campaign => ({ seq: 0, tasks: new Map(), attempts: new Map() });

const OVER: readonly TaskState['state'][] = ['accomplished', 'failed', 'aborted'];
export const isOver = (t: TaskView) => OVER.includes(t.state);
export const isRunning = (t: TaskView) => t.state === 'deployed' || t.state === 'engaged';
/** The work is good and nobody has put it on the branch yet */
export const isReady = (t: TaskView) => t.state === 'accomplished' && !t.landed;
/** Won, by the crew or by the operator's own hand */
export const isWon = (t: TaskView) => t.state === 'accomplished' || (t.state === 'aborted' && t.reason === 'completed_by_operator');

const EDIT = /^edited (.+?): .*\nlines \d+-\d+ now read:\n/;

/** What a tool that writes files says when it worked: "edited a.rs: …", "created a.rs (…" */
const WROTE = /^(?:edited|created|replaced) (.+?)(?:: | \(\d)/;

/** The file a tool call wrote, or nothing */
export const writtenFile = (tool: string, output = '') => (/^(edit|write)_file$/.test(tool) && WROTE.exec(output)?.[1]) || '';

/** The lines an edit left behind. The tool answers with them, so they are what is really in the file. */
export function editedCode(tool: string, output = ''): { file: string; text: string } | null {
  const head = tool === 'edit_file' ? EDIT.exec(output) : null;
  const text = head ? output.slice(head[0].length).trim() : '';
  return head && text ? { file: head[1], text } : null;
}

/**
 * Takes one event in. The campaign is changed in place; the answer is the code
 * this event brought, if any. An event that was already taken changes nothing.
 */
export function take(campaign: Campaign, { seq, at_ms, event }: Logged): Written | null {
  if (seq <= campaign.seq) return null;
  campaign.seq = seq;
  if (event.kind === 'task_created') {
    campaign.tasks.set(seq, {
      id: seq, title: event.title, prompt: event.prompt, state: 'queued', reason: null, level: null, phase: null,
      tries: 0, model: '', steps: 0, wrote: '', checks: [], trouble: '', question: '', landed: '', createdAt: at_ms, startedAt: null, finishedAt: null,
    });
    return null;
  }
  const id = 'task' in event ? event.task : 'attempt' in event ? campaign.attempts.get(event.attempt) : undefined;
  const before = id === undefined ? undefined : campaign.tasks.get(id);
  if (!before) return null;
  // a new object for each change, so that a list can tell what to draw again
  const task = { ...before };
  campaign.tasks.set(task.id, task);
  return change(campaign, task, seq, at_ms, event);
}

function change(campaign: Campaign, task: TaskView, seq: number, now: number, event: Event): Written | null {
  switch (event.kind) {
    case 'task_rated':
      task.level = Math.min(10, Math.max(1, Math.round(event.level)));
      break;
    case 'task_transitioned':
      task.state = event.to.state;
      task.reason = event.to.state === 'aborted' && 'reason' in event.to ? event.to.reason.reason : null;
      if (task.state === 'deployed') Object.assign(task, { startedAt: now, finishedAt: null, phase: null });
      if (task.state === 'queued') Object.assign(task, { startedAt: null, finishedAt: null });
      if (task.state !== 'awaiting_orders') task.question = '';
      if (isOver(task)) task.finishedAt ??= now;
      break;
    case 'attempt_started':
      campaign.attempts.set(seq, task.id);
      Object.assign(task, { tries: task.tries + 1, steps: 0, wrote: '', checks: [], trouble: '', phase: null, startedAt: now, finishedAt: null });
      break;
    case 'attempt_phase_entered':
      task.phase = event.phase;
      break;
    case 'model_call_started':
      task.model = event.model;
      break;
    case 'tool_call_ended': {
      task.steps++;
      task.wrote = writtenFile(event.tool, event.output) || task.wrote;
      const code = editedCode(event.tool, event.output);
      return code && { task: task.id, ...code };
    }
    case 'rung_recorded': {
      const { outcome } = event;
      const check = { name: outcome.rung, ok: outcome.outcome === 'measured' ? outcome.exit === 0 : null };
      task.checks = [...task.checks.filter((c) => c.name !== check.name), check];
      break;
    }
    case 'attempt_ended': {
      const { outcome, rung, why } = event.outcome;
      task.finishedAt = now;
      task.trouble = outcome === 'success' ? '' : (rung ?? why?.why ?? outcome).replaceAll('_', ' ');
      break;
    }
    case 'operator_prompted':
      task.question = event.question;
      break;
    case 'change_landed':
      task.landed = event.change;
      break;
  }
  return null;
}
