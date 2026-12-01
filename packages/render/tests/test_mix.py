"""Buses, the master limiter, range rendering and the cache."""
import numpy as np
import pytest
import synth
from synth import SR

from mixide_render import RenderError


def test_bus_controls_apply_to_the_sum(render, songs):
    a = synth.clip(songs["clicktone"], 0.0, 0.0, 6.0, id="a")
    b = synth.clip(songs["pure"], 3.0, 0.0, 6.0, id="b")
    plain = render(synth.timeline(synth.bus([a, b])))
    ya = render(synth.timeline(synth.bus([a], 0.0, 9.0)))
    yb = render(synth.timeline(synth.bus([b], 0.0, 9.0)))
    assert np.max(np.abs(plain - (ya + yb))) < 1e-6, "a bus is the sum of its items"
    ctl = synth.controls(gain=synth.curve(0, (0, -6)), effects=[synth.effect("lowpass", cutoff=[(0, 500)])])
    y = render(synth.timeline(synth.bus([a, b], ctl=ctl)))
    # the 220 Hz tone (from b) is 6 dB down; the 4 kHz clicks (from a) are filtered out of the sum
    assert synth.tone_db(synth.seg(y, 4, 8), 220) - synth.tone_db(synth.seg(plain, 4, 8), 220) == pytest.approx(-6.1, abs=0.2)
    assert synth.hf_db(synth.seg(y, 0.2, 2.8)) < synth.hf_db(synth.seg(plain, 0.2, 2.8)) - 30


def test_serial_bus_plays_parts_back_to_back(render, songs):
    a = synth.clip(songs["clicktone"], 0.0, 0.0, 4.0, id="a")
    b = synth.clip(songs["clicktone"], 4.0, 10.0, 4.0, id="b")
    y = render(synth.timeline(synth.bus([a, b], arrangement="serial")))
    ct = synth.click_times(y)
    assert np.max(np.abs(ct - np.round(ct / 0.5) * 0.5)) < 0.001 and len(ct) == 16


def test_bus_tail_cut_at_its_end(render, songs):
    a = synth.clip(songs["clicktone"], 0.0, 0.0, 3.0, id="a")
    rv = synth.effect("reverb", mix=[(0, 0.6)], decay=[(0, 3.0)])
    y = render(synth.timeline(synth.bus([a], ctl=synth.controls(effects=[rv])), 5.0))
    assert np.max(np.abs(y[:, int(3.0 * SR):])) == 0.0


def test_bus_pitch_is_refused(render, songs):
    a = synth.clip(songs["pure"], 0.0, 0.0, 2.0)
    with pytest.raises(RenderError, match="pitch is always neutral on a Bus"):
        render(synth.timeline(synth.bus([a], ctl=synth.controls(pitch=synth.curve(0, (0, 2))))))


@pytest.mark.parametrize("ceiling", [-1.0, -6.0])
def test_limiter_ceiling(render, songs, ceiling):
    loud = synth.clip(songs["loud"], 0.0, 0.0, 8.0, ctl=synth.controls(gain=synth.curve(0, (0, 12))))
    y = render(synth.timeline(loud), ceiling=ceiling)
    lim = 10 ** (ceiling / 20)
    peak = np.max(np.abs(y))
    assert peak <= lim + 1e-7, f"peak {peak} over ceiling {lim}"
    assert peak > lim * 0.97  # it limits, it does not just turn everything down
    # the gain reduction is smooth: no sample-to-sample jumps bigger than the signal allows
    assert np.max(np.abs(np.diff(y, axis=1))) < 0.2


def test_limiter_leaves_quiet_audio_alone(render, songs):
    c = synth.clip(songs["clicktone"], 0.0, 0.0, 4.0)
    y = render(synth.timeline(c))
    unlimited = render(synth.timeline(c), ceiling=20.0)
    assert np.array_equal(y, unlimited)


def complex_timeline(songs):
    """Stretch, pitch, gain ramps, every stateful effect, a duck and bus effects."""
    m = synth.glide_map(1.0, 2.0, 16, 0.5, 1.0, 1.06)
    a = synth.clip(songs["clicktone"], 0, 0, 0, id="a", map=m, extend=1.5, ctl=synth.controls(
        gain=synth.curve(0, (2.0, 0.0), (6.0, -12.0, "linear", "beat")),
        pitch=synth.curve(0, (0, 1.0)),
        effects=[synth.effect("highpass", name="hp", cutoff=[(1.0, 20.0), (8.0, 800.0, "exp")], q=[(0, 2.0)]),
                 synth.effect("reverb", name="rv", mix=[(3.0, 0.4)], decay=[(0, 1.2)]),
                 synth.effect("delay", name="dl", settings={"time": 0.375}, mix=[(0, 0.3)], feedback=[(0, 0.6)])]))
    key = synth.timeline(synth.clip(songs["kicks"], 4.0, 0.0, 10.0, id="k"))
    b = synth.clip(songs["pure"], 4.0, 1.0, 10.0, id="b", rate=0.97, ctl=synth.controls(
        effects=[synth.effect("duck", settings={"by": key}, depth=[(0, -10)]), synth.effect("eq3", low=[(0, -6)])]))
    loud = synth.clip(songs["loud"], 9.0, 0.0, 4.0, id="l", ctl=synth.controls(gain=synth.curve(0, (0, 9))))
    root = synth.bus([a, b, loud], ctl=synth.controls(gain=synth.curve(0, (5.0, 0.0), (13.0, -3.0, "smooth")),
                                                     effects=[synth.effect("lowpass", name="lp", cutoff=[(0, 9000)])]))
    return synth.timeline(root)


@pytest.mark.parametrize("stretcher", ["signalsmith", "rubberband"])
def test_range_equals_the_same_range_of_a_full_render(render, songs, stretcher):
    tl = complex_timeline(songs)
    full = render(tl, stretcher=stretcher)
    for a, b in [(7.3, 11.1), (0.0, 2.5), (12.0, tl["seconds"])]:
        part = render(tl, stretcher=stretcher, t_from=a, t_to=b)
        ref = full[:, int(round(a * SR)):int(round(b * SR))]
        assert part.shape == ref.shape
        diff = np.max(np.abs(part - ref))
        assert diff < 1e-5, f"[{a}, {b}): max difference {diff:.2e}"


def test_cache_reuse_when_only_gain_changes(render, songs):
    def tl(gain_db, pitch=0.5, start=1.0):
        c = synth.clip(songs["clicktone"], start, 2.0, 6.0, rate=1.03,
                       ctl=synth.controls(gain=synth.curve(0, (3.0, gain_db)), pitch=synth.curve(0, (0, pitch))))
        return synth.timeline(c, 8.0)

    y1, s1 = render(tl(-3.0), stats=True)
    y2, s2 = render(tl(-3.0), stats=True)
    assert (s2.hits, s2.misses) == (1, 0) and np.array_equal(y1, y2)
    y3, s3 = render(tl(-9.0), stats=True)
    assert (s3.hits, s3.misses) == (1, 0), "a gain change re-stretched the clip"
    d = synth.rms_db(synth.seg(y3, 4, 6)) - synth.rms_db(synth.seg(y1, 4, 6))
    assert d == pytest.approx(-6, abs=0.05)
    _, s4 = render(tl(-9.0, pitch=0.75), stats=True)
    assert (s4.hits, s4.misses) == (0, 1), "a pitch change must re-stretch"
    _, s5 = render(tl(-9.0, start=1.5), stats=True)
    assert s5.hits == 1, "moving a clip in the mix must not re-stretch it"
