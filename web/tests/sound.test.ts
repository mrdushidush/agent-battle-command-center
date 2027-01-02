import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Battle, type BattleEvent } from '../src/war/battle';
import { TRACKS, WarSound, wayOf } from '../src/war/sound';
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
    all.push(...TRACKS.map((name) => `/music/${name}.mp3`));
    expect(all.length).toBe(32);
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
    createMediaElementSource = node;
    createDynamicsCompressor = node;
    createStereoPanner = node;
    createBiquadFilter = node;
    createBufferSource = () => ({ ...node(), start: () => started.push(clock.now), stop() {} });
    createOscillator = () => ({ ...node(), start() {}, stop() {} });
    decodeAudioData = async () => ({ duration: 1 });
    close = async () => {};
  }
  class Player {
    src = '';
    paused = true;
    currentTime = 0;
    onended = () => {};
    constructor() { players.push(this); }
    play = async () => void (this.paused = false);
    pause = () => void (this.paused = true);
  }
  const players: Player[] = [];
  vi.stubGlobal('Audio', Player);
  vi.stubGlobal('AudioContext', Context);
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }));
  return { started, clock, players };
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

  it('plays the march to the first fight, rests when it is over, and has another song for the next one', async () => {
    const { clock, players, sound } = await loud();
    const for_ = (seconds: number, fights: boolean) => {
      for (let t = 0; t < seconds; t += 0.5) {
        clock.now += 0.5;
        sound.band(fights);
      }
    };
    for_(5, false);
    expect(players).toHaveLength(0); // nobody fights, and nothing is even loaded
    for_(50, true);
    const [band] = players;
    expect([band.src, band.paused]).toEqual(['/music/march.mp3', false]);
    for_(4, false);
    expect(band.paused).toBe(false); // from one task to the next it plays on
    band.currentTime = 50;
    for_(12, false);
    expect(band.paused).toBe(true);
    for_(1, true);
    expect([band.src, band.paused, players.length]).toEqual(['/music/charge.mp3', false, 1]);
    band.onended();
    expect(band.src).toBe('/music/storm.mp3');
  });

  it('does not begin to play again for a fight that ended while nobody was at the page', async () => {
    const { players, sound } = await loud();
    sound.band(true);
    sound.rest();
    sound.band(false); // and the clock of the sound stood still all the time
    expect(players[0].paused).toBe(true);
    sound.band(true);
    expect(players[0].paused).toBe(false);
  });

  it('stops the music at once when it is switched off or nobody is at the page, and lets its slider be heard', async () => {
    const { clock, players, sound } = await loud();
    sound.band(true);
    const [band] = players;
    sound.rest();
    expect(band.paused).toBe(true);
    sound.band(true);
    expect(band.paused).toBe(false);
    sound.set({ all: 0, weapons: 0, voices: 0, music: 0 });
    sound.band(true);
    expect(band.paused).toBe(true);
    clock.now = 60;
    sound.set({ all: 1, weapons: 1, voices: 1, music: 1 });
    sound.band(false);
    expect(band.paused).toBe(true);
    sound.sampleOf('music');
    sound.band(false);
    expect(band.paused).toBe(false);
    clock.now = 75;
    sound.band(false);
    clock.now = 85;
    sound.band(false);
    expect(band.paused).toBe(true);
  });
});
