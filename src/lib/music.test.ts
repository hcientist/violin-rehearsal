import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { describe as group, expect, it } from 'vitest';
import { fingerNotes, type Hint, type Pitch } from './fingering';
import { barAround, decodeFile, parseScore, span } from './musicxml';

const pitch = (s: string): Pitch => {
  const [, step, acc, octave] = /^([A-G])([#b]?)(\d)$/.exec(s)!;
  return { step, alter: acc === '#' ? 1 : acc === 'b' ? -1 : 0, octave: Number(octave) };
};
/** "D H2" = high 2nd finger on D; "E 1 p3" = 1st finger, 3rd position. */
const finger = (s: string, opts = {}, hint?: Hint) => {
  const [f] = fingerNotes([{ pitch: pitch(s), hint }], opts);
  return f && `${'GDAE'[f.string]} ${f.mark}${f.finger}${f.position > 1 ? ` p${f.position}` : ''}`;
};

group('fingering', () => {
  it.each([
    ['G3', 'G 0'], ['G#3', 'G L1'], ['A3', 'G 1'], ['Bb3', 'G L2'], ['B3', 'G H2'], ['C4', 'G 3'], ['C#4', 'G H3'],
    ['D4', 'D 0'], ['Eb4', 'D L1'], ['E4', 'D 1'], ['F4', 'D L2'], ['F#4', 'D H2'], ['G4', 'D 3'], ['G#4', 'D H3'],
    ['Ab4', 'D L4'], ['A4', 'A 0'], ['E5', 'E 0'], ['B5', 'E 4'], ['C6', 'E 3 p3'], ['D6', 'E 4 p3'], ['E6', 'E 3 p5'],
    ['F#3', null],
  ])('%s is %s', (p, expected) => expect(finger(p)).toBe(expected));

  it('can use 4th finger in place of open strings', () => {
    expect(finger('A4', { avoidOpen: true })).toBe('D 4');
    expect(finger('G3', { avoidOpen: true })).toBe('G 0');
  });

  it('follows fingering printed in the file', () => {
    expect(finger('A4', {}, { string: 3, finger: 4 })).toBe('D 4');
    expect(finger('A4', {}, { finger: 4 })).toBe('D 4');
    expect(finger('G4', {}, { string: 3, finger: 1 })).toBe('D 1 p3');
  });

  it('puts double stops on separate strings', () => {
    const both = fingerNotes([{ pitch: pitch('B4') }, { pitch: pitch('D5') }]);
    expect(both.map((f) => [f?.string, f?.finger, f?.position])).toEqual([[1, 3, 3], [2, 1, 3]]);
  });
});

const example = (name: string) => readFileSync(`examples/jb/${name}.musicxml`, 'utf8');
const wrap = (measures: string) =>
  `<score-partwise><part-list><score-part id="P1"><part-name>Violin</part-name></score-part></part-list><part id="P1">${measures}</part></score-partwise>`;
const note = (step: string, duration: number, extra = '') =>
  `<note>${extra.includes('<chord/>') ? '<chord/>' : ''}<pitch><step>${step}</step><octave>4</octave></pitch><duration>${duration}</duration>${extra.replace('<chord/>', '')}</note>`;

group('MusicXML', () => {
  it('reads Jingle Bells', () => {
    const s = parseScore(example('jingle-bells-melody'));
    expect(s.title).toBe('Jingle Bells');
    expect(s.measures).toHaveLength(16);
    expect(s.measures.every((m) => m.length === 4)).toBe(true);
    expect(s.events.slice(0, 4).map((e) => e.onset)).toEqual([0, 1, 2, 4]);
    expect(barAround(s.events, 4)).toEqual({ from: 3, to: 5 });
    expect(span(s, 3, 5)).toEqual({ start: 4, end: 8 });
    expect(span(s, 4, 4)).toEqual({ start: 5, end: 6 });
  });

  it('keeps only the chosen part', () => {
    const s = parseScore(example('jingle-bells-with-bass'), 'P2');
    expect(s.parts.map((p) => p.name)).toEqual(['Voice', 'Bass']);
    expect(s.partId).toBe('P2');
    expect(s.xml).not.toContain('id="P1"');
  });

  it('joins ties, stacks chords and counts rests', () => {
    const s = parseScore(
      wrap(
        `<measure number="1"><attributes><divisions>1</divisions></attributes><note><rest/><duration>1</duration></note>${note('D', 1)}${note('A', 1, '<chord/>')}${note('G', 2, '<tie type="start"/>')}</measure>` +
          `<measure number="2">${note('G', 1, '<tie type="stop"/>')}${note('E', 3)}</measure>`,
      ),
    );
    expect(s.events.map((e) => [e.onset, e.duration, e.notes.length])).toEqual([[1, 1, 2], [2, 3, 1], [5, 3, 1]]);
    expect(s.events[1].notes[0].ids).toHaveLength(2);
    expect(span(s, 0, 0)).toEqual({ start: 0, end: 2 });
  });

  it('opens compressed .mxl files', () => {
    const mxl = zipSync({
      'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="a.xml"/></rootfiles></container>'),
      'a.xml': strToU8(wrap('')),
    });
    expect(decodeFile(mxl)).toBe(wrap(''));
  });

  it('explains files it cannot read', () => {
    expect(() => parseScore('<html/>')).toThrow(/isn’t a MusicXML/);
    expect(() => parseScore('nope')).toThrow(/isn’t a MusicXML/);
  });
});
