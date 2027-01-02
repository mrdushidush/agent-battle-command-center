/**
 * The events of the log, as `abcc serve` sends them. Only the parts the screen
 * uses are written down here; every other kind passes through unread.
 * The Rust side is `crates/abcc-core/src/event.rs`.
 */
export type TaskState =
  | { state: 'queued' }
  | { state: 'deployed' | 'engaged' | 'awaiting_orders' | 'holding' | 'commandeered' | 'accomplished' | 'failed' }
  | { state: 'aborted'; reason: { reason: string; by?: number | string } };

export type AttemptPhase = 'localize' | 'change' | 'measure' | 'judge' | 'veto';

export type Rung =
  | { outcome: 'measured'; rung: string; exit: number; detail: string; counts?: { run: number; passed: number; failed: number } | null }
  | { outcome: 'unmeasured'; rung: string; why: { why: string; detail?: string } };

export type AttemptOutcome = { outcome: string; rung?: string; detail?: string; why?: { why: string; detail?: string } };

export type Control = { control: 'pause' | 'halt' | 'kill' | 'resume' | 'close' } | { control: 'redirect'; prompt: string };

/** Something the CTO wants to know, with answers to pick from */
export interface Question {
  text: string;
  suggestions: readonly string[];
}

/** A task that waits for a yes. The Rust side is `crates/abcc-core/src/order.rs`. */
export interface Planned {
  title: string;
  prompt: string;
  level: number;
}

/** One thing that a reviewer says is wrong. The Rust side is `crates/abcc-core/src/review.rs`. */
export interface Finding {
  place: string;
  problem: string;
  shows: string;
  serious: boolean;
}

/** What a review took */
export interface Spent {
  ms: number;
  tokens_in?: number;
  tokens_out?: number;
  /** In millionths of a dollar. Not there when nobody is billed for it. */
  micro_dollars?: number;
}

export type Event =
  | { kind: 'mission_created'; title: string }
  | { kind: 'task_created'; mission: number; title: string; prompt: string }
  | { kind: 'task_rated'; task: number; level: number; by: string }
  | { kind: 'task_depends_on'; task: number; on: number }
  | { kind: 'mission_phase_entered'; mission: number; phase: string }
  | { kind: 'order_given'; mission: number; text: string }
  | { kind: 'plan_asked'; mission: number; questions: Question[] }
  | { kind: 'plan_replied'; mission: number; text: string }
  | { kind: 'plan_made'; mission: number; summary: string; tasks: Planned[] }
  | { kind: 'plan_failed'; mission: number; why: string }
  | { kind: 'order_closed'; mission: number; begun: boolean }
  | { kind: 'review_asked'; mission: number; task: number; attempt: number; by: string; files: string[]; left_out?: string[]; bytes: number }
  | { kind: 'review_made'; mission: number; task: number; attempt: number; by: string; verdict: string; findings: Finding[]; spent: Spent }
  | { kind: 'review_failed'; mission: number; task: number; attempt: number; by: string; why: string }
  | { kind: 'whole_asked'; mission: number; task: number; attempt: number }
  | { kind: 'whole_read'; mission: number; task: number; attempt: number; verdict: string; findings: Finding[]; why?: string }
  | { kind: 'sent_back'; task: number; by: string; points: string }
  | { kind: 'task_transitioned'; task: number; from?: { state: string }; to: TaskState }
  | { kind: 'attempt_started'; task: number; cause?: { cause: string; of?: number } }
  | { kind: 'attempt_ended'; task: number; attempt: number; outcome: AttemptOutcome }
  | { kind: 'attempt_phase_entered'; attempt: number; phase: AttemptPhase }
  | { kind: 'run_started' }
  | { kind: 'model_call_started'; attempt: number; model: string }
  | { kind: 'model_call_ended'; attempt: number; finish: { finish: string; content_empty?: boolean }; usage?: { prompt_tokens?: number; completion_tokens?: number }; ttfb_ms?: number; elapsed_ms?: number }
  | { kind: 'tool_call_started'; attempt: number; tool: string }
  | { kind: 'tool_call_ended'; attempt: number; tool: string; exit: number | null; unmeasured?: object | null; output?: string; wrote?: string }
  | { kind: 'claim_recorded'; attempt: number; claim: { by: string; text: string } }
  | { kind: 'phase_ended'; attempt: number; by: string }
  | { kind: 'rung_recorded'; attempt: number; outcome: Rung }
  | { kind: 'checked_before'; task: number; attempt: number; outcome: Rung }
  | { kind: 'operator_prompted'; task: number; question: string }
  | { kind: 'talk_said'; task: number; text: string }
  | { kind: 'talk_answered'; task: number; turn: number; text: string; proposal?: string; done?: boolean }
  | { kind: 'talk_failed'; task: number; turn: number; why: string }
  | { kind: 'talk_closed'; task: number }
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
  /** Finished work that a reviewer reads now, or that waits for it */
  reviewing: readonly { mission: number; task: number; by: string }[];
}

/** Who reads finished work. The Rust side is `crates/abcc/src/reviewer.rs`. */
export type Who = 'nobody' | 'grok' | 'claude';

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
  | { order: 'checks'; line: string }
  | { order: 'pause' | 'continue' | 'stop'; task: number }
  | { order: 'redirect'; task: number; prompt: string }
  | { order: 'talk'; task: number; text: string }
  | { order: 'agree' | 'leave' | 'close'; task: number }
  | { order: 'answer'; asked: number; allowed: boolean }
  | { order: 'accept'; task: number; attempt: number; unchecked?: boolean }
  | { order: 'again' | 'discard' | 'review'; task: number }
  | { order: 'skip' | 'skip_whole'; mission: number }
  | { order: 'reviewer'; setting: { who: Who; model?: string } }
  | { order: 'give'; text: string; plan: boolean }
  | { order: 'reply'; mission: number; text: string }
  | { order: 'begin'; mission: number; without?: number[] }
  | { order: 'whole' | 'drop'; mission: number }
  | { order: 'load'; model: string }
  | { order: 'unload' }
  | { order: 'settings'; model: string; settings: Settings };
