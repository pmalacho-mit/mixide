# Spikes for brief 01

Small, disposable code used to take the measurements in `docs/results/01-*.md`. Not part of MixIDE. Everything that reads or writes audio works under `$MIXIDE_CACHE/spike01/`; nothing here reads `songs/` except the decode step, and no audio is ever written into the repository.

```
env/install-extras.sh       what had to be installed beyond .devcontainer/install-models.sh (apt, pins, source builds)
env/build-essentia.sh       Essentia from git, without FFmpeg
env/build-keyfinder.sh      libkeyfinder from git, plus key/keyfinder_cli.cpp
env/check-stack.py          one check per tool, on synthetic audio: run this to know the stack works
env/decode.sh               songs/ -> 44.1 kHz WAV, failing loudly on truncated and copy-protected files

sound/server.ts             the spike page: sound and WebSocket tests, and the listening sets (node spikes/sound/server.ts)
sound/answers.py            the author's saved answers, unblinded, as Markdown

analysis/synth.py           synthetic songs with known tempo, bars and key
analysis/grid.py            steady-grid fit, bars, tempo curve
analysis/beats.py           Beat This! and librosa on every song
analysis/keys.py            libkeyfinder and Essentia key, Essentia tempo
analysis/sections.py        candidate songs section by section (what redetect() does)
analysis/plot_tempo.py      docs/results/01-tempo-curves.png
analysis/render_checks.py   click tracks and key chords for listening
analysis/report.py          the tables in docs/results/01-beats-keys.md and 01-stems.md

stretch/render.py           5 songs x 6 cases x 3 stretchers, blind, timed
stretch/verify.py           numeric checks of every render
stems/separate.py           HT-Demucs on one song, with time, peak memory and disk
editor/                     spike 6: typed-import probe and a Testing API probe extension
```

Order: `env/decode.sh`, `analysis/beats.py`, `analysis/keys.py`, then anything else. Python scripts run with `$MIXIDE_CACHE/venv/bin/python`.
