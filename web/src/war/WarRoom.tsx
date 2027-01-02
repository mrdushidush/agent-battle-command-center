import { useEffect, useRef, useState } from 'react';
import { waitsForAnswer } from '../log/moment';
import { clock, current, isModelWriting, onCut, onNews, present } from '../log/store';
import { CREW } from './board';
import { SHOT_COLOURS } from './battle';
import { Pace } from './pace';
import { SQUAD_COLOURS, WarRoomRenderer, quality } from './renderer';
import { type WallBoard, type WallTask, createWall, drawWall } from './wallScreen';
import { warSound } from './sound';
import { Radio, type Spoken } from './voices';
import { word } from './words';
import { Retreat, Sharing, gap } from './share';
import { battle, connectBattle, missionNow, onStage, stepBattle } from './table';

const css = (c: readonly number[]) => `rgb(${c.map((v) => Math.round(Math.min(1, v) ** 0.6 * 255)).join(' ')})`;
export const SQUAD_CSS = Object.fromEntries(CREW.map((a) => [a.id, css(SQUAD_COLOURS[SHOT_COLOURS[a.kind]])]));

/** What one turn of the whole land is in widths of the panel, and a quarter in heights */
const TURN = 2 * Math.PI * 0.7;
const TILT = Math.PI * 0.55;

/**
 * The war room: an order is a mission against one fortress, every task of it a
 * target there, and every member of the crew a squad of its own machines. They fire while code gets
 * written, faster when more of it comes. `quiet`: something else is on top,
 * `loaded`: a local model is on the card, null when nobody can tell, undefined before the first answer, `onGrab`: somebody
 * takes the land into the hand.
 */
export function WarRoom({ quiet, loaded, onSelect, onGrab }: { quiet: boolean; loaded: boolean | null | undefined; onGrab: () => void; onSelect: (task: number | null) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const tag = useRef<HTMLDivElement>(null);
  /** Whether the camera is on a part of the land, and whether it has left the room */
  const [away, setAway] = useState<false | 'near' | 'field'>(false);
  /** Another program needs the card, and nobody is at this page */
  const [resting, setResting] = useState(false);
  const [state, setState] = useState<'loading' | 'ready' | string>('loading');

  useEffect(() => connectBattle(), []);

  /** Who talks on the radio right now */
  const [spoken, setSpoken] = useState<Spoken | null>(null);
  useEffect(() => {
    battle.onEvent = (e) => warSound.play(e, battle.ear(e));
    const radio = new Radio(async (line) => {
      await warSound.voice(line.file, () => setSpoken(line));
      setSpoken(null);
    });
    const stops = [
      onNews((news) => radio.hear(news)),
      onCut(() => {
        radio.forget();
        warSound.hush();
      }),
    ];
    // behind another window no picture is drawn and nobody fights, so the music rests as well
    const hide = () => document.hidden && warSound.rest();
    document.addEventListener('visibilitychange', hide);
    const band = setInterval(() => document.hidden || warSound.band(battle.fights), 400);
    return () => {
      stops.forEach((stop) => stop());
      clearInterval(band);
      document.removeEventListener('visibilitychange', hide);
      battle.onEvent = null;
      warSound.close();
    };
  }, []);

  const select = useRef(onSelect);
  select.current = onSelect;
  const grab = useRef(onGrab);
  grab.current = onGrab;
  const model = useRef(loaded);
  model.current = loaded;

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
    let unstage = () => {};
    // behind another window nothing is drawn, and that is no slow picture
    const woken = () => void (last = performance.now());
    document.addEventListener('visibilitychange', woken);
    const stop = (reason?: unknown) => {
      stopped = true;
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', woken);
      unstage();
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
    let wasAway: false | 'near' | 'field' = false;
    let loading: string | null = null;

    const wallContent = (): WallTask | WallBoard => {
      const task = battle.tasks.get(battle.focus);
      if (!task) {
        const open = waitsForAnswer(current().orders);
        const only = battle.tasks.size === 1 ? [...battle.tasks.values()][0].title : undefined;
        return { kind: 'board', title: missionNow()?.title ?? only, tasks: [...battle.tasks.values()], order: battle.planning ? 'plans' : open && (open.state === 'asks' ? 'asks' : 'plan') };
      }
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

    const pace = new Pace();
    const sharing = new Sharing();
    let looked = performance.now();
    let wasTight: boolean | null = null;
    /** When a hand was on the land last */
    let touched = -Infinity;
    const retreat = new Retreat();
    const tick = (now: number) => {
      if (stopped) return;
      frame = requestAnimationFrame(tick);
      const share = sharing.step(Math.max(0, now - looked) / 1000, { loaded: model.current, loading: present().status.loading !== null, writing: isModelWriting() });
      looked = now;
      const fights = [...battle.squads.values()].some((q) => q.slot >= 0);
      if (!renderer || now - last < gap(share, (now - touched) / 1000, fights)) return;
      if (share.tight !== wasTight) pace.reset();
      wasTight = share.tight;
      const before = retreat.back;
      const since = (now - last) / 1000;
      // a smaller picture first, and only when that does not help either, none
      if (retreat.step(since, !pace.spent || document.hasFocus())) {
        if (!before) setResting(true);
        last = now;
        return;
      }
      if (before) setResting(false);
      const dt = Math.min(0.1, since);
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
        pace.step(since, renderer.canvas.width * renderer.canvas.height);
        renderer.resize(w, h, window.devicePixelRatio || 1, quality(share, pace.pixels), battle.camera.out > 0);
        box.dataset.small = String(h < 420);

        // the wall screen: smoothly while code is written, otherwise once a second
        const content = wallContent();
        const rows = renderer.wallHeight;
        const key = word('all') + rows + (content.kind === 'task' ? `${content.task.id}${content.task.phase}${content.script?.fired ?? ''}${Math.floor(content.seconds)}${content.wrote}` : `board${battle.revision}${content.order ?? ''}${content.tasks.map((t) => t.phase).join()}`);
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
        const isAway = battle.outside ? 'field' : battle.away && 'near';
        if (isAway !== wasAway) setAway((wasAway = isAway));
      } catch (e) {
        stop(e);
      }
    };

    // ---------- the mouse: move the land by dragging, turn and tilt it with the right button, zoom with the wheel, click a target
    let drag: { x: number; y: number; far: number; turns: boolean } | null = null;
    const where = (e: PointerEvent | WheelEvent) => {
      const r = box.getBoundingClientRect();
      return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height] as const;
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0 && e.button !== 2) return;
      touched = performance.now();
      drag = { x: e.clientX, y: e.clientY, far: 0, turns: e.button === 2 };
      canvas.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (drag) {
        const [dx, dy] = [e.clientX - drag.x, e.clientY - drag.y];
        Object.assign(drag, { x: e.clientX, y: e.clientY, far: drag.far + Math.abs(dx) + Math.abs(dy) });
        touched = performance.now();
        if (drag.far >= 6) grab.current();
        if (!renderer?.ready) return;
        const [u, v] = [dx / box.clientWidth, dy / box.clientHeight];
        if (!drag.turns) battle.panBy(...renderer.drag(battle, u, v));
        else if (drag.far >= 6) battle.turnBy(u * TURN, v * TILT);
        return;
      }
      if (!renderer?.ready) return;
      const [x, y] = where(e);
      battle.hovered = renderer.pick(battle, x, y);
      canvas.style.cursor = battle.hovered >= 0 ? 'pointer' : renderer.overTable(x, y) ? 'grab' : '';
    };
    const up = (e: PointerEvent) => {
      const clicked = drag && drag.far < 6 && !drag.turns;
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
      touched = performance.now();
      grab.current();
      battle.zoomBy(Math.exp(-e.deltaY * 0.0012));
    };
    // the right button turns the land, so the browser's menu stays away
    const menu = (e: Event) => e.preventDefault();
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
    canvas.addEventListener('contextmenu', menu);
    canvas.addEventListener('webglcontextlost', lost);

    Promise.all([document.fonts?.load('600 40px "JetBrains Mono"'), document.fonts?.load('700 40px "Orbitron"')])
      .then(() => {
        if (stopped) return;
        const one = (renderer = new WarRoomRenderer(canvas));
        unstage = onStage((stage) => one.setStage(stage));
        one.loadModels().catch(stop);
        if (import.meta.env.DEV) Object.assign(window, { __warRoom: { battle, renderer, wall, sharing } });
      })
      .catch(stop);
    frame = requestAnimationFrame(tick);
    return () => stop();
  }, []);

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
      {spoken && (
        <p className="pointer-events-none absolute inset-x-0 top-14 mx-auto w-fit max-w-[60%] truncate rounded-sm bg-black/60 px-3 py-1 font-mono text-sm text-gray-100">
          <span style={{ color: SQUAD_CSS[spoken.who] }}>{CREW.find((a) => a.kind === spoken.who)?.name}</span> “{spoken.words}”
        </p>
      )}
      {resting && (
        <p role="status" className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/50 font-mono text-base text-amber-100">
          The graphics card has too much to do. Click here to go on.
        </p>
      )}
      {away && !quiet && (
        <button
          type="button"
          onClick={() => {
            battle.toTable();
            onSelect(null);
          }}
          className="glass absolute right-4 top-14 cursor-pointer px-3 py-1.5 font-mono text-sm text-amber-200 hover:bg-black"
        >
          {word(away === 'field' ? 'table' : 'overview')}
        </button>
      )}
    </div>
  );
}

