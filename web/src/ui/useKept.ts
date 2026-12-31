import { useEffect, useState } from 'react';

/** A switch that is remembered on this computer */
export function useKept(name: string, first: boolean) {
  const [on, setOn] = useState(() => {
    const kept = localStorage.getItem(name);
    return kept === null ? first : kept === 'on';
  });
  useEffect(() => localStorage.setItem(name, on ? 'on' : 'off'), [name, on]);
  return [on, () => setOn((o) => !o)] as const;
}
