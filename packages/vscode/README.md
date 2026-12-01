# MixIDE for the editor

Hear, see and adjust a mix from the editor. The extension is a thin client of the engine (`packages/engine`): the engine runs a mix file on every save and renders it; the extension shows the result in the code and plays the audio in a panel.

## Install or update

```
npm run install:vscode
```

This builds `dist/mixide.vsix` and installs it with the editor server's own command line, which doesn't wait on the browser tab. The running editor picks it up without a reload, within a minute or two. To remove it: Extensions view → MixIDE → Uninstall.

The extension finds the engine for this repository through `$MIXIDE_CACHE/engine-<hash>.json`, which the engine writes when it starts. If none is running, the extension starts one itself. It runs detached, logs to `$MIXIDE_CACHE/engine.log`, and survives editor reloads.

## What it does

| Where | What |
| --- | --- |
| Above each export and `preview()` | `▶ Play · 1:37`, plus `Visualizer` (the Mirror for this file) and `WAV` (renders to `renders/`, which is not committed) |
| Above each named source | `▶ outgoing · 114 bars · 4:02`: hear one source on its own, including rulers that never play in the mix |
| The gutter | The Testing API's play buttons on exports and previews. A render error shows as a red ✕ with the message |
| After markers | Where each falls in its song: `silentTreatment.bar(73) 2:31.6` |
| After calls | Where they take effect in the mix (`@ 0:48.9`), lengths, tempo stretch (`+3.9 %`; over 8 % gets ⚠), the key after a pitch change |
| At each song import | BPM, key, length, bars |
| Hover on a song path | The analysis: steadiness, key candidates, tempo check, stems and MIDI; links to play it as recorded or open it in the Crate |
| Hover on a call | What it made (every time, when a helper ran it several times), where each plays, links to play from there or on its own |
| Problems | Run errors at their position, plus the engine's warnings: stretch beyond 8 %, layers together at different tempos or with their beats apart, slices off the bar grid |
| While playing | The code that is sounding has a blue bar beside it; keyframes passing now are marked `◀ now`. The status bar shows the playhead |

**Times in hints play when you Ctrl+click them** (⌘+click on a Mac). A plain time is song time (seconds into the song file); an `@` time is mix time.

## The player

A panel in the editor (MixIDE → Player, beside the Terminal). It plays in your browser tab, so a click on a play button in the editor is enough to start sound. If the browser still blocks it, the panel asks for one click. It streams the rendered audio in 4-second chunks from the VM's disk, so playback starts without fetching whole files.

- Click the waveform to seek. Shift-drag to choose a loop; ⟲ or <kbd>L</kbd> toggles it; double-click clears it.
- <kbd>Space</kbd> pauses (with the panel focused), <kbd>←</kbd>/<kbd>→</kbd> jump 5 s, <kbd>Esc</kbd> stops.
- **After each save, what is playing is rendered again and carries on from the same place**, loop included.

Setting `mixide.playIn` to `visualizer` plays in the Mirror tab instead. The tab must be open, with sound enabled by one click.

## Keys (in a mix file)

| Key | Command |
| --- | --- |
| <kbd>Alt</kbd>+<kbd>Enter</kbd> | Play from here: the marker, keyframe or call at the cursor, with a lead-in (`mixide.preRoll`, 4 s) |
| <kbd>Alt</kbd>+<kbd>Space</kbd> | Pause or resume |
| <kbd>Alt</kbd>+<kbd>Esc</kbd> | Stop |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Nudge the number under the cursor by a step that suits it (1 dB, 1 semitone, 0.5 BPM, 1 bar, 0.1 s, a sixth of an octave for a cutoff), then save, so you hear the change. Add <kbd>Shift</kbd> for a big step |

## With the visualizer

With the Mirror open, moving the cursor selects in the Mirror what that line made, and clicking a position in the Mirror moves the editor there. Untick "follow the editor" in the Mirror to stop it following.

## Settings

`mixide.engine.url`, `mixide.engine.autoStart`, `mixide.playIn`, `mixide.preRoll`, `mixide.followSaves`, `mixide.hints.markers`, `mixide.hints.calls`, `mixide.hints.imports`, `mixide.lenses.variables`, `mixide.cursorFollows`, `mixide.playheadInCode`. Each is described in the Settings editor.

## Development

- `src/` is TypeScript, bundled by esbuild into `out/extension.js` (`npm run build:vscode`). It runs on the editor's Node 22.
- The pure logic (`text.ts`, `nudge.ts`, `runs.ts`, `hints.ts`) is tested by `npm test`.
- `npm run test:vscode` runs the whole extension in a private headless VSCodium against generated songs (`test/e2e/`).
- With `MIXIDE_E2E_STATE=<file>` in its environment, the extension writes its state there for that test.
