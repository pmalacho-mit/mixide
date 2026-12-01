# Brief 02: summary and guide

Date: 2026-12-01, overnight. Details per package: `02-worker.md`, `02-core.md`, `02-render.md`, and the brief in `docs/briefs/02-visualization.md`.

## Try it

**http://pmalacho-mit--mixide-main-bbe921.localhost:4748**. The engine is running there. If it isn't, run `MIXIDE_ENGINE_PORT=4748 npm run serve`. (Port 4747 still has brief 01's listening page; once you're done with that, `npm run serve` uses 4747.)

The launcher page shows five ways to write a mix. Each works on your own 11 songs and ends in a TypeScript mix file:

| Option | Starts from | Try this first |
| --- | --- | --- |
| **Crate** | one song | Open *05 All My Friends*. Press Play, then <kbd>C</kbd> for a click on every beat, brighter on bar 1. Its 3-beat pickup is shaded before bar 1. Open *12 Doin' it Right* and audition its three key candidates (F♯, G♯m, B) by ear. Press <kbd>M</kbd> while it plays to name a cue: it becomes `doinItRight.marker("name")`, typed. |
| **Arc** | the whole set | Press "Add every song", then "Suggest an order". It shows the tempo and energy across the set, the key path on the Camelot wheel, and a verdict on each join. "Design in Lab" opens any join; "Save as mix" writes a skeleton file. |
| **Lab** | one transition | It opens on *Silent Treatment* into *Scandalism*: keys a semitone apart, and the note map is mostly red (agreement -0.16). Move "Shift B" to +1 and it rises to 0.49 (agree). Press <kbd>Space</kbd> for the quick listen, in the page and instant; drag the lower deck to slide B by bars; switch recipes. "Render exactly" runs the code it shows through MixIDE. |
| **Mirror** | the code | Open `mixes/demo-blend.ts`. Lanes are in each song's own bars; the bass swap shows in the waveform colours. Double-click to play from anywhere. Click a lane for its history; click a code line for everything it made; <kbd>⇧</kbd>-click to leave a listening note; then copy a revision request. Edit the file in the editor and save: the page re-runs. |
| **Brief** | your words | Add two songs, click their waveforms where things happen, write what you want. It writes a request for a language model with exact code references (`fireball.bar(97)`), each song's facts, and how each pair fits. |

They combine: prepare songs in the Crate, plan in the Arc, design the hard joins in the Lab, and let a model fill in the rest from a Brief. Then live in the Mirror. **Which of these feels right is your call.** Nothing else is chosen until you've tried them.

## What is built

| Part | What it does | Verified by |
| --- | --- | --- |
| `packages/worker` (Python) | Per song, cached by content: decode, beats, bar grid, tempo cross-checks, key, loudness, three-band peaks, stems, MIDI per stem, and the typed declaration with cue names. Ran on all 11 songs without a failure (about 19x real time to analyse; stems at about 2x; MIDI 147 s in all) | 69 tests on synthetic audio |
| `packages/core` (TypeScript) | All of `api.ts`: nodes with full call stacks, markers, controls, runtime checks naming file:line:col, and the resolved timeline (`resolved.ts`) | 59 tests; all four examples run |
| `packages/render` (Python, for now) | Timeline to WAV: stretch and pitch (Signalsmith's C++ by default), gain, all seven effects, stems, buses, limiter. Caches stretched clips | 59 tests; `demo-blend` (97 s) renders in about 2 s |
| `packages/engine` | Serves the pages and the cache, runs mix files (about 0.4 s), renders, re-runs on save, reveals code in the editor | used by every page |
| `packages/web` (no build step) | The five options and a shared library (RGB waveforms, audio, keys and harmony, code generation) | all pages in headless Chromium on synthetic data (`npm run test:web`) |

All commands: `npm run check`, `npm test`, `npm run test:web`, `npm run test:py`. All pass.

## MIDI

Notes are transcribed per stem (bass, other, vocals) with Spotify's basic-pitch, run through its ONNX model. Three things use them:

- **A third key opinion.** The notes agree with Essentia on 9 of 11 songs and with libkeyfinder on 8.
- **How two songs' notes sit together, bar by bar.** The interval content of each bar is scored from -1 (rubs) to 1 (agrees), with the best pitch shift for B.
- **Where both basslines play at once.**

The scoring is a heuristic of mine, not a published method; judge it by ear in the Lab.

## Decisions recorded tonight

- **Bar 1:** a source's first real bar line (spec section 14, and the `api.ts` comment on `bar()`). The pickup is shaded in every view. Knock-on details are in `docs/questions.md` 1, with proposals the core follows.
- **Stems:** written once per song to `$MIXIDE_CACHE/analysis/<hash>/stems/`.
- **The extension:** targets Node 22.

## Questions for you (`docs/questions.md`)

1. **The pickup:** what `bars(n)` counts from, how the pickup is reached, and slices that start mid-bar. Proposals are implemented.
2. **`startAt()` places a layer's first sample, not its bar 1.** With your songs, bar 1 comes 13 ms to 1.44 s in. The examples would drift; the generated code avoids this by cutting at bar 1 first. Proposed: `startAt(at, layer.bar(1))`.
3. **Effect keyframes after `repeat()`** are refused with a positioned error.
4. **A delay time in beats** under a tempo ramp doesn't follow the ramp yet.
5. **`NodeJSON.name` collides with `preview()`'s name.**

## Not done, or not right yet

- **Overrides:** the Crate's "Bar 1 ← beat / → beat" saves an override that nothing applies yet. Only cue names are read. BPM and key overrides aren't applied either.
- **`redetect()`** always reports "needs analysis": the section analysis isn't wired.
- **Beat This! still fails on *Mate Um Bonito*.** It's flagged in every view, not fixed.
- **Playback is render-then-play:** no chunked streaming from the playhead, and no real-time engine. The Lab's quick listen is the only instant preview, and it's varispeed.
- **The renderer is Python**, an interim choice. Rubber Band refuses clips whose pitch changes.
- **Editor checks need your eyes:** that `codium --goto` (revealing code from the visualizer) actually opens the file, which returns in 0.1 s, and spike 6's hover and gutter checks.
- **No VSIX for MixIDE yet** (milestone 6).

## Also waiting for your ears (port 4747)

Brief 01's listening sets, now rebuilt where it matters:
- **Beats:** clicks follow the grid MixIDE now uses. This corrects A Bar Song's bar 1, which brief 01 had half a bar off.
- **Keys:** chords for each of the three key candidates.
- **Renderer:** a new blind set comparing the full pipeline's four tempo engines.

The stretcher comparison, the stems and the WebSocket stream rerun are unchanged.
