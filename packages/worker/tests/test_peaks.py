"""Three-band peaks: file sizes and band separation, on generated tones."""
import numpy as np

import synth
from mixide_worker import peaks
from mixide_worker.paths import PEAK_SIZES

SR = 44100


def middle(a):
    return a[len(a) // 4: 3 * len(a) // 4]


def test_file_sizes(tmp_path):
    frames = 100_003                        # not a multiple of any bin size: the last bin is short
    x = synth.tone(440, frames / SR)[:frames, 0]
    p = peaks.compute(x, SR)
    peaks.write(tmp_path, p)
    for n in PEAK_SIZES:
        bins = -(-frames // n)
        assert p[n].shape == (bins, 3) and p[n].dtype == np.uint8
        assert (tmp_path / f"{n}.bin").stat().st_size == 3 * bins


def test_low_tone_lands_in_low_band():
    p = peaks.compute(synth.tone(60, 3)[:, 0], SR)[1024]
    low, mid, high = middle(p).T.astype(int)
    assert low.min() >= 240                 # scaled against the loudest bin
    assert mid.max() < 0.25 * low.min() and high.max() < 5


def test_high_tone_lands_in_high_band():
    p = peaks.compute(synth.tone(5000, 3)[:, 0], SR)[1024]
    low, mid, high = middle(p).T.astype(int)
    assert high.min() >= 240
    assert low.max() < 5 and mid.max() < 0.25 * high.min()


def test_mid_tone_lands_in_mid_band():
    p = peaks.compute(synth.tone(632, 3)[:, 0], SR)[1024]   # geometric centre of 200 Hz to 2 kHz
    low, mid, high = middle(p).T.astype(int)
    assert mid.min() >= 200
    assert low.max() < 0.3 * mid.min() and high.max() < 0.3 * mid.min()


def test_coarser_sizes_are_the_max_of_finer_bins_and_scale_to_255():
    rng = np.random.default_rng(0)
    x = (rng.standard_normal(SR * 2) * np.linspace(0, 1, SR * 2)).astype(np.float32)
    p = peaks.compute(x, SR)
    assert p[256].max() == 255
    fine = p[256][: (len(p[256]) // 64) * 64].reshape(-1, 64, 3).max(axis=1)
    np.testing.assert_allclose(p[16384][: len(fine)].astype(int), fine.astype(int), atol=1)


def test_silence_is_zero():
    p = peaks.compute(np.zeros(SR, np.float32), SR)
    assert all(a.max() == 0 for a in p.values())
