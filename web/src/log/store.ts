/** The one campaign this page shows, and who wants to hear about it. */
import { useSyncExternalStore } from 'react';
import { type Campaign, type TaskView, type Written, newCampaign, take } from './campaign';
import { type About, follow, readKey } from './follow';
import type { Logged } from './events';

export interface Snapshot {
  tasks: readonly TaskView[];
  about: About | null;
  /** False while the past is still arriving */
  live: boolean;
  trouble: string | null;
}

let campaign: Campaign = newCampaign();
let snapshot: Snapshot = { tasks: [], about: null, live: false, trouble: null };
const listeners = new Set<() => void>();
const writers = new Set<(w: Written) => void>();

function publish(change: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...change };
  for (const tell of listeners) tell();
}

export function takeAll(events: readonly Logged[]) {
  // Of the past only the last code of each task is worth firing
  const code = new Map<number, Written>();
  for (const event of events) {
    const written = take(campaign, event);
    if (written) code.set(written.task, written);
  }
  publish({ tasks: [...campaign.tasks.values()] });
  for (const written of code.values()) for (const tell of writers) tell(written);
}

/** Starts to follow the server; the answer stops it */
export function connect(): () => void {
  campaign = newCampaign();
  return follow(
    readKey(),
    { events: takeAll, live: () => publish({ live: true }), trouble: (trouble) => publish({ trouble }) },
    (about) => publish({ about }),
  );
}

export const current = () => snapshot;
export function subscribe(tell: () => void) {
  listeners.add(tell);
  return () => void listeners.delete(tell);
}
/** Hears about code the moment it is written */
export function onWritten(tell: (w: Written) => void) {
  writers.add(tell);
  return () => void writers.delete(tell);
}
export const useCampaign = () => useSyncExternalStore(subscribe, current);
