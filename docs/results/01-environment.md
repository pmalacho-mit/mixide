# Spike 1: the environment

Date: 2026-12-01. Measured in the desolate workspace by an agent; the author was asleep for most of it.

## The machine

| | |
| --- | --- |
| Architecture | `aarch64` (arm64 Linux VM, Ubuntu 24.04 container), kernel 6.8.0 |
| CPUs | 4 |
| Memory | 7.7 GiB, no swap |
| Disk | `$MIXIDE_CACHE` volume: 58 GB, 49 GB free before this spike, 40 GB free after it. `/workspaces` is a 3.7 TB share |
| Node | v24.23.0 (the editor's extension host runs its own Node 22.21.1; see `01-editor.md`) |
| Python | 3.12.16 in `$MIXIDE_CACHE/venv` |
| ffmpeg | 6.1.1 (Ubuntu) |
| Rubber Band CLI | 3.3.0 |
| GPU | none (`torch.cuda.is_available()` is False) |

## Installing the models

```
npm install && npm run check                                  # passes
(time bash .devcontainer/install-models.sh) 2>&1 | tee docs/results/install-models.txt
```

`2>&1` and `time` were added to the brief's command so the log keeps the build errors and the run time. It took 4 min 43 s.

| Package | Result | Why | What works instead |
| --- | --- | --- | --- |
| torch + torchaudio | installed | | |
| beat-this 1.1.0 | installed | | |
| onnxruntime 1.32.0 | installed | | |
| python-stretch 0.3.1 (Signalsmith) | installed | | |
| demucs 4.1.0 | **failed** | No arm64 wheel for its new dependency `sphn` (Rust). The source build bundles Opus through `audiopus_sys`, whose CMake file needs CMake < 3.5 compatibility; pip's build environment brings CMake 4, which removed that. | `pip install demucs==4.0.1`, which predates `sphn`. Works; used below. |
| essentia | **failed** | No arm64 Linux wheel for any version. Three dev sdists have broken metadata; the 2.1b5 sdist bundles FFTW 3.3.2, whose 2009 `config.guess` does not know aarch64. | Built from git (`spikes/env/build-essentia.sh`, 2.5 min) **without** FFmpeg support: git master needs FFmpeg ≥ 7.1 (`avcodec_get_supported_config`) and Ubuntu has 6.1. MixIDE decodes audio itself, so nothing is lost. Also needed: `patchelf` to set the module's library path, and `six`, an undeclared dependency. |
| pylibrb (Rubber Band) | **failed** | No arm64 wheel. The source build needs `libfmt-dev` and `librubberband-dev`, and then still fails: its bindings use `nb::any`, removed in nanobind 2.0. | `apt install libfmt-dev librubberband-dev`, `pip install "nanobind<2" scikit-build-core`, then `pip install --no-build-isolation pylibrb`. pip 26 no longer applies `PIP_CONSTRAINT` inside build isolation, so a constraint file does not work. |

Added for the other spikes: `librosa` 1.0.1 (second tempo estimator), `matplotlib`, and libkeyfinder from git (Mixxx's key detector; not packaged for Ubuntu 24.04), built with a 40-line command-line wrapper (`spikes/env/build-keyfinder.sh`, `spikes/key/keyfinder_cli.cpp`).

Everything added on top of `install-models.sh` is in one script, and one check proves the stack works on synthetic audio:

```
bash spikes/env/install-extras.sh
$MIXIDE_CACHE/venv/bin/python spikes/env/check-stack.py
```

Its output on 2026-12-01:

```
ok      ffmpeg: no leading padding         click moved by libmp3lame +1 samples, aac +18 samples, alac +0 samples
ok      torch (CPU)                        torch 2.15.0+cu132, threads 4, cuda False
ok      Beat This! beats and downbeats     124.001 BPM (truth 124), worst beat 22 ms, bar 1 at 0.5s (truth 0.5)
ok      librosa tempo                      124.0 BPM, librosa 1.0.1
ok      Essentia key and tempo             Am (strength 0.94), 124.02 BPM, essentia 2.1-beta6-dev
ok      libkeyfinder key                   Am
ok      Signalsmith Stretch (python-stretch) tempo +8 %: 37.037s (expected 37.037)
ok      Rubber Band R3 (pylibrb)           tempo +8 %: 37.037s
ok      Rubber Band R3 (command line)      tempo +8 %: 37.037s, rubberband 3.3.0
ok      HT-Demucs separates                ['drums', 'bass', 'other', 'vocals'], stems sum to the input within -19 dB, drums carry -1.4 dB of the energy
10 of 10 checks passed
```

Not failures, but worth fixing:

- **torch installed the CUDA build** (`2.15.0+cu132`) on a machine with no GPU: 3.3 GB of `nvidia-*` packages in a 6.1 GB venv. The CPU wheel index (`--index-url https://download.pytorch.org/whl/cpu`) would avoid it. Not changed here: everything works as it is.
- **torch and torchaudio versions differ** (2.15.0 and 2.11.1). Both import, and torchaudio's mel spectrogram (used by Beat This!) matches librosa's to a correlation of 1.0000. Nothing in the spikes uses torchaudio for audio files; they read WAV with `soundfile`.
- Model files download on first use: Beat This! from `cloud.cp.jku.at` (77 MB), HT-Demucs from `dl.fbaipublicfiles.com` (84 MB), both into `$TORCH_HOME`. Both hosts were reachable.

## Decoding

```
bash spikes/env/decode.sh          # every file in songs/ to $MIXIDE_CACHE/spike01/wav, 44.1 kHz stereo 16-bit
```

All 11 songs decode. All are AAC in `.m4a`; there is **no MP3 and no Apple Lossless** among them, so those were tested on generated files.

| Song | Container says | Decoded | Decode time |
| --- | ---: | ---: | ---: |
| 01 Mate Um Bonito Hoje Mesmo! | 166.557 s | 166.509 s | 0.73 s |
| 01 Silent Treatment (William Orbit Mix) | 246.457 s | 246.409 s | 1.03 s |
| 02 A Bar Song (Tipsy) | 171.340 s | 171.292 s | 0.73 s |
| 02 Dance X | 257.416 s | 257.369 s | 1.07 s |
| 02 Scandalism | 360.188 s | 360.140 s | 1.19 s |
| 03 Fireball (feat. John Ryan) | 236.309 s | 236.262 s | 0.73 s |
| 04 Twin Size Mattress | 264.731 s | 264.683 s | 0.73 s |
| 05 All My Friends | 462.333 s | 462.285 s | 1.46 s |
| 1-01 Fuck the Pain Away | 250.752 s | 250.704 s | 1.05 s |
| 10 Girl U Want | 177.354 s | 177.306 s | 0.58 s |
| 12 Doin' it Right | 251.356 s | 251.308 s | 0.81 s |

Every decoded file is exactly **2112 samples** shorter than the container's duration: the AAC encoder's priming, which ffmpeg removes using the file's edit list. For MP3, ffmpeg removes the LAME delay and padding (a 5.000 s sine encoded to MP3 is 5.042 s in the container and 5.000 s decoded). A click placed at exactly 0.5 s comes back within 18 samples (0.4 ms) through ffmpeg's own AAC encoder, 1 sample through MP3, 0 through ALAC. So ffmpeg as the one decoder does what spec section 7 needs.

Files that will not decode (generated in the scratchpad, never in `songs/`):

| File | ffmpeg alone | `decode.sh` |
| --- | --- | --- |
| random bytes named `.m4a` | exits 1, "Invalid data found when processing input" | FAILED, names the file and gives ffmpeg's reason |
| empty `.mp3` | exits 1, "Invalid argument" | FAILED, same |
| text named `.m4a` | exits 1 | FAILED, same |
| first 150 KB of a real `.m4a` | **exits 0 and writes a WAV with 0 frames** | FAILED: "ffmpeg exited 0 but decoded no audio (file truncated or empty)" |
| a real `.m4a` with its sample entry renamed `drms` (how FairPlay-protected files are marked) | **decodes without complaint**, because ffmpeg maps `drms` to AAC and this copy is not actually encrypted | FAILED: "copy-protected (sample entry 'drms')" |

Two traps for the engine: ffmpeg's exit status is not enough. Check the decoded length against the container's (a cut file decodes partly or not at all), and check the codec tag (`drms`, `drmi`, `enca`) before decoding, because a real protected file would decode to noise or errors. A genuinely protected file was not available to test.

## Node and the prototypes

- `node prototypes/tracing/run.ts` runs the `.ts` file directly (Node 24 type stripping) and prints what the README says: every node with its call chain, four nodes made at line 7 (two songs through the same helper), each layer's history, and the unexported slice.
- `prototypes/typed-imports`: `npx tsc -p .` passes. A probe file with `const exact: 128 = baby.meta.bpm` and `// @ts-expect-error` on `const wrong: 127 = baby.meta.bpm` also passes, so the BPM really is the literal type `128`. `node --import ./src/register.mjs src/run.mjs` prints the description with exact positions: `.gain` at 10:4 and `ramp` at 10:9 match the source.
- The spike's own server (`spikes/sound/server.ts`) also runs directly as `.ts`.
