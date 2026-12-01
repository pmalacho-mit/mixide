# Brief 03: the extension, verified

Date: 2026-12-01. What `packages/vscode` does is in its README; this note says how each part was checked and what was measured.

## How it was checked

1. **The logic, without the editor:** `npm test` (80 tests in all). For the extension these cover reading mix-file text (calls, arguments, numbers, song imports, past strings and comments), nudge steps, the run index, and hints, on example 1 run with synthetic songs. The engine's warnings (`lint.ts`) and the message routing (`server.test.ts`, against a real engine process with a temporary cache) are tested too.
2. **The whole extension, in a real editor:** `npm run test:vscode`.
   - **The editor:** VSCodium's own server binary (`/opt/desolate/editor/bin/codium-server`, 1.116.02821, the author's), on its own port, with its own data, extensions and logs folders.
   - **The workspace:** a temporary copy of the repository, with three generated songs (`packages/web/test/fixture.py`), their analysis and declarations, and a test mix.
   - **The browser:** headless Chromium 131 (Playwright) with Chrome's default autoplay policy (`--autoplay-policy=document-user-activation-required`).
   - **Readings:** the extension writes its state to a file when `MIXIDE_E2E_STATE` is set; the player page exposes its AudioContext state.
   - **Leaves nothing behind:** the author's editor and `songs/` are untouched, and the temporary copy and its processes are removed after the run.
3. **On the real songs, in the same private editor:** `mixes/demo-blend.ts` on the author's repository and engine (reads only).
4. **In the author's editor:** installed with the server's command line (`npm run install:vscode`). The running editor activated it without a reload, at 16:26:50, about 20 s after the install. Its log shows the author playing a ruler, a node on its own, the mix from a hint and a song from a hint, with the player's AudioContext running in their Chrome.

## End-to-end checks (`npm run test:vscode`): 32 of 32

| Check | Result |
| --- | --- |
| The extension starts the engine (none running) and runs the open mix file | ok |
| Lenses: `▶ Play · 0:46 \| Visualizer \| WAV` on the export, `▶ the swap · 0:12` on the preview, `▶ aOut · 16 bars · 0:31 · not in the mix` on a ruler | ok |
| Gutter play buttons (Testing API) on the exports and the preview | ok (3) |
| Hints: `a.bar(17) 0:31.2`, `16 bars · 0:31.0`, `.gain(-6, aOut.bar(9)) @ 0:23.0`, `+0.8 %` on a tempo ramp, a preview's range, the song's facts at its import | ok |
| The engine's stretch warning at `tempo(136)` (9.7 %), a warning squiggle, and no errors | ok |
| Hover on a song path: `124 BPM, steady … Am (8A)`; hover on `gain`: `gain keyframe … at 0:23.0 in the mix` | ok |
| **A click on `▶ Play` starts sound in the panel with no click inside it** (AudioContext `running`, not blocked) | ok |
| The playhead advances in real time (1.50 s to 1.51 s per 1.5 s) | ok |
| The sounding code is lit: lines 11, 12, 13 and 21 at the start (outgoing), not 22 (incoming, not yet in) | ok |
| Status bar `❚❚ 0:01.5 / 0:46.1` | ok |
| Ctrl+click on the `@ 0:23.0` hint plays from 22.05 s (1 s lead-in in the test) | ok |
| Keyframes passing now are marked: lines 12 and 18 at 0:23.0 | ok |
| Nudge: Ctrl+Alt+↑ on `-6` makes it `-5`, saves, the engine re-runs, the player renders again and carries on from the same place (from 23.9 s) | ok |
| Test: Run Test at Cursor on the preview line plays the preview | ok |
| A ruler's lens renders and plays that node on its own | ok |
| MixIDE: Stop stops the panel | ok |
| Cursor follows: the line reaches the visualizer as `select {line: 16}` | ok |
| Reveal: the visualizer's request moves the editor to line 18, column 5 | ok |
| The Mirror (a second tab) selects line 16 as the editor's cursor moves | ok |
| Visualizer mode: the Mirror plays, and its playhead lights the code in the editor | ok |

**Stability.** Seven full runs. Runs 4 to 7 passed every check. Between them the ruler check was added, the engine began refusing invented songs plainly, and unchanged runs stopped replaying. Earlier failures:

- **Gutter buttons, three times:** the test's selector was too narrow. Screenshots showed the buttons were drawn.
- **Run Test at Cursor, once:** cause not found. It passed in the other six runs.

## Measured

| What | Time |
| --- | --- |
| A mix file runs (engine, on save) | 0.27 to 0.8 s |
| Click on `▶ Play` to sound, a 46 s mix not rendered before | 3.7 to 4.2 s (of which the render is 2.7 to 3.0 s) |
| Click on `▶ Play` to sound, `demo-blend` (97 s, real songs, its clips cached) | 2.1 s (render 1.0 s) |
| Nudge to hearing the change | 1.4 to 1.7 s: the save waits 350 ms for more nudges, the engine's watcher 150 ms, the run 0.27 s, the render about 0.6 s, the first chunk |
| A preview (12 s) | render 0.5 s |
| `outgoing` on its own (4 min, real song) | render 4.5 s (from the author's log) |

## What it does not prove

- **That it sounds right.** The tests prove the AudioContext runs and the playhead advances, in headless Chromium 131 with no sound device. The author's Chrome is 157. Their log shows the player running there; whether the sound is clean and gapless across chunk boundaries is for the author's ears.
- **That the gutter buttons respond to a mouse click.** A synthetic click on the button did not start a run in headless Chromium (it moved the cursor instead). The command behind it, Test: Run Test at Cursor, works.
- **Inlay hint times need Ctrl+click** (⌘+click on a Mac). That is how the editor treats commands in hints; a plain click does nothing. Lenses play with a plain click.
