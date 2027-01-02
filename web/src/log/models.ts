import type { Settings } from './events';

/** A model that the model server has. The Rust side is `overview` in `crates/abcc/src/models.rs`. */
export interface Model {
  key: string;
  name: string;
  /** In bytes */
  size: number;
  largest_context: number;
  /** Whether it was trained to use tools, which is all that the crew does */
  tools: boolean;
  /** 'off' and 'on', or levels; null for a model that never thinks */
  thinking: readonly string[] | null;
  /** Which of these it does by itself */
  thinks: string | null;
  /** What it was loaded with, or null */
  loaded: { context_length?: number; [name: string]: unknown } | null;
  /** Loaded with the settings that are set now */
  as_set: boolean;
  settings: Settings;
}

export interface Models {
  /** The memory of the graphics card in bytes. Not there when nobody could tell. */
  card?: number | null;
  /** false: a server that does not let anybody choose */
  managed: boolean;
  /** The key of the model that worked last */
  last?: string | null;
  models?: readonly Model[];
  /** What ABCC uses when nothing is set */
  ours?: { longest_answer: number; longest_thinking: number };
}

export interface Field {
  name: keyof Settings;
  label: string;
  help: string;
  /** Under "Advanced" */
  rare?: boolean;
  /** Counts when the model is loaded, and not with the next start */
  loading?: boolean;
  kind: 'number' | 'switch' | 'thinking';
  step?: number;
}

/** Whether a model is on the card. Undefined: no answer yet. Null: there is no telling. */
export const isLoaded = (models: Models | string | null): boolean | null | undefined =>
  models === null ? undefined : typeof models === 'object' && models.managed ? (models.models ?? []).some((m) => m.loaded) : null;

const number = (n: number) => n.toLocaleString('en-US');

export const FIELDS: readonly Field[] = [
  {
    name: 'context_length',
    label: 'Context length',
    help: 'How much it can keep in mind at once: the task, the files it read, its own thoughts. Counted in tokens of about 4 letters. More needs more memory.',
    kind: 'number',
    loading: true,
  },
  { name: 'longest_answer', label: 'Longest answer', help: 'One answer is cut off here, thinking included. Counted in tokens.', kind: 'number' },
  { name: 'thinking', label: 'Thinking', help: 'Without it the model is much faster, and worse at hard tasks. Left empty, only the Coder thinks: Scout, QA and CTO read and answer right away.', kind: 'thinking' },
  { name: 'temperature', label: 'Temperature', help: 'At 0 it takes the most likely word each time, which is best for code. Higher is more varied.', kind: 'number', step: 0.1 },
  { name: 'longest_thinking', label: 'Longest thinking', help: 'ABCC ends an answer that has thought for this many letters.', kind: 'number', rare: true },
  { name: 'top_p', label: 'Top P', help: 'Choose only from the likeliest words that together make up this share. 1 is all words.', kind: 'number', step: 0.05, rare: true },
  { name: 'top_k', label: 'Top K', help: 'Choose only from this many of the likeliest words.', kind: 'number', rare: true },
  { name: 'min_p', label: 'Min P', help: 'Leave out words that are this far less likely than the best one.', kind: 'number', step: 0.01, rare: true },
  { name: 'repeat_penalty', label: 'Repeat penalty', help: 'Above 1 it repeats itself less. Code repeats itself, so too much breaks it.', kind: 'number', step: 0.05, rare: true },
  { name: 'eval_batch_size', label: 'Batch size', help: 'How many tokens it reads in one go. More reads faster and needs more memory.', kind: 'number', rare: true, loading: true },
  { name: 'flash_attention', label: 'Flash attention', help: 'Saves memory, and is faster with most models.', kind: 'switch', rare: true, loading: true },
  { name: 'offload_kv_cache_to_gpu', label: 'Context on the graphics card', help: 'Off leaves more room on the card for the model, and is slower.', kind: 'switch', rare: true, loading: true },
  { name: 'num_experts', label: 'Experts', help: 'Only for models made of many small ones (MoE): how many of them work on a word.', kind: 'number', rare: true, loading: true },
];

/** What counts while a field is empty, in the words of the page */
export function unset(field: Field, model: Model, ours: Models['ours']): string {
  if (field.name === 'longest_answer' && ours) return `${number(ours.longest_answer)} (ABCC)`;
  if (field.name === 'longest_thinking' && ours) return `${number(ours.longest_thinking)} (ABCC)`;
  if (field.name === 'temperature') return '0 (ABCC)';
  const is = field.name === 'thinking' ? model.thinks : model.settings[field.name] === undefined ? model.loaded?.[field.name] : undefined;
  if (is === undefined || is === null) return 'as in LM Studio';
  return `as in LM Studio (${typeof is === 'number' ? number(is) : typeof is === 'boolean' ? (is ? 'on' : 'off') : is})`;
}

/** What somebody typed. Empty is not set; what is no number stays out too. */
export function withField(settings: Settings, name: keyof Settings, value: string | number | boolean | undefined): Settings {
  const { [name]: _, ...rest } = settings;
  return value === undefined || value === '' || Number.isNaN(value) ? rest : { ...rest, [name]: value };
}

export const sameSettings = (a: Settings, b: Settings) => FIELDS.every(({ name }) => a[name] === b[name]);

/** What a model needs besides its own size, in bytes: room to think, this page, and the rest of the screen */
const BESIDES = 2.5e9;
/** It does not fit on the graphics card as a whole. The rest of it then works from the computer's own memory, many times slower. */
export const isTooBig = (model: Model, card: number | null | undefined) => !!card && model.size + BESIDES > card;
export const cardText = (card: number) => `${Math.round(card / 2 ** 30)} GB`;

/** "13.6 GB · up to 262,144 tokens" */
export const facts = (model: Model) =>
  [`${(model.size / 1e9).toFixed(1)} GB`, model.largest_context > 0 && `up to ${number(model.largest_context)} tokens`, !model.tools && 'not made for tools'].filter(Boolean).join(' · ');

/** The loaded one first, then the one that worked last, then the ones that can use tools, and those that fit before those that don't */
export function inOrder({ models = [], last, card }: Models): readonly Model[] {
  const rank = (m: Model) => (m.loaded ? 0 : m.key === last ? 1 : (m.tools ? 2 : 4) + (isTooBig(m, card) ? 1 : 0));
  return [...models].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
