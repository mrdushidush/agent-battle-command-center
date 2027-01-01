import { useEffect, useState } from 'react';
import { clock } from '../log/store';

/** The time, moving once a second while somebody needs it to */
export function useNow(running: boolean): number {
  const [now, setNow] = useState(clock);
  useEffect(() => {
    if (!running) return;
    setNow(clock());
    const timer = setInterval(() => setNow(clock()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}
