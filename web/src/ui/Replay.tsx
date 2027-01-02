import { useState } from 'react';
import { changeReplay, present, seek, stopWatching, useReplay } from '../log/store';
import { clockText } from '../war/wallScreen';
import { Button } from './Button';
import { type SoundControls, Sounds } from './Sounds';

const SPEEDS = [1, 2, 5];

/** The buttons under an order that is being watched again */
export function ReplayBar({ sounds }: { sounds: SoundControls }) {
  const replay = useReplay();
  // the bar at the top, where the sound is otherwise, is not there while one watches
  const [loud, setLoud] = useState(false);
  if (!replay) return null;
  const { title, playing, speed, at, end, clock } = replay;
  const waits = present().tasks.some((t) => t.asks);
  return (
    <section
      aria-label="Replay"
      onKeyDown={(e) => e.key === 'Escape' && stopWatching()}
      className="glass absolute bottom-3 left-1/2 z-10 w-[min(44rem,calc(100%-34rem))] min-w-96 -translate-x-1/2 space-y-2 p-3"
    >
      {loud && (
        <div className="glass absolute bottom-full right-0 mb-2 w-80 bg-[rgb(7_9_11/0.95)]">
          <Sounds {...sounds} />
        </div>
      )}
      <div className="flex items-baseline gap-3">
        <span className="shrink-0 text-amber-200">Replay</span>
        <h2 className="min-w-0 flex-1 truncate text-sm text-gray-100" title={title}>
          {title}
        </h2>
        <time className="shrink-0 text-gray-400">{new Date(clock).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
      </div>
      <input
        type="range"
        aria-label="Place in the replay"
        aria-valuetext={`${clockText(at / 1000)} of ${clockText(end / 1000)}`}
        min={0}
        max={end}
        step={100}
        value={at}
        onChange={(e) => seek(Number(e.target.value))}
        className="block w-full cursor-pointer accent-amber-300"
      />
      <div className="flex items-center gap-2">
        <Button strong onClick={() => changeReplay({ playing: !playing })}>
          {playing ? 'Pause' : at >= end ? 'Once more' : 'Play'}
        </Button>
        {SPEEDS.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={s === speed}
            onClick={() => changeReplay({ speed: s })}
            className="cursor-pointer rounded-sm px-2 py-1 text-gray-400 hover:bg-white/10 aria-pressed:text-amber-200"
          >
            {s}×
          </button>
        ))}
        <span className="tabular-nums text-gray-400">
          {clockText(at / 1000)} / {clockText(end / 1000)}
        </span>
        <span className="ml-auto" />
        <button type="button" aria-expanded={loud} onClick={() => setLoud(!loud)} className="cursor-pointer rounded-sm px-2 py-1 text-gray-400 hover:bg-white/10 aria-expanded:text-amber-200">
          Sound{!sounds.on && ': off'}
        </button>
        {waits && <span className="text-amber-300">A command waits for your answer</span>}
        <Button strong={waits} onClick={stopWatching}>
          Back to now
        </Button>
      </div>
    </section>
  );
}
