import { useEffect, useRef } from 'react';
import { isModelWriting } from '../log/store';
import { type Phase, isActive } from './board';
import { MAP_EDGE } from './contours';
import { DEPTH } from './land';
import { type Stage, battle, connectBattle, onStage, stepBattle } from './table';
import { UNIT } from './theatre';
import { phaseLook } from './wallScreen';

const SIDE = 196;
/** What 1 in the land's measure is here, in points */
const HALF = SIDE / 2 / MAP_EDGE;
const SQUADS = { scout: '#b6ff5a', coder: '#4fdcff', qa: '#f4f8ff', cto: '#b48cff' };
const colourOf = (phase: Phase) => (phase === 'waiting' ? '#ffb454' : phaseLook[phase].colour);

/**
 * The fortress from above, as a plan: its walls and buildings, every target in
 * the colour of its task, the squads, and the part the war room shows. A click
 * on a target brings the camera there, a click beside one shows all of the land.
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
    canvas.width = canvas.height = SIDE * scale;
    const at = (x: number, y: number) => [SIDE / 2 + x * HALF, SIDE / 2 - y * HALF] as const;
    let land: HTMLCanvasElement | null = null;
    let frame = 0;
    let last = 0;
    let gone = false;
    const stop = onStage((stage) => (land = drawLand(stage, scale)));

    const draw = () => {
      c.setTransform(scale, 0, 0, scale, 0, 0);
      c.clearRect(0, 0, SIDE, SIDE);
      c.lineWidth = 1;
      if (land) c.drawImage(land, 0, 0, SIDE, SIDE);

      // what the war room shows
      const { camera } = battle;
      if (battle.away) {
        const seen = 1 / camera.zoom;
        const [x, y] = at(camera.x, camera.y);
        c.strokeStyle = 'rgb(255 241 214 / .75)';
        c.fillStyle = 'rgb(255 217 168 / .07)';
        c.beginPath();
        if (camera.out < 0.5) c.ellipse(x, y, HALF * seen, HALF * DEPTH * seen, camera.turn, 0, Math.PI * 2);
        else {
          // out in the field: where the eye is, and where it looks
          const { reach, tilt } = battle.frame;
          const far = (HALF * reach * Math.cos(tilt + camera.tilt)) / camera.zoom;
          const [s, k] = [Math.sin(camera.turn), Math.cos(camera.turn)];
          const eye = [x - s * far, y + k * far];
          const wide = 0.52 * (far + HALF * seen);
          const end = [x + s * HALF * seen, y - k * HALF * seen];
          c.moveTo(eye[0], eye[1]);
          c.lineTo(end[0] + k * wide, end[1] + s * wide);
          c.lineTo(end[0] - k * wide, end[1] - s * wide);
          c.closePath();
        }
        c.fill();
        c.stroke();
      }

      for (const [slot, task] of battle.tasks) {
        const [x, y] = at(battle.spots[slot].x, battle.spots[slot].y);
        const r = 2.6 + battle.spots[slot].level * 0.22;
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
      const x = (e.clientX - box.left - SIDE / 2) / HALF;
      const y = (SIDE / 2 - (e.clientY - box.top)) / HALF;
      let best = -1;
      let near = 0.07;
      for (const slot of battle.tasks.keys()) {
        const far = Math.hypot(battle.spots[slot].x - x, battle.spots[slot].y - y);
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
      stop();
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
      aria-label="Plan of the fortress with its targets. The task list has the same tasks as text."
      className="glass block cursor-pointer"
      style={{ width: SIDE, height: SIDE }}
    />
  );
}

function drawLand({ terrain, theatre }: Stage, scale: number): HTMLCanvasElement {
  const out = Object.assign(document.createElement('canvas'), { width: SIDE * scale, height: SIDE * scale });
  const c = out.getContext('2d')!;
  const k = HALF;
  const u = UNIT * HALF;
  c.scale(scale, scale);
  c.translate(SIDE / 2, SIDE / 2);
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
  lines(terrain.contours.minor, 0.1);
  lines(terrain.contours.major, 0.24);
  const { fort } = theatre;
  c.globalAlpha = 0.55;
  c.lineWidth = 1.3;
  c.beginPath();
  fort.way.forEach(([x, y]) => c.lineTo(x * u, -y * u));
  c.stroke();
  // walls as lines, everything else as it stands there
  c.fillStyle = '#ffb454';
  for (const p of fort.parts) {
    const wall = /^(wall|breach|rampart|gate)/.test(p.kind);
    const r = wall ? 2 : p.zone === 'out' ? 1.1 : 1.9;
    c.globalAlpha = wall ? 0.85 : 0.45;
    c.save();
    c.translate(p.x * u, -p.y * u);
    c.rotate((-p.turn * Math.PI) / 180);
    c.scale(p.size * u, p.size * u);
    if (p.kind === 'breach') c.globalAlpha = 0.3;
    c.fillRect(wall ? -0.45 : -r, wall ? -r * p.wide : -r, wall ? 0.9 : 2 * r, 2 * r * (wall ? p.wide : 1));
    c.restore();
  }
  return out;
}
