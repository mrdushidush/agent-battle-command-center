import { useEffect, useState } from 'react';
import { SILENCE, type Volumes, warSound } from '../war/sound';

const KEY = 'abcc-volumes';
const USUAL: Volumes = { all: 0.8, weapons: 0.8, voices: 0.8, music: 0.6 };
const SLIDERS = [
  ['all', 'Everything'],
  ['weapons', 'Weapons'],
  ['voices', 'Radio voices'],
  ['music', 'Music'],
] as const;

/** What was kept, as far as it makes sense; the rest is as usual */
export function keptVolumes(kept: string | null): Volumes {
  let found: Partial<Record<keyof Volumes, unknown>> = {};
  try {
    found = (JSON.parse(kept ?? '{}') as typeof found | null) ?? {};
  } catch {
    /* as usual */
  }
  const of = (name: keyof Volumes) => {
    const v = found[name];
    return typeof v === 'number' && v >= 0 && v <= 1 ? v : USUAL[name];
  };
  return { all: of('all'), weapons: of('weapons'), voices: of('voices'), music: of('music') };
}

/** How loud everything is, remembered on this computer. Switched off, nothing is heard, and the sliders stay where they are. */
export function useVolumes(on: boolean) {
  const [volumes, setVolumes] = useState(() => keptVolumes(localStorage.getItem(KEY)));
  useEffect(() => localStorage.setItem(KEY, JSON.stringify(volumes)), [volumes]);
  useEffect(() => warSound.set(on ? volumes : SILENCE), [on, volumes]);
  return [volumes, (change: Partial<Volumes>) => setVolumes((v) => ({ ...v, ...change }))] as const;
}

export interface SoundControls {
  on: boolean;
  toggle: () => void;
  volumes: Volumes;
  change: (change: Partial<Volumes>) => void;
}

/** One switch for all sounds, and a slider for each kind */
export function Sounds({ on, toggle, volumes, change }: SoundControls) {
  return (
    <div className="px-3 py-2">
      <button type="button" role="switch" aria-checked={on} onClick={toggle} className="-mx-3 flex w-[calc(100%+1.5rem)] cursor-pointer items-center justify-between gap-4 px-3 pb-2 text-left text-gray-200 hover:bg-white/8">
        Sound
        <span className={on ? 'text-amber-200' : 'text-gray-500'}>{on ? 'on' : 'off'}</span>
      </button>
      {SLIDERS.map(([name, label]) => (
        <label key={name} className={`flex items-center gap-3 py-1 ${on ? 'text-gray-300' : 'text-gray-600'}`}>
          <span className="w-28 shrink-0">{label}</span>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            disabled={!on}
            value={Math.round(volumes[name] * 100)}
            onChange={(e) => change({ [name]: Number(e.target.value) / 100 })}
            // let go of it, and hear how loud it is now
            onPointerUp={() => warSound.sampleOf(name)}
            onKeyUp={(e) => e.key.startsWith('Arrow') && warSound.sampleOf(name)}
            className="min-w-0 flex-1 cursor-pointer accent-amber-300 disabled:cursor-default disabled:opacity-40"
          />
          <span className="w-8 shrink-0 text-right tabular-nums">{Math.round(volumes[name] * 100)}</span>
        </label>
      ))}
    </div>
  );
}
