/**
 * What a single step of the crew looks like from far away: it looks at something, it writes, it
 * runs a command, or it tries the tests. `check`: QA's check at the end has said no. The war room
 * shows each of them differently.
 */
import type { Event } from './events';
import { TESTS } from './feed';

export type Deed = 'look' | 'write' | 'run' | 'test' | 'check';
export interface Step {
  deed: Deed;
  /** False: it has just begun */
  over: boolean;
  /** Null: there is nothing to pass or fail, or nobody could tell */
  ok: boolean | null;
}

const LOOKS = new Set(['read_file', 'list_files', 'search']);
const WRITES = new Set(['edit_file', 'write_file', 'apply_patch']);

export function stepOf(event: Event): Step | null {
  // what a command is about stands in its answer, so only the tool for the tests is known before it
  if (event.kind === 'tool_call_started') return event.tool === 'run_tests' ? { deed: 'test', over: false, ok: null } : null;
  if (event.kind === 'rung_recorded') return event.outcome.outcome === 'measured' && event.outcome.exit !== 0 ? { deed: 'check', over: true, ok: false } : null;
  if (event.kind !== 'tool_call_ended') return null;
  const { tool, output = '' } = event;
  if (LOOKS.has(tool)) return { deed: 'look', over: true, ok: null };
  if (WRITES.has(tool)) return { deed: 'write', over: true, ok: null };
  const ok = event.unmeasured || event.exit === null ? null : event.exit === 0;
  const command = /^\$ (.+)/.exec(output)?.[1] ?? '';
  return { deed: tool === 'run_tests' || TESTS.test(command) ? 'test' : 'run', over: true, ok };
}
