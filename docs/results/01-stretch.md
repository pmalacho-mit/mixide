# Spike 3: stretch quality

Date: 2026-12-01. Numbers measured by an agent on 4 arm64 cores. **Listening: not yet done.** The author's verdicts go in the table at the end.

## The prototype's numbers in this workspace

```
$MIXIDE_CACHE/venv/bin/python prototypes/stretch/stretch_test.py
```

```
input                              dur= 30.00s  tempo=120.00  f0= 220.00Hz
signalsmith tempo 120->128         dur= 28.12s  tempo=128.07  f0= 220.02Hz  speed=  135x realtime
signalsmith pitch +3 st            dur= 30.00s  tempo=119.69  f0= 262.47Hz  speed=  133x realtime
signalsmith both                   dur= 28.12s  tempo=127.72  f0= 262.47Hz  speed=  117x realtime
rubberband R3 tempo 120->128       dur= 28.13s  tempo=128.00  f0= 219.73Hz  speed=   21x realtime
rubberband R3 pitch +3 st          dur= 30.00s  tempo=119.98  f0= 262.00Hz  speed=   15x realtime
rubberband R2 both                 dur= 28.05s  tempo=128.04  f0= 261.21Hz  speed=   57x realtime
rubberband glide 0->+3 st: dur=30.08s tempo=120.02  f0 @1s=222.4 @15s=240.4 @29s=260.6  (expect ~221, ~240, ~260)  speed=16x
```

The README's claims hold: durations exact, pitch within about 6 cents (Signalsmith +3 st lands on 262.47 Hz against 261.63, +5.5 cents), kick spacing within 0.3 %. Both run faster here than on the 2 x86-64 cores the README used: Signalsmith 117 to 135x real time (was 61 to 72), Rubber Band R3 15 to 21x (was 11 to 16).

## Renders of the author's songs

```
$MIXIDE_CACHE/venv/bin/python spikes/stretch/render.py    # 85 files under $MIXIDE_CACHE/spike01/listen/stretch
$MIXIDE_CACHE/venv/bin/python spikes/stretch/verify.py    # numeric checks of every file
```

Five songs, chosen to differ: Fireball (latin pop), Silent Treatment (William Orbit mix, electronic), Doin' it Right (vocoder vocals), A Bar Song (country and hip-hop, acoustic guitar), Girl U Want (live band). For each, 30 s starting on the first detected bar line 40 % into the song.

Six cases: tempo +3 %, +8 %, -8 %; pitch +2 and -3 semitones; and a tempo glide from as recorded to +8 % over 16 bars, with a time-map keyframe on every detected beat.

Three stretchers:

| Name | What | How it is driven |
| --- | --- | --- |
| `signalsmith` | Signalsmith Stretch, default preset | python-stretch 0.3.1, in process |
| `rb-r3-lib` | Rubber Band R3 ("finer"), offline | pylibrb 0.1.2 against librubberband 3.3.0, in process |
| `rb-r3-cli` | Rubber Band R3 | `rubberband -3` 3.3.0 as a separate process, through WAV files |

### Speed, as a multiple of real time (median over 5 songs, range)

| Stretcher | tempo +3 % | tempo +8 % | tempo -8 % | pitch +2 | pitch -3 | glide |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| signalsmith | 112x (110-114) | 119x (118-122) | 102x (100-103) | 110x (108-112) | 111x (109-114) | 108x (103-112) |
| rb-r3-lib | 18x (18-18) | 18x (18-18) | 16x (16-16) | 14x (14-14) | 17x (17-17) | not run (see below) |
| rb-r3-cli | 17x (7-17) | 18x (8-18) | 16x (6-16) | 14x (8-14) | 16x (9-16) | 16x (14-18) |

Signalsmith is about **6 to 7 times faster** than Rubber Band R3. The command line costs nothing measurable over the library except on its first calls (the 6 to 9x minimums), which include process start and cold file caches.

### Does each render do what was asked?

Output lengths are within 4 ms of the expected length for every one of the 85 renders.

Timing is checked by warping the original's onset envelope through the expected time map and correlating it with the render's. A correct render scores near 1 at 0 ms lag. The same comparison with a map that is 1 % off scores a median of 0.12, so the measure is sharp. Pitch is checked by cross-correlating mean chroma against the original.

| Stretcher | Tempo cases: onset match (min / median) | Pitch unchanged in tempo cases | Pitch cases: shift as asked | Pitch cases: onset match | Glide: onset match (if it were constant instead) | Glide: pitch unchanged |
| --- | --- | --- | --- | --- | --- | --- |
| signalsmith | 0.967 / 0.983 | 15/15 | 10/10 | 0.988 / 0.993 | 0.979 (0.168) | 5/5 |
| rb-r3-lib | 0.939 / 0.973 | 15/15 | 10/10 | 0.969 / 0.980 | not run | - |
| rb-r3-cli | 0.959 / 0.979 | 15/15 | 10/10 | 0.975 / 0.983 | 0.976 (0.168) | 5/5 |

All three are numerically correct on every case they ran. None of this says how they sound.

## Findings along the way

1. **python-stretch is not safe for small streaming blocks.** Its `process()` takes one fixed ratio per call. Called on consecutive blocks with a ratio other than 1, the pitch drifts: on a 220 Hz sine at a ratio of 1.08, 2048- and 4096-sample blocks come out at 214.4 Hz (-45 cents). 8192-sample blocks are right at a steady ratio but +17 cents while the ratio is moving; 16384 is within 4 cents. The first glide renders used 2048-sample blocks, and the chroma check caught a pitch change on 5 of 5 songs. The renders in the listening set use 16384. The engine should drive the Signalsmith C++ library (or its WASM build) directly with explicit input and output sample counts, not this binding.
2. **pylibrb's `set_keyframe_map()` rejects a Python dict** in this build (no `std::map` conversion compiled in), so the in-process Rubber Band glide was not rendered. The command line's `--timemap` works.
3. **The two Rubber Band R3 paths are not sample-identical.** Correlation between library and command-line output is -0.21 to 0.55, and their difference is about as loud as the signal (-1.3 to +3.1 dB), although both are numerically correct. That is phase-level difference (different block sizes and options), which may or may not be audible; both are in the blind set.
4. **Beat This! misreads the tempo of stretched audio more often after Rubber Band.** Measuring tempo by running Beat This! on each render was the first check tried. It was off by more than 1 % on 14 of 55 Rubber Band renders and 3 of 30 Signalsmith renders, by up to 31 %, while the onset check above shows the timing is right. It is a hint that Rubber Band changes transients more, not a verdict on sound. It also means Beat This! is not a good tempo meter for tests of the renderer; use the onset-envelope comparison or synthetic clicks (as `prototypes/stretch` does).

## Listening (for the author)

The set is on the spike page, tab "Stretchers": 30 cases, each the original plus the stretchers labelled Version A, B and C in a different random order per case. Answers save as you click. `python3 spikes/sound/answers.py` unblinds them.

| Case | Best | Worst | Notes |
| --- | --- | --- | --- |
| *pending* | | | |
