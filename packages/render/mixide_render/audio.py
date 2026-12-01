"""Reading songs from the analysis cache: $MIXIDE_CACHE/analysis/<hash>/audio.wav or stems/<name>.wav,
with the song's loudness gain (analysis.json loudness.gainDb) applied so 0 dB means the same loudness
for every song."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Optional

import numpy as np
import soundfile as sf

from . import SR, RenderError

STEMS = ("drums", "bass", "other", "vocals")
# The command that makes stems (packages/worker). Kept in one place so the error message stays right.
STEM_COMMAND = "PYTHONPATH=packages/worker $MIXIDE_CACHE/venv/bin/python -m mixide_worker stems {song}"


class SongAudio:
    def __init__(self, cache: Path, song: str, song_hash: str, stem: Optional[dict], where: str):
        self.song, self.hash = song, song_hash
        d = cache / "analysis" / song_hash
        if not d.is_dir():
            raise RenderError(f"{where}: no analysis for {song!r} (hash {song_hash}) in {d}; analyse the song first")
        meta_path = d / "analysis.json"
        if not meta_path.exists():
            raise RenderError(f"{where}: {meta_path} is missing; analyse {song!r} first")
        meta = json.loads(meta_path.read_text())
        try:
            self.gain_db = float(meta["loudness"]["gainDb"])
        except (KeyError, TypeError, ValueError):
            raise RenderError(f"{where}: {meta_path} has no loudness.gainDb, so {song!r} cannot be loudness-matched")
        self.gain = float(10 ** (self.gain_db / 20))
        self.files = self._files(d, stem, song, where)
        self.stem_label = self._stem_label(stem)
        frames = set()
        for f in self.files:
            info = sf.info(str(f))
            if info.samplerate != SR:
                raise RenderError(f"{where}: {f} is {info.samplerate} Hz; the cache must hold {SR} Hz audio")
            if info.channels not in (1, 2):
                raise RenderError(f"{where}: {f} has {info.channels} channels; expected stereo")
            frames.add(info.frames)
        if len(frames) > 1:
            raise RenderError(f"{where}: the stem files of {song!r} differ in length ({sorted(frames)} frames); re-make the stems")
        self.frames = frames.pop()

    @staticmethod
    def _stem_label(stem):
        if not stem:
            return None
        if stem.get("keep"):
            return {"keep": stem["keep"]}
        return {"without": sorted(stem.get("without") or [])}

    @staticmethod
    def _files(d: Path, stem: Optional[dict], song: str, where: str) -> list[Path]:
        if not stem or (not stem.get("keep") and not stem.get("without")):
            p = d / "audio.wav"
            if not p.exists():
                raise RenderError(f"{where}: {p} is missing; analyse {song!r} first")
            return [p]
        keep, without = stem.get("keep"), list(stem.get("without") or [])
        for name in ([keep] if keep else []) + without:
            if name not in STEMS:
                raise RenderError(f"{where}: unknown stem {name!r} (stems are {', '.join(STEMS)})")
        names = [keep] if keep else [s for s in STEMS if s not in without]
        if not names:
            raise RenderError(f"{where}: without({', '.join(without)}) leaves no stems")
        paths = [d / "stems" / f"{n}.wav" for n in names]
        missing = [p.name for p in paths if not p.exists()]
        if missing:
            raise RenderError(f"{where}: {song!r} has no stem files yet (missing {', '.join(missing)} in {d / 'stems'}). "
                              f"Make them with: {STEM_COMMAND.format(song=song)}")
        return paths

    def read(self, a: int, b: int) -> np.ndarray:
        """Song frames [a, b) as planar float32 (2, b - a), silence outside the song, loudness gain applied."""
        n = b - a
        out = np.zeros((2, n), dtype=np.float32)
        lo, hi = max(a, 0), min(b, self.frames)
        if hi <= lo:
            return out
        for f in self.files:
            x = sf.read(str(f), start=lo, stop=hi, dtype="float32", always_2d=True)[0]
            if x.shape[1] == 1:
                x = np.repeat(x, 2, axis=1)
            out[:, lo - a:hi - a] += x.T
        out *= self.gain
        return out

    def key(self):
        return {"song": self.hash, "stem": self.stem_label, "gainDb": round(self.gain_db, 6)}
