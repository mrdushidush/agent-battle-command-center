/**
 * Follows the log of a running `abcc serve`.
 *
 * The key travels in a header, and `EventSource` cannot send one, so the
 * stream is read by hand. A connection that ends is taken up again from the
 * last event that arrived.
 */
import type { Logged, Order, Piece, Status } from './events';
import type { Models } from './models';
import type { Result } from './result';

export interface Listener {
  /** A block of events, in order */
  events: (events: Logged[]) => void;
  /** Everything up to here had already happened */
  live: () => void;
  /** What is only true now: it is not in the log */
  now: (news: { status: Status } | { turn: number } | { said: Piece[] }) => void;
  /** The connection is gone; null when it is back */
  trouble: (text: string | null) => void;
}

export interface About {
  repo: string;
  version: string;
}

const STORED = 'abcc-key';

/** The key from the link's '#' part. It is kept, and leaves the address bar. */
export function readKey(): string {
  const given = new URLSearchParams(location.hash.slice(1)).get('key');
  if (given) {
    localStorage.setItem(STORED, given);
    history.replaceState(null, '', location.pathname + location.search);
  }
  return given ?? localStorage.getItem(STORED) ?? '';
}

export interface Block {
  name: string;
  data: unknown;
}

/** Cuts a stream of server-sent events into blocks; `push` takes any piece of it */
export function reader(): { push: (piece: string) => Block[] } {
  let rest = '';
  return {
    push(piece) {
      const blocks = (rest + piece).split('\n\n');
      rest = blocks.pop() ?? '';
      return blocks.flatMap((block) => {
        const lines = block.split('\n');
        const data = lines.find((l) => l.startsWith('data: '));
        const name = lines.find((l) => l.startsWith('event: '))?.slice(7) ?? 'message';
        return data ? [{ name, data: JSON.parse(data.slice(6)) as unknown }] : [];
      });
    },
  };
}

class NoEntry extends Error {}

export function follow(key: string, listener: Listener, onAbout: (about: About) => void): () => void {
  const stop = new AbortController();
  const ask = async (path: string) => {
    const answer = await fetch(path, { headers: { Authorization: `Bearer ${key}` }, signal: stop.signal });
    if (answer.status === 401) throw new NoEntry('Open the link that "abcc serve" printed: it holds the key to this page.');
    if (!answer.ok) throw new Error(await answer.text());
    return answer;
  };
  let seen = 0;
  const once = async () => {
    onAbout((await (await ask('/api/about')).json()) as About);
    const body = (await ask(`/api/events/${seen}`)).body;
    if (!body) return;
    listener.trouble(null);
    const { push } = reader();
    const stream = body.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const { done, value } = await stream.read();
      if (done) return;
      const events: Logged[] = [];
      let live = false;
      for (const { name, data } of push(value)) {
        if (name === 'message') events.push(data as Logged);
        else if (name === 'live') live = true;
        else if (name === 'status' || name === 'turn' || name === 'said') listener.now({ [name]: data } as Parameters<Listener['now']>[0]);
        else if (name === 'trouble') throw new Error(String(data));
      }
      if (events.length) {
        seen = events[events.length - 1].seq;
        listener.events(events);
      }
      if (live) listener.live();
    }
  };
  void (async () => {
    while (!stop.signal.aborted) {
      try {
        await once();
        listener.trouble('The connection ended. Trying again.');
      } catch (e) {
        if (stop.signal.aborted) return;
        if (e instanceof NoEntry) return listener.trouble(e.message);
        listener.trouble(e instanceof TypeError ? 'abcc serve is not running. Trying again.' : `${(e as Error).message} Trying again.`);
      }
      await new Promise((next) => setTimeout(next, 1000));
    }
  })();
  return () => stop.abort();
}

/** The answer, or the reason why there is none */
async function ask<T>(path: string): Promise<T | string> {
  try {
    const answer = await fetch(path, { headers: { Authorization: `Bearer ${readKey()}` } });
    return answer.ok ? ((await answer.json()) as T) : await answer.text();
  } catch {
    return 'abcc serve is not running.';
  }
}

/** What `abcc serve` knows about the models of its server */
export const askModels = () => ask<Models>('/api/models');
/** What a task's last try changed */
export const askResult = (task: number) => ask<Result>(`/api/result/${task}`);

/** Presses a button. The answer is why it did not work, or null. */
export async function send(order: Order): Promise<string | null> {
  try {
    const answer = await fetch('/api/order', { method: 'POST', headers: { Authorization: `Bearer ${readKey()}` }, body: JSON.stringify(order) });
    return answer.ok ? null : (await answer.text()) || `That did not work (${answer.status}).`;
  } catch {
    return 'abcc serve is not running, so nothing was changed.';
  }
}
