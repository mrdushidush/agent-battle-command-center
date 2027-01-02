import { type ReactNode, useEffect, useState } from 'react';
import { Button } from './Button';

/** What somebody new has to know, each at the moment when it helps */
const HINTS = {
  order: ['Start here', 'Write what you want, like you would tell a colleague. "Make a plan" shows you the tasks before anybody starts. "Do it right away" is for something small. Your own files stay as they are until you say yes at the end.'],
  land: ['Look around', 'Drag to move the land, and zoom with the wheel. Hold the right mouse button to turn it, or to look at it from above or from the side.'],
  battle: ['Your crew is at work', 'Every order is an attack on one enemy base, and its last task is the headquarters. The tanks fire while code is being written. Step by step its guns fall silent. When a test fails, the base destroys the whole wave and repairs itself, and the next wave comes up. A target falls when your tests pass. This box tells each step in words. With Redirect you say what should be different, and the crew goes on from there.'],
  question: ['Only if you would run it yourself', 'The crew works in a copy of your project, but a command runs on your computer. If you are not sure, press Refuse: the crew looks for another way.'],
  result: ['You have the last word', 'Green lines are new, red lines are gone. Accept makes one commit in your project, and nothing is sent anywhere. Send back tells the crew what to do better.'],
} as const;
export type HintName = keyof typeof HINTS;
const ALL = Object.keys(HINTS) as HintName[];
const KEY = 'abcc-hints-seen';

/** Which of the kept names are hints that still exist */
export const seenHints = (kept: string | null): readonly HintName[] => ALL.filter((h) => (kept ?? '').split(' ').includes(h));

/** The hints nobody has closed yet. They are remembered on this computer. */
export function useHints() {
  const [seen, setSeen] = useState(() => seenHints(localStorage.getItem(KEY)));
  /** Closed by hand, or not needed any more */
  const done = (of: HintName) => setSeen((s) => (s.includes(of) ? s : [...s, of]));
  useEffect(() => localStorage.setItem(KEY, seen.join(' ')), [seen]);
  const hint = (of: HintName): ReactNode => {
    if (seen.includes(of)) return null;
    const [title, text] = HINTS[of];
    return (
      <aside aria-label="Hint" className="shrink-0 rounded-sm border border-sky-300/40 bg-[rgb(8_22_32/0.95)] p-3 font-sans text-sm leading-relaxed text-sky-50">
        <h3 className="text-sky-200">{title}</h3>
        <p>{text}</p>
        <div className="mt-2 flex gap-2 font-mono text-xs">
          <Button onClick={() => done(of)}>Got it</Button>
          {seen.length < ALL.length - 1 && <Button onClick={() => setSeen(ALL)}>No more hints</Button>}
        </div>
      </aside>
    );
  };
  return { hint, done, on: seen.length < ALL.length, toggle: () => setSeen((s) => (s.length < ALL.length ? ALL : [])) };
}
