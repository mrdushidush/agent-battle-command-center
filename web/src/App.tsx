import { useCallback, useEffect, useState } from 'react';
import { isReady, isRunning, latest, results } from './log/campaign';
import { isLoaded } from './log/models';
import { STAY, justEnded, leftStanding, readWhole, saying, talkedAbout, waitsForAnswer } from './log/moment';
import { reviewerName } from './log/reviewer';
import { connect, feedOf, useCampaign } from './log/store';
import { BarButton, Drop, Now } from './ui/Bar';
import { Desk, Folded, WaitsForYou, forYou } from './ui/Desk';
import { Feed, Question } from './ui/Feed';
import { useHints } from './ui/Hints';
import { ModelPanel, modelState, useModels } from './ui/Models';
import { OrderPanel } from './ui/Order';
import { ProjectPanel, useChecks } from './ui/Project';
import { ResultPanel } from './ui/Result';
import { ReplayBar } from './ui/Replay';
import { ReviewerPanel, useReviewers } from './ui/Reviewer';
import { StatisticsPanel } from './ui/Statistics';
import { TaskList } from './ui/TaskList';
import { Sounds, useVolumes } from './ui/Sounds';
import { TalkPanel } from './ui/Talk';
import { useKept } from './ui/useKept';
import { Minimap } from './war/Minimap';
import { WarRoom } from './war/WarRoom';
import { lookAt, showOrderOf } from './war/table';
import { speakPlain, word } from './war/words';

/** What can hang under the bar, one at a time */
type Hanging = 'project' | 'tasks' | 'model' | 'reviewer' | 'more';

function Switch({ on, onClick, children }: { on: boolean; onClick: () => void; children: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={onClick} className="flex w-full cursor-pointer items-center justify-between gap-4 px-3 py-2 text-left text-gray-200 hover:bg-white/8">
      {children}
      <span className={on ? 'text-amber-200' : 'text-gray-500'}>{on ? 'on' : 'off'}</span>
    </button>
  );
}

/**
 * The page is about one thing at a time. Somebody has to answer: only the
 * question. A result, a plan or the statistics are open: only that. The crew
 * is at work: the land and what happens on it. Otherwise: what do you want done.
 */
export function App() {
  const { tasks, orders, missions, about, live, trouble, status, replaying } = useCampaign();
  const [hanging, setHanging] = useState<Hanging | null>(null);
  const hang = (which: Hanging) => setHanging((open) => (open === which ? null : which));
  const drop = useCallback(() => setHanging(null), []);
  /** The task whose work is open to read */
  const [reading, setReading] = useState<number | null>(null);
  /** Writing an order, or the order that is open. `after`: the one that was just given has no number yet, only a higher one than this. */
  const [ordering, setOrdering] = useState<'new' | number | { after: number } | null>(null);
  const [counting, setCounting] = useState(false);
  /** The stuck task that the operator and the CTO talk about */
  const [talking, setTalking] = useState<number | null>(null);
  /** The box for a new order is one line at the bottom, and the land is free */
  const [folded, setFolded] = useState(false);
  /** The task that was at work last, until somebody closes it */
  const [last, setLast] = useState<number | null>(null);
  const [map, toggleMap] = useKept('abcc-minimap', true);
  const [sound, toggleSound] = useKept('abcc-sound', true);
  const [volumes, changeVolumes] = useVolumes(sound);
  const sounds = { on: sound, toggle: toggleSound, volumes, change: changeVolumes };
  const [plain, togglePlain] = useKept('abcc-plain', false);
  speakPlain(plain);
  const hints = useHints();
  const [selected, setSelected] = useState<number | null>(null);

  useEffect(() => connect(), []);
  /** There is something to press. A replay is only to look at. */
  const connected = live && !trouble && !replaying;
  const { models, ask } = useModels(status, connected, hanging === 'model');
  const { checks, askAgain } = useChecks(status, connected);
  const { reviewers, ask: askReviewers } = useReviewers(connected, hanging === 'reviewer');
  const reviewer = typeof reviewers === 'object' && reviewers ? reviewerName(reviewers) : null;
  const model = modelState(models, status);
  // what a reviewer still reads may go back to the crew, so nobody has to look at it yet
  const ready = results(tasks).filter((t) => !status.reviewing.some((r) => r.mission === t.mission));
  const needsYou = forYou({ tasks, orders, ready });
  const running = tasks.find(isRunning);
  const held = latest(
    tasks.filter((t) => t.state === 'holding'),
    feedOf,
  );
  const planning = status.running || replaying ? orders.find((o) => o.state === 'planning') : undefined;
  const open = waitsForAnswer(orders);
  /** A talk that is not over, also when its panel is closed */
  const discussed = talkedAbout(tasks);
  const whole = replaying ? undefined : readWhole(tasks, status);
  useEffect(() => {
    if (replaying) document.title = 'Replay · ABCC';
    else document.title = running?.asks ? '(!) A command waits · ABCC' : running ? `${running.title} · ABCC` : needsYou ? `(${needsYou}) ABCC` : 'ABCC';
  }, [running, needsYou, replaying]);

  const order = orders.find((o) => (typeof ordering === 'object' && ordering ? o.id > ordering.after : o.id === ordering));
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

  // the crew goes on with it, or it was removed
  const talk = tasks.find((t) => t.id === talking && t.state === 'awaiting_orders');
  useEffect(() => {
    if (talking !== null && !talk) setTalking(null);
  }, [talking, talk]);

  const look = (id: number | null) => {
    setSelected(id);
    lookAt(id);
  };
  /** One large panel at a time */
  const close = () => {
    setReading(null);
    setOrdering(null);
    setCounting(false);
    setTalking(null);
    setHanging(null);
  };
  const openResult = (id: number) => {
    look(id);
    close();
    setReading(id);
    hints.done('battle');
  };
  const talkAbout = (id: number) => {
    look(id);
    close();
    setTalking(id);
  };
  const turnTo = (id: 'new' | number) => {
    close();
    setFolded(false);
    setOrdering(id);
  };
  // the replay needs the whole room, and its crew is not the one from before
  useEffect(() => {
    setSelected(null);
    setLast(null);
    if (replaying) close();
  }, [replaying]);
  const nextReady = ready.findLast((t) => t.id !== reading);

  // ---------- which one thing it is about
  const asked = running?.asks && status.running && !replaying ? running : undefined;
  // while the CTO plans there is something to watch, and nothing to decide
  const beside = !replaying && !running && status.running && order?.state === 'planning' ? order : undefined;
  const large = !replaying && (read ?? (beside ? null : order) ?? talk ?? (counting ? 'statistics' : null));
  // the base has just fallen: nobody should have to look away from that
  const [, again] = useState(0);
  const ended = running || replaying ? undefined : justEnded(tasks, Date.now());
  const until = ended?.finishedAt ?? null;
  useEffect(() => {
    if (until === null) return;
    const timer = setTimeout(() => again((n) => n + 1), Math.max(0, until + STAY - Date.now()) + 20);
    return () => clearTimeout(timer);
  }, [until]);
  const atWork = replaying ? undefined : running?.id;
  useEffect(() => {
    if (atWork !== undefined) setLast(atWork);
  }, [atWork]);
  // it was paused or stopped, or it has a question: nobody should have to look for it
  const left = running || replaying ? undefined : leftStanding(tasks, last);
  useEffect(() => {
    if (left) lookAt(left.id);
  }, [left?.id]);
  // the feed follows the run, unless somebody picked a task
  const shown = tasks.find((t) => t.id === selected) ?? running ?? ended ?? whole ?? left ?? (replaying ? latest(tasks, feedOf) : undefined);
  // the table shows the mission of what the panel tells about
  useEffect(() => showOrderOf(shown?.id ?? null), [shown?.id]);
  const busy = !!shown || status.running || replaying;
  const desk = connected && !asked && !large && (ordering === 'new' || !busy);
  const small = desk && folded && ordering !== 'new';
  /** Something is on top of the land. Only a question and a large panel keep the hands off it. */
  const dark = !!asked || !!large;
  const quiet = dark || (desk && !small);

  const waiting = {
    tasks,
    orders,
    missions,
    status,
    model: model ?? { dot: '', text: '', missing: false, last: undefined },
    unchecked: typeof checks === 'object' && checks?.commands.length === 0,
    ready,
    held,
    onLook: (id: number) => {
      close();
      look(id);
    },
    onResult: openResult,
    onOrder: turnTo,
    onChecks: () => setHanging('project'),
  };
  const bad = trouble ?? status.trouble;
  // nobody is at work: the whole land, and the wall counts
  const calm = desk && !busy;
  useEffect(() => {
    if (calm) lookAt(null, false);
  }, [calm]);

  return (
    <main className="relative h-full font-mono text-sm text-gray-300" onKeyDown={(e) => e.key === 'Escape' && desk && (setOrdering(null), setFolded(true))}>
      <WarRoom quiet={dark || replaying} loaded={isLoaded(models)} onSelect={setSelected} onGrab={() => desk && (setOrdering(null), setFolded(true))} />
      {dark && <div aria-hidden="true" className={`absolute inset-0 ${large && large === order ? 'bg-black/50' : 'bg-black/70'}`} onPointerDown={() => large && close()} />}

      <header data-bar="" hidden={replaying} className="absolute inset-x-0 top-0 z-30 grid h-11 grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-4 border-b border-white/10 bg-[rgb(7_9_11/0.88)] [&[hidden]]:hidden">
        <div className="flex h-full min-w-0 items-center">
          <h1 className="px-4 font-display text-base text-amber-200" title="Agent Battle Command Center">
            ABCC
          </h1>
          <BarButton open={hanging === 'project'} title={`${about?.path ?? ''}: its checks, and other projects`} onClick={() => hang('project')}>
            <span className="max-w-64 truncate">{about?.repo}</span>
            <span aria-hidden="true">▾</span>
          </BarButton>
        </div>
        {bad ? (
          <p role="alert" className="truncate text-rose-300" title={bad}>
            {bad}
          </p>
        ) : live ? (
          <Now
            of={saying({ running, planning, talk: discussed, whole, open, ended: ended ? word(ended.state === 'failed' ? 'lost' : 'won') : null, left, held: !!held, status, loading: status.loading && (model?.text.replace(/^Loading |…$/g, '') ?? status.loading) })}
            onLook={
              running || planning || whole || open || discussed
                ? () => {
                    const about = planning ?? open;
                    close();
                    if (running ?? whole) look((running ?? whole)!.id);
                    else if (about) turnTo(about.id);
                    else if (discussed) talkAbout(discussed.id);
                  }
                : undefined
            }
          />
        ) : (
          <p role="status">Reading the log…</p>
        )}
        <div className="flex h-full min-w-0 items-center justify-end">
          {connected && busy && !asked && (
            <button type="button" onClick={() => turnTo('new')} className="mr-2 shrink-0 cursor-pointer rounded-sm border border-amber-300/70 bg-amber-300/20 px-3 py-1 text-amber-100 hover:bg-amber-300/35">
              Give an order
            </button>
          )}
          <BarButton open={hanging === 'tasks'} onClick={() => hang('tasks')}>
            Tasks
            {needsYou > 0 && <span className="rounded-full bg-amber-300/25 px-1.5 text-xs text-amber-200">{needsYou}</span>}
          </BarButton>
          {connected && model && (
            <BarButton open={hanging === 'model'} title={model.text} onClick={() => hang('model')}>
              <span className={`h-2 w-2 shrink-0 rounded-full ${model.dot}`} />
              <span className="max-w-44 truncate max-[1700px]:hidden">{model.text}</span>
              <span className="min-[1700px]:hidden">Model</span>
            </BarButton>
          )}
          {live && (
            <BarButton
              open={counting}
              onClick={() => {
                const was = counting;
                close();
                setCounting(!was);
              }}
            >
              Statistics
            </BarButton>
          )}
          <BarButton open={hanging === 'more' || hanging === 'reviewer'} onClick={() => hang('more')}>
            More
          </BarButton>
        </div>
      </header>

      {hanging && !replaying && (
        <Drop key={hanging} side={hanging === 'project' ? 'left' : 'right'} onClose={drop}>
          {hanging === 'project' && connected && about && <ProjectPanel path={about.path} checks={checks} status={status} onChecks={askAgain} />}
          {hanging === 'model' && connected && <ModelPanel models={models} status={status} onDone={ask} />}
          {hanging === 'reviewer' && connected && <ReviewerPanel reviewers={reviewers} onDone={askReviewers} />}
          {hanging === 'tasks' && (
            <div className="glass min-h-0 overflow-y-auto">
              {connected && (
                <div className="border-b border-white/10 px-4 py-1 has-[ul:empty]:hidden">
                  <WaitsForYou {...waiting} />
                </div>
              )}
              <TaskList
                tasks={tasks}
                reviewing={status.reviewing}
                selected={selected}
                onSelect={(id) => {
                  close();
                  look(id);
                }}
              />
            </div>
          )}
          {hanging === 'more' && (
            <div className="glass py-1">
              {connected && typeof reviewers === 'object' && reviewers && (
                <button type="button" onClick={() => setHanging('reviewer')} className="flex w-full cursor-pointer items-center justify-between gap-4 px-3 py-2 text-left text-gray-200 hover:bg-white/8">
                  Reviewer
                  <span className={reviewer ? 'text-amber-200' : 'text-gray-500'}>{reviewer ?? 'none'}</span>
                </button>
              )}
              <Switch on={map} onClick={toggleMap}>
                Small map
              </Switch>
              <Sounds {...sounds} />
              <Switch on={plain} onClick={togglePlain}>
                Plain words
              </Switch>
              <Switch on={hints.on} onClick={hints.toggle}>
                Hints for the start
              </Switch>
            </div>
          )}
        </Drop>
      )}

      {!quiet && (beside ?? shown) && (
        <div className="pointer-events-none absolute bottom-4 left-4 top-[36%] z-10 flex w-[min(26rem,calc(100%-2rem))] flex-col justify-end gap-2 *:pointer-events-auto">
          {running && !replaying && hints.hint('battle')}
          {beside && <OrderPanel key={beside.id} order={beside} beside onClose={() => setOrdering(null)} />}
          {!beside && shown && (
            <Feed
              task={shown}
              brief={!!running && !replaying && !!hints.hint('battle')}
              other={running && running.id !== shown.id ? running : undefined}
              onOther={() => running && look(running.id)}
              onResult={() => openResult(shown.id)}
              onTalk={() => talkAbout(shown.id)}
              onClose={(selected !== null || shown === left) && !replaying ? () => (setLast(null), look(running?.id ?? null)) : undefined}
            />
          )}
        </div>
      )}
      {!quiet && map && (
        <div className="absolute bottom-4 right-4 z-10">
          <Minimap onSelect={setSelected} />
        </div>
      )}

      {small && <Folded hint={hints.hint('land')} needsYou={needsYou} onOpen={() => setOrdering('new')} />}
      {desk && !small && (
        <Desk
          hint={hints.hint('order')}
          waiting={waiting}
          byHand={ordering === 'new'}
          onFold={() => {
            setOrdering(null);
            setFolded(true);
          }}
          onGiven={(last) => {
            hints.done('order');
            setOrdering(last === null ? null : { after: last });
          }}
          onAll={() => setHanging('tasks')}
        />
      )}
      {asked && <Question key={asked.asks?.seq} task={asked} mine hint={hints.hint('question')} />}
      {!asked && counting && !replaying && <StatisticsPanel onClose={() => setCounting(false)} />}
      {!asked && order && !beside && !replaying && <OrderPanel key={order.id} order={order} onClose={() => setOrdering(null)} />}
      {!asked && talk && !replaying && <TalkPanel key={talk.id} task={talk} onClose={() => setTalking(null)} onResult={() => openResult(talk.id)} onGone={() => setTalking(null)} />}
      {!asked && read && !replaying && <ResultPanel key={read.id} hint={isReady(read) && hints.hint('result')} task={read} reviewer={reviewer} onClose={() => { setReading(null); setSelected(null); }} onNext={nextReady && (() => openResult(nextReady.id))} />}
      {replaying && <ReplayBar sounds={sounds} />}
    </main>
  );
}
