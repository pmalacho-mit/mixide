"""Spike 4: listening files for the author. Never committed; written under $MIXIDE_CACHE.

    $MIXIDE_CACHE/venv/bin/python spikes/analysis/render_checks.py

  beats/  per song: the first 30 s, 30 s from the middle and the last 30 s, with a click on every
          beat Beat This! detected and a higher, longer click on each detected bar 1. Where the
          tempo estimators disagree, the middle excerpt also with the second estimator's beats.
  keys/   per song: 20 s from the middle with a quiet sustained chord of each detected key under it.
          When the detectors disagree there is one file per distinct key, labelled blind.
Each folder gets a manifest.json that the spike's page (spikes/sound) shows as a listening set."""
import glob, json, os, re, sys
import numpy as np, soundfile as sf

sys.path.insert(0, os.path.dirname(__file__))
from keys import NOTES

CACHE = os.environ["MIXIDE_CACHE"]
A = os.path.join(CACHE, "spike01", "analysis")
WAV = os.path.join(CACHE, "spike01", "wav")
LISTEN = os.path.join(CACHE, "spike01", "listen")
SR = 44100


def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def rms_db(x):
    return 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-12)


def at_rms(x, db):
    return x * 10 ** ((db - rms_db(x)) / 20)


def fade(x, ms=20):
    n = int(SR * ms / 1000)
    r = np.linspace(0, 1, n)[:, None]
    x[:n] *= r
    x[-n:] *= r[::-1]
    return x


def click(freqs, ms, level):
    n = int(SR * ms / 1000)
    t = np.arange(n) / SR
    y = sum(np.sin(2 * np.pi * f * t) for f in freqs) / len(freqs)
    return (y * np.exp(-t / (ms / 1000 / 5)) * level).astype(np.float32)


BEAT = click([1000], 30, 0.35)
BAR1 = click([2000, 3000], 60, 0.6)


def with_clicks(seg, lo, beats, bar1s):
    out = at_rms(seg.copy(), -21)
    for t, is_bar in [(b, False) for b in beats] + [(b, True) for b in bar1s]:
        if not lo <= t < lo + len(seg) / SR:
            continue
        c = BAR1 if is_bar else BEAT
        s = int((t - lo) * SR)
        e = min(len(out), s + len(c))
        out[s:e] += c[: e - s, None]
    return np.clip(fade(out), -1, 1)


def chord(key, seconds):
    """A soft sustained triad: root in octave 3 plus third, fifth and the octave."""
    minor = key.endswith("m")
    root = NOTES.index(key.rstrip("m"))
    f_root = 130.81 * 2 ** (root / 12)  # C3
    t = np.arange(int(seconds * SR)) / SR
    y = np.zeros_like(t)
    for semis in (0, 3 if minor else 4, 7, 12):
        f = f_root * 2 ** (semis / 12)
        for h, a in ((1, 1.0), (2, 0.35), (3, 0.15)):
            y += a * np.sin(2 * np.pi * f * h * t) + a * 0.5 * np.sin(2 * np.pi * f * h * 1.003 * t)
    env = np.minimum(1, t / 1.5) * np.minimum(1, (seconds - t) / 1.5)
    return (y * env).astype(np.float32)


def excerpts(dur):
    mid = dur / 2 - 15
    return [("start", "first 30 s", 0.0), ("middle", f"30 s from {int(mid // 60)}:{int(mid % 60):02d}", mid), ("end", "last 30 s", max(0.0, dur - 30))]


def worker_analysis(name):
    """analysis.json from brief 02's worker for a song name, or None."""
    idx = os.path.join(CACHE, "analysis", "index.json")
    if not os.path.exists(idx):
        return None
    index = json.load(open(idx))
    for path, e in index.items():
        if os.path.splitext(os.path.basename(path))[0] == name:
            p = os.path.join(CACHE, "analysis", e["hash"], "analysis.json")
            return json.load(open(p)) if os.path.exists(p) else None
    return None


def main():
    beats_dir, keys_dir = os.path.join(LISTEN, "beats"), os.path.join(LISTEN, "keys")
    os.makedirs(beats_dir, exist_ok=True)
    os.makedirs(keys_dir, exist_ok=True)
    beat_cases, key_cases, key_meta = [], [], {}
    for path in sorted(glob.glob(os.path.join(A, "*.beats.json"))):
        r = json.load(open(path))
        k = json.load(open(path.replace(".beats.json", ".keys.json")))
        # The grid MixIDE uses (brief 02's worker): bar 1 is the first real bar line. Falls back to
        # brief 01's raw Beat This! output when the worker has not analysed the song.
        w = worker_analysis(r["name"])
        name, s = r["name"], slug(r["name"])
        x, sr = sf.read(os.path.join(WAV, name + ".wav"), dtype="float32")
        assert sr == SR
        dur = len(x) / SR
        beats = np.array(w["grid"]["beats"] if w else r["beatThis"]["beats"])
        # bar 1 as detected: each detected downbeat, placed on its nearest detected beat
        if w:
            bar1s = np.array([w["grid"]["beats"][i] for i in w["grid"]["barStarts"]])
        else:
            bar1s = np.array(sorted({float(beats[np.argmin(np.abs(beats - d))]) for d in r["beatThis"]["downbeats"] if np.min(np.abs(beats - d)) < 0.07}))
        files = []
        for tag, label, lo in excerpts(dur):
            seg = x[int(lo * SR): int(lo * SR) + 30 * SR]
            fn = f"{s}-{tag}.wav"
            sf.write(os.path.join(beats_dir, fn), with_clicks(seg, lo, beats, bar1s), SR, subtype="PCM_16")
            files.append({"label": f"Beat This!: {label}", "path": fn})

        bt, lr, es = r["fit"]["bpm"], r["librosa"]["fitBpm"], k["essentiaTempo"]["bpm"]
        from grid import relation
        rel_lr, rel_es = relation(bt, lr)[0], relation(bt, es)[0]
        questions = [
            {"id": "onbeat", "text": "Are the Beat This! clicks on the beat?", "options": ["On the beat throughout", "On the beat in some excerpts only", "Twice as fast as the beat I'd count", "Half as fast as the beat I'd count", "Off the beat"]},
            {"id": "bar1", "text": "Is the high click on the first beat of each bar?", "options": ["Yes", "No, it's on another beat", "Sometimes", "Can't tell"]},
        ]
        disputed = rel_lr != "same" or rel_es != "same"
        if disputed:
            lo = excerpts(dur)[1][2]
            seg = x[int(lo * SR): int(lo * SR) + 30 * SR]
            fn = f"{s}-middle-librosa.wav"
            sf.write(os.path.join(beats_dir, fn), with_clicks(seg, lo, np.array(r["librosa"]["beats"]), []), SR, subtype="PCM_16")
            files.append({"label": "Second estimator (librosa), middle, no bar accent", "path": fn})
            questions.append({"id": "which", "text": "Which clicks follow the beat you would count?", "options": ["Beat This!", "Second estimator", "Both are fine", "Neither"]})
        if w:
            gr = w["grid"]
            pickup = f" after a {gr['bar1']}-beat pickup" if gr["bar1"] else ""
            note = (f"MixIDE's grid: {gr['bpm']} BPM, {'steady (snapped to one grid)' if gr['steady'] else 'drifting (the detected beats as they are)'}, "
                    f"{gr['beatsPerBar']} beats a bar, bar 1 at {gr['beats'][gr['barStarts'][0]]:.2f} s"
                    f"{pickup}. "
                    f"Other estimators: librosa {lr} ({rel_lr}), Essentia {es} ({rel_es}).")
        else:
            note = (f"Beat This! {bt} BPM ({round(100 * r['fit']['within25Ms'])}% of beats within 25 ms of one steady grid); "
                    f"librosa {lr} ({rel_lr}); Essentia {es} ({rel_es}).")
        beat_cases.append({"id": s, "title": name, "note": note, "files": files, "questions": questions})

        # keys
        if w:
            found = [(c["detector"], c["key"]) for c in w["key"]["candidates"]]
        else:
            found = [("keyfinder", k["keyfinder"]["key"]), ("essentia-edma", k["essentia"]["edma"]["key"]), ("essentia-bgate", k["essentia"]["bgate"]["key"])]
        distinct = []
        for det, key in found:
            if key != "silence" and key not in [d[1] for d in distinct]:
                distinct.append((det, key))
        lo = max(0.0, dur * 0.45)
        seg = at_rms(x[int(lo * SR): int(lo * SR) + 20 * SR].copy(), -20)
        kfiles = []
        for i, (det, key) in enumerate(distinct):
            c = chord(key, len(seg) / SR)
            c = at_rms(c, -31)  # about 11 dB under the song
            fn = f"{s}-chord{i + 1}.wav"
            sf.write(os.path.join(keys_dir, fn), np.clip(fade(seg + c[:, None]), -1, 1), SR, subtype="PCM_16")
            kfiles.append({"label": f"Chord {i + 1}", "path": fn})
            key_meta[f"{s}/chord{i + 1}"] = {"key": key, "detectors": [d for d, kk in found if kk == key]}
        if len(distinct) == 1:
            kq = [{"id": "fits", "text": "Does the chord fit the song?", "options": ["Fits", "Clashes", "Not sure"]}]
        else:
            kq = [{"id": "best", "text": "Which chord fits the song best?", "options": [f["label"] for f in kfiles] + ["They fit equally", "None fits"]}]
        key_cases.append({"id": s, "title": name, "note": f"20 s from {int(lo // 60)}:{int(lo % 60):02d}. " + ("The key detectors agree." if len(distinct) == 1 else f"The key detectors disagree: {len(distinct)} candidate chords, unlabelled on purpose."), "files": kfiles, "questions": kq})
        print(f"{name}: {len(files)} beat files, {len(kfiles)} key files", flush=True)

    json.dump({"title": "Beats", "instructions": "Each song has three 30-second excerpts with a click on every beat of MixIDE's grid; the higher, longer click is where it puts each bar's first beat (bar 1 is the first real bar line). Where the tempo estimators disagree there is a fourth file with the second estimator's clicks. Answers save as you click.", "cases": beat_cases}, open(os.path.join(beats_dir, "manifest.json"), "w"), indent=1)
    json.dump({"title": "Keys", "instructions": "Each file is 20 seconds of the song with a quiet sustained chord of a detected key underneath. Does it sit in the song or clash? Where the detectors disagree there is one file per candidate key, unlabelled.", "cases": key_cases, "meta": key_meta}, open(os.path.join(keys_dir, "manifest.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
