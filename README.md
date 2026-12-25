# Violin Rehearsal

A practice stand for violin. Open a MusicXML score and see, for every note, which string to bow and which finger to put
down. Loop the hard bits. Everything runs in the browser; scores are never uploaded.

Live at <https://hcientist.github.io/violin-rehearsal/>. Every push to `main` is tested and deployed there.

```sh
npm install
npm run dev      # start the app
npm test         # fingering and MusicXML tests
npm run check    # types
npm run build    # static site in dist/
```

## Opening scores

Choose or drop a `.musicxml`, `.xml` or `.mxl` file, or paste a web address. `?url=https://…` in the page address opens a
score directly. Web addresses only work if that site lets other sites read its files (GitHub does).

## Keys

| Key | Action |
| --- | --- |
| Space | Play or stop (from the top of the loop, if one is on) |
| ← → | Previous or next note |
| Shift + ← → | Select notes to loop (or drag across the score) |
| L | Loop on or off; with nothing selected, loops the current bar |
| Esc | Clear the selection |
| W | Wait for me: move on only when the microphone hears the right note |
| ↑ ↓ | Tempo |
| Home | Back to the start |
| M, S, C | Metronome, sound, count-in (before playing and before each loop) |
| 4 | 4th finger in place of open strings |
| − = | Score size |
| O, ? | Open a score, show help |

## Wait for me

With this on, the score stays on each note until you play it, within 40 cents and in the right octave, and tells you if
you are a bit high or low. Repeated notes need a new bow stroke. Rests and note lengths aren't checked, and either note
of a double stop is enough. Loops go round without a count-in. Audio is analysed in the page and never recorded or sent.

## How fingerings are chosen

Fingering and string marks in the file win. Otherwise each note goes on the highest string that can play it, in first
position; notes above B5 move to 3rd, 5th and higher positions.

## Limits

- Repeats are not followed: playback goes straight through.
- Only the first tempo marking is used.
- Grace notes are drawn but not fingered or played.

## Acknowledgements

The upright violin with finger tapes, the lit string and the moving note highlight are inspired by
[Jingle Bells play along (beginner violin)](https://www.youtube.com/watch?v=o4e_ESm4Vmc) by
[Judith Teaches Violin](https://www.youtube.com/@judithteachesviolin).
