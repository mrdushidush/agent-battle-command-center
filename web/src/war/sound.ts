import type { BattleEvent } from './battle';
import { UNIT } from './theatre';

/**
 * What one hears of the battle: guns, rockets and explosions, mixed from recordings of real ones
 * (see CREDITS.md), and the voices on the radio, see `voices.ts`. There are several of each, and
 * no two are played quite alike. As long as somebody fights, a band plays as well.
 */
const FILES = { shell: 4, round: 4, rocket: 3, gun: 3, hit: 4, tick: 3, dirt: 3, blast: 3 } as const;
type Name = keyof typeof FILES;

/** What the band can play. The march is always the first one. */
export const TRACKS = ['march', 'charge', 'storm', 'siege'] as const;
/** Seconds until it is there, and until it is gone */
const FADES = [0.5, 1.6];
/** So long after the last shot it stops, so that it plays on from one task to the next */
const PLAYS_ON = 6;

/** From 0 to 1, as on the sliders */
export interface Volumes { all: number; weapons: number; voices: number; music: number }
export const SILENCE: Volumes = { all: 0, weapons: 0, voices: 0, music: 0 };

/** How loud each one is, how much deeper or higher than recorded, and the shortest time between two of them */
interface Way { name: Name; loud: number; pitch: number; apart: number }
/** In the order of SHOT: a shell, a round, a rocket */
const FIRES: readonly Way[] = [
  { name: 'shell', loud: 0.85, pitch: 1, apart: 0.07 },
  { name: 'round', loud: 0.36, pitch: 1, apart: 0.05 },
  { name: 'rocket', loud: 0.55, pitch: 1, apart: 0.08 },
];
/** The same from the other side */
const ENEMY: readonly Way[] = [
  { name: 'gun', loud: 0.8, pitch: 1, apart: 0.12 },
  { name: 'round', loud: 0.24, pitch: 0.78, apart: 0.07 },
  { name: 'rocket', loud: 0.45, pitch: 0.82, apart: 0.12 },
];
const HITS: readonly Way[] = [
  { name: 'hit', loud: 0.6, pitch: 1, apart: 0.08 },
  { name: 'tick', loud: 0.2, pitch: 1, apart: 0.06 },
  { name: 'hit', loud: 0.72, pitch: 0.84, apart: 0.07 },
];
const MISSES: readonly Way[] = [
  { name: 'dirt', loud: 0.7, pitch: 1, apart: 0.1 },
  { name: 'tick', loud: 0.14, pitch: 0.7, apart: 0.08 },
  { name: 'dirt', loud: 0.8, pitch: 0.85, apart: 0.1 },
];
/** More than this at a time is only noise */
const AT_ONCE = 24;

/** What it sounds like, or null for what has no shot in it. `event.size`: how large the explosion is */
export function wayOf(event: BattleEvent): Way {
  if (event.kind === 'fire') return (event.enemy ? ENEMY : FIRES)[event.shot];
  if (event.kind === 'hit') return (event.enemy ? MISSES : HITS)[event.shot];
  if (event.kind === 'blast') {
    const large = Math.min(1, event.size / (1.6 * UNIT));
    return { name: 'blast', loud: 0.6 + 0.4 * large, pitch: 1.25 - 0.25 * large, apart: 0.14 };
  }
  return { name: 'blast', loud: event.kind === 'taken' ? 1.15 : 0.8, pitch: 0.8, apart: 0 };
}

/** Where it is for somebody who looks at the table. near: 1 in the middle of the picture, pan: -1 left, 1 right */
export interface Ear { near: number; pan: number }

export class WarSound {
  private context: AudioContext | null = null;
  private out: GainNode | null = null;
  private weapons: GainNode | null = null;
  private radio: GainNode | null = null;
  private stand: GainNode | null = null;
  /** The band reads its music while it plays: four songs at once would be 100 MB */
  private player: HTMLAudioElement | null = null;
  private track = 0;
  private plays = false;
  /** When somebody fought last, or wanted to hear how loud the music is */
  private wanted = -99;
  private volumes = SILENCE;
  /** When each was last heard. Explosions count as one kind, however large they are */
  private readonly last = new Map<Way | Name, number>();
  private readonly files = new Map<string, Promise<AudioBuffer | null>>();
  private ready = new Map<string, AudioBuffer>();
  private playing = 0;
  private turn = 0;
  private speaking: AudioBufferSourceNode | null = null;
  /** Counts the silences, for a voice that is still on its way */
  private hushed = 0;

  set(volumes: Volumes) {
    this.volumes = volumes;
    this.mix();
  }

  private mix(duck = this.speaking !== null) {
    if (!this.context) return;
    const { all, weapons, voices, music } = this.volumes;
    const at = this.context.currentTime;
    // an ear hears steps, not numbers: half a slider is a quarter
    this.out!.gain.setTargetAtTime(all ** 2 * 1.25, at, 0.06);
    // whoever speaks is heard over the guns
    this.weapons!.gain.setTargetAtTime(weapons ** 2 * 1.4 * (duck ? 0.5 : 1), at, duck ? 0.06 : 0.3);
    this.radio!.gain.setTargetAtTime(voices ** 2 * 1.7, at, 0.06);
    this.stand!.gain.setTargetAtTime(this.plays ? music ** 2 * 2.3 * (duck ? 0.45 : 1) : 0, at, duck && this.plays ? 0.08 : FADES[this.plays ? 0 : 1]);
  }

  /** A browser only lets a page make sound after the first click or key */
  private wake(): AudioContext | null {
    if (!this.volumes.all || typeof AudioContext === 'undefined') return null;
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return null;
    if (!this.context) {
      const a = (this.context = new AudioContext());
      const gain = (to: AudioNode) => {
        const node = a.createGain();
        node.gain.value = 0;
        node.connect(to);
        return node;
      };
      // ten guns at once must not crackle
      const limit = a.createDynamicsCompressor();
      Object.entries({ threshold: -9, knee: 8, ratio: 14, attack: 0.002, release: 0.16 }).forEach(([k, v]) => (limit[k as 'threshold'].value = v));
      limit.connect(a.destination);
      this.out = gain(limit);
      this.weapons = gain(this.out);
      this.radio = gain(this.out);
      this.stand = gain(this.out);
      this.mix();
      for (const [name, n] of Object.entries(FILES)) for (let i = 1; i <= n; i++) void this.load(`/sounds/${name}-${i}.mp3`);
    }
    if (this.context.state === 'suspended') void this.context.resume();
    return this.context;
  }

  /** Each file once. One that did not come is asked for again the next time. */
  private load(file: string): Promise<AudioBuffer | null> {
    let sound = this.files.get(file);
    if (!sound) {
      const a = this.context!;
      sound = fetch(file)
        .then(async (answer) => (answer.ok ? a.decodeAudioData(await answer.arrayBuffer()) : null))
        .catch(() => null)
        .then((buffer) => {
          if (buffer) this.ready.set(file, buffer);
          else this.files.delete(file);
          return buffer;
        });
      this.files.set(file, sound);
    }
    return sound;
  }

  play(event: BattleEvent, { near, pan }: Ear) {
    const a = this.volumes.weapons ? this.wake() : null;
    if (!a) return;
    const way = wayOf(event);
    const kind = way.name === 'blast' ? way.name : way;
    if (way.apart && a.currentTime - (this.last.get(kind) ?? -9) < way.apart) return;
    this.last.set(kind, a.currentTime);
    const loud = way.loud * (0.16 + 0.84 * near);
    if (this.playing >= AT_ONCE && loud < 0.5) return;
    this.sample(way, loud, near, pan);
    if (event.kind === 'taken') [0, 4, 7, 12].forEach((n, i) => this.tone(330 * 2 ** (n / 12), 0.09 * near, 'triangle', 0.5 + i * 0.07));
    if (event.kind === 'lost') for (let i = 0; i < 3; i++) this.tone(392, 0.09 * near, 'sawtooth', 0.35 + i * 0.42, 294);
  }

  /** Tells the band whether there is a fight to play to. Has to be asked again and again: it also ends the music. */
  band(fights: boolean) {
    if (fights && this.volumes.music) this.wake();
    const a = this.context;
    if (!a || typeof Audio === 'undefined') return;
    const now = a.currentTime;
    if (fights) this.wanted = now;
    const plays = this.volumes.all > 0 && this.volumes.music > 0 && now - this.wanted < PLAYS_ON;
    if (plays && !this.player) {
      this.player = new Audio();
      a.createMediaElementSource(this.player).connect(this.stand!);
      this.player.onended = () => this.next();
      this.player.src = `/music/${TRACKS[this.track]}.mp3`;
    }
    if (plays !== this.plays) {
      this.plays = plays;
      this.mix();
      // the next battle does not begin with the song that was just heard
      if (!plays) this.rests = now + FADES[1] * 4;
    }
    if (!this.player) return;
    if (plays && this.player.paused) void this.player.play().catch(() => {});
    else if (!plays && !this.player.paused && (now > this.rests || !this.volumes.all)) {
      this.player.pause();
      if (this.player.currentTime > 40) this.next(false);
    }
  }
  private rests = 0;

  /** Silence at once, and the same song goes on later: nobody is at the page */
  rest() {
    this.player?.pause();
    // the clock of the sound may stand still until then, so it would look as if somebody had fought just now
    this.wanted = -99;
  }

  private next(on = true) {
    this.track = (this.track + 1) % TRACKS.length;
    this.player!.src = `/music/${TRACKS[this.track]}.mp3`;
    if (on) void this.player!.play().catch(() => {});
  }

  /** Lets somebody hear what a slider does */
  sampleOf(which: keyof Volumes) {
    const a = this.wake();
    if (!a) return;
    if (which === 'music') return void (this.wanted = Math.max(this.wanted, a.currentTime - PLAYS_ON + 3.5));
    if (which === 'voices') void this.voice('/voices/tactical/acknowledged.mp3', () => {});
    else this.sample(FIRES[0], FIRES[0].loud, 1, 0);
  }

  private sample({ name, pitch }: Way, loud: number, near: number, pan: number) {
    const a = this.context!;
    this.turn = (this.turn + 1 + Math.floor(Math.random() * (FILES[name] - 1))) % 840;
    const buffer = this.ready.get(`/sounds/${name}-${(this.turn % FILES[name]) + 1}.mp3`);
    if (!buffer) return;
    const source = a.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = pitch * (0.93 + Math.random() * 0.14);
    const gain = a.createGain();
    gain.gain.value = loud * (0.85 + Math.random() * 0.15);
    const side = a.createStereoPanner();
    side.pan.value = Math.max(-0.8, Math.min(0.8, pan));
    // from far away only the deep part arrives
    const air = a.createBiquadFilter();
    air.type = 'lowpass';
    air.frequency.value = 900 + 17000 * near ** 1.4;
    source.connect(air).connect(gain).connect(side).connect(this.weapons!);
    this.playing++;
    source.onended = () => this.playing--;
    source.start();
  }

  /** Ends the voice that speaks. Its `voice` is done then. */
  hush() {
    this.hushed++;
    this.speaking?.stop();
    this.speaking = null;
    this.mix();
  }

  /** Plays a voice, and is done when it is over. With the sound off it is over at once. */
  async voice(file: string, onStart: () => void): Promise<void> {
    const a = this.volumes.voices ? this.wake() : null;
    if (!a) return;
    const { hushed } = this;
    const sound = await this.load(file);
    // it did not come, or it was switched off, closed, or not wanted any more while it was on its way
    if (!sound || !this.volumes.all || !this.volumes.voices || a !== this.context || hushed !== this.hushed) return;
    const source = a.createBufferSource();
    source.buffer = sound;
    source.connect(this.radio!);
    const over = new Promise((done) => (source.onended = done));
    source.start();
    this.speaking = source;
    this.mix();
    onStart();
    // a closed context never says that it is over
    await Promise.race([over, new Promise((done) => setTimeout(done, sound.duration * 1000 + 500))]);
    if (this.speaking !== source) return;
    this.speaking = null;
    this.mix();
  }

  /** A short signal: a base is taken, or an attack has failed */
  private tone(pitch: number, loud: number, type: OscillatorType, at: number, to = pitch) {
    const a = this.context!;
    const t = a.currentTime + at;
    const source = a.createOscillator();
    const filter = a.createBiquadFilter();
    const gain = a.createGain();
    source.type = type;
    source.frequency.setValueAtTime(pitch, t);
    source.frequency.exponentialRampToValueAtTime(to, t + 0.5);
    filter.type = 'lowpass';
    filter.frequency.value = 1300;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(loud, t + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0003, t + 0.5);
    source.connect(filter).connect(gain).connect(this.weapons!);
    source.start(t);
    source.stop(t + 0.55);
  }

  close() {
    void this.context?.close();
    this.context = null;
    this.files.clear();
    this.ready.clear();
    this.last.clear();
    this.player?.pause();
    Object.assign(this, { player: null, plays: false, wanted: -99 });
    this.speaking = null;
    this.playing = 0;
  }
}

/** The one that the war room plays, and the sliders let hear */
export const warSound = new WarSound();
