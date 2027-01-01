import { useEffect, useRef, useState } from 'react';
import { clock, current, onCut, onNews, useCampaign } from '../log/store';
import { CREW, type WarTask, isActive, warTask } from './board';
import { SHOT_COLOURS } from './battle';
import { QUALITY, SQUAD_COLOURS, WarRoomRenderer } from './renderer';
import { type WallBoard, type WallTask, createWall, drawWall, phaseLook } from './wallScreen';
import { WarSound } from './sound';
import { Radio, type Spoken } from './voices';
import { word } from './words';
import { battle, connectBattle, isModelBusy, loadTerrain, stepBattle } from './table';

const css = (c: readonly number[]) => `rgb(${c.map((v) => Math.round(Math.min(1, v) ** 0.6 * 255)).join(' ')})`;
const SQUAD_CSS = Object.fromEntries(CREW.map((a) => [a.id, css(SQUAD_COLOURS[SHOT_COLOURS[a.kind]])]));

/** Frames closer together than this are left out: about 60 to 75 a second, 30 while a local model needs the card */
const FRAME_GAP = { full: 12, saver: 31 };

/**
 * The war room: every task is a fortress on a hologram mountain, every member
 * of the crew a squad of tanks, and the code that gets written is what the
 * squad fires. `volume` 0 is silent.
 */
export function WarRoom({ volume, onSelect }: { volume: number; onSelect: (task: number | null) => void }) {
  const campaign = useCampaign();
  const tasks = campaign.tasks.map(warTask);
  const planning = campaign.status.running || campaign.replaying ? campaign.orders.find((o) => o.state === 'planning') : undefined;

  const host = useRef<HTMLDivElement>(null);
  const tag = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState(-1);
  const [state, setState] = useState<'loading' | 'ready' | string>('loading');

  useEffect(() => connectBattle(), []);

  const [sound] = useState(() => new WarSound());
  /** Who talks on the radio right now */
  const [spoken, setSpoken] = useState<Spoken | null>(null);
  useEffect(() => sound.set(volume), [sound, volume]);
  useEffect(() => {
    battle.onEvent = (e) => sound.play(e.kind, e.slot === battle.focus);
    const radio = new Radio(async (line) => {
      await sound.voice(line.file, () => setSpoken(line));
      setSpoken(null);
    });
    const stops = [
      onNews((news) => radio.hear(news)),
      onCut(() => {
        radio.forget();
        sound.hush();
      }),
    ];
    return () => {
      stops.forEach((stop) => stop());
      battle.onEvent = null;
      sound.close();
    };
  }, [sound]);

  const select = useRef(onSelect);
  select.current = onSelect;

  // ---------- the drawing loop
  useEffect(() => {
    const box = host.current;
    if (!box) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'absolute inset-0 h-full w-full';
    box.prepend(canvas);
    let renderer: WarRoomRenderer | null = null;
    let frame = 0;
    let stopped = false;
    const stop = (reason?: unknown) => {
      stopped = true;
      cancelAnimationFrame(frame);
      renderer?.dispose();
      canvas.remove();
      if (reason) {
        console.error('War room:', reason);
        setState(reason instanceof Error ? reason.message : String(reason));
      }
    };
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const wall = createWall();
    let bright = 0.2;
    let wallAt = -9;
    let wallKey = '';
    let last = performance.now();
    let shown = -2;
    let loading: string | null = null;

    const wallContent = (): WallTask | WallBoard => {
      const task = battle.tasks.get(battle.focus);
      if (!task) return { kind: 'board', tasks: [...battle.tasks.values()] };
      const view = current().tasks.find((t) => String(t.id) === task.id);
      return {
        kind: 'task',
        task,
        script: battle.scripts.get(task.id),
        agent: CREW.find((a) => a.id === task.agentId)?.name ?? '',
        model: view?.model ?? '',
        wrote: view?.wrote ?? '',
        seconds: task.startedAt ? ((task.finishedAt ?? clock()) - task.startedAt) / 1000 : 0,
        note: view && view.tries > 1 ? `Try ${view.tries}` : view?.trouble ? `Ended by: ${view.trouble}` : '',
      };
    };

    const tick = (now: number) => {
      if (stopped) return;
      frame = requestAnimationFrame(tick);
      const mode = isModelBusy() ? 'saver' : 'full';
      if (!renderer || now - last < FRAME_GAP[mode]) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      try {
        const { clientWidth: w, clientHeight: h } = box;
        if (w < 40 || h < 40) return;
        const format = WarRoomRenderer.formatFor(w, h);
        if (loading !== format) {
          loading = format;
          renderer.loadRoom(format).then(() => !stopped && setState('ready'), stop);
        }
        if (!renderer.ready) return;
        if (battle.frame !== renderer.frame) {
          battle.frame = renderer.frame;
          battle.lookAt(battle.focus);
        }
        battle.calm = reduced.matches;
        stepBattle(now);
        renderer.resize(w, h, window.devicePixelRatio || 1, QUALITY[mode]);
        box.dataset.small = String(h < 420);

        // the wall screen: smoothly while code is written, otherwise once a second
        const content = wallContent();
        const rows = renderer.wallHeight;
        const key = word('all') + rows + (content.kind === 'task' ? `${content.task.id}${content.task.phase}${content.script?.fired ?? ''}${Math.floor(content.seconds)}${content.wrote}` : `board${battle.revision}${content.tasks.map((t) => t.phase).join()}`);
        if (key !== wallKey && battle.clock - wallAt > 1 / 15) {
          wallKey = key;
          wallAt = battle.clock;
          bright = drawWall(wall, content, rows);
          renderer.setWall(wall);
        }
        renderer.draw(battle, dt, bright);

        const named = battle.hovered >= 0 ? battle.hovered : battle.focus;
        const at = renderer.label(battle, named);
        const task = battle.tasks.get(named);
        const el = tag.current;
        if (el) {
          el.style.opacity = at && task ? '1' : '0';
          if (at && task) {
            el.style.transform = `translate(${(at[0] * w).toFixed(1)}px, ${(at[1] * h - 8).toFixed(1)}px) translate(-50%, -100%)`;
            const text = task.rated ? `${task.title} · level ${task.level}` : task.title;
            if (el.textContent !== text) el.textContent = text;
          }
        }
        if (battle.focus !== shown) setFocus((shown = battle.focus));
      } catch (e) {
        stop(e);
      }
    };

    // ---------- the mouse: move the land by dragging, zoom with the wheel, click a fortress
    let drag: { x: number; y: number; far: number } | null = null;
    const where = (e: PointerEvent | WheelEvent) => {
      const r = box.getBoundingClientRect();
      return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height] as const;
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, far: 0 };
      canvas.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (drag) {
        const [dx, dy] = [e.clientX - drag.x, e.clientY - drag.y];
        Object.assign(drag, { x: e.clientX, y: e.clientY, far: drag.far + Math.abs(dx) + Math.abs(dy) });
        if (renderer?.ready) battle.panBy(...renderer.drag(battle, dx / box.clientWidth, dy / box.clientHeight));
        return;
      }
      if (!renderer?.ready) return;
      const [x, y] = where(e);
      battle.hovered = renderer.pick(battle, x, y);
      canvas.style.cursor = battle.hovered >= 0 ? 'pointer' : renderer.overTable(x, y) ? 'grab' : '';
    };
    const up = (e: PointerEvent) => {
      const clicked = drag && drag.far < 6;
      drag = null;
      if (!clicked || !renderer?.ready) return;
      const slot = renderer.pick(battle, ...where(e));
      if (slot < 0) return;
      battle.lookAt(slot, true);
      select.current(Number(battle.tasks.get(slot)?.id) || null);
    };
    const cancel = () => (drag = null);
    const leave = () => (battle.hovered = -1);
    const wheel = (e: WheelEvent) => {
      if (!renderer?.ready || !renderer.overTable(...where(e))) return;
      e.preventDefault();
      battle.zoomBy(Math.exp(-e.deltaY * 0.0012));
    };
    const lost = (e: Event) => {
      e.preventDefault();
      if (!stopped) stop('The graphics card stopped this picture.');
    };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', cancel);
    canvas.addEventListener('pointerleave', leave);
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('webglcontextlost', lost);

    Promise.all([loadTerrain(), document.fonts?.load('600 40px "JetBrains Mono"'), document.fonts?.load('700 40px "Orbitron"')])
      .then(([{ land }]) => {
        if (stopped) return;
        renderer = new WarRoomRenderer(canvas);
        renderer.setLand(land);
        if (import.meta.env.DEV) Object.assign(window, { __warRoom: { battle, renderer, wall } });
      })
      .catch(stop);
    frame = requestAnimationFrame(tick);
    return () => stop();
  }, []);

  const lookAt = (slot: number) => battle.lookAt(slot, true);
  const slotOf = (t?: WarTask) => (t ? battle.slots.get(t.id) ?? -1 : -1);
  const count = (test: (t: WarTask) => boolean) => tasks.filter(test).length;

  if (state !== 'loading' && state !== 'ready') {
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center font-mono text-sm text-gray-300">
        <p>The war room can&apos;t be drawn here.</p>
        <p className="text-gray-500">{state}</p>
        <p>The task list still works.</p>
      </div>
    );
  }

  return (
    <div ref={host} className="group relative h-full w-full select-none overflow-hidden bg-[#07090b]" data-state={state}>
      {state === 'loading' && (
        <div className="absolute inset-0 flex items-center justify-center font-mono text-sm text-amber-300/80">Lighting the war room…</div>
      )}
      <div
        ref={tag}
        className="pointer-events-none absolute left-0 top-0 max-w-xs truncate rounded-sm bg-black/70 px-2 py-1 font-mono text-xs text-amber-100 opacity-0"
      />
      <div className="pointer-events-none absolute bottom-3 left-3 w-64 space-y-3 font-mono text-xs text-gray-300">
        <ul className="space-y-1 group-data-[small=true]:hidden" aria-label="Squads">
          {CREW.map((agent) => {
            const task = tasks.find((t) => t.agentId === agent.id && isActive(t));
            const slot = slotOf(task);
            const plans = agent.kind === 'cto' ? planning : undefined;
            return (
              <li key={agent.id}>
                <button
                  type="button"
                  disabled={slot < 0}
                  onClick={() => lookAt(slot)}
                  className="glass pointer-events-auto flex w-full items-baseline gap-2 px-2 py-1 text-left enabled:cursor-pointer enabled:hover:bg-black"
                >
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: SQUAD_CSS[agent.id] }} />
                  <span className="shrink-0 text-gray-100">{agent.name}</span>
                  {spoken?.who === agent.kind ? (
                    <span className="truncate text-gray-100">“{spoken.words}”</span>
                  ) : (
                  <span className="truncate" style={{ color: task ? phaseLook[task.phase].colour : plans ? phaseLook.fighting.colour : '#7d8b94' }}>
                    {task ? task.title : plans ? `plans: ${plans.title}` : word('base')}
                  </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
        <p className="glass flex w-fit flex-wrap gap-x-3 px-2 py-1">
          <span style={{ color: phaseLook.taken.colour }}>{count((t) => t.phase === 'taken')} {word('taken').toLowerCase()}</span>
          <span style={{ color: phaseLook.lost.colour }}>{campaign.tasks.filter((t) => t.state === 'failed').length} {word('lost').toLowerCase()}</span>
          <span style={{ color: phaseLook.waiting.colour }}>{count((t) => t.phase === 'waiting' || t.phase === 'paused')} waiting</span>
          {count((t) => t.phase === 'help') > 0 && <span style={{ color: phaseLook.help.colour }}>{count((t) => t.phase === 'help')} {count((t) => t.phase === 'help') === 1 ? 'needs' : 'need'} you</span>}
        </p>
        {focus >= 0 && (
          <button
            type="button"
            onClick={() => lookAt(-1)}
            className="glass pointer-events-auto cursor-pointer px-2 py-1 text-amber-200 hover:bg-black"
          >
            {word('overview')}
          </button>
        )}
      </div>
    </div>
  );
}

