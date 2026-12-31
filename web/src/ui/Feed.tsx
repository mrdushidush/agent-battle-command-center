import { type ReactNode, memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type TaskView, isOver, isRunning } from '../log/campaign';
import type { Order, Piece } from '../log/events';
import type { Line } from '../log/feed';
import { send } from '../log/follow';
import { nextToRead, readingTime, sentences } from '../log/sentences';
import { feedOf, useCampaign, useVoice } from '../log/store';
import { taskPhase } from '../war/board';
import { clockText, phaseLook } from '../war/wallScreen';
import { useNow } from './useNow';

export function Button({ onClick, disabled, strong, children }: { onClick: () => void; disabled?: boolean; strong?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`cursor-pointer rounded-sm border px-2.5 py-1 disabled:cursor-default disabled:opacity-50 ${strong ? 'border-amber-300/70 bg-amber-300/20 text-amber-100 enabled:hover:bg-amber-300/35' : 'border-white/20 text-gray-200 enabled:hover:bg-white/10'}`}
    >
      {children}
    </button>
  );
}

/** Presses buttons, one at a time, and keeps what went wrong */
export function useOrder() {
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState('');
  const press = async (order: Order) => {
    setBusy(true);
    const why = await send(order);
    setTrouble(why ?? '');
    setBusy(false);
    return !why;
  };
  return { busy, trouble, press };
}

/** What the buttons for one task are, from what is happening to it */
function Orders({ task, mine }: { task: TaskView; mine: boolean }) {
  const { busy, trouble, press } = useOrder();
  const [asking, setAsking] = useState<'stop' | 'redirect' | null>(null);
  const [words, setWords] = useState('');
  const running = isRunning(task);
  const held = task.state === 'holding';
  const asks = task.state === 'awaiting_orders';
  // what was asked about a moment ago may not be there any more
  useEffect(() => setAsking(null), [task.id, task.state]);

  if (isOver(task) || task.state === 'commandeered') return null;
  if (running && !mine) {
    return <p className="text-gray-400">This page did not start this run, so its buttons are in the terminal it runs in. If that terminal is closed, press Start: the task is taken up again.</p>;
  }
  const redirect = async () => {
    if (words.trim() && (await press({ order: 'redirect', task: task.id, prompt: words.trim() }))) {
      setWords('');
      setAsking(null);
    }
  };
  if (asking === 'redirect') {
    return (
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void redirect();
        }}
      >
        <label className="block text-gray-200" htmlFor="redirect">
          {asks ? 'What should it do?' : 'What should it do instead?'} {running ? 'It stops now and goes on with your words.' : 'It goes on from its last work, with your words.'}
        </label>
        <textarea
          id="redirect"
          autoFocus
          rows={3}
          value={words}
          onChange={(e) => setWords(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setAsking(null);
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void redirect();
            }
          }}
          className="w-full resize-y rounded-sm border border-white/20 bg-black/60 p-2 text-gray-100"
        />
        <div className="flex gap-2">
          <Button strong disabled={busy || !words.trim()} onClick={() => void redirect()}>
            Send
          </Button>
          <Button onClick={() => setAsking(null)}>Cancel</Button>
        </div>
        {trouble && <p className="text-rose-300">{trouble}</p>}
      </form>
    );
  }
  if (asking === 'stop') {
    return (
      <div className="space-y-2">
        <p className="text-gray-200">{running ? 'Stop it now? What it did on this task is not used.' : 'Remove this task? What it did so far is not used.'}</p>
        <div className="flex gap-2">
          <Button strong disabled={busy} onClick={() => void press({ order: 'stop', task: task.id }).then((done) => done && setAsking(null))}>
            {running ? 'Stop it' : 'Remove it'}
          </Button>
          <Button onClick={() => setAsking(null)}>{running ? 'Let it go on' : 'Keep it'}</Button>
        </div>
        {trouble && <p className="text-rose-300">{trouble}</p>}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {running && (
          <Button disabled={busy || task.ordered !== null} onClick={() => void press({ order: 'pause', task: task.id })}>
            {task.ordered === 'pause' ? 'Pausing after this step…' : 'Pause'}
          </Button>
        )}
        {held && (
          <Button strong disabled={busy} onClick={() => void press({ order: 'continue', task: task.id })}>
            Continue
          </Button>
        )}
        {(running || held || asks) && (
          <Button strong={asks} onClick={() => setAsking('redirect')}>
            {asks ? 'Answer' : 'Redirect'}
          </Button>
        )}
        <Button onClick={() => setAsking('stop')}>{running ? 'Stop' : 'Remove'}</Button>
      </div>
      {trouble && <p className="text-rose-300">{trouble}</p>}
    </div>
  );
}

/** A command that nobody knows waits for a yes or a no */
export function Question({ task, mine }: { task: TaskView; mine: boolean }) {
  const { busy, trouble, press } = useOrder();
  if (!task.asks || !mine) return null;
  const { seq, command } = task.asks;
  const answer = (allowed: boolean) => void press({ order: 'answer', asked: seq, allowed });
  return (
    <section role="alertdialog" aria-label="A command needs your answer" className="glass space-y-2 border-amber-300/60! p-3">
      <h2 className="text-sm text-amber-200">May it run this command?</h2>
      <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-black/60 p-2 text-gray-100">{command}</pre>
      <p className="text-gray-400">It is not one of the commands that only read, build or test. The task waits until you answer.</p>
      <div className="flex gap-2">
        <Button strong disabled={busy} onClick={() => answer(true)}>
          Allow
        </Button>
        <Button disabled={busy} onClick={() => answer(false)}>
          Refuse
        </Button>
      </div>
      {trouble && <p className="text-rose-300">{trouble}</p>}
    </section>
  );
}

const MARK: Record<Line['kind'], string> = { part: '', step: '·', say: '', check: '', you: '›', ask: '?', end: '' };
const COLOUR: Record<Line['kind'], string> = {
  part: 'text-amber-200',
  step: 'text-gray-300',
  say: 'text-gray-100',
  check: 'text-gray-200',
  you: 'text-sky-300',
  ask: 'text-amber-300',
  end: 'text-gray-100',
};
const sign = (ok: boolean | null) => (ok === null ? null : <span className={ok ? 'text-emerald-300' : 'text-rose-300'}>{ok ? '✓' : '✗'}</span>);
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

const Row = memo(function Row({ line }: { line: Line }) {
  const text = (
    <>
      <span className="w-3 shrink-0 text-center">{sign(line.ok) ?? MARK[line.kind]}</span>
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{line.text}</span>
    </>
  );
  const look = `flex gap-1.5 ${line.quiet ? 'text-gray-400' : COLOUR[line.kind]} ${line.kind === 'part' ? 'mt-4 text-sm' : line.kind === 'say' ? 'font-sans text-sm leading-snug' : ''}`;
  if (!line.more) return <li className={look} title={time(line.at)}>{text}</li>;
  return (
    <li title={time(line.at)}>
      <details>
        <summary className={`${look} cursor-pointer list-none hover:bg-white/5`}>
          {text}
          <span className="shrink-0 text-gray-500">more</span>
        </summary>
        <pre className="my-1 ml-4 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-black/60 p-2 text-gray-300">{line.more}</pre>
      </details>
    </li>
  );
});

const WRITING: Record<string, string> = { edit_file: 'Writing a change', write_file: 'Writing a file', apply_patch: 'Writing a change', bash: 'Writing a command' };

/** What a call that runs right now does, in words */
export function doingText(tool: string, args: string): string {
  let given: { command?: string; path?: string; args?: string[]; pattern?: string } = {};
  try {
    given = JSON.parse(args) as typeof given;
  } catch {
    /* cut off, or not there: the name is enough */
  }
  if (given.command) return `Running ${given.command}`;
  if (tool === 'git' && given.args) return `Running git ${given.args.join(' ')}`;
  if (tool === 'run_tests') return 'Running the tests';
  if (tool === 'read_file' && given.path) return `Reading ${given.path}`;
  if (given.pattern) return `Searching for ${given.pattern}`;
  return `${tool.replaceAll('_', ' ')}${given.path ? ` ${given.path}` : ''}`;
}

/** How many sentences stay on the screen, the older ones paler */
const KEPT = 5;

/** The model's words as sentences, one after the other, at the speed of a reader */
function useReading(pieces: readonly Piece[]): readonly { at: number; text: string }[] {
  const [shown, setShown] = useState<readonly { at: number; text: string }[]>([]);
  const words = useRef('');
  words.current = pieces.map((p) => ('text' in p ? p.text : '\n')).join('\n');
  useEffect(() => {
    let last: string | undefined;
    let timer = 0;
    const next = () => {
      const sentence = nextToRead(sentences(words.current), last);
      if (sentence) {
        last = sentence;
        // numbered, because a model does say the same thing twice
        setShown((before) => [...before, { at: (before.at(-1)?.at ?? 0) + 1, text: sentence }].slice(-KEPT));
      }
      timer = window.setTimeout(next, sentence ? readingTime(sentence) : 250);
    };
    next();
    return () => clearTimeout(timer);
  }, []);
  return shown;
}

/** A sentence that comes up word by word, as if somebody said it */
const Spoken = memo(function Spoken({ text }: { text: string }) {
  return text.split(' ').map((word, i) => (
    <span key={i} className="appear" style={{ animationDelay: `${i * 55}ms` }}>
      {word}{' '}
    </span>
  ));
});

function Now({ task }: { task: TaskView }) {
  const { pieces, doing } = useVoice();
  const last: Piece | undefined = pieces.at(-1);
  const shown = useReading(pieces);
  if (task.asks) return null;
  return (
    <div className="shrink-0 space-y-2 border-t border-white/10 p-3" aria-live="off">
      <p className="flex items-center gap-2 text-sky-200">
        <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-sky-300 motion-reduce:animate-none" />
        <span className="min-w-0 truncate">
          {doing
            ? doingText(doing.tool, doing.arguments)
            : last?.kind === 'writing'
              ? `${WRITING[last.tool] ?? `Calling ${last.tool.replaceAll('_', ' ')}`}…`
              : last?.kind === 'thinking'
                ? 'Thinking aloud'
                : last?.kind === 'text'
                  ? 'Answering'
                  : taskPhase(task) === 'testing'
                    ? 'Checking'
                    : 'Reading what it has so far'}
        </span>
      </p>
      {shown.length > 0 && (
        <div className="flex h-[clamp(7rem,20vh,13rem)] flex-col justify-end gap-2 overflow-hidden font-sans text-sm leading-snug text-gray-100 mask-t-from-60%">
          {shown.map(({ at, text }, i) => (
            <p key={at} className="transition-opacity duration-700" style={{ opacity: [1, 0.7, 0.5, 0.38, 0.3][shown.length - 1 - i] }}>
              <Spoken text={text} />
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/** One task from close up: its buttons, what happened to it, and what happens right now */
export function Feed({ task, other, onOther }: { task: TaskView; other: TaskView | undefined; onOther: () => void }) {
  const { status } = useCampaign();
  const running = isRunning(task);
  const now = useNow(running);
  const lines = feedOf(task.id);
  const box = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const seen = useRef(0);
  // Stay at the end, unless somebody scrolled up to read. A new line glides in; another task is there at once.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const other = seen.current !== task.id;
    if (other) stuck.current = true;
    seen.current = task.id;
    if (stuck.current) el.scrollTo({ top: el.scrollHeight, behavior: other || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }, [lines.length, task]);
  const look = phaseLook[taskPhase(task)];
  const took = task.startedAt ? ((task.finishedAt ?? now) - task.startedAt) / 1000 : null;

  return (
    <section aria-label="Live feed" className={`glass flex min-h-0 flex-col ${lines.length > 0 || running ? 'flex-1' : ''}`}>
      <header className="space-y-2 border-b border-white/10 p-3">
        <h2 className="line-clamp-2 text-sm text-gray-100" title={task.prompt}>
          {task.title}
        </h2>
        <p className="flex gap-3">
          <span style={{ color: look.colour }}>{look.word}</span>
          {task.tries > 1 && <span>try {task.tries}</span>}
          {took !== null && <span className="ml-auto tabular-nums">{clockText(took)}</span>}
        </p>
        <Orders task={task} mine={status.running} />
        {other && (
          <button type="button" onClick={onOther} className="cursor-pointer text-left text-sky-300 underline underline-offset-2">
            Show the task that is running
          </button>
        )}
      </header>
      <div
        ref={box}
        onWheel={(e) => {
          const el = e.currentTarget;
          stuck.current = e.deltaY > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
        onPointerDown={() => {
          stuck.current = false;
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 4) stuck.current = true;
        }}
        className="min-h-0 flex-1 overflow-y-auto p-3"
      >
        {lines.length === 0 && !running && <p className="text-gray-400">Nothing has happened to this task yet.</p>}
        <ol className="space-y-1.5">
          {lines.map((line) => (
            <Row key={line.seq} line={line} />
          ))}
        </ol>
      </div>
      {running && status.running && <Now key={task.id} task={task} />}
    </section>
  );
}
