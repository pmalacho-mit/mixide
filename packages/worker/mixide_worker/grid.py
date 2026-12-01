"""From detected beats and downbeats to the bar grid MixIDE uses. Pure numpy, no I/O.

Taken from spikes/analysis/grid.py, where it was checked on the author's songs: the steady tempo
is fitted by phase coherence (a least-squares fit over counted beats failed with 100+ ms
residuals, because the detector misses and adds beats), and bars by the majority phase of the
detected downbeats (Beat This!'s raw downbeats over-detect)."""
import numpy as np

STEADY_SHARE = 0.95     # steady when at least this share of detected beats ...
STEADY_TOL_S = 0.025    # ... lies within this distance of the fitted grid
PHASE_RUN = 4           # not steady: the bar phase changes where this many consecutive downbeats agree on a new one


def _coherence(b, periods):
    """|mean of exp(2 pi i b / P)| for each candidate period P: 1 when every beat sits on one grid."""
    ph = np.exp(2j * np.pi * b[None, :] / periods[:, None])
    return np.abs(ph.mean(axis=1))


def steady_fit(beats, search=0.04):
    """The single steady grid (period and offset) that the detected beats line up with best.

    Searches periods within +-search of the median beat gap for the one where beat phases agree
    most, then measures each beat's distance to its nearest grid line. A missed or extra beat in
    the detector does not affect the fit; a tempo that changes or drifts does, which is the point.
    Returns None for fewer than 8 beats."""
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
    offset = float((np.angle(z) / (2 * np.pi)) * period % period)
    res = ((b - offset + period / 2) % period - period / 2) * 1000
    # slow drift: the mean residual over 16-beat windows, max minus min
    w = [res[i:i + 16].mean() for i in range(0, len(res) - 16, 8)]
    return {
        "period": period,
        "offset": offset,
        "bpm": 60.0 / period,
        "coherence": float(c2.max()),
        "rmsMs": float(np.sqrt(np.mean(res ** 2))),
        "p95Ms": float(np.percentile(np.abs(res), 95)),
        "within25Ms": float(np.mean(np.abs(res) <= STEADY_TOL_S * 1000)),
        "driftMs": float(max(w) - min(w)) if w else 0.0,
    }


def nearest_index(beats, times):
    """Index of the nearest beat for each time."""
    beats = np.asarray(beats, dtype=float)
    times = np.asarray(times, dtype=float)
    if len(times) == 0:
        return np.zeros(0, dtype=int)
    i = np.clip(np.searchsorted(beats, times), 1, len(beats) - 1)
    left_closer = (times - beats[i - 1]) <= (beats[i] - times)
    return np.where(left_closer, i - 1, i)


def bars(beats, downbeats):
    """Beats per bar and bar phase by majority over the detected downbeats.

    Each downbeat is assigned to its nearest beat. beatsPerBar is the most common gap (2 to 7
    beats) between consecutive downbeats; phase is the beat index modulo beatsPerBar that most
    downbeats fall on. Returns None when there are too few downbeats to say."""
    beats = np.asarray(beats, dtype=float)
    if len(downbeats) < 2 or len(beats) < 8:
        return None
    idx = np.unique(nearest_index(beats, downbeats))
    gaps = np.diff(idx)
    gaps = gaps[(gaps >= 2) & (gaps <= 7)]
    if len(gaps) == 0:
        return None
    values, counts = np.unique(gaps, return_counts=True)
    bpb = int(values[np.argmax(counts)])
    phases = idx % bpb
    pv, pc = np.unique(phases, return_counts=True)
    return {
        "beatsPerBar": bpb,
        "phase": int(pv[np.argmax(pc)]),
        "phaseAgreement": float(pc.max() / len(idx)),
        "gapHistogram": {int(v): int(c) for v, c in zip(values, counts)},
    }


def local_bar_lines(n, downbeat_idx, bpb, phase, run=PHASE_RUN):
    """Bar lines for beats that are not on one steady grid: the bar phase may change.

    The detected beats of a song that is not steady can miss or add a beat (a change of feel, a
    half-time passage), and every bar line after it would then be off by that much. So the phase
    starts as the majority phase and changes at a detected downbeat where at least `run`
    consecutive downbeats agree on a new one; the bar before it is shorter or longer than beatsPerBar.
    If the first `run` downbeats agree on a phase, the song starts on it.
    Returns (bar line indexes, [(beat index, new phase)] for each change)."""
    di = np.asarray(downbeat_idx, dtype=int)
    ph = di % bpb
    segs, cur, j = [(0, phase)], phase, 0
    while j < len(di):
        if ph[j] != cur:
            k = j
            while k < len(di) and ph[k] == ph[j]:
                k += 1
            if k - j >= run:
                cur = int(ph[j])
                if j == 0:
                    segs = [(0, cur)]
                else:
                    segs.append((int(di[j]), cur))
                j = k
                continue
        j += 1
    lines = []
    for (a, p), (b, nxt) in zip(segs, segs[1:] + [(n, None)]):
        # A bar line that the change would cut to less than half a bar is dropped: an extra beat
        # makes one long bar (bpb + 1), not a bar of one beat. A missed beat makes a short bar (bpb - 1).
        lines += [i for i in range(a, b) if i % bpb == p and (nxt is None or i == a or b - i >= bpb / 2)]
    return lines, segs[1:]


def steady_beats(fit, first, last, seconds):
    """The fitted grid from the grid line nearest the first detected beat to the one nearest the
    last, inside [0, seconds). A first line a little before 0 (the fit's error) is put at 0."""
    period, offset = fit["period"], fit["offset"]
    k0 = int(round((first - offset) / period))
    k1 = int(round((last - offset) / period))
    t = offset + np.arange(k0, k1 + 1) * period
    if len(t) and -period / 4 < t[0] < 0:
        t[0] = 0.0
    return t[(t >= 0) & (t < seconds)]


def build(detected_beats, detected_downbeats, seconds):
    """The `grid` object of analysis.json, plus diagnostics that are not part of it.

    Steady: the fitted grid, and bar lines every beatsPerBar beats from the majority phase. Not
    steady: the detected beats, and bar lines that follow the detected downbeats where at least
    PHASE_RUN of them in a row agree on a new phase (local_bar_lines).

    Returns (grid, diagnostics). Raises ValueError when there are too few beats to fit anything."""
    b = np.asarray(detected_beats, dtype=float)
    fit = steady_fit(b)
    if fit is None:
        raise ValueError(f"only {len(b)} beats detected; at least 8 are needed to fit a bar grid")
    steady = fit["within25Ms"] >= STEADY_SHARE
    beats = steady_beats(fit, b[0], b[-1], seconds) if steady else b
    diag = {"fit": {k: round(v, 4) for k, v in fit.items()}, "warnings": []}
    bar = bars(beats, detected_downbeats)
    if bar is None:
        bar = {"beatsPerBar": 4, "phase": 0, "phaseAgreement": 0.0, "gapHistogram": {}}
        diag["warnings"].append(f"only {len(detected_downbeats)} usable downbeats detected: assumed 4 beats "
                                "per bar with bar 1 on the first beat")
    diag["bars"] = bar
    bpb = bar["beatsPerBar"]
    di = np.unique(nearest_index(beats, detected_downbeats))
    if steady:
        starts, changes = list(range(bar["phase"], len(beats), bpb)), []
    else:
        starts, changes = local_bar_lines(len(beats), di, bpb, bar["phase"])
    if not starts:
        raise ValueError(f"no bar line among {len(beats)} beats")
    on = set(starts)
    diag["phaseChanges"] = [{"beat": i, "time": round(float(beats[i]), 3), "phase": p} for i, p in changes]
    diag["downbeatsOnBarLines"] = round(float(np.mean([i in on for i in di])), 3) if len(di) else None
    grid = {
        "bpm": round(fit["bpm"], 3),
        "steady": bool(steady),
        "within25Ms": round(fit["within25Ms"], 3),
        "driftMs": round(fit["driftMs"], 1),
        "beatsPerBar": bpb,
        "beats": [round(float(t), 4) for t in beats],
        "bar1": starts[0],
        "barStarts": starts,
    }
    return grid, diag


def relation(a, b, tol=0.04):
    """How tempo a relates to tempo b: same, double (a is twice b), half, or other."""
    if not a or not b:
        return "other"
    r = a / b
    for name, target in (("same", 1.0), ("double", 2.0), ("half", 0.5)):
        if abs(r / target - 1) <= tol:
            return name
    return "other"
