/** The one campaign this page shows, and who wants to hear about it. */
import { useSyncExternalStore } from 'react';
import { type Campaign, type OrderView, type TaskView, type Written, newCampaign, take } from './campaign';
import { type About, type Listener, follow, readKey } from './follow';
import type { Logged, Piece, Status } from './events';
import type { Line } from './feed';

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
const page = store<Snapshot>({ tasks: [], orders: [], missions: new Map(), about: null, live: false, trouble: null, status: IDLE });
/** Apart from the page: words come ten times a second, and only the feed shows them */
const voice = store<Voice>(SILENT);
const writers = new Set<(w: Written) => void>();
/** The calls of this turn as the model wrote them, how many of them have begun, and the tool that runs */
let calls: { tool: string; arguments: string }[] = [];
let begun = 0;
let runs: string | null = null;
/** The words come first and the log after them, also when the page is opened in the middle of a step */
const doing = (): Voice['doing'] => (runs === null ? null : (calls[begun - 1] ?? { tool: runs, arguments: '' }));

const publish = (change: Partial<Snapshot>) => page.set({ ...page.get(), ...change });

export function takeAll(events: readonly Logged[]) {
  // Of the past only the last code of each task is worth firing
  const code = new Map<number, Written>();
  for (const event of events) {
    const written = take(campaign, event);
    if (written) code.set(written.task, written);
    const { kind } = event.event;
    if (kind === 'model_call_ended') begun = 0;
    else if (kind === 'tool_call_started') {
      begun++;
      runs = event.event.tool;
    } else if (kind === 'tool_call_ended' || kind === 'attempt_ended') runs = null;
  }
  voice.set({ ...voice.get(), doing: doing() });
  publish({ tasks: [...campaign.tasks.values()], orders: [...campaign.orders.values()].filter((o) => o.state !== 'closed'), missions: campaign.missions });
  for (const written of code.values()) for (const tell of writers) tell(written);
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
  campaign = newCampaign();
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
export const currentVoice = voice.get;
export const { subscribe } = page;
export const useCampaign = page.use;
export const useVoice = voice.use;
/** What happened to a task or an order. The list grows in place, so read it again when that changes. */
export const feedOf = (task: number): readonly Line[] => campaign.feeds.get(task) ?? [];

/** Hears about code the moment it is written */
export function onWritten(tell: (w: Written) => void) {
  writers.add(tell);
  return () => void writers.delete(tell);
}
