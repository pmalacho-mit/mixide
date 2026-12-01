"""notes.json from transcribed notes: per-bar pitch-class profiles over the grid, and a key from the notes.

Pure numpy, no I/O. A note is [start s, end s, midi pitch, velocity 0..1]. A pitch class's weight
in a bar is the note's duration inside that bar times its velocity, summed per part."""
import numpy as np

from . import keys

KEY_PARTS = ("bass", "other", "vocals")   # the stems that carry pitch; never drums, and not the mix (it has the drums)


def bar_bounds(grid: dict, seconds: float):
    """[(start, end)] of every bar from bar 1 on. A bar ends where the next begins; the last bar ends
    after its beats per bar, extrapolated past the last beat at the closing tempo, and never after the song."""
    beats = np.asarray(grid["beats"], dtype=float)
    starts = list(grid["barStarts"])
    bpb = grid["beatsPerBar"]
    out = []
    for i, s in enumerate(starts):
        t0 = float(beats[s])
        if i + 1 < len(starts):
            t1 = float(beats[starts[i + 1]])
        else:
            period = float(np.median(np.diff(beats[-9:]))) if len(beats) > 1 else 0.5
            t1 = float(beats[-1]) + (s + bpb - (len(beats) - 1)) * period
        out.append((t0, min(t1, seconds)))
    return out


def _as_array(notes):
    a = np.asarray(notes, dtype=float).reshape(-1, 4)
    return a[:, 0], a[:, 1], a[:, 2].astype(int), a[:, 3]


def bar_profiles(parts: dict, bounds) -> list:
    """[{"t": bar start, "pc": {part: [12 weights, C first]}}] for each bar."""
    if not bounds:
        return []
    b0 = np.array([b[0] for b in bounds])
    b1 = np.array([b[1] for b in bounds])
    per_part = {}
    for part, notes in parts.items():
        if len(notes) == 0:
            per_part[part] = np.zeros((len(bounds), 12))
            continue
        start, end, pitch, vel = _as_array(notes)
        overlap = np.clip(np.minimum(end[:, None], b1[None, :]) - np.maximum(start[:, None], b0[None, :]), 0, None)
        onehot = np.zeros((len(pitch), 12))
        onehot[np.arange(len(pitch)), pitch % 12] = vel
        per_part[part] = overlap.T @ onehot                     # bars x 12
    return [{"t": round(float(b0[i]), 4),
             "pc": {p: [round(float(v), 4) for v in w[i]] for p, w in per_part.items()}}
            for i in range(len(bounds))]


def pitch_classes(parts: dict, which=KEY_PARTS):
    """Duration x velocity per pitch class over the whole song, summed over the given parts."""
    total = np.zeros(12)
    for part in which:
        notes = parts.get(part)
        if notes is None or len(notes) == 0:
            continue
        start, end, pitch, vel = _as_array(notes)
        np.add.at(total, pitch % 12, (end - start) * vel)
    return total


def key_from_notes(parts: dict, profile="krumhansl", which=KEY_PARTS) -> dict:
    """{"key", "strength"}: Krumhansl-Schmuckler (or Temperley) on duration x velocity pitch classes."""
    key, r = keys.from_pitch_classes(pitch_classes(parts, which), profile)
    return {"key": key, "strength": round(r, 3)}


def document(parts: dict, grid: dict, seconds: float) -> dict:
    """The whole notes.json."""
    return {
        "version": 1,
        "parts": {p: [[round(float(s), 4), round(float(e), 4), int(m), round(float(v), 3)] for s, e, m, v in n]
                  for p, n in parts.items()},
        "bars": bar_profiles(parts, bar_bounds(grid, seconds)),
        "key": key_from_notes(parts),
    }
