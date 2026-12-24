<script lang="ts">
  import { STRINGS, type Fingering } from './fingering';

  let { now, next, used }: { now: Fingering[]; next: Fingering[]; used: Fingering[] } = $props();

  // The violin held up facing you: scroll at the top, G string on the left.
  const MID = 150;
  const NUT = 196;
  const END = 640;
  const NUT_HALF = 46;
  const END_HALF = 66;
  const THICK = [4.5, 3.4, 2.5, 1.7];
  const PEGS = [
    { side: -1, y: 158 },
    { side: -1, y: 98 },
    { side: 1, y: 74 },
    { side: 1, y: 134 },
  ];
  // Where teachers put tapes: 1st, high 2nd and 3rd finger.
  const TAPES = [2, 4, 5];

  const reach = $derived(Math.max(8, ...used.map((f) => f.semitones + 1)));
  // Real spacing: every semitone is a little narrower than the one before.
  const fraction = (semis: number) => 1 - 2 ** (-semis / 12);
  const y = (semis: number) => NUT + (fraction(semis) / fraction(reach)) * (END - NUT);
  const half = (at: number) => NUT_HALF + ((at - NUT) / (END - NUT)) * (END_HALF - NUT_HALF);
  const x = (string: number, at: number) => MID + (string - 1.5) * half(at) * 0.53;
  const key = (f: Fingering) => `${f.string}/${f.semitones}`;

  const lit = $derived(new Set(now.map((f) => f.string)));
  const spots = $derived([...new Map(used.filter((f) => f.finger > 0).map((f) => [key(f), f])).values()]);
  const upcoming = $derived(next.filter((n) => !now.some((f) => key(f) === key(n))));
  const nextOpen = $derived(new Set(upcoming.filter((f) => f.finger === 0).map((f) => f.string)));
</script>

<svg viewBox="0 0 300 {END}" aria-hidden="true">
  <!-- Scroll and pegbox -->
  <path d="M126 58 V22 Q126 6 150 6 Q174 6 174 22 V58 L192 {NUT} H108 Z" fill="var(--gold)" />
  <rect x="100" y="20" width="100" height="24" rx="12" fill="var(--gold)" />
  <path d="M126 20 V44 M174 20 V44 M142 10 V54 M158 10 V54" stroke="var(--purple)" stroke-width="2" />
  <path d="M132 62 H168 L176 {NUT} H124 Z" fill="var(--slate)" />

  <path
    d="M{MID - NUT_HALF} {NUT} H{MID + NUT_HALF} L{MID + END_HALF} {END} H{MID - END_HALF} Z"
    fill="var(--slate)"
  />
  {#each TAPES as t (t)}
    <line x1={MID - half(y(t))} x2={MID + half(y(t))} y1={y(t)} y2={y(t)} class="tape" />
  {/each}

  {#each PEGS as peg, s (s)}
    <g class={['peg', { lit: lit.has(s), next: nextOpen.has(s) }]}>
      <line x1={MID} x2={MID + peg.side * 74} y1={peg.y} y2={peg.y} class="shaft" />
      <ellipse cx={MID + peg.side * 92} cy={peg.y} rx="26" ry="20" />
      <text x={MID + peg.side * 92} y={peg.y}>{STRINGS[s]}</text>
    </g>
  {/each}

  {#each STRINGS as name, s (name)}
    <polyline
      points="{MID + (s - 1.5) * 9},{PEGS[s].y} {x(s, NUT)},{NUT} {x(s, END)},{END}"
      class={['string', { lit: lit.has(s) }]}
      stroke-width={lit.has(s) ? THICK[s] + 3 : THICK[s]}
    />
  {/each}
  <rect x={MID - NUT_HALF - 2} y={NUT - 4} width={NUT_HALF * 2 + 4} height="8" fill="var(--gold)" />

  {#each spots as f (key(f))}
    <circle cx={x(f.string, y(f.semitones))} cy={y(f.semitones)} r="6" fill="var(--gold)" />
  {/each}
  {#each upcoming as f (key(f))}
    {#if f.finger}
      <circle cx={x(f.string, y(f.semitones))} cy={y(f.semitones)} r="14" class="ring" />
      <text x={x(f.string, y(f.semitones))} y={y(f.semitones)} class="ring-finger">{f.finger}</text>
    {/if}
  {/each}
  {#each now as f (key(f))}
    {#if f.finger}
      <circle cx={x(f.string, y(f.semitones))} cy={y(f.semitones)} r="19" fill="var(--ice)" />
      <text x={x(f.string, y(f.semitones))} y={y(f.semitones)} class="finger">{f.finger}</text>
    {/if}
  {/each}
</svg>

<style>
  svg {
    display: block;
    width: 100%;
    height: 100%;
  }
  text {
    text-anchor: middle;
    dominant-baseline: central;
  }
  .tape {
    stroke: var(--teal);
    stroke-width: 9;
  }
  .string {
    fill: none;
    stroke: color-mix(in srgb, var(--gold) 70%, var(--slate));
    stroke-linejoin: round;
  }
  .string.lit {
    stroke: var(--ice);
  }
  .shaft {
    stroke: var(--gold);
    stroke-width: 9;
  }
  .peg ellipse {
    fill: var(--gold);
  }
  .peg text {
    fill: var(--purple);
    font-size: 24px;
    font-weight: 700;
  }
  .peg.next ellipse {
    fill: var(--purple);
    stroke: var(--ice);
    stroke-width: 3;
  }
  .peg.next text {
    fill: var(--ice);
  }
  .peg.lit ellipse {
    fill: var(--ice);
    stroke: none;
  }
  .peg.lit text {
    fill: var(--purple);
  }
  .ring {
    fill: var(--slate);
    stroke: var(--ice);
    stroke-width: 3;
  }
  .ring-finger {
    fill: var(--ice);
    font-size: 18px;
    font-weight: 600;
  }
  .finger {
    fill: var(--purple);
    font-size: 27px;
    font-weight: 800;
  }
</style>
