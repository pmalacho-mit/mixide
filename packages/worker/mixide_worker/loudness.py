"""Integrated loudness (ITU-R BS.1770-4, via pyloudnorm) and the gain that brings a song to -14 LUFS."""
import math

import numpy as np

from .paths import WorkerError

TARGET_LUFS = -14.0


def measure(stereo, sr) -> dict:
    import pyloudnorm
    lufs = float(pyloudnorm.Meter(sr).integrated_loudness(np.asarray(stereo, dtype=np.float64)))
    if not math.isfinite(lufs):
        raise WorkerError("integrated loudness is not finite: the audio is silent")
    return {"integratedLufs": round(lufs, 2), "gainDb": round(TARGET_LUFS - lufs, 2)}
