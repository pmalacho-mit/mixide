"""Key notation, Camelot codes, and keys from notes."""
import numpy as np
import pytest

from mixide_worker import keys, notes


def test_norm_writes_flats_as_sharps():
    assert keys.norm("Eb") == "D#"
    assert keys.norm("Ebm") == "D#m"
    assert keys.norm("Bb" + "m") == "A#m"
    assert keys.norm("A#m") == "A#m"
    assert keys.norm("C") == "C"
    with pytest.raises(ValueError):
        keys.norm("H")


@pytest.mark.parametrize("key,code", [("C", "8B"), ("Am", "8A"), ("F", "7B"), ("Fm", "4A"), ("F#m", "11A"),
                                      ("A", "11B"), ("D#m", "2A"), ("B", "1B"), ("G#m", "1A"), ("E", "12B")])
def test_camelot(key, code):
    assert keys.camelot(key) == code


def test_relation():
    assert keys.relation("Am", "C") == "relative"
    assert keys.relation("F", "Fm") == "parallel"
    assert keys.relation("C", "G") == "fifth"
    assert keys.relation("G", "G#m") == "other"


def test_summary_chooses_edma_and_agrees_only_when_all_agree():
    k = keys.summarise([{"detector": "essentia-edma", "key": "F", "strength": 0.94},
                        {"detector": "libkeyfinder", "key": "Fm"}])
    assert (k["key"], k["camelot"], k["confidence"], k["agree"]) == ("F", "7B", 0.94, False)
    k = keys.summarise([{"detector": "essentia-edma", "key": "Am", "strength": 0.9},
                        {"detector": "libkeyfinder", "key": "Am"}, {"detector": "midi", "key": "Am", "strength": 0.8}])
    assert k["agree"] is True and len(k["candidates"]) == 3


SCALE_C = [0, 2, 4, 5, 7, 9, 11]


def test_profile_key_from_scale_weights():
    w = np.zeros(12)
    w[SCALE_C] = 1
    w[[0, 4, 7]] += 2                      # tonic triad weighted
    assert keys.from_pitch_classes(w)[0] == "C"
    w = np.zeros(12)
    w[[9, 11, 0, 2, 4, 5, 8]] = 1          # A harmonic minor
    w[[9, 0, 4]] += 2
    assert keys.from_pitch_classes(w)[0] == "Am"
    assert keys.from_pitch_classes(w, "temperley")[0] == "Am"
    assert keys.from_pitch_classes(np.zeros(12)) == (None, 0.0)


def chord_notes(progression, bar=2.0, vel=0.7, octave=60):
    """One sustained chord per bar: [[start, end, pitch, velocity]]."""
    out = []
    for i, chord in enumerate(progression):
        for pc in chord:
            out.append([i * bar, (i + 1) * bar, octave + pc, vel])
    return out


@pytest.mark.parametrize("progression,bass,expected", [
    ([[0, 4, 7], [5, 9, 0], [7, 11, 2], [0, 4, 7]], [0, 5, 7, 0], "C"),            # C F G C
    ([[9, 0, 4], [2, 5, 9], [4, 8, 11], [9, 0, 4]], [9, 2, 4, 9], "Am"),           # Am Dm E Am
    ([[6, 9, 1], [11, 2, 6], [1, 5, 8], [6, 9, 1]], [6, 11, 1, 6], "F#m"),         # F#m Bm C# F#m
    ([[3, 7, 10], [8, 0, 3], [10, 2, 5], [3, 7, 10]], [3, 8, 10, 3], "D#"),        # Eb Ab Bb Eb, as sharps
])
def test_key_from_synthetic_notes(progression, bass, expected):
    parts = {"other": chord_notes(progression), "bass": chord_notes([[b] for b in bass], octave=36),
             "vocals": [],
             # Neither drums nor the full mix count towards the key: give them a misleading pitch.
             "drums": [[0, 8, 61, 1.0]] * 20, "mix": [[0, 8, 61, 1.0]] * 20}
    k = notes.key_from_notes(parts)
    assert k["key"] == expected and k["strength"] > 0.6
