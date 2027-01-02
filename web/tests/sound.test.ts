import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Battle, type BattleEvent } from '../src/war/battle';
import { WarSound, wayOf } from '../src/war/sound';
import { UNIT } from '../src/war/theatre';
import { SHOT, type Shot } from '../src/war/units';
import { keptVolumes } from '../src/ui/Sounds';

const at = (shot: Shot, enemy: boolean, kind: 'fire' | 'hit' = 'fire'): BattleEvent => ({ kind, shot, enemy, slot: 0, x: 0, y: 0 });

describe('the sound of the battle', () => {
  it('has a file for everything that can be heard', () => {
    const source = readFileSync(new URL('../src/war/sound.ts', import.meta.url), 'utf8');
    const files = /FILES = \{(.+?)\}/.exec(source)![1].matchAll(/(\w+): (\d)/g);
    const all = [...files].flatMap(([, name, n]) => Array.from({ length: Number(n) }, (_, i) => `/sounds/${name}-${i + 1}.mp3`));
    all.push(...[...source.matchAll(/'(\/voices\/[^']+)'/g)].map((m) => m[1]));
    expect(all.length).toBe(28);
    for (const file of all) expect(existsSync(new URL(`../public${file}`, import.meta.url)), file).toBe(true);
  });

  it('gives every weapon its own, and the other side another one', () => {
    const ways = [SHOT.shell, SHOT.round, SHOT.rocket].flatMap((s) => [wayOf(at(s, false)), wayOf(at(s, true))]);
    expect(new Set(ways).size).toBe(6);
    expect(wayOf(at(SHOT.shell, true, 'hit')).name).toBe('dirt');
    const blast = (size: number) => wayOf({ kind: 'blast', x: 0, y: 0, size });
    expect(blast(3 * UNIT).loud).toBeGreaterThan(blast(0.5 * UNIT).loud);
  });

  it('is louder in the middle of the picture, and comes from the side where it happens', () => {
    const battle = new Battle();
    const ear = (x: number, y = 0) => battle.ear({ kind: 'blast', x, y, size: 1 });
    expect(ear(0).near).toBeGreaterThan(ear(0.8).near);
    expect(ear(0.6).pan).toBeGreaterThan(0.2);
    battle.camera.turn = Math.PI; // from the other side of the table
    expect(ear(0.6).pan).toBeLessThan(-0.2);
    const far = ear(0).near;
    battle.camera.zoom = battle.frame.close;
    expect(ear(0).near).toBeGreaterThan(far);
  });

  it('remembers the sliders, and does not stumble over nonsense', () => {
    expect(keptVolumes('{"all":0.5,"weapons":0,"voices":1}')).toEqual({ all: 0.5, weapons: 0, voices: 1 });
    const usual = keptVolumes(null);
    for (const kept of ['', 'nonsense', 'null', '[]', '{"all":7,"weapons":"loud","voices":-1}']) expect(keptVolumes(kept)).toEqual(usual);
  });
});

/** As much of a browser's sound as the war room uses, and a note of what was started */
function speakers() {
  const started: number[] = [];
  const param = () => ({ value: 0, setTargetAtTime() {}, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} });
  const node = () => ({ gain: param(), pan: param(), frequency: param(), playbackRate: param(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(), type: '', buffer: null, connect: (to: unknown) => to });
  const clock = { now: 0 };
  class Context {
    state = 'running';
    destination = {};
    get currentTime() { return clock.now; }
    createGain = node;
    createDynamicsCompressor = node;
    createStereoPanner = node;
    createBiquadFilter = node;
    createBufferSource = () => ({ ...node(), start: () => started.push(clock.now), stop() {} });
    createOscillator = () => ({ ...node(), start() {}, stop() {} });
    decodeAudioData = async () => ({ duration: 1 });
    close = async () => {};
  }
  vi.stubGlobal('AudioContext', Context);
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }));
  return { started, clock };
}

describe('what is played', () => {
  afterEach(() => void vi.unstubAllGlobals());
  const blast = (size: number): BattleEvent => ({ kind: 'blast', x: 0, y: 0, size });
  const here = { near: 1, pan: 0 };
  const loud = async () => {
    const heard = speakers();
    const sound = new WarSound();
    sound.set({ all: 1, weapons: 1, voices: 1 });
    sound.play(blast(1), here); // the first one only fetches the files
    await new Promise((done) => setTimeout(done, 20));
    return { ...heard, sound };
  };

  it('does not play two explosions in the same moment, whatever their size', async () => {
    const { started, clock, sound } = await loud();
    for (const [at, size] of [[1, 0.02], [1.05, 0.03], [1.1, 0.01], [1.2, 0.02]]) {
      clock.now = at;
      sound.play(blast(size), here);
    }
    expect(started).toEqual([1, 1.2]);
  });

  it('is silent when the slider of the weapons is down', async () => {
    const { started, clock, sound } = await loud();
    clock.now = 2;
    sound.set({ all: 1, weapons: 0, voices: 1 });
    sound.play(blast(0.02), here);
    sound.set({ all: 0, weapons: 1, voices: 1 });
    sound.play(blast(0.02), here);
    expect(started).toEqual([]);
  });
});
