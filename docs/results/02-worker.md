# Brief 02: the analysis worker (`packages/worker`)

Date: 2026-12-01. Measured by an agent on 4 arm64 cores with 7.7 GiB of memory and no swap, **while other agents were building the engine, renderer and page on the same machine** (load average 2.3 at the start of the analysis run, 4.0 during stems). The timings are therefore upper bounds. Nothing here is a listening judgement.

How the worker works, what it writes and where it differs from the brief's contract: `packages/worker/README.md`.

## Commands

```
bash packages/worker/install.sh                                                 # basic-pitch and the small extras; checks itself
PYTHONPATH=packages/worker $MIXIDE_CACHE/venv/bin/python -m mixide_worker analyze  # run 1: all 11 songs, from an empty cache
PYTHONPATH=packages/worker $MIXIDE_CACHE/venv/bin/python -m mixide_worker all      # analyze (cached), stems, midi
PYTHONPATH=packages/worker $MIXIDE_CACHE/venv/bin/python -m mixide_worker analyze --force   # run 2: after the bar-phase change below
$MIXIDE_CACHE/venv/bin/python -m pytest packages/worker/tests                   # synthetic audio only
```

## What happened

- **All 11 songs analysed, separated and transcribed; nothing failed.** `analyze` took 151 s for 47 min of music (19x real time). `all` took 28 min: 25.4 min of stems, 2.4 min of MIDI, and analysis already cached. A run with everything cached takes 0.1 s (`analyze`) or 0.3 s (`all`) plus Python's start-up.
- **Every number brief 01 measured came out the same:** BPM, steady or not, share within 25 ms, beats per bar, Essentia and librosa tempos, and both keys. The one exception is **A Bar Song's bar 1, which brief 01 had half a bar off** (below).
- **One change from the brief's grid rule, for non-steady songs only:** the bar phase may change where at least 4 detected downbeats in a row agree on a new one. Without it, Twin Size Mattress had no detected downbeat on a bar line in its last third; with it, 99 % do.
- **Stems:** 1.6x to 2.1x real time on a shared machine (brief 01: 2.5x alone). Every song's stems add back up within -26 to -34 dB. Peak memory was 2.45 GB for the whole process including the longest song, against 3.26 GB for that song alone in brief 01, because songs are separated in pieces of at most 2 minutes.
- **MIDI:** `pip install basic-pitch` fails here, because it needs a TensorFlow that has no Python 3.12 build. Installed with `--no-deps`, its bundled ONNX model runs on onnxruntime at about 80x real time per part. That route took about five minutes, and no other was needed. The MIDI key agrees with Essentia edma on 9 of 11 songs and with libkeyfinder on 8.
- **The declarations type-check** with `skipLibCheck` off, both in the test suite and on a probe importing two real ones.
- Tests: 69 pass (61 fast in about 6 s, 8 slow in about 50 s), on synthetic audio only.

## Analysis: time per step

Run 1, from an empty cache. Seconds per song; "Beats" includes loading Beat This! once (about 1.5 s) for the first song.

| Song | Length | Decode | Beats | Grid | Tempo check | Key | Loudness | Peaks | Total | Speed | Run 2 total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 01 Mate Um Bonito Hoje Mesmo! | 2:46 | 0.85 | 5.18 | 0.08 | 3.23 | 0.52 | 0.30 | 0.33 | 10.5 | 16x | 10.4 |
| 01 Silent Treatment (William Orbit Mix) | 4:06 | 1.02 | 6.11 | 0.04 | 2.88 | 0.76 | 0.44 | 0.49 | 11.8 | 21x | 12.5 |
| 02 A Bar Song (Tipsy) | 2:51 | 0.74 | 4.02 | 0.04 | 1.99 | 0.52 | 0.31 | 0.33 | 8.0 | 21x | 9.7 |
| 02 Dance X | 4:17 | 1.10 | 7.03 | 0.04 | 2.98 | 0.78 | 0.48 | 0.50 | 12.9 | 20x | 13.0 |
| 02 Scandalism | 6:00 | 1.47 | 8.94 | 0.06 | 4.32 | 1.24 | 0.74 | 0.71 | 17.5 | 21x | 17.2 |
| 03 Fireball (feat. John Ryan) | 3:56 | 1.01 | 5.61 | 0.05 | 2.73 | 0.71 | 0.42 | 0.46 | 11.0 | 21x | 13.0 |
| 04 Twin Size Mattress | 4:24 | 1.11 | 6.60 | 0.06 | 3.26 | 0.82 | 0.48 | 0.53 | 12.9 | 21x | 12.4 |
| 05 All My Friends | 7:42 | 2.04 | 16.03 | 0.10 | 5.85 | 1.64 | 0.91 | 0.93 | 27.5 | 17x | 22.0 |
| 1-01 Fuck the Pain Away | 4:10 | 1.02 | 10.97 | 0.06 | 3.00 | 0.80 | 0.46 | 0.50 | 16.8 | 15x | 11.9 |
| 10 Girl U Want | 2:57 | 0.87 | 5.30 | 0.05 | 2.12 | 0.55 | 0.33 | 0.35 | 9.6 | 18x | 8.1 |
| 12 Doin' it Right | 4:11 | 1.08 | 6.37 | 0.04 | 3.02 | 0.79 | 0.45 | 0.50 | 12.3 | 20x | 13.1 |
| **All 11** | 47:24 | 12.3 | 82.2 | 0.6 | 35.4 | 9.1 | 5.3 | 5.6 | 150.8 | 19x | 143.3 |

Share of the time: beats 54 %, tempo check 23 %, decode 8 %, key 6 %, loudness 4 %, peaks 4 %. Run 2 (`--force`, same songs, the stems and MIDI already made) took 143 s.

- **Beat This! is over half the cost** (54 %), then the tempo cross-check (Essentia and librosa, 23 %) and the decode (8 %). Key, loudness and peaks together take 13 %; the grid fit and writing take almost nothing.
- About **19x real time** overall: 2.5 minutes for 47 minutes of music. A newly dragged-in 4-minute song is ready in 11 to 13 s.
- A second `analyze` on unchanged songs only hashes the files and checks the declarations: 0.1 s for all 11, plus about a second of Python start-up.

## Grid, tempo, key, loudness

After run 2. "On bar lines" is the share of detected downbeats that fall on a bar line. "Bar 1" is its time and which beat of `grid.beats` it is; the beats before it are the pickup.

| Song | Hash | BPM | Steady (within 25 ms) | Drift ms | Beats/bar | On bar lines | Bar 1 | Bars | Essentia / librosa BPM | Relation | edma | libkeyfinder | LUFS | Gain dB |
| --- | --- | ---: | --- | ---: | ---: | ---: | --- | ---: | --- | --- | --- | --- | ---: | ---: |
| 01 Mate Um Bonito Hoje Mesmo! | `2a72cbf319e47a4f` | 224.777 | no (19 %) | 85 | 6 | 22 % | 0.96 s (beat 3) | 105 | 138.48 / 138.18 | other | E (0.88) | E | -3.21 | -10.79 |
| 01 Silent Treatment (William Orbit Mix) | `2db91fc45fbd8a1e` | 114.0 | yes (98 %) | 14 | 4 | 100 % | 0.01 s (beat 1) | 114 | 113.91 / 114.0 | same | C (0.95) | C | -10.28 | -3.72 |
| 02 A Bar Song (Tipsy) | `ab175a87b58d79f9` | 161.995 | yes (97 %) | 32 | 4 | 99 % | 0.91 s (beat 3) | 114 | 162.79 / 81.0 | double | A (0.90) | A | -7.64 | -6.36 |
| 02 Dance X | `0d72c84adc41c543` | 107.002 | no (73 %) | 414 | 4 | 75 % | 0.10 s (beat 1) | 120 | 107.0 / 141.79 | other | G (0.74) | G#m | -7.6 | -6.40 |
| 02 Scandalism | `5a1cb8fbd8beb90e` | 116.001 | yes (98 %) | 71 | 4 | 99 % | 0.03 s (beat 1) | 168 | 115.9 / 116.39 | same | B (0.88) | B | -7.57 | -6.43 |
| 03 Fireball (feat. John Ryan) | `2f4daa837fd28d90` | 122.998 | yes (99 %) | 20 | 4 | 93 % | 0.16 s (beat 1) | 120 | 123.0 / 123.0 | same | F (0.94) | Fm | -8.84 | -5.16 |
| 04 Twin Size Mattress | `2f8853a35b96fba7` | 145.317 | no (17 %) | 292 | 4 | 99 % | 0.32 s (beat 1) | 149 | 144.89 / 144.46 | same | E (0.94) | E | -8.15 | -5.85 |
| 05 All My Friends | `284b8a8a26531d43` | 142.547 | no (93 %) | 131 | 4 | 94 % | 1.44 s (beat 4) | 272 | 142.56 / 142.54 | same | A (0.93) | A | -9.81 | -4.19 |
| 1-01 Fuck the Pain Away | `558cefe4ea00b913` | 131.458 | no (70 %) | 117 | 4 | 96 % | 1.04 s (beat 3) | 137 | 131.72 / 131.02 | same | A (0.63) | F#m | -6.62 | -7.38 |
| 10 Girl U Want | `c0471eb2434ba870` | 172.783 | no (44 %) | 132 | 4 | 96 % | 0.22 s (beat 1) | 126 | 86.41 / 86.38 | double | Em (0.81) | Em | -16.14 | +2.14 |
| 12 Doin' it Right | `87949c0260f626d5` | 89.04 | yes (97 %) | 15 | 4 | 99 % | 0.13 s (beat 1) | 93 | 89.01 / 89.04 | same | F# (0.77) | G#m | -10.81 | -3.19 |

Against brief 01 (`01-beats-keys.md`), the BPM, the steady/not-steady decision, the share within 25 ms, beats per bar, Essentia's and librosa's tempos, and both keys are identical on every song. Bar 1 differs on one song, and the bar lines of three non-steady songs changed in run 2; both are explained below.

### A Bar Song: brief 01's bar 1 was half a bar off

Brief 01 put bar 1 of A Bar Song at 1.66 s ("beat 4"). The worker puts it at 0.91 s ("beat 3"), on the first detected downbeat. Beat This! missed the beat at about 0.54 s. The spike took the bar phase on the detected beats as numbered, so one missing beat moved every index by one. Its "bar 1" landed between the detected downbeats (0.92, 2.40, 3.88 s …), half a bar from each. The worker takes the phase on the fitted grid, which puts the missed beat back, and 99 % of detected downbeats then agree. **The brief 01 click track for A Bar Song marks the wrong bar 1;** if the author has already listened to it, that answer is about the spike, not the worker.

### Bar lines in songs that are not steady (a change made in run 2)

For a song that is not steady, the brief keeps the detected beats as they are, and then one bar phase for the whole song breaks wherever the detector misses or adds a beat. Measured as the share of detected downbeats that fall on a bar line, per third of the song (run 1, one phase, as the brief says):

| Song | Whole song | First third | Second third | Last third |
| --- | ---: | ---: | ---: | ---: |
| 04 Twin Size Mattress | 56 % | 80 % | 89 % | **0 %** |
| 02 Dance X | 29 % | 71 % | 20 % | **0 %** |
| 01 Mate Um Bonito Hoje Mesmo! | 24 % | 25 % | 17 % | 31 % |
| every other song | 93 to 100 % | | | |

In Twin Size Mattress the downbeats' phase runs `0…0 2…2 0…0 1…1`. The `2` run is the half-time passage at 31 to 61 s that brief 01 found, where Beat This! counts every other beat. The `1` run follows one extra detected beat at 167.5 s, after which every bar line was a beat early to the end of the song.

So for songs that are **not steady**, the phase now changes where at least 4 consecutive detected downbeats agree on a new one. Steady songs keep exactly the brief's rule, since their fitted grid already restores missed beats. Run 2:

| Song | Downbeats on bar lines, before → after | Phase changes at | Bars, before → after |
| --- | --- | --- | --- |
| 04 Twin Size Mattress | 56 % → **99 %** | 31.2 s, 60.9 s, 167.5 s | 148 → 149 |
| 02 Dance X | 29 % → **75 %** | 61.4 s, 124.4 s, 156.0 s, 208.7 s | 119 → 120 |
| 01 Mate Um Bonito Hoje Mesmo! | 24 % → 22 % | 126.9 s | 105 → 105 |
| the other 8 | unchanged | none | unchanged |

Bar 1 is unchanged on every song. Three of Dance X's four changes fall in or just after the 55 to 150 s stretch that brief 01 found ambiguous; the fourth is at 208.7 s. Mate Um Bonito is wrong either way, because Beat This! fails on it (below). This is a deviation from the brief's wording, recorded in the README's contract notes. In a prototype of the rule, a run of 3 gave the same results as 4, and a run of 6 did worse on Dance X (70 %).

### What the other columns say

- **Tempo check** flags exactly the songs brief 01 flagged. A Bar Song and Girl U Want are `double` (Beat This! counts twice as many beats as Essentia or librosa). Mate Um Bonito is `other` (Beat This! 224.8, the others 138.5). Dance X is `other` because librosa says 141.8, though Essentia agrees with Beat This! at 107. Each declaration's hover says so.
- **Key:** Essentia edma and libkeyfinder agree on 7 of 11, the same 7 as brief 01. The four disagreements (Dance X, Fireball, Fuck the Pain Away, Doin' it Right) are listed in each declaration's hover.
- **Loudness:** -3.2 to -16.1 LUFS, so the gain to -14 LUFS ranges from -10.8 dB to +2.1 dB. **Mate Um Bonito at -3.2 LUFS** looked like a bug. ffmpeg's `ebur128` filter agrees (-3.2 LUFS), and 189,000 of its samples are at full scale: it is a heavily clipped master.

## Stems

From `all`. HT-Demucs with brief 01's settings, plus pieces of at most 120 s cross-faded over 10 s, and a seeded random shift so the stems are reproducible. "Peak RSS" is the whole worker process's high-water mark so far, and it only grows. Analysis was already cached, so Beat This! was not loaded: this is HT-Demucs, the song, and the piece being separated.

| Song | Length | Separate | Speed | Pieces | Stems summed minus song | Clipped samples | Peak RSS (process) | Stems on disk |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 01 Mate Um Bonito Hoje Mesmo! | 2:46 | 106.5 s | 1.56x | 2 | -29.2 dB | 32280 | 2148 MB | 117 MB |
| 01 Silent Treatment (William Orbit Mix) | 4:06 | 142.5 s | 1.73x | 3 | -30.0 dB | 7 | 2209 MB | 174 MB |
| 02 A Bar Song (Tipsy) | 2:51 | 107.3 s | 1.6x | 2 | -29.7 dB | 849 | 2209 MB | 121 MB |
| 02 Dance X | 4:17 | 145.1 s | 1.77x | 3 | -26.4 dB | 227 | 2236 MB | 182 MB |
| 02 Scandalism | 6:00 | 198.7 s | 1.81x | 4 | -29.4 dB | 3735 | 2360 MB | 254 MB |
| 03 Fireball (feat. John Ryan) | 3:56 | 129.5 s | 1.82x | 2 | -30.2 dB | 1465 | 2360 MB | 167 MB |
| 04 Twin Size Mattress | 4:24 | 135.5 s | 1.95x | 3 | -30.3 dB | 502 | 2360 MB | 187 MB |
| 05 All My Friends | 7:42 | 217.9 s | 2.12x | 4 | -30.1 dB | 1789 | 2454 MB | 326 MB |
| 1-01 Fuck the Pain Away | 4:10 | 126.2 s | 1.99x | 3 | -32.0 dB | 16516 | 2454 MB | 177 MB |
| 10 Girl U Want | 2:57 | 88.5 s | 2.0x | 2 | -29.9 dB | 0 | 2454 MB | 125 MB |
| 12 Doin' it Right | 4:11 | 127.6 s | 1.97x | 3 | -33.5 dB | 932 | 2454 MB | 177 MB |

- **Speed:** 1525 s in total for 47 min of music, 1.86x real time on average, while other agents loaded the machine (load average 3.3 to 4.6). Brief 01 measured 2.5x with the machine to itself. A 4-minute song takes about 2 minutes.
- **Memory is bounded:** the longest song needed no more than the others (brief 01: 3.3 GB for that song alone).
- **The cross-fades between pieces:** a slow test separates a synthetic song whole and in three pieces with the random shift off. The pieces differ from the whole by less than -25 dB of the song's energy, and the windows around the cuts are no worse than the rest. The remaining difference is HT-Demucs's own dependence on where its 7.8 s segments fall: padding the song with 1 s of silence changes nearly empty stems by as much.
- **Clipping:** stems are clipped to ±1 at 16 bits. Mate Um Bonito (32,280 samples) and Fuck the Pain Away (16,516) are very loud masters; even there it is under 0.01 % of samples. Whether it is audible is for the author.
- **Disk:** 1.8 GB of stems for the 11 songs, 2.4 GB for the whole cache. FLAC would roughly halve the stems (brief 01 proposal 8); the contract says WAV, so they stay WAV.

## MIDI

**Installation route.** `pip install basic-pitch` (0.4.0) fails on arm64 Linux with Python 3.12. It requires `tensorflow<2.15.1` on Linux with Python 3.11 or later, and no such TensorFlow exists for Python 3.12. pip's backtracking then reaches an older basic-pitch that wants `numpy<1.24`, and building that from source fails (`pkgutil.ImpImporter`). Installing with `--no-deps` works. Its imports need `mir_eval` and `resampy`; resampy 0.4.2 imports `pkg_resources`, which setuptools 81 removed, so setuptools was pinned below 81 (it was 84.2.1). The bundled `nmp.onnx` then runs on the onnxruntime that was already installed: an A4 test tone comes back as MIDI 69. Total time on installation: about five minutes. No TensorFlow, TFLite or CoreML was needed. `packages/worker/install.sh` does all of this and checks it.

**Time.** Seconds per part, from `all` (the stems already made):

| Song | bass | other | vocals | mix | MIDI total | Notes (bass / other / vocals / mix) |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 01 Mate Um Bonito Hoje Mesmo! | 1.6 | 1.7 | 1.6 | 1.9 | 7.0 s | 238 / 694 / 329 / 664 |
| 01 Silent Treatment (William Orbit Mix) | 2.5 | 3.3 | 2.6 | 3.9 | 12.4 s | 805 / 2694 / 523 / 2272 |
| 02 A Bar Song (Tipsy) | 3.0 | 3.2 | 1.7 | 2.0 | 10.0 s | 215 / 1580 / 337 / 959 |
| 02 Dance X | 2.6 | 2.9 | 2.4 | 3.0 | 10.8 s | 1007 / 851 / 198 / 1203 |
| 02 Scandalism | 3.9 | 6.6 | 3.8 | 5.8 | 20.2 s | 1594 / 3560 / 292 / 2143 |
| 03 Fireball (feat. John Ryan) | 2.3 | 2.7 | 2.3 | 2.7 | 10.1 s | 332 / 579 / 330 / 490 |
| 04 Twin Size Mattress | 2.8 | 3.8 | 3.1 | 4.0 | 13.8 s | 844 / 2669 / 537 / 2624 |
| 05 All My Friends | 5.7 | 7.7 | 6.0 | 8.0 | 27.5 s | 1741 / 7594 / 1334 / 6307 |
| 1-01 Fuck the Pain Away | 2.4 | 2.2 | 2.7 | 2.9 | 10.2 s | 394 / 105 / 378 / 779 |
| 10 Girl U Want | 1.8 | 2.0 | 2.0 | 3.3 | 9.1 s | 765 / 1178 / 287 / 1341 |
| 12 Doin' it Right | 2.6 | 3.7 | 4.3 | 5.1 | 15.8 s | 439 / 1518 / 664 / 1011 |

147 s in total: about 80x real time per part, 19x for all four. MIDI costs a tenth as much as the stems it needs. Note counts are what basic-pitch found, not a measure of accuracy. A "vocals" stem with a few hundred notes in an instrumental passage is Demucs leakage being transcribed.

**MIDI key against the audio key detectors.** The MIDI key is Krumhansl-Schmuckler on duration × velocity pitch classes over the bass, other and vocals stems (the column `analysis.json` stores). The last two columns are the same notes under Temperley's profiles, and the full mix alone; they are kept in `worker.json` for comparison only.

| Song | Essentia edma | libkeyfinder | MIDI | MIDI vs edma | MIDI vs libkeyfinder | MIDI, Temperley | MIDI, mix only |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 01 Mate Um Bonito Hoje Mesmo! | E (0.88) | E | E (0.80) | same | same | E (0.63) | E (0.77) |
| 01 Silent Treatment (William Orbit Mix) | C (0.95) | C | C (0.83) | same | same | C (0.66) | C (0.81) |
| 02 A Bar Song (Tipsy) | A (0.90) | A | A (0.91) | same | same | A (0.77) | A (0.90) |
| 02 Dance X | G (0.74) | G#m | G (0.66) | same | other | Cm (0.47) | G (0.68) |
| 02 Scandalism | B (0.88) | B | B (0.95) | same | same | B (0.83) | B (0.90) |
| 03 Fireball (feat. John Ryan) | F (0.94) | Fm | F (0.74) | same | parallel | A#m (0.59) | Fm (0.70) |
| 04 Twin Size Mattress | E (0.94) | E | E (0.98) | same | same | E (0.87) | E (0.97) |
| 05 All My Friends | A (0.93) | A | A (0.81) | same | same | Dm (0.64) | A (0.78) |
| 1-01 Fuck the Pain Away | A (0.63) | F#m | F#m (0.79) | relative | same | F#m (0.61) | F#m (0.77) |
| 10 Girl U Want | Em (0.81) | Em | Em (0.72) | same | same | Am (0.58) | Em (0.72) |
| 12 Doin' it Right | F# (0.77) | G#m | B (0.80) | fifth | relative | B (0.76) | G#m (0.85) |

- **On the 7 songs where Essentia and libkeyfinder agree, the MIDI key agrees too,** as does the mix-only estimate.
- **On the 4 where they disagree, the MIDI key takes a side or a third position:**
  - Dance X: G, Essentia's side.
  - Fireball: F major, Essentia's side; the mix alone says F minor, libkeyfinder's side.
  - Fuck the Pain Away: F#m, libkeyfinder's side; the relative minor of Essentia's A.
  - Doin' it Right: B major, the relative major of libkeyfinder's G#m and a fifth from Essentia's F#. Essentia's bgate profile also said B in brief 01, and the mix alone says G#m.
- In other words, the MIDI estimate mostly lands on the same notes as one of the detectors, and its strength does not single out the doubtful songs: 0.66 to 0.98 overall, 0.66 to 0.80 on the four disputed. Which detector is right on the disputed four is still for the author's ears (the brief 01 key-check files).
- **Temperley's profiles do worse on the same notes:** they differ from all other estimates on 4 songs (Dance X Cm, Fireball A#m, All My Friends Dm, Girl U Want Am), so the stored estimate uses Krumhansl's.
- The chosen key stays Essentia edma's (the contract). With MIDI added, `agree` is false on the same 4 songs as before; for none of them does the MIDI key make all candidates agree.

**notes.json.** One entry per bar from bar 1 (no bar 0 for the pickup), with 12 pitch-class weights for each of bass, other, vocals and mix. After run 2 re-analysed with the new bar phase, every song's `bars` matches its `grid.barStarts` one for one; re-analysis rebuilds the per-bar weights from the stored notes without transcribing again.

## Typed declarations

All 11 songs have a declaration beside them, for example:

```ts
// Generated by the MixIDE analysis worker (packages/worker) from the analysis cache. Do not edit.
import type { Track } from "../packages/core/src/api.ts";
/**
 * **03 Fireball (feat. John Ryan).m4a** — 123 BPM · F (7B) · 3:56
 *
 * Key: Essentia (edma) hears F; libkeyfinder Fm.
 */
declare const track: Track<{ bpm: 122.998; key: "F"; camelot: "7B"; seconds: 236.262; bars: 120; markers: never }>;
export default track;
```

A probe that imports two of the real declarations (Fireball and Twin Size Mattress) and asserts their literal types type-checks with `tsc`, `skipLibCheck` off: `bpm: 122.998`, `key: "F"`, `bars: 120`, assignable to `Track`, with an `@ts-expect-error` on `"Fm"` that is still an error. The test suite does the same on a generated declaration every run. Whether the hover renders well in the editor needs eyes.

## Tests

```
$MIXIDE_CACHE/venv/bin/python -m pytest packages/worker/tests      69 passed in 55 s
```

Fast (61, about 6 s): the grid with a pickup (first downbeat on the 3rd beat, with detector-style 20 ms rounding, missed, extra and wrong-phase downbeats), 3/4, steady versus drifting (a 120 to 132 BPM ramp, and a Girl U Want-like slide from 173.1 to 172.1 BPM), the local bar phase after an extra beat, and short runs of wrong downbeats ignored. Peaks: file sizes, and 60 Hz in low, 632 Hz in mid, 5 kHz in high. Keys, Camelot codes, and keys from synthetic chord notes in C, Am, F#m and D# (drums and mix excluded). `notes.json` per-bar pitch classes for a C F G Am progression, with a note held across a bar line and one in the pickup. Decoding AAC, MP3, ALAC and FLAC with the click within 32 samples. A non-audio file, a truncated `.m4a`, a partial `.m4a` (moov in front, ffmpeg exits 0) and a `drms`-patched `.m4a` must each fail with their reason. BS.1770 against 1 kHz sines. The exact declaration text, and the generated declaration type-checking with `tsc` and `skipLibCheck` off. Command-line failures named by song.

Slow (8, about 50 s, `-m slow`): `analyze` end to end through the command line, in a temporary cache, on a synthetic song (124 BPM, A minor, first downbeat on the 3rd beat) next to a broken file. Checked: the broken file is reported by name and the scan carries on with exit status 1; BPM within 0.1; bar 1 within 30 ms of the true first downbeat with the pickup before it; every bar line within 30 ms; the key Am (8A); peak file sizes; `index.json`; the declaration; a second run served from the cache. Also `midi` making stems first, then four parts, `notes.json` and the MIDI key candidate, with stems kept on the next run; re-analysis keeping stems and notes; separation in pieces against one piece; and basic-pitch on a synthetic C F G Am progression, where the top three pitch classes of each bar are its chord.

## What failed, and what could not be done

- **Nothing failed** in `analyze`, `all` or run 2: 11 of 11, 33 of 33 jobs, 11 of 11.
- **Beat This! still fails on Mate Um Bonito** (224.8 BPM against 138.5, 22 % of downbeats on bar lines). The worker reports it rather than hiding it: `tempoCheck.relation` is `other` and the hover says the estimators disagree. Fixing it needs either the overrides file (pin BPM and first downbeat; not part of this brief) or `redetect()` with a hint.
- **Not built:** `mixide.overrides.json` (spec section 7), so `markers` is always `never`. The brief did not ask for it here.
- **Not measured:** whether the transcriptions are musically right, beyond the synthetic tests and the key comparison. Note counts are not accuracy.
- **Brief 01's FLAC proposal for stems** is not applied, because the contract says WAV.
- I cannot hear: stems, MIDI and click tracks are for the author to judge.

## For the author

- **Bars:** brief 01's click track for A Bar Song put bar 1 half a bar late; the worker's is on the detected downbeat (above). For Twin Size Mattress and Dance X the bar lines now follow the detected downbeats through the tempo changes. To check by ear: `$MIXIDE_CACHE/listen/02-bars/` has 30-second excerpts of A Bar Song (from 0 s), Twin Size Mattress (from 0, 22, 52 and 158 s) and Dance X (from 0, 52, 115, 147 and 200 s). Each has a high click on every bar line of the worker's grid and a low click on every other beat. They are not on the spike page; open them directly.
- **Keys:** where Essentia, libkeyfinder and the MIDI estimate disagree, the brief 01 key-check files still apply. The MIDI estimate is a third opinion, not a verdict.
- **Stems and MIDI files** are in `$MIXIDE_CACHE/analysis/<hash>/stems/` and `…/midi/`, with the hash per song in the grid table above. The `.mid` files open in any DAW at the song's tempo.
