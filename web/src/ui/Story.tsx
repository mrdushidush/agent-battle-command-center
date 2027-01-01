import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { OrderView, TaskView } from '../log/campaign';
import type { Piece } from '../log/events';
import type { Line } from '../log/feed';
import { nextToRead, readingTime } from '../log/sentences';
import { useVoice } from '../log/store';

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
function useReading(pieces: readonly Piece[], turn: number): readonly { at: number; text: string }[] {
  const [shown, setShown] = useState<readonly { at: number; text: string }[]>([]);
  const now = useRef({ turn, words: '' });
  now.current = { turn, words: pieces.map((p) => ('text' in p ? p.text : '\n')).join('\n') };
  useEffect(() => {
    let read = { turn: -1, to: 0 };
    let timer = 0;
    const next = () => {
      const { turn, words } = now.current;
      if (turn !== read.turn) read = { turn, to: 0 };
      const sentence = nextToRead(words, read.to);
      if (sentence) {
        read.to = sentence.end;
        // numbered, because a model does say the same thing twice
        setShown((before) => [...before, { at: (before.at(-1)?.at ?? 0) + 1, text: sentence.text }].slice(-KEPT));
      }
      timer = window.setTimeout(next, sentence ? readingTime(sentence.text) : 250);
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

/** What the model says right now. `idle`: what it does while it says nothing. */
export function Speech({ idle }: { idle: string }) {
  const { pieces, turn, doing } = useVoice();
  const last: Piece | undefined = pieces.at(-1);
  const shown = useReading(pieces, turn);
  return (
    <div className="flex min-h-11 shrink flex-col gap-2 overflow-hidden border-t border-white/10 p-3" aria-live="off">
      <p className="flex shrink-0 items-center gap-2 text-sky-200">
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
                  : idle}
        </span>
      </p>
      {shown.length > 0 && (
        <div className="flex h-[clamp(7rem,20vh,13rem)] min-h-0 shrink flex-col justify-end gap-2 overflow-hidden font-sans text-sm leading-snug text-gray-100 mask-t-from-60%">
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

/** What happened, line by line. It stays at the end, unless somebody scrolled up to read. `of`: whose story it is. */
export function Story({ of, lines, empty }: { of: TaskView | OrderView; lines: readonly Line[]; empty: string }) {
  const box = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const seen = useRef(0);
  // A new line glides in; the story of another one is there at once.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const other = seen.current !== of.id;
    if (other) stuck.current = true;
    seen.current = of.id;
    if (stuck.current) el.scrollTo({ top: el.scrollHeight, behavior: other || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }, [lines.length, of]);
  return (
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
      className="min-h-14 flex-1 overflow-y-auto p-3"
    >
      {lines.length === 0 && empty && <p className="text-gray-400">{empty}</p>}
      <ol className="space-y-1.5">
        {lines.map((line) => (
          <Row key={line.seq} line={line} />
        ))}
      </ol>
    </div>
  );
}
