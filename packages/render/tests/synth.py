"""Synthetic songs, hand-written Timelines (resolved.ts) and measurements for the renderer's tests.

Songs go into a temporary analysis cache laid out as brief 02 says:
$MIXIDE_CACHE/analysis/<hash>/audio.wav, analysis.json and optionally stems/<name>.wav."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import butter, find_peaks, sosfiltfilt

SR = 44100


# ─────────────────────────────────── songs ─────────────────────────────────────

def click_train(seconds, bpm, first=0.0, freq=4000.0, decay=0.004, amp=0.5):
    """A short decaying sine burst on every beat: sharp onset, energy above 2 kHz."""
    n = int(seconds * SR)
    x = np.zeros(n)
    m = int(0.03 * SR)
    burst = np.sin(2 * np.pi * freq * np.arange(m) / SR) * np.exp(-np.arange(m) / (decay * SR)) * amp
    beats = np.arange(first, seconds - 0.03, 60.0 / bpm)
    for b in beats:
        i = int(round(b * SR))
        x[i:i + m] += burst[: n - i]
    return x, beats


def kick_train(seconds, bpm, first=0.0, amp=0.9):
    n = int(seconds * SR)
    x = np.zeros(n)
    m = int(0.25 * SR)
    k = np.arange(m) / SR
    burst = np.sin(2 * np.pi * (50 + 60 * np.exp(-k / 0.02)) * k) * np.exp(-k / 0.06) * amp
    beats = np.arange(first, seconds - 0.25, 60.0 / bpm)
    for b in beats:
        i = int(round(b * SR))
        x[i:i + m] += burst[: n - i]
    return x, beats


def tone(seconds, f0, amp=0.1, harmonics=(1, 2, 3)):
    t = np.arange(int(seconds * SR)) / SR
    return sum(np.sin(2 * np.pi * f0 * h * t) / h for h in harmonics) * amp


def write_song(cache: Path, name: str, parts: dict, beats, bpm, gain_db=0.0, stems=False) -> tuple[str, str]:
    """Write a song made of named parts (summed for audio.wav; one stem each when stems=True).
    Returns (song path, hash)."""
    mono = sum(parts.values())
    audio = np.stack([mono, mono], axis=1).astype(np.float32)
    data = audio.tobytes()
    h = hashlib.sha256(name.encode() + data[:100000]).hexdigest()[:16]
    d = cache / "analysis" / h
    d.mkdir(parents=True, exist_ok=True)
    sf.write(d / "audio.wav", audio, SR, subtype="PCM_16")
    if stems:
        (d / "stems").mkdir(exist_ok=True)
        for s in ("drums", "bass", "other", "vocals"):
            p = parts.get(s, np.zeros_like(mono))
            sf.write(d / "stems" / f"{s}.wav", np.stack([p, p], axis=1).astype(np.float32), SR, subtype="PCM_16")
    seconds = len(mono) / SR
    analysis = {
        "version": 1, "file": f"songs/{name}.wav", "hash": h, "analyzedAt": "2026-12-01T00:00:00Z",
        "sampleRate": SR, "frames": len(mono), "seconds": seconds,
        "loudness": {"integratedLufs": -14.0 - gain_db, "gainDb": gain_db},
        "detected": {"beats": list(map(float, beats)), "downbeats": list(map(float, beats[::4]))},
        "grid": {"bpm": bpm, "steady": True, "within25Ms": 1.0, "driftMs": 0, "beatsPerBar": 4,
                 "beats": list(map(float, beats)), "bar1": 0, "barStarts": list(range(0, len(beats), 4))},
        "stems": {"ready": bool(stems)}, "midi": {"ready": False},
    }
    (d / "analysis.json").write_text(json.dumps(analysis))
    path = f"songs/{name}.wav"
    index = cache / "analysis" / "index.json"
    idx = json.loads(index.read_text()) if index.exists() else {}
    idx[path] = {"hash": h, "size": len(data), "mtimeMs": 0}
    index.write_text(json.dumps(idx))
    return path, h


# ───────────────────────────────── timelines ───────────────────────────────────

def curve(neutral=0.0, *points):
    """points: (t, value) or (t, value, shape) or (t, value, shape, per)."""
    pts = []
    for i, p in enumerate(points):
        t, v = p[0], p[1]
        shape = p[2] if len(p) > 2 else "jump"
        per = p[3] if len(p) > 3 else "second"
        pts.append({"t": float(t), "value": float(v), "shape": shape, "per": per, "nodeId": 100 + i})
    return {"neutral": float(neutral), "points": pts}


NEUTRAL = {"highpass": {"cutoff": 20, "q": 0.7}, "lowpass": {"cutoff": 20000, "q": 0.7}, "eq3": {"low": 0, "mid": 0, "high": 0},
           "reverb": {"mix": 0, "decay": 1.5}, "delay": {"mix": 0, "feedback": 0}, "duck": {"depth": 0}, "volume": {"db": 0}}


def effect(kind, name=None, node=50, settings=None, **controls):
    """controls: name -> list of points (as for curve()) or a full curve dict."""
    cs = {}
    for c, neutral in NEUTRAL[kind].items():
        v = controls.get(c)
        cs[c] = v if isinstance(v, dict) else curve(neutral, *(v or []))
    e = {"name": name or kind, "kind": kind, "nodeId": node, "controls": cs}
    if settings:
        e["settings"] = settings
    return e


def controls(gain=None, pitch=None, effects=()):
    return {"gain": gain or curve(0.0), "pitch": pitch or curve(0.0), "effects": list(effects)}


def linear_map(start, song_from, seconds, rate=1.0, step=0.5):
    """mix -> song with a constant rate (song seconds per mix second), a point every `step` mix seconds."""
    ts = np.arange(0.0, seconds + 1e-9, step)
    if ts[-1] < seconds - 1e-9:
        ts = np.append(ts, seconds)
    return [[float(start + t), float(song_from + t * rate)] for t in ts]


def glide_map(start, song_from, beats, beat_s, r0, r1):
    """Tempo ramps linearly per beat from rate r0 to r1 over `beats` song beats (beat_s song seconds each).
    Returns the map with a point per beat, like the resolver's."""
    pts = [[start, song_from]]
    t = start
    for k in range(beats):
        r = r0 + (r1 - r0) * (k + 0.5) / beats
        t += beat_s / r
        pts.append([t, song_from + (k + 1) * beat_s])
    return pts


def clip(song, start, song_from, seconds, rate=1.0, id="c1", extend=0.0, ctl=None, map=None, stem=None, lane=10):
    """A clip of `seconds` from song time `song_from`, at mix time `start`. With `map`, the map alone
    says where and how long (start, song_from and seconds are ignored)."""
    m = map or linear_map(start, song_from, seconds, rate)
    if map:
        start = m[0][0]
    audio_end = m[-1][0] if map else start + seconds
    c = {"kind": "clip", "id": id, "laneNodeId": lane, "chain": [lane], "song": song,
         "start": float(start), "end": float(audio_end + extend), "audioEnd": float(audio_end), "map": m,
         "beats": [], "bars": [], "tempo": [], "controls": ctl or controls()}
    if stem:
        c["stem"] = stem
    return c


def bus(items, start=None, end=None, ctl=None, arrangement="parallel", node=1):
    start = min(i["start"] for i in items) if start is None else start
    end = max(i["end"] for i in items) if end is None else end
    return {"kind": "bus", "nodeId": node, "arrangement": arrangement, "start": float(start), "end": float(end),
            "items": list(items), "controls": ctl or controls()}


def timeline(root, seconds=None):
    return {"seconds": float(root["end"] if seconds is None else seconds), "root": root}


# ──────────────────────────────── measurements ─────────────────────────────────

def mono(y):
    return y.mean(axis=0) if y.ndim == 2 else y


def click_times(y, min_gap=0.15, rel=0.3):
    """Onset times (s) of the 4 kHz clicks: high-pass, envelope, first sample above half of each peak."""
    x = mono(y).astype(np.float64)
    hp = sosfiltfilt(butter(4, 2000, "highpass", fs=SR, output="sos"), x)
    env = np.abs(hp)
    env = np.convolve(env, np.ones(32) / 32, mode="same")
    pk, _ = find_peaks(env, height=rel * env.max(), distance=int(min_gap * SR))
    out = []
    for p in pk:
        lo = max(0, p - int(0.01 * SR))
        above = np.nonzero(env[lo:p + 1] >= 0.5 * env[p])[0]
        out.append((lo + above[0]) / SR)
    return np.array(out)


def peak_hz(y, lo=100.0, hi=1000.0):
    """Frequency of the strongest component in [lo, hi], parabolic interpolation on a padded FFT."""
    x = mono(y).astype(np.float64)
    x = x - x.mean()
    w = np.hanning(len(x))
    n = 1 << int(np.ceil(np.log2(len(x) * 4)))
    sp = np.abs(np.fft.rfft(x * w, n))
    f = np.fft.rfftfreq(n, 1 / SR)
    m = np.nonzero((f >= lo) & (f <= hi))[0]
    i = m[np.argmax(sp[m])]
    a, b, c = np.log(sp[i - 1] + 1e-20), np.log(sp[i] + 1e-20), np.log(sp[i + 1] + 1e-20)
    d = 0.5 * (a - c) / (a - 2 * b + c)
    return float((i + d) * SR / n)


def cents(f, ref):
    return 1200 * np.log2(f / ref)


def tone_db(y, freq):
    """Level of a sinusoid at `freq` in dB (amplitude), by projection over a whole number of periods."""
    x = mono(y).astype(np.float64)
    t = np.arange(len(x)) / SR
    c = np.sum(x * np.cos(2 * np.pi * freq * t)) * 2 / len(x)
    s = np.sum(x * np.sin(2 * np.pi * freq * t)) * 2 / len(x)
    return float(20 * np.log10(np.hypot(c, s) + 1e-20))


def hf_db(y, above=2000.0):
    """RMS in dB of what is above `above` Hz (the clicks, not the tones)."""
    x = mono(y).astype(np.float64)
    return rms_db(sosfiltfilt(butter(6, above, "highpass", fs=SR, output="sos"), x))


def rms_db(y):
    x = np.asarray(y, dtype=np.float64)
    return float(10 * np.log10(np.mean(x ** 2) + 1e-30))


def seg(y, t0, t1):
    return y[:, int(round(t0 * SR)):int(round(t1 * SR))]
