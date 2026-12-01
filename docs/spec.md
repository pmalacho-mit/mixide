# MixIDE build spec

This is the working spec for building MixIDE. Where it and `packages/core/src/api.ts` disagree, `api.ts` wins for anything about the language, and this file wins for everything else.

Status: design agreed, nothing implemented. Three mechanisms have been prototyped (see `prototypes/`).

## 1. What MixIDE is

A way to write DJ-style mixes as TypeScript. A mix file describes what plays when and how it is changed; MixIDE renders that to audio, draws it, and lets the author hear and inspect every intermediate stage from the editor.

Three parts:

- **A language**: a small TypeScript API (`api.ts`) for cutting, placing, retiming and processing songs.
- **An engine**: a local process that analyses songs, runs mix files, renders audio and serves a visualizer.
- **An editor extension** (VSIX) that shows BPM, key and timing in the code, plays things, and links code and visualizer in both directions.

The author will mostly have a language model write the mix code. Precision and unambiguous errors matter more than brevity.

## 2. Where it runs

A [desolate](https://github.com/pmalacho-mit/desolate) workspace. What that means in practice:

| Fact | Consequence |
| --- | --- |
| arm64 Linux VM on an Apple-silicon Mac, CPU only | Every native dependency needs an arm64 Linux build. No GPU. |
| The editor is VSCodium's server, used from a browser tab on the Mac | The extension runs in the VM. There is no desktop app and no `vscodium://` links. |
| No sound device is documented for the VM (assumed absent) | Audio is rendered in the VM and **played by a web page**. Nothing in the VM plays sound. |
| A server listening in the workspace is reachable at `http://$DESOLATE_DEV_HOSTNAME:<port>`; bind to `0.0.0.0` | The engine serves the visualizer and its WebSocket on one port (`$MIXIDE_PORT`, default 4747). |
| The editor's own origin never forwards ports | The visualizer is its own browser tab, not an editor panel. |
| Browsers block audio until a page gets a click | The visualizer shows an explicit "Enable audio" state after each load. |
| `/workspaces` is a share; a file watcher only sees changes made inside the VM | Keep caches, the Python environment and model files in `$MIXIDE_CACHE` (a volume). Songs dragged in from the Mac need an explicit "rescan" command; do not rely on a watcher for `songs/`. |
| Outbound traffic is ports 80 and 443 to named hosts | Package and model downloads work unless the domain's network is restricted; then the hosts must be allowed first. |

Songs are audio files the author drags into `songs/` from their music library: mostly MP3 and M4A (AAC or Apple Lossless). Accept anything ffmpeg decodes. They are gitignored and must never be committed. Tests must not depend on them (section 13).

## 3. Architecture

```
Browser on the Mac
  ├─ Editor tab (VSCodium)  ◄── VSCodium server ──►  MixIDE extension (thin)
  └─ Visualizer tab         ◄── HTTP + WebSocket ─┐         │ WebSocket
                                                  ▼         ▼
desolate workspace VM                        MixIDE engine (Node)
                                              ├─ runs mix files  → source graph
                                              ├─ renderer + clip cache
                                              └─ analysis worker (Python)
                                             files: songs/*.mp3, mix files, $MIXIDE_CACHE
```

One engine process owns everything. The extension and the web page are thin clients. The only thing they share is the **source graph** (section 5).

| Package | Contents | Depends on |
| --- | --- | --- |
| `packages/core` | The API in `api.ts`, its implementation, the graph's types and schema. Pure TypeScript, no I/O. | nothing |
| `packages/engine` | Running mix files, analysis orchestration, renderer, cache, HTTP and WebSocket server, command line. | core, ffmpeg, a stretcher |
| `packages/worker` | Python: beat, key and stem models. Contract: audio file in, JSON and WAV files out. | PyTorch etc. |
| `packages/web` | The visualizer page. | core (types only) |
| `packages/vscode` | The VSIX. | core (types only) |

The engine must be fully usable from a command line (`mixide analyze | eval | render | serve`). Every feature is built and tested there first; the extension and page come after.

## 4. The language

`packages/core/src/api.ts` is the contract. `packages/core/test/checks.ts` lists what must and must not type-check. `examples/` holds four complete mixes that must eventually render.

### Rules

1. **Nothing is automatic.** Audio is only stretched, shifted or filtered where the code says so.
2. **Nothing is changed in place.** Every call returns a new value; the old one is untouched.
3. **Every source counts its own bars from 1** and remembers what it was made from.
4. **Every control is a line of keyframes.** One call adds one keyframe.
5. **A control does nothing until its first keyframe.**
6. **Nothing is heard past a source's end.** To let an effect ring out, make the source longer.
7. **Bars and beats are counts, not times.** They are only accepted where exactly one source can be meant.

### Semantics the types cannot express

These need runtime checks with clear errors that name the offending call's position.

- **Marker resolution.** A marker belongs to one source. It resolves on that source, on anything derived from it, on anything it was derived from (walk `parent` links, shifting by each `origin`), and inside any `Mix` containing it. Anywhere else is an error. Inside a `repeat`, a marker from the repeated piece's ancestor is ambiguous and is an error.
- **Beats are the coordinate.** Markers and control keyframes are stored in beats. Tempo keyframes change when a beat happens, never which beat it is, so no marker is invalidated by a later tempo call.
- **Tempo to time.** A source's time map is the integral of its tempo control over beats. With no tempo keyframes it is the recorded grid. With any, timing follows the keyframes exactly: before the first keyframe the tempo is the recorded tempo at the source's start, and a non-"jump" first keyframe ramps from there.
- **Control evaluation.** Each control has an implicit keyframe at the start holding its neutral value. After the last keyframe it holds the last value. A keyframe's `shape` describes arrival from the previous keyframe. A ramp is even in the unit of its position: per beat for markers and bar/beat counts, per second for `seconds()`.
- **Signal order.** Per source: tempo and pitch, then `gain`, then effects in the order they were added (key order within one `effects()` call, then call order). Chain position of `gain`, `pitch` and `tempo` calls does not matter.
- **Effect tails** stop at the source's end. `extend()` adds silence; controls and effects run through it. Chain position of `extend` does not matter.
- **`extend(bars(n))` on a Source** adds beats in the time signature of the last bar. They follow the tempo control like any other beats; with no tempo keyframes they continue at the tempo of the last recorded bar.
- **`parallel`** starts all layers together unless a layer says `startAt`. It never stretches anything. Two songs stay in time only because their tempo controls agree.
- **`preview(name, from?, to?)`** returns its receiver unchanged and never affects a render. It records a named bookmark on the value at that point in the chain. Names are unique per file.
- **`redetect()`** asks for a piece's beats to be analysed on their own. Markers from the original cross over by their time in the recording.
- **Effect names** may not be numeric, repeat an existing effect, or shadow a built-in property (types enforce this; keep a runtime check too).

### Typed song imports

For each `songs/x.mp3`, analysis writes `songs/x.d.mp3.ts` declaring a default export of type `Track<{ bpm: 128; key: "A#m"; ... }>` with literal values, plus a doc comment so hovering shows a summary. With `allowArbitraryExtensions`, `import x from "../songs/x.mp3"` is then fully typed with no language-service plugin. The same goes for every other extension: `x.m4a` gets `x.d.m4a.ts`, and the module hook handles the same list of extensions. At run time a Node module hook resolves `.mp3` imports to `Track` objects built from cached analysis. Prototype: `prototypes/typed-imports`.

Do not build a TypeScript language-service plugin. TypeScript 7 shipped without that API.

## 5. The source graph and tracing

Running a mix file produces a graph of `SourceNode`s (end of `api.ts`). It is the single document the renderer, visualizer and extension read.

- **Every call that makes a new source or mix creates a node**, including each call in a chain. Variables are irrelevant.
- **Every node records** an `id` (creation order within the run), its `loc`, and its full `stack`: every frame of user code that led to the call, innermost first. Capture it from `new Error().stack` with library frames filtered out and `Error.stackTraceLimit` raised. Positions are exact when Node runs `.ts` files with type stripping; no source maps are needed. Prototype: `prototypes/tracing`.
- **The engine keeps every node created during a run**, whether or not it is reachable from an export. Rulers and abandoned experiments must be inspectable.
- **The graph is a DAG.** One source commonly feeds several others.

This supports two queries the tools are built on:

- **Ground up:** given a file and line (or line and column), every node whose stack passes through it, grouped by call chain.
- **Top down:** given any node, the chain of nodes it was built from.

Identity across re-runs: ids restart each run. For the render cache use a content hash of the node's description (section 8). For keeping a UI selection stable use the stack plus occurrence order; accept that it will sometimes miss after large edits.

## 6. Running a mix file

- Run in a child process with a time limit. A mix file only builds descriptions; it must not be able to stall the engine.
- Exports that are `Playable` values (including a default export) are the file's playable things. Find their declaration lines with the TypeScript parser so lenses can sit on them.
- If the file throws, keep the last good graph and report the error as a diagnostic at the failing position.
- Analysis data must be readable synchronously during the run, because code may use `info` (for example `info.beats`). When a run needs analysis that is not cached yet (a new song, a `redetect()` piece), it should fail with a recognisable "needs analysis" signal; the engine then runs the analysis and re-runs the file.

## 7. Analysis

One pass per song, cached under `$MIXIDE_CACHE` keyed by the file's content hash. Everything the editor shows comes from this cache.

Stored per song: the decoded WAV (44.1 kHz stereo, made once by ffmpeg), duration, integrated loudness, beat times, downbeat indexes, fitted BPM when steady, key with confidence, multi-resolution waveform peaks in three bands, and later stem files.

- **One decoder.** Analysis, rendering and waveforms must all read the same decoded WAV. Different decoders emit different amounts of leading padding for MP3 and AAC, which shifts beat grids by tens of milliseconds.
- **Files that will not decode.** Copy-protected files (old `.m4p` purchases, Apple Music subscription downloads) cannot be decoded. Report each by name with the reason and carry on with the rest; never fail the whole scan.
- **Beats and downbeats:** start with Beat This! (PyTorch). Downbeats matter more than BPM: `bar(33)` is useless if bar 1 is wrong.
- **Steady versus drifting tempo.** The music is mostly electronic and pop, with some rock and other genres; nearly all of it has drums. For steady songs, fit one BPM and offset and snap the grid. Otherwise keep the detected beats as they are. Decide by how well a steady grid fits.
- **Sections with their own tempo.** Some songs change tempo or feel partway. `redetect()` on a slice runs beat analysis on just that piece and caches it under the piece's own key.
- **Key:** a chroma-profile method (Essentia or libkeyfinder). Expect roughly a quarter of tracks to be wrong; store and show confidence.
- **Overrides.** A `mixide.overrides.json` pins BPM, first downbeat, key and named cue points per file and survives re-analysis. Named cue points become the `markers` union in the generated type.
- **Stems:** HT-Demucs, four stems, only when a mix uses `.stem()` or `.without()`, as a cancellable background job with progress.

## 8. Rendering

Offline rendering in the engine, played by the visualizer page.

- **Content-addressed cache.** Every node's rendered audio is stored under a hash of its description (kind, arguments, and the hashes of what it is built from, down to the song's content hash). Changing a gain keyframe must not re-stretch anything.
- **Stretcher behind an interface:** `process(input, timeMap, pitchCurve) -> output`. Default candidate is Signalsmith Stretch (MIT; C++ and WASM). Rubber Band R3 (GPL; `rubberband-cli` is installed) is the optional higher-quality back end, run as a separate process. Brief 01 picks by listening. Also support plain resampling ("varispeed") as a tempo mode.
- **Effects:** 3-band isolator from Linkwitz-Riley crossovers, biquad high-pass and low-pass, reverb, delay, sidechain duck, volume. Sidechain compiles to a gain curve from an envelope follower on the key source, so it can be drawn.
- **Master:** loudness-normalise songs at analysis time so 0 dB means the same loudness everywhere; put a limiter on the final output.

### Making it fast

The author accepts "save, then hear it a second or two later" for a first version, and has said that making it snappier will matter a great deal. Design for that from the start:

- **Render only what was asked for.** A preview with a range renders that range, not the song.
- **Render in chunks from the playhead** and stream each chunk to the page as it finishes, so playback starts before the render ends.
- **Render ahead on save.** After each successful run, start rendering the changed nodes of whatever was last played, in the background, cancellable.
- **Keep the engine warm:** one long-lived process, decoded audio memory-mapped, models loaded once.
- **Measure.** Record time-to-first-sound for each example and keep it in `docs/results/`.

A real-time engine (Web Audio worklets running the same stretcher in WASM) is the eventual answer for turning a value while audio plays. It reads the same graph, so it is an added back end, not a rewrite. Do not start it before the offline path works.

## 9. The engine's interface

Command line:

```
mixide analyze [songs/]         analyse new or changed songs; write caches and *.d.mp3.ts
mixide eval <file.ts>           run a mix file; print the graph as JSON
mixide render <file.ts> [--export name] [--node id] [--from …] [--to …] -o out.wav
mixide serve                    start the HTTP + WebSocket server on $MIXIDE_PORT
```

The server speaks JSON over one WebSocket to both clients. Messages needed first: `graph` (after each run), `diagnostics`, `play {node, from?, to?}`, `stop`, `audio-chunk` (or an HTTP range URL to fetch), `playhead`, `reveal {file, line, col}` (page to extension), `select {file, line, col}` (extension to page), `analysis-progress`.

## 10. The extension

Thin: it starts or attaches to the engine, forwards editor events, and turns engine answers into editor UI.

| Feature | How | Shows |
| --- | --- | --- |
| Hover on a song import | generated declaration (no code needed) | `128 BPM · A#m (3A) · 3:23` |
| Play button on each exported `Playable` | Testing API (`TestController`), plus a CodeLens | gutter play button; `▶ Play · 5:12 · Show in visualizer` |
| Play button on each `.preview(...)` | same | `▶ bass swap` |
| Lenses and inlay hints on calls | from the graph, by `loc` | `baby.bar(81)` → `2:30.0`; resolved tempo, stretch %, semitones |
| Diagnostics | from the engine | unresolvable marker, tempo mismatch in a `parallel`, stretch beyond 8%, slice not on a bar line, run errors |
| Cursor follows | selection-change → `select` | the visualizer selects the node(s) made at the cursor |
| Reveal | `reveal` → `showTextDocument` | clicking anything in the visualizer jumps to its call |
| Nudge a number | commands on the literal under the cursor | raise or lower by a step suited to the control, then replay |
| Commands | `registerCommand` | play, stop, render to WAV, open visualizer, rescan songs, re-analyse |

Later: an inspector panel with sliders that rewrite numeric literals, and one spike on whether editor webview insets are usable in desolate's VSCodium.

## 11. The visualizer

A local web page drawing the source graph.

- **Timeline:** a ruler in time; one lane per playing source, with a band-coloured waveform, beat and bar ticks in that source's own numbering, and its control curves drawn over it.
- **Derive waveforms, do not render them:** a slice is a window on its song's stored peaks, gain scales them, tempo stretches the axis. Show effects as curves over the pre-effect waveform until that stage has been played.
- **Every node is selectable and playable**, not only what is in the final mix.
- **History strip:** selecting a layer shows the steps it was built from, in order; each can be played, compared with the step before, or revealed in code.
- **Instances:** when a line ran several times, list the nodes it made, labelled by song and call chain.
- **Names:** label nodes with the variable they were assigned to when there is one.
- **Bookmarks:** `preview()` names appear as a list.
- **Playback:** plays rendered audio from the engine, shows a playhead, and plays from any clicked point.

## 12. Milestones

Each ends in something checkable from a command line.

1. **Spikes in the real workspace** (`docs/briefs/01-spikes.md`). Done when a results note fixes the stretcher, the analysis stack, and confirms audio and WebSockets through desolate.
2. **Analysis and typed imports.** `mixide analyze` writes caches and declarations; overrides file. Done when a test type-checks generated declarations (with `skipLibCheck` off) and hovering an import shows BPM and key.
3. **Core implementation.** Implement `api.ts`: nodes, tracing, markers, controls, runtime checks. No audio. Done when `checks.ts` passes, the examples run and produce graphs, and snapshot tests cover marker resolution, control evaluation and tempo-to-time maths.
4. **Renderer, basics.** Slice, serial, parallel, startAt, gain, tempo, the cache. Done when tests on synthetic click-and-tone songs assert beat alignment and levels in rendered output (see `prototypes/stretch`).
5. **Engine server and a minimal page.** Serve, play a rendered export in the browser through desolate. Done when example 1 plays from a button on the page.
6. **Extension, first pass.** Play buttons, lenses, hints, diagnostics, reveal and cursor-follow.
7. **Visualizer.** Timeline, selection, history strip, instances.
8. **Pitch, effects, sidechain, `extend`.** Done when numeric tests pass (pitch in cents, band energy before and after a cut, gain reduction on kicks, tail present only when extended).
9. **Stems and `redetect`.**
10. **Speed.** The "Making it fast" list, measured against the numbers recorded earlier.
11. **Editing aids.** Nudge commands, inspector panel, keyframe dragging in the visualizer.

Milestones 2 to 4 need no UI and can run unattended.

## 13. Testing

- Never depend on files in `songs/`. Generate synthetic songs in tests: clicks at a known tempo over a tone at a known pitch. Assert on samples.
- `npm run check` must pass at every commit, with every `@ts-expect-error` in `checks.ts` still an error.
- A step that cannot be verified should fail and say why, not report success.
- Put measurements and listening notes in `docs/results/`, dated.

## 14. Decisions

Settled:

- Fluent, immutable API as in `api.ts`. No tempo on a `Mix`. Named effects. One keyframe per call.
- Offline rendering first, played by a web page. Real-time later.
- Python is acceptable in the workspace; the analysis worker is Python.
- Songs are dragged into `songs/` and gitignored.
- The visualizer is its own browser tab.
- No TypeScript language-service plugin.
- Bar 1 is a source's first real bar line, not its start; beats before it are a pickup, and the visualizer shows them as such (author, 2026-12-01). Knock-on details in `docs/questions.md`.
- Stems are written once per song as files in a local cache folder and reused (author, 2026-12-01).
- The extension targets Node 22, the editor's own runtime (author, 2026-12-01; see `docs/results/01-editor.md`).

Open, to be settled by evidence or by asking the author:

- Signalsmith or Rubber Band as the default stretcher (brief 01, by listening).
- Which key detector, and whether Essentia installs on arm64.
- Whether a `"jump"` keyframe exactly at a source's start and the implicit neutral keyframe need an explicit ordering rule.
- How `preview()` should offer "in context" playback.
- Whether the mix as a whole needs an exported audio file, or only playback.
