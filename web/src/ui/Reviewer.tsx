import { type ReactNode, useCallback, useEffect, useState } from 'react';
import type { TaskView } from '../log/campaign';
import type { Finding, Status, Who } from '../log/events';
import { countText, pointsOf, spentText } from '../log/feed';
import { askReviewers } from '../log/follow';
import { type Reviewers, missing } from '../log/reviewer';
import { Button, useOrder } from './Button';

export function useReviewers(connected: boolean, open: boolean) {
  const [reviewers, setReviewers] = useState<Reviewers | string | null>(null);
  const ask = useCallback(async () => setReviewers(await askReviewers()), []);
  // opened again: somebody may have signed in in the meantime
  useEffect(() => {
    if (connected) void ask();
  }, [ask, connected, open]);
  return { reviewers, ask };
}

function Choice({ who, name, lacks, chosen, disabled, onPick, children }: { who: Who; name: string; lacks: string; chosen: boolean; disabled: boolean; onPick: () => void; children: ReactNode }) {
  return (
    <div className={`rounded-sm border p-3 ${chosen ? 'border-amber-300/50 bg-amber-300/10' : 'border-white/10'}`}>
      <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-100">
        <input type="radio" name="reviewer" value={who} checked={chosen} disabled={disabled} onChange={onPick} className="accent-amber-300" />
        {name}
      </label>
      <div className="mt-1.5 space-y-1.5 pl-5.5 font-sans leading-snug text-gray-300">
        {children}
        {lacks && <p className={chosen ? 'text-rose-300' : 'text-amber-200'}>{lacks}</p>}
      </div>
    </div>
  );
}

/** Who reads finished work, and what leaves this computer for it. Takes the place of the feed while it is open. */
export function ReviewerPanel({ reviewers, onDone }: { reviewers: Reviewers | string | null; onDone: () => Promise<void> }) {
  const { busy, trouble, press } = useOrder();
  if (typeof reviewers !== 'object' || !reviewers) return reviewers && <p className="glass p-3 text-rose-300">{reviewers}</p>;
  const pick = async (who: Who, model?: string) => {
    await press({ order: 'reviewer', setting: { who, ...(who === 'claude' && { model: model ?? reviewers.model }) } });
    await onDone();
  };
  const choice = (who: Who) => ({ who, chosen: reviewers.who === who, lacks: missing(reviewers, who), disabled: busy, onPick: () => void pick(who) });
  const claude = reviewers.claude.models.find((m) => m.id === reviewers.model);
  return (
    <section aria-label="Reviewer" className="glass min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
      <h2 className="text-amber-200">Who reads finished work?</h2>
      <p className="font-sans leading-snug text-gray-300">
        Your checks decide whether work is good. A reviewer reads it once more when an order is done. If it finds something serious, the crew gets the work back, once. Then it is your turn.
      </p>
      <Choice name="Nobody" {...choice('nobody')}>
        <p>Everything stays on this computer.</p>
      </Choice>
      <Choice name="Grok" {...choice('grok')}>
        <p>Through the grok program, out of your own Grok subscription. The work goes to xAI.</p>
      </Choice>
      <Choice name="Claude" {...choice('claude')}>
        <p>Through Anthropic&apos;s API. Each review costs money, and the result says how much. The work goes to Anthropic.</p>
        {claude && (
          <label className="block">
            <span className="sr-only">Which Claude</span>
            <select value={claude.id} disabled={busy} onChange={(e) => void pick('claude', e.target.value)} className="w-full rounded-sm border border-white/20 bg-black/50 px-2 py-1 font-mono text-gray-100">
              {reviewers.claude.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}: ${m.input} in, ${m.output} out
                </option>
              ))}
            </select>
            <span className="mt-1 block text-gray-400">Dollars for a million tokens that it reads, and that it writes.</span>
          </label>
        )}
      </Choice>
      <p className="font-sans leading-snug text-gray-400">
        What goes out: your order, the change, the changed files, and the names of the other files. What looks like a password is taken out first. The reviewer gets no tools, so it can&apos;t touch anything here.
      </p>
      {trouble && (
        <p role="alert" className="text-rose-300">
          {trouble}
        </p>
      )}
    </section>
  );
}

function Findings({ findings, open }: { findings: readonly Finding[]; open: boolean }) {
  if (findings.length === 0) return null;
  return (
    <details open={open}>
      <summary className="cursor-pointer text-gray-300 hover:text-gray-100">What it found: {countText(findings)}</summary>
      <ul className="mt-2 max-h-64 space-y-2 overflow-y-auto font-sans leading-snug">
        {findings.map((f, i) => (
          <li key={i} className={`border-l-2 pl-2 ${f.serious ? 'border-rose-400' : 'border-white/20'}`}>
            <p className="text-gray-100">
              {f.serious && <span className="text-rose-300">Serious: </span>}
              {f.problem} {f.place && <code className="font-mono text-gray-400">{f.place}</code>}
            </p>
            {f.shows && <p className="text-gray-400">{f.shows}</p>}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** What QA said of all tasks of the order together. `open`: the operator can still decide on it. */
export function Whole({ task, status, open, onSent }: { task: TaskView; status: Status; open: boolean; onSent: () => void }) {
  const { busy, trouble, press } = useOrder();
  const { whole } = task;
  // it broke off with the program, and nobody reads any more
  if (!whole || (whole.state === 'reading' && !status.running)) return null;
  const wrong = trouble && (
    <p role="alert" className="text-rose-300">
      {trouble}
    </p>
  );
  if (whole.state === 'reading') {
    return (
      <section aria-label="The whole order" className="flex flex-wrap items-center gap-3">
        <p className="flex items-center gap-2 text-sky-200">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-300 motion-reduce:animate-none" />
          QA reads the whole order. You don&apos;t have to wait for it.
        </p>
        <Button disabled={busy} onClick={() => void press({ order: 'skip_whole', mission: task.mission })}>
          Skip it
        </Button>
        {wrong}
      </section>
    );
  }
  if (whole.state === 'failed') return <p className="text-gray-400">QA has no report on the whole order: {whole.why}</p>;
  return (
    <section aria-label="The whole order" className="space-y-2">
      <p className="font-sans text-sm leading-snug text-gray-100">
        <span className="text-sky-200">QA on the whole order: </span>
        {whole.verdict}
        {whole.findings.length === 0 && <span className="text-gray-400"> That is no proof: QA reads the code here, and a local model misses things.</span>}
      </p>
      <Findings findings={whole.findings} open />
      {open && whole.findings.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={busy} onClick={() => void press({ order: 'redirect', task: task.id, prompt: pointsOf(whole.findings) }).then((done) => done && onSent())}>
            Send it back with this
          </Button>
          <span className="text-gray-400">QA can be wrong. The checks decided already, and now it is up to you.</span>
        </div>
      )}
      {wrong}
    </section>
  );
}

/** What the reviewer said of a result, or a way to ask for it. `attempt`: the try whose work is on the screen. */
export function Review({ task, attempt, status, name, open }: { task: TaskView; attempt: number; status: Status; name: string | null; open: boolean }) {
  const { busy, trouble, press } = useOrder();
  const reading = status.reviewing.find((r) => r.mission === task.mission);
  const { review } = task;
  const ask = open && !reading && name && (
    <Button disabled={busy} onClick={() => void press({ order: 'review', task: task.id })}>
      {review ? `Ask ${name} again` : `Ask ${name} for a review`}
    </Button>
  );
  const wrong = trouble && (
    <p role="alert" className="text-rose-300">
      {trouble}
    </p>
  );
  if (reading) {
    return (
      <section aria-label="Review" className="flex flex-wrap items-center gap-3">
        <p className="flex items-center gap-2 text-sky-200">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-300 motion-reduce:animate-none" />
          {reading.by} reads the work. You don&apos;t have to wait for it.
        </p>
        <Button disabled={busy} onClick={() => void press({ order: 'skip', mission: reading.mission })}>
          Skip the review
        </Button>
        {wrong}
      </section>
    );
  }
  if (!review || review.state !== 'made') {
    if (!review && !ask) return null;
    return (
      <section aria-label="Review" className="flex flex-wrap items-center gap-3">
        {review && <p className="text-amber-200">{review.state === 'failed' ? `Nobody reviewed it: ${review.why}` : `The review by ${review.by} broke off.`}</p>}
        {ask}
        {wrong}
      </section>
    );
  }
  const older = review.attempt !== attempt;
  return (
    <section aria-label="Review" className="space-y-2">
      <div className="flex items-start gap-3">
        <p className="min-w-0 flex-1 font-sans text-sm leading-snug text-gray-100">
          <span className="text-sky-200">{review.by}: </span>
          {review.verdict}
        </p>
        <span className="shrink-0 text-gray-400">{review.spent && spentText(review.spent)}</span>
      </div>
      {older && <p className="text-amber-200">{review.sentBack ? 'The crew got this back and worked on it. The change below is from after that, and nobody has reviewed it again.' : 'This was about the work before the last try.'}</p>}
      <Findings findings={review.findings} open={!older} />
      {review.leftOut.length > 0 && <p className="text-gray-400">Too long to send whole, so it only saw the change of {review.leftOut.join(', ')}.</p>}
      {older && ask}
      {wrong}
    </section>
  );
}
