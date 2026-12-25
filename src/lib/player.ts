import { midi } from './fingering';
import type { Score } from './musicxml';

type Item =
  | { at: number; kind: 'click'; accent: boolean }
  | { at: number; kind: 'count'; n: number }
  | { at: number; kind: 'event'; index: number }
  | { at: number; kind: 'end' };

export interface PlayerOptions {
  /** Where playback goes next. Asked again on every pass, so loops can repeat. */
  region: () => { start: number; end: number; loop: boolean };
  onEvent: (index: number) => void;
  onCount: (n: number | null) => void;
  onEnd: () => void;
}

const LOOKAHEAD = 0.12;
const TICK_MS = 25;
const EPS = 1e-6;

/**
 * Plays a score with Web Audio. Positions run on one ever-increasing "timeline" in quarter
 * notes, so a loop is simply the same stretch of music placed again further along.
 */
export class Player {
  sound = true;
  metronome = false;
  /** Count a bar before every repeat of a loop. */
  countIn = true;
  private bpm = 80;
  private ctx?: AudioContext;
  private master?: GainNode;
  private timer?: ReturnType<typeof setInterval>;
  private frame = 0;
  private queue: Item[] = [];
  private visuals: { time: number; item: Item }[] = [];
  private filledTo = 0;
  private finished = false;
  private anchor = { time: 0, at: 0 };

  constructor(
    private score: Score,
    private opts: PlayerOptions,
  ) {}

  get playing() {
    return this.timer !== undefined;
  }

  setTempo(bpm: number) {
    if (this.playing) {
      // Keep everything already scheduled; change speed from the horizon onwards.
      const time = Math.max(this.ctx!.currentTime + LOOKAHEAD, this.anchor.time);
      this.anchor = { time, at: this.atOf(time) };
    }
    this.bpm = bpm;
  }

  private atOf = (time: number) => this.anchor.at + ((time - this.anchor.time) * this.bpm) / 60;
  private timeOf = (at: number) => this.anchor.time + ((at - this.anchor.at) * 60) / this.bpm;

  private audio() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      const limiter = this.ctx.createDynamicsCompressor();
      limiter.connect(this.ctx.destination);
      this.master = this.newMaster(limiter);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    return this.ctx;
  }

  private limiter?: AudioNode;
  private newMaster(limiter: AudioNode) {
    this.limiter = limiter;
    const gain = this.ctx!.createGain();
    gain.connect(limiter);
    return gain;
  }

  /** Silences everything sounding or scheduled. */
  private hush() {
    if (!this.master || !this.ctx) return;
    const old = this.master;
    old.gain.setTargetAtTime(0, this.ctx.currentTime, 0.015);
    setTimeout(() => old.disconnect(), 150);
    this.master = this.newMaster(this.limiter!);
  }

  play(from: number, countIn: boolean) {
    this.stop();
    const ctx = this.audio();
    this.anchor = { time: ctx.currentTime + 0.08, at: 0 };
    this.filledTo = 0;
    this.finished = false;

    if (countIn) this.addCount(from);
    this.fill(from);
    this.timer = setInterval(() => this.schedule(), TICK_MS);
    this.schedule();
    const draw = () => {
      while (this.visuals.length && this.visuals[0].time <= ctx.currentTime) {
        const { item } = this.visuals.shift()!;
        if (item.kind === 'count') this.opts.onCount(item.n);
        else if (item.kind === 'event') {
          this.opts.onCount(null);
          this.opts.onEvent(item.index);
        } else if (item.kind === 'end') {
          this.stop();
          this.opts.onEnd();
          return;
        }
      }
      this.frame = requestAnimationFrame(draw);
    };
    this.frame = requestAnimationFrame(draw);
  }

  stop() {
    if (!this.playing) return;
    clearInterval(this.timer);
    this.timer = undefined;
    cancelAnimationFrame(this.frame);
    this.queue = [];
    this.visuals = [];
    this.opts.onCount(null);
    this.hush();
  }

  /** Plays one event straight away, for stepping through by hand. */
  preview(index: number) {
    if (!this.sound) return;
    const ctx = this.audio();
    this.hush();
    const length = Math.min(1.2, Math.max(0.4, (this.score.events[index].duration * 60) / this.bpm));
    for (const n of this.score.events[index].notes) this.tone(midi(n.pitch), ctx.currentTime + 0.01, length);
  }

  /** Adds one bar of counting, in the time signature found at `from`. */
  private addCount(from: number) {
    const bar = this.score.measures.findLast((m) => m.start <= from + EPS)!;
    for (let i = 0; i < bar.beats; i++) {
      this.queue.push({ at: this.filledTo + i * bar.beat, kind: 'count', n: i + 1 });
    }
    this.filledTo += bar.beats * bar.beat;
  }

  /** Lays one pass of music, from `from` to the end of the region, onto the timeline. */
  private fill(from?: number) {
    const { start, end, loop } = this.opts.region();
    const begin = from ?? start;
    // No `from` means the loop has come round again.
    if (from === undefined && this.countIn) this.addCount(begin);
    const offset = this.filledTo - begin;
    const inside = (q: number) => q >= begin - EPS && q < end - EPS;
    const items: Item[] = [];

    this.score.events.forEach((e, index) => {
      if (inside(e.onset)) items.push({ at: e.onset + offset, kind: 'event', index });
    });
    this.score.measures.forEach((m, i) => {
      // A short first bar is a pickup: its beats count back from the barline.
      const full = m.beats * m.beat;
      const shift = i === 0 && m.length < full - EPS ? full - m.length : 0;
      for (let b = 0; b * m.beat - shift < m.length - EPS; b++) {
        const q = m.start + b * m.beat - shift;
        if (q >= m.start - EPS && inside(q)) items.push({ at: q + offset, kind: 'click', accent: b === 0 });
      }
    });
    items.sort((a, b) => a.at - b.at);
    this.queue.push(...items);
    this.filledTo += Math.max(end - begin, 0.01);
    if (!loop) {
      this.finished = true;
      this.queue.push({ at: this.filledTo, kind: 'end' });
    }
  }

  private schedule() {
    const horizon = this.ctx!.currentTime + LOOKAHEAD;
    for (;;) {
      if (!this.queue.length) {
        if (this.finished || this.timeOf(this.filledTo) > horizon) return;
        this.fill();
        continue;
      }
      const item = this.queue[0];
      const time = this.timeOf(item.at);
      if (time > horizon) return;
      this.queue.shift();
      if (item.kind === 'click') {
        if (this.metronome) this.click(time, item.accent);
        continue;
      }
      if (item.kind === 'count') this.click(time, item.n === 1);
      if (item.kind === 'event' && this.sound) {
        for (const n of this.score.events[item.index].notes) {
          this.tone(midi(n.pitch), time, (n.duration * 60) / this.bpm);
        }
      }
      this.visuals.push({ time, item });
    }
  }

  private click(time: number, accent: boolean) {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = accent ? 1760 : 1175;
    gain.gain.setValueAtTime(accent ? 0.35 : 0.22, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.05);
    osc.connect(gain).connect(this.master!);
    osc.start(time);
    osc.stop(time + 0.06);
  }

  /** A plain bowed sound: bright wave, softened, with a slow start and a little vibrato. */
  private tone(note: number, time: number, length: number) {
    const ctx = this.ctx!;
    const freq = 440 * 2 ** ((note - 69) / 12);
    const end = time + Math.max(0.08, length * 0.94);
    const attack = Math.min(0.05, length / 4);

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = freq;
    const vibrato = ctx.createOscillator();
    vibrato.frequency.value = 5.4;
    const depth = ctx.createGain();
    depth.gain.setValueAtTime(0, time);
    depth.gain.linearRampToValueAtTime(freq * 0.004, time + 0.45);
    vibrato.connect(depth).connect(osc.frequency);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = Math.min(6000, freq * 4);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(0.16, time + attack);
    gain.gain.setValueAtTime(0.16, Math.max(time + attack, end - 0.05));
    gain.gain.linearRampToValueAtTime(0, end);

    osc.connect(filter).connect(gain).connect(this.master!);
    for (const o of [osc, vibrato]) {
      o.start(time);
      o.stop(end + 0.02);
    }
  }
}
