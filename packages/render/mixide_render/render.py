"""Rendering a Timeline: clips (stretch + pitch, gain, effects), buses (sum, gain, effects), master limiter.

Coordinates: one global sample grid, sample g at mix time g / 44100. Every item renders a window
[s0, s1) of that grid that it extends backwards by its effects' pre-roll, so a range render produces
the same samples as the same range of a full render. A clip's stretched audio is always made for
the whole clip (so it is the same whatever range is asked for) and cached on disk.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional

import numpy as np

from . import RENDER_VERSION, SR, RenderError
from . import effects as fx
from . import stretch as st
from .audio import SongAudio
from .curves import Curve, TimeMap
from .timeline import Input, Where


def samp(t: float) -> int:
    return int(math.floor(float(t) * SR + 0.5))


@dataclass
class ClipJob:
    clip: dict
    where: str
    start: float
    C0: int
    CA: int
    C1: int
    tm: TimeMap
    gain: Curve
    pitch: Curve
    effects: list
    audio: SongAudio
    #: the clip's stretched audio, (2, CA - C0)
    audio_out: Optional[np.ndarray] = None
    #: "hit", "miss" or "copy"
    cache: str = ""

    def plan(self) -> st.Plan:
        start, n_out, tm, pitch = self.start, self.CA - self.C0, self.tm, self.pitch
        knots = (tm.mix - start) * SR
        knots = knots[(knots > 0) & (knots < n_out)]
        pk = np.array([(p["t"] - start) * SR for p in pitch.points], dtype=np.float64)
        pk = pk[(pk > 0) & (pk < n_out)]
        return st.Plan(
            n_out=n_out,
            pos=lambda n: tm(start + np.asarray(n, dtype=np.float64) / SR) * SR,
            pitch=lambda n: pitch.values_at(start + np.asarray(n, dtype=np.float64) / SR, start, tm),
            knots=knots, pitch_knots=pk,
            pitch_const=constant_within(pitch, start, start + n_out / SR),
            where=self.where,
        )


def constant_within(c: Curve, t0: float, t1: float) -> Optional[float]:
    """The curve's value on [t0, t1) when it does not change there; else None."""
    vals = []
    pts = c.points
    if not pts or pts[0]["t"] > t0:
        vals.append(c.neutral)
    for i, p in enumerate(pts):
        if p["t"] < t1:
            vals.append(float(p["value"]))
        else:
            if p.get("shape", "jump") != "jump" and (i == 0 or pts[i - 1]["t"] < t1):
                vals.append(float(p["value"]))
            break
    return vals[0] if len(set(vals)) == 1 else None


@dataclass
class Stats:
    hits: int = 0
    misses: int = 0
    copies: int = 0
    stretch_seconds: float = 0.0  # audio seconds actually stretched (misses)
    stretch_wall: float = 0.0
    effects_wall: float = 0.0
    master_wall: float = 0.0
    min_gain_db: float = 0.0


class Renderer:
    def __init__(self, inp: Input, cache: Path, stretcher: str = "signalsmith", use_cache: bool = True,
                 jobs: int = 4, emit: Optional[Callable[[dict], None]] = None):
        self.inp = inp
        self.tl = inp.timeline
        self.where = Where(inp.locs)
        self.cache = Path(cache)
        self.stretcher = st.make(stretcher, self.cache)
        self.use_cache = use_cache
        self.jobs = max(1, int(jobs))
        self.emit = emit or (lambda e: None)
        self.stats = Stats()
        self._clips: dict[int, ClipJob] = {}
        self._buses: dict[int, tuple] = {}
        self._needed: dict[int, ClipJob] = {}
        self._items = 0
        self._done = 0
        self._total = 0
        self._lock = threading.Lock()

    # ── progress ──
    def _tick(self, stage: str, what: str = ""):
        with self._lock:
            self._done += 1
            ev = {"event": "progress", "stage": stage, "done": self._done, "total": self._total}
            if what:
                ev["item"] = what
            self.emit(ev)

    # ── parsing ──
    def _song_hash(self, song: str, where: str) -> str:
        h = self.inp.songs.get(song)
        if not h:
            raise RenderError(f"{where}: song {song!r} is not in the song table (render a RunResult, pass --songs, "
                              "or analyse it so $MIXIDE_CACHE/analysis/index.json lists it)")
        return h

    def _clip_job(self, clip: dict) -> ClipJob:
        job = self._clips.get(id(clip))
        if job:
            return job
        where = self.where.clip(clip)
        for k in ("start", "end", "audioEnd", "map", "controls", "song"):
            if k not in clip:
                raise RenderError(f"{where}: clip has no {k!r}")
        if not (clip["start"] <= clip["audioEnd"] <= clip["end"]):
            raise RenderError(f"{where}: needs start <= audioEnd <= end, got {clip['start']}, {clip['audioEnd']}, {clip['end']}")
        ctl = clip["controls"]
        audio = SongAudio(self.cache, clip["song"], self._song_hash(clip["song"], where), clip.get("stem"), where)
        effects = [fx.Effect(e, f"{where}, effect {e.get('name')!r} added at {self.where.node(e.get('nodeId'))}")
                   for e in ctl.get("effects", [])]
        job = ClipJob(clip=clip, where=where, start=float(clip["start"]), C0=samp(clip["start"]), CA=samp(clip["audioEnd"]),
                      C1=samp(clip["end"]), tm=TimeMap(clip["map"], where), gain=Curve(ctl["gain"], f"{where}: gain"),
                      pitch=Curve(ctl["pitch"], f"{where}: pitch"), effects=effects, audio=audio)
        self._clips[id(clip)] = job
        return job

    def _bus_parts(self, bus: dict):
        parts = self._buses.get(id(bus))
        if parts:
            return parts
        where = f"mix made at {self.where.node(bus.get('nodeId'))}"
        ctl = bus.get("controls") or {}
        pitch = ctl.get("pitch")
        if pitch and pitch.get("points"):
            raise RenderError(f"{where}: has pitch keyframes, but pitch is always neutral on a Bus (resolved.ts); "
                              f"first at {self.where.node(pitch['points'][0].get('nodeId'))}")
        gain = Curve(ctl.get("gain") or {"neutral": 0, "points": []}, f"{where}: gain")
        effects = [fx.Effect(e, f"{where}, effect {e.get('name')!r} added at {self.where.node(e.get('nodeId'))}")
                   for e in ctl.get("effects", [])]
        parts = (where, samp(bus["start"]), samp(bus["end"]), gain, effects)
        self._buses[id(bus)] = parts
        return parts

    # ── the tree ──
    def _walk(self, item: dict, w0: int, w1: int, render: bool):
        kind = item.get("kind")
        if kind == "clip":
            return self._clip(item, w0, w1, render)
        if kind == "bus":
            return self._bus(item, w0, w1, render)
        raise RenderError(f"unknown item kind {kind!r} in the timeline (expected clip or bus)")

    @staticmethod
    def _preroll(effects) -> int:
        return samp(sum(e.preroll_seconds() for e in effects))

    def _effects(self, effects, x, t, start, beat, s0, s1, render):
        for e in effects:
            if e.kind == "duck" and e.active:
                if not render:
                    self._walk(e.by["root"], s0, s1, False)
                    continue
                key = self._window(e.by["root"], s0, s1)
                x = e.apply(x, t, start, beat, lambda _t, k=key: k)
            elif render:
                x = e.apply(x, t, start, beat, None)
        return x

    def _window(self, item: dict, s0: int, s1: int) -> np.ndarray:
        buf = np.zeros((2, s1 - s0), dtype=np.float32)
        r = self._walk(item, s0, s1, True)
        if r is not None:
            _add(buf, s0, *r)
        return buf

    def _clip(self, clip: dict, w0: int, w1: int, render: bool):
        job = self._clip_job(clip)
        s0, s1 = max(job.C0, w0 - self._preroll(job.effects)), min(job.C1, w1)
        if s1 <= s0:
            return None
        if not render:
            self._needed[id(clip)] = job
            self._items += 1
            self._effects(job.effects, None, None, job.start, job.tm, s0, s1, False)
            return None
        A = job.audio_out if job.audio_out is not None else self._stretch(job)
        x = np.zeros((2, s1 - s0), dtype=np.float32)
        a1 = min(s1, job.CA)
        if a1 > s0:
            x[:, :a1 - s0] = A[:, s0 - job.C0:a1 - job.C0]
        t = np.arange(s0, s1, dtype=np.float64) / SR
        if not job.gain.empty:
            x = (x * fx.amp(job.gain.values_at(t, job.start, job.tm))).astype(np.float32)
        x = self._effects(job.effects, x, t, job.start, job.tm, s0, s1, True)
        self._tick("effects", clip.get("id", ""))
        return s0, x

    def _bus(self, bus: dict, w0: int, w1: int, render: bool):
        where, B0, B1, gain, effects = self._bus_parts(bus)
        s0, s1 = max(B0, w0 - self._preroll(effects)), min(B1, w1)
        if s1 <= s0:
            return None
        if not render:
            self._items += 1
            for it in bus.get("items", []):
                self._walk(it, s0, s1, False)
            self._effects(effects, None, None, bus["start"], None, s0, s1, False)
            return None
        buf = np.zeros((2, s1 - s0), dtype=np.float32)
        for it in bus.get("items", []):
            r = self._walk(it, s0, s1, True)
            if r is not None:
                _add(buf, s0, *r)
        t = np.arange(s0, s1, dtype=np.float64) / SR
        if not gain.empty:
            buf = (buf * fx.amp(gain.values_at(t, bus["start"], None))).astype(np.float32)
        buf = self._effects(effects, buf, t, bus["start"], None, s0, s1, True)
        self._tick("effects", f"bus {bus.get('nodeId')}")
        return s0, buf

    # ── stretching and its cache ──
    def stretch_key(self, job: ClipJob) -> str:
        doc = {
            "v": RENDER_VERSION,
            "stretcher": [self.stretcher.name, self.stretcher.version],
            "audio": job.audio.key(),
            "n": job.CA - job.C0,
            "map": [[round(m - job.start, 9), round(s, 9)] for m, s in job.clip["map"]],
            "pitch": job.pitch.key(job.start),
        }
        return hashlib.sha256(json.dumps(doc, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:32]

    def _stretch(self, job: ClipJob) -> np.ndarray:
        plan = job.plan()
        if plan.n_out <= 0:
            job.audio_out, job.cache = np.zeros((2, 0), dtype=np.float32), "copy"
            return job.audio_out
        if plan.is_copy():
            job.audio_out, job.cache = st.copy(job.audio, plan), "copy"
            return job.audio_out
        key = self.stretch_key(job)
        path = self.cache / "render" / "stretch" / key[:2] / f"{key}.npy"
        if self.use_cache and path.exists():
            try:
                a = np.load(path, mmap_mode="r")
                if a.shape == (2, plan.n_out) and a.dtype == np.float32:
                    job.audio_out, job.cache = a, "hit"
                    return a
            except (ValueError, OSError):
                pass  # unreadable entry: make it again
        t0 = time.perf_counter()
        y = self.stretcher.process(job.audio, plan)
        if y.shape != (2, plan.n_out):
            raise RenderError(f"{job.where}: stretcher {self.stretcher.name} returned {y.shape}, expected (2, {plan.n_out})")
        job.audio_out, job.cache = np.ascontiguousarray(y, dtype=np.float32), "miss"
        with self._lock:
            self.stats.stretch_seconds += plan.n_out / SR
            self.stats.stretch_wall += time.perf_counter() - t0
        if self.use_cache:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_name(f".{key}.{os.getpid()}.{threading.get_ident()}.tmp.npy")
            np.save(tmp, job.audio_out)
            os.replace(tmp, path)
        return job.audio_out

    def _stretch_all(self):
        jobs = list(self._needed.values())

        def one(job):
            self._stretch(job)
            self._tick("stretch", job.clip.get("id", ""))

        if self.jobs == 1 or len(jobs) <= 1:
            for j in jobs:
                one(j)
        else:
            with ThreadPoolExecutor(self.jobs) as ex:
                list(ex.map(one, jobs))
        for j in jobs:
            self.stats.hits += j.cache == "hit"
            self.stats.misses += j.cache == "miss"
            self.stats.copies += j.cache == "copy"

    # ── the whole thing ──
    def render(self, t_from: Optional[float] = None, t_to: Optional[float] = None, ceiling_db: float = -1.0):
        """Returns planar float32 (2, N) for [t_from, t_to) in mix seconds, after the master limiter."""
        total_s = float(self.tl["seconds"])
        a = samp(t_from) if t_from is not None else 0
        b = samp(t_to) if t_to is not None else samp(total_s)
        if a < 0 or b <= a:
            raise RenderError(f"bad range: from {t_from} to {t_to} (need 0 <= from < to)")
        w0, w1 = a - samp(fx.LIMITER_PREROLL_S), b + fx.LIMITER_LOOKAHEAD
        root = self.tl["root"]
        self._walk(root, w0, w1, False)
        self._total = len(self._needed) + self._items + 1
        t0 = time.perf_counter()
        self._stretch_all()
        t1 = time.perf_counter()
        buf = self._window(root, w0, w1)
        t2 = time.perf_counter()
        y, self.stats.min_gain_db = fx.limit(buf, ceiling_db)
        self._tick("master")
        t3 = time.perf_counter()
        self.stats.effects_wall, self.stats.master_wall = t2 - t1, t3 - t2
        return y[:, a - w0:b - w0]


def _add(buf: np.ndarray, b0: int, s0: int, x: np.ndarray):
    """Add x (starting at global sample s0) into buf (starting at b0), where they overlap."""
    lo = max(b0, s0)
    hi = min(b0 + buf.shape[1], s0 + x.shape[1])
    if hi > lo:
        buf[:, lo - b0:hi - b0] += x[:, lo - s0:hi - s0]
