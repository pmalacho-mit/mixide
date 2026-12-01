# Renderer: packages/render

Date: 2026-12-01. Built and measured by an agent on 4 arm64 cores, no GPU. **No listening has been done**; a comparison set for the author is listed at the end.

```
PYTHONPATH=packages/render $MIXIDE_CACHE/venv/bin/python -m mixide_render run.json -o out.wav [--export NAME | --preview NAME | --node ID] [--from S] [--to S] [--stretcher signalsmith|rubberband|varispeed|signalsmith-py]
$MIXIDE_CACHE/venv/bin/python -m pytest packages/render                                          # 59 tests, synthetic audio, about 15 s
PYTHONPATH=packages/render $MIXIDE_CACHE/venv/bin/python packages/render/bench.py               # speed table below
```

Options, output events and the cache layout are in `packages/render/README.md`.

## What is implemented

| Part | State |
| --- | --- |
| Input | A `Timeline`, or a `RunResult` with `--export`, `--preview` (uses its `from`/`to`) or `--node`. Song hashes come from `RunResult.songs`, `--songs`, or `$MIXIDE_CACHE/analysis/index.json`. A `RunResult` with `ok: false` is refused |
| Songs | `audio.wav`, or the stem files (`keep` one, or the sum of all but `without`), with `loudness.gainDb` applied. Missing stems fail, naming the song and `python -m mixide_worker stems <song>` |
| Stretchers | `signalsmith` (default), `rubberband`, `varispeed`, `signalsmith-py`, all behind `process(audio, plan)` where the plan is the clip's map and pitch curve. A clip with no tempo or pitch change is copied without a stretcher |
| Per clip, in signal order | stretch and pitch, then `gain`, then effects in order. Silence between `audioEnd` and `end`, which controls and effects run through; nothing after `end` |
| Curves | neutral before the first point, ramp from neutral at the item's start, hold after the last; `jump`, `linear`, `exp`, `smooth`; per-second ramps even in seconds, per-beat ramps even in song time through the clip's map |
| Effects | `eq3`, `highpass`, `lowpass`, `reverb`, `delay`, `duck`, `volume` |
| Buses | items summed, then the bus's gain and effects; nothing after the bus's end |
| Master | look-ahead peak limiter, ceiling -1 dBFS by default |
| Ranges | `--from`/`--to` render the same samples as that range of a full render (tested to < 1e-5) |
| Cache | stretched clip audio on disk, keyed by content; gain, effects and position never re-stretch |
| Engine output | JSON lines on stdout (`progress`, `done` with speed and cache hits, `error`); words on stderr |

## Speed

### 3-minute synthetic timeline (`bench.py`)

Two 100 s clips of clicks over a tone (120 and 126 BPM) both played at 124 BPM, blending for 20 s: smooth per-beat gain fades, an exponential high-pass sweep, an eq3 low cut, and a reverb on the bus. Clip b is pitched +1 semitone (not under varispeed, which refuses pitch). Wall time of the whole command, process start included; "x" is audio seconds per wall second.

| Stretcher | Cold (empty render cache) | Stretching alone, per clip stream | Warm, same timeline | One gain keyframe changed | 10 s range, warm |
| --- | ---: | ---: | ---: | ---: | ---: |
| signalsmith | 2.78 s (65x) | 78x | 1.38 s (131x) | 1.35 s (133x) | 0.73 s |
| rubberband | 8.70 s (21x) | 15x | 1.46 s (123x) | 1.36 s (132x) | 0.67 s |
| varispeed | 3.09 s (58x) | 52x | 1.30 s (138x) | 1.31 s (138x) | 0.64 s |
| signalsmith-py | 3.30 s (55x) | 54x | 1.42 s (127x) | 1.30 s (138x) | 0.70 s |

The warm and gain-change renders hit the stretch cache for both clips (2 hits, 0 misses) with every stretcher. Two clips stretch in parallel threads (the C shim, the `rubberband` processes and the numba kernels release the GIL). Of a warm render's 1.4 s, about 0.3 s is starting Python and importing, 0.7 s effects (mostly the reverb and eq3), 0.16 s the limiter, 0.15 s writing the WAV.

One-off costs, not in the table: compiling the Signalsmith shim on first use (1.6 s, once per change to its sources) and numba compiling the effect kernels in a new `$MIXIDE_CACHE` (about 1.5 s, once).

### Real songs (not a test; songs are never used in tests)

Silent Treatment (114 BPM) bars 17 to 64 into Scandalism (116 BPM) bars 9 to 56, both at 118 BPM, 163 s. Scandalism enters at 1:05, +1 semitone, fading in over 32 beats with its bass cut by eq3 until 1:21; Silent Treatment is high-pass swept and faded out from 1:13 to 1:30. Measured while other agents kept the 4 cores busy (load average about 4.3), so the spread is wide:

| Stretcher | Cold | Warm |
| --- | ---: | ---: |
| signalsmith | 2.5 to 3.3 s (49 to 65x) | 1.28 s (142x) |
| rubberband | 7.7 to 8.7 s (19 to 21x) | 1.19 s (155x) |
| varispeed (no pitch shift) | 3.0 s (57x) | 1.27 s (147x) |
| signalsmith-py | 4.4 s (38x) | 1.23 s (150x) |

The limiter took at most 0.4 dB off (Signalsmith's output peaks a little higher than the others').

## Test results

59 tests pass (`pytest packages/render`, 14 s). All use synthetic songs written into a temporary `$MIXIDE_CACHE` (4 kHz clicks on every beat over tones, kicks for the duck, three sines for eq3, stems as files) and hand-written timelines following `resolved.ts`. Measured values:

| What | Result |
| --- | --- |
| Placement without stretching | clicks within 1 ms of the map; exactly silent before the clip's start and after its end |
| Tempo change via the map (120 to 127.2 BPM) | click errors: signalsmith -0.03 to +0.46 ms, rubberband -0.12 to +0.27, varispeed -0.04 to -0.02, signalsmith-py -0.11 to +0.45; spacing within 0.2 % |
| Tempo glide, per-beat map points (as recorded to +8 % over 16 beats) | click errors: signalsmith up to +0.49 ms, rubberband +1.66, varispeed -0.05, signalsmith-py +0.59 |
| Pitch +3 st (target 261.63 Hz) | signalsmith 262.47 Hz (+5.6 cents), rubberband +0.0 cents, signalsmith-py +5.6 |
| Pitch -5 st | signalsmith +2.1 cents, rubberband -0.0 cents |
| Pitch keeps tempo (+4 st) | clicks within 3 ms for all three |
| Varispeed at 1.06x | pitch +100.9 cents as expected (within 1 cent) |
| Pitch jump and linear ramp (signalsmith) | within 8 cents either side of the jump; ramp midpoint within 25 cents |
| Gain | -6 dB constant within 0.02 dB; a linear fade 0 to -60 dB hits -15/-30/-45 dB within 0.3 dB and is exactly silent after; a per-beat ramp through a tempo change reaches -12 dB where the song time is halfway (a per-second ramp would give -15 dB) |
| eq3 | all bands keyframed at 0 dB: 80 Hz, 700 Hz and 6 kHz within 0.05 dB; low cut: 80 Hz -32.1 dB, others within 0.1 dB; mid cut: 700 Hz below -25 dB; high -6: 6 kHz -6.0 dB |
| High-pass sweep 20 Hz to 2 kHz (exp) | 80 Hz untouched at the neutral cutoff, -3.1 dB as the cutoff passes it, below -40 dB at the end; 6 kHz within 0.2 dB |
| Low-pass sweep 20 kHz to 300 Hz | 6 kHz below -40 dB at the end; 80 Hz within 0.3 dB |
| Reverb | RT60 slope within 25 % of `decay` |
| Delay | echoes 0.3 s after every click, within 2 ms |
| Duck, depth -12 on kicks | -12.00 dB just after each kick; -1.53 dB just before the next (150 ms release) |
| Effect tails | reverb and delay: exactly silent past the clip's end; after `extend` the tail is -9.6 dB (reverb) and -4.3 dB (delay) relative to the dry signal, exactly silent past the new end, and unchanged before the old end |
| Effects with no keyframes | output identical to dry |
| Buses | a bus is the sum of its items (to 1e-6); bus gain -6 dB and low-pass 500 Hz apply to the sum; a bus reverb tail stops at the bus's end; pitch on a bus refused |
| Limiter | peak at or under the ceiling (-1 and -6 dBFS) on a signal driven 18 dB over; quiet audio passes unchanged |
| Range rendering | `[7.3, 11.1)`, `[0, 2.5)` and `[12, end)` of a timeline with a glide, pitch, high-pass, reverb, delay, duck, eq3 and bus effects: max difference from the full render below 1e-5, with signalsmith and rubberband |
| Cache | second render: 1 hit, identical samples; gain keyframe changed: 1 hit, level -6 dB as asked; pitch changed: 1 miss; clip moved in the mix: 1 hit |
| Stems | `keep drums` has the clicks and no tones (below -70 dB); `without drums` has no clicks; the two sum to the full song within 3e-4 |
| Errors | a delay without `time` names `mixes/x.ts:12:5`; missing stems name the song and the command; rubberband with varying pitch and varispeed with pitch are refused |
| Command line | progress lines end at done = total; `done` has speed and cache hits; a preview renders its bookmarked 1.5 s; float output; an unknown export exits 1 with a JSON error and writes nothing |

## Design choices

**Signalsmith through a C shim, not python-stretch.** The python-stretch binding does seek, process, flush and reset inside every `process()` call, so consecutive calls are independent streams, not one stream. Measured on a 220 Hz tone at a rate of 1.08, cutting a clip into independent calls and crossfading them: level dips of -5 to -7 dB at the joins with 512 to 2048-sample crossfades, and the pitch reads -10 cents with 16384-sample pieces (-0.5 cents with 10 s pieces). So the default drives Signalsmith Stretch's C++ API directly as one stream per clip: a 40-line `extern "C"` shim (`mixide_render/native/signalsmith_shim.cpp`) loaded with ctypes, built with `g++ -O3` into `$MIXIDE_CACHE/render/lib/<hash of sources>/`. The headers (Signalsmith Stretch 1.1.1 and signalsmith-dsp 1.6.1, MIT, licences included) are vendored from the python-stretch 0.3.1 sdist, so the algorithm is the one brief 01 measured. Each 512-sample output block is fed exactly the input samples the map gives for it (cumulative rounding, so no drift), and the transposition is set per block. On a tone through a 32-beat glide its level stays within ±0.3 dB, like Rubber Band's and varispeed's; through `signalsmith-py`, which has to join regions, it dips to -2.6 dB at the joins. Signalsmith reads about 5.6 cents sharp at +3 semitones, as in brief 01; that is the library, not the driving.

**Latency.** At stream time `m` the stretcher has been fed up to input position `pos(m) + inputLatency`, and the first `outputLatency` output samples are dropped; then output sample `j` corresponds to `pos(j)`. Pitch for block `m` is the pitch curve at `j = m`. Clicks land within half a millisecond.

**Context.** Every stretcher sees real song audio before the clip's first sample and after its last (Signalsmith's pre-roll, Rubber Band's one second either side), then the output is cut hard at the clip's start and `audioEnd`. The cost is that the last ~60 ms of a clip carries a little smear of whatever follows its end in the song (half a Signalsmith block). The alternative, zero padding, would make every clip fade at its edges. Cuts are hard; there are no automatic de-click fades (rule 1).

**Whole clips are stretched, effects run on windows.** A clip's stretched audio is always made for the whole clip, so it is identical whatever range is asked for, and it is what the cache holds. Gain, effects and buses then run only over the requested window, extended backwards by each effect's pre-roll (14 time constants of its slowest state: filters from their lowest cutoff and highest q, reverb 2.2 x decay, delay until feedback falls by 120 dB, duck 2.1 s, limiter 2.1 s). A range is rendered from items that overlap it; others are skipped.

**Curves.** `-60 dB` and below is exactly silent (api.ts: "-60 is silent"). `exp` between two values of the same sign is geometric; otherwise (for example 0 to -60 dB) it is a straight line, which for dB values is already "equal ratios per step". `smooth` is smoothstep. Per-beat ramps are even in song time through the clip's map, which is even in beats wherever the song's grid is steady.

**Effects.**

| Effect | Choice | Why |
| --- | --- | --- |
| eq3 | Linkwitz-Riley 4 crossovers at **200 Hz and 2 kHz**; the low band goes through the matching 2nd-order all-pass so the three bands sum flat (measured within 0.05 dB); `-60` removes a band | the same bands the visualizer's waveform peaks use (brief 02), so a cut removes what is drawn in that colour; a typical DJ-isolator range. Cutting one band leaves its neighbours' 24 dB/octave skirts: removing the low band takes 80 Hz down 32 dB, not to silence |
| high/low-pass | RBJ biquads, coefficients from cutoff and q every 32 samples; cutoff clamped to 10 Hz to 21.6 kHz | as the spec says. Once an effect has a keyframe it filters at the neutral cutoff before it (20 Hz or 20 kHz), which is inaudible but not bit-identical to dry |
| reverb | Freeverb (8 combs, 4 all-passes, stereo spread 23); each comb's feedback set so it decays 60 dB in `decay` seconds; wet calibrated so white noise comes out as loud wet as dry at decay 1.5 | standard, cheap, measurable RT60 |
| delay | one feedback line, `time` from settings in seconds; wet is the echoes only | |
| mix (reverb, delay) | `out = (1 - mix) x dry + mix x wet` | the usual dry/wet meaning; at mix 0.3 the dry is 3 dB down. The author may prefer "dry + mix x wet" for DJ-style echoes; it is one line to change |
| duck | key = `settings.by` rendered on its own (no limiter); peak follower, 2 ms attack, 150 ms release; the key's level maps from -30 dBFS (no reduction) to -10 dBFS (full depth); gain = -abs(depth) x that amount | the example writes `depth(-8)`; taking the absolute value makes `depth(8)` mean the same. Absolute thresholds keep a range render equal to the full render (a threshold relative to the key's own peak would depend on the range). The function that makes the gain curve (`effects.duck_gain_db`) is what the visualizer could draw |
| limiter | gain = moving average (5 ms) of the running minimum of required gain over a 5 ms look-ahead, with an exponential 150 ms release | provably never above the ceiling; a final clip only guards float rounding |

Effects without a keyframe are skipped (reverb and delay need a `mix` keyframe, duck a `depth` keyframe), and reverb and delay only run from their pre-roll before their first non-zero mix, which is what makes a reverb that comes in at the end of a 3-minute bus cheap.

**Cache key.** Renderer version, stretcher name and version, song hash, stem choice, loudness gain, the clip's map and pitch curve with times relative to the clip's start (a point before the start counts as at the start), and its length in samples. A clip moved in the mix, or with new gain, effects or bus controls, reuses the stretched audio. Files are written to a temporary name and renamed.

## Deviations, and what `resolved.ts` does not say

- **Default stretcher not via python-stretch.** It is via the same library through a compiled shim (above). `signalsmith-py` keeps the python-stretch path as a fallback when no compiler is available.
- **Rubber Band cannot do a varying pitch together with a map.** Its `--pitchmap` forces realtime mode, and in realtime mode it prints "Cannot specify key frame map in RT mode" and drifts (clicks 2.4 ms late after 4 s in a check). The renderer refuses such clips with that explanation. A constant pitch is fine (`-p`, offline, exact).
- **Varispeed refuses pitch keyframes**, since pitch cannot move independently of speed.
- **Per-beat ramps on a Bus are even in seconds.** A Bus has no map, so there is nothing to interpolate through. The resolver being written in `packages/core/src/lines.ts` already writes such ramps as per-second points at every beat, so this only matters for a `per: "beat"` point that reaches a Bus anyway (example 4's `swept` high-pass over a tempo glide is the case to check).
- **Per-beat ramps on a clip are even in song time**, through `map`, as the `Curve` comment says. That is exact in beats for a steady grid; for a drifting song, interpolating through `Clip.beats` would be exact. The contract should say which it means.
- **The duck's `settings.by` timeline is taken to be in absolute mix time** ("in this item's mix time"). The resolver in progress (`packages/core/src/timeline.ts`) shifts it to where `by` sits in the root, which agrees.
- **A delay's `time` is one number in seconds.** On a source whose tempo changes, a delay written in beats does not follow the tempo (the resolver in progress converts it at the clip's starting tempo). *Proposal:* resolve `time` per beat as a curve, or document that it is fixed at that tempo.
- **Shapes agree with the resolver.** `lines.ts` defines `exp` (same-sign, non-zero values only, else linear) and `smooth` (smoothstep) exactly as the renderer does, so the visualizer will draw what is played.
- **No Timeline from `packages/core` has been rendered yet.** `resolve()` was not finished while this was built, so every timeline here is hand-written from `resolved.ts`. The resolver's clip `map` covers `[start, audioEnd]` only; the renderer extends its end segments through an `extend`, which is what per-beat ramps in the extension need.

## Not done

- **No cache for the post-gain stages.** Only stretched audio is cached; gain, effects, buses and the limiter run on every render (0.9 s of a warm 3-minute render). A clip-level cache of effect output would make edits to one clip cheaper still.
- **No cache eviction.** A 100 s clip is 35 MB of float32; the directory grows until deleted.
- **No chunked rendering from the playhead** (spec section 8). `--from`/`--to` is the building block: it already gives the same samples as the full render.
- **The duck's gain curve is not written out** for the visualizer, though the function that makes it exists.
- **Pitch changes take effect per 512-sample block** in Signalsmith (11.6 ms steps), and per region in `signalsmith-py`.
- **Temporary cache files** of a process killed while writing (`.<key>.*.tmp.npy`) are not cleaned up.
- **Sound quality is unjudged.** Everything above is measured, not heard.

## For the author: listening

`$MIXIDE_CACHE/listen/render-02/blend-{signalsmith,rubberband,signalsmith-py,varispeed}.wav`: the real-song blend above (Silent Treatment into Scandalism at 118 BPM; Scandalism enters at 1:05 with its bass cut until 1:21; Silent Treatment is swept and faded out from 1:13 to 1:30). The varispeed version has no pitch shift on Scandalism, so it is in a different key from the others. Worth listening for: smeared drums or phasiness in the stretched parts, the high-pass sweep and the bass swap. `signalsmith-py` makes no joins in this blend (both clips run at a constant rate and pitch), so it is the same algorithm as `signalsmith`, run in one call per clip instead of a stream.

| File | Notes |
| --- | --- |
| *pending* | |
