#!/usr/bin/env bash
# Spike 1: everything that had to be added on top of .devcontainer/install-models.sh to get the
# analysis stack working on this arm64 VM, in the order that worked on 2026-12-01. Rerun after a
# container rebuild (the venv and builds live in $MIXIDE_CACHE, a volume, so they normally survive).
#
#   bash spikes/env/install-extras.sh && bash spikes/env/check-stack.sh
set -euo pipefail
CACHE="${MIXIDE_CACHE:?}"
PIP="$CACHE/venv/bin/pip"
HERE="$(cd "$(dirname "$0")" && pwd)"

echo "==> apt: build tools and libraries (pylibrb, Essentia, libkeyfinder)"
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
  build-essential cmake git pkg-config patchelf \
  libfmt-dev librubberband-dev \
  libfftw3-dev libyaml-dev libsamplerate0-dev libeigen3-dev

echo "==> demucs: 4.1.0 needs sphn (Rust, bundles Opus with a CMake file CMake 4 rejects); 4.0.1 does not"
"$PIP" install "demucs==4.0.1"

echo "==> second tempo estimator, plots"
"$PIP" install librosa matplotlib

echo "==> pylibrb: no arm64 wheel; its bindings use nanobind 1.x API (nb::any), so build without isolation"
"$PIP" install "nanobind<2" "scikit-build-core>=0.6"
"$PIP" install --no-build-isolation pylibrb

echo "==> Essentia from git (no arm64 wheel; the sdist's bundled FFTW cannot configure on aarch64)"
bash "$HERE/build-essentia.sh"

echo "==> libkeyfinder from git, plus a small command-line wrapper"
bash "$HERE/build-keyfinder.sh"
