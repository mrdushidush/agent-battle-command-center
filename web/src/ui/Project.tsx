import { type ReactNode, useCallback, useEffect, useState } from 'react';
import type { Status } from '../log/events';
import { askChecks, askProjects, turn } from '../log/follow';
import { type Checks, KINDS, type Projects, type Turn, folderOf, nameOf } from '../log/projects';
import { Button, useOrder } from './Button';
import { FolderPicker } from './Folders';

/** Asks again after every run: the work itself may have changed what the repository says */
export function useChecks(status: Status, connected: boolean) {
  const [checks, setChecks] = useState<Checks | string | null>(null);
  const askAgain = useCallback(async () => setChecks(await askChecks()), []);
  useEffect(() => {
    if (connected) void askAgain();
  }, [askAgain, connected, status.running]);
  return { checks, askAgain };
}

const INPUT = 'w-full min-w-0 rounded-sm border border-white/20 bg-black/50 px-2 py-1 text-gray-100 placeholder:text-gray-400';

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2 border-b border-white/10 p-3 last:border-0">
      <h2 className="text-amber-200">{title}</h2>
      {children}
    </section>
  );
}

const Trouble = ({ children }: { children: string }) =>
  children && (
    <p role="alert" className="whitespace-pre-wrap text-rose-300">
      {children}
    </p>
  );

function CheckPart({ checks, running, onDone }: { checks: Checks; running: boolean; onDone: () => Promise<void> }) {
  const { busy, trouble, press } = useOrder();
  const [line, setLine] = useState<string | null>(null);
  const none = checks.commands.length === 0;
  const keep = async (next: string) => {
    if (!(await press({ order: 'checks', line: next }))) return;
    await onDone();
    setLine(null);
  };
  return (
    <Part title="Checks">
      <p className={`font-sans leading-snug ${none ? 'text-amber-200' : 'text-gray-400'}`}>
        {none ? 'There are none, so nothing can tell whether the work is right. Type in the command that does.' : 'This runs after every task, and decides whether it is done.'}
      </p>
      {checks.commands.map((c) => (
        <code key={c} className="block whitespace-pre-wrap break-words text-gray-100">
          {c}
        </code>
      ))}
      {line === null && !none ? (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setLine(checks.typed ?? checks.commands.join(' && '))}>Change</Button>
          {checks.typed !== null && (
            <Button disabled={busy} onClick={() => void keep('')}>
              Use what the repository says
            </Button>
          )}
        </div>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void keep(line ?? '');
          }}
        >
          <input aria-label="The command that checks the work" autoFocus={line !== null} className={INPUT} value={line ?? ''} placeholder="npm test" onChange={(e) => setLine(e.target.value)} />
          <div className="flex gap-2">
            <Button submit strong disabled={busy || !line?.trim()}>
              Save
            </Button>
            {!none && <Button onClick={() => setLine(null)}>Cancel</Button>}
          </div>
        </form>
      )}
      {running && <p className="text-gray-400">A change counts from the next start.</p>}
      <Trouble>{trouble}</Trouble>
    </Part>
  );
}

function Paths({ paths, disabled, onOpen }: { paths: readonly string[]; disabled: boolean; onOpen: (path: string) => void }) {
  return (
    <ul className="-mx-1">
      {paths.map((path) => (
        <li key={path}>
          <button
            type="button"
            disabled={disabled}
            title={path}
            onClick={() => onOpen(path)}
            className="flex w-full cursor-pointer items-baseline gap-2 rounded-sm px-1 py-1 text-left enabled:hover:bg-white/10 disabled:cursor-default disabled:opacity-50"
          >
            <span className="shrink-0 text-gray-100">{nameOf(path)}</span>
            <span className="min-w-0 truncate text-gray-400">{folderOf(path)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Which repository the crew works in, how the work there is checked, and a way to another one. Takes the place of the feed while it is open. */
export function ProjectPanel({ path, checks, status, onChecks }: { path: string; checks: Checks | string | null; status: Status; onChecks: () => Promise<void> }) {
  const [projects, setProjects] = useState<Projects | string | null>(null);
  const [other, setOther] = useState('');
  const [name, setName] = useState('');
  const [folder, setFolder] = useState<string | null>(null);
  const [kind, setKind] = useState(KINDS[0][0]);
  const [turning, setTurning] = useState<'open' | 'new' | null>(null);
  const [browsing, setBrowsing] = useState<'open' | 'new' | null>(null);
  const [trouble, setTrouble] = useState<{ open?: string; new?: string }>({});
  useEffect(() => void askProjects().then(setProjects), []);

  const go = async (to: Turn) => {
    const what = 'open' in to ? 'open' : 'new';
    setTurning(what);
    const why = await turn(to);
    // when it worked the page is about to begin anew
    if (!why) return;
    setTrouble({ [what]: why });
    setTurning(null);
  };
  const occupied = status.running || status.loading !== null;
  const disabled = occupied || turning !== null;
  const known = typeof projects === 'object' ? projects : null;
  const place = folder ?? known?.folder ?? '';
  return (
    <section aria-label="Project" className="glass min-h-0 flex-1 overflow-y-auto">
      <p className="break-words px-3 pt-3 text-gray-400">{path}</p>
      {typeof checks === 'string' ? <p className="p-3 text-rose-300">{checks}</p> : checks && <CheckPart checks={checks} running={status.running} onDone={onChecks} />}
      <Part title="Open another project">
        {occupied && <p className="text-amber-200">The crew is at work here. Pause or stop it first.</p>}
        {typeof projects === 'string' && <p className="text-rose-300">{projects}</p>}
        {known && known.known.length > 0 && <Paths paths={known.known} disabled={disabled} onOpen={(p) => void go({ open: { path: p } })} />}
        {known && known.beside.length > 0 && (
          <details>
            <summary className="cursor-pointer text-gray-100 break-all">
              {known.beside.length} more in {known.folder}
            </summary>
            <div className="mt-1">
              <Paths paths={known.beside} disabled={disabled} onOpen={(p) => void go({ open: { path: p } })} />
            </div>
          </details>
        )}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void go({ open: { path: other } });
          }}
        >
          <input aria-label="Folder of the project" className={INPUT} value={other} placeholder="Its folder" onChange={(e) => setOther(e.target.value)} />
          <Button onClick={() => setBrowsing(browsing === 'open' ? null : 'open')}>Browse</Button>
          <Button submit disabled={disabled || !other.trim()}>
            Open
          </Button>
        </form>
        {browsing === 'open' && <FolderPicker from={other.trim() || known?.folder || ''} use={null} disabled={disabled} onPick={(p) => void go({ open: { path: p } })} onClose={() => setBrowsing(null)} />}
        <Trouble>{trouble.open ?? ''}</Trouble>
      </Part>
      <Part title="New project">
        <p className="font-sans leading-snug text-gray-400">A new folder with something small that runs and a test that passes. Your first order goes on from there.</p>
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void go({ new: { folder: place, name, kind } });
          }}
        >
          <div className="flex gap-2">
            <input aria-label="Name" className={INPUT} value={name} placeholder="Name, like my-app" onChange={(e) => setName(e.target.value)} />
            <select aria-label="Kind" className={`${INPUT} w-36!`} value={kind} onChange={(e) => setKind(e.target.value)}>
              {KINDS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="new-in" className="text-gray-400">
              In the folder
            </label>
            <div className="mt-1 flex gap-2">
              <input id="new-in" className={INPUT} value={place} onChange={(e) => setFolder(e.target.value)} />
              <Button onClick={() => setBrowsing(browsing === 'new' ? null : 'new')}>Browse</Button>
            </div>
          </div>
          {browsing === 'new' && (
            <FolderPicker
              from={place}
              use="Put it in this folder"
              disabled={disabled}
              onPick={(p) => {
                setFolder(p);
                setBrowsing(null);
              }}
              onClose={() => setBrowsing(null)}
            />
          )}
          <Button submit strong disabled={disabled || !name.trim() || !place.trim()}>
            {turning === 'new' ? 'Making it…' : 'Make it'}
          </Button>
        </form>
        <Trouble>{trouble.new ?? ''}</Trouble>
      </Part>
    </section>
  );
}
