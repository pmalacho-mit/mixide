"""Spike 3: numeric checks of the stretch renders (the author judges the sound; this checks the maths).

    $MIXIDE_CACHE/venv/bin/python spikes/stretch/verify.py

For every render: tempo measured by Beat This! against the expected tempo, pitch shift measured by
chroma cross-correlation against the original, and for the glide the detected beats against the
time map. Also how alike the two Rubber Band R3 paths (library and command line) are."""
import json, os, sys, warnings
import numpy as np, soundfile as sf

warnings.filterwarnings("ignore")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "analysis"))
import grid
import librosa

CACHE = os.environ["MIXIDE_CACHE"]
OUT = os.path.join(CACHE, "spike01", "listen", "stretch")
SR = 44100


def chroma(y):
    c = librosa.feature.chroma_cqt(y=librosa.resample(y.mean(axis=1), orig_sr=SR, target_sr=22050), sr=22050)
    return c.mean(axis=1)


def shift_of(orig_c, c):
    """Semitone shift that best maps the original's mean chroma onto this one's."""
    scores = [np.dot(np.roll(orig_c, s), c) for s in range(12)]
    s = int(np.argmax(scores))
    return s if s <= 6 else s - 12


def onset_env(y):
    m = librosa.resample(y.mean(axis=1), orig_sr=SR, target_sr=22050)
    e = librosa.onset.onset_strength(y=m, sr=22050, hop_length=256)
    return (e - e.mean()) / (e.std() + 1e-9)


HOP_S = 256 / 22050


def timing_fit(x, y, out_to_in):
    """Warp the original's onset envelope through the expected map (output time -> input time) and
    correlate with the output's. Returns (correlation at the best lag, best lag in ms, best constant
    speed factor found by scanning, for comparison with the expected one)."""
    eo, ey = onset_env(x), onset_env(y)
    t_out = np.arange(len(ey)) * HOP_S
    def corr_for(mapf, lag_frames):
        t_in = mapf(t_out + lag_frames * HOP_S)
        ok = (t_in >= 0) & (t_in <= (len(eo) - 1) * HOP_S)
        w = np.interp(t_in[ok], np.arange(len(eo)) * HOP_S, eo)
        return float(np.corrcoef(w, ey[ok])[0, 1])
    lags = range(-5, 6)
    cs = [corr_for(out_to_in, l) for l in lags]
    best = int(np.argmax(cs))
    return round(cs[best], 3), round(list(lags)[best] * HOP_S * 1000, 1)


def main():
    from beat_this.inference import Audio2Beats
    a2b = Audio2Beats(checkpoint_path="final0", device="cpu", dbn=False)
    m = json.load(open(os.path.join(OUT, "manifest.json")))
    timings = json.load(open(os.path.join(CACHE, "spike01", "stretch-timings.json")))
    rows = []
    cache = {}
    # rebuild each song's glide map exactly as render.py made it
    sys.path.insert(0, os.path.dirname(__file__))
    import render
    GLIDE = {}
    for name in render.SONGS:
        r = json.load(open(os.path.join(render.A, name + ".beats.json")))
        dur = r["seconds"]
        lo = next(d for d in r["beatThis"]["downbeats"] if d >= dur * 0.4)
        sl = "".join(c if c.isalnum() else "-" for c in name.lower()).strip("-")
        GLIDE[sl] = render.glide_map(r["beatThis"]["beats"], lo, 30 * SR, 1.08)
    for case in m["cases"]:
        slug, cid = case["id"].rsplit("-", 1) if not case["id"].endswith("glide") else (case["id"][:-6], "glide")
        for suffix in ("tempo+3", "tempo+8", "tempo-8", "pitch+2", "pitch-3"):
            if case["id"].endswith(suffix):
                slug, cid = case["id"][: -len(suffix) - 1], suffix
        ref_path = os.path.join(OUT, case["files"][0]["path"])
        if ref_path not in cache:
            x, _ = sf.read(ref_path, dtype="float32")
            b, _ = a2b(x, SR)
            cache[ref_path] = (x, grid.steady_fit(b)["bpm"], chroma(x))
        x, bpm0, c0 = cache[ref_path]
        for f in case["files"][1:]:
            letter = f["label"][-1]
            sname = m["meta"][f"{slug}/{cid}/{letter}"]
            y, _ = sf.read(os.path.join(OUT, f["path"]), dtype="float32")
            b, _ = a2b(y, SR)
            row = {"case": case["id"], "stretcher": sname}
            if cid.startswith("tempo"):
                factor = {"tempo+3": 1.03, "tempo+8": 1.08, "tempo-8": 0.92}[cid]
                bpm = grid.steady_fit(b)["bpm"]
                row["tempoErrorPct"] = round(100 * (bpm / (bpm0 * factor) - 1), 2)
                row["shift"] = shift_of(c0, chroma(y))
                row["onsetCorr"], row["onsetLagMs"] = timing_fit(x, y, lambda t, f=factor: t * f)
                # the same envelope against a map 1 % off, to show how sharp the measure is
                row["onsetCorrIf1PctOff"], _ = timing_fit(x, y, lambda t, f=factor * 1.01: t * f)
            elif cid.startswith("pitch"):
                want = int(cid[5:])
                row["shift"] = shift_of(c0, chroma(y))
                row["shiftOk"] = row["shift"] == want
                bpm = grid.steady_fit(b)["bpm"]
                row["tempoErrorPct"] = round(100 * (bpm / bpm0 - 1), 2)
                row["onsetCorr"], row["onsetLagMs"] = timing_fit(x, y, lambda t: t)
            else:  # glide: the last 4 bars should run at +8 %
                late = np.array([t for t in b if t > len(y) / SR - 8])
                bpm = grid.steady_fit(late)["bpm"] if len(late) >= 8 else float("nan")
                row["lateTempoErrorPct"] = round(100 * (bpm / (bpm0 * 1.08) - 1), 2)
                row["shift"] = shift_of(c0, chroma(y))
                row["shiftLateHalf"] = shift_of(chroma(x[len(x) // 2:]), chroma(y[len(y) // 2:]))
                pin, pout = GLIDE[slug]
                row["onsetCorr"], row["onsetLagMs"] = timing_fit(x, y, lambda t: np.interp(t, pout, pin))
                row["onsetCorrIfConstant"], _ = timing_fit(x, y, lambda t, f=pin[-1] / pout[-1]: t * f)
            rows.append(row)
            print(json.dumps(row), flush=True)
    # library vs command line R3, same case
    sim = []
    for case in m["cases"]:
        paths = {}
        for f in case["files"][1:]:
            for key, sname in m["meta"].items():
                if f["path"].endswith(key.split("/")[-1] + ".wav") and case["id"].startswith(key.split("/")[0]) and key.split("/")[1] in case["id"]:
                    paths[sname] = f["path"]
        if "rb-r3-lib" in paths and "rb-r3-cli" in paths:
            a, _ = sf.read(os.path.join(OUT, paths["rb-r3-lib"])); bb, _ = sf.read(os.path.join(OUT, paths["rb-r3-cli"]))
            n = min(len(a), len(bb)); a, bb = a[:n, 0], bb[:n, 0]
            diff_db = 10 * np.log10(np.mean((a - bb) ** 2) / np.mean(a ** 2) + 1e-20)
            sim.append({"case": case["id"], "corr": round(float(np.corrcoef(a, bb)[0, 1]), 4), "differenceDb": round(float(diff_db), 1)})
    json.dump({"rows": rows, "libVsCli": sim, "timings": timings}, open(os.path.join(CACHE, "spike01", "stretch-verify.json"), "w"), indent=1)
    print("lib vs cli:", sim)


if __name__ == "__main__":
    main()
