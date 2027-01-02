/** The one campaign this page shows, and who wants to hear about it. */
import { useSyncExternalStore } from 'react';
import { type Campaign, type OrderView, type TaskView, type Written, isRunning, newCampaign, take } from './campaign';
import { type About, type Listener, follow, readKey } from './follow';
import type { Logged, Piece, Status } from './events';
import type { Line } from './feed';
import { type Run, clockAt, comeBy, runOf } from './replay';

export interface Snapshot {
  tasks: readonly TaskView[];
  /** Orders whose tasks are not on the board yet */
  orders: readonly OrderView[];
  /** What each mission is called */
  missions: ReadonlyMap<number, string>;
  about: About | null;
  /** False while the past is still arriving */
  live: boolean;
  trouble: string | null;
  status: Status;
  /** This is a moment of the past, so there is nothing to press */
  replaying: boolean;
}

/** The order that is being watched again */
export interface Replay {
  title: string;
  playing: boolean;
  speed: number;
  /** Where it is, and where it ends, in milliseconds */
  at: number;
  end: number;
  /** The time of day back then */
  clock: number;
}

/** What the model is writing this moment */
export interface Voice {
  pieces: readonly Piece[];
  /** Counts the answers. With each one the pieces begin anew. */
  turn: number;
  /** The tool that runs right now, and what it was given */
  doing: { tool: string; arguments: string } | null;
}

function store<T>(first: T) {
  let now = first;
  const listeners = new Set<() => void>();
  const subscribe = (tell: () => void) => {
    listeners.add(tell);
    return () => void listeners.delete(tell);
  };
  const get = () => now;
  return {
    get,
    subscribe,
    set(next: T) {
      now = next;
      for (const tell of listeners) tell();
    },
    use: () => useSyncExternalStore(subscribe, get),
  };
}

const IDLE: Status = { running: false, trouble: null, loading: null, reviewing: [] };
const SILENT: Voice = { pieces: [], turn: 0, doing: null };

let campaign: Campaign = newCampaign();
/** Everything that has happened, oldest first */
let log: Logged[] = [];
/** How things are. The page shows this, or a moment of the past. */
let real: Snapshot = { tasks: [], orders: [], missions: new Map(), about: null, live: false, trouble: null, status: IDLE, replaying: false };
const page = store<Snapshot>(real);
const replay = store<Replay | null>(null);
/** The campaign of the replay, how many events of the order are in it, and its timer */
let past: { order: number; run: Run; campaign: Campaign; come: number; timer: number } | null = null;
/** Apart from the page: words come ten times a second, and only the feed shows them */
const voice = store<Voice>(SILENT);
const writers = new Set<(w: Written, old: boolean) => void>();
/** The last code of each task as things are, for the way back from a replay */
const codes = new Map<number, Written>();
const reporters = new Set<(news: readonly Logged[]) => void>();
const cutters = new Set<() => void>();
/** The calls of this turn as the model wrote them, how many of them have begun, and the tool that runs */
let calls: { tool: string; arguments: string }[] = [];
let begun = 0;
let runs: string | null = null;
/** The attempts whose model has been asked and has not answered yet */
const asked = new Set<number>();
/** The words come first and the log after them, also when the page is opened in the middle of a step */
const doing = (): Voice['doing'] => (runs === null ? null : (calls[begun - 1] ?? { tool: runs, arguments: '' }));

const board = (of: Campaign) => ({ tasks: [...of.tasks.values()], orders: [...of.orders.values()].filter((o) => o.state !== 'closed'), missions: of.missions });

function publish(change: Partial<Snapshot>) {
  real = { ...real, ...change };
  page.set(past ? { ...real, ...board(past.campaign), status: IDLE, replaying: true } : real);
}

/** Takes events into a campaign and keeps the code they brought: of the past only the last of each task is worth firing */
function fold(into: Campaign, events: readonly Logged[]) {
  const code = new Map<number, Written>();
  for (const event of events) {
    const written = take(into, event);
    if (written) code.set(written.task, written);
  }
  return [...code.values()];
}

/** old: this was there before the page looked, so it is no news and nobody fires it */
const report = (events: readonly Logged[], code: readonly Written[], old = false) => {
  for (const written of code) for (const tell of writers) tell(written, old);
  if (!old) for (const tell of reporters) tell(events);
};

export function takeAll(events: readonly Logged[]) {
  // after a connection that broke, the last ones may come twice
  const fresh = events.filter((e) => e.seq > campaign.seq);
  log.push(...fresh);
  const code = fold(campaign, fresh);
  for (const written of code) codes.set(written.task, written);
  for (const event of fresh) {
    const { kind } = event.event;
    if (kind === 'run_started') asked.clear();
    else if (kind === 'model_call_started') asked.add(event.event.attempt);
    else if (kind === 'model_call_ended' || kind === 'attempt_ended') asked.delete(event.event.attempt);
    if (kind === 'model_call_ended') begun = 0;
    else if (kind === 'tool_call_started') {
      begun++;
      runs = event.event.tool;
    } else if (kind === 'tool_call_ended' || kind === 'attempt_ended') runs = null;
  }
  voice.set({ ...voice.get(), doing: doing() });
  publish(board(campaign));
  // who watches the past hears of the present when they come back to it
  if (!past) report(fresh, code, !real.live);
}

// ---------- watching an order again

const TICK = 100;

/** Puts the replay at a moment: everything up to there is there at once */
export function seek(at: number) {
  const now = replay.get();
  if (!past || !now) return;
  const { run } = past;
  past.come = comeBy(run, at);
  past.campaign = newCampaign();
  const code = fold(past.campaign, log.slice(0, run.from + past.come));
  for (const tell of cutters) tell();
  replay.set({ ...now, at, clock: clockAt(log, run, at) });
  publish({});
  report([], code, true);
}

function step() {
  const now = replay.get();
  if (!past || !now?.playing) return;
  const { run } = past;
  const at = Math.min(now.end, now.at + TICK * now.speed);
  const come = comeBy(run, at);
  const events = log.slice(run.from + past.come, run.from + come);
  past.come = come;
  replay.set({ ...now, at, clock: clockAt(log, run, at), playing: at < now.end });
  if (!events.length) return;
  const code = fold(past.campaign, events);
  publish({});
  report(events, code);
}

/** Shows an order again from its beginning. False: there is nothing to see. */
export function watch(order: number): boolean {
  const run = runOf(log, order);
  if (!run) return false;
  stopWatching();
  past = { order, run, campaign: newCampaign(), come: 0, timer: window.setInterval(step, TICK) };
  const end = run.moments[run.moments.length - 1];
  replay.set({ title: run.title, playing: true, speed: 2, at: 0, end, clock: log[run.from].at_ms });
  seek(0);
  return true;
}

export function changeReplay(change: Partial<Pick<Replay, 'playing' | 'speed'>>) {
  const now = replay.get();
  if (!now) return;
  // play at the end means once more
  if (change.playing && now.at >= now.end) seek(0);
  replay.set({ ...replay.get()!, ...change });
}

/** Back to the present */
export function stopWatching() {
  if (!past) return;
  clearInterval(past.timer);
  past = null;
  replay.set(null);
  for (const tell of cutters) tell();
  publish({});
  report([], [...codes.values()], true);
}

/** Puts pieces after each other; words of one kind become one piece */
export function join(before: readonly Piece[], more: readonly Piece[]): Piece[] {
  const all = [...before];
  for (const piece of more) {
    const last = all.at(-1);
    if (last && 'text' in last && 'text' in piece && last.kind === piece.kind) all[all.length - 1] = { ...last, text: last.text + piece.text };
    else all.push(piece);
  }
  return all;
}

export const hear: Listener['now'] = (news) => {
  if ('status' in news) publish({ status: news.status });
  else if ('turn' in news) {
    calls = [];
    voice.set({ ...voice.get(), pieces: [], turn: voice.get().turn + 1 });
  } else {
    calls.push(...news.said.filter((p) => p.kind === 'call'));
    voice.set({ ...voice.get(), pieces: join(voice.get().pieces, news.said), doing: doing() });
  }
};

/** Starts to follow the server; the answer stops it */
export function connect(): () => void {
  stopWatching();
  campaign = newCampaign();
  codes.clear();
  log = [];
  calls = [];
  begun = 0;
  runs = null;
  voice.set(SILENT);
  return follow(
    readKey(),
    {
      events: takeAll,
      live: () => publish({ live: true }),
      now: hear,
      trouble: (trouble) => {
        // without a connection no button can reach the run
        publish(trouble ? { trouble, status: IDLE } : { trouble });
        if (trouble) voice.set(SILENT);
      },
    },
    (about) => publish({ about }),
  );
}

export const current = page.get;
/** How things are, also while the page shows the past */
export const present = () => real;
/** Whether the model works at this moment, also while the page shows the past. It rests while a tool or a check runs. */
export function isModelWriting(): boolean {
  const { tasks, orders, status } = real;
  // the planning, and the first words before a task starts, are not in the log as calls
  if (status.running && (orders.some((o) => o.state === 'planning') || !tasks.some(isRunning))) return true;
  return asked.size > 0 && tasks.some(isRunning);
}
/** The time for everything that counts from the start of a task */
/** The order that is being watched again */
export const watchedOrder = () => past?.order ?? null;
export const clock = () => replay.get()?.clock ?? Date.now();
export const allEvents = (): readonly Logged[] => log;
export const useReplay = replay.use;
export const currentVoice = voice.get;
export const { subscribe } = page;
export const useCampaign = page.use;
export const useVoice = voice.use;
/** What happened to a task or an order. The list grows in place, so read it again when that changes. */
export const feedOf = (task: number): readonly Line[] => (past?.campaign ?? campaign).feeds.get(task) ?? [];

/** Hears when the page jumps to another moment: nothing that moves may carry over */
export function onCut(tell: () => void) {
  cutters.add(tell);
  return () => void cutters.delete(tell);
}

/** Hears of what happens from now on, and nothing of the past */
export function onNews(tell: (news: readonly Logged[]) => void) {
  reporters.add(tell);
  return () => void reporters.delete(tell);
}

/** Which task an attempt belongs to, at the moment that the page shows */
export const taskOf = (attempt: number) => (past?.campaign ?? campaign).attempts.get(attempt);

/** Hears about code the moment it is written, and of old code when the page comes to it */
export function onWritten(tell: (w: Written, old: boolean) => void) {
  writers.add(tell);
  return () => void writers.delete(tell);
}
