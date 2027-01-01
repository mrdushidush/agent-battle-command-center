import type { BattleEvent } from './battle';
import { SHOT } from './units';

/**
 * Shots, hits, a fortress that falls, an attack that fails: made from tones and
 * noise, without files. The voices on the radio are files, see `voices.ts`.
 */
export class WarSound {
  private context: AudioContext | null = null;
  private out: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private volume = 0;
  /** When the last shot of each kind left, and the last one arrived. In the order of SHOT. */
  private last = { fire: [0, 0, 0], hit: [0, 0, 0] };
  private readonly voices = new Map<string, AudioBuffer>();
  private speaking: AudioBufferSourceNode | null = null;
  /** Counts the silences, for a voice that is still on its way */
  private hushed = 0;

  /** 0 is silent */
  set(volume: number) {
    this.volume = volume;
    if (this.out && this.context) this.out.gain.setTargetAtTime(volume * 0.6, this.context.currentTime, 0.1);
  }

  /** A browser only lets a page make sound after the first click or key */
  private wake(): AudioContext | null {
    if (!this.volume || typeof AudioContext === 'undefined') return null;
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return null;
    if (!this.context) {
      const a = (this.context = new AudioContext());
      this.out = a.createGain();
      this.out.gain.value = this.volume * 0.6;
      this.out.connect(a.destination);
      this.noise = a.createBuffer(1, a.sampleRate * 2, a.sampleRate);
      const samples = this.noise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    }
    if (this.context.state === 'suspended') void this.context.resume();
    return this.context;
  }

  /** near: the camera is on it. Fights elsewhere on the land are quieter. */
  play(event: BattleEvent, near: boolean) {
    const { kind } = event;
    const a = this.wake();
    if (!a) return;
    const k = near ? 1 : 0.35;
    const between = (x: number, y: number) => x + Math.random() * (y - x);
    if (kind === 'fire' || kind === 'hit') {
      const { shot } = event;
      if (a.currentTime - this.last[kind][shot] < (shot === SHOT.round ? 0.055 : 0.085)) return;
      this.last[kind][shot] = a.currentTime;
      if (kind === 'hit') {
        const heavy = [1, 0.35, 1.3][shot];
        this.tone(between(110, 150) / heavy ** 0.3, 46, 0.13 * heavy + 0.04, 0.055 * heavy * k, 'triangle', 0, 900);
        this.puff(0.12 + 0.1 * heavy, 0.04 * heavy * k, between(700, 1300));
      } else if (shot === SHOT.shell) {
        this.tone(between(150, 175), 44, 0.2, 0.075 * k, 'sine', 0, 900);
        this.puff(0.03, 0.05 * k, 3400);
        this.puff(0.2, 0.055 * k, between(520, 700));
      } else if (shot === SHOT.round) {
        this.tone(between(230, 270), 90, 0.045, 0.028 * k, 'triangle', 0, 1500);
        this.puff(0.04, 0.032 * k, between(1700, 2300));
      } else {
        this.puff(0.1, 0.045 * k, 900);
        this.puff(0.6, 0.035 * k, between(2400, 3200));
      }
    } else if (kind === 'taken') {
      this.tone(150, 42, 0.5, 0.2 * k, 'sine', 0, 700);
      this.puff(0.35, 0.07 * k, 500);
      [0, 4, 7, 12].forEach((n, i) => this.tone(330 * 2 ** (n / 12), 330 * 2 ** (n / 12), 0.55, 0.045 * k, 'triangle', 0.06 + i * 0.07));
    } else {
      for (let i = 0; i < 3; i++) this.tone(392, 294, 0.34, 0.055 * k, 'sawtooth', i * 0.42, 1300);
      this.tone(90, 40, 1.1, 0.16 * k, 'sine');
    }
  }

  /** Ends the voice that speaks. Its `voice` is done then. */
  hush() {
    this.hushed++;
    this.speaking?.stop();
    this.speaking = null;
  }

  /** Plays a voice, and is done when it is over. With the sound off it is over at once. */
  async voice(file: string, onStart: () => void): Promise<void> {
    const a = this.wake();
    if (!a) return;
    const { hushed } = this;
    let sound = this.voices.get(file);
    if (!sound) {
      const answer = await fetch(file);
      if (!answer.ok) return;
      sound = await a.decodeAudioData(await answer.arrayBuffer());
      this.voices.set(file, sound);
    }
    // switched off, closed, or not wanted any more, while it was on its way
    if (!this.volume || a !== this.context || hushed !== this.hushed) return;
    const source = a.createBufferSource();
    const gain = a.createGain();
    source.buffer = sound;
    gain.gain.value = 1.1;
    source.connect(gain).connect(this.out!);
    const over = new Promise((done) => (source.onended = done));
    source.start();
    this.speaking = source;
    onStart();
    // a closed context never says that it is over
    await Promise.race([over, new Promise((done) => setTimeout(done, sound.duration * 1000 + 500))]);
  }

  private tone(from: number, to: number, length: number, loud: number, type: OscillatorType, at = 0, cut = 5000) {
    const a = this.context!;
    const t = a.currentTime + at + 0.005;
    const source = a.createOscillator();
    const filter = a.createBiquadFilter();
    const gain = a.createGain();
    source.type = type;
    source.frequency.setValueAtTime(from, t);
    source.frequency.exponentialRampToValueAtTime(to, t + length);
    filter.type = 'lowpass';
    filter.frequency.value = cut;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(loud, t + Math.min(0.006, length * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0003, t + length);
    source.connect(filter).connect(gain).connect(this.out!);
    source.start(t);
    source.stop(t + length + 0.05);
  }

  private puff(length: number, loud: number, pitch: number) {
    const a = this.context!;
    const t = a.currentTime + 0.005;
    const source = a.createBufferSource();
    const filter = a.createBiquadFilter();
    const gain = a.createGain();
    source.buffer = this.noise;
    filter.type = 'bandpass';
    filter.Q.value = 0.8;
    filter.frequency.setValueAtTime(pitch, t);
    filter.frequency.exponentialRampToValueAtTime(pitch * 0.4, t + length);
    gain.gain.setValueAtTime(loud, t);
    gain.gain.exponentialRampToValueAtTime(0.0003, t + length);
    source.connect(filter).connect(gain).connect(this.out!);
    source.start(t, Math.random());
    source.stop(t + length + 0.05);
  }

  close() {
    void this.context?.close();
    this.context = null;
    this.out = null;
  }
}
