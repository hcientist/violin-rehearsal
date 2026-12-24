/** Works out where a written pitch is played on a violin in standard tuning. */

export interface Pitch {
  step: string; // C..B
  alter: number;
  octave: number;
}

/** Fingering printed in the file itself. MusicXML numbers strings from the top: 1 = E. */
export interface Hint {
  string?: number;
  finger?: number;
}

export interface Fingering {
  /** 0 = G, 1 = D, 2 = A, 3 = E */
  string: number;
  /** 0 = open */
  finger: number;
  /** Hand position; 1 = first position */
  position: number;
  /** Semitones above the open string */
  semitones: number;
  /** Low or high placement of the finger. Only used in first position. */
  mark: '' | 'L' | 'H';
}

export const STRINGS = ['G', 'D', 'A', 'E'] as const;

const STEPS = 'CDEFGAB';
const STEP_SEMITONES = [0, 2, 4, 5, 7, 9, 11];
const OPEN: Pitch[] = [
  { step: 'G', alter: 0, octave: 3 },
  { step: 'D', alter: 0, octave: 4 },
  { step: 'A', alter: 0, octave: 4 },
  { step: 'E', alter: 0, octave: 5 },
];
/** End of a normal fingerboard. */
const MAX_SEMITONES = 28;

const diatonic = (p: Pitch) => p.octave * 7 + STEPS.indexOf(p.step);

export const midi = (p: Pitch) =>
  (p.octave + 1) * 12 + STEP_SEMITONES[STEPS.indexOf(p.step)] + p.alter;

export const LOWEST = midi(OPEN[0]);

const ACCIDENTAL: Record<string, string> = { '-2': '𝄫', '-1': '♭', '0': '', '1': '♯', '2': '𝄪' };
export const pitchName = (p: Pitch) => p.step + (ACCIDENTAL[p.alter] ?? '');

function onString(p: Pitch, string: number, finger?: number): Fingering | null {
  const semitones = midi(p) - midi(OPEN[string]);
  if (semitones < 0 || semitones > MAX_SEMITONES) return null;
  if (semitones === 0) return { string, finger: 0, position: 1, semitones, mark: '' };

  // Fingers follow letter names, so F and F♯ on the D string are both 2nd finger.
  const steps = Math.max(1, diatonic(p) - diatonic(OPEN[string]));
  if (finger) {
    const position = Math.max(1, steps - finger + 1);
    return { string, finger, position, semitones, mark: position === 1 ? mark(finger, semitones) : '' };
  }
  if (steps <= 4) return { string, finger: steps, position: 1, semitones, mark: mark(steps, semitones) };

  // Past first position, use the odd positions (3rd, 5th, 7th…), as most methods teach.
  let position = 3;
  while (steps - position + 1 > 4) position += 2;
  return { string, finger: steps - position + 1, position, semitones, mark: '' };
}

function mark(finger: number, semitones: number): Fingering['mark'] {
  // 2nd finger has two equally common spots, so it is always labelled.
  if (finger === 2) return semitones <= 3 ? 'L' : 'H';
  const usual = { 1: 2, 3: 5, 4: 7 }[finger]!;
  return semitones < usual ? 'L' : semitones > usual ? 'H' : '';
}

/** Fingers every note sounding together. A null entry is outside the violin's range. */
export function fingerNotes(
  notes: { pitch: Pitch; hint?: Hint }[],
  { avoidOpen = false } = {},
): (Fingering | null)[] {
  const result: (Fingering | null)[] = notes.map(() => null);
  const used = new Set<number>();
  // Highest note first, so each takes the highest string it can and leaves room below.
  const order = notes.map((_, i) => i).sort((a, b) => midi(notes[b].pitch) - midi(notes[a].pitch));

  for (const i of order) {
    const { pitch, hint } = notes[i];
    const options = [3, 2, 1, 0]
      .filter((s) => !used.has(s))
      .map((s) => onString(pitch, s))
      .filter((f) => f !== null);

    const chosen =
      fromHint(pitch, hint, options) ??
      (avoidOpen && options[0]?.finger === 0 ? options.find((f) => f.finger === 4) : undefined) ??
      options[0] ??
      null;
    if (chosen) used.add(chosen.string);
    result[i] = chosen;
  }

  // The hand can only be in one place: if a double stop needs a higher position, move all of it.
  const position = Math.max(...result.map((f) => f?.position ?? 1));
  if (position === 1) return result;
  return result.map((f, i) => {
    if (!f || f.finger === 0 || f.position === position || notes[i].hint) return f;
    const finger = f.finger + f.position - position;
    return finger >= 1 && finger <= 4 ? onString(notes[i].pitch, f.string, finger) : f;
  });
}

function fromHint(pitch: Pitch, hint: Hint | undefined, options: Fingering[]) {
  if (!hint) return null;
  const { string, finger } = hint;
  if (string && string >= 1 && string <= 4) {
    const f = onString(pitch, 4 - string, finger);
    // An open string can't be fingered, and a fingered note can't be open.
    if (f && (finger === undefined || f.finger === finger)) return f;
  }
  return finger === undefined ? null : options.find((f) => f.finger === finger);
}

const ORDINAL = ['', '1st', '2nd', '3rd', '4th'];
export const ordinal = (n: number) => ORDINAL[n] ?? `${n}th`;

export function describe(f: Fingering): string {
  if (f.finger === 0) return `Open ${STRINGS[f.string]} string`;
  const placement = f.mark === 'L' ? 'Low ' : f.mark === 'H' ? 'High ' : '';
  return `${placement}${ordinal(f.finger)} finger on ${STRINGS[f.string]}`;
}
