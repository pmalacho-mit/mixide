"""Note transcription with Spotify's basic-pitch (polyphonic, ICASSP 2022 model).

basic-pitch 0.4.0 does not install with its dependencies on arm64 Linux with Python 3.12: it
requires tensorflow<2.15.1, which has no Python 3.12 build. It is installed with --no-deps and its
bundled ONNX model runs on onnxruntime (see README.md). Its own predict() prints to stdout, so the
two halves it is made of are called directly with its default settings."""
import contextlib
import io
import logging
import os
import warnings
from pathlib import Path

import numpy as np

from .paths import WorkerError

# General MIDI programs, so the files open sensibly in a DAW.
PROGRAMS = {"bass": 33, "other": 0, "vocals": 54, "mix": 0}
ONSET_THRESHOLD = 0.5
FRAME_THRESHOLD = 0.3
MIN_NOTE_MS = 127.70
_model = None


@contextlib.contextmanager
def _quiet():
    """basic-pitch logs a warning on import for each back end that is missing (TensorFlow, CoreML, TFLite)."""
    level = logging.getLogger().level
    logging.getLogger().setLevel(logging.ERROR)
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            yield
    finally:
        logging.getLogger().setLevel(level)


def model_path() -> Path:
    with _quiet():
        import basic_pitch
    p = Path(basic_pitch.__file__).parent / "saved_models" / "icassp_2022" / "nmp.onnx"
    if not p.exists():
        raise WorkerError(f"basic-pitch's ONNX model is missing at {p}")
    return p


def model():
    global _model
    if _model is None:
        with _quiet():
            import onnxruntime  # noqa: F401  (basic-pitch only uses ONNX when this imports)
            from basic_pitch.inference import Model
            _model = Model(model_path())
    return _model


def transcribe(audio_path, part: str, bpm: float = 120.0):
    """(notes, PrettyMIDI) for one audio file. notes: [[start s, end s, midi pitch, velocity 0..1]], by start."""
    m = model()
    with _quiet():
        from basic_pitch import note_creation
        from basic_pitch.constants import AUDIO_SAMPLE_RATE, FFT_HOP
        from basic_pitch.inference import run_inference
        output = run_inference(str(audio_path), m)
        midi, events = note_creation.model_output_to_notes(
            output, onset_thresh=ONSET_THRESHOLD, frame_thresh=FRAME_THRESHOLD,
            min_note_len=int(np.round(MIN_NOTE_MS / 1000 * (AUDIO_SAMPLE_RATE / FFT_HOP))),
            multiple_pitch_bends=False, melodia_trick=True, midi_tempo=float(bpm))
    notes = sorted([float(s), float(e), int(p), float(min(1.0, max(0.0, a)))] for s, e, p, a, *_ in events)
    for inst in midi.instruments:
        inst.name = part
        inst.program = PROGRAMS.get(part, 0)
    return notes, midi


def midi_bytes(midi) -> bytes:
    buf = io.BytesIO()
    midi.write(buf)
    return buf.getvalue()


def available() -> str:
    """A one-line description of the transcription back end, or raises WorkerError."""
    try:
        import onnxruntime
        p = model_path()
    except ImportError as e:
        raise WorkerError(f"basic-pitch or onnxruntime is not installed: {e}")
    return f"basic-pitch ONNX ({os.path.basename(p)}) on onnxruntime {onnxruntime.__version__}"
