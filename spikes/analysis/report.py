"""Print the spike 4 and 5 tables as Markdown, straight from the cached analysis (no hand copying).

    $MIXIDE_CACHE/venv/bin/python spikes/analysis/report.py"""
import glob, json, os, sys
sys.path.insert(0, os.path.dirname(__file__))
import grid
from keys import relation as key_relation

CACHE = os.environ["MIXIDE_CACHE"]
A = os.path.join(CACHE, "spike01", "analysis")


def main():
    rows = [json.load(open(p)) for p in sorted(glob.glob(os.path.join(A, "*.beats.json")))]
    keys = {r["name"]: json.load(open(os.path.join(A, r["name"] + ".keys.json"))) for r in rows}

    print("### Tempo and grid\n")
    print("| Song | Length | Beat This! time | Beat This! BPM | Beats within 25 ms of one steady grid | Drift (ms) | librosa BPM | Essentia BPM | Agreement | Flag |")
    print("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |")
    for r in rows:
        k = keys[r["name"]]
        bt, lr, es = r["fit"]["bpm"], r["librosa"]["fitBpm"], k["essentiaTempo"]["bpm"]
        rl, re_ = grid.relation(bt, lr)[0], grid.relation(bt, es)[0]
        agree = "all three" if rl == re_ == "same" else f"librosa: {rl}, Essentia: {re_}"
        w = r["fit"]["within25Ms"]
        flag = []
        if "double" in (rl, re_):
            flag.append("double-time candidate")
        if "half" in (rl, re_):
            flag.append("half-time candidate")
        if rl not in ("same", "double", "half") or re_ not in ("same", "double", "half"):
            flag.append("estimators disagree")
        flag.append("steady" if w >= 0.95 else ("mostly steady" if w >= 0.85 else "not steady"))
        m, s = divmod(int(round(r["seconds"])), 60)
        print(f"| {r['name']} | {m}:{s:02d} | {r['beatThis']['seconds']} s ({r['beatThis']['speedX']}x) | {bt} | {round(100 * w)} % | {r['fit']['driftMs']:.0f} | {lr} | {es} | {agree} | {', '.join(flag)} |")

    print("\n### Bars\n")
    print("| Song | Beats per bar | Detected bar starts | On the majority phase | Bar 1 at |")
    print("| --- | ---: | ---: | ---: | ---: |")
    for r in rows:
        b = r["bars"]
        print(f"| {r['name']} | {b['beatsPerBar']} | {b['downbeatsDetected']} | {round(100 * b['phaseAgreement'])} % | {b['bar1Time']} s (beat {b['bar1BeatIndex'] + 1}) |")

    print("\n### Key\n")
    print("| Song | libkeyfinder | Essentia edma | Essentia bgate | Essentia temperley | libkeyfinder vs edma | Time (kf / edma) |")
    print("| --- | --- | --- | --- | --- | --- | --- |")
    tally = {}
    for r in rows:
        k = keys[r["name"]]
        e = k["essentia"]
        rel = k["agreement"]
        tally[rel] = tally.get(rel, 0) + 1
        print(f"| {r['name']} | {k['keyfinder']['key']} | {e['edma']['key']} ({e['edma']['strength']}) | {e['bgate']['key']} ({e['bgate']['strength']}) | {e['temperley']['key']} ({e['temperley']['strength']}) | {rel} | {k['keyfinder']['seconds']} s / {e['edma']['seconds']} s |")
    print(f"\nlibkeyfinder against Essentia edma: {tally}.")

    secs = sorted(glob.glob(os.path.join(A, "*.sections.json")))
    if secs:
        print("\n### Section by section\n")
        for p in secs:
            s = json.load(open(p))
            whole = json.load(open(os.path.join(A, s["name"] + ".beats.json")))
            print(f"**{s['name']}** (whole song: {whole['fit']['bpm']} BPM, {round(100 * whole['fit']['within25Ms'])} % within 25 ms)\n")
            print("| Section | Whole-song BPM | within 25 ms | Section alone BPM | within 25 ms | Beats per bar (whole / alone) | Beats that agree | Bar starts that agree |")
            print("| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |")
            f = lambda v, pct=False: "-" if v is None else (f"{round(100 * v)} %" if pct else f"{v}")
            for row in s["sections"]:
                w, a = row["whole"], row["alone"]
                print(f"| {row['from']:.0f}-{row['to']:.0f} s | {f(w['bpm'])} | {f(w['within25Ms'], True)} | {f(a['bpm'])} | {f(a['within25Ms'], True)} | {w['beatsPerBar'] or '-'} / {a['beatsPerBar'] or '-'} | {round(100 * row['beatsAgree'])} % | {round(100 * row['downbeatsAgree'])} % |")
            print()

    stems = os.path.join(CACHE, "spike01", "stems.jsonl")
    if os.path.exists(stems):
        print("### Stems\n")
        print("| Song | Length | Separation time | Speed | Peak memory | Stems on disk (16-bit WAV) | Stems summed minus song |")
        print("| --- | ---: | ---: | ---: | ---: | ---: | ---: |")
        for line in open(stems):
            r = json.loads(line)
            m, s = divmod(int(round(r["seconds"])), 60)
            print(f"| {r['song']} | {m}:{s:02d} | {r['separateSeconds']} s | {r['speedX']}x | {r['peakRssMB']} MB | {r['stemsDiskMB']} MB | {r['sumMinusSongDb']} dB |")


if __name__ == "__main__":
    main()
