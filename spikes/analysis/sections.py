"""Spike 4: songs that look like they change tempo, analysed section by section (what redetect() does).

    $MIXIDE_CACHE/venv/bin/python spikes/analysis/sections.py <section seconds> <song name> [<song name> ...]

For each section: the whole-song analysis restricted to that section, against Beat This! run on
the section alone. Writes $MIXIDE_CACHE/spike01/analysis/<name>.sections.json and prints a table."""
import json, os, sys, time, warnings
import numpy as np, soundfile as sf

warnings.filterwarnings("ignore")
sys.path.insert(0, os.path.dirname(__file__))
import grid

CACHE = os.environ["MIXIDE_CACHE"]
A = os.path.join(CACHE, "spike01", "analysis")
WAV = os.path.join(CACHE, "spike01", "wav")


def local(beats, downbeats, lo, hi):
    b = np.array([t for t in beats if lo <= t < hi])
    d = np.array([t for t in downbeats if lo <= t < hi])
    fit = grid.steady_fit(b) if len(b) >= 8 else None
    bars = grid.bars(b, d) if len(b) >= 8 else None
    return b, d, fit, bars


def main():
    seg = float(sys.argv[1])
    from beat_this.inference import Audio2Beats
    a2b = Audio2Beats(checkpoint_path="final0", device="cpu", dbn=False)
    for name in sys.argv[2:]:
        whole = json.load(open(os.path.join(A, name + ".beats.json")))
        x, sr = sf.read(os.path.join(WAV, name + ".wav"), dtype="float32")
        dur = len(x) / sr
        rows = []
        print(f"\n{name}  (whole song: Beat This! {whole['fit']['bpm']} BPM, {round(100 * whole['fit']['within25Ms'])}% within 25 ms; sections of {seg:.0f} s)")
        print(f"  {'section':>11s} | {'whole BPM':>9s} {'<25ms':>5s} {'bpb':>3s} | {'alone BPM':>9s} {'<25ms':>5s} {'bpb':>3s} | {'beats agree':>11s} {'bar1 agree':>10s}")
        lo = 0.0
        while lo < dur - 8:
            hi = min(dur, lo + seg)
            wb, wd, wfit, wbars = local(whole["beatThis"]["beats"], whole["beatThis"]["downbeats"], lo, hi)
            t0 = time.time()
            sb, sd = a2b(x[int(lo * sr):int(hi * sr)], sr)
            took = time.time() - t0
            sb = np.asarray(sb) + lo
            sd = np.asarray(sd) + lo
            _, _, sfit, sbars = local(sb, sd, lo, hi)
            # Do the section's own beats land on the whole-song beats? And its bar lines on whole-song bar lines?
            agree = float(np.mean([np.min(np.abs(wb - t)) <= 0.025 for t in sb])) if len(wb) and len(sb) else 0.0
            dagree = float(np.mean([np.min(np.abs(wd - t)) <= 0.035 for t in sd])) if len(wd) and len(sd) else 0.0
            row = {
                "from": round(lo, 1), "to": round(hi, 1), "seconds": round(took, 2),
                "whole": {"bpm": wfit and wfit["bpm"], "within25Ms": wfit and wfit["within25Ms"], "beatsPerBar": wbars and wbars["beatsPerBar"]},
                "alone": {"bpm": sfit and sfit["bpm"], "within25Ms": sfit and sfit["within25Ms"], "beatsPerBar": sbars and sbars["beatsPerBar"],
                          "beats": np.round(sb, 4).tolist(), "downbeats": np.round(sd, 4).tolist()},
                "beatsAgree": round(agree, 3), "downbeatsAgree": round(dagree, 3),
            }
            rows.append(row)
            f = lambda v, w=9, p=2: f"{v:{w}.{p}f}" if isinstance(v, (int, float)) else f"{'-':>{w}s}"
            print(f"  {lo:5.0f}-{hi:4.0f}s | {f(row['whole']['bpm'])} {f(row['whole']['within25Ms'], 5)} {row['whole']['beatsPerBar'] or '-':>3} | "
                  f"{f(row['alone']['bpm'])} {f(row['alone']['within25Ms'], 5)} {row['alone']['beatsPerBar'] or '-':>3} | {agree:11.2f} {dagree:10.2f}", flush=True)
            lo = hi
        json.dump({"name": name, "sectionSeconds": seg, "sections": rows}, open(os.path.join(A, name + ".sections.json"), "w"))


if __name__ == "__main__":
    main()
