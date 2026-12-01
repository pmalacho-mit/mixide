"""Turn raw beat and downbeat times into a bar grid, a steady-tempo fit and a tempo curve.

Pure numpy, no I/O, so it can be tested on synthetic beats."""
import numpy as np


def bars(beats, downbeats):
    """Assign each downbeat to its nearest beat; return (beats_per_bar, phase, agreement, bar1_time).
    beats_per_bar is the most common gap (in beats) between consecutive downbeats; phase is the
    beat index (mod beats_per_bar) that most downbeats fall on; agreement is the share of
    downbeats on that phase. bar1_time is the first beat with that phase."""
    beats = np.asarray(beats)
    if len(downbeats) < 2 or len(beats) < 8:
        return None
    idx = np.array([int(np.argmin(np.abs(beats - d))) for d in downbeats])
    gaps = np.diff(idx)
    gaps = gaps[(gaps >= 2) & (gaps <= 7)]
    if len(gaps) == 0:
        return None
    values, counts = np.unique(gaps, return_counts=True)
    bpb = int(values[np.argmax(counts)])
    phases = idx % bpb
    pv, pc = np.unique(phases, return_counts=True)
    phase = int(pv[np.argmax(pc)])
    agreement = float(pc.max() / len(idx))
    return {
        "beatsPerBar": bpb,
        "gapHistogram": {int(v): int(c) for v, c in zip(values, counts)},
        "phase": phase,
        "phaseAgreement": round(agreement, 3),
        "bar1Time": round(float(beats[phase]), 3),
        "bar1BeatIndex": phase,
        "downbeatsDetected": int(len(downbeats)),
    }


def _coherence(b, periods):
    """|mean of exp(2 pi i b / P)| for each candidate period P: 1 when every beat sits on one grid."""
    ph = np.exp(2j * np.pi * b[None, :] / periods[:, None])
    return np.abs(ph.mean(axis=1))


def steady_fit(beats, search=0.04):
    """The single steady grid (period and offset) that the detected beats line up with best.

    Searches periods within +-search of the median beat gap for the one where beat phases agree
    most, then measures each beat's distance to its nearest grid line. A missed or extra beat in
    the detector does not affect the fit; a tempo that changes or drifts does, which is the point.
    Returns bpm, offset and residual statistics in milliseconds."""
    b = np.asarray(beats, dtype=float)
    if len(b) < 8:
        return None
    p0 = float(np.median(np.diff(b)))
    periods = np.linspace(p0 * (1 - search), p0 * (1 + search), 4001)
    c = _coherence(b, periods)
    p = periods[np.argmax(c)]
    fine = np.linspace(p * 0.9998, p * 1.0002, 801)
    c2 = _coherence(b, fine)
    period = float(fine[np.argmax(c2)])
    z = np.exp(2j * np.pi * b / period).mean()
    offset = (np.angle(z) / (2 * np.pi)) * period % period
    res = ((b - offset + period / 2) % period - period / 2) * 1000
    # slow drift: the mean residual over 16-beat windows, max minus min
    w = [res[i:i + 16].mean() for i in range(0, len(res) - 16, 8)]
    return {
        "bpm": round(60.0 / period, 3),
        "offset": round(float(offset), 4),
        "coherence": round(float(c2.max()), 3),
        "rmsMs": round(float(np.sqrt(np.mean(res ** 2))), 1),
        "p95Ms": round(float(np.percentile(np.abs(res), 95)), 1),
        "maxMs": round(float(np.max(np.abs(res))), 1),
        "within25Ms": round(float(np.mean(np.abs(res) <= 25)), 3),
        "beatsOver40Ms": int(np.sum(np.abs(res) > 40)),
        "driftMs": round(float(max(w) - min(w)), 1) if w else 0.0,
        "residualsMs": np.round(res, 1),
    }


def tempo_curve(beats, window=16):
    """Local tempo: a least-squares BPM over each run of `window` consecutive beats, hopping by
    window/2. Returns a list of (centre_time, bpm)."""
    b = np.asarray(beats, dtype=float)
    out = []
    for s in range(0, len(b) - window, window // 2):
        seg = b[s:s + window]
        k = np.arange(window)
        slope = np.polyfit(k, seg, 1)[0]
        # gaps much larger than the median mean the tracker lost the beat here; mark the window
        gaps = np.diff(seg)
        lost = bool(gaps.max() > 1.6 * np.median(gaps))
        out.append((round(float(seg.mean()), 2), round(60.0 / slope, 2), lost))
    return out


def tempo_sections(curve, global_bpm, tol=0.03, min_windows=3):
    """Runs of the tempo curve that stay more than `tol` away from global_bpm for at least
    `min_windows` consecutive windows (ignoring windows where the tracker lost the beat).
    Halves and doubles of the global tempo are reported as such."""
    sections, cur = [], None
    for t, bpm, lost in curve:
        ratio = bpm / global_bpm
        if lost:
            continue
        off = abs(ratio - 1) > tol
        if off:
            if cur is None:
                cur = {"from": t, "to": t, "bpms": [bpm]}
            else:
                cur["to"] = t
                cur["bpms"].append(bpm)
        elif cur is not None:
            sections.append(cur)
            cur = None
    if cur is not None:
        sections.append(cur)
    out = []
    for s in sections:
        if len(s["bpms"]) >= min_windows:
            bpm = float(np.median(s["bpms"]))
            out.append({"from": s["from"], "to": s["to"], "bpm": round(bpm, 2), "ratio": round(bpm / global_bpm, 3)})
    return out


def relation(a, b, tol=0.04):
    """How tempo a relates to tempo b: same, double, half, 3:2, 2:3, or different."""
    r = a / b
    for name, target in (("same", 1.0), ("double", 2.0), ("half", 0.5), ("3:2", 1.5), ("2:3", 2 / 3), ("4:3", 4 / 3), ("3:4", 0.75)):
        if abs(r / target - 1) < tol:
            return name, round(r, 3)
    return "different", round(r, 3)
