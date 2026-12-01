"""Spike 3: stretch quality. Renders 30 s of each chosen song through every stretcher for six cases,
times each render, and writes a blind listening set. Never committed; written under $MIXIDE_CACHE.

    $MIXIDE_CACHE/venv/bin/python spikes/stretch/render.py

Stretchers:
  signalsmith   Signalsmith Stretch via python-stretch, default preset
  rb-r3-lib     Rubber Band R3 ("finer") via pylibrb, offline, in process
  rb-r3-cli     Rubber Band R3 via the `rubberband -3` command line, as a separate process
Cases: tempo +3 %, +8 %, -8 %; pitch +2 and -3 semitones; a 16-bar tempo glide from the recorded
tempo to +8 %. Tempo is changed without changing pitch and the other way round."""
import json, os, random, subprocess, sys, tempfile, time
import numpy as np, soundfile as sf

CACHE = os.environ["MIXIDE_CACHE"]
A = os.path.join(CACHE, "spike01", "analysis")
WAV = os.path.join(CACHE, "spike01", "wav")
OUT = os.path.join(CACHE, "spike01", "listen", "stretch")
SR = 44100
SONGS = ["03 Fireball (feat. John Ryan)", "01 Silent Treatment (William Orbit Mix)", "12 Doin' it Right", "02 A Bar Song (Tipsy)", "10 Girl U Want"]
CASES = [
    ("tempo+3", "Tempo +3 %", {"tempo": 1.03}),
    ("tempo+8", "Tempo +8 %", {"tempo": 1.08}),
    ("tempo-8", "Tempo -8 %", {"tempo": 0.92}),
    ("pitch+2", "Pitch +2 semitones", {"semis": 2}),
    ("pitch-3", "Pitch -3 semitones", {"semis": -3}),
    ("glide", "Tempo glide over 16 bars, from as recorded to +8 %", {"glide": 1.08}),
]


def glide_map(beats, lo, n_in, to):
    """Input sample -> output sample for a tempo that rises linearly (per beat) from 1 to `to` over
    the first 64 beats after `lo`, then holds. Keyframes at every beat."""
    b = [t - lo for t in beats if lo <= t < lo + n_in / SR]
    pts_in, pts_out, out_t = [0.0], [0.0], 0.0
    for i in range(1, len(b)):
        r = 1 + (to - 1) * min(1.0, (i - 0.5) / 64)  # speed during beat i-1 -> i
        out_t += (b[i] - b[i - 1]) / r
        pts_in.append(b[i]); pts_out.append(out_t)
    end_in = n_in / SR
    out_t += (end_in - pts_in[-1]) / to
    pts_in.append(end_in); pts_out.append(out_t)
    return np.array(pts_in), np.array(pts_out)


def signalsmith(x, case, gmap):
    import python_stretch.Signalsmith as S
    st = S.Stretch(); st.preset(2, SR)
    xi = np.ascontiguousarray(x.T)
    if "glide" in case:
        pin, pout = gmap
        out, blk = [], 16384  # measured on a sine: 2048 and 4096 drift -45 cents at 1.08; 8192 is +17 cents while the ratio moves; 16384 within 4
        produced = 0.0
        for i in range(0, xi.shape[1], blk):
            seg = xi[:, i:i + blk]
            # time factor for this block from the map's slope here
            t_in = (i + seg.shape[1] / 2) / SR
            k = min(len(pin) - 2, np.searchsorted(pin, t_in) - 1)
            st.setTimeFactor(float((pin[k + 1] - pin[k]) / (pout[k + 1] - pout[k])))
            out.append(st.process(np.ascontiguousarray(seg)))
        return np.concatenate(out, axis=1).T
    st.setTimeFactor(case.get("tempo", 1.0))
    st.setTransposeSemitones(case.get("semis", 0))
    return st.process(xi).T


def rb_lib(x, case, gmap):
    import pylibrb
    from pylibrb import RubberBandStretcher, Option
    pylibrb.set_default_logging_level(0) if hasattr(pylibrb, "set_default_logging_level") else None
    ratio = 1 / case.get("tempo", 1.0)
    if "glide" in case:
        # Measured: set_keyframe_map() rejects a dict in this build (pylibrb 0.1.2 against nanobind 1.9;
        # no std::map caster compiled in). The command line covers R3 with a time map.
        raise NotImplementedError("pylibrb set_keyframe_map does not accept a mapping in this build")
    st = RubberBandStretcher(SR, 2, Option.PROCESS_OFFLINE | Option.ENGINE_FINER, ratio, 2 ** (case.get("semis", 0) / 12))
    xi = np.ascontiguousarray(x.T)
    N = xi.shape[1]
    st.set_expected_input_duration(N)
    if "glide" in case:
        pin, pout = gmap
        st.set_keyframe_map({int(round(a * SR)): int(round(b * SR)) for a, b in zip(pin[1:-1], pout[1:-1])})
    B = 8192
    for i in range(0, N, B):
        st.study(xi[:, i:i + B], i + B >= N)
    out = []
    for i in range(0, N, B):
        st.process(xi[:, i:i + B], i + B >= N)
        while st.available() > 0:
            out.append(st.retrieve(st.available()))
    while st.available() > 0:
        out.append(st.retrieve(st.available()))
    return np.concatenate(out, axis=1).T


def rb_cli(x, case, gmap):
    with tempfile.TemporaryDirectory() as d:
        src, dst = os.path.join(d, "in.wav"), os.path.join(d, "out.wav")
        sf.write(src, x, SR, subtype="FLOAT")
        cmd = ["rubberband", "-3", "-q"]
        if "glide" in case:
            pin, pout = gmap
            mp = os.path.join(d, "map.txt")
            with open(mp, "w") as f:
                for a, b in zip(pin[1:-1], pout[1:-1]):
                    f.write(f"{int(round(a * SR))} {int(round(b * SR))}\n")
            cmd += ["-M", mp, "-D", f"{pout[-1]:.6f}"]
        else:
            cmd += ["-t", f"{1 / case.get('tempo', 1.0):.8f}", "-p", str(case.get("semis", 0))]
        subprocess.run(cmd + [src, dst], check=True, capture_output=True)
        y, _ = sf.read(dst, dtype="float32")
        return y


STRETCHERS = {"signalsmith": signalsmith, "rb-r3-lib": rb_lib, "rb-r3-cli": rb_cli}


def fade(y, ms=15):
    n = int(SR * ms / 1000); r = np.linspace(0, 1, n)[:, None]
    y = y.copy(); y[:n] *= r; y[-n:] *= r[::-1]
    return y


def main():
    os.makedirs(OUT, exist_ok=True)
    rng = random.Random(20261201)
    cases, timings, meta = [], [], {}
    for name in SONGS:
        r = json.load(open(os.path.join(A, name + ".beats.json")))
        x, _ = sf.read(os.path.join(WAV, name + ".wav"), dtype="float32")
        beats = r["beatThis"]["beats"]
        downs = r["beatThis"]["downbeats"]
        dur = len(x) / SR
        lo = next(d for d in downs if d >= dur * 0.4)  # a bar line 40 % into the song
        n = 30 * SR
        seg = x[int(lo * SR): int(lo * SR) + n]
        slug = "".join(c if c.isalnum() else "-" for c in name.lower()).strip("-")
        ref = f"{slug}-original.wav"
        sf.write(os.path.join(OUT, ref), fade(seg), SR, subtype="PCM_16")
        gmap = glide_map(beats, lo, n, 1.08)
        for cid, title, case in CASES:
            order = list(STRETCHERS)
            rng.shuffle(order)
            files = [{"label": "Original, unprocessed", "path": ref}]
            letters = iter("ABC")
            for sname in order:
                t0 = time.time()
                try:
                    y = STRETCHERS[sname](seg, case, gmap)
                except NotImplementedError as e:
                    print(f"{name[:30]:30s} {cid:8s} {sname:12s} SKIPPED: {e}", flush=True)
                    timings.append({"song": name, "case": cid, "stretcher": sname, "skipped": str(e)})
                    continue
                took = time.time() - t0
                letter = next(letters)
                fn = f"{slug}-{cid}-{letter}.wav"
                sf.write(os.path.join(OUT, fn), fade(np.clip(y, -1, 1)), SR, subtype="PCM_16")
                files.append({"label": f"Version {letter}", "path": fn})
                expect = (gmap[1][-1] if "glide" in case else 30 / case.get("tempo", 1.0))
                timings.append({"song": name, "case": cid, "stretcher": sname, "inputSeconds": 30, "renderSeconds": round(took, 3),
                                "speedX": round(30 / took, 1), "outputSeconds": round(len(y) / SR, 3), "expectedSeconds": round(expect, 3)})
                meta[f"{slug}/{cid}/{letter}"] = sname
                print(f"{name[:30]:30s} {cid:8s} {sname:12s} {30 / took:6.1f}x realtime  out {len(y) / SR:7.3f}s (expected {expect:7.3f})", flush=True)
            cases.append({"id": f"{slug}-{cid}", "title": f"{name}: {title}", "files": files,
                          "questions": [{"id": "best", "text": "Which version sounds best?", "options": [f["label"] for f in files[1:]] + ["No clear difference"]},
                                        {"id": "worst", "text": "Which sounds worst?", "options": [f["label"] for f in files[1:]] + ["No clear difference"]}]})
    json.dump({"title": "Stretchers", "instructions": "Each case is the same 30 seconds processed by three stretchers, in a different random order each time. The original is there for reference. Which sounds best and which worst? Listen for smeared drums, metallic or phasey vocals, and wobble during the glide. Answers save as you click.",
               "cases": cases, "meta": meta}, open(os.path.join(OUT, "manifest.json"), "w"), indent=1)
    json.dump(timings, open(os.path.join(CACHE, "spike01", "stretch-timings.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
