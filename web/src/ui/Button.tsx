import { type ReactNode, useState } from 'react';
import type { Order } from '../log/events';
import { send } from '../log/follow';

export function Button({ onClick, submit, disabled, strong, title, children }: { onClick?: () => void; submit?: boolean; disabled?: boolean; strong?: boolean; /** For somebody who waits over it */ title?: string; children: ReactNode }) {
  return (
    <button
      type={submit ? 'submit' : 'button'}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={`cursor-pointer rounded-sm border px-2.5 py-1 disabled:cursor-default disabled:opacity-50 ${strong ? 'border-amber-300/70 bg-amber-300/20 text-amber-100 enabled:hover:bg-amber-300/35' : 'border-white/20 text-gray-200 enabled:hover:bg-white/10'}`}
    >
      {children}
    </button>
  );
}

/** Presses buttons, one at a time, and keeps what went wrong */
export function useOrder() {
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState('');
  const press = async (order: Order) => {
    setBusy(true);
    const why = await send(order);
    setTrouble(why ?? '');
    setBusy(false);
    return !why;
  };
  return { busy, trouble, press };
}
