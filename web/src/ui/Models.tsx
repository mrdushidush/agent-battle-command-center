import { useCallback, useEffect, useState } from 'react';
import type { Settings, Status } from '../log/events';
import { askModels } from '../log/follow';
import { FIELDS, type Field, type Model, type Models, cardText, facts, inOrder, isTooBig, sameSettings, unset, withField } from '../log/models';
import { Button, useOrder } from './Button';

/** Asks again when something happened to a model, and now and then: LM Studio has buttons of its own */
export function useModels(status: Status, connected: boolean, open: boolean) {
  const [models, setModels] = useState<Models | string | null>(null);
  const ask = useCallback(async () => setModels(await askModels()), []);
  const every = open ? 3000 : 5000;
  useEffect(() => {
    if (!connected) return;
    void ask();
    const timer = setInterval(() => document.hidden || void ask(), every);
    return () => clearInterval(timer);
  }, [ask, connected, every, status.loading, status.running]);
  return { models, ask };
}

const INPUT = 'mt-1 w-full rounded-sm border border-white/20 bg-black/50 px-2 py-1 text-gray-100 placeholder:text-gray-400';

function Input({ field, model, models, draft, onChange }: { field: Field; model: Model; models: Models; draft: Settings; onChange: (settings: Settings) => void }) {
  const value = draft[field.name];
  const empty = unset(field, model, models.ours);
  const options = field.kind === 'thinking' ? model.thinking : ['on', 'off'];
  if (field.kind === 'thinking' && !options) return null;
  return (
    <label className="block">
      <span className="text-gray-100">{field.label}</span>
      {field.kind === 'number' ? (
        <input
          type="number"
          className={INPUT}
          value={value === undefined ? '' : Number(value)}
          placeholder={empty}
          step={field.step ?? 1}
          min={0}
          max={field.name === 'context_length' && model.largest_context ? model.largest_context : undefined}
          onChange={(e) => onChange(withField(draft, field.name, e.target.value === '' ? undefined : e.target.valueAsNumber))}
        />
      ) : (
        <select
          className={INPUT}
          value={value === undefined ? '' : typeof value === 'boolean' ? (value ? 'on' : 'off') : String(value)}
          onChange={(e) => onChange(withField(draft, field.name, e.target.value && field.kind === 'switch' ? e.target.value === 'on' : e.target.value))}
        >
          <option value="">{empty}</option>
          {options?.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      )}
      <span className="mt-1 block font-sans leading-snug text-gray-400">{field.help}</span>
    </label>
  );
}

const TOO_BIG = (card: number) => `It does not fit on your graphics card (${cardText(card)}). The rest of it runs from the computer's own memory: that is very slow, and the whole computer can get slow with it.`;

/** A question that opens at the end of the list must not stay out of sight */
const intoView = (e: HTMLElement | null) => e?.scrollIntoView({ block: 'nearest' });

/** The settings of one model */
function OneModel({ model, models, status, draft, onDraft, onDone }: { model: Model; models: Models; status: Status; draft: Settings; onDraft: (settings: Settings) => void; onDone: () => Promise<void> }) {
  const { busy, trouble, press } = useOrder();
  const [saved, setSaved] = useState(false);
  const changed = !sameSettings(draft, model.settings);
  const occupied = status.running || status.loading !== null;
  const save = async () => !changed || (await press({ order: 'settings', model: model.key, settings: draft }));
  const change = (settings: Settings) => {
    setSaved(false);
    onDraft(settings);
  };
  const form = (rare: boolean) => FIELDS.filter((f) => !!f.rare === rare).map((f) => <Input key={f.name} field={f} model={model} models={models} draft={draft} onChange={change} />);
  return (
    <>
      <div className="shrink-0 space-y-2 border-b border-white/10 p-3">
        <p className="text-sm text-gray-100">{model.name}</p>
        <p className="text-gray-400" title={model.key}>
          {facts(model)}
        </p>
        {isTooBig(model, models.card) && <p className="text-amber-200">{TOO_BIG(models.card!)}</p>}
        {!model.tools && <p className="text-amber-200">The crew works with tools. This model was not made for them, so it may not get anything done.</p>}
        {model.loaded && !model.as_set && !changed && status.loading === null && <p className="text-amber-200">It is loaded with other settings. The next start loads it again with these.</p>}
        {status.running && <p>A task is running. New settings count from the next start.</p>}
        <div className="flex flex-wrap gap-2">
          <Button
            strong={!model.loaded || !model.as_set}
            disabled={busy || occupied}
            onClick={async () => {
              if (await save()) await press({ order: 'load', model: model.key });
              await onDone();
            }}
          >
            {model.loaded ? 'Load again' : 'Load'}
          </Button>
          {model.loaded && (
            <Button
              disabled={busy || occupied}
              onClick={async () => {
                await press({ order: 'unload' });
                await onDone();
              }}
            >
              Unload
            </Button>
          )}
          <Button
            strong={changed}
            disabled={busy || !changed}
            onClick={async () => {
              setSaved(await save());
              await onDone();
            }}
          >
            {saved && !changed ? 'Saved' : 'Save'}
          </Button>
        </div>
        {trouble && (
          <p role="alert" className="text-rose-300">
            {trouble}
          </p>
        )}
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {form(false)}
        <details>
          <summary className="cursor-pointer text-amber-200">Advanced</summary>
          <div className="mt-3 space-y-4">{form(true)}</div>
        </details>
        {!sameSettings(draft, {}) && <Button onClick={() => change({})}>Clear all: use LM Studio&apos;s own settings</Button>}
      </div>
    </>
  );
}

/** Which model works, and how. Takes the place of the feed while it is open. */
export function ModelPanel({ models, status, onDone }: { models: Models | string | null; status: Status; onDone: () => Promise<void> }) {
  const [open, setOpen] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Settings>>({});
  /** One that does not fit, and somebody pressed Load */
  const [sure, setSure] = useState<string | null>(null);
  const { busy, trouble, press } = useOrder();
  const known = typeof models === 'object' ? models : null;
  const load = async (m: Model) => {
    setSure(null);
    // what was typed for it and not saved is meant too
    const draft = drafts[m.key];
    const unsaved = draft && !sameSettings(draft, m.settings);
    if (!unsaved || (await press({ order: 'settings', model: m.key, settings: draft }))) await press({ order: 'load', model: m.key });
    await onDone();
  };
  const list = known ? inOrder(known) : [];
  const one = list.find((m) => m.key === open);
  return (
    <section aria-label="Model" className="glass flex min-h-0 flex-1 flex-col">
      {one && (
        <div className="shrink-0 px-3 pt-3">
          <Button onClick={() => setOpen(null)}>All models</Button>
        </div>
      )}
      {typeof models === 'string' && <p className="p-3 text-rose-300">{models}</p>}
      {models === null && <p className="p-3">Asking LM Studio…</p>}
      {known && !known.managed && <p className="p-3">This model server does not let ABCC choose. Load a model there; the crew takes the one it finds.</p>}
      {one && known ? (
        <OneModel
          key={one.key}
          model={one}
          models={known}
          status={status}
          draft={drafts[one.key] ?? one.settings}
          onDraft={(settings) => setDrafts((d) => ({ ...d, [one.key]: settings }))}
          onDone={onDone}
        />
      ) : (
        list.length > 0 && (
          <>
            <p className="shrink-0 px-3 pt-2 font-sans leading-snug text-gray-400">Only one is loaded at a time. Loading another one unloads it first.</p>
            {trouble && (
              <p role="alert" className="px-3 pt-2 text-rose-300">
                {trouble}
              </p>
            )}
            <ul className="min-h-0 flex-1 overflow-y-auto p-2">
              {list.map((m) => (
                <li key={m.key} className="rounded-sm px-2 py-1.5 hover:bg-white/10">
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1" title={m.key}>
                      <p className="break-words text-gray-100">{m.name}</p>
                      <p className="truncate text-gray-400">{m.loaded ? <span className="text-emerald-300">loaded</span> : m.key === known?.last ? 'used last' : null}{(m.loaded || m.key === known?.last) && ' · '}{facts(m)}</p>
                      {isTooBig(m, known?.card) && <p className="text-amber-200/90">Too big for your card</p>}
                    </div>
                    <Button onClick={() => setOpen(m.key)}>Settings</Button>
                    {status.loading === m.key ? (
                      <span className="animate-pulse text-amber-200 motion-reduce:animate-none">Loading…</span>
                    ) : (
                      !m.loaded && (
                        <Button disabled={busy || status.running || status.loading !== null} onClick={() => (isTooBig(m, known?.card) ? setSure(m.key) : void load(m))}>
                          Load
                        </Button>
                      )
                    )}
                  </div>
                  {sure === m.key && known?.card && (
                    <div ref={intoView} className="mt-2 space-y-2 rounded-sm border border-amber-300/50 p-2">
                      <p className="font-sans leading-snug text-amber-100">{TOO_BIG(known.card)}</p>
                      <div className="flex gap-2">
                        <Button disabled={busy || status.running || status.loading !== null} onClick={() => void load(m)}>
                          Load it anyway
                        </Button>
                        <Button strong onClick={() => setSure(null)}>
                          Leave it
                        </Button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </>
        )
      )}
    </section>
  );
}

export interface ModelState {
  /** The colour of its light */
  dot: string;
  text: string;
  /** Nothing can run like this */
  missing: boolean;
  /** The one that was used last */
  last: Model | undefined;
}

/** Which model there is, in a few words. Null when somebody else looks after the models. */
export function modelState(models: Models | string | null, status: Status): ModelState | null {
  if (models === null || (typeof models === 'object' && !models.managed)) return null;
  const all = typeof models === 'object' ? (models.models ?? []) : [];
  const named = (key: string | null | undefined) => all.find((m) => m.key === key);
  const loaded = all.find((m) => m.loaded);
  const last = typeof models === 'object' ? named(models.last) : undefined;
  if (status.loading) return { dot: 'animate-pulse bg-amber-300 motion-reduce:animate-none', text: `Loading ${named(status.loading)?.name ?? status.loading}…`, missing: false, last };
  if (typeof models === 'string') return { dot: 'bg-rose-400', text: models, missing: true, last };
  return loaded ? { dot: 'bg-emerald-300', text: loaded.name, missing: false, last } : { dot: 'bg-rose-400', text: 'No model is loaded', missing: true, last };
}
