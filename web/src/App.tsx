import { type ReactNode, useEffect, useState } from 'react';
import { isReady, isRunning } from './log/campaign';
import { connect, useCampaign } from './log/store';
import { TaskList } from './ui/TaskList';
import { useKept } from './ui/useKept';
import { Minimap } from './war/Minimap';
import { WarRoom } from './war/WarRoom';
import { battle } from './war/table';

function Switch({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className="glass cursor-pointer px-3 py-1.5 text-gray-300 hover:bg-black aria-pressed:text-amber-200">
      {children}
    </button>
  );
}

export function App() {
  const { tasks, about, live, trouble } = useCampaign();
  const [list, setList] = useState(false);
  const [map, toggleMap] = useKept('abcc-minimap', true);
  const [sound, toggleSound] = useKept('abcc-sound', true);
  const [selected, setSelected] = useState<number | null>(null);

  useEffect(() => connect(), []);
  const needsYou = tasks.filter((t) => t.state === 'awaiting_orders' || isReady(t)).length;
  const running = tasks.find(isRunning);
  useEffect(() => {
    document.title = running ? `${running.title} · ABCC` : needsYou ? `(${needsYou}) ABCC` : 'ABCC';
  }, [running, needsYou]);

  const look = (id: number) => {
    setSelected(id);
    battle.lookAt(battle.slots.get(String(id)) ?? -1, true);
  };

  return (
    <main className="relative h-full font-mono text-xs text-gray-300">
      <WarRoom volume={sound ? 0.5 : 0} onSelect={setSelected} />
      {/* the left column ends above the crew, which the war room draws itself */}
      <div className="pointer-events-none absolute bottom-60 left-3 top-3 flex w-64 flex-col gap-2 *:pointer-events-auto">
        <header className="flex gap-2">
          <h1 className="glass flex min-w-0 flex-1 items-baseline gap-3 px-3 py-1.5">
            <span className="font-display text-sm text-amber-200" title="Agent Battle Command Center">
              ABCC
            </span>
            <span className="truncate" title={about?.repo}>
              {about?.repo}
            </span>
          </h1>
          <Switch on={list} onClick={() => setList((o) => !o)}>
            Tasks{needsYou > 0 && <span className="ml-1.5 text-amber-300">{needsYou}</span>}
          </Switch>
        </header>
        <p role="status" className="glass px-3 py-1.5 text-rose-300 empty:hidden">
          {trouble ?? (live ? '' : 'Reading the log…')}
        </p>
        {list && <TaskList tasks={tasks} selected={selected} onSelect={look} />}
      </div>
      {/* down here, because the top right belongs to the wall screen */}
      <div className="absolute bottom-3 right-3 flex flex-col items-end gap-2">
        <nav className="flex gap-2" aria-label="View">
          <Switch on={map} onClick={toggleMap}>
            Map
          </Switch>
          <Switch on={sound} onClick={toggleSound}>
            {sound ? 'Sound on' : 'Sound off'}
          </Switch>
        </nav>
        {map && <Minimap onSelect={setSelected} />}
      </div>
    </main>
  );
}
