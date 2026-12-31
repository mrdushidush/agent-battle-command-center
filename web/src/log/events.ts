/**
 * The events of the log, as `abcc serve` sends them. Only the parts the screen
 * uses are written down here; every other kind passes through unread.
 * The Rust side is `crates/abcc-core/src/event.rs`.
 */
export type TaskState =
  | { state: 'queued' }
  | { state: 'deployed' | 'engaged' | 'awaiting_orders' | 'holding' | 'commandeered' | 'accomplished' | 'failed' }
  | { state: 'aborted'; reason: { reason: string } };

export type AttemptPhase = 'localize' | 'change' | 'measure' | 'judge' | 'veto';

export type Rung =
  | { outcome: 'measured'; rung: string; exit: number; detail: string }
  | { outcome: 'unmeasured'; rung: string; why: { why: string } };

export type AttemptOutcome = { outcome: string; rung?: string; detail?: string; why?: { why: string } };

export type Event =
  | { kind: 'mission_created'; title: string }
  | { kind: 'task_created'; mission: number; title: string; prompt: string }
  | { kind: 'task_rated'; task: number; level: number; by: string }
  | { kind: 'task_transitioned'; task: number; to: TaskState }
  | { kind: 'attempt_started'; task: number }
  | { kind: 'attempt_ended'; task: number; attempt: number; outcome: AttemptOutcome }
  | { kind: 'attempt_phase_entered'; attempt: number; phase: AttemptPhase }
  | { kind: 'model_call_started'; attempt: number; model: string }
  | { kind: 'tool_call_ended'; attempt: number; tool: string; exit: number | null; output?: string }
  | { kind: 'rung_recorded'; attempt: number; outcome: Rung }
  | { kind: 'operator_prompted'; task: number; question: string }
  | { kind: 'change_landed'; task: number; change: string }
  | { kind: 'other' };

export interface Logged {
  /** The place in the log, and the only thing that orders events */
  seq: number;
  /** Wall clock, for people to read */
  at_ms: number;
  event: Event;
}
