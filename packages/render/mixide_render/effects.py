"""Effects (api.ts EffectControls) and the master limiter.

Every effect works on planar float32 audio (2, N) covering global samples [s0, s1), with its controls
evaluated per sample. Each one reports how much pre-roll it needs so that rendering a range gives the
same samples as the same range of a full render (state from before the range has decayed below
about -120 dB by the time the range starts).

Design choices (docs/results/02-render.md has the reasons):
  eq3        3-band isolator: Linkwitz-Riley 4th-order crossovers at 200 Hz and 2 kHz (the
             visualizer's waveform bands), low band through a matching all-pass so the three
             bands sum flat. Band gains in dB; -60 and below remove the band.
  highpass,  RBJ biquads, cutoff (Hz) and q per sample, coefficients recomputed every 32 samples.
  lowpass
  reverb     Freeverb (8 parallel combs, 4 series all-passes per channel, stereo spread 23
             samples); each comb's feedback is set from `decay` as an RT60 in seconds. The wet
             level is calibrated so white noise comes out at the same RMS wet as dry at decay 1.5.
  delay      Feedback delay line, time fixed from settings (seconds); wet = echoes only.
  mix        For reverb and delay: out = (1 - mix) * dry + mix * wet.
  duck       Peak envelope follower on the key (`by`) with 2 ms attack and 150 ms release; the
             key's level maps linearly in dB from -30 dBFS (no reduction) to -10 dBFS (full depth).
             Gain = -|depth| dB * that amount, so depth(-8) and depth(8) both turn down by 8 dB.
  volume     Gain in dB at this point of the chain.
  limiter    Master only: look-ahead peak limiter, 5 ms look-ahead, 150 ms release, ceiling -1 dBFS.
"""
from __future__ import annotations

import math
from typing import Callable, Optional

import numba
import numpy as np

from . import SR, RenderError
from .curves import Curve, db_to_amp

# The neutral value of every control (api.ts), used when the resolved effect omits a control.
NEUTRAL = {
    "highpass": {"cutoff": 20.0, "q": 0.7},
    "lowpass": {"cutoff": 20000.0, "q": 0.7},
    "eq3": {"low": 0.0, "mid": 0.0, "high": 0.0},
    "reverb": {"mix": 0.0, "decay": 1.5},
    "delay": {"mix": 0.0, "feedback": 0.0},
    "duck": {"depth": 0.0},
    "volume": {"db": 0.0},
}

EQ3_LOW_HZ = 200.0
EQ3_HIGH_HZ = 2000.0
BIQUAD_BLOCK = 32
DUCK_ATTACK_S = 0.002
DUCK_RELEASE_S = 0.150
DUCK_FLOOR_DB = -30.0
DUCK_FULL_DB = -10.0
LIMIT_LOOKAHEAD_S = 0.005
LIMIT_RELEASE_S = 0.150
SETTLE = 14.0  # time constants for state to fall by about 120 dB


# ─────────────────────────────────── kernels ────────────────────────────────────

@numba.njit(cache=True, nogil=True)
def _biquad_tv(x, cutoff, q, highpass, block):
    n = x.shape[1]
    y = np.empty_like(x)
    z1 = np.zeros(2)
    z2 = np.zeros(2)
    b0 = b1 = b2 = a1 = a2 = 0.0
    for i in range(n):
        if i % block == 0:
            f = min(max(cutoff[i], 10.0), 0.49 * 44100.0)
            qq = max(q[i], 0.05)
            w0 = 2.0 * math.pi * f / 44100.0
            cs = math.cos(w0)
            alpha = math.sin(w0) / (2.0 * qq)
            a0 = 1.0 + alpha
            if highpass:
                b0 = (1.0 + cs) / 2.0 / a0
                b1 = -(1.0 + cs) / a0
            else:
                b0 = (1.0 - cs) / 2.0 / a0
                b1 = (1.0 - cs) / a0
            b2 = b0
            a1 = -2.0 * cs / a0
            a2 = (1.0 - alpha) / a0
        for c in range(2):
            xi = x[c, i]
            yi = b0 * xi + z1[c]
            z1[c] = b1 * xi - a1 * yi + z2[c]
            z2[c] = b2 * xi - a2 * yi
            y[c, i] = yi
    return y


COMBS = np.array([1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617], dtype=np.int64)
ALLPASSES = np.array([556, 441, 341, 225], dtype=np.int64)
SPREAD = 23
FV_FIXED_GAIN = 0.015
FV_DAMP = 0.2  # Freeverb's damp 0.5 * scaledamp 0.4


@numba.njit(cache=True, nogil=True)
def _freeverb(x, mix, decay, wet_scale):
    n = x.shape[1]
    y = np.empty_like(x)
    nc = COMBS.shape[0]
    na = ALLPASSES.shape[0]
    maxc = COMBS.max() + SPREAD
    maxa = ALLPASSES.max() + SPREAD
    cbuf = np.zeros((2, nc, maxc))
    cidx = np.zeros((2, nc), dtype=np.int64)
    cstore = np.zeros((2, nc))
    abuf = np.zeros((2, na, maxa))
    aidx = np.zeros((2, na), dtype=np.int64)
    fb = np.zeros((2, nc))
    for i in range(n):
        if i % 64 == 0:
            d = max(decay[i], 0.05)
            for c in range(2):
                for k in range(nc):
                    L = COMBS[k] + SPREAD * c
                    fb[c, k] = min(10.0 ** (-3.0 * L / (d * 44100.0)), 0.998)
        inp = (x[0, i] + x[1, i]) * FV_FIXED_GAIN
        m = mix[i]
        for c in range(2):
            acc = 0.0
            for k in range(nc):
                L = COMBS[k] + SPREAD * c
                j = cidx[c, k]
                o = cbuf[c, k, j]
                cstore[c, k] = o * (1.0 - FV_DAMP) + cstore[c, k] * FV_DAMP
                cbuf[c, k, j] = inp + cstore[c, k] * fb[c, k]
                j += 1
                if j >= L:
                    j = 0
                cidx[c, k] = j
                acc += o
            for k in range(na):
                L = ALLPASSES[k] + SPREAD * c
                j = aidx[c, k]
                bo = abuf[c, k, j]
                o = -acc + bo
                abuf[c, k, j] = acc + bo * 0.5
                j += 1
                if j >= L:
                    j = 0
                aidx[c, k] = j
                acc = o
            y[c, i] = (1.0 - m) * x[c, i] + m * acc * wet_scale
    return y


@numba.njit(cache=True, nogil=True)
def _delay(x, D, mix, feedback):
    n = x.shape[1]
    y = np.empty_like(x)
    ring = np.zeros((2, D))
    j = 0
    for i in range(n):
        m = mix[i]
        fbk = feedback[i]
        for c in range(2):
            wet = ring[c, j]
            ring[c, j] = x[c, i] + fbk * wet
            y[c, i] = (1.0 - m) * x[c, i] + m * wet
        j += 1
        if j >= D:
            j = 0
    return y


@numba.njit(cache=True, nogil=True)
def _follow(key, attack, release):
    n = key.shape[1]
    env = np.empty(n)
    e = 0.0
    for i in range(n):
        v = max(abs(key[0, i]), abs(key[1, i]))
        if v > e:
            e = attack * e + (1.0 - attack) * v
        else:
            e = release * e + (1.0 - release) * v
        env[i] = e
    return env


@numba.njit(cache=True, nogil=True)
def _limiter_gain(x, ceiling, look, release):
    n = x.shape[1]
    req = np.empty(n)
    for i in range(n):
        p = max(abs(x[0, i]), abs(x[1, i]))
        req[i] = 1.0 if p <= ceiling else ceiling / p
    # h[i] = min(req[i .. i + look]) with a monotonic deque
    h = np.empty(n)
    dq = np.empty(n, dtype=np.int64)
    head = 0
    tail = 0
    nxt = 0
    for i in range(n):
        last = min(i + look, n - 1)
        while nxt <= last:
            while tail > head and req[dq[tail - 1]] >= req[nxt]:
                tail -= 1
            dq[tail] = nxt
            tail += 1
            nxt += 1
        while dq[head] < i:
            head += 1
        h[i] = req[dq[head]]
    # instant attack, exponential release toward 1, never above h
    r = np.empty(n)
    g = 1.0
    for i in range(n):
        g = g + (1.0 - g) * (1.0 - release)
        if h[i] < g:
            g = h[i]
        r[i] = g
    # moving average over the last look + 1 samples: reaches each peak's gain by the time it arrives
    out = np.empty(n)
    acc = 0.0
    w = look + 1
    for i in range(n):
        acc += r[i]
        if i >= w:
            acc -= r[i - w]
            out[i] = acc / w
        else:
            out[i] = (acc + (w - 1 - i) * r[0]) / w
    return out


def _rbj(kind: str, f: float, q: float = 1 / math.sqrt(2)):
    """RBJ cookbook biquad [b0, b1, b2, a1, a2] (a0 = 1). With q = 1/sqrt(2) the low- and high-pass are
    exactly the bilinear (pre-warped) 2nd-order Butterworth, so two in series make a Linkwitz-Riley 4."""
    w0 = 2 * math.pi * f / SR
    cs, alpha = math.cos(w0), math.sin(w0) / (2 * q)
    a0 = 1 + alpha
    if kind == "lowpass":
        b = [(1 - cs) / 2, 1 - cs, (1 - cs) / 2]
    elif kind == "highpass":
        b = [(1 + cs) / 2, -(1 + cs), (1 + cs) / 2]
    else:  # allpass
        b = [1 - alpha, -2 * cs, 1 + alpha]
    return [b[0] / a0, b[1] / a0, b[2] / a0, -2 * cs / a0, (1 - alpha) / a0]


# Rows: LP 200, HP 200, LP 2k, HP 2k, all-pass 2k. A Linkwitz-Riley 4 low-pass plus its high-pass at
# the same frequency equals the 2nd-order all-pass with q = 1/sqrt(2), so the low band goes through
# that all-pass to stay in phase with mid + high, and the three bands sum to a flat magnitude.
EQ3_COEFS = np.array([_rbj("lowpass", EQ3_LOW_HZ), _rbj("highpass", EQ3_LOW_HZ),
                      _rbj("lowpass", EQ3_HIGH_HZ), _rbj("highpass", EQ3_HIGH_HZ), _rbj("allpass", EQ3_HIGH_HZ)])


@numba.njit(cache=True, nogil=True)
def _eq3(x, gl, gm, gh, k):
    n = x.shape[1]
    y = np.empty_like(x)
    # state: [channel, filter stage, 2]; stages: 0-1 LP200, 2-3 HP200, 4-5 LP2k, 6-7 HP2k, 8 AP2k
    z = np.zeros((2, 9, 2))
    for i in range(n):
        for c in range(2):
            v = x[c, i]
            low = v
            for s in range(2):
                o = k[0, 0] * low + z[c, s, 0]
                z[c, s, 0] = k[0, 1] * low - k[0, 3] * o + z[c, s, 1]
                z[c, s, 1] = k[0, 2] * low - k[0, 4] * o
                low = o
            rest = v
            for s in range(2):
                o = k[1, 0] * rest + z[c, 2 + s, 0]
                z[c, 2 + s, 0] = k[1, 1] * rest - k[1, 3] * o + z[c, 2 + s, 1]
                z[c, 2 + s, 1] = k[1, 2] * rest - k[1, 4] * o
                rest = o
            mid = rest
            for s in range(2):
                o = k[2, 0] * mid + z[c, 4 + s, 0]
                z[c, 4 + s, 0] = k[2, 1] * mid - k[2, 3] * o + z[c, 4 + s, 1]
                z[c, 4 + s, 1] = k[2, 2] * mid - k[2, 4] * o
                mid = o
            high = rest
            for s in range(2):
                o = k[3, 0] * high + z[c, 6 + s, 0]
                z[c, 6 + s, 0] = k[3, 1] * high - k[3, 3] * o + z[c, 6 + s, 1]
                z[c, 6 + s, 1] = k[3, 2] * high - k[3, 4] * o
                high = o
            o = k[4, 0] * low + z[c, 8, 0]
            z[c, 8, 0] = k[4, 1] * low - k[4, 3] * o + z[c, 8, 1]
            z[c, 8, 1] = k[4, 2] * low - k[4, 4] * o
            low = o
            y[c, i] = gl[i] * low + gm[i] * mid + gh[i] * high
    return y


def calibrate_reverb() -> float:
    """Wet gain such that white noise gives the same RMS wet as dry at decay 1.5 s."""
    rng = np.random.default_rng(7)
    n = SR * 6
    x = (rng.standard_normal((2, n)) * 0.1).astype(np.float32)
    y = _freeverb(x, np.ones(n), np.full(n, 1.5), 1.0)
    tail = slice(SR * 3, n)
    return float(np.sqrt(np.mean(x[:, tail].astype(np.float64) ** 2)) / np.sqrt(np.mean(y[:, tail] ** 2)))


# calibrate_reverb() with this kernel; tests/test_effects.py checks the two still agree.
REVERB_WET_SCALE = 2.064123072329002


def amp(db: np.ndarray):
    """db_to_amp, as a scalar when the curve is constant over the window (saves a pass per sample)."""
    lo, hi = float(np.min(db)), float(np.max(db))
    return float(db_to_amp(lo)) if lo == hi else db_to_amp(db)


def _amp_array(db: np.ndarray) -> np.ndarray:
    a = amp(db)
    return np.full(db.shape, a) if isinstance(a, float) else a


# ─────────────────────────────────── effects ────────────────────────────────────

class Effect:
    def __init__(self, doc: dict, where: str):
        self.doc = doc
        self.kind = doc.get("kind")
        self.name = doc.get("name", "?")
        self.where = where
        if self.kind not in NEUTRAL:
            raise RenderError(f"{where}: unknown effect kind {self.kind!r} for effect {self.name!r}")
        controls = doc.get("controls") or {}
        unknown = set(controls) - set(NEUTRAL[self.kind])
        if unknown:
            raise RenderError(f"{where}: effect {self.name!r} ({self.kind}) has no control named {', '.join(sorted(unknown))}")
        self.curves = {c: Curve(controls[c], f"{where}: {self.name}.{c}") if c in controls
                       else Curve({"neutral": v, "points": []}, f"{where}: {self.name}.{c}")
                       for c, v in NEUTRAL[self.kind].items()}
        settings = doc.get("settings") or {}
        self.time = settings.get("time")
        self.by = settings.get("by")
        if self.kind == "delay":
            if not isinstance(self.time, (int, float)) or self.time <= 0:
                raise RenderError(f"{where}: delay {self.name!r} needs settings.time in seconds (> 0), got {self.time!r}")
        if self.kind == "duck" and not (isinstance(self.by, dict) and "root" in self.by):
            raise RenderError(f"{where}: duck {self.name!r} needs settings.by as a Timeline")

    @property
    def active(self) -> bool:
        """False when the effect can never change the sound (rule 5: nothing until a first keyframe)."""
        k = self.kind
        if k in ("reverb", "delay"):
            return not self.curves["mix"].empty
        if k == "duck":
            return not self.curves["depth"].empty
        return any(not c.empty for c in self.curves.values())

    def _extreme(self, control: str, fn) -> float:
        c = self.curves[control]
        return fn([c.neutral] + [float(p["value"]) for p in c.points])

    def preroll_seconds(self) -> float:
        if not self.active:
            return 0.0
        k = self.kind
        if k == "eq3":
            return 0.05
        if k in ("highpass", "lowpass"):
            fmin = max(self._extreme("cutoff", min), 10.0)
            qmax = max(self._extreme("q", max), 0.5)
            return min(5.0, SETTLE * 2.0 * qmax / (2 * math.pi * fmin) + 0.01)
        if k == "reverb":
            return 2.2 * max(self._extreme("decay", max), 0.05) + 0.1
        if k == "delay":
            fb = min(max(self._extreme("feedback", max), 0.0), 1.0)
            if fb <= 1e-9:
                return self.time + 0.001
            if fb >= 1.0:
                return 60.0
            return min(60.0, self.time * (1 + math.ceil(math.log(1e-6) / math.log(fb))))
        if k == "duck":
            return SETTLE * DUCK_RELEASE_S
        return 0.0

    def apply(self, x: np.ndarray, t: np.ndarray, start: float, beat: Optional[Callable], key: Optional[Callable]) -> np.ndarray:
        """x: (2, N) float32 for mix times t. key(t) renders the duck's key signal over the same samples."""
        if not self.active:
            return x
        v = {c: cur.values_at(t, start, beat) for c, cur in self.curves.items()}
        k = self.kind
        if k == "volume":
            return (x * amp(v["db"])).astype(np.float32)
        if k == "eq3":
            return _eq3(x.astype(np.float64), _amp_array(v["low"]), _amp_array(v["mid"]), _amp_array(v["high"]), EQ3_COEFS).astype(np.float32)
        if k in ("highpass", "lowpass"):
            return _biquad_tv(x.astype(np.float64), v["cutoff"], v["q"], k == "highpass", BIQUAD_BLOCK).astype(np.float32)
        if k in ("reverb", "delay"):
            mix = np.clip(v["mix"], 0.0, 1.0)
            wet = np.nonzero(mix > 0)[0]
            if len(wet) == 0:
                return x  # dry throughout this window
            # Where mix is 0 the output is the dry signal, so the effect only has to run from its
            # pre-roll before the first wet sample (its state from earlier would have decayed).
            i0 = max(0, int(wet[0]) - int(round(self.preroll_seconds() * SR)))
            y = x.copy()
            if k == "reverb":
                y[:, i0:] = _freeverb(x[:, i0:].astype(np.float64), mix[i0:], v["decay"][i0:], REVERB_WET_SCALE)
            else:
                D = max(1, int(round(self.time * SR)))
                y[:, i0:] = _delay(x[:, i0:].astype(np.float64), D, mix[i0:], np.clip(v["feedback"][i0:], 0.0, 1.0))
            return y
        if k == "duck":
            g = duck_gain_db(key(t), v["depth"])
            return (x * amp(g)).astype(np.float32)
        raise RenderError(f"{self.where}: effect kind {k!r} is not implemented")


def duck_gain_db(key: np.ndarray, depth_db: np.ndarray) -> np.ndarray:
    """The duck's gain curve in dB: what the visualizer would draw."""
    att = math.exp(-1.0 / (DUCK_ATTACK_S * SR))
    rel = math.exp(-1.0 / (DUCK_RELEASE_S * SR))
    env = _follow(key.astype(np.float64), att, rel)
    level = 20 * np.log10(np.maximum(env, 1e-12))
    amount = np.clip((level - DUCK_FLOOR_DB) / (DUCK_FULL_DB - DUCK_FLOOR_DB), 0.0, 1.0)
    return -np.abs(depth_db) * amount


def limit(x: np.ndarray, ceiling_db: float) -> tuple[np.ndarray, float]:
    """Look-ahead peak limiter. Returns the limited audio and the deepest gain reduction in dB."""
    ceiling = 10 ** (ceiling_db / 20)
    look = int(round(LIMIT_LOOKAHEAD_S * SR))
    rel = math.exp(-1.0 / (LIMIT_RELEASE_S * SR))
    g = _limiter_gain(x.astype(np.float64), ceiling, look, rel)
    y = (x * g).astype(np.float32)
    # The gain is computed so this never bites; it guards against float rounding only.
    np.clip(y, -ceiling, ceiling, out=y)
    return y, float(20 * np.log10(max(g.min(), 1e-12))) if len(g) else 0.0


LIMITER_PREROLL_S = SETTLE * LIMIT_RELEASE_S + LIMIT_LOOKAHEAD_S
LIMITER_LOOKAHEAD = int(round(LIMIT_LOOKAHEAD_S * SR))
