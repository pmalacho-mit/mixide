"""Bar grid from detected beats: steady fit, bar 1 after a pickup, steady versus drifting. Pure numpy."""
import numpy as np
import pytest

from mixide_worker import grid, tempo


def detector_like(beats, seed=0, drop=(), extra=(), frames=50):
    """Detected beats as Beat This! reports them: rounded to 20 ms frames, a few missed, a few extra."""
    rng = np.random.default_rng(seed)
    b = np.asarray(beats) + rng.normal(0, 0.004, len(beats))
    b = np.delete(b, list(drop))
    b = np.sort(np.concatenate([b, extra]))
    return np.round(b * frames) / frames


def steady_song(bpm=124.0, n=200, offset=0.5, pickup=2, bpb=4):
    period = 60.0 / bpm
    beats = offset + np.arange(n) * period
    return beats, beats[pickup::bpb]


def test_steady_grid_with_pickup():
    """First downbeat on the 3rd beat: bar 1 is grid beat 2, and the two beats before it are a pickup."""
    beats, downbeats = steady_song(bpm=124, pickup=2)
    det = detector_like(beats, drop=(40, 41, 120), extra=(30.123,))
    # Raw downbeats over-detect: add a few on the wrong phase.
    down = np.sort(np.concatenate([downbeats, beats[[5, 51, 97]]]))
    g, diag = grid.build(det, down, seconds=beats[-1] + 1)
    assert g["steady"] is True
    assert abs(g["bpm"] - 124) < 0.02
    assert g["within25Ms"] >= 0.95
    assert g["beatsPerBar"] == 4
    assert g["bar1"] == 2
    assert abs(g["beats"][g["bar1"]] - downbeats[0]) < 0.01
    # the fitted grid is evenly spaced, covers the detected span, and restores the missed beats
    gaps = np.diff(g["beats"])
    assert np.ptp(gaps) < 1e-3
    assert len(g["beats"]) == len(beats)
    assert abs(g["beats"][0] - det[0]) < 0.025 and abs(g["beats"][-1] - det[-1]) < 0.025
    # every bar line from bar 1 on, each on a true downbeat
    assert g["barStarts"][0] == 2
    assert np.all(np.diff(g["barStarts"]) == 4)
    assert g["barStarts"][-1] + 4 >= len(g["beats"])
    starts = np.array(g["beats"])[g["barStarts"]]
    assert np.max(np.abs(starts - downbeats[: len(starts)])) < 0.01


def test_bar1_on_first_beat_without_pickup():
    beats, downbeats = steady_song(pickup=0)
    g, _ = grid.build(detector_like(beats), downbeats, seconds=200)
    assert g["bar1"] == 0 and g["barStarts"][:3] == [0, 4, 8]


def test_three_four_with_one_beat_pickup():
    beats, downbeats = steady_song(bpm=96, pickup=1, bpb=3)
    g, _ = grid.build(detector_like(beats), downbeats, seconds=200)
    assert g["beatsPerBar"] == 3 and g["bar1"] == 1
    assert np.all(np.diff(g["barStarts"]) == 3)


def test_drifting_tempo_keeps_detected_beats():
    """A tempo that ramps from 120 to 132 BPM fits no single grid: keep the beats as detected."""
    t, beats = 0.3, []
    while t < 120:
        beats.append(t)
        t += 60.0 / (120 + 12 * t / 120)
    beats = np.array(beats)
    det = detector_like(beats)
    g, _ = grid.build(det, beats[::4], seconds=121)
    assert g["steady"] is False
    assert g["within25Ms"] < 0.95
    assert g["beats"] == [round(float(x), 4) for x in det]
    assert g["bar1"] == 0 and g["beatsPerBar"] == 4


def test_live_drummer_jitter_is_still_steady_but_slow_drift_is_not():
    rng = np.random.default_rng(1)
    beats = 0.2 + np.arange(300) * 0.5
    g, _ = grid.build(beats + rng.normal(0, 0.006, 300), beats[::4], seconds=200)
    assert g["steady"] is True
    # A linear slide is only a slightly different steady tempo. A tempo that slides, as Girl U Want's
    # does from 173.1 to 172.1 BPM over three minutes, fits no single grid.
    t, slide = 0.2, []
    while t < 177:
        slide.append(t)
        t += 60 / (173.1 - 1.0 * t / 177)
    slide = np.array(slide)
    g, _ = grid.build(slide + rng.normal(0, 0.006, len(slide)), slide[::4], seconds=178)
    assert g["steady"] is False and g["driftMs"] > 60


def test_grid_line_just_before_zero_is_put_at_zero():
    beats = np.arange(100) * 0.5
    det = beats.copy()
    det[0] = 0.0
    det[1:] -= 0.004                                # the fit lands a few ms before 0
    g, _ = grid.build(det, beats[::4], seconds=60)
    assert g["beats"][0] == 0.0 and all(t >= 0 for t in g["beats"])


def test_too_few_beats_fails_and_says_why():
    with pytest.raises(ValueError, match="only 5 beats"):
        grid.build([0.5, 1, 1.5, 2, 2.5], [0.5], seconds=3)


def test_no_downbeats_assumes_four_and_warns():
    beats, _ = steady_song(pickup=0)
    g, diag = grid.build(beats, [], seconds=200)
    assert g["beatsPerBar"] == 4 and g["bar1"] == 0
    assert diag["warnings"] and "assumed 4 beats per bar" in diag["warnings"][0]


def test_tempo_relation_and_check():
    assert grid.relation(124, 124 * 1.03) == "same"
    assert grid.relation(162, 81) == "double"
    assert grid.relation(86, 172.8) == "half"
    assert grid.relation(107, 142) == "other"
    assert grid.relation(124, 124 * 1.05) == "other"
    assert tempo.check(124, 124.1, 123.9)["relation"] == "same"
    assert tempo.check(162, 162.8, 81.0)["relation"] == "double"    # A Bar Song: librosa says half
    assert tempo.check(172.8, 86.4, 86.4)["relation"] == "double"   # Girl U Want
    assert tempo.check(224.8, 138.5, 138.2)["relation"] == "other"  # Mate Um Bonito
    c = tempo.check(122.998, 123.0, 123.001)
    assert c == {"essentiaBpm": 123.0, "librosaBpm": 123.0, "relation": "same"}


def ramp_beats(start=120, end=132, seconds=120, offset=0.3):
    t, out = offset, []
    while t < seconds:
        out.append(t)
        t += 60.0 / (start + (end - start) * t / seconds)
    return np.array(out)


def test_not_steady_bar_lines_follow_the_downbeats_past_an_extra_beat():
    """The detector adds one beat in the middle of a drifting song (Twin Size Mattress, brief 02 results):
    a single phase would put every later bar line a beat early; the local phase follows the downbeats."""
    beats = ramp_beats()
    down = beats[::4]
    det = np.sort(np.append(beats, (beats[101] + beats[102]) / 2))     # an extra beat inside bar 26
    g, diag = grid.build(det, down, seconds=121)
    assert g["steady"] is False
    starts = np.array(g["beats"])[g["barStarts"]]
    assert len(g["barStarts"]) == len(down)
    np.testing.assert_allclose(starts, down, atol=1e-3)
    assert np.diff(g["barStarts"]).tolist().count(5) == 1                   # one bar of 5 detected beats
    assert [c["beat"] for c in diag["phaseChanges"]] == [105] and diag["downbeatsOnBarLines"] == 1.0
    # the brief's single phase would have lost every bar after it
    single = set(range(g["bar1"], len(det), 4))
    di = grid.nearest_index(det, down)
    assert all(i in single for i in di[:26]) and not any(i in single for i in di[26:])


def test_not_steady_ignores_short_runs_of_wrong_downbeats():
    """Spurious downbeats in pairs, or two or three in a row on the wrong beat, do not move the bars."""
    beats = ramp_beats()
    down = list(beats[::4])
    down += [beats[9], beats[13], beats[17]]                              # three wrong ones in a row
    down += [beats[i * 4 + 1] for i in range(30, 60, 2)]                  # pairs: right and wrong, alternating
    g, diag = grid.build(beats, np.sort(down), seconds=121)
    assert g["steady"] is False and diag["phaseChanges"] == []
    assert g["barStarts"] == list(range(0, len(beats), 4))


def test_steady_bars_keep_one_phase_even_if_downbeats_wander():
    """A steady grid has no missed beats, so a stretch of downbeats on another beat is detector error:
    the brief's single majority phase holds."""
    beats, downbeats = steady_song(pickup=0)
    wander = np.concatenate([downbeats[:30], beats[121:160:4], downbeats[40:]])   # 10 bars on beat 2
    g, diag = grid.build(beats, wander, seconds=200)
    assert g["steady"] and g["barStarts"] == list(range(0, len(beats), 4))
