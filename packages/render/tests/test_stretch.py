"""Placement, beat alignment, tempo through the map, pitch: on synthetic clicks over a tone."""
import numpy as np
import pytest
import synth
from conftest import BEAT, F0
from synth import SR

from mixide_render import RenderError

ALL = ["signalsmith", "signalsmith-py", "rubberband", "varispeed"]
PITCHED = ["signalsmith", "signalsmith-py", "rubberband"]


def expected_clicks(m, t0, t1):
    """Mix times of the song's beats (every BEAT s of song time) through the map, inside [t0, t1)."""
    mix, song = np.array(m).T
    beats = np.arange(np.ceil(song[0] / BEAT) * BEAT, song[-1], BEAT)
    t = np.interp(beats, song, mix)
    return t[(t >= t0) & (t < t1)]


def match(found, want, tol):
    """Each wanted time has a found click within tol seconds; returns the errors in ms."""
    assert len(found) > 0, "no clicks found"
    errs = np.array([found[np.argmin(np.abs(found - w))] - w for w in want])
    assert np.all(np.abs(errs) < tol), f"click errors (ms): {np.round(errs * 1000, 2)}"
    return errs * 1000


def test_placement_without_stretch(render, songs):
    # Starts at mix 2.0 s, from song 4.0 s (a beat), 8 s long: no tempo or pitch change, so samples are copied.
    c = synth.clip(songs["clicktone"], 2.0, 4.0, 8.0)
    y, stats = render(synth.timeline(c, 12.0), stats=True)
    assert stats.copies == 1 and stats.misses == 0
    assert np.max(np.abs(y[:, :int(2.0 * SR)])) == 0.0, "sound before the clip starts"
    assert np.max(np.abs(y[:, int(10.0 * SR):])) == 0.0, "sound after the clip ends"
    match(synth.click_times(y), expected_clicks(c["map"], 2.0, 9.9), 0.001)


@pytest.mark.parametrize("stretcher", ALL)
def test_tempo_change_follows_map(render, songs, stretcher):
    # 120 -> 127.2 BPM: the song plays 1.06x faster; clicks every 0.5 / 1.06 s, on the map's beats.
    c = synth.clip(songs["clicktone"], 1.0, 4.0, 10.0, rate=1.06)
    y = render(synth.timeline(c, 12.0), stretcher=stretcher)
    found = synth.click_times(y)
    errs = match(found, expected_clicks(c["map"], 1.05, 10.9), 0.003)
    spacing = np.median(np.diff(found))
    assert abs(spacing / (BEAT / 1.06) - 1) < 0.002, f"click spacing {spacing:.5f} s"
    print(f"{stretcher}: click errors {errs.min():+.2f} .. {errs.max():+.2f} ms")


@pytest.mark.parametrize("stretcher", ALL)
def test_tempo_glide_follows_map(render, songs, stretcher):
    # The tempo ramps per beat from as recorded to +8 % over 16 beats, then holds: a point per beat, like the resolver's.
    m = synth.glide_map(1.0, 2.0, 16, BEAT, 1.0, 1.08)
    t_end = m[-1][0]
    for k in range(1, 13):
        m.append([t_end + k * BEAT / 1.08, m[-1][1] + BEAT])
    c = synth.clip(songs["clicktone"], 0, 0, 0, map=m)
    y = render(synth.timeline(c, m[-1][0] + 0.5), stretcher=stretcher)
    errs = match(synth.click_times(y), expected_clicks(m, 1.05, m[-1][0] - 0.1), 0.003)
    print(f"{stretcher}: glide click errors {errs.min():+.2f} .. {errs.max():+.2f} ms")


@pytest.mark.parametrize("stretcher", PITCHED)
@pytest.mark.parametrize("semis", [3, -5])
def test_pitch_shift_in_cents(render, songs, stretcher, semis):
    c = synth.clip(songs["pure"], 0.0, 2.0, 12.0, ctl=synth.controls(pitch=synth.curve(0, (0, semis))))
    y = render(synth.timeline(c), stretcher=stretcher)
    f = synth.peak_hz(synth.seg(y, 2, 10), 100, 500)
    want = F0 * 2 ** (semis / 12)
    err = synth.cents(f, want)
    print(f"{stretcher} {semis:+d} st: {f:.2f} Hz, {err:+.1f} cents")
    assert abs(err) < 8, f"{f:.2f} Hz is {err:+.1f} cents from {want:.2f}"


@pytest.mark.parametrize("stretcher", PITCHED)
def test_pitch_shift_keeps_tempo(render, songs, stretcher):
    c = synth.clip(songs["clicktone"], 0.5, 2.0, 8.0, ctl=synth.controls(pitch=synth.curve(0, (0, 4))))
    y = render(synth.timeline(c, 9.0), stretcher=stretcher)
    match(synth.click_times(y), expected_clicks(c["map"], 0.55, 8.4), 0.003)


def test_varispeed_pitch_follows_speed(render, songs):
    c = synth.clip(songs["pure"], 0.0, 2.0, 10.0, rate=1.06)
    y = render(synth.timeline(c), stretcher="varispeed")
    f = synth.peak_hz(synth.seg(y, 1, 9), 100, 500)
    assert abs(synth.cents(f, F0 * 1.06)) < 1, f


def test_pitch_jump_and_ramp(render, songs):
    # jump: 0 until 5 s, then +2; ramp: linear 0 -> +4 from 10 s to 18 s (per second).
    p = synth.curve(0, (5.0, 2.0), (10.0, 0.0), (18.0, 4.0, "linear"))
    c = synth.clip(songs["pure"], 0.0, 2.0, 20.0, ctl=synth.controls(pitch=p))
    y = render(synth.timeline(c))
    before = synth.peak_hz(synth.seg(y, 1.0, 4.5), 100, 500)
    after = synth.peak_hz(synth.seg(y, 5.5, 9.5), 100, 500)
    mid = synth.peak_hz(synth.seg(y, 13.75, 14.25), 100, 500)
    assert abs(synth.cents(before, F0)) < 8
    assert abs(synth.cents(after, F0 * 2 ** (2 / 12))) < 8
    assert abs(synth.cents(mid, F0 * 2 ** (2 / 12))) < 25, f"ramp midpoint {mid:.2f} Hz"


def test_rubberband_refuses_varying_pitch(render, songs):
    p = synth.curve(0, (2.0, 2.0))
    c = synth.clip(songs["pure"], 0.0, 0.0, 4.0, ctl=synth.controls(pitch=p))
    with pytest.raises(RenderError, match="realtime mode"):
        render(synth.timeline(c), stretcher="rubberband", use_cache=False)


def test_varispeed_refuses_pitch(render, songs):
    c = synth.clip(songs["pure"], 0.0, 0.0, 4.0, rate=1.02, ctl=synth.controls(pitch=synth.curve(0, (0, 1))))
    with pytest.raises(RenderError, match="varispeed cannot shift pitch"):
        render(synth.timeline(c), stretcher="varispeed", use_cache=False)


def test_stems_keep_and_without(render, songs):
    s = songs["stemmed"]
    drums = render(synth.timeline(synth.clip(s, 0, 0, 6, stem={"keep": "drums"})))
    rest = render(synth.timeline(synth.clip(s, 0, 0, 6, stem={"without": ["drums"]})))
    full = render(synth.timeline(synth.clip(s, 0, 0, 6)))
    assert len(synth.click_times(drums)) >= 11
    assert synth.tone_db(synth.seg(drums, 1, 5), 110) < -70 and synth.tone_db(synth.seg(drums, 1, 5), 880) < -70
    assert synth.tone_db(synth.seg(rest, 1, 5), 110) > -21 and synth.tone_db(synth.seg(rest, 1, 5), 880) > -21
    assert synth.hf_db(synth.seg(rest, 1, 5)) < synth.hf_db(synth.seg(full, 1, 5)) - 60  # no clicks without drums
    # the stems sum back to the song
    assert np.max(np.abs(drums + rest - full)) < 3e-4


def test_missing_stems_fail_with_command(render, songs):
    c = synth.clip(songs["nostems"], 0, 0, 4, stem={"keep": "vocals"})
    with pytest.raises(RenderError) as e:
        render(synth.timeline(c))
    msg = str(e.value)
    assert "songs/nostems.wav" in msg and "stems" in msg and "mixide_worker" in msg
