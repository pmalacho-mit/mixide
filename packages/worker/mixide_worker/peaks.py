"""Three-band waveform peaks at several resolutions, for drawing.

Format (brief 02): peaks/<n>.bin holds one Uint8 triple [low, mid, high] per bin of n samples;
each value is the bin's peak |amplitude| in that band, scaled 0..255 against the song's loudest bin
of any band. Bands: below 200 Hz, 200 Hz to 2 kHz, above 2 kHz, split from the mono mix with
4th-order Linkwitz-Riley crossovers (two cascaded 2nd-order Butterworths). The last bin may be short."""
import numpy as np
from scipy.signal import butter, sosfilt

from .paths import PEAK_SIZES, atomic_write_bytes

LOW_HZ = 200.0
HIGH_HZ = 2000.0


def _lr4(kind, hz, sr):
    sos = butter(2, hz, btype=kind, fs=sr, output="sos")
    return np.vstack([sos, sos])


def bands(mono, sr):
    """(low, mid, high) float32 signals."""
    x = np.asarray(mono, dtype=np.float32)
    low = sosfilt(_lr4("lowpass", LOW_HZ, sr), x)
    high = sosfilt(_lr4("highpass", HIGH_HZ, sr), x)
    mid = sosfilt(np.vstack([_lr4("highpass", LOW_HZ, sr), _lr4("lowpass", HIGH_HZ, sr)]), x)
    return low.astype(np.float32), mid.astype(np.float32), high.astype(np.float32)


def _bin_max(a, n):
    """Peak |a| per bin of n samples, the last bin possibly short."""
    bins = -(-len(a) // n)
    pad = np.zeros(bins * n, dtype=np.float32)
    pad[: len(a)] = np.abs(a)
    return pad.reshape(bins, n).max(axis=1)


def compute(mono, sr, sizes=PEAK_SIZES):
    """{n: uint8 array of shape (ceil(len/n), 3)}."""
    sizes = sorted(sizes)
    base = sizes[0]
    if any(s % base for s in sizes):
        raise ValueError(f"peak sizes must be multiples of the smallest: {sizes}")
    fine = np.stack([_bin_max(b, base) for b in bands(mono, sr)], axis=1)  # (bins, 3)
    top = float(fine.max())
    out = {}
    for n in sizes:
        k = n // base
        bins = -(-len(mono) // n)
        pad = np.zeros((bins * k, 3), dtype=np.float32)
        pad[: len(fine)] = fine
        m = pad.reshape(bins, k, 3).max(axis=1)
        scaled = np.zeros_like(m) if top <= 0 else np.round(m / top * 255)
        out[n] = np.clip(scaled, 0, 255).astype(np.uint8)
    return out


def write(directory, peaks) -> None:
    for n, a in peaks.items():
        atomic_write_bytes(directory / f"{n}.bin", np.ascontiguousarray(a, dtype=np.uint8).tobytes())
