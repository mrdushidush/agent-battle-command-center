/**
 * From the log to what is going on. A plain fold: the same events always give
 * the same campaign, whether they arrive live or all at once.
 */
import type { AttemptOutcome, AttemptPhase, Control, Event, Finding, Logged, Planned, Question, Spent, TaskState } from './events';
import { type Line, tell } from './feed';
import { stepOf } from './step';
import { cutShort } from './stuck';

export interface Check {
  name: string;
  /** null: it could not be measured, which is not the same as passed */
  ok: boolean | null;
}

/** What somebody outside the crew said of the work of an order, filed under its last task */
export interface ReviewView {
  by: string;
  /** The try whose work was read */
  attempt: number;
  /** `asked`: the answer is not there yet, or it never came */
  state: 'asked' | 'made' | 'failed';
  verdict: string;
  findings: readonly Finding[];
  /** Why there is none */
  why: string;
  spent: Spent | null;
  /** Changed files that were too long to send */
  leftOut: readonly string[];
  /** The crew got the work back with this */
  sentBack: boolean;
}

/** What QA says of all tasks of an order together, filed under the last one. The Rust side is `crates/abcc/src/whole.rs`. */
export interface WholeView {
  /** `failed`: it gave no report, and `why` says the reason */
  state: 'reading' | 'read' | 'failed';
  verdict: string;
  findings: readonly Finding[];
  why: string;
}

/** What the operator and the CTO say about a task that is stuck. The Rust side is `crates/abcc-core/src/talk.rs`. */
export interface TalkView {
  /** What the operator said last, by the number of its event */
  turn: number;
  state: 'waiting' | 'thinking' | 'answered' | 'failed';
  said: readonly { who: 'you' | 'cto'; text: string }[];
  /** What the crew would be told. Empty as long as that is not clear. */
  proposal: string;
  /** The CTO holds the work for done */
  done: boolean;
  /** Why there is no answer */
  trouble: string;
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
  /** One that goes on after a pause is still the same try */
  tries: number;
  model: string;
  /** Tool calls of the running attempt */
  steps: number;
  /** The file this attempt wrote last */
  wrote: string;
  checks: Check[];
  /** What the attempt ended with, when it was no success */
  trouble: string;
  /** The same as it stands in the log */
  ended: AttemptOutcome | null;
  /** What its tests came to */
  tests: { run: number; failed: number } | null;
  question: string;
  /** As long as the task is stuck and somebody talks about it */
  talk: TalkView | null;
  /** The last check that said no in this try: after how many steps, and at whose work */
  thrown: { steps: number; by: 'scout' | 'coder' | 'qa' | null } | null;
  /** A command that waits for a yes or no */
  asks: { seq: number; command: string } | null;
  /** What the operator pressed, until it has happened */
  ordered: Control['control'] | null;
  /** The commit, once the work is on the branch */
  landed: string;
  review: ReviewView | null;
  /** Of the work as it is now: a new try begins without one */
  whole: WholeView | null;
  /** What it was ordered with */
  mission: number;
  /** What it is a part of for a person: its mission if that was an order, or only itself */
  order: number;
  /** The task it comes after and builds on */
  after: number | null;
  createdAt: number;
  /** Of the newest try. Null while the task waits for its turn. The time it stood still in between is not in it. */
  startedAt: number | null;
  finishedAt: number | null;
  /** How long the try had worked when it was cut short, in milliseconds. Null when it ended by itself. */
  cut: number | null;
}

/** What the operator wants done, until its tasks are on the board */
export interface OrderView {
  /** The number of its mission */
  id: number;
  title: string;
  text: string;
  state: 'waiting' | 'planning' | 'asks' | 'planned' | 'failed' | 'closed';
  questions: readonly Question[];
  summary: string;
  plan: readonly Planned[];
  trouble: string;
  startedAt: number | null;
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
  orders: Map<number, OrderView>;
  /** What each mission is called */
  missions: Map<number, string>;
  /** Which task an attempt belongs to */
  attempts: Map<number, number>;
  /** Which task the CTO's model calls in a talk are about, by what they answer to */
  talks: Map<number, number>;
  /** What happened to each task and each order, oldest first. These grow in place. */
  feeds: Map<number, Line[]>;
}

export const newCampaign = (): Campaign => ({ seq: 0, tasks: new Map(), orders: new Map(), missions: new Map(), attempts: new Map(), talks: new Map(), feeds: new Map() });

const OVER: readonly TaskState['state'][] = ['accomplished', 'failed', 'aborted'];
export const isOver = (t: TaskView) => OVER.includes(t.state);
export const isRunning = (t: TaskView) => t.state === 'deployed' || t.state === 'engaged';
/** Who is at work on a task right now */
export function workerOf(task: TaskView): 'scout' | 'coder' | 'qa' | null {
  if (!isRunning(task)) return null;
  if (task.phase === 'change') return 'coder';
  return task.phase === null || task.phase === 'localize' ? 'scout' : 'qa';
}
/** The CTO reads or writes an answer, or has to begin with it */
export const isTalking = (t: TaskView) => t.talk?.state === 'waiting' || t.talk?.state === 'thinking';
/** The work is good and nobody has put it on the branch yet */
export const isReady = (t: TaskView) => t.state === 'accomplished' && !t.landed;
/** The tasks of the same order that wait for this one, straight or through others */
export function toCome(tasks: readonly TaskView[], task: number): TaskView[] {
  const waits = new Set([task]);
  // a task is always newer than the one it comes after, except one that was ordered again
  for (let found = 0; found !== waits.size; ) {
    found = waits.size;
    for (const t of tasks) if (t.after !== null && waits.has(t.after)) waits.add(t.id);
  }
  return tasks.filter((t) => t.id !== task && waits.has(t.id) && t.state === 'queued');
}
/**
 * The work that waits for the operator: good, and nothing else of its order is
 * still to come. Accepting the last task of an order takes all of them.
 */
export function results(tasks: readonly TaskView[]): TaskView[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const built = new Set<number>();
  for (const t of tasks) {
    if (t.state === 'aborted') continue;
    // one that was thrown away is stepped over
    for (let at = t.after; at !== null; ) {
      built.add(at);
      const before = byId.get(at);
      at = before?.state === 'aborted' ? before.after : null;
    }
  }
  return tasks.filter((t) => isReady(t) && !built.has(t.id));
}
/** The task that something happened to last, or the newest one when nothing has happened yet */
export function latest(tasks: readonly TaskView[], feedOf: (task: number) => readonly Line[]): TaskView | undefined {
  const last = (t: TaskView) => feedOf(t.id).at(-1)?.seq ?? 0;
  return tasks.reduce<TaskView | undefined>((best, t) => (!best || last(t) >= last(best) ? t : best), undefined);
}
/** Won, by the crew or by the operator's own hand */
export const isWon = (t: TaskView) => t.state === 'accomplished' || (t.state === 'aborted' && t.reason === 'completed_by_operator');

/** The operator said that it is done: nobody tries anything, the checks run over what is there */
export const onlyChecks = (event: Event) => event.kind === 'attempt_started' && event.cause?.cause === 'close';

const EDIT = /^edited (.+?): .*\nlines \d+-\d+ now read:\n/;

/** What a tool that writes files says when it worked: "edited a.rs: …", "created a.rs (…", "applied 2 hunks to 1 file: a.rs (2)" */
const WROTE = /^(?:edited|created|replaced|applied \d+ hunks? to \d+ files?:) (.+?)(?:: | \(\d)/;

/** The file a tool call wrote, or nothing */
export const writtenFile = (tool: string, output = '') => (/^(edit_file|write_file|apply_patch)$/.test(tool) && WROTE.exec(output)?.[1]) || '';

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
export function take(campaign: Campaign, logged: Logged): Written | null {
  const { seq, at_ms, event } = logged;
  if (seq <= campaign.seq) return null;
  campaign.seq = seq;
  if (event.kind === 'task_created') {
    campaign.tasks.set(seq, {
      id: seq, title: event.title, prompt: event.prompt, state: 'queued', reason: null, level: null, phase: null,
      tries: 0, model: '', steps: 0, wrote: '', checks: [], trouble: '', ended: null, tests: null, question: '', talk: null, thrown: null, asks: null, ordered: null, landed: '', review: null, whole: null, mission: event.mission, order: campaign.orders.has(event.mission) ? event.mission : seq, after: null, createdAt: at_ms, startedAt: null, finishedAt: null, cut: null,
    });
    return null;
  }
  if (event.kind === 'mission_created') campaign.missions.set(seq, event.title);
  // the program was closed while QA read, and this is the next one
  if (event.kind === 'run_started') {
    for (const t of campaign.tasks.values()) if (t.whole?.state === 'reading') campaign.tasks.set(t.id, { ...t, whole: null });
    return null;
  }
  // the CTO's words are filed under the number of the mission
  const order = 'mission' in event && !('task' in event) ? event.mission : 'attempt' in event && !('task' in event) && campaign.orders.has(event.attempt) ? event.attempt : undefined;
  if (order !== undefined) {
    planning(campaign, order, logged);
    return null;
  }
  const talk = 'attempt' in event && !('task' in event) ? campaign.talks.get(event.attempt) : undefined;
  const id = talk ?? ('task' in event ? event.task : 'attempt' in event ? campaign.attempts.get(event.attempt) : undefined);
  const before = id === undefined ? undefined : campaign.tasks.get(id);
  if (!before) return null;
  // the CTO's steps in a talk that is still wanted; they are no steps of the crew
  if (talk !== undefined && !(before.talk && 'attempt' in event && before.talk.turn === event.attempt)) return null;
  // a new object for each change, so that a list can tell what to draw again
  const task = { ...before };
  campaign.tasks.set(task.id, task);
  const written = talk !== undefined ? null : change(campaign, task, seq, at_ms, event);
  if (talk !== undefined && event.kind === 'model_call_started') task.talk = { ...before.talk!, state: 'thinking' };
  const step = talk === undefined ? stepOf(event) : null;
  if (step?.ok === false && (step.deed === 'test' || step.deed === 'check')) task.thrown = { steps: task.steps, by: workerOf(task) };
  // ordered again: the new task stands where this one stood
  if (task.reason === 'superseded' && event.kind === 'task_transitioned' && event.to.state === 'aborted') {
    campaign.tasks.delete(task.id);
    for (const t of campaign.tasks.values()) if (t.after === task.id) campaign.tasks.set(t.id, { ...t, after: Number(event.to.reason.by) });
  }
  let feed = campaign.feeds.get(task.id);
  if (!feed) campaign.feeds.set(task.id, (feed = []));
  tell(feed, logged, { task, before });
  return written;
}

/** Takes in what happened to an order */
function planning(campaign: Campaign, id: number, logged: Logged) {
  const { event, at_ms } = logged;
  if (event.kind === 'order_given') {
    const title = campaign.missions.get(id) ?? event.text;
    campaign.orders.set(id, { id, title, text: event.text, state: 'waiting', questions: [], summary: '', plan: [], trouble: '', startedAt: null });
  }
  const before = campaign.orders.get(id);
  if (!before || before.state === 'closed') return;
  const change = (): Partial<OrderView> => {
    switch (event.kind) {
      case 'mission_phase_entered':
        return event.phase === 'plan' ? { state: 'planning', startedAt: at_ms } : {};
      case 'plan_asked':
        return { state: 'asks', questions: event.questions };
      case 'plan_replied':
        return { state: 'waiting' };
      case 'plan_made':
        return { state: 'planned', summary: event.summary, plan: event.tasks };
      case 'plan_failed':
        return { state: 'failed', trouble: event.why };
      case 'order_closed':
        return { state: 'closed' };
      default:
        return {};
    }
  };
  campaign.orders.set(id, { ...before, ...change() });
  let feed = campaign.feeds.get(id);
  if (!feed) campaign.feeds.set(id, (feed = []));
  tell(feed, logged);
}

function change(campaign: Campaign, task: TaskView, seq: number, now: number, event: Event): Written | null {
  switch (event.kind) {
    case 'task_rated':
      task.level = Math.min(10, Math.max(1, Math.round(event.level)));
      break;
    case 'task_depends_on':
      task.after = event.on;
      break;
    case 'task_transitioned':
      task.state = event.to.state;
      task.talk = null;
      task.reason = event.to.state === 'aborted' && 'reason' in event.to ? event.to.reason.reason : null;
      if (task.state === 'deployed') Object.assign(task, { startedAt: now - (task.cut ?? 0), finishedAt: null, phase: null });
      if (task.state === 'queued') Object.assign(task, { startedAt: null, finishedAt: null });
      if (task.state !== 'awaiting_orders') task.question = '';
      if (isOver(task)) task.finishedAt ??= now;
      if (!isRunning(task)) task.ordered = null;
      break;
    case 'attempt_started':
      campaign.attempts.set(seq, task.id);
      Object.assign(task, { tries: task.tries + (task.cut === null && !onlyChecks(event) ? 1 : 0), steps: 0, wrote: '', checks: [], trouble: '', ended: null, tests: null, asks: null, ordered: onlyChecks(event) ? 'close' : null, phase: null, whole: null, thrown: task.thrown && { ...task.thrown, steps: 0 }, startedAt: now - (task.cut ?? 0), finishedAt: null, cut: null });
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
      // logs from before 2027 only have what the tool said, and that only of short edits
      const code = event.wrote ? { file: task.wrote, text: event.wrote.trim() } : editedCode(event.tool, event.output);
      return code && { task: task.id, ...code };
    }
    case 'rung_recorded': {
      const { outcome } = event;
      const check = { name: outcome.rung, ok: outcome.outcome === 'measured' ? outcome.exit === 0 : null };
      task.checks = [...task.checks.filter((c) => c.name !== check.name), check];
      if (outcome.rung === 'acceptance') task.tests = (outcome.outcome === 'measured' && outcome.counts) || null;
      break;
    }
    case 'attempt_ended': {
      const { outcome, rung, why } = event.outcome;
      task.finishedAt = now;
      task.asks = null;
      task.ended = event.outcome;
      task.cut = cutShort(event.outcome) ? now - (task.startedAt ?? now) : null;
      task.trouble = outcome === 'success' ? '' : (rung ?? why?.why ?? outcome).replaceAll('_', ' ');
      break;
    }
    case 'operator_prompted':
      task.question = event.question;
      break;
    case 'talk_said':
      campaign.talks.set(seq, task.id);
      task.talk = { turn: seq, state: 'waiting', said: [...(task.talk?.said ?? []), { who: 'you', text: event.text }], proposal: '', done: false, trouble: '' };
      break;
    case 'talk_answered':
      // the operator left, or said something else in the meantime
      if (task.talk?.turn === event.turn && isTalking(task)) task.talk = { ...task.talk, state: 'answered', said: [...task.talk.said, { who: 'cto', text: event.text }], proposal: event.proposal ?? '', done: event.done ?? false };
      break;
    case 'talk_failed':
      if (task.talk?.turn === event.turn && isTalking(task)) task.talk = { ...task.talk, state: 'failed', trouble: event.why };
      break;
    case 'talk_closed':
      task.talk = null;
      break;
    case 'permission_asked':
      task.asks = { seq, command: event.command };
      break;
    case 'permission_answered':
      if (task.asks?.seq === event.asked) task.asks = null;
      break;
    case 'control_requested':
      // the checks run for a close although nobody was at work
      if (isRunning(task) || event.control.control === 'close') task.ordered = event.control.control;
      break;
    case 'change_landed':
      task.landed = event.change;
      break;
    case 'review_asked':
      task.review = { by: event.by, attempt: event.attempt, state: 'asked', verdict: '', findings: [], why: '', spent: null, leftOut: event.left_out ?? [], sentBack: false };
      break;
    case 'review_made':
      if (task.review) task.review = { ...task.review, state: 'made', verdict: event.verdict, findings: event.findings, spent: event.spent };
      break;
    case 'review_failed':
      task.review = { by: event.by, attempt: event.attempt, state: 'failed', verdict: '', findings: [], why: event.why, spent: null, leftOut: [], sentBack: false };
      break;
    case 'whole_asked':
      task.whole = { state: 'reading', verdict: '', findings: [], why: '' };
      break;
    case 'whole_read':
      task.whole = { state: event.why ? 'failed' : 'read', verdict: event.verdict, findings: event.findings, why: event.why ?? '' };
      break;
    case 'sent_back':
      if (task.review) task.review = { ...task.review, sentBack: true };
      break;
  }
  return null;
}
