import { type TaskView, isOver, isReady, isRunning, results } from '../log/campaign';
import type { Status } from '../log/events';
import { taskPhase } from '../war/board';
import { clockText, phaseLook } from '../war/wallScreen';
import { word } from '../war/words';
import { useNow } from './useNow';

const GROUPS: { name: string; has: (t: TaskView, ready: boolean) => boolean }[] = [
  { name: 'Needs you', has: (t, ready) => t.state === 'awaiting_orders' || !!t.asks || ready },
  { name: 'Running', has: (t) => isRunning(t) && !t.asks },
  { name: 'Waiting', has: (t) => t.state === 'queued' || t.state === 'holding' || t.state === 'commandeered' },
  { name: 'Done', has: (t, ready) => isOver(t) && !ready },
];
/** The newest results are enough here */
const MOST = 60;

const seconds = (t: TaskView, now: number) => (t.startedAt ? ((t.finishedAt ?? now) - t.startedAt) / 1000 : null);

function state(t: TaskView, ready: boolean, reader: string | undefined) {
  if (t.landed) return `Accepted, commit ${t.landed.slice(0, 7)}`;
  if (ready) return reader ? `${word('won')}. ${reader} reads it` : `${word('won')}. Look at the result`;
  if (isReady(t)) return `${word('won')}. The next task builds on it`;
  if (t.asks) return 'A command waits for your answer';
  if (t.question) return t.question;
  return t.trouble && isOver(t) ? `${word('lost')}: ${t.trouble}` : word(taskPhase(t));
}

/** Every task as text. Closed by default; a click turns the camera to its fortress. */
export function TaskList({ tasks, reviewing, selected, onSelect }: { tasks: readonly TaskView[]; reviewing: Status['reviewing']; selected: number | null; onSelect: (id: number) => void }) {
  const now = useNow(tasks.some(isRunning));
  const ready = new Set(results(tasks));
  return (
    <aside aria-label="Tasks" className="glass max-h-[34%] shrink-0 overflow-y-auto p-2">
      {tasks.length === 0 && (
        <p className="p-1">
          No tasks yet. Give an order.
        </p>
      )}
      {GROUPS.map(({ name, has }) => {
        const here = tasks.filter((t) => has(t, ready.has(t))).reverse();
        if (!here.length) return null;
        return (
          <section key={name} className="mb-3 last:mb-0">
            <h2 className="mb-1 px-2 text-gray-400">
              {name} ({here.length})
            </h2>
            <ul>
              {here.slice(0, MOST).map((t) => {
                const took = seconds(t, now);
                return (
                  <li key={t.id}>
                    <button
                      type="button"
                      aria-pressed={t.id === selected}
                      onClick={() => onSelect(t.id)}
                      className="block w-full cursor-pointer rounded-sm px-2 py-1.5 text-left hover:bg-white/10 aria-pressed:bg-amber-300/15"
                    >
                      <span className="line-clamp-2 text-sm text-gray-100">{t.title}</span>
                      <span className="flex justify-between gap-3">
                        <span className="truncate" style={{ color: phaseLook[taskPhase(t)].colour }}>
                          {state(t, ready.has(t), reviewing.find((r) => r.mission === t.mission)?.by)}
                        </span>
                        <span className="shrink-0 text-gray-400">
                          {t.tries > 1 && `try ${t.tries}  `}
                          {took !== null && clockText(took)}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {here.length > MOST && <p className="px-2 text-gray-400">and {here.length - MOST} older ones</p>}
          </section>
        );
      })}
    </aside>
  );
}
