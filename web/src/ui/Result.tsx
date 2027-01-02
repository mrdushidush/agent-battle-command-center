import { type ReactNode, memo, useCallback, useEffect, useMemo, useState } from 'react';
import { type TaskView, isReady, toCome } from '../log/campaign';
import { CHECK, testCount } from '../log/feed';
import { askResult } from '../log/follow';
import { useCampaign } from '../log/store';
import { type DiffLine, type FileDiff, type Result, readPatch } from '../log/result';
import { endedWords } from '../log/stuck';
import { Button, useOrder } from './Button';
import { CloseIt } from './Close';
import { Panel } from './Order';
import { Review, Whole } from './Reviewer';
import { Words } from './Words';

const LOOK: Record<DiffLine['sign'], string> = {
  ' ': 'text-gray-300',
  '+': 'bg-emerald-400/12 text-emerald-100',
  '-': 'bg-rose-400/12 text-rose-100',
  '@': 'bg-sky-400/10 text-sky-200',
};
const KIND: Record<FileDiff['kind'], string> = { new: 'new file', removed: 'removed', moved: 'moved', changed: '' };
/** More lines than this stay closed until somebody opens the file */
const LONG = 600;

const File = memo(function File({ file, open }: { file: FileDiff; open: boolean }) {
  return (
    <details open={open} className="rounded-sm border border-white/10 bg-black/40">
      <summary className="sticky top-0 z-1 flex cursor-pointer items-baseline gap-3 border-b border-white/10 bg-[#0d1116] px-3 py-1.5">
        <span className="min-w-0 truncate text-sm text-gray-100" title={file.path}>
          {file.from && <span className="text-gray-400">{file.from} → </span>}
          {file.path}
        </span>
        <span className="text-gray-400">{KIND[file.kind]}</span>
        <span className="ml-auto shrink-0 tabular-nums">
          <span className="text-emerald-300">+{file.added}</span> <span className="text-rose-300">−{file.removed}</span>
        </span>
      </summary>
      {file.binary && <p className="p-3 text-gray-400">Not a text file, so there are no lines to show.</p>}
      <div className="overflow-x-auto py-1 [contain-intrinsic-size:auto_20rem] [content-visibility:auto]">
        <div className="code min-w-max">
          {file.lines.map((line, i) => (
            <div key={i} className={`flex whitespace-pre leading-5 ${LOOK[line.sign]}`}>
              <span className="w-11 shrink-0 select-none pr-2 text-right text-gray-500">{line.was}</span>
              <span className="w-11 shrink-0 select-none pr-2 text-right text-gray-500">{line.is}</span>
              <span className="w-5 shrink-0 select-none text-center">{line.sign === '@' ? '⋯' : line.sign}</span>
              <span className="pr-4">{line.text}</span>
            </div>
          ))}
        </div>
      </div>
    </details>
  );
});

function Checks({ checks }: { checks: Result['checks'] }) {
  if (checks.length === 0) return <p className="text-gray-400">No check has looked at this work.</p>;
  return (
    <ul className="space-y-1">
      {checks.map(({ name, ok, detail, counts, before }) => {
        const [good, bad, called] = CHECK[name] ?? [name, name, name];
        const count = counts?.run ? (counts.failed ? `${counts.failed} of ${counts.run} failed` : `${counts.run} of ${counts.run} passed`) : name === 'acceptance' ? testCount(detail) : '';
        return (
          <li key={name}>
            <details>
              <summary className="flex cursor-pointer list-none gap-2 hover:text-gray-100">
                <span className={`w-3 text-center ${ok === null ? 'text-amber-300' : ok ? 'text-emerald-300' : 'text-rose-300'}`}>{ok === null ? '?' : ok ? '✓' : '✗'}</span>
                <span className="min-w-0 flex-1">
                  {ok === null ? `${called} could not run` : ok ? good : bad}
                  {count && `: ${count}`}
                </span>
                {detail && <span className="text-gray-500">more</span>}
              </summary>
              {detail && <pre className="my-1 ml-5 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-black/60 p-2 text-gray-300">{detail}</pre>}
            </details>
            {before && <p className="ml-5 text-amber-200">It failed before this work, too. Not all of it has to be the crew's fault.</p>}
          </li>
        );
      })}
    </ul>
  );
}

/** What the operator can do with the work */
function Verdict({ task, result, onDone, onNext, onClose }: { task: TaskView; result: Result; onDone: () => Promise<void>; onNext: (() => void) | undefined; onClose: () => void }) {
  const { busy, trouble, press } = useOrder();
  const [asking, setAsking] = useState<'back' | 'away' | 'anyway' | null>(null);
  const nothing = !result.patch.trim();
  const later = toCome(useCampaign().tasks, task.id).length;
  // The crew found nothing left to do, which is no fault in the work.
  const closes = task.state === 'awaiting_orders' && result.in_the_way.length === 0 && (nothing || result.checks.every((c) => c.ok || c.name === 'structural'));
  const why = (task.ended && endedWords(task.ended, task.tests)) || `Not every check passed: ${result.despite}.`;
  const over = task.state === 'aborted' || task.state === 'commandeered';
  const accept = async (unchecked: boolean) => {
    await press({ order: 'accept', task: task.id, attempt: result.attempt, ...(unchecked && { unchecked }) });
    setAsking(null);
    await onDone();
  };
  if (result.accepted) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-emerald-300">
          Accepted. It is commit <span className="select-all">{result.accepted.slice(0, 7)}</span> in your repository.
        </p>
        {onNext && (
          <Button strong onClick={onNext}>
            Next result
          </Button>
        )}
      </div>
    );
  }
  if (over) return <p className="text-gray-400">{task.state === 'commandeered' ? 'You took this task over in a terminal.' : 'This task was ended. Its work is not used.'}</p>;
  if (result.built_on) return <p className="text-gray-400">A later task of this order was built on this work. Decide on that one, and this one goes with it.</p>;
  if (asking === 'back') {
    return (
      <Words
        label="What should be different? The crew goes on from this work, with your words."
        busy={busy}
        trouble={trouble}
        onCancel={() => setAsking(null)}
        onSend={(prompt) => void press({ order: 'redirect', task: task.id, prompt }).then((done) => done && onClose())}
      />
    );
  }
  if (asking) {
    const away = asking === 'away';
    return (
      <div className="space-y-2">
        <p className="text-gray-100">
          {away ? `Throw this work away? ${result.parts.length > 1 ? `All ${result.parts.length} tasks end` : 'The task ends'}, and nothing of it gets into your repository.${later ? ' The tasks that wait for it end too.' : ''}` : `${why} Take it all the same? The commit will say so.`}
        </p>
        <div className="flex gap-2">
          <Button strong disabled={busy} onClick={() => void (away ? press({ order: 'discard', task: task.id }).then(onDone) : accept(true))}>
            {away ? 'Throw it away' : 'Take it'}
          </Button>
          <Button onClick={() => setAsking(null)}>{away ? 'Keep it' : 'Cancel'}</Button>
        </div>
        {trouble && (
          <p role="alert" className="text-rose-300">
            {trouble}
          </p>
        )}
      </div>
    );
  }
  const moved = result.in_the_way.length > 0;
  const blocked = moved
    ? `It does not fit ${result.branch ? `on ${result.branch}` : ''} any more: ${result.in_the_way.join(', ')} was changed in the same place since the crew began. They can do it again, on what is there now.`
    : !result.branch
      ? 'Your repository is on no branch, so a commit would get lost. Check out a branch first.'
      : result.untracked.length > 0
        ? `The work adds ${result.untracked.join(', ')}, and a file with that name is there already, which git does not know. Move it away first.`
        : !result.clean
          ? 'Your repository has changes that are not committed. Commit them or put them aside first, so that nothing gets mixed.'
          : null;
  return (
    <div className="space-y-2">
      {closes && <CloseIt strong busy={busy} nothing={nothing} onPress={() => void press({ order: 'close', task: task.id }).then((done) => done && onClose())} />}
      <div className="flex flex-wrap items-center gap-2">
        {moved && (
          <Button strong disabled={busy} onClick={() => void press({ order: 'again', task: task.id })}>
            Do it again
          </Button>
        )}
        {!nothing && !moved && !closes && (
          <Button strong={!result.despite} disabled={busy || blocked !== null} onClick={() => (result.despite ? setAsking('anyway') : void accept(false))}>
            {busy ? 'Accepting…' : result.despite ? 'Accept all the same' : 'Accept'}
          </Button>
        )}
        {!moved && (
          <Button strong={!!result.despite && !closes} disabled={busy} onClick={() => setAsking('back')}>
            Send back
          </Button>
        )}
        <Button disabled={busy} onClick={() => setAsking('away')}>
          Throw away
        </Button>
        {!nothing && !blocked && !closes && (
          <span className="text-gray-400">
            Accept makes one commit on <span className="text-gray-200">{result.branch}</span>. Nothing is pushed.
          </span>
        )}
      </div>
      {later > 0 && <p className="text-gray-200">{later === 1 ? 'One more task of this order is' : `${later} more tasks of this order are`} still to come. You can wait and read all of it at once.</p>}
      {blocked && !nothing && <p className="text-amber-200">{blocked}</p>}
      {trouble && (
        <p role="alert" className="whitespace-pre-wrap text-rose-300">
          {trouble}
        </p>
      )}
    </div>
  );
}

/** What the crew changed, what the checks said, and what is to happen with it */
export function ResultPanel({ task, hint, reviewer, onClose, onNext }: { task: TaskView; hint: ReactNode; /** Who could review it, if anybody is set */ reviewer: string | null; onClose: () => void; onNext: (() => void) | undefined }) {
  const [result, setResult] = useState<Result | string | null>(null);
  const { tasks, missions, status } = useCampaign();
  const mission = missions.get(task.mission) ?? task.title;
  const ask = useCallback(async () => setResult(await askResult(task.id)), [task.id]);
  useEffect(() => {
    void ask();
  }, [ask, task]);
  const waits = typeof result === 'object' && result !== null && !result.accepted && (!result.clean || !result.branch || result.untracked.length > 0);
  // somebody commits in another window, and the button comes back by itself
  useEffect(() => {
    if (!waits) return;
    const timer = setInterval(() => document.hidden || void ask(), 3000);
    return () => clearInterval(timer);
  }, [waits, ask]);
  const patch = typeof result === 'object' ? (result?.patch ?? '') : '';
  const files = useMemo(() => readPatch(patch), [patch]);
  const sum = (what: 'added' | 'removed') => files.reduce((all, f) => all + f[what], 0);

  const parts = typeof result === 'object' && result && result.parts.length > 1 ? result.parts : [];
  const names = new Map(tasks.map((t) => [t.id, t.title]));
  const decidable = isReady(task) && typeof result === 'object' && !result?.built_on && toCome(tasks, task.id).length === 0;
  return (
    <Panel
      label="Result"
      title={isReady(task) ? 'The crew is done. Is this what you wanted?' : task.landed ? 'What was accepted' : 'The work so far'}
      subject={parts.length > 0 ? mission : task.title}
      hint={task.prompt}
      onClose={onClose}
    >
      {hint && <div className="shrink-0 p-3 pb-0">{hint}</div>}
      {typeof result === 'object' && result && (
        <div className="shrink-0 space-y-3 border-b border-white/10 p-3">
          {parts.length > 0 && (
            <ol className="text-gray-200">
              {parts.map((id, i) => (
                <li key={id}>
                  {i + 1}. {names.get(id) ?? 'An older task'}
                </li>
              ))}
            </ol>
          )}
          <Checks checks={result.checks} />
          <Whole task={task} status={status} open={decidable} onSent={onClose} />
          <Review task={task} attempt={result.attempt} status={status} name={reviewer} open={decidable} />
        </div>
      )}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {result === null && <p>Reading the work…</p>}
        {typeof result === 'string' && <p className="text-amber-200">{result}</p>}
        {typeof result === 'object' && result && files.length === 0 && <p className="text-gray-400">It changed no file.</p>}
        {files.length > 0 && (
          <p className="text-gray-400">
            {files.length === 1 ? '1 file' : `${files.length} files`} changed, {sum('added')} lines added, {sum('removed')} removed
          </p>
        )}
        {files.map((file, i) => (
          <File key={file.path} file={file} open={file.lines.length <= LONG && i < 12} />
        ))}
        {typeof result === 'object' && result?.cut && (
          <p className="text-amber-200">
            The change is too large to show all of it here. In a terminal: <code className="text-gray-100">abcc diff t{task.id}</code>
          </p>
        )}
      </div>
      {typeof result === 'object' && result && (
        <footer className="shrink-0 border-t border-white/10 p-3">
          <Verdict key={`${task.id} ${result.attempt}`} task={task} result={result} onDone={ask} onNext={onNext} onClose={onClose} />
        </footer>
      )}
    </Panel>
  );
}
