#!/usr/bin/env bash
# Spike 1: decode every file given (or every file in songs/) to 44.1 kHz stereo
# 16-bit WAV with ffmpeg, into $MIXIDE_CACHE/spike01/wav/. Prints one line per
# file: ok with duration and sample count, or FAILED naming the file and the
# reason. Never stops at the first failure; exits 1 if any failed.
#
#   bash spikes/env/decode.sh                 # all of songs/
#   bash spikes/env/decode.sh a.m4a b.mp3     # just these
#
# ffmpeg's exit status alone is not enough (measured in this spike):
#   - a truncated .m4a exits 0 and writes a WAV with 0 frames;
#   - a copy-protected file is reported as codec "aac" with tag "drms" and
#     would decode to noise or errors, so the tag is checked first.

set -u
OUT="${MIXIDE_CACHE:?MIXIDE_CACHE is not set}/spike01/wav"
mkdir -p "$OUT"
if [ $# -eq 0 ]; then
  shopt -s nullglob
  set -- songs/*.*
fi

fail() { printf 'FAILED  %s: %s\n' "$1" "$2"; failed=1; }

failed=0
for f in "$@"; do
  name="$(basename "$f")"
  case "$name" in .gitkeep|*.d.*.ts) continue ;; esac
  out="$OUT/${name%.*}.wav"

  probe=$(ffprobe -v error -select_streams a:0 -show_entries stream=codec_name,codec_tag_string:format=duration -of default=nw=1 "$f" 2>&1)
  tag=$(printf '%s\n' "$probe" | sed -n 's/^codec_tag_string=//p')
  src=$(printf '%s\n' "$probe" | sed -n 's/^duration=//p')
  case "$tag" in
    drms|drmi|enca|encv)
      fail "$f" "copy-protected (sample entry '$tag'); purchases with DRM and Apple Music downloads cannot be decoded"
      continue ;;
  esac

  t0=$(date +%s.%N)
  if ! err=$(ffmpeg -nostdin -v error -y -i "$f" -vn -map 0:a:0 -ar 44100 -ac 2 -c:a pcm_s16le "$out" 2>&1); then
    rm -f "$out"
    fail "$f" "$(printf '%s' "$err" | tail -n 2 | tr '\n' ' ')"
    continue
  fi
  t1=$(date +%s.%N)
  frames=$(python3 -c "import sys,wave; print(wave.open(sys.argv[1]).getnframes())" "$out" 2>/dev/null || echo 0)
  secs=$(awk -v n="$frames" 'BEGIN{printf "%.3f", n/44100}')
  if [ "$frames" -eq 0 ]; then
    rm -f "$out"; fail "$f" "ffmpeg exited 0 but decoded no audio (file truncated or empty)"; continue
  fi
  if [ -n "$src" ] && awk -v d="$secs" -v s="$src" 'BEGIN{exit !(d < s - 0.5)}'; then
    rm -f "$out"; fail "$f" "partial file: decoded ${secs}s of the ${src}s the container declares"; continue
  fi
  printf 'ok      %-48s codec=%s/%s src=%9.3fs  wav=%9.3fs (%d frames)  decode=%.2fs\n' \
    "$name" "$(printf '%s\n' "$probe" | sed -n 's/^codec_name=//p')" "$tag" "$src" "$secs" "$frames" \
    "$(awk -v a="$t0" -v b="$t1" 'BEGIN{print b-a}')"
done
exit $failed
