# Brief 03: the editor extension, first pass

Date: 2026-12-01. Spec section 10, milestone 6. The author: "Can you get going on the extension? I think that will be most critical for authoring."

## Goal

Write a mix in the editor and hear it without leaving the editor: play buttons on what the file exports and previews, the resolved times and tempos written beside the calls, errors and warnings where they happen, and the visualizer following the cursor and revealing code.

## What to build

`packages/vscode`, a VSIX for the desolate workspace's VSCodium 1.116 (extension host Node 22.21.1, see `docs/results/01-editor.md`). Thin: everything comes from the engine.

| Feature | Detail |
| --- | --- |
| Engine | Attach to the running engine for this repository, or start one (detached, so it survives editor reloads). One WebSocket. |
| Run results | Subscribe to every open mix file; the engine re-runs on save. |
| Play | Gutter buttons (Testing API) and CodeLens on each export, each `preview()` and each named source. Commands: play, play from the cursor, stop. |
| Where sound plays | A player panel inside the editor (a webview: it is a web page in the author's browser, see below), or the visualizer tab. A setting chooses. |
| Inlay hints | Markers: where they fall in their song (`bar(73)` → `2:33.4`). Calls: where they land in the mix, tempo stretch, the key after a pitch change, lengths. Clicking a time plays from there. |
| Hovers | On a song path: its analysis. On a call: the nodes it made, where they play, with play links. |
| Diagnostics | Run errors at their position; the engine's warnings: stretch beyond 8 %, a slice not on a bar line, two layers at different tempos together. |
| Cursor follows | Moving the cursor selects the nodes made there in the visualizer. |
| Reveal | Clicking in the visualizer moves the editor, through the extension when it is connected (the `codium` CLI otherwise). |
| Nudge | Raise or lower the number under the cursor by a step suited to what it controls, save, and hear it again. |

## Why a player inside the editor

The editor is itself a page in the author's Chrome. A webview is an iframe in it, and VSCodium 1.116 gives webview frames `allow="autoplay"` (checked in `out/vs/code/browser/workbench/workbench.js` and the webview host page). So a click in the editor may be enough to start sound in a webview. If not, the panel asks for one click. The audio reaches the webview through the editor's own resource loading (`asWebviewUri`), not the engine's port, so no new network path is needed. The visualizer tab remains the place for the timeline.

## How it is checked

- Pure logic (text scanning, hints, nudge steps, the run index) by `node --test`, without the editor.
- The whole extension in a **private** headless VSCodium server (same binary, its own data and extensions folders, its own port), driven by Playwright Chromium: lenses, hints, hover, diagnostics, a play click that starts audio in the webview, cursor-follow and reveal. Screenshots for the author.
- What only the author can judge (the sound, how it feels) goes on the list for the author.

## Not in scope

The inspector panel with sliders, keyframe dragging, chunked streaming playback, the real-time engine.
