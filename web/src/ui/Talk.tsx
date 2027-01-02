import { useEffect, useRef, useState } from 'react';
import { type TaskView, isRunning } from '../log/campaign';
import { askResult, currentPlace } from '../log/follow';
import { useCampaign } from '../log/store';
import { stuckWords } from '../log/stuck';
import { Button, useOrder } from './Button';
import { CloseIt, DoItAgain, closeWords } from './Close';
import { Panel } from './Order';
import { Prose } from './Prose';
import { Speech } from './Story';

const DRAFT = (task: number) => `abcc-talk-${currentPlace()}-${task}`;

/** The first thing is often nothing but the question that the button asks */
const saidText = (text: string, first: boolean) => text || (first ? 'What went wrong?' : 'Please try that again.');

/**
 * The operator and the CTO about a task that is stuck. The CTO reads what the
 * crew left and says what went wrong, and then what the crew should be told.
 * The crew goes on when the operator presses the button for it, and not before.
 */
export function TalkPanel({ task, onClose, onResult, onGone }: { task: TaskView; onClose: () => void; onResult: () => void; /** The crew goes on */ onGone: () => void }) {
  const { status, tasks } = useCampaign();
  const { busy, trouble, press } = useOrder();
  const [text, setText] = useState(() => sessionStorage.getItem(DRAFT(task.id)) ?? '');
  const write = (words: string) => {
    setText(words);
    sessionStorage.setItem(DRAFT(task.id), words);
  };
  const { talk } = task;
  // other work may have gone into the project since then, in the same place
  const [work, setWork] = useState<{ moved: readonly string[]; nothing: boolean } | null>(null);
  const moved = work?.moved ?? [];
  useEffect(() => {
    let here = true;
    void askResult(task.id).then((result) => here && typeof result === 'object' && setWork({ moved: result.in_the_way, nothing: !result.patch.trim() }));
    return () => void (here = false);
  }, [task.id, talk?.state]);
  const words = text.trim();
  const waits = talk?.state === 'waiting' || talk?.state === 'thinking';
  // it was said, but no model was there, or the program was closed in the middle
  const asleep = waits && !status.running && !status.loading;
  const thinks = talk?.state === 'thinking' && status.running;
  const proposal = talk?.state === 'answered' ? talk.proposal : '';
  const say = async (what: string) => {
    if (!busy && (await press({ order: 'talk', task: task.id, text: what })) && what) write('');
  };
  const goOn = async (order: Parameters<typeof press>[0]) => {
    if (busy || !(await press(order))) return;
    sessionStorage.removeItem(DRAFT(task.id));
    onGone();
  };
  const end = useRef<HTMLDivElement>(null);
  // in braces: Chrome answers with a promise, and React takes what comes back for a clean-up
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [talk?.said.length, talk?.state]);

  return (
    <Panel label="Talk to the CTO" title="Talk to the CTO" subject={task.title} hint={task.prompt} form="small" onClose={onClose}>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 font-sans text-base leading-snug">
        <p className="text-amber-200">{stuckWords(task)}</p>
        {!talk && <p className="text-gray-300">The CTO reads what the crew has left and tells you what went wrong. Then you decide together what the crew should do, and it goes on when you say so.</p>}
        {talk?.said.map(({ who, text }, i) => (
          <div key={i} className={who === 'you' ? 'ml-[15%] rounded-sm bg-sky-300/10 px-3 py-2 text-sky-100' : 'mr-[8%]'}>
            <p className={`font-mono text-xs ${who === 'you' ? 'text-sky-300' : 'text-amber-200'}`}>{who === 'you' ? 'You' : 'CTO'}</p>
            {who === 'you' ? <p className="whitespace-pre-wrap break-words">{saidText(text, i === 0)}</p> : <Prose className="text-gray-100">{text}</Prose>}
          </div>
        ))}
        {talk?.state === 'failed' && <p className="text-rose-300">The CTO gave no answer. {talk.trouble}</p>}
        {proposal && (
          <section aria-label="What the crew will be told" className="rounded-sm border border-amber-300/40 bg-black/40 px-4 py-3">
            <h3 className="mb-2 font-mono text-sm text-amber-200">This is what the crew will be told</h3>
            <Prose className="text-gray-100">{proposal}</Prose>
          </section>
        )}
        <div ref={end} />
      </div>
      {thinks && <Speech key={talk.turn} idle="Reading what the crew has left" />}
      <footer className="shrink-0 space-y-3 border-t border-white/10 p-4">
        {waits ? (
          <div className="flex flex-wrap items-center gap-3">
            {asleep && (
              <Button strong disabled={busy} onClick={() => void say('')}>
                Try again
              </Button>
            )}
            <Button disabled={busy} onClick={() => void press({ order: 'leave', task: task.id }).then((done) => done && onClose())}>
              Stop the CTO
            </Button>
            <span className={status.trouble ? 'text-rose-300' : 'text-gray-300'}>
              {asleep ? (status.trouble ?? 'The CTO was interrupted.') : thinks ? 'This can take a minute.' : tasks.some(isRunning) ? 'The CTO comes as soon as the task that runs now is done.' : 'Getting the model ready…'}
            </span>
          </div>
        ) : (
          <>
            {moved.length > 0 ? (
              <DoItAgain moved={moved} told={!!proposal} busy={busy} onPress={() => void goOn({ order: 'again', task: task.id })} />
            ) : (
              work && talk?.state === 'answered' && talk.done && <CloseIt strong={!words} busy={busy} nothing={work.nothing} onPress={() => void goOn({ order: 'close', task: task.id })} />
            )}
            {proposal && !moved.length && (
              <div className="flex flex-wrap items-center gap-3">
                <Button strong disabled={busy} onClick={() => void goOn({ order: 'agree', task: task.id })}>
                  Yes, go on with this
                </Button>
                <span className="text-gray-400">Or say what should be different.</span>
              </div>
            )}
            <textarea
              autoFocus
              aria-label="What you say to the CTO"
              rows={Math.min(8, Math.max(2, text.split('\n').length))}
              value={text}
              onChange={(e) => write(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && words) {
                  e.preventDefault();
                  void say(words);
                }
              }}
              placeholder={talk ? 'Your answer, or another question' : 'Ask something, or say what you think went wrong. You can also leave this empty.'}
              className="block w-full resize-none rounded-sm border border-white/20 bg-black/60 p-3 font-sans text-base text-gray-100 placeholder:text-gray-400"
            />
            <div className="flex flex-wrap items-center gap-2">
              {words || !talk ? (
                <Button strong={!proposal || !!words} disabled={busy} onClick={() => void say(words)}>
                  {words ? 'Send to the CTO' : 'Ask what went wrong'}
                </Button>
              ) : (
                talk.state === 'failed' && (
                  <Button strong disabled={busy} onClick={() => void say('')}>
                    Try again
                  </Button>
                )
              )}
              {words && (
                <Button disabled={busy} onClick={() => void goOn({ order: 'redirect', task: task.id, prompt: words })}>
                  Tell the crew directly
                </Button>
              )}
              <span className="ml-auto" />
              {work && !moved.length && !talk?.done && (
                <Button disabled={busy} title={closeWords(work.nothing)} onClick={() => void goOn({ order: 'close', task: task.id })}>
                  Close it as done
                </Button>
              )}
              <Button onClick={onResult}>See what it changed</Button>
            </div>
          </>
        )}
        {trouble && (
          <p role="alert" className="text-rose-300">
            {trouble}
          </p>
        )}
      </footer>
    </Panel>
  );
}
