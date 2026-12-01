#!/usr/bin/env bash
# Spike 1: build Essentia from git with its Python bindings into the venv, since PyPI has no
# arm64 Linux wheel and the sdist's bundled FFTW cannot configure on aarch64.
# Needs (apt): build-essential pkg-config libfftw3-dev libyaml-dev libsamplerate0-dev libeigen3-dev
set -euo pipefail
CACHE="${MIXIDE_CACHE:?}"
PY="$CACHE/venv/bin/python"
SRC="$CACHE/src/essentia"
mkdir -p "$CACHE/src"
[ -d "$SRC" ] || git clone --depth 1 https://github.com/MTG/essentia.git "$SRC"
cd "$SRC"
git log -1 --format='essentia commit %h %cd'
SITE=$("$PY" -c 'import sysconfig; print(sysconfig.get_paths()["platlib"])')
# Without libav: Essentia's git master needs FFmpeg >= 7.1 (avcodec_get_supported_config) and
# Ubuntu 24.04 has 6.1. MixIDE reads audio itself, so only the analysis algorithms are needed.
"$PY" waf configure --with-python --lightweight=libsamplerate,yaml,fftw \
  --prefix="$CACHE/opt/essentia" --pythondir="$SITE"
"$PY" waf build -j"$(nproc)"
"$PY" waf install
# The module does not find libessentia.so in $CACHE/opt otherwise (needs apt patchelf).
patchelf --set-rpath "$CACHE/opt/essentia/lib" "$SITE"/essentia/_essentia*.so
# An undeclared dependency of the bindings.
"$CACHE/venv/bin/pip" install six
"$PY" -c "import essentia, essentia.standard as es; print('essentia', essentia.__version__, 'KeyExtractor' in dir(es))"
