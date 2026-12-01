# Brief 01: summary

Date: 2026-12-01. Details, commands and numbers are in `01-environment.md`, `01-sound.md`, `01-stretch.md`, `01-beats-keys.md`, `01-stems.md` and `01-editor.md`. **Still open:** the author's listening (stretcher choice, click tracks, key chords, stems) and the editor checks that need eyes; see "For the author" at the end.

## The spec's assumptions

| Assumption (spec section) | Held? | Evidence |
| --- | --- | --- |
| Every native dependency has an arm64 Linux build (2) | **Partly** | 3 of 7 Python packages have no arm64 wheel (demucs 4.1's `sphn`, essentia, pylibrb). All three now work, by pinning or building from source: `spikes/env/install-extras.sh`. `check-stack.py` passes 10 of 10 |
| The VM has no sound device; a web page plays audio (2) | Yes | No `/dev/snd`. The page in the Mac's Chrome played a WAV after a click, and again when a WebSocket message said so |
| `http://$DESOLATE_DEV_HOSTNAME:<port>` reaches a server on `0.0.0.0` (2) | Yes | Page, WAV, WebSocket (0.6 ms median round trip) and chunked HTTP all work, with no buffering by the proxy |
| Outbound 80/443 to named hosts works (2) | Yes | PyPI, GitHub, npm, `cloud.cp.jku.at` (Beat This!), `dl.fbaipublicfiles.com` (Demucs) |
| ffmpeg decodes the author's files; one decoder fixes padding (7) | Yes | 11 of 11 `.m4a` (all AAC) decode. AAC priming (2112 samples) and MP3 delay are trimmed; a click comes back within 0.4 ms. No MP3 or ALAC among the songs: tested on generated files |
| Undecodable files are reported by name (7) | **Not by ffmpeg alone** | A truncated `.m4a` exits 0 with no audio. A file marked `drms` (FairPlay) is decoded as AAC. `decode.sh` catches both by checking decoded length and codec tag |
| Beat This! for beats and downbeats (7) | **10 of 11 songs** | 40x real time. Fails throughout on one song (Mate Um Bonito: 200 to 310 BPM; librosa and Essentia agree on 138). Beat times are rounded to 20 ms frames; raw downbeats over-detect |
| Steady versus drifting, decided by how well a grid fits (7) | Yes, with the right fit | 5 songs fit one grid at ≥ 97 %; the rest are clearly separated (17 to 73 %; 93 % with a half-beat-off intro). A least-squares fit over counted beats fails (100+ ms residuals); a phase-coherence fit works |
| `redetect()` for sections with their own tempo (7) | **Rarely needed, and didn't help where needed** | On the song that changes tempo, whole-song beats already follow it (97 to 100 % agree with per-section analysis). On the song that changes feel, per-section analysis is no better |
| Essentia installs on arm64 (14, open) | **Only from source** | Builds from git in 2.5 min, without FFmpeg (needs ≥ 7.1; Ubuntu has 6.1) |
| About a quarter of keys wrong (7) | **Unknown yet** | The two detectors disagree on 4 of 11 (1 relative, 1 parallel, 2 unrelated); the author's ears decide which is right |
| HT-Demucs as a background job (7) | Yes | 2.5x real time (96 s per 4-minute song), 2.4 GB peak (3.3 GB for 7:42), stems sum back within -30 dB. ONNX not needed |
| Signalsmith default, Rubber Band R3 optional as a separate process (8) | **Numerically yes; sound pending** | Both are exact on every case: tempo ±8 %, pitch +2/-3 and a 16-bar glide. Signalsmith runs at about 110x real time, Rubber Band R3 at about 16x |
| Node runs `.ts` with exact positions (5) | Yes | Both prototypes behave as their READMEs say |
| `x.d.mp3.ts` gives a typed import with hover in the editor (4) | Yes; hover still to be seen | The editor's TypeScript (6.0.2, bundled) reports only the deliberate error; tsserver's hover text is the doc comment, on the identifier, not the path string |
| A local VSIX installs; gutter play buttons appear (10) | Installs; buttons pending | `codium --install-extension` works and the extension activates with no reload |

## Recommendations

- **Stretcher: Signalsmith Stretch as the default, provisionally.** It is MIT-licensed, about 7x faster than Rubber Band R3, and numerically as exact. Rubber Band R3 should stay the optional back end, through the command line, whose `--timemap` handles glides. *This rests on numbers only*: the spec says to pick by listening, and the blind set is waiting. If the author clearly prefers Rubber Band, swap the default. Either way the engine must drive Signalsmith's C++ library (or WASM) directly: the Python binding drifts in pitch with small blocks.
- **Beat tracker: Beat This!, cross-checked by Essentia's `RhythmExtractor2013`.** Beat This! was right on 10 of 11 songs, followed a live band's tempo, and gives downbeats. The cross-check caught its one failure and both double-time candidates; it costs 2 to 5 s per song (about 95x real time). Fit the BPM and bar 1 from all the beats, never from the raw output (see changes 3 and 4).
- **Key detector: Essentia `KeyExtractor` (edma profile), with libkeyfinder as a second opinion,** pending the key-check listening. Essentia gives a strength (low on 3 of the 4 disagreements) and is 5x faster; libkeyfinder gives no confidence. Store both; a disagreement is itself the most useful confidence signal.
- **Separator: HT-Demucs via `demucs==4.0.1`** on CPU, as a cancellable background job with cached results.

## Changes the spec needs (proposed; spec and `api.ts` not edited)

1. **Section 2, environment:** fold `spikes/env/install-extras.sh` into `.devcontainer`: apt `libfmt-dev librubberband-dev libfftw3-dev libyaml-dev libsamplerate0-dev libeigen3-dev cmake patchelf`; `demucs==4.0.1`; pylibrb built against `nanobind<2` without build isolation; Essentia and libkeyfinder from git. Install torch from the CPU wheel index (saves 3.3 GB). Pin versions.
2. **Section 7, files that will not decode:** do not trust ffmpeg's exit status. Check the codec tag (`drms`, `drmi`, `enca` mean copy-protected) before decoding, and fail when the decoded length falls short of the container's.
3. **Section 7, beats:** fit BPM and offset by phase coherence over all beats (Beat This! times are rounded to 20 ms). Snap to one grid when at least 95 % of beats sit within 25 ms of it; otherwise keep the detected beats. Decide bar 1 by the majority phase of detected bar starts, not the first one. Run a second tempo estimator, and when it disagrees, report it as a diagnostic ("Beat This! 162, others 81: double time?") rather than silently trusting Beat This!.
4. **Bar 1 of a whole song** (section 14's open question, widened): 4 of 11 songs have detected beats before their first bar line (pickups). `api.ts` says bar 1 is where a source begins. For a Track, that puts bar 1 on a partial bar, and `bar(33)` would land a beat or three before the musician's bar 33. Proposal: a Track's bar 1 is its first detected bar line, with the pickup reachable as beats before it, or a `pickup` count in `TrackMeta`. This needs the author's decision.
5. **Section 7, `redetect()`:** keep it, but expect it to matter rarely. The `hint` (BPM, beats per bar) is the useful part where the tracker is confused (Dance X). Consider `mixide.overrides.json` beats-per-bar and BPM per section as well.
6. **Section 7, key:** store every detector's answer plus Essentia's strength, and show both in the hover when they differ ("F minor / F major?").
7. **Section 8, renderer tests:** measure tempo of rendered audio by onset-envelope comparison or synthetic clicks, not Beat This!. It misreads stretched audio (17 of 85 renders off by more than 1 %, though the timing was right). Synthetic test songs need a backbeat: Beat This! locked onto loud off-beat hi-hats.
8. **Section 7, stems:** memory grows with song length (3.3 GB at 7:42 on an 8 GB VM with no swap). Separate long songs in overlapping pieces, and store stems as FLAC (four 16-bit WAVs are 170 MB per 4-minute song).
9. **Section 10, the extension:** it runs in the editor's own Node 22.21.1, not the workspace's Node 24, so target Node 22. The editor bundles TypeScript 6.0.2, not 7; the "no language-service plugin" decision still stands. `codium --install-extension` takes 1.5 to 3.5 minutes because it waits on the browser tab; for scripted installs use the server binary's CLI mode (0.16 s).
10. **Section 11, playback:** the author's output device reports 264 ms latency (`AudioContext.outputLatency`). The playhead must subtract it or it will run visibly early.

## Surprises

- PyTorch installed its **CUDA** build on a CPU-only arm64 VM: 3.3 GB of unused `nvidia-*` packages.
- `*.localhost` is a **secure context**, and COOP/COEP headers make the page **cross-origin isolated** through desolate. AudioWorklet and `SharedArrayBuffer` are available, so the real-time engine is not blocked by the browser.
- Beat This! **fails completely on one ordinary-sounding song** while two classical estimators agree. It also misreads stretched audio, and Rubber Band output more often (14 of 55) than Signalsmith's (3 of 30). That is a hint about transients, not a verdict.
- pylibrb and the `rubberband` CLI, both R3 on librubberband 3.3.0, do **not produce the same samples**: correlation only -0.2 to 0.55 between them. Whether that is audible is in the blind set.

## For the author

The spike page is at **http://pmalacho-mit--mixide-main-bbe921.localhost:4747**. If it doesn't load, run `node spikes/sound/server.ts`. Answers save as you click.

1. **Sound check** tab: press "Stream over WebSocket" once and let it run the minute. The first run's timings were mixed up by a page bug, now fixed.
2. **Stretchers**: 30 blind cases. These decide the default stretcher.
3. **Beats** (11 songs), **Keys** (11), **Stems** (3).
4. The editor checks in `01-editor.md`, "Morning steps": the hover text, gutter play buttons, and surviving a restart.

Then `python3 spikes/sound/answers.py` prints the unblinded answers for the pending tables in each note.
