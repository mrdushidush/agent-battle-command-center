import { useEffect, useRef } from 'react';
import type { Contours } from './contours';
import { roadLine } from './contours';
import { type Phase, isActive } from './board';
import { DEPTH, spots } from './land';
import { isModelWriting } from '../log/store';
import { battle, connectBattle, loadTerrain, stepBattle } from './table';
import { phaseLook } from './wallScreen';

const WIDTH = 264;
const HEIGHT = 148;
/** Half the width of the land, in points */
const HALF = 124;
const SQUADS = { scout: '#b6ff5a', coder: '#4fdcff', qa: '#f4f8ff', cto: '#b48cff' };
const colourOf = (phase: Phase) => (phase === 'waiting' ? '#ffb454' : phaseLook[phase].colour);

/**
 * The land from above, small: every fortress in the colour of its state, the
 * squads, and the part the war room shows. A click on a fortress brings the
 * camera there, a click beside one shows all of the land.
 */
export function Minimap({ onSelect }: { onSelect: (task: number | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const select = useRef(onSelect);
  select.current = onSelect;

  useEffect(() => connectBattle(), []);
  useEffect(() => {
    const canvas = ref.current;
    const c = canvas?.getContext('2d');
    if (!canvas || !c) return;
    const scale = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = WIDTH * scale;
    canvas.height = HEIGHT * scale;
    const at = (x: number, y: number) => [WIDTH / 2 + x * HALF, HEIGHT / 2 - y * HALF] as const;
    let land: HTMLCanvasElement | null = null;
    let frame = 0;
    let last = 0;
    let gone = false;
    void loadTerrain().then(({ contours }) => (land = drawLand(contours, scale)));

    const draw = () => {
      c.setTransform(scale, 0, 0, scale, 0, 0);
      c.clearRect(0, 0, WIDTH, HEIGHT);
      c.lineWidth = 1;
      c.strokeStyle = 'rgb(255 180 84 / .45)';
      c.beginPath();
      c.ellipse(WIDTH / 2, HEIGHT / 2, HALF, HALF * DEPTH, 0, 0, Math.PI * 2);
      c.stroke();
      if (land) c.drawImage(land, 0, 0, WIDTH, HEIGHT);

      // what the war room shows
      const seen = battle.frame.overview / battle.camera.zoom;
      if (seen < 0.97) {
        const [x, y] = at(battle.camera.x, battle.camera.y);
        c.strokeStyle = 'rgb(255 241 214 / .75)';
        c.fillStyle = 'rgb(255 217 168 / .07)';
        c.beginPath();
        c.ellipse(x, y, HALF * seen, HALF * DEPTH * seen, 0, 0, Math.PI * 2);
        c.fill();
        c.stroke();
      }

      for (const [slot, task] of battle.tasks) {
        const [x, y] = at(spots[slot].x, spots[slot].y);
        const r = 2.4 + task.level * 0.28;
        c.fillStyle = colourOf(task.phase);
        c.beginPath();
        c.rect(x - r, y - r, 2 * r, 2 * r);
        c.fill();
        if (isActive(task)) {
          const pulse = battle.calm ? 0.4 : (battle.clock * 0.8) % 1;
          c.globalAlpha = 1 - pulse;
          c.strokeStyle = c.fillStyle;
          c.beginPath();
          c.arc(x, y, r * (1.5 + pulse * 2), 0, Math.PI * 2);
          c.stroke();
          c.globalAlpha = 1;
        }
        if (slot === battle.focus || slot === battle.hovered) {
          c.strokeStyle = '#fff1d6';
          c.strokeRect(x - r - 2.5, y - r - 2.5, 2 * r + 5, 2 * r + 5);
        }
      }
      for (const squad of battle.squads.values()) {
        const [x, y] = at(squad.tanks[0].x, squad.tanks[0].y);
        c.save();
        c.translate(x, y);
        c.rotate(-squad.tanks[0].heading);
        c.fillStyle = SQUADS[squad.kind];
        c.strokeStyle = '#07090b';
        c.beginPath();
        c.moveTo(5.5, 0);
        c.lineTo(-4, -4);
        c.lineTo(-2, 0);
        c.lineTo(-4, 4);
        c.closePath();
        c.stroke();
        c.fill();
        c.restore();
      }
    };
    const tick = (now: number) => {
      if (gone) return;
      frame = requestAnimationFrame(tick);
      if (now - last < (isModelWriting() ? 66 : 31)) return;
      last = now;
      stepBattle(now);
      draw();
    };
    frame = requestAnimationFrame(tick);

    const find = (e: MouseEvent) => {
      const box = canvas.getBoundingClientRect();
      const x = (e.clientX - box.left - WIDTH / 2) / HALF;
      const y = (HEIGHT / 2 - (e.clientY - box.top)) / HALF;
      let best = -1;
      let near = 0.12;
      for (const slot of battle.tasks.keys()) {
        const far = Math.hypot(spots[slot].x - x, spots[slot].y - y);
        if (far < near) [near, best] = [far, slot];
      }
      return best;
    };
    const move = (e: MouseEvent) => (battle.hovered = find(e));
    const leave = () => (battle.hovered = -1);
    const click = (e: MouseEvent) => {
      const slot = find(e);
      battle.lookAt(slot, true);
      select.current(Number(battle.tasks.get(slot)?.id) || null);
    };
    canvas.addEventListener('mousemove', move);
    canvas.addEventListener('mouseleave', leave);
    canvas.addEventListener('click', click);
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      canvas.removeEventListener('mousemove', move);
      canvas.removeEventListener('mouseleave', leave);
      canvas.removeEventListener('click', click);
    };
  }, []);

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="Minimap of all fortresses. The task list has the same tasks as text."
      className="glass block cursor-pointer"
      style={{ width: WIDTH, height: HEIGHT }}
    />
  );
}

function drawLand({ minor, major }: Contours, scale: number): HTMLCanvasElement {
  const out = Object.assign(document.createElement('canvas'), { width: WIDTH * scale, height: HEIGHT * scale });
  const c = out.getContext('2d')!;
  const k = HALF;
  c.scale(scale, scale);
  c.translate(WIDTH / 2, HEIGHT / 2);
  c.ellipse(0, 0, HALF, HALF * DEPTH, 0, 0, Math.PI * 2);
  c.clip();
  c.strokeStyle = '#ffb454';
  const lines = (list: Float32Array, alpha: number) => {
    c.globalAlpha = alpha;
    c.lineWidth = 0.5;
    c.beginPath();
    for (let i = 0; i < list.length; i += 4) {
      c.moveTo(list[i] * k, -list[i + 1] * k);
      c.lineTo(list[i + 2] * k, -list[i + 3] * k);
    }
    c.stroke();
  };
  lines(minor, 0.1);
  lines(major, 0.28);
  c.globalAlpha = 0.6;
  c.lineWidth = 1.3;
  c.beginPath();
  const road = roadLine();
  for (let i = 0; i < road.length; i += 2) c.lineTo(road[i] * k, -road[i + 1] * k);
  c.stroke();
  return out;
}
