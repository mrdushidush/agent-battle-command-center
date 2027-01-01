import { type ReactNode, useEffect, useState } from 'react';
import { isRunning, latest, results } from './log/campaign';
import { reviewerName } from './log/reviewer';
import { connect, feedOf, useCampaign } from './log/store';
import { Button, useOrder } from './ui/Button';
import { Feed, Question } from './ui/Feed';
import { ModelLine, ModelPanel, useModels } from './ui/Models';
import { OrderBox, OrderPanel } from './ui/Order';
import { ProjectPanel, useChecks } from './ui/Project';
import { ResultPanel } from './ui/Result';
import { ReplayBar } from './ui/Replay';
import { ReviewerLine, ReviewerPanel, useReviewers } from './ui/Reviewer';
import { StatisticsPanel } from './ui/Statistics';
import { TaskList } from './ui/TaskList';
import { useKept } from './ui/useKept';
import { Minimap } from './war/Minimap';
import { WarRoom } from './war/WarRoom';
import { battle } from './war/table';
import { speakPlain } from './war/words';

function Switch({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className="glass cursor-pointer px-3 py-1.5 text-gray-300 hover:bg-black aria-pressed:text-amber-200">
      {children}
    </button>
  );
}

export function App() {
  const { tasks, orders, missions, about, live, trouble, status, replaying } = useCampaign();
  const start = useOrder();
  const [list, setList] = useState(false);
  /** What takes the place of the feed */
  const [side, setSide] = useState<'model' | 'project' | 'reviewer' | null>(null);
  const toggleSide = (which: NonNullable<typeof side>) => setSide((open) => (open === which ? null : which));
  /** The task whose work is open to read */
  const [reading, setReading] = useState<number | null>(null);
  /** Writing an order, or the order that is open. `after`: the one that was just given has no number yet, only a higher one than this. */
  const [ordering, setOrdering] = useState<'new' | number | { after: number } | null>(null);
  const [counting, setCounting] = useState(false);
  const [feed, toggleFeed] = useKept('abcc-feed', true);
  const [map, toggleMap] = useKept('abcc-minimap', true);
  const [sound, toggleSound] = useKept('abcc-sound', true);
  const [plain, togglePlain] = useKept('abcc-plain', false);
  speakPlain(plain);
  const [selected, setSelected] = useState<number | null>(null);

  useEffect(() => connect(), []);
  /** There is something to press. A replay is only to look at. */
  const connected = live && !trouble && !replaying;
  const { models, ask } = useModels(status, connected, side === 'model');
  const { checks, askAgain } = useChecks(status, connected);
  const { reviewers, ask: askReviewers } = useReviewers(connected, side === 'reviewer');
  const reviewer = typeof reviewers === 'object' && reviewers ? reviewerName(reviewers) : null;
  // what a reviewer still reads may go back to the crew, so nobody has to look at it yet
  const ready = results(tasks).filter((t) => !status.reviewing.some((r) => r.mission === t.mission));
  const needsYou = tasks.filter((t) => t.state === 'awaiting_orders' || t.asks).length + ready.length + orders.filter((o) => o.state === 'asks' || o.state === 'planned' || o.state === 'failed').length;
  const running = tasks.find(isRunning);
  const waiting = tasks.filter((t) => t.state === 'queued').length;
  const held = latest(
    tasks.filter((t) => t.state === 'holding'),
    feedOf,
  );
  // the feed follows the run, unless somebody picked a task, and stays there when the run ends
  const shown = tasks.find((t) => t.id === selected) ?? running ?? latest(tasks, feedOf);
  useEffect(() => {
    if (replaying) document.title = 'Replay · ABCC';
    else document.title = running?.asks ? '(!) A command waits · ABCC' : running ? `${running.title} · ABCC` : needsYou ? `(${needsYou}) ABCC` : 'ABCC';
  }, [running, needsYou, replaying]);

  const order = orders.find((o) => (typeof ordering === 'object' && ordering ? o.id > ordering.after : o.id === ordering));
  const planning = status.running ? orders.find((o) => o.state === 'planning') : undefined;
  const unplanned = orders.filter((o) => o !== planning && (o.state === 'waiting' || o.state === 'planning')).length;
  // its tasks are on the board, or it was dropped
  useEffect(() => {
    if (typeof ordering === 'number' && !order) setOrdering(null);
    if (typeof ordering === 'object' && order) setOrdering(order.id);
  }, [ordering, order]);
  const read = tasks.find((t) => t.id === reading && !isRunning(t) && t.state !== 'queued');
  // sent back, or taken up again: there is nothing to read until it is done
  useEffect(() => {
    if (reading !== null && !read) setReading(null);
  }, [reading, read]);

  const look = (id: number) => {
    setSelected(id);
    battle.lookAt(battle.slots.get(String(id)) ?? -1, true);
  };

  /** One large panel at a time */
  const close = () => {
    setReading(null);
    setOrdering(null);
    setCounting(false);
  };
  const open = (id: number) => {
    look(id);
    close();
    setReading(id);
  };
  const turnTo = (id: 'new' | number) => {
    close();
    setOrdering(id);
  };
  // the replay needs the whole room, and its crew is not the one from before
  useEffect(() => {
    setSelected(null);
    if (replaying) {
      close();
      setSide(null);
    }
  }, [replaying]);
  const large = !replaying && (read || order || ordering === 'new' || counting);
  const nextReady = ready.findLast((t) => t.id !== reading);

  return (
    <main className="relative h-full font-mono text-xs text-gray-300">
      <WarRoom volume={sound ? 0.5 : 0} onSelect={setSelected} />
      {/* the left column ends above the crew, which the war room draws itself */}
      <div className="pointer-events-none absolute bottom-56 left-3 top-3 flex w-88 flex-col gap-2 *:pointer-events-auto 2xl:w-96">
        <header className="flex gap-2" hidden={replaying}>
          <div className="glass flex min-w-0 flex-1 items-baseline">
            <h1 className="px-3 py-1.5 font-display text-sm text-amber-200" title="Agent Battle Command Center">
              ABCC
            </h1>
            <button
              type="button"
              aria-expanded={side === 'project'}
              title={`${about?.path ?? ''}: its checks, and other projects`}
              onClick={() => toggleSide('project')}
              className="flex min-w-0 flex-1 cursor-pointer gap-2 py-1.5 pr-3 text-left hover:text-gray-100 aria-expanded:text-amber-200"
            >
              <span className="truncate">{about?.repo}</span>
              <span aria-hidden="true">{side === 'project' ? '▴' : '▾'}</span>
            </button>
          </div>
          <Switch on={list} onClick={() => setList((o) => !o)}>
            Tasks{needsYou > 0 && <span className="ml-1.5 text-amber-300">{needsYou}</span>}
          </Switch>
        </header>
        <p role="status" className="glass px-3 py-1.5 text-rose-300 empty:hidden">
          {trouble ?? status.trouble ?? (live ? '' : 'Reading the log…')}
        </p>
        {connected && ordering !== 'new' && (
          <button type="button" onClick={() => turnTo('new')} className="glass cursor-pointer border-amber-300/40! px-3 py-2 text-left text-sm text-amber-100 hover:bg-amber-300/15">
            Give an order
          </button>
        )}
        {connected && <ModelLine models={models} status={status} open={side === 'model'} onOpen={() => toggleSide('model')} />}
        {connected && <ReviewerLine reviewers={reviewers} open={side === 'reviewer'} onOpen={() => toggleSide('reviewer')} />}
        {connected && (
          <div className="glass space-y-1 px-3 py-2 empty:hidden">
            {typeof checks === 'object' && checks?.commands.length === 0 && side !== 'project' && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-amber-200">No checks for the work here</span>
                <Button onClick={() => setSide('project')}>Set one</Button>
              </div>
            )}
            {status.running
              ? !running && !planning && !status.loading && <p className="text-amber-200">Getting the model ready…</p>
              : (waiting > 0 || running || unplanned > 0) && (
                  <div className="flex items-center justify-between gap-2">
                    <span>
                      {waiting > 1 ? `${waiting} tasks wait` : waiting === 1 ? '1 task waits' : running ? 'A task was cut off' : unplanned > 1 ? `${unplanned} orders wait` : '1 order waits'}
                    </span>
                    <Button strong disabled={start.busy || status.loading !== null} onClick={() => void start.press({ order: 'start' })}>
                      Start
                    </Button>
                  </div>
                )}
            {!status.running && held && (
              <div className="flex items-center justify-between gap-2">
                <button type="button" onClick={() => look(held.id)} title={held.title} className="min-w-0 cursor-pointer truncate text-left hover:text-gray-100">
                  Paused: {held.title}
                </button>
                <Button strong disabled={start.busy || status.loading !== null} onClick={() => void start.press({ order: 'continue', task: held.id })}>
                  Continue
                </Button>
              </div>
            )}
            {orders
              .filter((o) => o !== order && (o === planning || o.state === 'asks' || o.state === 'planned' || o.state === 'failed'))
              .map((o) => (
                <div key={o.id} className="flex items-center justify-between gap-2">
                  <span className={`min-w-0 truncate ${o === planning ? '' : 'text-amber-200'}`} title={o.title}>
                    {o === planning ? 'The CTO plans' : o.state === 'asks' ? 'The CTO asks' : o.state === 'planned' ? 'The plan is ready' : 'No plan'}: {o.title}
                  </span>
                  <Button strong={o !== planning} onClick={() => turnTo(o.id)}>
                    {o.state === 'asks' ? 'Answer' : 'Look'}
                  </Button>
                </div>
              ))}
            {status.reviewing.map(({ mission, task, by }, i) => (
              <div key={mission} className="flex items-center justify-between gap-2">
                <button type="button" onClick={() => open(task)} className="min-w-0 cursor-pointer truncate text-left text-sky-200 hover:text-sky-100">
                  {i ? `Waits for ${by}` : `${by} reads`}: {missions.get(mission)}
                </button>
                <Button disabled={start.busy} onClick={() => void start.press({ order: 'skip', mission })}>
                  Skip
                </Button>
              </div>
            ))}
            {ready.length > 0 && !read && (
              <div className="flex items-center justify-between gap-2">
                <span>{ready.length === 1 ? '1 result to look at' : `${ready.length} results to look at`}</span>
                <Button strong={!running && waiting === 0} onClick={() => open(ready.at(-1)!.id)}>
                  Look
                </Button>
              </div>
            )}
            {start.trouble && <p className="text-rose-300">{start.trouble}</p>}
          </div>
        )}
        {side === 'model' && connected && <ModelPanel models={models} status={status} onDone={ask} />}
        {side === 'project' && connected && about && <ProjectPanel path={about.path} checks={checks} status={status} onChecks={askAgain} />}
        {side === 'reviewer' && connected && <ReviewerPanel reviewers={reviewers} onDone={askReviewers} />}
        {list && !side && <TaskList tasks={tasks} reviewing={status.reviewing} selected={selected} onSelect={look} />}
        {running && !replaying && <Question key={running.asks?.seq} task={running} mine={status.running} />}
        {feed && shown && !side && <Feed task={shown} other={running && running.id !== shown.id ? running : undefined} onOther={() => running && look(running.id)} onResult={() => open(shown.id)} />}
      </div>
      {ordering === 'new' && connected && <OrderBox onGiven={(last) => setOrdering(last === null ? null : { after: last })} onClose={() => setOrdering(null)} />}
      {counting && !replaying && <StatisticsPanel onClose={() => setCounting(false)} />}
      {replaying && <ReplayBar />}
      {order && !replaying && <OrderPanel key={order.id} order={order} onClose={() => setOrdering(null)} />}
      {read && !replaying && <ResultPanel key={read.id} task={read} reviewer={reviewer} onClose={() => setReading(null)} onNext={nextReady && (() => open(nextReady.id))} />}
      <div hidden={!!large} className="pointer-events-none absolute bottom-3 right-3 flex flex-col items-end gap-2 *:pointer-events-auto [&[hidden]]:hidden">
        <nav className="flex gap-2" aria-label="View">
          {!replaying && live && (
            <Switch
              on={false}
              onClick={() => {
                close();
                setCounting(true);
              }}
            >
              Statistics
            </Switch>
          )}
          <Switch on={feed} onClick={toggleFeed}>
            Feed
          </Switch>
          <Switch on={map} onClick={toggleMap}>
            Map
          </Switch>
          <Switch on={sound} onClick={toggleSound}>
            {sound ? 'Sound on' : 'Sound off'}
          </Switch>
          <Switch on={plain} onClick={togglePlain}>
            Plain words
          </Switch>
        </nav>
        {map && <Minimap onSelect={setSelected} />}
      </div>
    </main>
  );
}
