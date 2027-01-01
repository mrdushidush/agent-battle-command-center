import { useEffect, useState } from 'react';
import { askFolders } from '../log/follow';
import { type Folders, nameOf } from '../log/projects';
import { Button } from './Button';

/** A way through the folders of this computer. `use`: what the button for the folder that is open says, or nothing when only a project will do. */
export function FolderPicker({ from, use, disabled, onPick, onClose }: { from: string; use: string | null; disabled: boolean; onPick: (path: string) => void; onClose: () => void }) {
  const [at, setAt] = useState(from);
  const [folders, setFolders] = useState<Folders | null>(null);
  const [trouble, setTrouble] = useState('');
  useEffect(() => {
    let stale = false;
    void askFolders(at).then((answer) => {
      if (stale) return;
      // the folder that somebody typed may not exist: the list stays, or begins at the top
      if (typeof answer === 'string') {
        setTrouble(answer);
        if (!folders && at) setAt('');
      } else {
        setFolders(answer);
        if (answer.at || !at) setTrouble((t) => (at === '' && from !== '' ? t : ''));
      }
    });
    return () => {
      stale = true;
    };
    // only when somebody goes to another folder
  }, [at]);
  const go = (to: string) => {
    setTrouble('');
    setAt(to);
  };
  return (
    <div role="group" aria-label="Folders" className="space-y-2 rounded-sm border border-white/15 bg-black/40 p-2">
      <div className="flex items-center gap-2">
        <Button disabled={!folders || folders.up === null} onClick={() => folders?.up != null && go(folders.up)}>
          ▴ Up
        </Button>
        <p className="min-w-0 flex-1 truncate text-gray-100" title={folders?.at}>
          {folders ? folders.at || 'This computer' : 'Looking…'}
        </p>
        <Button onClick={onClose}>Close</Button>
      </div>
      {trouble && (
        <p role="alert" className="text-rose-300">
          {trouble}
        </p>
      )}
      <ul className="max-h-64 overflow-y-auto">
        {folders?.folders.map(({ path, project }) => (
          <li key={path} className="flex items-center gap-2 rounded-sm hover:bg-white/10">
            <button type="button" title={path} onClick={() => go(path)} className={`min-w-0 flex-1 cursor-pointer truncate px-1.5 py-1 text-left ${project ? 'text-amber-100' : 'text-gray-200'}`}>
              {nameOf(path)}
            </button>
            {project && use === null && (
              <Button strong disabled={disabled} onClick={() => onPick(path)}>
                Open
              </Button>
            )}
          </li>
        ))}
        {folders?.folders.length === 0 && <li className="px-1.5 py-1 text-gray-400">There is no folder in it.</li>}
      </ul>
      {use !== null && (
        <Button strong disabled={disabled || !folders?.at} onClick={() => folders && onPick(folders.at)}>
          {use}
        </Button>
      )}
    </div>
  );
}
