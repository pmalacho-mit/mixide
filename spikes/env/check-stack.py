"""Spike 1: check that every part of the analysis and rendering stack works, on synthetic audio only.

    $MIXIDE_CACHE/venv/bin/python spikes/env/check-stack.py

Each check prints ok or FAILED with the reason; the exit status is 1 if any failed. Nothing here
reads songs/."""
import os, subprocess, sys, tempfile, time, traceback, warnings
import numpy as np

warnings.filterwarnings("ignore")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "analysis"))
import synth, grid

CACHE = os.environ["MIXIDE_CACHE"]
SR = 44100
results = []


def check(name):
    def wrap(fn):
        t0 = time.time()
        try:
            detail = fn()
            results.append(True)
            print(f"ok      {name:34s} {detail}  ({time.time() - t0:.1f}s)", flush=True)
        except Exception as e:
            results.append(False)
            print(f"FAILED  {name:34s} {type(e).__name__}: {e}", flush=True)
            if os.environ.get("VERBOSE"):
                traceback.print_exc()
        return fn
    return wrap


song, beats, downbeats = synth.song(bpm=124, seconds=40, key="A", minor=True)


@check("ffmpeg: no leading padding")
def _():
    """A click at exactly 0.5 s must still be at 0.5 s after encoding and decoding: different
    decoders add different leading padding, which shifts beat grids (spec section 7)."""
    import soundfile as sf
    x = np.zeros((3 * SR, 2), np.float32)
    x[SR // 2: SR // 2 + 20] = 0.9
    out = []
    with tempfile.TemporaryDirectory() as d:
        sf.write(os.path.join(d, "c.wav"), x, SR)
        for ext, codec in (("mp3", "libmp3lame"), ("m4a", "aac"), ("m4a", "alac")):
            src = os.path.join(d, f"c-{codec}.{ext}")
            subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", os.path.join(d, "c.wav"), "-c:a", codec, src], check=True)
            raw = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", src, "-f", "f32le", "-ac", "2", "-ar", "44100", "-"], check=True, capture_output=True).stdout
            y = np.frombuffer(raw, np.float32).reshape(-1, 2)[:, 0]
            at = int(np.argmax(np.abs(y)))
            assert abs(at - SR // 2) <= 32, f"{codec}: click moved {at - SR // 2} samples"
            out.append(f"{codec} {at - SR // 2:+d} samples")
    return "click moved by " + ", ".join(out)


@check("torch (CPU)")
def _():
    import torch
    return f"torch {torch.__version__}, threads {torch.get_num_threads()}, cuda {torch.cuda.is_available()}"


@check("Beat This! beats and downbeats")
def _():
    from beat_this.inference import Audio2Beats
    b, d = Audio2Beats(checkpoint_path="final0", device="cpu", dbn=False)(song, SR)
    fit = grid.steady_fit(b)
    err = max(np.min(np.abs(np.asarray(b) - t)) for t in beats)
    assert abs(fit["bpm"] - 124) < 0.1, f"BPM {fit['bpm']}"
    assert err < 0.03, f"a beat is {err * 1000:.0f} ms off"
    bars = grid.bars(b, d)
    assert bars["beatsPerBar"] == 4 and abs(bars["bar1Time"] - downbeats[0]) < 0.03, f"bars {bars}"
    return f"{fit['bpm']} BPM (truth 124), worst beat {err * 1000:.0f} ms, bar 1 at {bars['bar1Time']}s (truth {downbeats[0]})"


@check("librosa tempo")
def _():
    import librosa
    tempo, b = librosa.beat.beat_track(y=song.mean(axis=1), sr=SR, units="time")
    bpm = grid.steady_fit(b)["bpm"]
    assert abs(bpm - 124) < 1, f"BPM {bpm}"
    return f"{bpm} BPM, librosa {librosa.__version__}"


@check("Essentia key and tempo")
def _():
    import essentia, essentia.standard as es
    mono = song.mean(axis=1).astype(np.float32)
    k, scale, strength = es.KeyExtractor(profileType="edma", sampleRate=SR)(mono)
    assert (k, scale) == ("A", "minor"), f"key {k} {scale}"
    bpm = es.RhythmExtractor2013(method="multifeature")(mono)[0]
    assert abs(bpm - 124) < 1, f"BPM {bpm}"
    return f"Am (strength {strength:.2f}), {bpm:.2f} BPM, essentia {essentia.__version__}"


@check("libkeyfinder key")
def _():
    cli = os.path.join(CACHE, "opt", "keyfinder", "keyfinder_cli")
    out = subprocess.run([cli, str(SR)], input=song.astype("<f4").tobytes(), capture_output=True, check=True).stdout.decode().strip()
    assert out == "Am", f"key {out}"
    return out


@check("Signalsmith Stretch (python-stretch)")
def _():
    import python_stretch.Signalsmith as S
    st = S.Stretch(); st.preset(2, SR); st.setTimeFactor(1.08)
    y = st.process(np.ascontiguousarray(song.T))
    assert abs(y.shape[1] / SR - 40 / 1.08) < 0.01, f"length {y.shape[1] / SR}"
    return f"tempo +8 %: {y.shape[1] / SR:.3f}s (expected {40 / 1.08:.3f})"


@check("Rubber Band R3 (pylibrb)")
def _():
    from pylibrb import RubberBandStretcher, Option
    x = np.ascontiguousarray(song.T)
    st = RubberBandStretcher(SR, 2, Option.PROCESS_OFFLINE | Option.ENGINE_FINER, 1 / 1.08, 1.0)
    st.set_expected_input_duration(x.shape[1])
    B, N = 8192, x.shape[1]  # one call may not exceed the library's process size limit (524288)
    for i in range(0, N, B):
        st.study(x[:, i:i + B], i + B >= N)
    out = []
    for i in range(0, N, B):
        st.process(x[:, i:i + B], i + B >= N)
        while st.available() > 0:
            out.append(st.retrieve(st.available()))
    y = np.concatenate(out, axis=1)
    assert abs(y.shape[1] / SR - 40 / 1.08) < 0.01, f"length {y.shape[1] / SR}"
    return f"tempo +8 %: {y.shape[1] / SR:.3f}s"


@check("Rubber Band R3 (command line)")
def _():
    import soundfile as sf
    with tempfile.TemporaryDirectory() as d:
        sf.write(os.path.join(d, "a.wav"), song, SR)
        subprocess.run(["rubberband", "-3", "-q", "-t", f"{1 / 1.08:.8f}", os.path.join(d, "a.wav"), os.path.join(d, "b.wav")], check=True, capture_output=True)
        y, _ = sf.read(os.path.join(d, "b.wav"))
    assert abs(len(y) / SR - 40 / 1.08) < 0.01, f"length {len(y) / SR}"
    v = subprocess.run(["rubberband", "--version"], capture_output=True, text=True)
    return f"tempo +8 %: {len(y) / SR:.3f}s, rubberband {(v.stdout or v.stderr).strip().splitlines()[0]}"


@check("HT-Demucs separates")
def _():
    import torch
    from demucs.pretrained import get_model
    from demucs.apply import apply_model
    model = get_model("htdemucs"); model.eval()
    x = torch.from_numpy(song[: 10 * SR].T.copy())
    ref = x.mean(0); mean, std = ref.mean(), ref.std()
    with torch.no_grad():
        out = apply_model(model, ((x - mean) / std)[None], device="cpu", split=True, progress=False)[0] * std + mean
    resid = (out.sum(0) - x).pow(2).mean() / x.pow(2).mean()
    drums = out[model.sources.index("drums")].pow(2).mean() / x.pow(2).mean()
    assert 10 * np.log10(float(resid)) < -15, f"stems do not add up: {10 * np.log10(float(resid)):.1f} dB"
    return f"{model.sources}, stems sum to the input within {10 * np.log10(float(resid)):.0f} dB, drums carry {10 * np.log10(float(drums)):.1f} dB of the energy"


print(f"\n{sum(results)} of {len(results)} checks passed")
sys.exit(0 if all(results) else 1)
