"""Effects: eq3 band energy, filter sweeps, reverb and delay tails, duck, volume."""
import numpy as np
import pytest
import synth
from conftest import BEAT
from synth import SR

from mixide_render import RenderError


def clip_with(song, seconds, effects, extend=0.0, gain=None, start=0.0, song_from=0.0):
    return synth.clip(song, start, song_from, seconds, extend=extend, ctl=synth.controls(gain=gain, effects=effects))


def test_eq3_flat_at_zero_and_cuts_each_band(render, songs):
    s = songs["tones3"]
    dry = render(synth.timeline(clip_with(s, 12, [])))
    # every band keyframed but at 0 dB until 3 s; then low out; 6 s: mid out too, low back; 9 s: high -6
    eq = synth.effect("eq3", low=[(0, 0), (3, -60), (6, 0)], mid=[(0, 0), (6, -60), (9, 0)], high=[(0, 0), (9, -6)])
    y = render(synth.timeline(clip_with(s, 12, [eq])))

    def lv(sig, a, b, f):
        return synth.tone_db(synth.seg(sig, a, b), f)

    for f in (80, 700, 6000):  # 0 dB everywhere: the bands sum flat
        assert lv(y, 1, 2.5, f) - lv(dry, 1, 2.5, f) == pytest.approx(0, abs=0.05), f
    assert lv(y, 4, 5.5, 80) - lv(dry, 4, 5.5, 80) < -25  # low removed (24 dB/octave crossover at 200 Hz)
    assert abs(lv(y, 4, 5.5, 700) - lv(dry, 4, 5.5, 700)) < 0.1
    assert abs(lv(y, 4, 5.5, 6000) - lv(dry, 4, 5.5, 6000)) < 0.1
    assert lv(y, 7, 8.5, 700) - lv(dry, 7, 8.5, 700) < -25  # mid removed
    # the mid band's skirt at 80 Hz (-32 dB) is gone too, which moves the 80 Hz tone by about 0.2 dB
    assert abs(lv(y, 7, 8.5, 80) - lv(dry, 7, 8.5, 80)) < 0.4
    assert lv(y, 10, 11.5, 6000) - lv(dry, 10, 11.5, 6000) == pytest.approx(-6, abs=0.1)
    print("eq3 band changes (dB):", {f: round(lv(y, 4, 5.5, f) - lv(dry, 4, 5.5, f), 1) for f in (80, 700, 6000)})


def test_highpass_sweep(render, songs):
    s = songs["tones3"]
    dry = render(synth.timeline(clip_with(s, 10, [])))
    hp = synth.effect("highpass", cutoff=[(2.0, 20.0), (8.0, 2000.0, "exp")])
    y = render(synth.timeline(clip_with(s, 10, [hp])))

    def d(a, b, f):
        return synth.tone_db(synth.seg(y, a, b), f) - synth.tone_db(synth.seg(dry, a, b), f)

    assert abs(d(0.5, 1.9, 80)) < 0.1  # neutral cutoff 20 Hz: 80 Hz passes
    t80 = 2 + 6 * np.log(80 / 20) / np.log(100)  # when the cutoff passes 80 Hz
    assert d(t80 - 0.05, t80 + 0.05, 80) == pytest.approx(20 * np.log10(0.7), abs=0.6)
    assert d(8.5, 9.9, 80) < -40
    assert abs(d(8.5, 9.9, 6000)) < 0.2


def test_lowpass_sweep(render, songs):
    s = songs["tones3"]
    dry = render(synth.timeline(clip_with(s, 8, [])))
    lp = synth.effect("lowpass", cutoff=[(1.0, 20000.0), (5.0, 300.0, "exp")])
    y = render(synth.timeline(clip_with(s, 8, [lp])))
    assert abs(synth.tone_db(synth.seg(y, 0.2, 0.9), 6000) - synth.tone_db(synth.seg(dry, 0.2, 0.9), 6000)) < 0.6
    assert synth.tone_db(synth.seg(y, 5.5, 7.5), 6000) - synth.tone_db(synth.seg(dry, 5.5, 7.5), 6000) < -40
    assert abs(synth.tone_db(synth.seg(y, 5.5, 7.5), 80) - synth.tone_db(synth.seg(dry, 5.5, 7.5), 80)) < 0.3


@pytest.mark.parametrize("kind", ["reverb", "delay"])
def test_tail_cut_at_end_and_present_after_extend(render, songs, kind):
    s = songs["clicktone"]
    if kind == "reverb":
        e = synth.effect("reverb", mix=[(0, 0.5)], decay=[(0, 2.0)])
    else:
        e = synth.effect("delay", settings={"time": 0.3}, mix=[(0, 0.5)], feedback=[(0, 0.5)])
    plain = render(synth.timeline(clip_with(s, 3.0, [e]), 6.0))
    ext = render(synth.timeline(clip_with(s, 3.0, [e], extend=2.0), 6.0))
    dry = render(synth.timeline(clip_with(s, 3.0, []), 6.0))
    assert np.max(np.abs(plain[:, int(3.0 * SR):])) == 0.0, "tail heard past the clip's end"
    tail = synth.rms_db(synth.seg(ext, 3.0, 4.0)) - synth.rms_db(synth.seg(dry, 0.5, 2.5))
    assert tail > -40, f"no tail after extend ({tail:.1f} dB)"
    assert np.max(np.abs(ext[:, int(5.0 * SR):])) == 0.0, "sound past the extended end"
    # up to the original end, extending changes nothing
    assert np.max(np.abs(ext[:, :int(3.0 * SR)] - plain[:, :int(3.0 * SR)])) < 1e-6
    print(f"{kind}: tail in the extension {tail:.1f} dB relative to the dry signal")


def test_reverb_decay_matches_rt60(render, songs):
    # One click, then silence: the wet tail should fall 60 dB in about `decay` seconds.
    s = songs["clicktone"]
    e = synth.effect("reverb", mix=[(0, 1.0)], decay=[(0, 1.0)])
    y = render(synth.timeline(synth.clip(s, 0, 0, 0.1, extend=3.0, ctl=synth.controls(effects=[e])), 3.2))
    win = int(0.05 * SR)
    lv = [synth.rms_db(y[:, i:i + win]) for i in range(int(0.3 * SR), int(1.3 * SR), win)]
    slope = np.polyfit(np.arange(len(lv)) * 0.05, lv, 1)[0]  # dB per second
    assert slope == pytest.approx(-60, rel=0.25), f"decay slope {slope:.1f} dB/s"


def test_delay_echo_time_and_level(render, songs):
    s = songs["clicktone"]
    e = synth.effect("delay", settings={"time": 0.3}, mix=[(0, 0.5)])
    y = render(synth.timeline(clip_with(s, 4.0, [e], song_from=0.0)))
    ct = synth.click_times(y)
    wanted = sorted([k * BEAT for k in range(1, 8)] + [k * BEAT + 0.3 for k in range(0, 7)])
    for w in wanted:
        assert np.min(np.abs(ct - w)) < 0.002, w


def test_effect_without_keyframes_changes_nothing(render, songs):
    s = songs["clicktone"]
    dry = render(synth.timeline(clip_with(s, 4, [])))
    y = render(synth.timeline(clip_with(s, 4, [synth.effect("reverb"), synth.effect("highpass", name="hp"),
                                               synth.effect("delay", name="d", settings={"time": 0.25})])))
    assert np.array_equal(y, dry)


def test_duck_turns_down_on_kicks(render, songs):
    key = synth.timeline(synth.clip(songs["kicks"], 0, 0, 8, id="key"))
    duck = synth.effect("duck", settings={"by": key}, depth=[(0, -12)])
    dry = render(synth.timeline(synth.clip(songs["pure"], 0, 0, 8)))
    y = render(synth.timeline(synth.clip(songs["pure"], 0, 0, 8, ctl=synth.controls(effects=[duck]))))
    on, off = [], []
    for k in range(2, 14):
        t = k * BEAT
        on.append(synth.rms_db(synth.seg(y, t + 0.03, t + 0.12)) - synth.rms_db(synth.seg(dry, t + 0.03, t + 0.12)))
        off.append(synth.rms_db(synth.seg(y, t + 0.47, t + 0.495)) - synth.rms_db(synth.seg(dry, t + 0.47, t + 0.495)))
    print(f"duck: on kicks {np.mean(on):.2f} dB, just before the next kick {np.mean(off):.2f} dB")
    assert np.mean(on) == pytest.approx(-12, abs=0.6)
    assert np.mean(off) > -2.0  # recovered at least 10 of the 12 dB by the next kick (150 ms release)


def test_volume_effect(render, songs):
    s = songs["pure"]
    dry = render(synth.timeline(clip_with(s, 4, [])))
    y = render(synth.timeline(clip_with(s, 4, [synth.effect("volume", db=[(0, -9)])])))
    assert synth.rms_db(synth.seg(y, 1, 3)) - synth.rms_db(synth.seg(dry, 1, 3)) == pytest.approx(-9, abs=0.02)


def test_errors_name_the_call(render, songs):
    e = synth.effect("delay", name="echo", node=77, mix=[(0, 0.5)])  # no settings.time
    with pytest.raises(RenderError) as err:
        render(synth.timeline(clip_with(songs["pure"], 2, [e])), locs={77: "mixes/x.ts:12:5"})
    assert "mixes/x.ts:12:5" in str(err.value) and "echo" in str(err.value)


def test_reverb_calibration_constant_is_current():
    from mixide_render import effects
    assert effects.calibrate_reverb() == pytest.approx(effects.REVERB_WET_SCALE, rel=1e-6)
