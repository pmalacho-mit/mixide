"""Integrated loudness against BS.1770's reference: a 1 kHz sine on two channels reads its level in dBFS."""
import numpy as np
import pytest

import synth
from mixide_worker import loudness
from mixide_worker.paths import WorkerError


@pytest.mark.parametrize("dbfs", [-20.0, -10.0])
def test_sine_reads_its_level(dbfs):
    x = synth.tone(1000, 10, amp=10 ** (dbfs / 20))
    m = loudness.measure(x, 44100)
    assert abs(m["integratedLufs"] - dbfs) < 0.5
    assert abs(m["gainDb"] - (-14 - m["integratedLufs"])) < 0.011


def test_silence_fails():
    with pytest.raises(WorkerError, match="silent"):
        loudness.measure(np.zeros((44100 * 5, 2), np.float32), 44100)
