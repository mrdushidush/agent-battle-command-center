import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { OrderView } from '../log/campaign';
import type { Question } from '../log/events';
import { currentPlace } from '../log/follow';
import { feedOf, useCampaign } from '../log/store';
import { Button, useOrder } from './Button';
import { Prose } from './Prose';
import { Speech, Story } from './Story';
import { Words } from './Words';

/** To read a lot; to read a little and decide; beside the land, in the place of the feed */
const FORM = {
  large: 'absolute inset-x-0 bottom-4 top-14 z-20 mx-auto w-[min(88rem,calc(100%-2rem))] bg-[rgb(7_9_11/0.95)]',
  small: 'absolute inset-x-0 top-[12%] z-20 mx-auto max-h-[calc(88%-1rem)] w-[min(60rem,calc(100%-2rem))] bg-[rgb(7_9_11/0.95)]',
  beside: 'min-h-0 flex-1 overflow-hidden bg-[rgb(7_9_11/0.82)]',
};

/** The panel that it is about now. The rest of the page is dark while one is open in the middle. */
export function Panel({ label, title, subject, hint, form = 'large', onClose, children }: { label: string; title: ReactNode; subject?: string; hint?: string; form?: keyof typeof FORM; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    // a field that wants the cursor has it by now
    if (!box.current?.contains(document.activeElement)) box.current?.focus();
  }, []);
  return (
    <section
      ref={box}
      tabIndex={-1}
      aria-label={label}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
      className={`glass flex flex-col text-sm outline-none! ${FORM[form]}`}
    >
      <header className="flex shrink-0 items-start gap-3 border-b border-white/10 px-5 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-amber-200">{title}</h2>
          {subject && (
            <p className="line-clamp-2 text-base text-gray-100" title={hint}>
              {subject}
            </p>
          )}
        </div>
        <Button onClick={onClose}>Close</Button>
      </header>
      {children}
    </section>
  );
}

function Trouble({ children }: { children: string }) {
  return children ? (
    <p role="alert" className="whitespace-pre-wrap text-rose-300">
      {children}
    </p>
  ) : null;
}

const DRAFT = () => `abcc-order-${currentPlace()}`;

/** Where the operator writes what they want. `onGiven` hears the last mission there was before, or null when there is no plan to wait for. */
export function OrderForm({ eager, onGiven }: { /** Put the cursor in it */ eager: boolean; onGiven: (last: number | null) => void }) {
  const { busy, trouble, press } = useOrder();
  const { missions } = useCampaign();
  // closed by mistake, it is still there
  const [text, setText] = useState(() => sessionStorage.getItem(DRAFT()) ?? '');
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => void (eager && field.current?.focus()), [eager]);
  const write = (words: string) => {
    setText(words);
    sessionStorage.setItem(DRAFT(), words);
  };
  const give = async (plan: boolean) => {
    const last = Math.max(0, ...missions.keys());
    if (busy || !text.trim() || !(await press({ order: 'give', text, plan }))) return;
    sessionStorage.removeItem(DRAFT());
    setText('');
    onGiven(plan ? last : null);
  };
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void give(true);
      }}
    >
      <h2 className="text-base text-amber-100">What do you want done?</h2>
      <textarea
        ref={field}
        aria-label="Your order"
        value={text}
        rows={Math.min(12, Math.max(3, text.split('\n').length + 1))}
        onChange={(e) => write(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void give(true);
        }}
        placeholder="In your own words. For example: Add a page that shows the five newest scores, and a button that clears them."
        className="block w-full resize-none rounded-sm border border-white/20 bg-black/60 p-3 font-sans text-base text-gray-100 placeholder:text-gray-400"
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Button strong disabled={busy || !text.trim()} onClick={() => void give(true)}>
          Make a plan
        </Button>
        <Button disabled={busy || !text.trim()} onClick={() => void give(false)}>
          Do it right away
        </Button>
        <span className="text-xs text-gray-400">A plan is for larger work: you see the tasks before anybody starts.</span>
      </div>
      <Trouble>{trouble}</Trouble>
    </form>
  );
}

/** What goes back to the CTO: each question with its answer, so that they can't be mixed up */
export const answersText = (questions: readonly Question[], answers: readonly string[]) =>
  questions.map((q, i) => `${q.text}\n${answers[i]?.trim() || 'You decide.'}`).join('\n\n');

function Questions({ order }: { order: OrderView }) {
  const { busy, trouble, press } = useOrder();
  const [answers, setAnswers] = useState<readonly string[]>([]);
  const answer = (at: number, text: string) => setAnswers((before) => order.questions.map((_, i) => (i === at ? text : (before[i] ?? ''))));
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        void press({ order: 'reply', mission: order.id, text: answersText(order.questions, answers) });
      }}
    >
      <ol className="min-h-0 flex-1 space-y-6 overflow-y-auto p-3">
        {order.questions.map((q, i) => (
          <li key={i}>
            <fieldset className="space-y-2">
              <legend className="text-base text-gray-100">
                <Prose>{q.text}</Prose>
              </legend>
              <div className="flex flex-wrap gap-2">
                {q.suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={answers[i] === s}
                    onClick={() => answer(i, answers[i] === s ? '' : s)}
                    className="cursor-pointer rounded-sm border border-white/20 px-2.5 py-1 text-left text-gray-200 hover:bg-white/10 aria-pressed:border-amber-300/70 aria-pressed:bg-amber-300/20 aria-pressed:text-amber-100"
                  >
                    {s}
                  </button>
                ))}
              </div>
              <input
                aria-label={`Your own answer to: ${q.text}`}
                value={q.suggestions.includes(answers[i] ?? '') ? '' : (answers[i] ?? '')}
                onChange={(e) => answer(i, e.target.value)}
                placeholder="Or in your own words. Leave it empty and the CTO decides."
                className="w-full max-w-2xl rounded-sm border border-white/20 bg-black/60 p-2 text-gray-100 placeholder:text-gray-500"
              />
            </fieldset>
          </li>
        ))}
      </ol>
      <footer className="shrink-0 space-y-2 border-t border-white/10 p-3">
        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            disabled={busy}
            className="cursor-pointer rounded-sm border border-amber-300/70 bg-amber-300/20 px-2.5 py-1 text-amber-100 enabled:hover:bg-amber-300/35 disabled:cursor-default disabled:opacity-50"
          >
            {answers.some((a) => a.trim()) ? 'Send the answers' : 'Let the CTO decide'}
          </button>
          <Drop order={order} />
        </div>
        <Trouble>{trouble}</Trouble>
      </footer>
    </form>
  );
}

/** One click more than the other buttons, because there is no way back */
function Drop({ order }: { order: OrderView }) {
  const { busy, trouble, press } = useOrder();
  const [sure, setSure] = useState(false);
  if (!sure) return <Button onClick={() => setSure(true)}>Drop this order</Button>;
  return (
    <>
      <Button strong disabled={busy} onClick={() => void press({ order: 'drop', mission: order.id })}>
        Yes, drop it
      </Button>
      <Button onClick={() => setSure(false)}>Keep it</Button>
      <Trouble>{trouble}</Trouble>
    </>
  );
}

function Plan({ order }: { order: OrderView }) {
  const { busy, trouble, press } = useOrder();
  const [without, setWithout] = useState<readonly number[]>([]);
  const [changing, setChanging] = useState(false);
  const left = order.plan.length - without.length;
  return (
    <>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {order.summary && <Prose className="max-w-3xl text-base text-gray-100">{order.summary}</Prose>}
        <ol className="space-y-2">
          {order.plan.map((task, i) => {
            const out = without.includes(i);
            return (
              <li key={i} className={`rounded-sm border border-white/10 bg-black/40 ${out ? 'opacity-50' : ''}`}>
                <details open={order.plan.length === 1}>
                  <summary className="flex cursor-pointer items-baseline gap-3 px-3 py-2 hover:bg-white/5">
                    <span className="text-amber-200">{i + 1}</span>
                    <span className={`min-w-0 flex-1 text-sm text-gray-100 ${out ? 'line-through' : ''}`}>{task.title}</span>
                    <span className="shrink-0 text-gray-400">level {task.level}</span>
                  </summary>
                  <Prose className="max-w-3xl px-3 pb-3 pl-9 text-sm text-gray-300">{task.prompt}</Prose>
                  {order.plan.length > 1 && (
                    <div className="px-3 pb-3 pl-9">
                      <Button onClick={() => setWithout((w) => (out ? w.filter((n) => n !== i) : [...w, i]))}>{out ? 'Put it back' : 'Leave it out'}</Button>
                    </div>
                  )}
                </details>
              </li>
            );
          })}
        </ol>
      </div>
      <footer className="shrink-0 space-y-2 border-t border-white/10 p-3">
        {changing ? (
          <Words
            label="What should be different? The CTO plans again with your words."
            busy={busy}
            trouble={trouble}
            onCancel={() => setChanging(false)}
            onSend={(text) => void press({ order: 'reply', mission: order.id, text })}
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Button strong disabled={busy || left === 0} onClick={() => void press({ order: 'begin', mission: order.id, without: [...without] })}>
                {left === 1 ? 'Start this task' : `Start these ${left} tasks`}
              </Button>
              <Button onClick={() => setChanging(true)}>Change the plan</Button>
              <Drop order={order} />
              <span className="text-gray-400">{left > 1 ? 'The crew does them one after the other. You see all of it before it is accepted.' : 'You see the work before it is accepted.'}</span>
            </div>
            <Trouble>{trouble}</Trouble>
          </>
        )}
      </footer>
    </>
  );
}

const TITLE: Record<OrderView['state'], string> = {
  waiting: 'This order waits for the CTO',
  planning: 'The CTO is planning',
  asks: 'The CTO wants to know',
  planned: 'The plan. Is this what you want?',
  failed: 'The CTO could not make a plan',
  closed: '',
};

/** An order from the first words to the tasks: what the CTO does, asks and proposes */
export function OrderPanel({ order, beside, onClose }: { order: OrderView; /** The CTO is at it: the land stays in sight */ beside?: boolean; onClose: () => void }) {
  const { status } = useCampaign();
  const { busy, trouble, press } = useOrder();
  // a plan that a closed program left in the middle is made again by the next run
  const busyNow = order.state === 'planning' && status.running;
  return (
    <Panel label="Order" title={TITLE[busyNow || order.state !== 'planning' ? order.state : 'waiting']} subject={order.text} hint={order.text} form={beside ? 'beside' : 'small'} onClose={onClose}>
      {order.state === 'asks' ? (
        <Questions order={order} />
      ) : order.state === 'planned' ? (
        <Plan key={order.plan.map((t) => t.title).join()} order={order} />
      ) : (
        <>
          <Story of={order} lines={feedOf(order.id)} empty="" />
          {busyNow && <Speech key={order.id} idle="Reading the repository" />}
          <footer className="shrink-0 space-y-2 border-t border-white/10 p-3">
            {order.state === 'failed' && <p className="max-w-3xl text-gray-100">{order.trouble}</p>}
            {!status.running && order.state !== 'failed' && <p>Nobody is at work. Press Start, and the CTO begins with it.</p>}
            {status.running && order.state === 'waiting' && <p>The CTO plans it as soon as the task that runs now is done.</p>}
            <div className="flex flex-wrap gap-2">
              {order.state === 'failed' && (
                <Button strong disabled={busy} onClick={() => void press({ order: 'reply', mission: order.id, text: '' })}>
                  Try again
                </Button>
              )}
              {!status.running && order.state !== 'failed' && (
                <Button strong disabled={busy} onClick={() => void press({ order: 'start' })}>
                  Start
                </Button>
              )}
              {!busyNow && (
                <Button disabled={busy} onClick={() => void press({ order: 'whole', mission: order.id })}>
                  Do it as one task, without a plan
                </Button>
              )}
              <Drop order={order} />
            </div>
            <Trouble>{trouble}</Trouble>
          </footer>
        </>
      )}
    </Panel>
  );
}
