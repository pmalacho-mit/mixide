"""Spike 4: key with two detectors (libkeyfinder and Essentia), plus Essentia's tempo as a third
tempo opinion.

    $MIXIDE_CACHE/venv/bin/python spikes/analysis/keys.py [wav ...]

Writes $MIXIDE_CACHE/spike01/analysis/<name>.keys.json and prints a table."""
import json, os, sys, time, glob, subprocess, warnings
import numpy as np, soundfile as sf

warnings.filterwarnings("ignore")
CACHE = os.environ["MIXIDE_CACHE"]
WAV = os.path.join(CACHE, "spike01", "wav")
OUT = os.path.join(CACHE, "spike01", "analysis")
KEYFINDER = os.path.join(CACHE, "opt", "keyfinder", "keyfinder_cli")
NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLATS = {"Db": "C#", "Eb": "D#", "Gb": "F#", "Ab": "G#", "Bb": "A#"}
# Camelot: minor keys are A, major keys B. 8B = C major, 8A = A minor.
CAMELOT_MAJOR = {"B": 1, "F#": 2, "C#": 3, "G#": 4, "D#": 5, "A#": 6, "F": 7, "C": 8, "G": 9, "D": 10, "A": 11, "E": 12}


def norm(key):
    """'Eb' + 'minor' style or 'A#m' style -> MixIDE notation ('D#m')."""
    minor = key.endswith("m")
    root = key[:-1] if minor else key
    return FLATS.get(root, root) + ("m" if minor else "")


def camelot(key):
    minor = key.endswith("m")
    root = key[:-1] if minor else key
    if minor:  # relative major is 3 semitones up
        rel = NOTES[(NOTES.index(root) + 3) % 12]
        return f"{CAMELOT_MAJOR[rel]}A"
    return f"{CAMELOT_MAJOR[root]}B"


def relation(a, b):
    """How two keys relate: same, relative (Am/C), parallel (Am/A), fifth (Camelot neighbour), other."""
    if a == b:
        return "same"
    ca, cb = camelot(a), camelot(b)
    na, nb = int(ca[:-1]), int(cb[:-1])
    if na == nb:
        return "relative"
    if a.rstrip("m") == b.rstrip("m"):
        return "parallel"
    if ca[-1] == cb[-1] and (abs(na - nb) % 12 in (1, 11)):
        return "fifth"
    return "other"


def analyse(path):
    import essentia.standard as es
    name = os.path.splitext(os.path.basename(path))[0]
    x, sr = sf.read(path, dtype="float32")
    mono = x.mean(axis=1).astype(np.float32)
    out = {"name": name}

    t0 = time.time()
    kf = subprocess.run([KEYFINDER, str(sr)], input=x.astype("<f4").tobytes(), capture_output=True, check=True).stdout.decode().strip()
    out["keyfinder"] = {"key": kf, "seconds": round(time.time() - t0, 2)}

    out["essentia"] = {}
    for prof in ("edma", "bgate", "temperley"):
        t0 = time.time()
        k, scale, strength = es.KeyExtractor(profileType=prof, sampleRate=sr)(mono)
        key = norm(k + ("m" if scale == "minor" else ""))
        out["essentia"][prof] = {"key": key, "strength": round(float(strength), 3), "seconds": round(time.time() - t0, 2)}

    t0 = time.time()
    mono44 = mono if sr == 44100 else es.Resample(inputSampleRate=sr, outputSampleRate=44100)(mono)
    bpm, ticks, conf, *_ = es.RhythmExtractor2013(method="multifeature")(mono44)
    out["essentiaTempo"] = {"bpm": round(float(bpm), 2), "confidence": round(float(conf), 2), "seconds": round(time.time() - t0, 2)}

    a, b = out["keyfinder"]["key"], out["essentia"]["edma"]["key"]
    out["agreement"] = relation(a, b) if "silence" not in (a, b) else "silence"
    with open(os.path.join(OUT, name + ".keys.json"), "w") as f:
        json.dump(out, f, indent=1)
    return out


def main():
    paths = sys.argv[1:] or sorted(glob.glob(os.path.join(WAV, "*.wav")))
    print(f"{'song':44s} {'keyfinder':>9s} {'edma':>11s} {'bgate':>11s} {'temperley':>11s} {'kf vs edma':>10s} {'ess. BPM':>8s} {'conf':>5s}")
    for p in paths:
        r = analyse(p)
        e = r["essentia"]
        fmt = lambda d: f"{d['key']}({d['strength']:.2f})"
        print(f"{r['name'][:44]:44s} {r['keyfinder']['key']:>9s} {fmt(e['edma']):>11s} {fmt(e['bgate']):>11s} {fmt(e['temperley']):>11s} {r['agreement']:>10s} "
              f"{r['essentiaTempo']['bpm']:8.2f} {r['essentiaTempo']['confidence']:5.2f}", flush=True)


if __name__ == "__main__":
    main()
