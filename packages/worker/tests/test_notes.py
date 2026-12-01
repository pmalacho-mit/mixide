"""notes.json: per-bar pitch-class profiles over the grid's bars, for a synthetic chord progression."""
import numpy as np

from mixide_worker import notes

BPM = 120.0
PERIOD = 60 / BPM                           # 0.5 s; a 4/4 bar is 2 s


def grid_with_pickup(bars=4, pickup=1):
    beats = [round(0.25 + i * PERIOD, 4) for i in range(pickup + bars * 4)]
    return {"bpm": BPM, "steady": True, "within25Ms": 1.0, "driftMs": 0.0, "beatsPerBar": 4,
            "beats": beats, "bar1": pickup, "barStarts": list(range(pickup, len(beats), 4))}


def test_bar_bounds_start_at_bar_1_and_extrapolate_the_last_bar():
    g = grid_with_pickup()
    b = notes.bar_bounds(g, seconds=30)
    assert len(b) == 4
    assert b[0] == (0.75, 2.75) and b[1] == (2.75, 4.75)
    assert b[3] == (6.75, 8.75)             # last bar: 4 beats, though only 3 of them were detected
    assert notes.bar_bounds(g, seconds=8.0)[3] == (6.75, 8.0)   # never past the song's end


def test_per_bar_pitch_classes_for_a_chord_progression():
    g = grid_with_pickup()
    t0 = 0.75
    chords = [(0, 4, 7), (5, 9, 0), (7, 11, 2), (9, 0, 4)]    # C F G Am, one per bar
    other, bass = [], []
    for i, ch in enumerate(chords):
        for pc in ch:
            other.append([t0 + 2 * i, t0 + 2 * i + 2, 60 + pc, 0.5])
        bass.append([t0 + 2 * i, t0 + 2 * i + 1, 36 + ch[0], 1.0])        # root for half the bar
    pickup_note = [0.25, 0.75, 71, 1.0]                                  # B in the pickup: in no bar
    held = [t0 + 1, t0 + 3, 62, 1.0]                                    # D across bars 1 and 2
    doc = notes.document({"other": other + [pickup_note], "bass": bass + [held]}, g, seconds=20)

    assert doc["version"] == 1 and set(doc["parts"]) == {"other", "bass"}
    assert [b["t"] for b in doc["bars"]] == [0.75, 2.75, 4.75, 6.75]
    for bar, ch in zip(doc["bars"], chords):
        o = np.array(bar["pc"]["other"])
        expect = np.zeros(12)
        expect[list(ch)] = 2 * 0.5          # 2 s x velocity 0.5
        np.testing.assert_allclose(o, expect)
    b = [np.array(bar["pc"]["bass"]) for bar in doc["bars"]]
    assert b[0][0] == 1.0 and b[0][2] == 1.0             # C root (1 s), and half the held D
    assert b[1][5] == 1.0 and b[1][2] == 1.0             # F root, and the rest of the D
    assert b[2][2] == 0 and b[2][7] == 1.0
    assert all(bar["pc"]["other"][11] == 0 for bar in doc["bars"][:2])   # the pickup's B is in no bar
    assert doc["key"]["key"] in ("C", "Am")                # C F G Am: C major or its relative


def test_parts_are_rounded_lists_and_empty_parts_are_zero():
    g = grid_with_pickup(bars=2, pickup=0)
    doc = notes.document({"vocals": [], "other": [[0.123456, 1.987654, 64, 0.77777]]}, g, seconds=10)
    assert doc["parts"]["other"] == [[0.1235, 1.9877, 64, 0.778]]
    assert doc["bars"][0]["pc"]["vocals"] == [0.0] * 12
    no_notes = notes.document({"vocals": []}, g, seconds=10)
    assert no_notes["key"] == {"key": None, "strength": 0.0}
