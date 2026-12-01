"""Curves (resolved.ts Curve contract) and the gain control."""
import numpy as np
import pytest
import synth
from synth import SR

from mixide_render.curves import Curve, TimeMap, db_to_amp


def ev(curve, t, start=0.0, beat=None):
    return Curve(curve, "test").values_at(np.asarray(t, dtype=np.float64), start, beat)


def test_neutral_before_first_point_and_hold_after():
    c = synth.curve(0.0, (2.0, -6.0), (4.0, -12.0, "linear"))
    v = ev(c, [0.0, 1.99, 2.0, 3.0, 4.0, 9.0])
    assert v.tolist() == pytest.approx([0.0, 0.0, -6.0, -9.0, -12.0, -12.0])


def test_first_ramp_starts_from_neutral_at_item_start():
    c = synth.curve(0.0, (4.0, -60.0, "linear"))
    assert ev(c, [2.0, 3.0], start=2.0).tolist() == pytest.approx([0.0, -30.0])


def test_shapes():
    t = [1.25]
    assert ev(synth.curve(0, (0, 10), (2, 20, "smooth")), t)[0] == pytest.approx(10 + 10 * (0.625 ** 2 * (3 - 2 * 0.625)))
    assert ev(synth.curve(0, (0, 100), (2, 10000, "exp")), [1.0])[0] == pytest.approx(1000.0)
    assert ev(synth.curve(0, (0, 100), (2, 10000, "jump")), [1.0, 2.0]).tolist() == [100.0, 10000.0]
    # exp between values that are not both positive (dB to -60): a straight line in dB
    assert ev(synth.curve(0, (2, -60, "exp")), [1.0])[0] == pytest.approx(-30.0)


def test_later_point_at_the_same_time_wins():
    c = synth.curve(0.0, (1.0, -3.0), (1.0, -9.0))
    assert ev(c, [1.5])[0] == -9.0


def test_per_beat_ramp_is_even_through_the_map():
    # mix 0..4 s covers song 0..6 s, but unevenly: the first 2 mix seconds play 2 song seconds, the next 2 play 4.
    tm = TimeMap([[0, 0], [2, 2], [4, 6]])
    c = synth.curve(0.0, (4.0, -24.0, "linear", "beat"))
    # halfway in beats (song time 3 s) is mix time 2.5 s
    assert ev(c, [2.5], beat=tm)[0] == pytest.approx(-12.0)
    c2 = synth.curve(0.0, (4.0, -24.0, "linear", "second"))
    assert ev(c2, [2.0], beat=tm)[0] == pytest.approx(-12.0)


def test_db_to_amp_silent_at_minus_60():
    assert db_to_amp([-60.0, -80.0])[0] == 0.0 and db_to_amp([-6.0])[0] == pytest.approx(10 ** (-6 / 20))


def test_gain_constant_level(render, songs):
    s = songs["pure"]
    dry = render(synth.timeline(synth.clip(s, 0, 0, 6)))
    wet = render(synth.timeline(synth.clip(s, 0, 0, 6, ctl=synth.controls(gain=synth.curve(0, (0, -6))))))
    d = synth.rms_db(synth.seg(wet, 1, 5)) - synth.rms_db(synth.seg(dry, 1, 5))
    assert d == pytest.approx(-6.0, abs=0.02)


def test_gain_fade_linear_in_db(render, songs):
    s = songs["pure"]
    g = synth.curve(0, (3.0, 0.0), (7.0, -60.0, "linear"))
    dry = render(synth.timeline(synth.clip(s, 0, 0, 9)))
    y = render(synth.timeline(synth.clip(s, 0, 0, 9, ctl=synth.controls(gain=g))))
    for t, want in [(2.0, 0.0), (4.0, -15.0), (5.0, -30.0), (6.0, -45.0)]:
        d = synth.rms_db(synth.seg(y, t - 0.05, t + 0.05)) - synth.rms_db(synth.seg(dry, t - 0.05, t + 0.05))
        assert d == pytest.approx(want, abs=0.3), f"at {t} s: {d:.2f} dB, want {want}"
    assert np.max(np.abs(y[:, int(7.0 * SR) + 1:])) == 0.0, "not silent after fading to -60 dB"


def test_gain_ramp_per_beat_through_a_tempo_change(render, songs):
    # varispeed keeps amplitude exact; the map plays song 0..4 in mix 0..4 and song 4..12 in mix 4..8.
    m = [[0.0, 0.0], [4.0, 4.0], [8.0, 12.0]]
    g = synth.curve(0, (8.0, -24.0, "linear", "beat"))
    c = synth.clip(songs["pure"], 0, 0, 0, map=m, ctl=synth.controls(gain=g))
    y = render(synth.timeline(c), stretcher="varispeed")
    ref = render(synth.timeline(synth.clip(songs["pure"], 0, 0, 0, map=m)), stretcher="varispeed")
    # song time 6 (halfway in beats) is mix time 5: -12 dB there, not the -15 dB a per-second ramp would give
    d = synth.rms_db(synth.seg(y, 4.98, 5.02)) - synth.rms_db(synth.seg(ref, 4.98, 5.02))
    assert d == pytest.approx(-12.0, abs=0.3)
