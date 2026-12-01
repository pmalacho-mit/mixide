#!/usr/bin/env bash
# Installs PyTorch and the analysis and separation models into the Python
# environment, one package at a time, and reports which ones worked on this
# machine (arm64 Linux, CPU only). Run by hand; part of docs/briefs/01-spikes.md.
#
#   bash .devcontainer/install-models.sh | tee docs/results/install-models.txt

CACHE="${MIXIDE_CACHE:-$HOME/.cache/mixide}"
PIP="$CACHE/venv/bin/pip"
PY="$CACHE/venv/bin/python"
declare -a OK=() FAILED=()

try() { # try <label> <pip args...>
  local label="$1"; shift
  printf '\n==> %s\n' "$label"
  if "$PIP" install "$@"; then OK+=("$label"); else FAILED+=("$label"); fi
}

try "torch + torchaudio (CPU)"      torch torchaudio
try "beat-this (beats, downbeats)"  beat-this
try "demucs (stems)"                demucs
try "onnxruntime"                   onnxruntime
try "essentia (key detection)"      essentia
try "python-stretch (Signalsmith)"  python-stretch
try "pylibrb (Rubber Band)"         pylibrb

printf '\n==> Import check\n'
for mod in torch torchaudio beat_this demucs onnxruntime essentia python_stretch pylibrb; do
  if "$PY" -c "import $mod" 2>/dev/null; then printf '  ok      %s\n' "$mod"; else printf '  FAILED  %s\n' "$mod"; fi
done

printf '\nInstalled: %s\n' "${OK[*]:-none}"
printf 'Failed:    %s\n' "${FAILED[*]:-none}"
exit 0
