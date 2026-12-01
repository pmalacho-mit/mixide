# Brief 03: summary and guide

Date: 2026-12-01. The brief is `docs/briefs/03-extension.md`. What the extension does, key by key, is in `packages/vscode/README.md`. How each part was checked, with timings, is in `03-extension.md`.

## It is installed in your editor

MixIDE 0.1.0 is installed, and spike 6's probe extension is removed. The editor picked it up without a reload. It attaches to the engine on port 4748 through the engine's lock file in `$MIXIDE_CACHE`. When no engine is running, it starts one itself.

## Try it

Open `mixes/demo-blend.ts`.

1. **Read the file.** Beside each call:
   - **Song times on markers:** `silentTreatment.bar(73) 2:31.6`.
   - **Mix times on keyframes:** `.eq.low(-60, aOut.bar(17)) @ 0:48.9`.
   - **Tempo stretch:** `+3.9 %`.
   - **Lengths, and each song's facts at its import.**

   Plain times are song time; `@` times are mix time.
2. **Play.**
   - **Plain click:** `▶ Play · 1:37` above the export, or the play button in the gutter. The MixIDE panel opens under the editor and plays; the code that is sounding gets a blue bar.
   - **Ctrl+click (⌘+click):** any time in a hint, to hear from just before it.
   - <kbd>Alt</kbd>+<kbd>Enter</kbd>: play from the line or marker at the cursor.
3. **Hear any piece on its own.** `▶ aOut · 32 bars` above a ruler, `▶ outgoing` above a deck.
4. **Change a number and hear it.** Put the cursor on a number, e.g. `-60` in `.eq.low(-60, …)`, and press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>↑</kbd>. It changes by a step suited to it and saves; about 1.5 s later the panel plays the new version from the same place. Shift-drag over the panel's waveform to loop a passage while you do this.
5. **Hover.** On a song path: its analysis. On a call: where it plays, with play links.
6. **With the Mirror** (Visualizer, above the export): the Mirror follows your cursor, and clicking a position in it moves the editor.

## What changed besides the extension

- **Engine:**
  - **New warnings:** a stretch beyond 8 %, layers playing together at different tempos or with their beats apart, slices off the bar grid. The stretch warning already caught two bad beat grids in `demo-arc.ts`: in *Fuck the Pain Away* its tempo would halve the song's speed for a stretch, and in *All My Friends*' outro it would quadruple it.
  - **Any node can be played** (`eval --resolve`).
  - **Health route and lock file:** `/api/health` and `$MIXIDE_CACHE/engine-<hash>.json`.
  - **Routing:** messages pass between the editor and the visualizer (select, reveal, play, playhead).
  - **Plain refusal for examples:** they cannot be played (their songs are invented), and the engine now says so.
- **Core:** each marker in a run's JSON carries where it falls in its song (`songTime`). `api.ts` is unchanged.
- **Mirror:**
  - **Follows the editor:** untick "follow the editor" to stop it.
  - **Plays for the editor** when `mixide.playIn` is `visualizer`.
  - **Preview fix:** previews now play from their start (before, they started at the wrong place).
- **`mixes/tsconfig.json`:** song imports in `mixes/` are no longer red in the editor (TS6263). `npm run check:mixes` type-checks the mix files against your songs. It is kept out of `npm run check`, which must pass without `songs/`.

## Checked

- **`npm test`:** 80 tests (core, engine, extension logic), all pass.
- **`npm run test:vscode`:** 32 checks of the whole extension in a private headless VSCodium, all pass (the last four runs in a row).
- **`npm run test:web` and `npm run check`:** pass.

## For you

- **Listen.** The panel plays in 4-second chunks queued back to back; listen for gaps or clicks at chunk boundaries. I can only show that the audio clock runs.
- **Question 6** in `docs/questions.md`: should the editor's panel be where sound plays by default? It is now.
- **Reload when convenient.** Your editor is running the build installed at 16:26. One fix since: a run that changes nothing that plays (for example after an engine restart) no longer restarts playback. That build is installed too and takes effect at the next window reload (Developer: Reload Window). To install a newer one later: `npm run install:vscode`, then reload.
- **Not checked by a person yet:** whether a mouse click on a gutter button plays (headless Chromium could only run its command).

## Not done

- **Not started:** the inspector panel with sliders, dragging keyframes in the visualizer, and chunked rendering from the playhead. First sound for a mix with nothing cached is 3 to 4 s, mostly the render.
- **Diagnostics come from the saved file.** The engine runs on save; hints follow your edits between saves.
- **TypeScript versions still differ:** the editor uses 6.0.2, `npm run check` uses 5.9.3 (brief 01).
