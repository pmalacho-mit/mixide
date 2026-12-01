"""Spike 4: one figure with every song's local tempo (three estimators) and its distance from a steady grid.

    $MIXIDE_CACHE/venv/bin/python spikes/analysis/plot_tempo.py out.png"""
import glob, json, os, sys
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
sys.path.insert(0, os.path.dirname(__file__))
import grid

A = os.path.join(os.environ["MIXIDE_CACHE"], "spike01", "analysis")
files = sorted(glob.glob(os.path.join(A, "*.beats.json")))
fig, axes = plt.subplots(len(files), 2, figsize=(14, 2.1 * len(files)), gridspec_kw={"width_ratios": [3, 2]})
for row, path in zip(axes, files):
    r = json.load(open(path))
    keys = json.load(open(path.replace(".beats.json", ".keys.json")))
    bt = np.array(r["beatThis"]["beats"]); lb = np.array(r["librosa"]["beats"])
    c = grid.tempo_curve(bt, 16); cl = grid.tempo_curve(lb, 16)
    ax = row[0]
    ax.plot([x[0] for x in c], [x[1] for x in c], ".-", ms=3, lw=1, label="Beat This!", color="#2a6df4")
    ax.plot([x[0] for x in cl], [x[1] for x in cl], ".-", ms=2, lw=0.8, label="librosa", color="#e08a00", alpha=0.8)
    ax.axhline(r["fit"]["bpm"], color="#2a6df4", lw=0.6, ls="--")
    ax.axhline(keys["essentiaTempo"]["bpm"], color="#1d8a4a", lw=0.8, ls=":", label=f"Essentia {keys['essentiaTempo']['bpm']}")
    lo = min(r["fit"]["bpm"], keys["essentiaTempo"]["bpm"], r["librosa"]["fitBpm"] or 999) * 0.4
    hi = max(r["fit"]["bpm"], keys["essentiaTempo"]["bpm"], r["librosa"]["fitBpm"] or 0) * 1.35
    ax.set_ylim(lo, hi); ax.set_xlim(0, r["seconds"])
    ax.set_title(f"{r['name']}  -  Beat This! {r['fit']['bpm']} BPM, {round(100 * r['fit']['within25Ms'])}% of beats within 25 ms of a steady grid", fontsize=9, loc="left")
    ax.legend(fontsize=6, loc="upper right"); ax.tick_params(labelsize=7); ax.set_ylabel("BPM", fontsize=7)
    ax = row[1]
    ax.plot(bt, r["residualsMs"], ".", ms=2, color="#2a6df4")
    ax.axhspan(-25, 25, color="#1d8a4a", alpha=0.12)
    ax.set_ylim(-0.6 * 60000 / r["fit"]["bpm"], 0.6 * 60000 / r["fit"]["bpm"]); ax.set_xlim(0, r["seconds"])
    ax.set_title("beat minus nearest steady grid line (ms)", fontsize=8, loc="left"); ax.tick_params(labelsize=7)
axes[-1][0].set_xlabel("seconds", fontsize=8); axes[-1][1].set_xlabel("seconds", fontsize=8)
fig.tight_layout()
fig.savefig(sys.argv[1], dpi=80)
print("wrote", sys.argv[1])
