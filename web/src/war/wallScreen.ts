/**
 * What the big wall screen says: the code of the task in focus as it is
 * written, or the state of the whole campaign.
 */
import type { Phase, WarTask } from './board';
import type { Script } from './battle';
import { MAX_LEVEL, clamp } from './land';
import { word } from './words';

export const WALL_WIDTH = 2048;
/** The most the screen can hold. A low and wide wall shows less of it, and so everything is larger. */
export const WALL_HEIGHT = 540;
export const WALL_LOW = 340;

const DISPLAY = 'Orbitron, sans-serif';
const MONO = '"JetBrains Mono", monospace';
const INK = { keyword: '#ff9a4a', string: '#7dffc8', comment: '#5f7f95', number: '#ffd97a', call: '#8fdcff', plain: '#e6f6ff' };
const WORDS =
  /\b(def|return|if|else|elif|for|in|of|while|not|and|or|class|import|from|as|None|True|False|raise|try|except|with|const|let|var|function|new|export|default|interface|type|async|await|switch|case|break|func|package|public|private|null|undefined|true|false|this|self)\b|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?)|((?:#|\/\/).*)|\b(\d[\d.]*)\b|(\w+)(?=\()/g;

export interface WallTask {
  kind: 'task';
  task: WarTask;
  script?: Script;
  agent: string;
  model: string;
  seconds: number;
  /** The file written last, for when its code is not in the log */
  wrote: string;
  note: string;
}
export interface WallBoard {
  kind: 'board';
  tasks: WarTask[];
  /** How far an order is that has no tasks yet */
  order?: 'plans' | 'asks' | 'plan';
}

export const phaseLook: Record<Phase, { colour: string }> = {
  waiting: { colour: '#ffb454' },
  moving: { colour: '#ffd9a8' },
  fighting: { colour: '#8fdcff' },
  testing: { colour: '#ffd97a' },
  paused: { colour: '#b9a7d6' },
  help: { colour: '#ff9a3c' },
  taken: { colour: '#35ffb0' },
  lost: { colour: '#ff3f82' },
  stopped: { colour: '#9aa6ad' },
};

export const clockText = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`;
};

/** Cuts a text so that it fits; draws nothing itself */
function fit(c: CanvasRenderingContext2D, text: string, width: number) {
  if (c.measureText(text).width <= width) return text;
  let s = text;
  while (s.length > 1 && c.measureText(`${s}…`).width > width) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

function wrapText(c: CanvasRenderingContext2D, text: string, width: number, most: number) {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && c.measureText(next).width > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  if (lines.length > most) lines.splice(most - 1, lines.length, lines.slice(most - 1).join(' '));
  return lines.map((l) => fit(c, l, width));
}

/** One line of code in colour; returns where it ends */
function codeLine(c: CanvasRenderingContext2D, text: string, x: number, y: number, cell: number) {
  let done = 0;
  const put = (s: string, colour: string) => {
    c.fillStyle = colour;
    c.fillText(s, x + done * cell, y);
    done += s.length;
  };
  for (const m of text.matchAll(WORDS)) {
    if (m.index > done) put(text.slice(done, m.index), INK.plain);
    put(m[0], m[1] ? INK.keyword : m[2] ? INK.string : m[3] ? INK.comment : m[4] ? INK.number : INK.call);
  }
  if (done < text.length) put(text.slice(done), INK.plain);
  return x + done * cell;
}

export const createWall = () => Object.assign(document.createElement('canvas'), { width: WALL_WIDTH, height: WALL_HEIGHT });

/** Draws the upper `height` lines of the screen and says how much light it gives to the room */
export function drawWall(canvas: HTMLCanvasElement, content: WallTask | WallBoard, height = WALL_HEIGHT): number {
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#000';
  c.fillRect(0, 0, WALL_WIDTH, WALL_HEIGHT);
  c.textBaseline = 'alphabetic';
  c.textAlign = 'left';
  return content.kind === 'task' ? drawTask(c, content, height) : drawBoard(c, content, height);
}

const SIDE = 1400;

function drawTask(c: CanvasRenderingContext2D, { task, script, agent, model, seconds, wrote, note }: WallTask, height: number) {
  const rows = Math.floor((height - 90) / 49); // lines of code
  const look = phaseLook[task.phase];
  c.font = `500 27px ${MONO}`;
  c.fillStyle = '#4f7a90';
  c.fillText(fit(c, script?.file || (task.phase === 'waiting' ? 'Waiting for its turn' : wrote ? `${wrote} (written, code not shown)` : 'No code yet'), 1200), 120, 46);
  let bright = 0.18;
  if (script) {
    const typed = Math.floor(script.fired);
    const lines = script.text.split('\n');
    const row = script.text.slice(0, typed).split('\n').length - 1;
    const long = Math.max(20, ...lines.slice(Math.max(0, row - rows + 1), row + 1).map((s) => s.length));
    const size = Math.min(36, (36 * 55) / Math.max(55, long));
    const cell = size * 0.6;
    const top = Math.max(0, row - rows + 1);
    let before = lines.slice(0, top).reduce((n, s) => n + s.length + 1, 0);
    for (let j = top; j <= row; j++) {
      const y = 104 + (j - top) * 49;
      c.font = `400 24px ${MONO}`;
      c.fillStyle = '#2c5364';
      c.fillText(String(j + 1).padStart(3), 46, y - 3);
      c.font = `500 ${size}px ${MONO}`;
      const end = codeLine(c, lines[j].slice(0, clamp(typed - before, 0, lines[j].length)), 120, y, cell);
      if (j === row && typed < script.text.length) {
        c.fillStyle = '#ffe2b0';
        c.fillRect(end + 3, y - size * 0.86, cell * 0.8, size * 1.05);
      }
      before += lines[j].length + 1;
    }
    bright = 0.24;
  } else {
    c.font = `600 44px ${DISPLAY}`;
    c.fillStyle = '#ffd9a8';
    wrapText(c, task.title, 1180, Math.floor((height - 100) / 60)).forEach((l, i) => c.fillText(l, 120, 130 + i * 60));
  }

  // the right side: which one, how hard, who, how long
  c.fillStyle = '#143442';
  c.fillRect(SIDE - 46, 24, 3, height - 70);
  c.font = `700 46px ${DISPLAY}`;
  c.fillStyle = '#ffffff';
  const low = height < 460;
  const title = wrapText(c, task.title, 570, low ? 1 : 2);
  title.forEach((l, i) => c.fillText(l, SIDE, 70 + i * 56));
  let y = 70 + title.length * 56;
  for (let j = 0; j < MAX_LEVEL; j++) {
    c.fillStyle = task.rated && j < task.level ? '#ff9a3c' : '#17323e';
    c.fillRect(SIDE + j * 30, y - 16, 22, 16);
  }
  c.font = `500 30px ${MONO}`;
  c.fillStyle = '#9cc3d6';
  c.fillText(task.rated ? `level ${task.level}` : 'not rated', SIDE + 316, y);
  y += 66;
  c.font = `600 44px ${MONO}`;
  c.fillStyle = '#ffd9a8';
  c.fillText(clockText(seconds), SIDE, y);
  c.font = `500 30px ${MONO}`;
  c.fillStyle = '#9cc3d6';
  if (low) c.fillText(fit(c, agent, 380), SIDE + 190, y);
  else {
    y += 54;
    c.fillText(fit(c, agent, 570), SIDE, y);
  }
  y += 42;
  c.fillStyle = '#5f8ba0';
  if (model) c.fillText(fit(c, model, 570), SIDE, y);
  if (note && !low) {
    c.fillStyle = '#ffd97a';
    c.fillText(fit(c, note, 570), SIDE, y + 42);
  }
  c.font = `700 54px ${DISPLAY}`;
  c.fillStyle = look.colour;
  c.fillText(fit(c, word(task.phase), 570), SIDE, height - 34);
  return task.phase === 'taken' || task.phase === 'lost' ? 0.34 : bright;
}

function drawBoard(c: CanvasRenderingContext2D, { tasks, order }: WallBoard, height: number) {
  c.font = `700 44px ${DISPLAY}`;
  c.fillStyle = '#ffc98a';
  c.fillText(word(tasks.length ? 'all' : (order ?? 'none')), 120, 74);
  if (!tasks.length) {
    c.font = `500 34px ${MONO}`;
    c.fillStyle = '#6f95a8';
    c.fillText(word(order ? 'soon' : 'first'), 120, 140);
    return 0.16;
  }
  const count = (...p: Phase[]) => tasks.filter((t) => p.includes(t.phase)).length;
  const numbers: [number, string, string][] = [
    [count('taken'), word('taken').toLowerCase(), phaseLook.taken.colour],
    [count('lost'), word('lost').toLowerCase(), phaseLook.lost.colour],
    count('help') ? [count('help'), count('help') === 1 ? 'needs you' : 'need you', phaseLook.help.colour] : [count('moving', 'fighting', 'testing'), word('fighting').toLowerCase(), phaseLook.fighting.colour],
    [count('waiting', 'paused'), 'waiting', phaseLook.waiting.colour],
  ];
  numbers.forEach(([n, what, colour], i) => {
    const x = 120 + i * 235;
    c.font = `700 110px ${DISPLAY}`;
    c.fillStyle = n ? colour : '#24485a';
    c.fillText(String(n), x, 250);
    c.font = `500 28px ${MONO}`;
    c.fillStyle = '#9cc3d6';
    c.fillText(what, x, 300);
  });
  // one column per level, one block per task
  const x0 = 1100;
  const rated = tasks.filter((t) => t.rated);
  const wide = 90;
  const floor = height - 100;
  for (let level = 1; level <= MAX_LEVEL; level++) {
    const x = x0 + (level - 1) * wide;
    const here = rated.filter((t) => t.level === level);
    const step = Math.min(44, (floor - 40) / Math.max(1, here.length));
    here.forEach((t, i) => {
      c.fillStyle = phaseLook[t.phase].colour;
      c.fillRect(x, floor - (i + 1) * step, wide - 14, step - 7);
    });
    c.fillStyle = '#17323e';
    c.fillRect(x, floor + 6, wide - 14, 4);
    c.font = `500 28px ${MONO}`;
    c.fillStyle = '#6f95a8';
    c.textAlign = 'center';
    c.fillText(String(level), x + (wide - 14) / 2, floor + 48);
    c.textAlign = 'left';
  }
  c.font = `500 26px ${MONO}`;
  c.fillStyle = '#4f7a90';
  c.fillText(rated.length < tasks.length ? `level of difficulty (${tasks.length - rated.length} not rated)` : 'level of difficulty', x0, floor + 86);
  return 0.26;
}
