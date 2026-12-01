"""Stretchers behind one interface: process(audio, plan) -> planar float32 (2, plan.n_out).

A Plan carries the clip's time map (output sample -> song sample position) and pitch curve
(output sample -> semitones), which is the spec's process(input, timeMap, pitchCurve).

  signalsmith     Signalsmith Stretch driven as one continuous stream through a small C shim
                  (native/): exact input and output sample counts per 512-sample block, so the
                  output follows the map exactly; transposition set per block. Default.
  signalsmith-py  The same library through python-stretch. Its process() resets the stretcher on
                  every call, so a clip is cut into regions of constant rate and pitch, each made in
                  one call with real audio as context, joined with short crossfades. Fallback when
                  no C++ compiler is available; measured artifacts at the joins (docs/results/02-render.md).
  rubberband      Rubber Band R3 through the `rubberband` command line, with --timemap (one key
                  frame per map point) and -D. A varying pitch is refused: --pitchmap forces
                  realtime mode, which ignores the time map.
  varispeed       Plain resampling (windowed sinc): pitch follows speed. Pitch keyframes are refused.
"""
from __future__ import annotations

import ctypes
import math
import os
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Optional

import numba
import numpy as np
import soundfile as sf

from . import SR, RenderError
from .audio import SongAudio


@dataclass
class Plan:
    n_out: int
    #: output sample index (float) -> song sample position (float)
    pos: Callable[[np.ndarray], np.ndarray]
    #: output sample index (float, sorted) -> semitones
    pitch: Callable[[np.ndarray], np.ndarray]
    #: output sample indices of the map's points, sorted
    knots: np.ndarray
    #: output sample indices of the pitch curve's points
    pitch_knots: np.ndarray
    #: the pitch everywhere, when it never changes; else None
    pitch_const: Optional[float]
    where: str

    def slope(self, n: float) -> float:
        a = self.pos(np.array([n, n + 1.0]))
        return float(a[1] - a[0])

    def is_copy(self) -> bool:
        """No tempo change and no pitch change: the stretcher has nothing to do."""
        if self.pitch_const != 0.0:
            return False
        pts = np.concatenate([[0.0], self.knots, [float(self.n_out)]])
        p = self.pos(pts)
        d = np.diff(pts)
        ok = d > 0
        return bool(np.all(np.abs((np.diff(p)[ok] / d[ok]) - 1.0) < 1e-9))


def copy(audio: SongAudio, plan: Plan) -> np.ndarray:
    i0 = int(round(float(plan.pos(np.array([0.0]))[0])))
    return audio.read(i0, i0 + plan.n_out)


class Stretcher:
    name = ""
    version = ""

    def process(self, audio: SongAudio, plan: Plan) -> np.ndarray:
        raise NotImplementedError


# ───────────────────────────── Signalsmith, streamed ─────────────────────────────

class SignalsmithStream(Stretcher):
    name = "signalsmith"
    version = "stretch-1.1.1/stream-512/seed-1"
    BLOCK = 512

    def __init__(self, cache: Path):
        from . import native
        try:
            self.lib = native.load(cache)
        except native.BuildError as e:
            raise RenderError(str(e))

    def process(self, audio: SongAudio, plan: Plan) -> np.ndarray:
        lib = self.lib
        FP = ctypes.POINTER(ctypes.c_float)
        h = lib.mx_create(2, float(SR), 1)  # fixed seed: the same input always gives the same samples
        try:
            in_lat, out_lat = lib.mx_input_latency(h), lib.mx_output_latency(h)
            pre_n = lib.mx_block_samples(h) + lib.mx_interval_samples(h)
            total = plan.n_out + out_lat
            # Block edges in stream time. The analysis centre at stream time m is input position pos(m),
            # so the stream has been fed up to pos(m) + input latency; output for final sample j appears
            # at stream time j + output latency, and the first out_lat samples are dropped.
            ms = np.arange(0, total, self.BLOCK, dtype=np.int64)
            ms = np.append(ms, total)
            qs = np.rint(plan.pos(ms.astype(np.float64)) + in_lat).astype(np.int64)
            if np.any(np.diff(qs) < 0):
                raise RenderError(f"{plan.where}: time map runs backwards")
            lo, hi = int(qs[0]) - pre_n, int(qs[-1])
            src = audio.read(lo, hi)
            pre = np.ascontiguousarray(src[:, :pre_n])
            lib.mx_seek(h, pre.ctypes.data_as(FP), pre.shape[1], pre.shape[1], max(plan.slope(0.0), 1e-6))
            mids = (ms[:-1] + ms[1:]) / 2.0
            semis = np.full(len(mids), plan.pitch_const) if plan.pitch_const is not None else plan.pitch(np.minimum(mids, plan.n_out))
            factors = np.power(2.0, semis / 12.0)
            out = np.zeros((2, int(ms[-1])), dtype=np.float32)
            last_f = None
            for k in range(len(ms) - 1):
                m0, m1 = int(ms[k]), int(ms[k + 1])
                i0, i1 = int(qs[k]) - lo, int(qs[k + 1]) - lo
                if factors[k] != last_f:
                    lib.mx_set_transpose(h, float(factors[k]))
                    last_f = factors[k]
                inp = np.ascontiguousarray(src[:, i0:i1])
                o = np.empty((2, m1 - m0), dtype=np.float32)
                lib.mx_process(h, inp.ctypes.data_as(FP), max(inp.shape[1], 1), inp.shape[1],
                               o.ctypes.data_as(FP), o.shape[1], o.shape[1])
                out[:, m0:m1] = o
            return np.ascontiguousarray(out[:, out_lat:out_lat + plan.n_out])
        finally:
            lib.mx_destroy(h)


# ──────────────────────────── Signalsmith, python-stretch ────────────────────────

class SignalsmithPy(Stretcher):
    name = "signalsmith-py"
    version = "python-stretch-0.3.1/regions-1"
    MIN_IN = 16384      # brief 01: shorter calls drift in pitch while the rate moves
    CONTEXT = 8192      # output samples of real audio on each side of a region
    XFADE = 256

    def regions(self, plan: Plan) -> list[tuple[int, int]]:
        edges = np.unique(np.concatenate([[0], np.rint(plan.knots), np.rint(plan.pitch_knots), [plan.n_out]]).astype(np.int64))
        edges = edges[(edges >= 0) & (edges <= plan.n_out)]
        out, a = [], int(edges[0])
        for k in range(1, len(edges)):
            b = int(edges[k])
            last = k == len(edges) - 1
            if last:
                out.append((a, b))
                break
            c = int(edges[k + 1])
            # extend the region past b when the rate and pitch carry on unchanged, or when it is still too short
            same_rate = abs(plan.slope((a + b) / 2) - plan.slope((b + c) / 2)) < 1e-6
            p = plan.pitch(np.array([a, (a + b) / 2, b - 1, b, (b + c) / 2], dtype=np.float64))
            same_pitch = np.ptp(p) < 1e-3
            too_short = (plan.pos(np.array([float(b)]))[0] - plan.pos(np.array([float(a)]))[0]) < self.MIN_IN
            if (same_rate and same_pitch) or too_short:
                continue
            out.append((a, b))
            a = b
        if len(out) > 1 and (plan.pos(np.array([float(out[-1][1])]))[0] - plan.pos(np.array([float(out[-1][0])]))[0]) < self.MIN_IN:
            (a0, _), (_, b1) = out[-2], out[-1]
            out[-2:] = [(a0, b1)]
        return out

    def process(self, audio: SongAudio, plan: Plan) -> np.ndarray:
        import python_stretch.Signalsmith as S
        out = np.zeros((2, plan.n_out), dtype=np.float32)
        regs = self.regions(plan)
        C, X = self.CONTEXT, self.XFADE
        for r, (a, b) in enumerate(regs):
            pa, pb = plan.pos(np.array([float(a), float(b)]))
            rate = (pb - pa) / (b - a)
            i0 = int(math.floor(pa - C * rate))
            i1 = int(math.ceil(pb + C * rate))
            n_target = int(round((i1 - i0) / rate))
            st = S.Stretch()
            st.preset(2, float(SR))
            st.setTimeFactor((i1 - i0) / n_target)
            semis = float(plan.pitch(np.array([(a + b) / 2.0]))[0]) if plan.pitch_const is None else plan.pitch_const
            st.setTransposeSemitones(semis)
            y = st.process(np.ascontiguousarray(audio.read(i0, i1)))
            off = int(round((pa - i0) / rate))  # output index of the region's first sample
            ha = X // 2 if r > 0 else 0
            hb = X // 2 if r < len(regs) - 1 else 0
            lo, hi = a - ha, b + hb
            seg = np.zeros((2, hi - lo), dtype=np.float32)
            s0 = off - ha
            avail = y[:, max(s0, 0):s0 + (hi - lo)]
            seg[:, max(-s0, 0):max(-s0, 0) + avail.shape[1]] = avail
            w = np.ones(hi - lo, dtype=np.float32)
            if ha:
                w[:X] = np.linspace(0, 1, X, endpoint=False, dtype=np.float32) + 0.5 / X
            if hb:
                w[-X:] = np.linspace(1, 0, X, endpoint=False, dtype=np.float32) - 0.5 / X
            out[:, lo:hi] += seg * w
        return out


# ─────────────────────────────── Rubber Band CLI ────────────────────────────────

class RubberBandCLI(Stretcher):
    name = "rubberband"
    version = "rubberband-cli-r3"
    CONTEXT = SR  # one second of real audio before and after, in output samples

    def __init__(self):
        try:
            r = subprocess.run(["rubberband", "--version"], capture_output=True, text=True)
        except FileNotFoundError:
            raise RenderError("--stretcher rubberband needs the `rubberband` command line (apt install rubberband-cli)")
        self.version = "rubberband-cli-" + (r.stdout or r.stderr).strip().splitlines()[0] + "-r3"

    def process(self, audio: SongAudio, plan: Plan) -> np.ndarray:
        if plan.pitch_const is None:
            raise RenderError(f"{plan.where}: the pitch changes inside this clip, and the Rubber Band command line cannot "
                              "follow a time map and a varying pitch together (--pitchmap forces realtime mode, which "
                              "ignores --timemap). Use --stretcher signalsmith for this mix.")
        C = self.CONTEXT
        p_lo, p_hi = plan.pos(np.array([-float(C), float(plan.n_out + C)]))
        i0, i1 = int(math.floor(p_lo)), int(math.ceil(p_hi))
        total = plan.n_out + 2 * C
        pts = np.unique(np.concatenate([[0.0], plan.knots, [float(plan.n_out)]]))
        src_f = np.rint(plan.pos(pts) - i0).astype(np.int64)
        dst_f = np.rint(pts + C).astype(np.int64)
        keep = np.concatenate([[True], (np.diff(src_f) > 0) & (np.diff(dst_f) > 0)])
        with tempfile.TemporaryDirectory(prefix="mixide-rb-") as d:
            inp, outp, mp = os.path.join(d, "in.wav"), os.path.join(d, "out.wav"), os.path.join(d, "map.txt")
            sf.write(inp, audio.read(i0, i1).T, SR, subtype="FLOAT")
            with open(mp, "w") as f:
                for s, t in zip(src_f[keep], dst_f[keep]):
                    f.write(f"{s} {t}\n")
            cmd = ["rubberband", "-3", "-q", "-M", mp, "-D", f"{total / SR:.9f}"]
            if plan.pitch_const:
                cmd += ["-p", f"{plan.pitch_const:.9f}"]
            r = subprocess.run(cmd + [inp, outp], capture_output=True, text=True)
            if r.returncode != 0:
                raise RenderError(f"{plan.where}: rubberband failed ({' '.join(cmd)}): {r.stderr[-2000:]}")
            y, sr = sf.read(outp, dtype="float32", always_2d=True)
        if abs(len(y) - total) > 64:
            raise RenderError(f"{plan.where}: rubberband returned {len(y)} frames where {total} were asked for")
        out = np.zeros((2, plan.n_out), dtype=np.float32)
        seg = y[C:C + plan.n_out].T
        out[:, :seg.shape[1]] = seg
        return out


# ───────────────────────────────── Varispeed ────────────────────────────────────

HALF = 16  # taps each side
WIN_RES = 2048
_WIN = (0.42 + 0.5 * np.cos(np.pi * np.linspace(-1, 1, 2 * WIN_RES + 1)) + 0.08 * np.cos(2 * np.pi * np.linspace(-1, 1, 2 * WIN_RES + 1))).astype(np.float64)


@numba.njit(cache=True, nogil=True, fastmath=False)
def _varispeed(src, pos, win):
    n = pos.shape[0] - 1
    out = np.zeros((2, n), dtype=np.float32)
    L = src.shape[1]
    res = (win.shape[0] - 1) // 2
    for j in range(n):
        x = pos[j]
        slope = pos[j + 1] - pos[j]
        fc = 1.0 if slope <= 1.0 else 1.0 / slope
        base = int(math.floor(x))
        acc0 = 0.0
        acc1 = 0.0
        wsum = 0.0
        for i in range(base - HALF + 1, base + HALF + 1):
            d = x - i
            u = d / HALF
            if u <= -1.0 or u >= 1.0:
                continue
            fu = (u + 1.0) * res
            k = int(fu)
            fr = fu - k
            w = win[k] * (1.0 - fr) + win[k + 1] * fr
            a = math.pi * fc * d
            h = fc if abs(a) < 1e-9 else fc * math.sin(a) / a
            c = w * h
            wsum += c
            if 0 <= i < L:
                acc0 += src[0, i] * c
                acc1 += src[1, i] * c
        if wsum != 0.0:
            out[0, j] = acc0 / wsum
            out[1, j] = acc1 / wsum
    return out


class Varispeed(Stretcher):
    name = "varispeed"
    version = "sinc16-blackman-1"

    def process(self, audio: SongAudio, plan: Plan) -> np.ndarray:
        if plan.pitch_const != 0.0:
            raise RenderError(f"{plan.where}: varispeed cannot shift pitch on its own (pitch follows speed); "
                              "this clip has pitch keyframes. Use --stretcher signalsmith.")
        pos = plan.pos(np.arange(plan.n_out + 1, dtype=np.float64))
        i0 = int(math.floor(pos[0])) - HALF - 2
        i1 = int(math.ceil(pos[-1])) + HALF + 2
        src = audio.read(i0, i1)
        return _varispeed(src, pos - i0, _WIN)


def make(name: str, cache: Path) -> Stretcher:
    if name == "signalsmith":
        return SignalsmithStream(cache)
    if name == "signalsmith-py":
        return SignalsmithPy()
    if name == "rubberband":
        return RubberBandCLI()
    if name == "varispeed":
        return Varispeed()
    raise RenderError(f"unknown stretcher {name!r} (signalsmith, signalsmith-py, rubberband, varispeed)")
