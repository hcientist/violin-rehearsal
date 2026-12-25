import { describe, expect, it } from 'vitest';
import { NoteGate, detectPitch } from './listen';

const RATE = 48000;
const saw = (note: number) => {
  const hz = 440 * 2 ** ((note - 69) / 12);
  // The first few harmonics of a bowed string, at arbitrary phases.
  return Float32Array.from({ length: 2048 }, (_, i) =>
    [1, 2, 3, 4, 5].reduce((sum, h) => sum + (0.2 / h) * Math.sin((2 * Math.PI * hz * h * i) / RATE + h), 0),
  );
};

describe('detectPitch', () => {
  it.each([55, 57, 62, 66, 69, 76, 83, 88])('hears MIDI note %i', (n) => {
    expect(Math.abs(detectPitch(saw(n), RATE)! - n)).toBeLessThan(0.1);
  });
  it('hears a note played a quarter tone flat', () => {
    expect(Math.abs(detectPitch(saw(65.5), RATE)! - 65.5)).toBeLessThan(0.1);
  });
  it('ignores silence and noise', () => {
    expect(detectPitch(new Float32Array(2048), RATE)).toBeNull();
    let seed = 1;
    const noise = Float32Array.from({ length: 2048 }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5);
    expect(detectPitch(noise, RATE)).toBeNull();
  });
});

describe('NoteGate', () => {
  /** Plays [pitch, ms, level] pieces at 60 frames a second; counts accepted notes. */
  const run = (targets: number[][], sound: [number | null, number, number][]) => {
    const gate = new NoteGate();
    let done = 0;
    let time = 0;
    gate.expect(targets[0]);
    for (const [pitch, ms, level] of sound) {
      for (const end = time + ms; time < end; time += 1000 / 60) {
        if (done < targets.length && gate.hear({ time, pitch, level }) && ++done < targets.length) gate.expect(targets[done]);
      }
    }
    return done;
  };

  it('accepts the right note and ignores wrong ones', () => {
    expect(run([[66]], [[66.2, 200, 0.1]])).toBe(1);
    expect(run([[66]], [[65, 500, 0.1], [66.6, 500, 0.1], [54, 500, 0.1]])).toBe(0);
  });
  it('ignores a note that is only passed through', () => {
    expect(run([[66]], [[64, 200, 0.1], [66, 50, 0.1], [68, 200, 0.1]])).toBe(0);
  });
  it('moves straight on between different notes', () => {
    expect(run([[66], [69], [62]], [[66, 200, 0.1], [69, 200, 0.1], [62, 200, 0.1]])).toBe(3);
  });
  it('does not count one long bow as several notes', () => {
    expect(run([[66], [66], [66]], [[66, 3000, 0.1]])).toBe(1);
  });
  it('counts repeated notes separated by a bow change or a stop', () => {
    expect(run([[66], [66]], [[66, 300, 0.1], [66, 50, 0.03], [66, 300, 0.1]])).toBe(2);
    expect(run([[66], [66]], [[66, 300, 0.1], [null, 80, 0], [66, 300, 0.1]])).toBe(2);
  });
  it('does not count a note dying away', () => {
    expect(run([[66], [66]], [[66, 300, 0.1], [66, 300, 0.05], [66, 300, 0.02], [66, 300, 0.01]])).toBe(1);
  });
});
