#!/usr/bin/env bash
# Generates the zero-byte stand-in for a song next to its typed declaration.
# The .mp3 is gitignored (see .gitignore here); TypeScript only reads demo.d.mp3.ts.
set -euo pipefail
cd "$(dirname "$0")"
: > songs/demo.mp3
echo "created $(pwd)/songs/demo.mp3 ($(stat -c %s songs/demo.mp3) bytes)"
