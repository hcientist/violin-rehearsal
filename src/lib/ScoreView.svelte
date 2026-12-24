<script lang="ts" module>
  import type { VerovioToolkit } from 'verovio/esm';

  // One engraver for the whole app. It's several megabytes, so it loads separately from the page.
  let engraver: Promise<VerovioToolkit> | undefined;
  const getEngraver = () =>
    (engraver ??= Promise.all([import('verovio/wasm'), import('verovio/esm')]).then(
      async ([wasm, esm]) => new esm.VerovioToolkit(await wasm.default()),
    ));
</script>

<script lang="ts">
  import { STRINGS, type Fingering } from './fingering';
  import type { Score } from './musicxml';

  interface Props {
    score: Score;
    tabs: (Fingering | null)[][];
    current: number;
    selection: { from: number; to: number } | null;
    looping: boolean;
    zoom: number;
    onseek: (index: number) => void;
    onselect: (from: number, to: number) => void;
    onerror: (message: string) => void;
  }
  let { score, tabs, current, selection, looping, zoom, onseek, onselect, onerror }: Props = $props();

  const LINE_GAP = 17;
  const LANE = LINE_GAP * 3;
  const LANE_OFFSET = 26; // from the lowest ink of the staff to the E line
  const GUTTER = 26; // room for string names

  interface Row {
    top: number;
    lane: number;
    bottom: number;
    left: number;
    right: number;
    bars: number[];
  }

  let paper: HTMLDivElement;
  let engraving: HTMLDivElement;
  let width = $state(0);
  let ready = $state(false);
  let rows = $state.raw<Row[]>([]);
  let places = $state.raw<{ row: number; x: number }[]>([]);

  $effect(() => {
    const { xml } = score;
    const w = width;
    const scale = zoom;
    if (!w) return;
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const toolkit = await getEngraver();
        if (stale) return;
        toolkit.setOptions({
          scale,
          pageWidth: Math.round(((w - GUTTER) * 100) / scale),
          pageHeight: 60000,
          adjustPageHeight: true,
          pageMarginLeft: 0,
          pageMarginRight: 20,
          pageMarginTop: 60,
          pageMarginBottom: 0,
          breaks: 'auto',
          header: 'none',
          footer: 'none',
          spacingStaff: 8,
        });
        if (!toolkit.loadData(xml)) throw new Error();
        let svg = '';
        for (let p = 1; p <= toolkit.getPageCount(); p++) svg += toolkit.renderToSVG(p);
        engraving.innerHTML = svg;
        measure();
        ready = true;
      } catch {
        if (!stale) onerror('The notes in this score can’t be drawn. The file may be damaged.');
      }
    }, 60);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  });

  /** Opens a gap under each system for the string lines, then records where everything landed. */
  function measure() {
    const newRows: Row[] = [];
    const systems: Element[] = [];
    for (const svg of engraving.querySelectorAll<SVGSVGElement>(':scope > svg')) {
      const inPage = [...svg.querySelectorAll<SVGGElement>('g.system')];
      const extra = LANE_OFFSET + LANE + 22;
      const height = svg.getBoundingClientRect().height;
      // Verovio draws in an inner coordinate space; convert screen pixels to it.
      inPage.forEach((g, i) => {
        const unit = g.getScreenCTM()!.d;
        g.setAttribute('transform', `translate(0 ${(i * extra) / unit})`);
        systems.push(g);
      });
      svg.style.height = `${height}px`;
      svg.style.marginBottom = `${inPage.length * extra}px`;
    }
    const origin = paper.getBoundingClientRect();
    for (const g of systems) {
      const box = g.getBoundingClientRect();
      const staves = [...g.querySelectorAll('g.staff')].map((s) => s.getBoundingClientRect());
      const lane = box.bottom - origin.top + LANE_OFFSET;
      newRows.push({
        top: Math.min(...staves.map((s) => s.top)) - origin.top,
        lane,
        bottom: lane + LANE,
        left: staves[0].left - origin.left,
        right: box.right - origin.left,
        bars: [...g.querySelectorAll('g.barLine')].map((b) => b.getBoundingClientRect().right - origin.left),
      });
    }
    let last = { row: 0, x: 0 };
    places = score.events.map((e) => {
      const el = document.getElementById(e.notes[0].ids[0]);
      const head = (el?.querySelector('.notehead') ?? el)?.getBoundingClientRect();
      const system = el?.closest('g.system');
      if (head && system) last = { row: systems.indexOf(system), x: head.left + head.width / 2 - origin.left };
      return last;
    });
    rows = newRows;
  }

  // Colour the current noteheads. The engraving isn't Svelte's, so its classes are set by hand.
  $effect(() => {
    void rows;
    const heads = score.events[current].notes.flatMap((n) => n.ids).map((id) => document.getElementById(id));
    for (const h of heads) h?.classList.add('now');
    return () => heads.forEach((h) => h?.classList.remove('now'));
  });

  // Keep the current line of music in view.
  const currentRow = $derived(places[current]?.row ?? 0);
  $effect(() => {
    const row = rows[currentRow];
    if (!row) return;
    // On narrow screens the violin sits above the score instead of beside it.
    const stage = document.querySelector('.stage')?.getBoundingClientRect();
    const covered = stage && stage.right > paper.getBoundingClientRect().left ? stage.bottom : 0;
    const floor = document.querySelector('.controls')?.getBoundingClientRect().top ?? innerHeight;
    const top = paper.getBoundingClientRect().top;
    if (top + row.top >= Math.max(0, covered) - 1 && top + row.bottom + 10 <= floor) return;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    scrollTo({ top: scrollY + top + row.top - covered - 12, behavior: calm ? 'auto' : 'smooth' });
  });

  const washes = $derived.by(() => {
    if (!selection || !places.length) return [];
    const { from, to } = selection;
    return rows.flatMap((row, r) => {
      const inside = places.map((p, i) => ({ ...p, i })).filter((p) => p.row === r && p.i >= from && p.i <= to);
      if (!inside.length) return [];
      const first = inside[0];
      const last = inside[inside.length - 1];
      const after = places[last.i + 1];
      const left = first.x - 18;
      // Stop at the barline when the next note is in another bar.
      const bar = row.bars.find((x) => x > last.x);
      const right = Math.min(after?.row === r ? after.x - 18 : row.right, bar ?? row.right, row.right);
      return [{ left, top: row.top - 6, width: right - left, height: row.bottom - row.top + 20 }];
    });
  });

  /** The coloured column that follows the music. */
  const beam = $derived.by(() => {
    const place = places[current];
    const row = place && rows[place.row];
    return row ? { x: place.x, top: row.top - 6, height: row.bottom - row.top + 20 } : null;
  });

  function nearest(e: PointerEvent) {
    const box = paper.getBoundingClientRect();
    const px = e.clientX - box.left;
    const py = e.clientY - box.top;
    const away = (r: Row) => Math.max(r.top - py, py - r.bottom, 0);
    const row = rows.reduce((best, r, i) => (away(r) < away(rows[best]) ? i : best), 0);
    let found = -1;
    places.forEach((p, i) => {
      if (p.row === row && (found < 0 || Math.abs(p.x - px) < Math.abs(places[found].x - px))) found = i;
    });
    return found;
  }

  let drag: { start: number; moved: boolean } | null = null;

  function down(e: PointerEvent) {
    if (e.button !== 0 || !rows.length) return;
    const start = nearest(e);
    if (start < 0) return;
    drag = { start, moved: false };
    paper.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    if (!drag) return;
    const at = nearest(e);
    if (at < 0 || (at === drag.start && !drag.moved)) return;
    drag.moved = true;
    onselect(Math.min(drag.start, at), Math.max(drag.start, at));
  }
  function up() {
    if (drag && !drag.moved) onseek(drag.start);
    drag = null;
  }

  const label = (f: Fingering | null) => (f ? `${f.mark}${f.finger}` : '×');
</script>

<!-- Mouse and touch are a shortcut here; every action has a key and a button. -->
<div
  class="paper"
  role="img"
  aria-label="Score of {score.title} with string and finger numbers"
  bind:this={paper}
  bind:clientWidth={width}
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={() => (drag = null)}
>
  {#each washes as w}
    <div
      class={['wash', { off: !looping }]}
      style="left:{w.left}px;top:{w.top}px;width:{w.width}px;height:{w.height}px"
    ></div>
  {/each}
  {#if beam}
    <div class="beam" style="left:{beam.x - 17}px;top:{beam.top}px;height:{beam.height}px"></div>
  {/if}
  <div class="engraving" style="padding-left:{GUTTER}px" bind:this={engraving}></div>
  {#if !ready}<p class="wait">Drawing the score…</p>{/if}
  <svg class="tabs" aria-hidden="true">
    {#each rows as row}
      {#each STRINGS as name, s}
        {const y = $derived(row.lane + (3 - s) * LINE_GAP)}
        <line x1={row.left} x2={row.right} y1={y} y2={y} class="string" />
        <text x={row.left - 13} {y} class="string-name">{name}</text>
      {/each}
      {#each row.bars as x}
        <line x1={x} x2={x} y1={row.lane} y2={row.bottom} class="string" />
      {/each}
    {/each}
    {#each places as place, i}
      {const row = $derived(rows[place.row])}
      {#if row}
        {#each tabs[i] ?? [] as f}
          {const y = $derived(row.lane + (3 - (f?.string ?? 0)) * LINE_GAP)}
          {const text = $derived(label(f))}
          {const w = $derived(10 + text.length * 8.5)}
          <g class={['mark', { now: i === current }]}>
            <rect x={place.x - w / 2} y={y - 9} width={w} height="18" rx="9" />
            <text x={place.x} {y}>{text}</text>
            {#if f && f.position > 1}
              <text class="position" x={place.x} y={row.bottom + 17}>pos {f.position}</text>
            {/if}
          </g>
        {/each}
      {/if}
    {/each}
  </svg>
</div>

<style>
  .paper {
    position: relative;
    touch-action: pan-y;
    user-select: none;
    -webkit-user-select: none;
    cursor: pointer;
  }
  .engraving {
    position: relative;
    color: var(--slate);
  }
  /* Systems are moved down past the engraver's own page edge, so nothing may clip them. */
  .engraving :global(svg) {
    display: block;
    overflow: visible;
  }
  .engraving :global(.note.now) {
    color: var(--purple);
    fill: var(--purple);
  }
  .engraving :global(.note.now .notehead) {
    stroke: var(--purple);
    stroke-width: 40px;
  }
  .wait {
    padding: 4rem 0;
  }
  .wash {
    position: absolute;
    background: var(--ice);
    border-radius: 6px;
  }
  .wash.off {
    background: none;
    box-shadow: inset 0 0 0 2px var(--teal);
  }
  .beam {
    position: absolute;
    width: 34px;
    border-radius: 6px;
    background: color-mix(in srgb, var(--purple) 24%, transparent);
  }
  .tabs {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
    pointer-events: none;
  }
  .string {
    stroke: var(--rule);
    stroke-width: 1;
  }
  text {
    text-anchor: middle;
    dominant-baseline: central;
    fill: var(--slate);
  }
  .string-name {
    font-size: 13px;
    font-weight: 600;
  }
  .mark rect {
    fill: var(--gold);
  }
  .mark text {
    font-size: 16px;
    font-weight: 700;
  }
  .mark .position {
    font-size: 12px;
    font-weight: 500;
  }
  .mark.now rect {
    fill: var(--purple);
  }
  .mark.now text:not(.position) {
    fill: var(--gold);
  }
</style>
