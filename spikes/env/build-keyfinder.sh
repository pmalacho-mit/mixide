#!/usr/bin/env bash
# Spike 1/4: build libkeyfinder (Mixxx's key detector; not packaged in Ubuntu 24.04) into
# $MIXIDE_CACHE/opt/keyfinder, and spikes/key/keyfinder_cli.cpp against it.
# Needs (apt): build-essential cmake git libfftw3-dev
set -euo pipefail
CACHE="${MIXIDE_CACHE:?}"
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$CACHE/src/libkeyfinder"
PREFIX="$CACHE/opt/keyfinder"
mkdir -p "$CACHE/src"
[ -d "$SRC" ] || git clone --depth 1 https://github.com/mixxxdj/libkeyfinder.git "$SRC"
git -C "$SRC" log -1 --format='libkeyfinder commit %h %cd'
cmake -S "$SRC" -B "$SRC/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF -DCMAKE_INSTALL_PREFIX="$PREFIX"
cmake --build "$SRC/build" -j"$(nproc)"
cmake --install "$SRC/build"
g++ -O2 -std=c++17 -I"$PREFIX/include" "$HERE/../key/keyfinder_cli.cpp" -L"$PREFIX/lib" -Wl,-rpath,"$PREFIX/lib" \
  -lkeyfinder -lfftw3 -o "$PREFIX/keyfinder_cli"
echo "built $PREFIX/keyfinder_cli"
