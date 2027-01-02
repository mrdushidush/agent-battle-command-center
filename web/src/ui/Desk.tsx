import type { ReactNode } from 'react';
import { type OrderView, type TaskView, isRunning } from '../log/campaign';
import type { Status } from '../log/events';
import { stuckWords } from '../log/stuck';
import { clockText } from '../war/wallScreen';
import { Button, useOrder } from './Button';
import type { ModelState } from './Models';
import { OrderForm } from './Order';

function Row({ sign, colour, children, action }: { sign: string; colour: string; children: ReactNode; action: ReactNode }) {
  return (
    <li className="flex items-center gap-3 border-t border-white/8 py-2 first:border-0">
      <span aria-hidden="true" className={`w-3 shrink-0 text-center ${colour}`}>
        {sign}
      </span>
      <div className="flex min-w-0 flex-1 items-baseline gap-3 text-gray-100">{children}</div>
      {action}
    </li>
  );
}

interface Waiting {
  tasks: readonly TaskView[];
  orders: readonly OrderView[];
  missions: ReadonlyMap<number, string>;
  status: Status;
  model: ModelState;
  /** The project has no command that tests the work */
  unchecked: boolean;
  /** Finished work nobody has decided on, oldest first */
  ready: readonly TaskView[];
  /** The task that was paused last */
  held: TaskView | undefined;
  onLook: (task: number) => void;
  onResult: (task: number) => void;
  onOrder: (order: number) => void;
  onChecks: () => void;
}

/** How many things there are that only the operator can move on */
export const forYou = ({ tasks, orders, ready }: Pick<Waiting, 'tasks' | 'orders' | 'ready'>) =>
  tasks.filter((t) => t.state === 'awaiting_orders' || t.asks).length + ready.length + orders.filter((o) => o.state === 'asks' || o.state === 'planned' || o.state === 'failed').length;

/** What holds the crew up, and the orders that need a word. The tasks are not here. */
export function WaitsForYou({ tasks, orders, missions, status, model, unchecked, held, onLook, onOrder, onChecks }: Waiting) {
  const { busy, trouble, press } = useOrder();
  const running = tasks.find(isRunning);
  const planning = status.running ? orders.find((o) => o.state === 'planning') : undefined;
  const queued = tasks.filter((t) => t.state === 'queued').length;
  const unplanned = orders.filter((o) => o !== planning && (o.state === 'waiting' || o.state === 'planning')).length;
  const idle = !status.running && !status.loading;
  return (
    <ul className="empty:hidden">
      {model.missing && idle && (
        <Row sign="!" colour="text-rose-300" action={model.last && <Button strong disabled={busy} onClick={() => void press({ order: 'load', model: model.last!.key })}>Load {model.last.name.split(' ')[0]}</Button>}>
          {model.text}
        </Row>
      )}
      {unchecked && (
        <Row sign="!" colour="text-amber-300" action={<Button onClick={onChecks}>Set one</Button>}>
          Nothing tests the work in this project
        </Row>
      )}
      {idle && (queued > 0 || running || unplanned > 0) && (
        <Row sign="▸" colour="text-amber-300" action={<Button strong disabled={busy} onClick={() => void press({ order: 'start' })}>Start</Button>}>
          {queued > 1 ? `${queued} tasks wait` : queued === 1 ? '1 task waits' : running ? 'A task was cut off' : unplanned > 1 ? `${unplanned} orders wait` : '1 order waits'}
        </Row>
      )}
      {!status.running && held && (
        <Row sign="Ⅱ" colour="text-amber-300" action={<Button strong disabled={busy || !idle} onClick={() => void press({ order: 'continue', task: held.id })}>Continue</Button>}>
          <button type="button" onClick={() => onLook(held.id)} title={held.title} className="min-w-0 cursor-pointer truncate text-left hover:text-white">
            Paused: {held.title}
          </button>
        </Row>
      )}
      {orders
        .filter((o) => o === planning || o.state === 'asks' || o.state === 'planned' || o.state === 'failed')
        .map((o) => (
          <Row key={`o${o.id}`} sign={o === planning ? '…' : '?'} colour="text-amber-300" action={<Button strong={o !== planning} onClick={() => onOrder(o.id)}>{o.state === 'asks' ? 'Answer' : 'Look'}</Button>}>
            <span className="min-w-0 truncate" title={o.title}>
              {o === planning ? 'The CTO plans' : o.state === 'asks' ? 'The CTO asks' : o.state === 'planned' ? 'The plan is ready' : 'No plan'}: {o.title}
            </span>
          </Row>
        ))}
      {status.reviewing.map(({ mission, by }, i) => (
        <Row key={`r${mission}`} sign="…" colour="text-sky-300" action={<Button disabled={busy} onClick={() => void press({ order: 'skip', mission })}>Skip</Button>}>
          <span className="min-w-0 truncate">
            {i ? `Waits for ${by}` : `${by} reads`}: {missions.get(mission)}
          </span>
        </Row>
      ))}
      {trouble && (
        <li role="alert" className="py-2 text-rose-300">
          {trouble}
        </li>
      )}
    </ul>
  );
}

/** How many results the desk names */
const MOST = 5;

/** Tasks that are stuck, and the newest results */
function Tasks({ tasks, ready, onLook, onResult, onAll }: Waiting & { onAll: () => void }) {
  const open = tasks.filter((t) => t.state === 'awaiting_orders').reverse().slice(0, 3);
  const newest = [...ready].reverse();
  const count = forYou({ tasks, orders: [], ready });
  return (
    <>
      <header className="flex items-center justify-between gap-3 pb-1">
        <h2 className="text-base text-amber-100">{open.length > 0 ? 'Needs a look from you' : ready.length === 1 ? '1 result to look at' : `${ready.length} results to look at`}</h2>
        <Button onClick={onAll}>{count > MOST ? `All ${count}` : 'All tasks'}</Button>
      </header>
      <ul>
        {open.map((t) => (
          <Row key={`t${t.id}`} sign="?" colour="text-amber-300" action={<Button strong onClick={() => onLook(t.id)}>Answer</Button>}>
            <span className="min-w-0 flex-1 truncate" title={t.title}>
              {t.title}
            </span>
            <span className="max-w-[45%] shrink-0 truncate text-amber-200">{t.talk?.state === 'answered' ? 'The CTO has answered you.' : stuckWords(t)}</span>
          </Row>
        ))}
        {newest.slice(0, MOST - open.length).map((t, i) => (
          <Row key={`w${t.id}`} sign="✓" colour="text-emerald-300" action={<Button strong={i === 0 && open.length === 0} onClick={() => onResult(t.id)}>Look</Button>}>
            <span className="min-w-0 flex-1 truncate" title={t.title}>
              {t.title}
            </span>
            {t.startedAt && t.finishedAt && <span className="shrink-0 tabular-nums text-gray-400">{clockText((t.finishedAt - t.startedAt) / 1000)}</span>}
          </Row>
        ))}
      </ul>
    </>
  );
}

/** The box for a new order as one line, so that the land is free */
export function Folded({ hint, needsYou, onOpen }: { hint: ReactNode; needsYou: number; onOpen: () => void }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 mx-auto flex w-[min(36rem,calc(100%-22rem))] flex-col gap-3 *:pointer-events-auto">
      {hint}
      <button type="button" onClick={onOpen} className="glass flex cursor-pointer items-center gap-3 bg-[rgb(7_9_11/0.88)] px-5 py-3 text-base text-amber-100 hover:bg-black">
        <span className="min-w-0 flex-1 truncate text-left">What do you want done?</span>
        {needsYou > 0 && <span className="shrink-0 rounded-full bg-amber-300/25 px-2 text-sm text-amber-200">{needsYou} for you</span>}
        <span aria-hidden="true">▴</span>
      </button>
    </div>
  );
}

/** The quiet moment: what do you want done, and what waits for you */
export function Desk({ hint, waiting, byHand, onFold, onGiven, onAll }: { hint: ReactNode; waiting: Waiting; /** The operator asked for it, so the cursor goes there */ byHand: boolean; onFold: () => void; onGiven: (last: number | null) => void; onAll: () => void }) {
  const card = 'glass bg-[rgb(7_9_11/0.88)]';
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 top-[34%] z-10 [@media(max-aspect-ratio:2/1)]:top-[41%] has-[>aside]:top-[24%]! mx-auto flex w-[min(60rem,calc(100%-2rem))] flex-col justify-start gap-3 *:pointer-events-auto">
      {hint}
      <section aria-label="New order" className={`${card} relative shrink-0 p-5`}>
        <div className="absolute right-5 top-4 text-sm">
          <Button onClick={onFold}>Show the land ▾</Button>
        </div>
        <OrderForm eager={byHand} onGiven={onGiven} />
      </section>
      <section aria-label="Before the crew can go on" className={`${card} shrink-0 px-5 py-1.5 has-[ul:empty]:hidden`}>
        <WaitsForYou {...waiting} />
      </section>
      {forYou({ tasks: waiting.tasks, orders: [], ready: waiting.ready }) > 0 && (
        <section aria-label="Tasks that need you" className={`${card} min-h-0 overflow-y-auto px-5 py-3`}>
          <Tasks {...waiting} onAll={onAll} />
        </section>
      )}
    </div>
  );
}
