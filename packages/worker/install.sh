#!/usr/bin/env bash
# What the worker needs beyond .devcontainer/install-models.sh and spikes/env/install-extras.sh
# (torch, beat_this, demucs 4.0.1, Essentia, librosa, soundfile, scipy, onnxruntime, libkeyfinder).
#
#   bash packages/worker/install.sh
#
# basic-pitch 0.4.0 cannot be installed with its dependencies on arm64 Linux with Python 3.12: it
# requires tensorflow<2.15.1, which has no Python 3.12 build, and pip's backtracking then tries
# to build numpy<1.24 from source, which fails. It is installed without dependencies, and its
# bundled ONNX model runs on onnxruntime. Its runtime imports need mir_eval and resampy; resampy
# 0.4.2 imports pkg_resources, which setuptools 81 removed, hence setuptools<81.
set -euo pipefail
PY="${MIXIDE_CACHE:?MIXIDE_CACHE is not set}/venv/bin/python"

"$PY" -m pip install --quiet pyloudnorm==0.2.0 pretty_midi==0.2.11.post0 mido==1.3.3 pytest==9.2.0 \
  mir_eval==0.8.2 "resampy==0.4.2" "setuptools<81"
"$PY" -m pip install --quiet --no-deps basic-pitch==0.4.0

# Check, rather than trust: basic-pitch's ONNX model must load and transcribe one note.
PYTHONPATH="$(cd "$(dirname "$0")" && pwd)" "$PY" - <<'EOF'
import logging, os, sys, tempfile, warnings
logging.disable(logging.WARNING)
warnings.filterwarnings("ignore")
import numpy as np, soundfile as sf
from mixide_worker import midi
t = np.arange(2 * 44100) / 44100
with tempfile.TemporaryDirectory() as d:
    p = os.path.join(d, "a4.wav")
    sf.write(p, 0.3 * np.sin(2 * np.pi * 440 * t), 44100)
    notes, _ = midi.transcribe(p, "other")
pitches = sorted({n[2] for n in notes})
assert pitches == [69], f"expected A4 (69), got {pitches}"
print("ok:", midi.available(), "- transcribed A4 as", pitches)
EOF
