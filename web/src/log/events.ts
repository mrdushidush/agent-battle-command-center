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
  | { outcome: 'measured'; rung: string; exit: number; detail: string; counts?: { run: number; passed: number; failed: number } | null }
  | { outcome: 'unmeasured'; rung: string; why: { why: string } };

export type AttemptOutcome = { outcome: string; rung?: string; detail?: string; why?: { why: string; detail?: string } };

export type Control = { control: 'pause' | 'halt' | 'kill' | 'resume' } | { control: 'redirect'; prompt: string };

export type Event =
  | { kind: 'mission_created'; title: string }
  | { kind: 'task_created'; mission: number; title: string; prompt: string }
  | { kind: 'task_rated'; task: number; level: number; by: string }
  | { kind: 'task_transitioned'; task: number; from?: { state: string }; to: TaskState }
  | { kind: 'attempt_started'; task: number }
  | { kind: 'attempt_ended'; task: number; attempt: number; outcome: AttemptOutcome }
  | { kind: 'attempt_phase_entered'; attempt: number; phase: AttemptPhase }
  | { kind: 'model_call_started'; attempt: number; model: string }
  | { kind: 'model_call_ended'; attempt: number; finish: { finish: string; content_empty?: boolean } }
  | { kind: 'tool_call_started'; attempt: number; tool: string }
  | { kind: 'tool_call_ended'; attempt: number; tool: string; exit: number | null; unmeasured?: object | null; output?: string }
  | { kind: 'claim_recorded'; attempt: number; claim: { by: string; text: string } }
  | { kind: 'rung_recorded'; attempt: number; outcome: Rung }
  | { kind: 'operator_prompted'; task: number; question: string }
  | { kind: 'permission_asked'; task: number; command: string }
  | { kind: 'permission_answered'; task: number; asked: number; allowed: boolean }
  | { kind: 'control_requested'; task: number; control: Control }
  | { kind: 'change_landed'; task: number; change: string }
  | { kind: 'other' };

export interface Logged {
  /** The place in the log, and the only thing that orders events */
  seq: number;
  /** Wall clock, for people to read */
  at_ms: number;
  event: Event;
}

/** What is not in the log, because it is only true now. The Rust side is `crates/abcc-web/src/live.rs`. */
export type Piece = { kind: 'thinking' | 'text'; text: string } | { kind: 'writing'; tool: string } | { kind: 'call'; tool: string; arguments: string };

export interface Status {
  /** This server has a run going, so the buttons reach it */
  running: boolean;
  /** Why the last run did not start or broke off, or a model could not be loaded */
  trouble: string | null;
  /** The model that is being loaded, by its key */
  loading: string | null;
}

/** What is set for one model. What is not there is left to LM Studio, and some of it to ABCC. The Rust side is `crates/abcc/src/models.rs`. */
export interface Settings {
  context_length?: number;
  eval_batch_size?: number;
  flash_attention?: boolean;
  num_experts?: number;
  offload_kv_cache_to_gpu?: boolean;
  longest_answer?: number;
  thinking?: string;
  longest_thinking?: number;
  temperature?: number;
  top_p?: number;
  top_k?: number;
  min_p?: number;
  repeat_penalty?: number;
}

/** The buttons. The Rust side is `Order` in `crates/abcc-web/src/lib.rs`. */
export type Order =
  | { order: 'start' }
  | { order: 'pause' | 'continue' | 'stop'; task: number }
  | { order: 'redirect'; task: number; prompt: string }
  | { order: 'answer'; asked: number; allowed: boolean }
  | { order: 'accept'; task: number; attempt: number; unchecked?: boolean }
  | { order: 'again'; task: number }
  | { order: 'load'; model: string }
  | { order: 'unload' }
  | { order: 'settings'; model: string; settings: Settings };
