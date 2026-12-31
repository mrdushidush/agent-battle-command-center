import { useEffect, useRef, useState } from 'react';
import { useUIStore } from '../../store/uiState';
import { type Phase, isActive } from './board';
import type { Contours } from './contours';
import { roadLine } from './contours';
import { fortSize, spots } from './mountain';
import { battle, connectBattle, isLocalModelBusy, loadTerrain, stepBattle } from './warState';
import { phaseLook } from './wallScreen';

const SQUAD = { coder: '#4fdcff', qa: '#f4f8ff', cto: '#b48cff' };
const TINT: Partial<Record<Phase, string>> = { taken: '#2fe6a0', lost: '#ff3f82' };
/** The table's rim is this far from the middle, as a part of half the panel */
const EDGE = 0.86;

type Layer = HTMLCanvasElement;
const layer = (size: number): Layer => Object.assign(document.createElement('canvas'), { width: size, height: size });
const pen = (c: Layer) => c.getContext('2d')!;

/** The land in one colour: contour lines and the road */
function drawLand(size: number, contours: Contours, colour: string): Layer {
  const out = layer(size);
  const c = pen(out);
  const k = (size / 2) * EDGE;
  c.translate(size / 2, size / 2);
  c.strokeStyle = colour;
  c.lineCap = 'round';
  const lines = (list: Float32Array, width: number, alpha: number) => {
    c.globalAlpha = alpha;
    c.lineWidth = width;
    c.beginPath();
    for (let i = 0; i < list.length; i += 4) {
      c.moveTo(list[i] * k, -list[i + 1] * k);
      c.lineTo(list[i + 2] * k, -list[i + 3] * k);
    }
    c.stroke();
  };
  lines(contours.minor, size / 900, 0.22);
  lines(contours.major, size / 620, 0.5);
  const road = roadLine();
  const trace = (width: number, alpha: number, style: string) => {
    c.globalAlpha = alpha;
    c.lineWidth = width;
    c.strokeStyle = style;
    c.beginPath();
    for (let i = 0; i < road.length; i += 2) c.lineTo(road[i] * k, -road[i + 1] * k);
    c.stroke();
  };
  trace(size / 70, 1, '#0b0a08');
  c.setLineDash([size / 120, size / 160]);
  trace(size / 320, 0.75, colour);
  return out;
}

/**
 * The mountain from above. The same fortresses and squads as in the war room;
 * a click turns the war room's camera there.
 */
export function TacticalMap() {
  const host = useRef<HTMLDivElement>(null);
  const [name, setName] = useState('');
  const selectTask = useUIStore((s) => s.selectTask);

  useEffect(() => connectBattle(), []);

  useEffect(() => {
    const box = host.current;
    if (!box) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'absolute inset-0 m-auto';
    box.prepend(canvas);
    const c = pen(canvas);
    let frame = 0;
    let stopped = false;
    let last = 0;
    let size = 0;
    let contours: Contours | null = null;
    let lands: Record<'amber' | 'taken' | 'lost', Layer> | null = null;
    let ground: Layer | null = null;
    let groundKey = '';
    let named = '';
    void loadTerrain().then((t) => (contours = t.contours));

    const at = (x: number, y: number) => [size / 2 + (x * size * EDGE) / 2, size / 2 - (y * size * EDGE) / 2] as const;

    /** The land with the colours of what has been taken and lost; drawn again only when that changes */
    const drawGround = () => {
      if (!lands) return;
      ground = layer(size);
      const g = pen(ground);
      g.drawImage(lands.amber, 0, 0);
      for (const phase of ['taken', 'lost'] as const) {
        const mask = layer(size);
        const m = pen(mask);
        for (const [slot, task] of battle.tasks) {
          if (task.phase !== phase) continue;
          const [x, y] = at(spots[slot].x, spots[slot].y);
          const r = size * 0.075;
          const glow = m.createRadialGradient(x, y, r * 0.35, x, y, r);
          glow.addColorStop(0, '#000');
          glow.addColorStop(1, 'transparent');
          m.fillStyle = glow;
          m.fillRect(x - r, y - r, 2 * r, 2 * r);
        }
        g.globalCompositeOperation = 'destination-out';
        g.drawImage(mask, 0, 0);
        m.globalCompositeOperation = 'source-in';
        m.drawImage(lands[phase], 0, 0);
        g.globalCompositeOperation = 'source-over';
        g.drawImage(mask, 0, 0);
      }
    };

    const draw = () => {
      const { clock, camera } = battle;
      const mid = size / 2;
      const rim = mid * EDGE * 1.06;
      c.fillStyle = '#07090b';
      c.fillRect(0, 0, size, size);
      // the table: rings, and a radar beam that runs with the one in the war room
      c.lineWidth = size / 900;
      c.strokeStyle = 'rgb(255 180 84 / .12)';
      for (let r = 0.25; r <= 1; r += 0.25) {
        c.beginPath();
        c.arc(mid, mid, rim * r, 0, Math.PI * 2);
        c.stroke();
      }
      if (!battle.calm) {
        const beam = c.createConicGradient(-(clock * 0.55), mid, mid);
        beam.addColorStop(0, 'rgb(255 180 84 / .16)');
        beam.addColorStop(0.12, 'rgb(255 180 84 / 0)');
        beam.addColorStop(1, 'rgb(255 180 84 / 0)');
        c.fillStyle = beam;
        c.beginPath();
        c.arc(mid, mid, rim, 0, Math.PI * 2);
        c.fill();
      }
      c.strokeStyle = 'rgb(255 180 84 / .6)';
      c.lineWidth = size / 420;
      c.beginPath();
      c.arc(mid, mid, rim, 0, Math.PI * 2);
      c.stroke();
      if (ground) c.drawImage(ground, 0, 0);

      // from where the war room looks at the mountain
      const look = -Math.PI / 2 - camera.turn;
      const [ex, ey] = [mid + Math.cos(look) * rim, mid - Math.sin(look) * rim];
      c.save();
      c.translate(ex, ey);
      c.rotate(-look);
      c.fillStyle = '#ffd9a8';
      c.beginPath();
      c.moveTo(-size / 60, 0);
      c.lineTo(size / 90, -size / 70);
      c.lineTo(size / 90, size / 70);
      c.fill();
      c.restore();

      const large = size > 260;
      for (const [slot, task] of battle.tasks) {
        const spot = spots[slot];
        const [x, y] = at(spot.x, spot.y);
        const r = fortSize(task.level, slot) * size * EDGE * (large ? 0.36 : 0.5);
        const place = battle.places[slot];
        const colour = TINT[task.phase] ?? '#ffb454';
        const sides = Math.min(10, 3 + task.level);
        c.beginPath();
        for (let i = 0; i < sides; i++) {
          const a = (i / sides) * Math.PI * 2 + spot.angle;
          c.lineTo(x + Math.cos(a) * r, y - Math.sin(a) * r);
        }
        c.closePath();
        c.fillStyle = '#0b0a08';
        c.fill();
        c.globalAlpha = 0.2 + 0.8 * Math.min(1, place.hit);
        c.fillStyle = place.hit > 0.3 ? '#fff1d6' : colour;
        c.fill();
        c.globalAlpha = 1;
        c.strokeStyle = colour;
        c.lineWidth = size / 420;
        c.stroke();
        if (isActive(task)) {
          const pulse = battle.calm ? 0.5 : (clock * 0.8) % 1;
          c.strokeStyle = phaseLook[task.phase].colour;
          c.globalAlpha = 1 - pulse;
          c.beginPath();
          c.arc(x, y, r * (1.2 + pulse * 1.3), 0, Math.PI * 2);
          c.stroke();
          c.globalAlpha = 1;
        }
        if (slot === battle.focus || slot === battle.hovered) {
          c.strokeStyle = '#fff1d6';
          c.lineWidth = size / 330;
          c.beginPath();
          c.arc(x, y, r * 1.55, 0, Math.PI * 2);
          c.stroke();
        }
        if (large) {
          c.fillStyle = '#fff1d6';
          c.font = `600 ${Math.round(size / 56)}px "JetBrains Mono", monospace`;
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          c.fillText(String(task.level), x, y + size / 900);
        }
      }

      for (const squad of battle.squads.values()) {
        const lead = squad.tanks[0];
        const colour = SQUAD[squad.kind];
        const [x, y] = at((squad.tanks[0].x + squad.tanks[1].x) / 2, (squad.tanks[0].y + squad.tanks[1].y) / 2);
        const shield = battle.shields.get(squad.slot);
        if (shield?.hits.length) {
          const [tx, ty] = at(spots[squad.slot].x, spots[squad.slot].y);
          c.strokeStyle = colour;
          c.globalAlpha = 0.65;
          c.lineWidth = size / 500;
          c.setLineDash([size / 160, size / 110]);
          c.lineDashOffset = -clock * size * 0.12;
          c.beginPath();
          c.moveTo(x, y);
          c.lineTo(tx, ty);
          c.stroke();
          c.setLineDash([]);
          c.globalAlpha = 1;
        }
        c.save();
        c.translate(x, y);
        c.rotate(-lead.heading);
        const s = size / (large ? 62 : 26);
        c.beginPath();
        c.moveTo(s, 0);
        c.lineTo(-s * 0.7, -s * 0.72);
        c.lineTo(-s * 0.35, 0);
        c.lineTo(-s * 0.7, s * 0.72);
        c.closePath();
        c.strokeStyle = '#07090b';
        c.lineWidth = size / 220;
        c.stroke();
        c.fillStyle = colour;
        c.fill();
        c.restore();
      }
    };

    const tick = (now: number) => {
      if (stopped) return;
      frame = requestAnimationFrame(tick);
      if (now - last < (isLocalModelBusy(useUIStore.getState()) ? 66 : 31)) return;
      last = now;
      const css = Math.min(box.clientWidth, box.clientHeight);
      if (css < 20) return;
      stepBattle(now);
      const pixels = Math.round(css * Math.min(2, window.devicePixelRatio || 1));
      if (pixels !== size) {
        size = canvas.width = canvas.height = pixels;
        canvas.style.width = canvas.style.height = `${css}px`;
        lands = null;
      }
      if (contours && !lands) {
        lands = { amber: drawLand(size, contours, '#ffb454'), taken: drawLand(size, contours, '#2fe6a0'), lost: drawLand(size, contours, '#ff3f82') };
        groundKey = '';
      }
      const key = [...battle.tasks].map(([slot, t]) => (TINT[t.phase] ? slot + t.phase : '')).join();
      if (lands && (key !== groundKey || !ground)) {
        groundKey = key;
        drawGround();
      }
      draw();
      const task = battle.tasks.get(battle.hovered >= 0 ? battle.hovered : battle.focus);
      const text = task ? `${task.title}, level ${task.level}: ${phaseLook[task.phase].word.toLowerCase()}` : '';
      if (text !== named) setName((named = text));
    };
    frame = requestAnimationFrame(tick);

    const find = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width - 0.5) * (2 / EDGE);
      const y = (0.5 - (e.clientY - r.top) / r.height) * (2 / EDGE);
      let best = -1;
      let near = 0.085;
      for (const slot of battle.tasks.keys()) {
        const d = Math.hypot(spots[slot].x - x, spots[slot].y - y);
        if (d < near) {
          near = d;
          best = slot;
        }
      }
      return best;
    };
    const move = (e: MouseEvent) => {
      battle.hovered = find(e);
      canvas.style.cursor = battle.hovered >= 0 ? 'pointer' : '';
    };
    const leave = () => (battle.hovered = -1);
    const click = (e: MouseEvent) => {
      const slot = find(e);
      battle.lookAt(slot, true);
      if (slot >= 0) selectTask(battle.tasks.get(slot)?.id ?? null);
    };
    canvas.addEventListener('mousemove', move);
    canvas.addEventListener('mouseleave', leave);
    canvas.addEventListener('click', click);
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      canvas.remove();
    };
  }, [selectTask]);

  return (
    <div ref={host} role="img" aria-label="Map of all tasks" className="relative h-full w-full overflow-hidden bg-[#07090b]">
      {/* always there: React would empty the panel, canvas and all, when a text turns into an element */}
      <p className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-black/60 px-3 py-1.5 font-mono text-xs text-amber-100 empty:hidden">
        {name}
      </p>
    </div>
  );
}
