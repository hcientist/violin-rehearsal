/** Hears which note is being played, using the microphone. Nothing is recorded or sent. */

export interface Heard {
  /** Milliseconds */
  time: number;
  /** MIDI note number with a fractional part, or null when no clear note is sounding. */
  pitch: number | null;
  /** Loudness, 0 to 1 */
  level: number;
}

const LOWEST_HZ = 170; // a little under the open G string
const HIGHEST_HZ = 4000;
const CLARITY = 0.15; // lower is stricter
const QUIET = 0.005;

/** Finds the pitch of a sound with the YIN method: how far must the wave shift to match itself? */
export function detectPitch(samples: Float32Array, sampleRate: number): number | null {
  const size = samples.length >> 1;
  const longest = Math.min(size, Math.ceil(sampleRate / LOWEST_HZ));
  const shortest = Math.max(2, Math.floor(sampleRate / HIGHEST_HZ));
  const mismatch = new Float32Array(longest + 1);
  mismatch[0] = 1;
  let total = 0;
  for (let shift = 1; shift <= longest; shift++) {
    let sum = 0;
    for (let i = 0; i < size; i++) {
      const d = samples[i] - samples[i + shift];
      sum += d * d;
    }
    total += sum;
    mismatch[shift] = total ? (sum * shift) / total : 1;
  }

  for (let shift = shortest; shift < longest; shift++) {
    if (mismatch[shift] >= CLARITY) continue;
    while (shift + 1 < longest && mismatch[shift + 1] < mismatch[shift]) shift++;
    // The true period usually falls between two samples; fit a curve to find it.
    const [a, b, c] = [mismatch[shift - 1], mismatch[shift], mismatch[shift + 1]];
    const bend = a - 2 * b + c;
    const period = shift + (bend > 0 ? (a - c) / (2 * bend) : 0);
    return 69 + 12 * Math.log2(sampleRate / period / 440);
  }
  return null;
}

/** How far off, in semitones, still counts as the right note. */
export const TOLERANCE = 0.4;
const HOLD_MS = 90;
const GAP_MS = 40;

/**
 * Decides when the expected note has been played. A repeated note needs a fresh stroke, so one
 * long bow can't run through several notes of the same pitch.
 */
export class NoteGate {
  /** True while waiting for the previous stroke to end. */
  needsNewStroke = false;
  private targets: number[] = [];
  private accepted: number | null = null;
  private since: number | null = null;
  private lastMatch = 0;
  private awaySince: number | null = null;
  private peak = 0;
  private low = Infinity;

  expect(targets: number[]) {
    this.targets = targets;
    this.needsNewStroke = this.accepted !== null && targets.some((t) => Math.abs(t - this.accepted!) < 0.5);
    this.since = null;
    this.awaySince = null;
    this.peak = 0;
    this.low = Infinity;
  }

  /** Returns true once, when the expected note has been held long enough to be sure. */
  hear({ time, pitch, level }: Heard): boolean {
    const match = pitch === null ? undefined : this.targets.find((t) => Math.abs(t - pitch) <= TOLERANCE);

    if (this.needsNewStroke) {
      if (!this.strokeEnded(time, match !== undefined, level)) return false;
      this.needsNewStroke = false;
    }
    if (match === undefined) {
      if (time - this.lastMatch > GAP_MS) this.since = null;
      return false;
    }
    this.lastMatch = time;
    this.since ??= time;
    if (time - this.since < HOLD_MS) return false;
    this.accepted = match;
    this.since = null;
    return true;
  }

  /** The note stopped, or its loudness dipped and came back, as it does when the bow turns. */
  private strokeEnded(time: number, matching: boolean, level: number) {
    if (matching) this.awaySince = null;
    else if (time - (this.awaySince ??= time) >= GAP_MS) return true;

    this.peak = Math.max(this.peak, level);
    if (level < this.peak * 0.55) this.low = Math.min(this.low, level);
    return level > this.low * 1.4 && level > this.peak * 0.25;
  }
}

export class Microphone {
  private stream?: MediaStream;
  private ctx?: AudioContext;
  private frame = 0;
  private closed = false;

  /** Asks for the microphone, then reports what it hears many times a second. */
  async open(onHeard: (heard: Heard) => void, onLost: () => void) {
    if (!navigator.mediaDevices) {
      throw new Error('This browser only allows the microphone on secure (https) pages.');
    }
    let stream: MediaStream;
    try {
      // Clean-up meant for phone calls treats a violin as noise, so ask for the plain signal.
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
    } catch (e) {
      const { name } = e as DOMException;
      throw new Error(
        name === 'NotAllowedError'
          ? 'The microphone is blocked. Allow it for this page in your browser’s site settings, then try again.'
          : name === 'NotFoundError'
            ? 'No microphone was found. Connect one, then try again.'
            : 'The microphone couldn’t be started. Another app may be using it.',
      );
    }
    this.stream = stream;
    if (this.closed) return this.close();

    const ctx = (this.ctx = new AudioContext());
    void ctx.resume();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = ctx.sampleRate > 50000 ? 4096 : 2048;
    ctx.createMediaStreamSource(stream).connect(analyser);
    stream.getAudioTracks()[0].addEventListener('ended', () => !this.closed && onLost());

    const samples = new Float32Array(analyser.fftSize);
    const listen = () => {
      this.frame = requestAnimationFrame(listen);
      analyser.getFloatTimeDomainData(samples);
      // Loudness of the newest part only, so a quick turn of the bow still shows.
      const recent = samples.subarray(samples.length >> 1);
      const level = Math.sqrt(recent.reduce((sum, s) => sum + s * s, 0) / recent.length);
      onHeard({
        time: performance.now(),
        pitch: level < QUIET ? null : detectPitch(samples, ctx.sampleRate),
        level,
      });
    };
    this.frame = requestAnimationFrame(listen);
  }

  close() {
    this.closed = true;
    cancelAnimationFrame(this.frame);
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close();
  }
}
