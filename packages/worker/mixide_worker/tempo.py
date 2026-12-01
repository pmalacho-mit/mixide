"""Beats and downbeats with Beat This!, and two independent tempo opinions to check it against.

Beat This! (final0 checkpoint, CPU, "minimal" post-processing, no DBN) is loaded once per process.
It failed on one of the author's 11 songs in brief 01 while Essentia and librosa agreed, so its
tempo is always cross-checked: Essentia RhythmExtractor2013 (multifeature) and librosa beat_track."""
import os

import numpy as np

from . import grid

_beat_this = None


def beat_this():
    global _beat_this
    if _beat_this is None:
        import torch
        from beat_this.inference import Audio2Beats
        torch.set_num_threads(os.cpu_count() or 1)
        _beat_this = Audio2Beats(checkpoint_path="final0", device="cpu", dbn=False)
    return _beat_this


def detect(stereo, sr):
    """(beats, downbeats) in seconds, as detected."""
    beats, downbeats = beat_this()(np.asarray(stereo, dtype=np.float32), sr)
    return np.asarray(beats, dtype=float), np.asarray(downbeats, dtype=float)


def essentia_bpm(mono, sr) -> float:
    import essentia.standard as es
    x = np.asarray(mono, dtype=np.float32)
    if sr != 44100:
        x = es.Resample(inputSampleRate=sr, outputSampleRate=44100)(x)
    return float(es.RhythmExtractor2013(method="multifeature")(x)[0])


def librosa_bpm(mono, sr) -> float:
    """librosa's beats fitted to one steady grid (as for Beat This!), or its tempo estimate when
    there are too few beats to fit."""
    import librosa
    y = librosa.resample(np.asarray(mono, dtype=np.float32), orig_sr=sr, target_sr=22050)
    tempo, beats = librosa.beat.beat_track(y=y, sr=22050, units="time")
    fit = grid.steady_fit(beats)
    return float(fit["bpm"]) if fit else float(np.atleast_1d(tempo)[0])


def check(bpm, essentia, librosa_) -> dict:
    """The `tempoCheck` object: relation is "same" when both other estimators agree with Beat This!
    within 4 %; otherwise the relation of Beat This! to the first that disagrees, Essentia first
    ("double" means Beat This! counts twice as many beats)."""
    rel_e, rel_l = grid.relation(bpm, essentia), grid.relation(bpm, librosa_)
    relation = "same" if rel_e == rel_l == "same" else (rel_e if rel_e != "same" else rel_l)
    return {"essentiaBpm": round(essentia, 2), "librosaBpm": round(librosa_, 2), "relation": relation}
