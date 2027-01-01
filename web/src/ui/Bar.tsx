import { type ReactNode, useEffect, useRef } from 'react';
import type { Saying } from '../log/moment';
import { SQUAD_CSS } from '../war/WarRoom';
import { CREW } from '../war/board';
import { clockText } from '../war/wallScreen';
import { useNow } from './useNow';

/** A word in the bar that opens something under it */
export function BarButton({ open, onClick, title, children }: { open?: boolean; onClick: () => void; title?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      title={title}
      onClick={onClick}
      className="flex h-full shrink-0 cursor-pointer items-center gap-2 px-3 text-gray-300 hover:bg-white/8 hover:text-gray-100 aria-expanded:bg-white/8 aria-expanded:text-amber-200"
    >
      {children}
    </button>
  );
}

/** What hangs under the bar. A click beside it closes it. */
export function Drop({ side, onClose, children }: { side: 'left' | 'right'; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const to = e.target as Element;
      if (!box.current?.contains(to) && !to.closest('header[data-bar]')) onClose();
    };
    const leave = (e: KeyboardEvent) => void (e.key === 'Escape' && onClose());
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', leave);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', leave);
    };
  }, [onClose]);
  return (
    <div ref={box} className={`absolute top-12 z-30 flex max-h-[calc(100%-4rem)] w-[min(26rem,calc(100%-1.5rem))] flex-col *:bg-[rgb(7_9_11/0.95)] ${side === 'left' ? 'left-3' : 'right-3'}`}>
      {children}
    </div>
  );
}

/** The one line that says what happens */
export function Now({ of: { who, text, tone, since }, onLook }: { of: Saying; /** There is something to look at */ onLook: (() => void) | undefined }) {
  const now = useNow(since !== null);
  const agent = CREW.find((a) => a.kind === who);
  return (
    <div role="status" className={`min-w-0 text-center text-sm ${tone === 'ask' ? 'text-amber-300' : 'text-gray-100'}`}>
      <button type="button" disabled={!onLook} onClick={onLook} className="max-w-full truncate enabled:cursor-pointer enabled:hover:text-white">
        {agent && <span style={{ color: SQUAD_CSS[agent.id] }}>{agent.name} </span>}
        {text}
        {since !== null && <span aria-hidden="true" className="ml-3 tabular-nums text-gray-400">{clockText((now - since) / 1000)}</span>}
      </button>
    </div>
  );
}
