# Brief 02: the visualization stack, authoring-flow options, MIDI

Read `AGENTS.md`, `docs/spec.md` and `docs/results/01-summary.md` first.

## The author's request (2026-12-01)

> Get going on the full visualization stack. Exercise some creativity to give me different options of what the authoring flow could look and feel like. Something else interesting to add would be MIDI extraction, which could then further be useful for assessing key and understanding if two songs' notes would overlap well.

Decisions made at the same time (recorded in spec section 14 and `docs/questions.md`): bar 1 is a source's first real bar line, and the visualizer shows the beats before it as a pickup; stems are written once per song to a local cache folder and reused; the extension targets Node 22.

## What "the stack" means here

Nothing was implemented before this brief. To draw and play real mixes, the visualizer needs everything under it, so this brief starts milestones 2, 3, 4, 5 and 7 together, each only as far as the visualizer needs:

| Package | Language | Contents | Contract |
| --- | --- | --- | --- |
| `packages/worker` | Python | analysis cache per song: decode, beats, bar grid, key, loudness, three-band peaks, stems, MIDI; typed declarations beside songs | "Analysis cache" below |
| `packages/core` | TypeScript | the implementation of `api.ts`, tracing, and `resolve()` to a timeline | `packages/core/src/resolved.ts` |
| `packages/render` | Python (for now) | renders a resolved `Timeline` to WAV: stretch, pitch, gain, effects, master limiter | reads `Timeline`; see `resolved.ts` |
| `packages/engine` | TypeScript (Node 24) | `mixide eval`, the module hook for song imports, the HTTP and WebSocket server | "Engine API" below |
| `packages/web` | JavaScript modules, no build step | the visualizer and the authoring-flow options | reads `RunResult` and the analysis cache through the engine |

Python for the renderer is an interim choice: the stretchers that work on arm64 today are Python bindings and command lines (brief 01). The spec's Node renderer stays the goal; the `Timeline` contract makes the swap local.

## Analysis cache

One directory per song, keyed by content: `$MIXIDE_CACHE/analysis/<hash>/` where `<hash>` is the first 16 hex digits of the SHA-256 of the song file's bytes.

```
index.json                 at $MIXIDE_CACHE/analysis/index.json: { "<path relative to repo root>": { "hash", "size", "mtimeMs" } }
<hash>/audio.wav           44.1 kHz stereo 16-bit, decoded once by ffmpeg (the one decoder)
<hash>/analysis.json       see below
<hash>/peaks/<n>.bin       three-band peaks at n samples per bin, n in 256, 1024, 4096, 16384:
                           Uint8 triples [low, mid, high] per bin, each the bin's peak |amplitude| in that band,
                           scaled 0..255 against the song's loudest bin of any band. Bands: < 200 Hz, 200 Hz to 2 kHz, > 2 kHz.
<hash>/stems/<name>.wav    drums, bass, other, vocals (HT-Demucs), 44.1 kHz stereo 16-bit, made on request, then kept
<hash>/midi/<part>.mid     note transcription per part: bass, other, vocals (from stems) and mix (from audio.wav)
<hash>/notes.json          the same notes as JSON, plus per-bar pitch-class profiles and a key estimate from the notes
```

`analysis.json` (version 1):

```jsonc
{
  "version": 1, "file": "songs/x.m4a", "hash": "…", "analyzedAt": "…",
  "sampleRate": 44100, "frames": 0, "seconds": 0,
  "loudness": { "integratedLufs": -9.1, "gainDb": -4.9 },        // gainDb brings the song to -14 LUFS
  "detected": { "beats": [/* s */], "downbeats": [/* s */] },    // Beat This!, as detected
  "grid": {
    "bpm": 122.998, "steady": true, "within25Ms": 0.99, "driftMs": 20,
    "beatsPerBar": 4,
    "beats": [/* s: the beats MixIDE uses; the fitted steady grid when steady, else as detected */],
    "bar1": 3,                    // index into grid.beats of bar 1: the first real bar line
    "barStarts": [/* indexes into grid.beats, bar 1 first */]
  },
  "tempoCheck": { "essentiaBpm": 123.0, "librosaBpm": 123.0, "relation": "same" },   // same | double | half | other
  "key": {
    "key": "F", "camelot": "7B", "confidence": 0.94, "agree": false,
    "candidates": [ { "detector": "essentia-edma", "key": "F", "strength": 0.94 }, { "detector": "libkeyfinder", "key": "Fm" }, { "detector": "midi", "key": "F", "strength": 0.8 } ]
  },
  "stems": { "ready": false },
  "midi": { "ready": false }
}
```

`notes.json` (version 1): `{ "version": 1, "parts": { "<part>": [ [start s, end s, midi pitch, velocity 0..1], … ] }, "bars": [ { "t": s, "pc": { "<part>": [12 weights, C first] } } ], "key": { "key": "Am", "strength": 0.8 } }`. Per-bar pitch-class weights are note duration times velocity within that bar, per part; the visualizer computes how well two songs' notes overlap from them.

## Engine API

`node packages/engine/src/cli.ts serve` serves on `0.0.0.0:$MIXIDE_PORT`:

```
GET  /                                 packages/web
GET  /api/songs                        [{ path, hash, seconds, bpm, key, camelot, steady, … }] from the cache
GET  /api/songs/<hash>/analysis        analysis.json
GET  /api/songs/<hash>/peaks/<n>       peaks binary
GET  /api/songs/<hash>/notes           notes.json (404 until made)
GET  /api/songs/<hash>/audio[?stem=x]  WAV, with Range support
GET  /api/mixes                        mix files under mixes/ and examples/
GET  /api/mixes/<path>/run             RunResult (runs the file in a child process with a time limit)
POST /api/render                       { file, export? | nodeId?, from?, to? } -> { url } of a cached WAV
POST /api/reveal                       { file, line, col }: opens it in the editor (codium --goto)
WS   /ws                               server -> page: run (a fresh RunResult after a mix file is saved),
                                       analysis-progress, render-progress; page -> server: subscribe { file }
```

## Authoring-flow options

Several distinct options, each a page of the visualizer working on the author's real songs, so the author can choose by trying them. Each should be different in what the author does first and where the code comes from, not only in how it looks. They share the engine, the data and the drawing code.

## Deliver

Packages as above with tests that use only synthetic audio; `npm run check` passing; results in `docs/results/02-*.md`; and a short guide for the author to try each option.
