"""Time maps and keyframe curves (resolved.ts: Clip.map, Curve).

Curve contract: before the first point a control sits at `neutral`; each point is reached from the
previous one (or from neutral at the item's start) by its `shape`; after the last point it holds.
A ramp is even in seconds (`per: "second"`) or in beats (`per: "beat"`). For a clip, "even in beats"
is computed through the clip's map (mix time -> song time; the song's beats are evenly spaced in
song time when its grid is steady). A Bus has no map, so a per-beat ramp on a Bus is even in seconds
(see docs/results/02-render.md).
"""
from __future__ import annotations

from typing import Callable, Optional

import numpy as np

from . import RenderError

SILENT_DB = -60.0


class TimeMap:
    """Mix time -> song time, piecewise linear, extended past both ends along the end segments."""

    def __init__(self, points, where: str = "clip"):
        pts = np.asarray(points, dtype=np.float64)
        if pts.ndim != 2 or pts.shape[1] != 2 or len(pts) < 2:
            raise RenderError(f"{where}: map needs at least two [mix, song] points, got {points!r:.200}")
        if np.any(np.diff(pts[:, 0]) <= 0) or np.any(np.diff(pts[:, 1]) <= 0):
            raise RenderError(f"{where}: map is not strictly increasing in both mix and song time")
        self.mix = pts[:, 0]
        self.song = pts[:, 1]
        self.slope0 = (self.song[1] - self.song[0]) / (self.mix[1] - self.mix[0])
        self.slope1 = (self.song[-1] - self.song[-2]) / (self.mix[-1] - self.mix[-2])

    def __call__(self, t):
        t = np.asarray(t, dtype=np.float64)
        y = np.interp(t, self.mix, self.song)
        lo, hi = t < self.mix[0], t > self.mix[-1]
        if np.any(lo):
            y = np.where(lo, self.song[0] + (t - self.mix[0]) * self.slope0, y)
        if np.any(hi):
            y = np.where(hi, self.song[-1] + (t - self.mix[-1]) * self.slope1, y)
        return y

    def is_identity_rate(self, tol=1e-9) -> bool:
        slopes = np.diff(self.song) / np.diff(self.mix)
        return bool(np.all(np.abs(slopes - 1.0) < tol))


def db_to_amp(db):
    """dB to amplitude. The language says -60 dB is silent, so -60 and below are exactly 0."""
    db = np.asarray(db, dtype=np.float64)
    return np.where(db <= SILENT_DB, 0.0, np.power(10.0, db / 20.0))


def _shape(f, shape, v0, v1):
    if shape == "linear":
        return v0 + (v1 - v0) * f
    if shape == "smooth":
        s = f * f * (3 - 2 * f)
        return v0 + (v1 - v0) * s
    if shape == "exp":
        # Equal ratios per step. Only defined between two values of the same sign; between, say,
        # 0 dB and -60 dB "equal ratios" of the dB number mean nothing, and since a dB value is
        # already logarithmic, a straight line in dB *is* equal amplitude ratios per step.
        if v0 > 0 and v1 > 0 or v0 < 0 and v1 < 0:
            return v0 * np.power(v1 / v0, f)
        return v0 + (v1 - v0) * f
    raise RenderError(f"unknown keyframe shape {shape!r}")


class Curve:
    def __init__(self, doc: dict, what: str):
        if not isinstance(doc, dict) or "neutral" not in doc or "points" not in doc:
            raise RenderError(f"{what}: not a Curve (needs neutral and points)")
        self.what = what
        self.neutral = float(doc["neutral"])
        pts = list(doc["points"])
        # Stable sort keeps the call order of points at the same time: the later one wins.
        self.points = sorted(pts, key=lambda p: p["t"])
        for p in self.points:
            if p.get("shape", "jump") not in ("jump", "linear", "exp", "smooth"):
                raise RenderError(f"{what}: unknown shape {p.get('shape')!r} at node {p.get('nodeId')}")
            if p.get("per", "second") not in ("beat", "second"):
                raise RenderError(f"{what}: unknown per {p.get('per')!r} at node {p.get('nodeId')}")

    @property
    def empty(self) -> bool:
        return not self.points

    def constant(self) -> Optional[float]:
        """The value everywhere, if the curve never changes inside the item; else None."""
        if not self.points:
            return self.neutral
        vals = {self.neutral} | {float(p["value"]) for p in self.points}
        return vals.pop() if len(vals) == 1 else None

    def values_at(self, t: np.ndarray, start: float, beat_coord: Optional[Callable] = None) -> np.ndarray:
        """Evaluate at sorted mix times `t` (seconds) for an item starting at `start`.
        beat_coord(t) gives the coordinate in which per-beat ramps are even (the clip's map)."""
        t = np.asarray(t, dtype=np.float64)
        out = np.full(t.shape, self.neutral, dtype=np.float64)
        if not self.points:
            return out
        prev_t, prev_v = float(start), self.neutral
        for p in self.points:
            t1, v1 = float(p["t"]), float(p["value"])
            shape = p.get("shape", "jump")
            i0 = int(np.searchsorted(t, prev_t, "left"))
            i1 = int(np.searchsorted(t, t1, "left"))
            if i1 > i0:
                if shape == "jump" or t1 <= prev_t:
                    out[i0:i1] = prev_v
                else:
                    seg = t[i0:i1]
                    if p.get("per") == "beat" and beat_coord is not None:
                        c0, c1 = beat_coord(np.array([prev_t, t1]))
                        f = (beat_coord(seg) - c0) / (c1 - c0)
                    else:
                        f = (seg - prev_t) / (t1 - prev_t)
                    out[i0:i1] = _shape(np.clip(f, 0.0, 1.0), shape, prev_v, v1)
            out[max(i1, 0):] = v1
            prev_t, prev_v = max(prev_t, t1), v1
        return out

    def key(self, shift: float = 0.0):
        """For cache keys: the curve with times relative to `shift` (the item's start), rounded, without
        node ids. A point at or before the start acts as if it were at the start, so it is keyed there."""
        return [self.neutral, [[round(max(p["t"] - shift, 0.0), 9), p["value"], p.get("shape", "jump"), p.get("per", "second")]
                               for p in self.points]]
