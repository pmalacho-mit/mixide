# packages/worker: the analysis worker

Python. Song files in; the analysis cache and a typed declaration beside each song out. The cache layout and `analysis.json` / `notes.json` schemas are the contract in `docs/briefs/02-visualization.md`, "Analysis cache". Where this worker differs from it, or settles something the brief leaves open, it says so below under **Contract notes**.

## Commands

From the repository root:

```
PYTHONPATH=packages/worker $MIXIDE_CACHE/venv/bin/python -m mixide_worker analyze [songs or dirs…] [--force]
PYTHONPATH=packages/worker $MIXIDE_CACHE/venv/bin/python -m mixide_worker stems   [songs, dirs or hashes…] [--force]
PYTHONPATH=packages/worker $MIXIDE_CACHE/venv/bin/python -m mixide_worker midi    [songs, dirs or hashes…] [--force]
PYTHONPATH=packages/worker $MIXIDE_CACHE/venv/bin/python -m mixide_worker all     [songs or dirs…] [--force]
```

- With no arguments, each command works on every file in `songs/` except `.gitkeep`, hidden files and the generated `*.d.*.ts`.
- `analyze` skips a song whose `analysis.json` has the current version (1) and whose `audio.wav` and peaks exist, unless `--force`. A skipped song still gets its declaration rewritten if it is missing or out of date, and its index entry refreshed.
- `stems` and `midi` analyse a song first if it is not in the cache. `midi` makes the stems first if they are missing. Both skip work that is already done unless `--force`.
- `all` runs `analyze`, then `stems`, then `midi`, each over every song that has not failed.
- A song that fails is reported by name with the reason, and the run carries on. The exit status is 1 if any song failed.

Environment:

| Variable | Meaning |
| --- | --- |
| `MIXIDE_CACHE` | required: the cache directory; analysis goes to `$MIXIDE_CACHE/analysis/` |
| `MIXIDE_ROOT` | optional: the directory song paths are relative to, and where `songs/` is (default: this repository; tests use a temporary one) |
| `MIXIDE_KEYFINDER` | optional: libkeyfinder's command line (default `$MIXIDE_CACHE/opt/keyfinder/keyfinder_cli`, built by `spikes/env/build-keyfinder.sh`) |

### Output, for the engine

stdout carries one JSON object per line and nothing else. Libraries that print, from Python or C, are redirected to stderr. The human-readable summary table also goes to stderr.

```jsonc
{"event":"start","command":"analyze","songs":11}
{"event":"progress","song":"songs/x.m4a","job":"analyze","step":"decode","index":1,"of":11}   // index/of on the first step only
{"event":"progress","song":"songs/x.m4a","job":"stems","step":"separate","piece":1,"of":3}
{"event":"warning","song":"songs/x.m4a","message":"…"}
{"event":"cached","song":"songs/x.m4a","hash":"…"}                     // or with "job":"stems"/"midi"
{"event":"done","song":"songs/x.m4a","job":"analyze","hash":"…","seconds":236.262,"bpm":122.998,"steady":true,"key":"F","timings":{…}}
{"event":"failed","song":"songs/x.m4a","job":"analyze","reason":"copy-protected (sample entry 'drms'): …"}
{"event":"summary","command":"analyze","songs":11,"failed":0,"seconds":190.2,"rows":[…]}
```

The steps are: analyze `hash`, `decode`, `beats`, `grid`, `tempo-check`, `key`, `loudness`, `peaks`, `write`, `declaration`; stems `load-model`, `separate`; midi `load-model`, `transcribe-bass`, `transcribe-other`, `transcribe-vocals`, `transcribe-mix`, `notes`. `song` is the path relative to the root, as in `index.json`. For a hash given on the command line it is the hash.

## What is in the cache per song

```
$MIXIDE_CACHE/analysis/index.json           { "songs/x.m4a": { "hash", "size", "mtimeMs" } }
$MIXIDE_CACHE/analysis/<hash>/audio.wav     44.1 kHz stereo 16-bit (ffmpeg, the one decoder)
                             analysis.json  version 1, as the brief
                             peaks/{256,1024,4096,16384}.bin
                             stems/{drums,bass,other,vocals}.wav   after `stems`
                             midi/{bass,other,vocals,mix}.mid       after `midi`
                             notes.json                             after `midi`
                             worker.json    not part of the contract: timings per step and diagnostics
songs/x.d.m4a.ts                            the typed declaration (gitignored with the songs)
```

`<hash>` is the first 16 hex digits of the SHA-256 of the song file's bytes. Every file is written to a temporary name and renamed into place, so a reader never sees half a file. `index.json`, `analysis.json` and `worker.json` are changed under a lock (hidden `.<name>.lock` files beside them), so several worker processes may run at once.

## How each field is made

**Decode.** `ffprobe` first: a sample entry of `drms`, `drmi`, `enca` or `encv` means copy-protected, and the file is refused before decoding. Then `ffmpeg -ar 44100 -ac 2 -c:a pcm_s16le`, with metadata stripped and bit-exact flags, so the same song always decodes to the same bytes. ffmpeg's exit status is not trusted. A WAV with no frames fails, and so does one more than 0.5 s shorter than the duration the container declares.

**Beats.** Beat This! (`final0`, CPU, "minimal" post-processing, no DBN), loaded once per process. `detected.beats` and `detected.downbeats` are its output, rounded to 0.1 ms. It works on 20 ms frames.

**Grid.** Taken from the spikes in brief 01 (`spikes/analysis/grid.py`):

- `bpm`, `within25Ms` and `driftMs` come from one steady grid fitted to all detected beats **by phase coherence**: the period and offset at which the beats' phases agree best. A least-squares fit over counted beats fails, because missed or extra beats shift the count. `driftMs` is the range of the mean distance from that grid over 16-beat windows.
- `steady` is true when at least 95 % of detected beats lie within 25 ms of the fitted grid.
- `beats`: when steady, the fitted grid from the grid line nearest the first detected beat to the one nearest the last; a first line that lands a few milliseconds before 0 is put at 0. Otherwise, the detected beats unchanged.
- When not steady, `bpm` is still the best single-grid fit: an average over the song, not used for timing.
- `beatsPerBar` and the bar phase come from a majority over the detected downbeats. Each downbeat is assigned to its nearest beat in `grid.beats`. `beatsPerBar` is the most common gap of 2 to 7 beats between consecutive ones, and the phase is the beat index modulo `beatsPerBar` that most of them fall on. With fewer than two usable downbeats it assumes 4 beats per bar from the first beat, and emits a warning.
- `bar1` is the first bar line: **bar 1 is the first real bar line** (the author's decision), and beats before it are a pickup. `barStarts` lists every bar line from bar 1 on that has a beat, so the last bar may be incomplete.
- **Steady:** the bar lines are `bar1, bar1 + beatsPerBar, …` on the majority phase, exactly as the brief says. The fitted grid restores beats the detector missed, so one phase holds. A stretch of downbeats on another beat is more likely detector error than an odd bar.
- **Not steady:** the detected beats can miss or add a beat, or switch to half rate in a half-time passage, and with one phase every later bar line would be off. So the phase starts as the majority phase (or as the first four downbeats', if they agree) and changes at a detected downbeat where **at least 4 consecutive downbeats agree on a new phase**. The bar before a change is shorter or longer than `beatsPerBar`. A bar line that a change would cut to less than half a bar is dropped, so an extra beat makes one bar of `beatsPerBar + 1` rather than a bar of one beat. On the author's songs this moves bar lines only in Twin Size Mattress, Dance X and Mate Um Bonito; see `docs/results/02-worker.md`. `worker.json` lists the changes (`grid.phaseChanges`) and the share of detected downbeats that fall on bar lines (`grid.downbeatsOnBarLines`).

**tempoCheck.** Essentia `RhythmExtractor2013` (multifeature), and librosa `beat_track` with its beats fitted to a steady grid the same way. `relation` is `same` when both are within 4 % of `grid.bpm`. Otherwise it is the relation to the first one that disagrees, Essentia first: `double` means Beat This! counts twice as many beats as the other, `half` the reverse, and `other` anything else.

**Key.** Candidates are Essentia `KeyExtractor` with the `edma` profile (with its strength), libkeyfinder (no strength), and, after `midi`, the key from the notes. Keys are in `api.ts`'s notation, with sharps (`D#m`, never `Ebm`). The chosen `key` and `confidence` are Essentia edma's. `camelot` is its Camelot code. `agree` is true when every candidate that gave a key gave the same one, so it can change when `midi` adds its candidate. libkeyfinder answering "silence" gives `"key": null`.

**Loudness.** Integrated loudness per ITU-R BS.1770-4 (pyloudnorm) of the decoded stereo, and `gainDb = -14 - integratedLufs`.

**Peaks.** From the mono mix ((L+R)/2), split into three bands with 4th-order Linkwitz-Riley crossovers at 200 Hz and 2 kHz (cascaded Butterworths through `scipy.signal.sosfilt`). Each bin of n samples gets the peak |amplitude| per band. Everything is scaled 0..255 against the song's loudest bin of any band, and the triples are written `[low, mid, high]`. A file holds `ceil(frames / n)` triples; the last bin may be short.

**Declaration.** `songs/x.m4a` gets `songs/x.d.m4a.ts` (`x.mp3` gets `x.d.mp3.ts`, and so on for any extension). It imports `Track` from `api.ts` by a relative path (`../packages/core/src/api.ts` from `songs/`) and declares `Track<{ bpm; key; camelot; seconds; bars; markers: never }>` with literal values. `bars` is `barStarts.length`, the number of bars from bar 1 to the end. The first line is a "generated, do not edit" comment. The doc comment is one line, `**name** — 123 BPM · F (7B) · 3:56`, unless there is something to doubt. Then further lines say that the tempo is not steady, that the tempo estimators disagree ("double time?"), or which detectors hear another key. `markers` is `never` until an overrides file provides cue points; the overrides file is not part of this worker yet.

**Stems.** HT-Demucs (`htdemucs`, demucs 4.0.1), CPU, all cores, `shifts=1`, `overlap=0.25`, with the song normalised by its own mean and standard deviation. These are the spike's settings. Two additions:

- Brief 01 measured memory growing with song length (3.3 GB at 7:42 on an 8 GB VM with no swap). So songs are separated in pieces of at most 120 s, each with 5 s of extra context on both sides, cross-faded linearly over the shared 10 s and written out as they go. A test checks that the cuts do not show.
- demucs's `shifts=1` moves the audio by a random 0 to 0.5 s. The random generator is seeded per piece, so stems are reproducible.

The four stems must add back up to the song within -15 dB, or nothing is kept: brief 01 measured -30 to -33 dB on real songs and -20 dB on synthetic ones. Stems are written as 16-bit WAV, clipped to ±1 (the clipped-sample count is in `worker.json`). Once made they are kept: `analyze --force` keeps `stems.ready` when the files exist.

**MIDI.** Spotify's basic-pitch 0.4.0 (ICASSP 2022 model) runs from its bundled ONNX file on onnxruntime, with its default settings: onset threshold 0.5, frame threshold 0.3, minimum note 127.7 ms, the "melodia trick", and no frequency limits. It transcribes the bass, other and vocals stems and the full mix (`audio.wav`); the drums stem is not transcribed. `midi/<part>.mid` is basic-pitch's MIDI, with pitch bends. Its tempo is the song's `grid.bpm`, so it lines up in a DAW, and the instrument is named after the part, with General MIDI program 33 for bass, 54 for vocals and 0 otherwise. In `notes.json`:

- `parts.<part>` is `[start s, end s, midi pitch, velocity 0..1]` sorted by start. The velocity is basic-pitch's amplitude.
- `bars[i]` is bar `i + 1` of the grid: `t` is the time of `grid.beats[barStarts[i]]`, and `pc.<part>` holds 12 weights, C first. Each weight is the duration of the note inside that bar times its velocity, summed per pitch class, for every part including `mix`. A bar ends where the next one begins. The last bar ends `beatsPerBar` beats after its start, extrapolated at the closing tempo, and never after the song ends. **The pickup is not a bar here:** there is no bar 0, so `bars[i]` is always bar `i + 1`. The pickup's notes are still in `parts`. A pickup entry would shift every index for the sake of one to three beats that a song-overlap measure does not need.
- `key` comes from the Krumhansl-Schmuckler method on duration × velocity pitch classes, summed over bass, other and vocals (never drums, and not the mix, which contains the drums). `strength` is the Pearson correlation with the winning key profile. The same key goes into `analysis.json` `key.candidates` as `{ "detector": "midi" }`. For comparison, `worker.json` also has the Temperley-profile answer and the answer from the mix alone.

After `midi`, the song's declaration is rewritten so its hover lists the MIDI key when it differs.

## Contract notes (where this differs from, or settles, the brief)

1. `analysis.json` has exactly the brief's fields, in its order. The extra `worker.json` (timings, decode details, grid fit diagnostics, stem and MIDI measurements) and the hidden lock files are additions, not part of the contract.
2. `key.agree` is computed over all candidates, so a MIDI key that differs makes it false. The chosen `key` stays Essentia edma's even after `midi`; the brief leaves room to prefer the MIDI estimate later.
3. `grid.bpm` is filled even when the tempo is not steady: it is the best single-grid fit (see Grid).
4. A libkeyfinder candidate can have `"key": null` (silence).
5. `notes.json` `bars` has no pickup entry; `bars[i]` is bar `i + 1`.
6. Stems are separated in overlapping pieces, with a seeded random shift (see Stems). The brief does not specify how.
7. **Bar phase when the tempo is not steady.** The brief says "bar phase by majority over detected downbeats". For steady songs that is exactly what happens. For songs that are not steady, the majority is taken locally (see Grid), so `barStarts` can be irregular there. With one global phase, Twin Size Mattress had no detected downbeat on a bar line in its last third, and Dance X had 29 % overall. With the local phase they reach 99 % and 75 %.

## Tests

Synthetic audio only; nothing reads `songs/`.

```
$MIXIDE_CACHE/venv/bin/python -m pytest packages/worker/tests -m "not slow"   # about 6 s: grid, peaks, keys, notes, decode, loudness, declarations (incl. tsc), command-line failures
$MIXIDE_CACHE/venv/bin/python -m pytest packages/worker/tests -m slow         # about 2 min: Beat This!, Essentia, HT-Demucs, basic-pitch end to end
$MIXIDE_CACHE/venv/bin/python -m pytest packages/worker/tests                 # both
```

The declaration test runs the repository's `node_modules/.bin/tsc` with `skipLibCheck` off on a probe that imports a generated declaration (run `npm install` first). The slow end-to-end tests run the command line in a temporary `MIXIDE_CACHE` and `MIXIDE_ROOT`.

## Installing

On top of `.devcontainer/install-models.sh` and `spikes/env/install-extras.sh`:

```
bash packages/worker/install.sh
```

`pip install basic-pitch` fails on arm64 Linux with Python 3.12. basic-pitch requires `tensorflow<2.15.1`, which has no Python 3.12 build, and pip's backtracking then tries to build numpy<1.24 from source, which also fails. The script installs basic-pitch with `--no-deps` and adds what its runtime imports need: `mir_eval`, and `resampy`, which imports `pkg_resources`, which setuptools 81 removed, hence `setuptools<81`. The model then runs from its bundled `nmp.onnx` on the onnxruntime that is already installed. The script finishes by transcribing a test tone.
