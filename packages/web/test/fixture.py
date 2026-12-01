"""A synthetic analysis cache for testing the visualizer without songs/ (AGENTS.md: tests never
depend on songs/). Writes the cache layout of docs/briefs/02-visualization.md for three generated
songs with known tempo, bar 1 (one with a pickup), key and notes.

    $MIXIDE_CACHE/venv/bin/python packages/web/test/fixture.py <cache dir>
    MIXIDE_CACHE=<cache dir> MIXIDE_ENGINE_PORT=4749 node packages/engine/src/server.ts
"""
import hashlib, json, os, sys
import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt

SR = 44100
NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
CAMELOT_MAJOR = {"B": 1, "F#": 2, "C#": 3, "G#": 4, "D#": 5, "A#": 6, "F": 7, "C": 8, "G": 9, "D": 10, "A": 11, "E": 12}


def camelot(key):
    minor = key.endswith("m")
    root = NOTES.index(key[:-1] if minor else key)
    return f"{CAMELOT_MAJOR[NOTES[(root + 3) % 12]]}A" if minor else f"{CAMELOT_MAJOR[NOTES[root]]}B"


def make_song(name, bpm, key, bars, pickup_beats=0, seed=0):
    """Kick on every beat, snare on 2 and 4, a bassline on chord roots and a pad, in `key` (i-VI-III-VII
    for minor, I-V-vi-IV for major). Returns audio, beats, bar-start indexes and notes."""
    rng = np.random.default_rng(seed)
    minor = key.endswith("m")
    root = NOTES.index(key[:-1] if minor else key)
    prog = [0, 8, 3, 10] if minor else [0, 7, 9, 5]          # chord roots, semitones from the key root
    quality = [True, False, False, False] if minor else [False, False, True, False]   # minor chord?
    spb = 60 / bpm
    nbeats = pickup_beats + bars * 4
    offset = 0.25
    beats = [offset + i * spb for i in range(nbeats)]
    seconds = beats[-1] + spb + 1.0
    n = int(seconds * SR)
    y = np.zeros(n)
    k = np.arange(int(0.12 * SR)) / SR
    kick = np.sin(2 * np.pi * (50 + 80 * np.exp(-k * 40)) * k) * np.exp(-k * 25)
    sn_t = np.arange(int(0.15 * SR)) / SR
    snare = (rng.standard_normal(len(sn_t)) * 0.3 + 0.25 * np.sin(2 * np.pi * 190 * sn_t)) * np.exp(-sn_t * 22)
    notes = {"bass": [], "other": [], "vocals": []}
    for i, t in enumerate(beats):
        s = int(t * SR)
        e = min(n, s + len(kick)); y[s:e] += kick[: e - s] * 0.8
        if (i - pickup_beats) % 2 == 1:
            e = min(n, s + len(snare)); y[s:e] += snare[: e - s]
    for b in range(bars):
        t0 = beats[pickup_beats + b * 4]
        t1 = t0 + 4 * spb
        deg = b % 4
        r = (root + prog[deg]) % 12
        third = 3 if quality[deg] else 4
        bass_pitch = 36 + r
        chord = [48 + r, 48 + r + third, 48 + r + 7]
        tt = np.arange(int(t0 * SR), min(n, int(t1 * SR))) / SR - t0
        f = 440 * 2 ** ((bass_pitch - 69) / 12)
        seg = slice(int(t0 * SR), int(t0 * SR) + len(tt))
        y[seg] += 0.25 * np.sin(2 * np.pi * f * tt) * np.minimum(1, tt * 50)
        for p in chord:
            fp = 440 * 2 ** ((p - 69) / 12)
            y[seg] += 0.06 * np.sin(2 * np.pi * fp * tt)
        notes["bass"].append([round(t0, 4), round(t1, 4), bass_pitch, 0.8])
        for p in chord:
            notes["other"].append([round(t0, 4), round(t1, 4), p, 0.6])
        if b % 2 == 0:  # a two-note "vocal" phrase on the 5th and the root
            notes["vocals"].append([round(t0, 4), round(t0 + 2 * spb, 4), 60 + (r + 7) % 12, 0.7])
            notes["vocals"].append([round(t0 + 2 * spb, 4), round(t1, 4), 60 + r, 0.7])
    for p in notes["vocals"]:
        tt = np.arange(int(p[0] * SR), min(n, int(p[1] * SR))) / SR - p[0]
        y[int(p[0] * SR): int(p[0] * SR) + len(tt)] += 0.05 * np.sin(2 * np.pi * 440 * 2 ** ((p[2] - 69) / 12) * tt)
    y = y / np.max(np.abs(y)) * 0.8
    return np.stack([y, y], axis=1).astype(np.float32), beats, [pickup_beats + 4 * b for b in range(bars)], notes, seconds


def peaks(x, n):
    mono = x.mean(axis=1)
    lo = sosfilt(butter(4, 200, "low", fs=SR, output="sos"), mono)
    hi = sosfilt(butter(4, 2000, "high", fs=SR, output="sos"), mono)
    mid = mono - lo - hi
    bins = int(np.ceil(len(mono) / n))
    out = np.zeros((bins, 3))
    for j, band in enumerate((lo, mid, hi)):
        pad = np.zeros(bins * n); pad[: len(band)] = np.abs(band)
        out[:, j] = pad.reshape(bins, n).max(axis=1)
    return out


def main(cache):
    os.makedirs(os.path.join(cache, "analysis"), exist_ok=True)
    index = {}
    specs = [("songs/fixture-a.wav", 124.0, "Am", 48, 0, 1), ("songs/fixture-b.wav", 126.0, "Em", 48, 3, 2), ("songs/fixture-c.wav", 118.0, "C", 40, 0, 3)]
    for path, bpm, key, bars, pickup, seed in specs:
        x, beats, bar_starts, notes, seconds = make_song(path, bpm, key, bars, pickup, seed)
        h = hashlib.sha256(path.encode()).hexdigest()[:16]
        d = os.path.join(cache, "analysis", h)
        os.makedirs(os.path.join(d, "peaks"), exist_ok=True)
        sf.write(os.path.join(d, "audio.wav"), x, SR, subtype="PCM_16")
        all_pk = {n: peaks(x, n) for n in (256, 1024, 4096, 16384)}
        top = max(p.max() for p in all_pk.values())
        for n, p in all_pk.items():
            (np.clip(p / top * 255, 0, 255).astype(np.uint8)).tofile(os.path.join(d, "peaks", f"{n}.bin"))
        bar_pc = []
        for b, i in enumerate(bar_starts):
            t0, t1 = beats[i], beats[i] + 4 * 60 / bpm
            pc = {}
            for part, ns in notes.items():
                v = [0.0] * 12
                for s0, s1, p, vel in ns:
                    ov = max(0.0, min(s1, t1) - max(s0, t0))
                    v[p % 12] += ov * vel
                pc[part] = [round(z, 4) for z in v]
            bar_pc.append({"t": round(t0, 4), "pc": pc})
        json.dump({"version": 1, "parts": notes, "bars": bar_pc, "key": {"key": key, "strength": 0.9}}, open(os.path.join(d, "notes.json"), "w"))
        json.dump({
            "version": 1, "file": path, "hash": h, "analyzedAt": "fixture", "sampleRate": SR, "frames": len(x), "seconds": round(len(x) / SR, 4),
            "loudness": {"integratedLufs": -12.0, "gainDb": -2.0},
            "detected": {"beats": [round(b, 4) for b in beats], "downbeats": [round(beats[i], 4) for i in bar_starts]},
            "grid": {"bpm": bpm, "steady": True, "within25Ms": 1.0, "driftMs": 0, "beatsPerBar": 4, "beats": [round(b, 4) for b in beats], "bar1": pickup, "barStarts": bar_starts},
            "tempoCheck": {"essentiaBpm": bpm, "librosaBpm": bpm, "relation": "same"},
            "key": {"key": key, "camelot": camelot(key), "confidence": 0.9, "agree": True, "candidates": [{"detector": "essentia-edma", "key": key, "strength": 0.9}, {"detector": "libkeyfinder", "key": key}, {"detector": "midi", "key": key, "strength": 0.85}]},
            "stems": {"ready": False}, "midi": {"ready": True},
        }, open(os.path.join(d, "analysis.json"), "w"))
        index[path] = {"hash": h, "size": 0, "mtimeMs": 0}
        print(f"{path}: {bpm} BPM, {key}, {bars} bars, pickup {pickup} -> {d}")
    json.dump(index, open(os.path.join(cache, "analysis", "index.json"), "w"), indent=1)


if __name__ == "__main__":
    main(sys.argv[1])
