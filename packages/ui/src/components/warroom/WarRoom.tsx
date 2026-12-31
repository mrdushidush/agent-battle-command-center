import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useUIStore } from '../../store/uiState';
import { type WarTask, isActive, selectTasks } from './board';
import { QUALITY, SQUAD_COLOURS, WarRoomRenderer } from './renderer';
import { type WallBoard, type WallTask, createWall, drawWall, phaseLook } from './wallScreen';
import { WarSound } from './sound';
import { battle, connectBattle, isLocalModelBusy, loadTerrain, models, stepBattle, warAgents } from './warState';

const css = (c: readonly number[]) => `rgb(${c.map((v) => Math.round(Math.min(1, v) ** 0.6 * 255)).join(' ')})`;
const SQUAD_CSS = { coder: css(SQUAD_COLOURS[0]), qa: css(SQUAD_COLOURS[1]), cto: css(SQUAD_COLOURS[2]) };

/** Frames closer together than this are left out: about 60 to 75 a second, 30 while a local model needs the card */
const FRAME_GAP = { full: 12, saver: 31 };

interface WarRoomProps {
  /** False while another view is in front: nothing is drawn then */
  visible: boolean;
}

/**
 * The war room: every task is a fortress on a hologram mountain, every agent a
 * squad of tanks, and the code an agent writes is what the squad fires.
 */
export default function WarRoom({ visible }: WarRoomProps) {
  const rawTasks = useUIStore((s) => s.tasks);
  const rawAgents = useUIStore((s) => s.agents);
  const validation = useUIStore((s) => s.validationStatus);
  const selectTask = useUIStore((s) => s.selectTask);

  const tasks = useMemo(() => selectTasks(rawTasks, validation), [rawTasks, validation]);
  const agents = useMemo(() => warAgents(rawAgents), [rawAgents]);
  const saver = useUIStore(isLocalModelBusy);

  const host = useRef<HTMLDivElement>(null);
  const tag = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState(-1);
  const [state, setState] = useState<'loading' | 'ready' | string>('loading');

  useEffect(() => connectBattle(), []);

  const audio = useUIStore((s) => s.audioSettings);
  const [sound] = useState(() => new WarSound());
  useEffect(() => sound.set(visible && !audio.muted ? audio.volume : 0), [sound, visible, audio.muted, audio.volume]);
  useEffect(() => {
    battle.onEvent = (e) => sound.play(e.kind, e.slot === battle.focus);
    return () => {
      battle.onEvent = null;
      sound.close();
    };
  }, [sound]);

  // what the drawing loop needs, without starting the loop again
  const live = useRef({ visible, saver, agents, validation });
  live.current = { visible, saver, agents, validation };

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
      const v = live.current.validation[task.id];
      return {
        kind: 'task',
        task,
        script: battle.scripts.get(task.id),
        agent: live.current.agents.find((a) => a.id === task.agentId)?.name ?? '',
        model: models.get(task.id) ?? '',
        seconds: task.startedAt ? ((task.finishedAt ?? Date.now()) - task.startedAt) / 1000 : 0,
        note: v?.status === 'retrying' ? `Second try${v.retryTier ? `: ${v.retryTier}` : ''}` : '',
      };
    };

    const tick = (now: number) => {
      if (stopped) return;
      frame = requestAnimationFrame(tick);
      const mode = live.current.saver ? 'saver' : 'full';
      if (!renderer || !live.current.visible || now - last < FRAME_GAP[mode]) return;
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
        battle.calm = reduced.matches;
        stepBattle(now);
        renderer.resize(w, h, window.devicePixelRatio || 1, QUALITY[mode]);
        box.dataset.small = String(h < 420);

        // the wall screen: smoothly while code is written, otherwise once a second
        const content = wallContent();
        const rows = renderer.wallHeight;
        const key = rows + (content.kind === 'task' ? `${content.task.id}${content.task.phase}${content.script?.fired ?? ''}${Math.floor(content.seconds)}` : `board${battle.revision}${content.tasks.map((t) => t.phase).join()}`);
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
            const text = `${task.title} · level ${task.level}`;
            if (el.textContent !== text) el.textContent = text;
          }
        }
        if (battle.focus !== shown) setFocus((shown = battle.focus));
      } catch (e) {
        stop(e);
      }
    };

    // ---------- the mouse: turn by dragging, zoom with the wheel, click a fortress
    let drag: { x: number; far: number } | null = null;
    const where = (e: PointerEvent | WheelEvent) => {
      const r = box.getBoundingClientRect();
      return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height] as const;
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      drag = { x: e.clientX, far: 0 };
      canvas.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (drag) {
        const d = e.clientX - drag.x;
        drag.x = e.clientX;
        drag.far += Math.abs(d);
        battle.turnBy((d / box.clientWidth) * 5.2);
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
      selectTask(battle.tasks.get(slot)?.id ?? null);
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
        if (import.meta.env.DEV) Object.assign(window, { __warRoom: { battle, renderer, wall, store: useUIStore } });
      })
      .catch(stop);
    frame = requestAnimationFrame(tick);
    return () => stop();
  }, [selectTask]);

  const lookAt = useCallback((slot: number) => battle.lookAt(slot, true), []);
  const slotOf = (t?: WarTask) => (t ? battle.slots.get(t.id) ?? -1 : -1);
  const count = (test: (t: WarTask) => boolean) => tasks.filter(test).length;

  if (state !== 'loading' && state !== 'ready') {
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center font-mono text-sm text-gray-300">
        <p>The war room can&apos;t be drawn here.</p>
        <p className="text-gray-500">{state}</p>
        <p>Cards and Iso in the top bar show the same tasks.</p>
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
      <div className="pointer-events-none absolute bottom-3 left-3 w-60 space-y-3 font-mono text-xs text-gray-300">
        <ul className="space-y-1 group-data-[small=true]:hidden" aria-label="Squads">
          {agents.map((agent) => {
            const task = tasks.find((t) => t.agentId === agent.id && isActive(t));
            const slot = slotOf(task);
            return (
              <li key={agent.id}>
                <button
                  type="button"
                  disabled={slot < 0}
                  onClick={() => lookAt(slot)}
                  className="pointer-events-auto flex w-full items-baseline gap-2 rounded-sm bg-black/45 px-2 py-1 text-left enabled:hover:bg-black/70"
                >
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: SQUAD_CSS[agent.kind] }} />
                  <span className="shrink-0 text-gray-100">{agent.name}</span>
                  <span className="truncate" style={{ color: task ? phaseLook[task.phase].colour : '#7d8b94' }}>
                    {task ? task.title : 'at the base'}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <p className="flex w-fit flex-wrap gap-x-3 rounded-sm bg-black/45 px-2 py-1">
          <span style={{ color: phaseLook.taken.colour }}>{count((t) => t.phase === 'taken')} taken</span>
          <span style={{ color: phaseLook.lost.colour }}>{count((t) => t.phase === 'lost')} lost</span>
          <span style={{ color: phaseLook.waiting.colour }}>{count((t) => t.phase === 'waiting')} waiting</span>
        </p>
        {focus >= 0 && (
          <button
            type="button"
            onClick={() => lookAt(-1)}
            className="pointer-events-auto rounded-sm border border-amber-300/40 bg-black/45 px-2 py-1 text-amber-200 hover:bg-black/70"
          >
            Whole mountain
          </button>
        )}
      </div>
    </div>
  );
}

