/**
 * How the crew did in this project, from the log alone. Every number here can be
 * counted by hand on it.
 */
import { type TaskView, isOver, isWon, newCampaign, take } from './campaign';
import type { Logged } from './events';

export interface Tally {
  won: number;
  lost: number;
  /** Ended by the operator, without a win */
  stopped: number;
  /** All its tries are used up, and the crew asks the operator what to do. Not lost, and no win either. */
  open: number;
  /** Won with the first try */
  atOnce: number;
  /** What the won and the lost ones took, in milliseconds of work */
  times: number[];
}

export interface ModelTally extends Tally {
  name: string;
  /** Words of the model, and how long it wrote them */
  written: number;
  writing: number;
}

export interface ReviewerTally {
  name: string;
  read: number;
  clean: number;
  sentBack: number;
  failed: number;
  ms: number;
  tokens: number;
  microDollars: number;
}

/** One order, for the list of what there is to watch again */
export interface Past {
  /** Its mission, or a task that was given without an order */
  id: number;
  title: string;
  endedAt: number;
  worked: number;
  tries: number;
  tasks: number;
  end: 'won' | 'lost' | 'stopped' | 'open';
  /** All of it is on the branch */
  accepted: boolean;
}

export interface Statistics {
  all: Tally;
  accepted: number;
  /** Milliseconds at work, in every try */
  worked: number;
  read: number;
  written: number;
  /** By level, 1 to 10. What nobody rated is under 0. */
  levels: Map<number, Tally>;
  models: ModelTally[];
  reviewers: ReviewerTally[];
  /** The newest first */
  orders: Past[];
}

export const tally = (): Tally => ({ won: 0, lost: 0, stopped: 0, open: 0, atOnce: 0, times: [] });

const end = (t: TaskView): Past['end'] => (!isOver(t) ? 'open' : isWon(t) ? 'won' : t.state === 'failed' ? 'lost' : 'stopped');

function count(to: Tally, task: TaskView, worked: number) {
  const how = end(task);
  to[how]++;
  if (how === 'stopped' || how === 'open') return;
  if (how === 'won' && task.tries === 1) to.atOnce++;
  // one that the operator ended by hand before anybody worked on it took no time
  if (worked > 0) to.times.push(worked);
}

/** The one in the middle. A single slow task does not move it. */
export function median(of: readonly number[]): number | null {
  if (!of.length) return null;
  const sorted = [...of].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

export function statistics(log: readonly Logged[]): Statistics {
  const campaign = newCampaign();
  const began = new Map<number, number>();
  const worked = new Map<number, number>();
  const words = new Map<string, { written: number; writing: number }>();
  const reviewers = new Map<string, ReviewerTally>();
  const lastModel = new Map<number, string>();
  let read = 0;
  let written = 0;
  let total = 0;
  for (const logged of log) {
    take(campaign, logged);
    const { seq, at_ms, event } = logged;
    if (event.kind === 'attempt_started') began.set(seq, at_ms);
    else if (event.kind === 'attempt_ended') {
      const ms = at_ms - (began.get(event.attempt) ?? at_ms);
      worked.set(event.task, (worked.get(event.task) ?? 0) + ms);
      total += ms;
    } else if (event.kind === 'model_call_started') lastModel.set(event.attempt, event.model);
    else if (event.kind === 'model_call_ended') {
      read += event.usage?.prompt_tokens ?? 0;
      const said = event.usage?.completion_tokens ?? 0;
      written += said;
      const model = words.get(lastModel.get(event.attempt) ?? '') ?? { written: 0, writing: 0 };
      words.set(lastModel.get(event.attempt) ?? '', { written: model.written + said, writing: model.writing + Math.max(0, (event.elapsed_ms ?? 0) - (event.ttfb_ms ?? 0)) });
    } else if (event.kind === 'review_made' || event.kind === 'review_failed') {
      const of = reviewers.get(event.by) ?? { name: event.by, read: 0, clean: 0, sentBack: 0, failed: 0, ms: 0, tokens: 0, microDollars: 0 };
      reviewers.set(event.by, of);
      if (event.kind === 'review_failed') of.failed++;
      else {
        of.read++;
        if (!event.findings.length) of.clean++;
        of.ms += event.spent.ms;
        of.tokens += (event.spent.tokens_in ?? 0) + (event.spent.tokens_out ?? 0);
        of.microDollars += event.spent.micro_dollars ?? 0;
      }
    } else if (event.kind === 'sent_back') {
      const of = reviewers.get(event.by);
      if (of) of.sentBack++;
    }
  }

  const all = tally();
  const levels = new Map<number, Tally>();
  const models = new Map<string, ModelTally>();
  const orders = new Map<number, Past>();
  const tasks = [...campaign.tasks.values()];
  for (const task of tasks) {
    const ms = worked.get(task.id) ?? 0;
    if (task.tries > 0) {
      const before = orders.get(task.order);
      const how = end(task);
      const rank = { won: 0, stopped: 1, lost: 2, open: 3 };
      orders.set(task.order, {
        id: task.order,
        title: campaign.missions.get(task.order) ?? task.title,
        endedAt: Math.max(before?.endedAt ?? 0, task.finishedAt ?? task.startedAt ?? 0),
        worked: (before?.worked ?? 0) + ms,
        tries: (before?.tries ?? 0) + task.tries,
        tasks: (before?.tasks ?? 0) + 1,
        // an order is as good as the worst of its tasks
        end: before && rank[before.end] > rank[how] ? before.end : how,
        accepted: (before?.accepted ?? true) && task.landed !== '',
      });
    }
    if (!isOver(task) && task.state !== 'awaiting_orders') continue;
    count(all, task, ms);
    const level = task.level ?? 0;
    levels.set(level, levels.get(level) ?? tally());
    count(levels.get(level)!, task, ms);
    if (!task.model) continue;
    models.set(task.model, models.get(task.model) ?? { ...tally(), name: task.model, ...(words.get(task.model) ?? { written: 0, writing: 0 }) });
    count(models.get(task.model)!, task, ms);
  }
  return {
    all,
    accepted: tasks.filter((t) => t.landed !== '').length,
    worked: total,
    read,
    written,
    levels,
    models: [...models.values()].sort((a, b) => b.won + b.lost - a.won - a.lost),
    reviewers: [...reviewers.values()],
    orders: [...orders.values()].sort((a, b) => b.endedAt - a.endedAt),
  };
}
