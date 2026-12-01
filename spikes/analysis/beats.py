"""Spike 4: beats and downbeats on every decoded song, with a second tempo estimator.

    $MIXIDE_CACHE/venv/bin/python spikes/analysis/beats.py [wav ...]

Reads the WAVs made by spikes/env/decode.sh (the one decoder), runs Beat This! and librosa,
writes $MIXIDE_CACHE/spike01/analysis/<name>.beats.json and prints a summary table."""
import json, os, sys, time, glob, warnings
import numpy as np, soundfile as sf

warnings.filterwarnings("ignore")
sys.path.insert(0, os.path.dirname(__file__))
import grid

CACHE = os.environ["MIXIDE_CACHE"]
WAV = os.path.join(CACHE, "spike01", "wav")
OUT = os.path.join(CACHE, "spike01", "analysis")
os.makedirs(OUT, exist_ok=True)


def analyse(path, a2b):
    import librosa
    name = os.path.splitext(os.path.basename(path))[0]
    x, sr = sf.read(path, dtype="float32")
    secs = len(x) / sr

    t0 = time.time()
    beats, downbeats = a2b(x, sr)
    t_bt = time.time() - t0

    mono22 = librosa.resample(x.mean(axis=1), orig_sr=sr, target_sr=22050)
    t0 = time.time()
    lr_tempo, lr_beats = librosa.beat.beat_track(y=mono22, sr=22050, units="time")
    t_lr = time.time() - t0
    lr_tempo = float(np.atleast_1d(lr_tempo)[0])

    fit = grid.steady_fit(beats)
    bar = grid.bars(beats, downbeats)
    curve = grid.tempo_curve(beats)
    sections = grid.tempo_sections(curve, fit["bpm"]) if fit else []
    lr_fit = grid.steady_fit(lr_beats)
    rel = grid.relation(fit["bpm"], lr_fit["bpm"] if lr_fit else lr_tempo)

    result = {
        "name": name, "seconds": round(secs, 3),
        "beatThis": {"seconds": round(t_bt, 2), "speedX": round(secs / t_bt, 1), "beats": np.round(beats, 4).tolist(), "downbeats": np.round(downbeats, 4).tolist()},
        "librosa": {"seconds": round(t_lr, 2), "tempo": round(lr_tempo, 2), "fitBpm": lr_fit["bpm"] if lr_fit else None, "beats": np.round(lr_beats, 4).tolist()},
        "fit": {k: v for k, v in fit.items() if k != "residualsMs"},
        "residualsMs": fit["residualsMs"].tolist(),
        "bars": bar,
        "tempoCurve": curve,
        "tempoSections": sections,
        "relationToLibrosa": rel,
    }
    with open(os.path.join(OUT, name + ".beats.json"), "w") as f:
        json.dump(result, f)
    return result


def main():
    paths = sys.argv[1:] or sorted(glob.glob(os.path.join(WAV, "*.wav")))
    t0 = time.time()
    from beat_this.inference import Audio2Beats
    a2b = Audio2Beats(checkpoint_path="final0", device="cpu", dbn=False)
    print(f"Beat This! model load: {time.time() - t0:.1f}s")
    print(f"{'song':44s} {'dur':>6s} {'BT s':>5s} {'BT x':>5s} {'BPM':>8s} {'coh':>5s} {'<25ms':>5s} {'p95':>5s} {'drift':>5s} {'bpb':>3s} {'agree':>5s} {'bar1':>6s} {'librosa':>8s} {'rel':>9s} sections")
    for p in paths:
        r = analyse(p, a2b)
        f, b = r["fit"], r["bars"] or {}
        secs = "; ".join(f"{s['from']:.0f}-{s['to']:.0f}s {s['bpm']} ({s['ratio']}x)" for s in r["tempoSections"]) or "-"
        print(f"{r['name'][:44]:44s} {r['seconds']:6.1f} {r['beatThis']['seconds']:5.1f} {r['beatThis']['speedX']:5.0f} {f['bpm']:8.3f} {f['coherence']:5.3f} {f['within25Ms']:5.2f} {f['p95Ms']:5.1f} {f['driftMs']:5.0f} "
              f"{b.get('beatsPerBar', '-'):>3} {b.get('phaseAgreement', 0):5.2f} {b.get('bar1Time', 0):6.2f} {r['librosa']['fitBpm'] or 0:8.2f} {r['relationToLibrosa'][0]:>9s} {secs}", flush=True)


if __name__ == "__main__":
    main()
