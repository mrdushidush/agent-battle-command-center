import { type ReactNode, useEffect, useRef, useState } from 'react';
import { type TaskView, isOver, isRunning, results } from '../log/campaign';
import { feedOf, useCampaign, watch } from '../log/store';
import { commandWords } from '../log/command';
import { stuckWords } from '../log/stuck';
import { taskPhase } from '../war/board';
import { clockText, phaseLook } from '../war/wallScreen';
import { word } from '../war/words';
import { Button, useOrder } from './Button';
import { Speech, Story } from './Story';
import { Words } from './Words';
import { useNow } from './useNow';

/** What the buttons for one task are, from what is happening to it */
function Orders({ task, mine, onTalk }: { task: TaskView; mine: boolean; onTalk: () => void }) {
  const { busy, trouble, press } = useOrder();
  const [asking, setAsking] = useState<'stop' | 'redirect' | null>(null);
  const running = isRunning(task);
  const held = task.state === 'holding';
  const asks = task.state === 'awaiting_orders';
  // what was asked about a moment ago may not be there any more
  useEffect(() => setAsking(null), [task.id, task.state]);

  if (isOver(task) || task.state === 'commandeered') return null;
  if (running && !mine) {
    return <p className="text-gray-400">This page did not start this run, so its buttons are in the terminal it runs in. If that terminal is closed, press Start: the task is taken up again.</p>;
  }
  if (asking === 'redirect') {
    return (
      <Words
        label={`What should it do instead? ${running ? 'It stops now and goes on with your words.' : 'It goes on from its last work, with your words.'}`}
        busy={busy}
        trouble={trouble}
        onCancel={() => setAsking(null)}
        onSend={(prompt) => void press({ order: 'redirect', task: task.id, prompt }).then((done) => done && setAsking(null))}
      />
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
      {asks && <p className="font-sans leading-snug text-amber-200">{task.talk?.state === 'answered' ? 'The CTO has answered you.' : stuckWords(task)}</p>}
      <div className="flex flex-wrap gap-2">
        {running && task.ordered !== 'close' && (
          <Button disabled={busy || task.ordered !== null} onClick={() => void press({ order: 'pause', task: task.id })}>
            {task.ordered === 'pause' ? 'Pausing after this step…' : 'Pause'}
          </Button>
        )}
        {held && (
          <Button strong disabled={busy} onClick={() => void press({ order: 'continue', task: task.id })}>
            Continue
          </Button>
        )}
        {asks && (
          <>
            <Button disabled={busy} onClick={() => void press({ order: 'continue', task: task.id })}>
              Try again
            </Button>
            <Button strong onClick={onTalk}>
              Talk to the CTO
            </Button>
          </>
        )}
        {(running || held) && <Button onClick={() => setAsking('redirect')}>Redirect</Button>}
        <Button onClick={() => setAsking('stop')}>{running ? 'Stop' : 'Remove'}</Button>
      </div>
      {trouble && <p className="text-rose-300">{trouble}</p>}
    </div>
  );
}

/** A command that nobody knows waits for a yes or a no */
export function Question({ task, mine, hint }: { task: TaskView; mine: boolean; hint: ReactNode }) {
  const { busy, trouble, press } = useOrder();
  const [other, setOther] = useState<'stop' | 'redirect' | null>(null);
  const box = useRef<HTMLElement>(null);
  // on the card and not on a button: nobody should allow it with a key they were just about to press
  useEffect(() => box.current?.focus(), []);
  if (!task.asks || !mine) return null;
  const { seq, command } = task.asks;
  const does = commandWords(command);
  const answer = (allowed: boolean) => void press({ order: 'answer', asked: seq, allowed });
  return (
    <section ref={box} tabIndex={-1} role="alertdialog" aria-label="A command needs your answer" className="glass absolute inset-x-0 top-[34%] z-20 mx-auto max-h-[62%] w-[min(50rem,calc(100%-2rem))] space-y-3 overflow-y-auto border-amber-300/60! bg-[rgb(7_9_11/0.95)] p-6 text-sm outline-none!">
      <h2 className="text-lg text-amber-200">The crew wants to run a command</h2>
      <p className="truncate text-gray-300" title={task.title}>
        For: {task.title}
      </p>
      {does.length > 0 && (
        <ul className="font-sans text-base leading-snug text-gray-100">
          {does.map((says) => (
            <li key={says}>{says}</li>
          ))}
        </ul>
      )}
      <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-white/15 bg-black/60 p-3 text-base text-gray-100">{command}</pre>
      {hint}
      <p className="text-gray-400">It is not one of the commands that only read, build or test. The task waits until you answer.</p>
      {other === 'redirect' ? (
        <Words
          label="What should it do instead? The command does not run, and the crew goes on with your words."
          busy={busy}
          trouble={trouble}
          onCancel={() => setOther(null)}
          onSend={(prompt) => void press({ order: 'redirect', task: task.id, prompt })}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button strong disabled={busy} onClick={() => answer(true)}>
            Allow
          </Button>
          <Button disabled={busy} onClick={() => answer(false)}>
            Refuse
          </Button>
          <Button onClick={() => setOther('redirect')}>Do something else</Button>
          <span className="ml-auto" />
          {other === 'stop' ? (
            <>
              <Button disabled={busy} onClick={() => void press({ order: 'stop', task: task.id })}>
                Yes, stop the task
              </Button>
              <Button onClick={() => setOther(null)}>Let it go on</Button>
            </>
          ) : (
            <Button onClick={() => setOther('stop')}>Stop the task</Button>
          )}
        </div>
      )}
      {trouble && other !== 'redirect' && <p className="text-rose-300">{trouble}</p>}
    </section>
  );
}

/** One task from close up: its buttons, what happened to it, and what happens right now */
export function Feed({ task, brief, other, onOther, onResult, onTalk, onClose }: { task: TaskView; /** There is little room: leave out what the model says */ brief: boolean; other: TaskView | undefined; onOther: () => void; onResult: () => void; onTalk: () => void; onClose: (() => void) | undefined }) {
  const { status, tasks, replaying } = useCampaign();
  const running = isRunning(task);
  const now = useNow(running);
  const lines = feedOf(task.id);
  const ready = results(tasks).includes(task);
  const look = phaseLook[taskPhase(task)];
  const took = task.startedAt ? ((task.finishedAt ?? now) - task.startedAt) / 1000 : null;

  return (
    <section aria-label="Live feed" className={`glass flex min-h-0 flex-col overflow-hidden ${lines.length > 0 || running ? 'flex-1' : ''} bg-[rgb(7_9_11/0.82)]`}>
      <header className="shrink-0 space-y-2 border-b border-white/10 p-3">
        <div className="flex items-start gap-2">
          <h2 className="line-clamp-2 min-w-0 flex-1 text-base text-gray-100" title={task.prompt}>
            {task.title}
          </h2>
          {onClose && <Button onClick={onClose}>Close</Button>}
        </div>
        <p className="flex gap-3">
          <span style={{ color: look.colour }}>{word(taskPhase(task))}</span>
          {task.tries > 1 && <span>try {task.tries}</span>}
          {took !== null && <span className="ml-auto tabular-nums">{clockText(took)}</span>}
        </p>
        {!replaying && <Orders task={task} mine={status.running} onTalk={onTalk} />}
        {!replaying && task.tries > 0 && !running && task.state !== 'queued' && (
          <div className="flex gap-2">
            <Button strong={ready} onClick={onResult}>
              {ready ? 'See the result' : 'See what it changed'}
            </Button>
            <Button onClick={() => watch(task.order)}>Watch again</Button>
          </div>
        )}
        {other && (
          <button type="button" onClick={onOther} className="cursor-pointer text-left text-sky-300 underline underline-offset-2">
            Show the task that is running
          </button>
        )}
      </header>
      <Story of={task} lines={lines} empty={running ? '' : 'Nothing has happened to this task yet.'} />
      {running && status.running && !task.asks && !brief && <Speech key={task.id} idle={taskPhase(task) === 'testing' ? 'Checking' : 'Reading what it has so far'} />}
    </section>
  );
}
