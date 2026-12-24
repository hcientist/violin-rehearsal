import { strFromU8, unzipSync } from 'fflate';
import type { Hint, Pitch } from './fingering';

export interface ScoreNote {
  /** Ids of every notehead for this note, including ones it is tied to. */
  ids: string[];
  pitch: Pitch;
  hint?: Hint;
  duration: number;
}

/** One moment where the player starts something new. Times are in quarter notes. */
export interface ScoreEvent {
  onset: number;
  duration: number;
  measure: number;
  notes: ScoreNote[];
}

export interface Measure {
  number: string;
  start: number;
  length: number;
  /** Length of one beat in quarter notes, and beats in a full bar. */
  beat: number;
  beats: number;
}

export interface Score {
  title: string;
  /** The chosen part only, with an id on every note. */
  xml: string;
  parts: { id: string; name: string }[];
  partId: string;
  events: ScoreEvent[];
  measures: Measure[];
  tempo: number | null;
  hasRepeats: boolean;
}

/** Decodes a .musicxml or compressed .mxl file to MusicXML text. */
export function decodeFile(data: Uint8Array): string {
  if (data[0] === 0x50 && data[1] === 0x4b) {
    const files = unzipSync(data);
    const container = files['META-INF/container.xml'];
    const listed = container && /full-path\s*=\s*["']([^"']+)["']/.exec(strFromU8(container))?.[1];
    const name =
      listed && files[listed]
        ? listed
        : Object.keys(files).find((n) => !n.startsWith('META-INF') && /\.(musicxml|xml)$/i.test(n));
    if (!name) throw new Error('This .mxl file has no score inside it.');
    return decodeText(files[name]);
  }
  return decodeText(data);
}

function decodeText(data: Uint8Array): string {
  const utf16 = (data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0xfe && data[1] === 0xff);
  return new TextDecoder(utf16 ? (data[0] === 0xff ? 'utf-16le' : 'utf-16be') : 'utf-8').decode(data);
}

const child = (el: Element, tag: string) => [...el.children].find((c) => c.tagName === tag);
const text = (el: Element | undefined | null, tag: string) =>
  (el && child(el, tag)?.textContent?.trim()) || undefined;
const num = (el: Element | undefined | null, tag: string) => {
  const t = text(el, tag);
  const n = t === undefined ? NaN : Number(t);
  return Number.isFinite(n) ? n : undefined;
};

export function parseScore(source: string, wantedPart?: string): Score {
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  const root = doc.documentElement;
  if (root.tagName === 'score-timewise') {
    throw new Error('This file uses the rare "timewise" layout. Export it again as partwise MusicXML.');
  }
  if (doc.querySelector('parsererror') || root.tagName !== 'score-partwise') {
    throw new Error('This isn’t a MusicXML score. Look for a file ending in .musicxml, .xml or .mxl.');
  }

  const partEls = [...root.children].filter((c) => c.tagName === 'part');
  const parts = partEls.map((p, i) => {
    const id = p.getAttribute('id') ?? '';
    const info = [...doc.querySelectorAll('part-list > score-part')].find((s) => s.getAttribute('id') === id);
    return { id, name: text(info, 'part-name') ?? `Part ${i + 1}` };
  });
  if (!parts.length) throw new Error('This score has no parts in it.');

  const part =
    partEls.find((p) => p.getAttribute('id') === wantedPart) ??
    partEls[Math.max(0, parts.findIndex((p) => /violin|vln/i.test(p.name)))];
  const partId = part.getAttribute('id') ?? '';

  const { events, measures, tempo } = readPart(part);
  if (!events.length) throw new Error('This part has no notes to play.');

  const hasRepeats = part.querySelector('repeat, ending, sound[dacapo], sound[dalsegno]') !== null;
  const title =
    text(child(root, 'work'), 'work-title') ?? text(root, 'movement-title') ?? 'Untitled score';

  for (const p of partEls) if (p !== part) p.remove();
  for (const p of doc.querySelectorAll('part-list > *')) {
    if (p.getAttribute('id') !== partId) p.remove();
  }
  // With one part on the page, its name beside the staff only takes up room.
  for (const p of doc.querySelectorAll('part-name, part-abbreviation')) p.textContent = '';
  for (const p of doc.querySelectorAll('part-name-display, part-abbreviation-display')) p.remove();

  return {
    title,
    xml: new XMLSerializer().serializeToString(doc),
    parts,
    partId,
    events,
    measures,
    tempo,
    hasRepeats,
  };
}

function readPart(part: Element) {
  const measures: Measure[] = [];
  const byOnset = new Map<number, ScoreEvent>();
  const openTies = new Map<string, ScoreNote & { onset: number }>();
  let divisions = 1;
  let beats = 4;
  let beatType = 4;
  let tempo: number | null = null;
  let start = 0;
  let nextId = 0;
  // Rounding keeps triplet onsets from different voices equal.
  const round = (n: number) => Math.round(n * 1e5) / 1e5;

  [...part.children].filter((c) => c.tagName === 'measure').forEach((measureEl, m) => {
    let pos = 0;
    let end = 0;
    let lastOnset = 0;

    for (const el of measureEl.children) {
      if (el.tagName === 'attributes') {
        divisions = num(el, 'divisions') || divisions;
        const time = child(el, 'time');
        // "3+2" style beats are added up.
        const b = text(time, 'beats')?.split('+').reduce((sum, n) => sum + Number(n), 0);
        if (b) beats = b;
        beatType = num(time, 'beat-type') || beatType;
      } else if (el.tagName === 'sound' || el.tagName === 'direction') {
        const sound = el.tagName === 'sound' ? el : child(el, 'sound');
        const t = Number(sound?.getAttribute('tempo'));
        if (t > 0) tempo ??= t;
      } else if (el.tagName === 'backup') {
        pos = Math.max(0, pos - (num(el, 'duration') ?? 0) / divisions);
      } else if (el.tagName === 'forward') {
        pos += (num(el, 'duration') ?? 0) / divisions;
        end = Math.max(end, pos);
      } else if (el.tagName === 'note') {
        const id = `n${nextId++}`;
        el.setAttribute('id', id);
        if (child(el, 'grace') || child(el, 'cue')) {
          if (child(el, 'cue') && !child(el, 'chord')) pos += (num(el, 'duration') ?? 0) / divisions;
          continue;
        }
        const duration = (num(el, 'duration') ?? 0) / divisions;
        const isChord = !!child(el, 'chord');
        const at = isChord ? lastOnset : pos;
        if (!isChord) {
          lastOnset = pos;
          pos += duration;
          end = Math.max(end, pos);
        }
        const pitchEl = child(el, 'pitch');
        // On a piano-style part, only the top staff is a melody a violin could take.
        if (!pitchEl || (num(el, 'staff') ?? 1) > 1) continue;
        addNote(el, pitchEl, id, round(start + at), duration, m);
      }
    }
    const beat = 4 / beatType;
    const length = end || beats * beat;
    measures.push({ number: measureEl.getAttribute('number') ?? `${m + 1}`, start: round(start), length, beat, beats });
    start += length;
  });

  function addNote(el: Element, pitchEl: Element, id: string, onset: number, duration: number, m: number) {
    const pitch: Pitch = {
      step: text(pitchEl, 'step') ?? 'C',
      alter: num(pitchEl, 'alter') ?? 0,
      octave: num(pitchEl, 'octave') ?? 4,
    };
    const ties = [...el.children].filter((c) => c.tagName === 'tie').map((t) => t.getAttribute('type'));
    const key = `${pitch.step}${pitch.alter}/${pitch.octave}`;

    const held = ties.includes('stop') ? openTies.get(key) : undefined;
    if (held && Math.abs(held.onset + held.duration - onset) < 1e-3) {
      held.ids.push(id);
      held.duration += duration;
      if (!ties.includes('start')) openTies.delete(key);
      return;
    }

    const note = { ids: [id], pitch, hint: readHint(el), duration, onset };
    if (ties.includes('start')) openTies.set(key, note);
    let event = byOnset.get(onset);
    if (!event) byOnset.set(onset, (event = { onset, duration: 0, measure: m, notes: [] }));
    event.notes.push(note);
  }

  const events = [...byOnset.values()].sort((a, b) => a.onset - b.onset);
  for (const e of events) e.duration = Math.max(...e.notes.map((n) => n.duration));
  return { events, measures, tempo };
}

function readHint(note: Element): Hint | undefined {
  const technical = note.querySelector('notations > technical');
  if (!technical) return undefined;
  if (child(technical, 'open-string')) return { finger: 0 };
  const string = num(technical, 'string');
  const finger = num(technical, 'fingering');
  return string === undefined && finger === undefined ? undefined : { string, finger };
}

/**
 * The stretch of time a run of events covers. It widens to the barline at either end, so rests
 * are kept and a looped bar stays in time.
 */
export function span({ events, measures }: Pick<Score, 'events' | 'measures'>, from: number, to: number) {
  const first = events[from];
  const last = events[to];
  const next = events[to + 1];
  const bar = measures[last.measure];
  const startsBar = events[from - 1]?.measure !== first.measure;
  return {
    start: startsBar ? measures[first.measure].start : first.onset,
    end:
      next && next.measure === last.measure
        ? next.onset
        : Math.max(bar.start + bar.length, last.onset + last.duration),
  };
}

/** First and last event of the bar containing an event. */
export function barAround(events: ScoreEvent[], index: number) {
  const m = events[index].measure;
  return { from: events.findIndex((e) => e.measure === m), to: events.findLastIndex((e) => e.measure === m) };
}
