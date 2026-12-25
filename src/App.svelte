<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import sample from '../examples/jb/jingle-bells-melody.musicxml?raw';
  import Fingerboard from './lib/Fingerboard.svelte';
  import ScoreView from './lib/ScoreView.svelte';
  import { describe, fingerNotes, midi, ordinal, pitchName, type Fingering } from './lib/fingering';
  import { Microphone, NoteGate, TOLERANCE, type Heard } from './lib/listen';
  import { loadFile, loadUrl } from './lib/load';
  import { barAround, parseScore, span, type Score } from './lib/musicxml';
  import { Player } from './lib/player';

  const STORE = 'violin-rehearsal';
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem(STORE) ?? '{}');
    } catch {
      return {};
    }
  })();

  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

  let source = $state.raw<string>(sample);
  let score = $state.raw<Score>(parseScore(sample));
  let current = $state(0);
  let selection = $state<{ anchor: number; head: number } | null>(null);
  let looping = $state(false);
  let playing = $state(false);
  let count = $state<number | null>(null);
  let bpm = $state(80);
  let sound = $state<boolean>(saved.sound ?? true);
  let metronome = $state<boolean>(saved.metronome ?? false);
  let countIn = $state<boolean>(saved.countIn ?? true);
  let avoidOpen = $state<boolean>(saved.avoidOpen ?? false);
  let zoom = $state<number>(saved.zoom ?? 50);
  let error = $state('');
  let busy = $state(false);
  let address = $state('');
  let dropping = $state(false);
  let controlsHeight = $state(64);
  let help = $state<HTMLDialogElement>()!;
  let opener = $state<HTMLDialogElement>()!;
  let picker: HTMLInputElement;
  let player: Player;
  let playedFrom = 0;
  let listening = $state(false);
  let hearing = $state('');
  let mic: Microphone | undefined;
  let hearingUntil = 0;
  let praiseUntil = 0;
  const gate = new NoteGate();

  open(saved.source ?? sample, saved.partId, saved.bpm) || open(sample);
  const linked = new URLSearchParams(location.search).get('url');
  if (linked) void fetchScore(linked);

  const range = $derived(
    selection && {
      from: Math.min(selection.anchor, selection.head),
      to: Math.max(selection.anchor, selection.head),
    },
  );
  const tabs = $derived(score.events.map((e) => fingerNotes(e.notes, { avoidOpen })));
  const present = (list: (Fingering | null)[] | undefined) => (list ?? []).filter((f) => f !== null);
  const now = $derived(present(tabs[current]));
  const following = $derived(
    looping && range && current === range.to ? range.from : current + 1,
  );
  const next = $derived(present(tabs[following]));
  const used = $derived(tabs.flatMap(present));
  const outOfRange = $derived(tabs.flat().filter((f) => f === null).length);
  const bar = $derived(score.measures[score.events[current].measure]);
  const names = $derived(score.events[current].notes.map((n) => pitchName(n.pitch)).join(' + '));

  $effect(() => {
    try {
      localStorage.setItem(
        STORE,
        JSON.stringify({ source, partId: score.partId, bpm, sound, metronome, countIn, avoidOpen, zoom }),
      );
    } catch {
      // Storage can be full or blocked. The app works without it.
    }
  });
  $effect(() => {
    document.title = `${score.title} · Violin Rehearsal`;
  });
  $effect(() => {
    void [score, current];
    aim();
  });
  onDestroy(() => {
    player.stop();
    mic?.close();
  });

  function open(xml: string, partId?: string, tempo?: number): boolean {
    let parsed: Score;
    try {
      parsed = parseScore(xml, partId);
    } catch (e) {
      error = (e as Error).message;
      return false;
    }
    untrack(() => player?.stop());
    source = xml;
    score = parsed;
    current = 0;
    selection = null;
    looping = false;
    playing = false;
    error = '';
    bpm = Math.round(clamp(tempo ?? parsed.tempo ?? 80, 20, 240));
    player = new Player(parsed, {
      region: () => {
        const loop = looping && range;
        return { ...span(parsed, loop ? range.from : 0, loop ? range.to : parsed.events.length - 1), loop: !!loop };
      },
      onEvent: (i) => (current = i),
      onCount: (n) => {
        count = n;
        // While counting back into a loop, show its first note so the finger can get ready.
        if (n !== null && looping && range) current = range.from;
      },
      onEnd: () => {
        playing = false;
        current = playedFrom;
      },
    });
    player.sound = sound;
    player.metronome = metronome;
    player.countIn = countIn;
    player.setTempo(bpm);
    return true;
  }

  async function load(work: Promise<string>) {
    busy = true;
    error = '';
    try {
      if (open(await work)) opener?.close();
    } catch (e) {
      error = (e as Error).message;
    }
    busy = false;
  }
  function fetchScore(url: string) {
    return load(loadUrl(url));
  }

  function start(from: number, withCount: boolean) {
    current = from;
    const e = score.events;
    // Starting on a bar's first note includes any rest before it.
    player.play(span(score, from, from).start, withCount);
    playing = e.length > 0;
  }
  function toggle() {
    if (playing) {
      player.stop();
      playing = false;
      return;
    }
    stopListening();
    playedFrom = looping && range ? range.from : current;
    start(playedFrom, countIn);
  }
  /** After the loop changes mid-playback, carry on from a sensible place without a count-in. */
  function resync() {
    if (!playing) return;
    const outside = looping && range && (current < range.from || current > range.to);
    start(outside ? range.from : current, false);
  }

  function seek(index: number) {
    if (playing) {
      playedFrom = index;
      if (looping && range && (index < range.from || index > range.to)) looping = false;
      start(index, false);
    } else {
      current = index;
      // The microphone would hear the preview and take it for your playing.
      if (!listening) player.preview(index);
    }
  }
  function step(by: number) {
    let to = current + by;
    // Inside a loop, stepping goes round it too.
    if (looping && range && current >= range.from && current <= range.to) {
      if (to > range.to) to = range.from;
      if (to < range.from) to = range.to;
    }
    seek(clamp(to, 0, score.events.length - 1));
  }
  const targets = () => score.events[current].notes.map((n) => midi(n.pitch));
  function aim() {
    gate.expect(targets());
  }
  async function toggleListening() {
    if (listening) return stopListening();
    if (playing) toggle();
    error = '';
    hearing = 'Starting the microphone…';
    hearingUntil = 0;
    listening = true;
    aim();
    const opened = (mic = new Microphone());
    try {
      await opened.open(hear, () => {
        stopListening();
        error = 'The microphone was disconnected.';
      });
    } catch (e) {
      if (mic !== opened) return;
      stopListening();
      error = (e as Error).message;
    }
  }
  function stopListening() {
    mic?.close();
    mic = undefined;
    listening = false;
  }
  function hear(heard: Heard) {
    if (help.open || opener.open) return;
    if (gate.hear(heard)) {
      const last = score.events.length - 1;
      current = looping && range && current === range.to ? range.from : current === last ? 0 : current + 1;
      // A one-note loop doesn't change `current`, so aim again by hand.
      aim();
      hearingUntil = 0;
      praiseUntil = heard.time + 600;
    }
    if (heard.time < hearingUntil) return;
    // The note just played may still be ringing; don't judge it against the next one.
    const text = heard.time < praiseUntil && !gate.needsNewStroke ? 'That’s it' : comment(heard.pitch);
    if (text === hearing) return;
    hearing = text;
    // Leave each message up long enough to read.
    hearingUntil = heard.time + 350;
  }
  function comment(pitch: number | null): string {
    if (pitch === null) return 'Listening…';
    const wanted = targets();
    const off = wanted.map((t) => pitch - t).sort((a, b) => Math.abs(a) - Math.abs(b))[0];
    if (Math.abs(off) <= TOLERANCE) return gate.needsNewStroke ? 'Good. Now play it again' : 'That’s it';
    if (Math.abs(off) < 0.8) {
      const open = now.every((f) => f.finger === 0);
      if (open) return off < 0 ? 'A bit low. Tune this string' : 'A bit high. Tune this string';
      return off < 0 ? 'A bit low. Slide towards the bridge' : 'A bit high. Slide towards the scroll';
    }
    const heardName = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'B♭', 'B'][Math.round(pitch) % 12];
    return `Hearing ${heardName}. Too ${off < 0 ? 'low' : 'high'}`;
  }
  function select(anchor: number, head: number) {
    selection = { anchor, head };
    looping = true;
    if (!playing) current = Math.min(anchor, head);
    resync();
  }
  function extend(by: number) {
    const { anchor, head } = selection ?? { anchor: current, head: current };
    select(anchor, clamp(head + by, 0, score.events.length - 1));
  }
  function toggleLoop() {
    if (!range) {
      const { from, to } = barAround(score.events, current);
      select(from, to);
      return;
    }
    looping = !looping;
    resync();
  }
  function clearLoop() {
    if (!selection) return;
    const wasLooping = looping;
    selection = null;
    looping = false;
    if (wasLooping) resync();
  }
  function tempo(by: number) {
    setTempo(bpm + by);
  }
  function setTempo(to: number) {
    if (!Number.isFinite(to)) return;
    bpm = Math.round(clamp(to, 20, 240));
    player.setTempo(bpm);
  }
  function toggleSound() {
    sound = !sound;
    player.sound = sound;
  }
  function toggleMetronome() {
    metronome = !metronome;
    player.metronome = metronome;
  }
  function toggleCountIn() {
    countIn = !countIn;
    player.countIn = countIn;
  }
  const resize = (by: number) => (zoom = clamp(zoom + by, 30, 90));

  const KEYS: Record<string, () => void> = {
    ' ': toggle,
    ArrowLeft: () => step(-1),
    ArrowRight: () => step(1),
    ArrowUp: () => tempo(5),
    ArrowDown: () => tempo(-5),
    Home: () => seek(looping && range ? range.from : 0),
    l: toggleLoop,
    Escape: clearLoop,
    m: toggleMetronome,
    s: toggleSound,
    c: toggleCountIn,
    w: toggleListening,
    '4': () => (avoidOpen = !avoidOpen),
    o: () => opener.showModal(),
    '-': () => resize(-5),
    '=': () => resize(5),
    '?': () => help.showModal(),
  };

  function keydown(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey || help.open || opener.open) return;
    const target = e.target as HTMLElement;
    if (target.closest('input, select')) return;
    // A button reached with Tab keeps its own Space key.
    if (e.key === ' ' && target.closest('button')) return;
    if (e.shiftKey && e.key.startsWith('Arrow')) {
      if (e.key === 'ArrowLeft') extend(-1);
      else if (e.key === 'ArrowRight') extend(1);
      else return;
      e.preventDefault();
      return;
    }
    const action = KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (!action || (e.repeat && !e.key.startsWith('Arrow'))) return;
    e.preventDefault();
    action();
  }
  /** Mouse clicks shouldn't leave a button holding the Space key. */
  function click(e: MouseEvent) {
    if (e.detail > 0) (e.target as HTMLElement).closest<HTMLElement>('button')?.blur();
  }
  function drop(e: DragEvent) {
    e.preventDefault();
    dropping = false;
    const file = e.dataTransfer?.files[0];
    if (file) void load(loadFile(file));
  }
</script>

<svelte:window
  onkeydown={keydown}
  onclick={click}
  ondragover={(e) => {
    e.preventDefault();
    dropping = true;
  }}
  ondragleave={(e) => {
    if (!e.relatedTarget) dropping = false;
  }}
  ondrop={drop}
/>

<div class="layout" style="--controls:{controlsHeight}px">
<aside class="stage" aria-label="Current note">
  <div class="readout">
    <div class="numeral" aria-hidden="true">
      {#each now as f}<span>{f.finger}</span>{:else}<span>×</span>{/each}
    </div>
    <div>
      <p class="how">
        {#each now as f}<span>{describe(f)}</span>{:else}<span>Outside the violin’s range</span>{/each}
      </p>
      <p class="what">
        {names}, bar {bar.number}{#each now.filter((f) => f.position > 1) as f}, {ordinal(f.position)} position{/each}
      </p>
    </div>
  </div>
  {#if listening}<p class="hearing">{hearing}</p>{/if}
  <div class="board"><Fingerboard {now} {next} {used} /></div>
</aside>

<div class="music">
<header>
  <h1>{score.title}</h1>
  {#if score.parts.length > 1}
    <label>
      Part
      <select
        value={score.partId}
        onchange={(e) => {
          open(source, e.currentTarget.value, bpm);
          e.currentTarget.blur();
        }}
      >
        {#each score.parts as p}<option value={p.id}>{p.name}</option>{/each}
      </select>
    </label>
  {/if}
  <button onclick={() => opener.showModal()}>Open a score</button>
  <button onclick={() => help.showModal()}>Keys and symbols</button>
</header>

<main>
  {#if error && !opener?.open}
    <p class="note" role="alert">{error}</p>
  {/if}
  {#if outOfRange}
    <p class="note">
      {outOfRange === 1 ? '1 note is' : `${outOfRange} notes are`} outside the violin’s range, marked ×.
      {#if score.parts.length > 1}Another part may suit you better.{/if}
    </p>
  {/if}
  {#if score.hasRepeats}
    <p class="note">This score has repeats. Playback goes straight through; loop a section to repeat it.</p>
  {/if}
  <ScoreView
    {score}
    {tabs}
    {current}
    selection={range}
    {looping}
    {zoom}
    onseek={seek}
    onselect={select}
    onerror={(m) => (error = m)}
  />
</main>
</div>
</div>

<footer class="controls" bind:clientHeight={controlsHeight}>
  <button class="play" onclick={toggle}>
    {count !== null ? `Count ${count}` : playing ? 'Stop' : 'Play'} <kbd>space</kbd>
  </button>
  <div class="pair">
    <button onclick={() => step(-1)} aria-label="Previous note"><kbd>←</kbd></button>
    <span>Note</span>
    <button onclick={() => step(1)} aria-label="Next note"><kbd>→</kbd></button>
  </div>
  <div class="pair">
    <button onclick={() => tempo(-5)} aria-label="Slower"><kbd>↓</kbd></button>
    <label>
      <input
        type="number"
        min="20"
        max="240"
        value={bpm}
        aria-label="Tempo in quarter notes per minute"
        onchange={(e) => {
          setTempo(e.currentTarget.valueAsNumber);
          e.currentTarget.value = String(bpm);
        }}
        onkeydown={(e) => (e.key === 'Enter' || e.key === 'Escape') && e.currentTarget.blur()}
      /> bpm
    </label>
    <button onclick={() => tempo(5)} aria-label="Faster"><kbd>↑</kbd></button>
  </div>
  <button aria-pressed={listening} onclick={toggleListening}>Wait for me <kbd>W</kbd></button>
  <button aria-pressed={looping} onclick={toggleLoop}>Loop <kbd>L</kbd></button>
  <button aria-pressed={metronome} onclick={toggleMetronome}>Metronome <kbd>M</kbd></button>
  <button aria-pressed={sound} onclick={toggleSound}>Sound <kbd>S</kbd></button>
  <button aria-pressed={countIn} onclick={toggleCountIn}>Count-in <kbd>C</kbd></button>
  <button aria-pressed={avoidOpen} onclick={() => (avoidOpen = !avoidOpen)}>4th finger <kbd>4</kbd></button>
</footer>

<dialog bind:this={opener} aria-labelledby="open-title">
  <h2 id="open-title">Open a score</h2>
  <p>Use a MusicXML file: .musicxml, .xml or .mxl. You can also drop one anywhere on the page.</p>
  <button class="solid" onclick={() => picker.click()} disabled={busy}>Choose a file</button>
  <input
    bind:this={picker}
    type="file"
    hidden
    accept=".musicxml,.xml,.mxl"
    onchange={(e) => {
      const file = e.currentTarget.files?.[0];
      if (file) void load(loadFile(file));
      e.currentTarget.value = '';
    }}
  />
  <form
    onsubmit={(e) => {
      e.preventDefault();
      if (address.trim()) void fetchScore(address);
    }}
  >
    <label for="address">Or paste a web address</label>
    <div class="row">
      <input id="address" type="text" inputmode="url" placeholder="https://" bind:value={address} />
      <button disabled={busy}>{busy ? 'Opening…' : 'Open'}</button>
    </div>
  </form>
  {#if error}<p class="note" role="alert">{error}</p>{/if}
  <div class="row end">
    <button
      onclick={() => {
        open(sample);
        opener.close();
      }}>Use Jingle Bells</button
    >
    <button onclick={() => opener.close()}>Cancel</button>
  </div>
</dialog>

<dialog bind:this={help} aria-labelledby="help-title">
  <h2 id="help-title">Keys and symbols</h2>
  <dl>
    <dt><kbd>space</kbd></dt><dd>Play or stop. With a loop on, starts from the top of the loop.</dd>
    <dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>Step one note at a time</dd>
    <dt><kbd>shift</kbd> <kbd>←</kbd> <kbd>→</kbd></dt><dd>Select notes to loop, or drag across the score</dd>
    <dt><kbd>L</kbd></dt><dd>Turn the loop on or off. With nothing selected, loops this bar.</dd>
    <dt><kbd>esc</kbd></dt><dd>Clear the selection</dd>
    <dt><kbd>W</kbd></dt><dd>
      Wait for me: listens through the microphone and moves on when you play the right note. Repeated notes need a new
      bow stroke. Sound is checked on this device and never recorded or sent.
    </dd>
    <dt><kbd>↑</kbd> <kbd>↓</kbd></dt><dd>Faster or slower</dd>
    <dt><kbd>home</kbd></dt><dd>Back to the start</dd>
    <dt><kbd>M</kbd> <kbd>S</kbd> <kbd>C</kbd></dt><dd>Metronome, sound, count-in (before playing and before each loop)</dd>
    <dt><kbd>4</kbd></dt><dd>Use 4th finger where an open string would do</dd>
    <dt><kbd>−</kbd> <kbd>=</kbd></dt><dd>Smaller or larger score</dd>
    <dt><kbd>O</kbd></dt><dd>Open a score</dd>
  </dl>
  <h3>Reading the string lines</h3>
  <dl>
    <dt>0</dt><dd>Open string, no finger down</dd>
    <dt>1 to 4</dt><dd>Index, middle, ring and little finger</dd>
    <dt>L2</dt><dd>Low: a half step back, towards the scroll. L2 sits against 1st finger.</dd>
    <dt>H2</dt><dd>High: a half step up, towards the bridge. H2 sits against 3rd finger.</dd>
    <dt>pos 3</dt><dd>Move the whole hand up to 3rd position. No label means 1st position.</dd>
  </dl>
  <p>
    On the violin, the lit string is the one to bow and the filled circle is where the finger goes. The ring shows the
    next note. Small dots are the other places this piece uses. The stripes are the usual beginner tapes for 1st, high
    2nd and 3rd finger.
  </p>
  <div class="row end"><button onclick={() => help.close()}>Close</button></div>
</dialog>

{#if dropping}<div class="drop">Drop to open this score</div>{/if}

<style>
  h1,
  h2,
  h3,
  p,
  dl,
  dd {
    margin: 0;
  }
  .layout {
    display: grid;
    grid-template-columns: clamp(17rem, 27vw, 25rem) minmax(0, 1fr);
    align-items: start;
  }
  header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 0.75rem;
    padding: 1.1rem clamp(1rem, 3vw, 2.5rem) 0;
  }
  h1 {
    flex: 1 1 14rem;
    font-size: 1.35rem;
    font-weight: 650;
    line-height: 1.2;
  }
  select {
    margin-left: 0.35rem;
    padding: 0.35rem 0.5rem;
    border: 0;
    border-radius: 6px;
    background: color-mix(in srgb, var(--slate) 12%, var(--gold));
  }
  button {
    padding: 0.45rem 0.8rem;
    border: 1.5px solid currentColor;
    border-radius: 6px;
    background: none;
    white-space: nowrap;
  }
  button:disabled {
    opacity: 0.6;
    cursor: default;
  }
  header button {
    border-color: var(--rule);
  }

  /* Big enough to read from where you stand with a violin. */
  .stage {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    flex-direction: column;
    height: 100dvh;
    padding: 1.1rem 1.25rem var(--controls, 4rem);
    background: var(--purple);
    color: var(--gold);
  }
  .readout {
    display: flex;
    align-items: center;
    gap: 1rem;
    min-height: 7rem;
  }
  .numeral {
    display: flex;
    gap: 0.4rem;
    color: var(--ice);
    font-size: clamp(5rem, 8.5vw, 8rem);
    font-weight: 750;
    line-height: 0.85;
    font-variant-numeric: tabular-nums;
  }
  .how {
    font-size: clamp(1.25rem, 1.9vw, 1.75rem);
    font-weight: 650;
    line-height: 1.15;
    text-wrap: balance;
  }
  .how span {
    display: block;
  }
  .what {
    margin-top: 0.3rem;
    font-size: 1.1rem;
  }
  .hearing {
    margin-top: 0.5rem;
    padding: 0.35rem 0.7rem;
    border-radius: 6px;
    background: var(--ice);
    color: var(--purple);
    font-size: 1.15rem;
    font-weight: 650;
  }
  .board {
    flex: 1;
    min-height: 0;
    margin-top: 0.75rem;
  }

  main {
    padding: 1.25rem clamp(1rem, 3vw, 2.5rem) calc(var(--controls) + 2rem);
  }
  .note {
    max-width: 65ch;
    margin: 0 0 0.75rem;
    padding: 0.6rem 0.9rem;
    border-left: 4px solid var(--teal);
    background: color-mix(in srgb, var(--ice) 35%, var(--gold));
  }

  .controls {
    position: fixed;
    inset: auto 0 0;
    z-index: 2;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    padding: 0.7rem clamp(1rem, 3vw, 2.5rem);
    background: var(--slate);
    color: var(--gold);
  }
  .controls button {
    border-color: color-mix(in srgb, var(--gold) 40%, var(--slate));
  }
  .controls button[aria-pressed='true'] {
    border-color: var(--ice);
    background: var(--ice);
    color: var(--slate);
  }
  .controls .play {
    min-width: 8.5rem;
    border-color: var(--gold);
    background: var(--gold);
    color: var(--purple);
    font-weight: 700;
  }
  .pair {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-right: 0.5rem;
  }
  .pair input {
    width: 3.2rem;
    padding: 0.3rem 0;
    border: 0;
    border-bottom: 1.5px solid var(--gold);
    background: none;
    text-align: center;
    font-weight: 700;
    appearance: textfield;
  }
  .pair input::-webkit-inner-spin-button {
    display: none;
  }
  kbd {
    font: inherit;
    font-weight: 500;
  }
  button kbd {
    opacity: 0.75;
  }
  .pair kbd {
    opacity: 1;
  }
  button:not(.pair button) kbd {
    margin-left: 0.3rem;
    font-size: 0.85em;
  }

  dialog {
    width: min(36rem, calc(100vw - 2rem));
    max-height: calc(100dvh - 2rem);
    padding: 1.5rem 1.75rem;
    border: 0;
    border-radius: 10px;
    background: var(--gold);
    color: var(--slate);
  }
  dialog::backdrop {
    background: color-mix(in srgb, var(--purple) 70%, transparent);
  }
  h2 {
    margin-bottom: 0.6rem;
    font-size: 1.5rem;
    line-height: 1.2;
  }
  h3 {
    margin: 1.4rem 0 0.5rem;
    font-size: 1.1rem;
  }
  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 0.4rem 1.2rem;
  }
  dt {
    font-weight: 700;
  }
  dt kbd {
    display: inline-block;
    min-width: 1.7rem;
    padding: 0 0.4rem;
    border: 1.5px solid var(--rule);
    border-radius: 5px;
    text-align: center;
  }
  dl + p {
    margin-top: 1rem;
  }
  .solid {
    margin-top: 1rem;
    border-color: var(--purple);
    background: var(--purple);
    color: var(--gold);
    font-weight: 650;
  }
  form {
    margin: 1.25rem 0;
  }
  .row {
    display: flex;
    gap: 0.5rem;
    margin-top: 0.4rem;
  }
  .row input {
    flex: 1;
    min-width: 0;
    padding: 0.45rem 0.7rem;
    border: 1.5px solid var(--rule);
    border-radius: 6px;
    background: none;
  }
  .end {
    justify-content: flex-end;
    margin-top: 1.25rem;
  }
  .drop {
    position: fixed;
    inset: 0;
    z-index: 5;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--purple) 88%, transparent);
    color: var(--ice);
    font-size: 2rem;
    font-weight: 700;
    pointer-events: none;
  }

  @media (max-width: 760px) {
    .layout {
      grid-template-columns: minmax(0, 1fr);
    }
    .hearing {
      position: absolute;
      left: 1rem;
      bottom: 0.6rem;
      margin: 0;
      font-size: 1rem;
    }
    .stage {
      flex-direction: row;
      align-items: center;
      height: 15rem;
      padding: 0.5rem 1rem 0;
    }
    .controls {
      gap: 0.4rem;
    }
    .controls button:not(.pair button) kbd,
    .pair span {
      display: none;
    }
    .controls button {
      padding-inline: 0.6rem;
    }
    .controls .play {
      min-width: 6rem;
    }
    .readout {
      flex: 1;
    }
    .numeral {
      font-size: 4rem;
    }
    .board {
      flex: 0 0 7.5rem;
      height: 100%;
      margin: 0;
    }
  }
</style>
