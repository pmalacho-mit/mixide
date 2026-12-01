"""Four stems with HT-Demucs (htdemucs, demucs 4.0.1), read from and written as 16-bit WAV.

As in spikes/stems/separate.py: CPU, all cores, shifts=1, overlap=0.25, audio through soundfile
(torchaudio's version does not match torch's here), and the song normalised by its own mean and
standard deviation before separation, as demucs's own command line does.

One difference: brief 01 measured memory growing with song length (2.4 GB at 4 minutes, 3.3 GB at
7:42 on an 8 GB machine with no swap), because the whole song and all four stems are held at once.
Here the song is separated in pieces of at most PIECE_S seconds, each with OVERLAP_S seconds of
context on both sides, cross-faded linearly over the shared 2 x OVERLAP_S, and written out as it
goes, so memory stays that of a two-minute song whatever the length."""
import os
import random
import resource
import time

import numpy as np
import soundfile as sf

from .paths import STEM_NAMES, WorkerError

PIECE_S = 120.0
OVERLAP_S = 5.0
# Separation is checked, not trusted: the four stems must add back up to the song. Brief 01 measured
# -30 to -33 dB on real songs and -19 to -20 dB on synthetic ones; a broken separation or a bad
# cross-fade between pieces is far worse than this.
MAX_SUM_DB = -15.0
_model = None


def model():
    global _model
    if _model is None:
        import torch
        from demucs.pretrained import get_model
        torch.set_num_threads(os.cpu_count() or 1)
        m = get_model("htdemucs")
        m.eval()
        if list(m.sources) != ["drums", "bass", "other", "vocals"]:
            raise WorkerError(f"htdemucs has unexpected sources {m.sources}")
        _model = m
    return _model


def _separate(m, piece, mean, std, shifts, seed):
    import torch
    from demucs.apply import apply_model
    wav = torch.from_numpy(np.ascontiguousarray(piece.T))
    random.seed(seed)        # shifts=1 moves the audio by a random 0 to 0.5 s; seeded, stems are reproducible
    with torch.no_grad():
        out = apply_model(m, ((wav - mean) / std)[None], device="cpu", shifts=shifts, split=True,
                          overlap=0.25, progress=False, num_workers=0)[0]
    return (out * std + mean).numpy()        # (4 stems, 2, n)


def separate(wav_path, out_dir, piece_s=PIECE_S, overlap_s=OVERLAP_S, on_piece=None, max_sum_db=MAX_SUM_DB,
             shifts=1) -> dict:
    """Write out_dir/<stem>.wav for drums, bass, other, vocals. Returns measurements, including how far
    the four stems summed are from the song (dB, relative to the song's energy)."""
    m = model()
    x, sr = sf.read(str(wav_path), dtype="float32", always_2d=True)
    if sr != m.samplerate:
        raise WorkerError(f"{wav_path} is {sr} Hz; htdemucs needs {m.samplerate}")
    if x.shape[1] != 2:
        raise WorkerError(f"{wav_path} has {x.shape[1]} channels; expected 2")
    n = len(x)
    ref = x.mean(axis=1)
    mean, std = float(ref.mean()), float(ref.std())
    if std == 0:
        raise WorkerError("the song is silent: nothing to separate")

    pieces = max(1, int(np.ceil(n / (piece_s * sr))))
    hop = int(np.ceil(n / pieces))
    ov = min(int(overlap_s * sr), hop // 4)   # the cross-fade (2 x ov) must fit inside a piece
    bounds = [min(n, k * hop) for k in range(pieces + 1)]

    os.makedirs(out_dir, exist_ok=True)
    tmp = {s: os.path.join(out_dir, f".{s}.part.wav") for s in STEM_NAMES}
    writers = {s: sf.SoundFile(tmp[s], "w", sr, 2, "PCM_16") for s in STEM_NAMES}
    err = sig = 0.0
    clipped = 0
    t0 = time.time()
    try:
        def put(block, at):
            nonlocal err, sig, clipped
            seg = x[at: at + block.shape[-1]]
            err += float(((block.sum(axis=0).T - seg) ** 2).sum())
            sig += float((seg ** 2).sum())
            for i, s in enumerate(STEM_NAMES):
                a = block[i].T
                clipped += int(np.count_nonzero(np.abs(a) > 1))
                writers[s].write(np.clip(a, -1, 1))

        tail = None
        for k in range(pieces):
            s, e = max(0, bounds[k] - ov), min(n, bounds[k + 1] + ov)
            out = _separate(m, x[s:e], mean, std, shifts, seed=k)
            cur = 0
            if tail is not None:
                L = tail.shape[-1]
                fade = np.linspace(0, 1, L, dtype=np.float32)
                put(tail * (1 - fade) + out[..., :L] * fade, s)
                cur = L
            if k < pieces - 1:
                keep = bounds[k + 1] - ov - s
                put(out[..., cur:keep], s + cur)
                tail = out[..., keep:].copy()
            else:
                put(out[..., cur:], s + cur)
            if on_piece:
                on_piece(k + 1, pieces)
        for w in writers.values():
            w.close()
        for s in STEM_NAMES:
            frames = sf.info(tmp[s]).frames
            if frames != n:
                raise WorkerError(f"stem {s} has {frames} frames; the song has {n}")
        sum_db = 10 * np.log10(err / sig) if err > 0 else float("-inf")
        if sum_db > max_sum_db:
            raise WorkerError(f"the stems do not add up to the song (difference {sum_db:.1f} dB, "
                              f"expected below {max_sum_db:.0f} dB); nothing was kept")
        for s in STEM_NAMES:
            os.replace(tmp[s], os.path.join(out_dir, f"{s}.wav"))
    finally:
        for w in writers.values():
            if not w.closed:
                w.close()
        for p in tmp.values():
            if os.path.exists(p):
                os.unlink(p)
    took = time.time() - t0
    return {
        "separateSeconds": round(took, 2),
        "speedX": round(n / sr / took, 2),
        "pieces": pieces,
        "sumMinusSongDb": round(float(sum_db), 1),
        "clippedSamples": clipped,
        "peakRssMB": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024),
    }
