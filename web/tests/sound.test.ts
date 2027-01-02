import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Battle, type BattleEvent } from '../src/war/battle';
import { MUSIC, PARTS, ROUND, WarSound, wayOf } from '../src/war/sound';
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
    all.push(MUSIC);
    expect(all.length).toBe(29);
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
    expect(keptVolumes('{"all":0.5,"weapons":0,"voices":1,"music":0}')).toEqual({ all: 0.5, weapons: 0, voices: 1, music: 0 });
    // from before there was any music
    expect(keptVolumes('{"all":0.5,"weapons":0,"voices":1}').music).toBe(keptVolumes(null).music);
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
    createBufferSource = () => {
      const song = { from: 0, until: 0, plays: true };
      const source = { ...node(), loop: false, loopEnd: 0, stop: () => void (song.plays = false), start: (_at = 0, from = 0) => void (source.loop ? songs.push(Object.assign(song, { from, until: source.loopEnd })) : started.push(clock.now)) };
      return source;
    };
    createOscillator = () => ({ ...node(), start() {}, stop() {} });
    decodeAudioData = async () => ({ duration: 1 });
    close = async () => {};
  }
  const songs: { from: number; until: number; plays: boolean }[] = [];
  vi.stubGlobal('AudioContext', Context);
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }));
  return { started, clock, songs };
}

describe('what is played', () => {
  afterEach(() => void vi.unstubAllGlobals());
  const blast = (size: number): BattleEvent => ({ kind: 'blast', x: 0, y: 0, size });
  const here = { near: 1, pan: 0 };
  const loud = async () => {
    const heard = speakers();
    const sound = new WarSound();
    sound.set({ all: 1, weapons: 1, voices: 1, music: 1 });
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
    sound.set({ all: 1, weapons: 0, voices: 1, music: 1 });
    sound.play(blast(0.02), here);
    sound.set({ all: 0, weapons: 1, voices: 1, music: 1 });
    sound.play(blast(0.02), here);
    expect(started).toEqual([]);
  });

  const passes = (clock: { now: number }, sound: WarSound) => async (seconds: number, fights: boolean) => {
    for (let t = 0; t < seconds; t += 0.5) {
      clock.now += 0.5;
      sound.band(fights);
      if (t < 1) await new Promise((done) => setTimeout(done, 5)); // the song is on its way
    }
  };

  it('plays as long as somebody fights, and every fight begins with another part', async () => {
    const { clock, songs, sound } = await loud();
    const pass = passes(clock, sound);
    await pass(5, false);
    expect(songs).toHaveLength(0);
    await pass(50, true);
    expect(songs).toEqual([{ from: PARTS[0], until: ROUND, plays: true }]);
    await pass(4, false);
    expect(songs[0].plays).toBe(true); // from one task to the next it plays on
    await pass(1, true);
    expect(songs).toHaveLength(1);
    await pass(14, false);
    expect(songs[0].plays).toBe(false);
    for (let fight = 1; fight <= 4; fight++) {
      await pass(1, true);
      expect(songs.at(-1)).toEqual({ from: PARTS[fight % 4], until: ROUND, plays: true });
      await pass(14, false);
    }
    expect(songs).toHaveLength(5);
    expect([...PARTS, ROUND]).toEqual([...PARTS, ROUND].sort((a, b) => a - b));
  });

  it('does not begin to play again for a fight that ended while nobody was at the page', async () => {
    const { clock, songs, sound } = await loud();
    await passes(clock, sound)(1, true);
    sound.rest();
    sound.band(false); // and the clock of the sound stood still all the time
    expect(songs.map((s) => s.plays)).toEqual([false]);
    sound.band(true);
    expect(songs.map((s) => s.plays)).toEqual([false, true]);
  });

  it('stops the music at once when it is switched off, and lets its slider be heard', async () => {
    const { clock, songs, sound } = await loud();
    const playing = () => songs.filter((s) => s.plays).length;
    await passes(clock, sound)(1, true);
    expect(playing()).toBe(1);
    sound.set({ all: 0, weapons: 0, voices: 0, music: 0 });
    sound.band(true);
    expect(playing()).toBe(0);
    clock.now = 60;
    sound.set({ all: 1, weapons: 1, voices: 1, music: 1 });
    sound.band(false);
    expect(playing()).toBe(0);
    sound.sampleOf('music');
    sound.band(false);
    expect(playing()).toBe(1);
    clock.now = 75;
    sound.band(false);
    clock.now = 85;
    sound.band(false);
    expect(playing()).toBe(0);
  });
});
