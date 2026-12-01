"""The one decoder: ffmpeg to 44.1 kHz stereo 16-bit WAV, with the checks brief 01 found necessary.

ffmpeg's exit status alone is not enough (docs/results/01-environment.md):
  - a truncated .m4a can exit 0 and write a WAV with no frames, or fewer than the container says;
  - a copy-protected file reports codec "aac" with sample entry "drms" and decodes to garbage,
    so the codec tag is checked first."""
import json
import os
import subprocess
from pathlib import Path

import soundfile as sf

from .paths import WorkerError

SAMPLE_RATE = 44100
# Sample entries of encrypted streams: FairPlay (drms, drmi) and Common Encryption (enca, encv).
PROTECTED_TAGS = {"drms", "drmi", "enca", "encv"}
# How far short of the container's duration the decoded audio may fall before it counts as partial.
SHORT_TOLERANCE_S = 0.5


class DecodeError(WorkerError):
    pass


def _tail(text: str, lines: int = 2) -> str:
    return " ".join(text.strip().splitlines()[-lines:]) or "(no message)"


def probe(path) -> dict:
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0",
         "-show_entries", "stream=codec_name,codec_tag_string,duration:format=duration",
         "-of", "json", str(path)],
        capture_output=True, text=True)
    if r.returncode != 0:
        raise DecodeError(f"ffprobe cannot read it: {_tail(r.stderr)}")
    info = json.loads(r.stdout or "{}")
    streams = info.get("streams") or []
    if not streams:
        raise DecodeError("no audio stream in the file")
    s = streams[0]

    def num(v):
        try:
            return float(v)
        except (TypeError, ValueError):
            return None

    return {
        "codec": s.get("codec_name"),
        "tag": s.get("codec_tag_string"),
        "containerSeconds": num(s.get("duration")) or num((info.get("format") or {}).get("duration")),
    }


def decode(src, dst) -> dict:
    """Decode `src` to `dst` (WAV). Raises DecodeError with the reason when the file cannot be
    decoded completely; never leaves a partial dst behind."""
    src, dst = Path(src), Path(dst)
    p = probe(src)
    if p["tag"] in PROTECTED_TAGS:
        raise DecodeError(f"copy-protected (sample entry '{p['tag']}'): purchases with DRM and "
                          "Apple Music downloads cannot be decoded")
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(f".{dst.name}.part.wav")
    r = subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(src), "-vn", "-map", "0:a:0",
         "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact",
         "-ar", str(SAMPLE_RATE), "-ac", "2", "-c:a", "pcm_s16le", "-f", "wav", str(tmp)],
        capture_output=True, text=True)
    try:
        if r.returncode != 0:
            raise DecodeError(f"ffmpeg failed: {_tail(r.stderr)}")
        frames = sf.info(str(tmp)).frames
        if frames == 0:
            raise DecodeError("ffmpeg exited 0 but decoded no audio (file truncated or empty)")
        secs = frames / SAMPLE_RATE
        cs = p["containerSeconds"]
        if cs is not None and secs < cs - SHORT_TOLERANCE_S:
            raise DecodeError(f"partial file: decoded {secs:.3f} s of the {cs:.3f} s the container declares")
        os.replace(tmp, dst)
    finally:
        if tmp.exists():
            tmp.unlink()
    return {**p, "frames": frames, "seconds": frames / SAMPLE_RATE}
