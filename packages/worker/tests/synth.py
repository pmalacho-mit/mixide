"""Synthetic test songs with known tempo, bars, pickup and key. Nothing here reads songs/.

From spikes/analysis/synth.py. Beat This! needs the snare backbeat: with off-beat hats and no
snare it locked onto the hats (brief 01)."""
import numpy as np

SR = 44100
NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def song(bpm=124.0, seconds=60.0, beats_per_bar=4, key="A", minor=True, offset=0.5, tempo_to=None,
         sr=SR, hats=True, snare=True, pickup=0):
    """Kick on every beat, hat on off-beats, snare on 2 and 4, a louder kick plus a chord stab on each
    downbeat, over a sustained triad in `key`. The first `pickup` beats come before the first
    downbeat. If tempo_to is given, the tempo ramps linearly from bpm to tempo_to over the song.
    Returns (stereo float32 [n, 2], beat_times, downbeat_times)."""
    n = int(seconds * sr)
    t = np.arange(n) / sr
    beats = []
    tb = offset
    while tb < seconds - 0.2:
        beats.append(tb)
        cur = bpm if tempo_to is None else bpm + (tempo_to - bpm) * (tb / seconds)
        tb += 60.0 / cur
    beats = np.array(beats)
    downbeats = beats[pickup::beats_per_bar]
    y = np.zeros(n)
    root = NOTES.index(key)
    f_root = 110.0 * 2 ** ((root - 9) / 12)  # A2 = 110 Hz
    third = 3 if minor else 4
    for semis in (0, third, 7, 12):
        y += 0.05 * np.sin(2 * np.pi * f_root * 2 ** (semis / 12) * t)
    kick_len = int(0.12 * sr)
    k = np.arange(kick_len) / sr
    kick = np.sin(2 * np.pi * (50 + 80 * np.exp(-k * 40)) * k) * np.exp(-k * 25)
    hat_len = int(0.03 * sr)
    rng = np.random.default_rng(0)
    hat = rng.standard_normal(hat_len) * np.exp(-np.arange(hat_len) / (0.005 * sr)) * 0.08
    sn_len = int(0.15 * sr)
    sn_t = np.arange(sn_len) / sr
    sn = (rng.standard_normal(sn_len) * 0.35 + np.sin(2 * np.pi * 190 * sn_t) * 0.3) * np.exp(-sn_t * 22)
    for i, tb in enumerate(beats):
        s = int(tb * sr)
        pos = (i - pickup) % beats_per_bar        # 0 on the downbeat
        down = pos == 0
        e = min(n, s + kick_len)
        y[s:e] += kick[: e - s] * (0.9 if down else 0.6)
        if down:  # a chord stab marks the bar
            stab_len = min(int(0.25 * sr), n - s)
            st = np.arange(stab_len) / sr
            for semis in (12, 12 + third, 19):
                y[s:s + stab_len] += 0.08 * np.sin(2 * np.pi * f_root * 2 ** (semis / 12) * st) * np.exp(-st * 8)
        if snare and pos % 2 == 1:  # backbeat on 2 and 4
            e = min(n, s + sn_len)
            y[s:e] += sn[: e - s]
        if hats and i + 1 < len(beats):
            h = int((tb + beats[i + 1]) / 2 * sr)
            e = min(n, h + hat_len)
            y[h:e] += hat[: e - h]
    y = (y / np.max(np.abs(y)) * 0.8).astype(np.float32)
    return np.stack([y, y], axis=1), beats, downbeats


def tone(hz, seconds=2.0, amp=0.5, sr=SR):
    t = np.arange(int(seconds * sr)) / sr
    y = (amp * np.sin(2 * np.pi * hz * t)).astype(np.float32)
    return np.stack([y, y], axis=1)


def chords(progression, bpm=120.0, beats_per_bar=4, bars_each=1, sr=SR, offset=0.0):
    """Sustained chords, one per `bars_each` bars, as additive tones with a few harmonics, plus a
    bass note on the root an octave below. progression: lists of MIDI pitches.
    Returns (stereo float32, chord start times)."""
    bar = 60.0 / bpm * beats_per_bar * bars_each
    n = int((offset + bar * len(progression) + 0.5) * sr)
    y = np.zeros(n)
    starts = []
    for i, chord in enumerate(progression):
        t0 = offset + i * bar
        starts.append(t0)
        s, e = int(t0 * sr), int((t0 + bar * 0.95) * sr)
        tt = np.arange(e - s) / sr
        env = np.minimum(1, tt / 0.01) * np.exp(-tt * 0.6)
        for p in list(chord) + [min(chord) - 12]:
            f = 440.0 * 2 ** ((p - 69) / 12)
            for h, a in ((1, 1.0), (2, 0.3), (3, 0.12)):
                y[s:e] += 0.08 * a * np.sin(2 * np.pi * f * h * tt) * env
    y = (y / np.max(np.abs(y)) * 0.7).astype(np.float32)
    return np.stack([y, y], axis=1), starts
