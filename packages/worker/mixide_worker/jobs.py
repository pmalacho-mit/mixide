"""The three jobs, per song: analyze, stems, midi. Each returns a result row for the summary and
emits progress events; each raises WorkerError (or anything else) when the song fails."""
import datetime
import os
import time
from pathlib import Path

import soundfile as sf

from . import declaration, grid, keys, loudness, notes, peaks, tempo
from .decode import SAMPLE_RATE, decode
from .events import emit
from .paths import (MIDI_PARTS, PEAK_SIZES, STEM_NAMES, VERSION, WorkerError, atomic_write_bytes,
                    atomic_write_json, atomic_write_text, content_hash, index_entry, index_path, is_hash, locked,
                    read_analysis, read_json, rel, root, song_dir, update_analysis, update_index)


class Steps:
    """Times each step and announces it as a progress event."""

    def __init__(self, song, job):
        self.song, self.job, self.timings = song, job, {}

    def __call__(self, step, **extra):
        self._end()
        emit("progress", song=self.song, job=self.job, step=step, **extra)
        self._cur, self._t0 = step, time.time()
        return self

    def _end(self):
        if getattr(self, "_cur", None):
            self.timings[self._cur] = round(self.timings.get(self._cur, 0) + time.time() - self._t0, 2)
            self._cur = None

    def done(self):
        self._end()
        return self.timings


def _worker_json(h, section, data):
    """Merge diagnostics into <hash>/worker.json (not part of the cache contract)."""
    p = song_dir(h) / "worker.json"
    with locked(p):
        w = read_json(p, {})
        w[section] = data
        atomic_write_json(p, w, indent=1)


def stems_present(h) -> bool:
    return all((song_dir(h) / "stems" / f"{s}.wav").exists() for s in STEM_NAMES)


def midi_present(h) -> bool:
    d = song_dir(h)
    return (d / "notes.json").exists() and all((d / "midi" / f"{p}.mid").exists() for p in MIDI_PARTS)


def analysis_complete(h) -> bool:
    a = read_analysis(h)
    d = song_dir(h)
    return (a is not None and a.get("version") == VERSION and (d / "audio.wav").exists()
            and all((d / "peaks" / f"{n}.bin").exists() for n in PEAK_SIZES))


def write_declaration(song: Path, analysis: dict) -> Path:
    p = declaration.declaration_path(song)
    t = declaration.text(analysis, song)
    if not p.exists() or p.read_text() != t:
        atomic_write_text(p, t)
    return p


def _row(name, h, status, a=None, timings=None, reason=None):
    row = {"song": name, "hash": h, "status": status, "reason": reason, "timings": timings or {}}
    if a:
        g, k = a["grid"], a["key"]
        row.update(seconds=a["seconds"], bpm=g["bpm"], steady=g["steady"], beatsPerBar=g["beatsPerBar"],
                   bar1=g["bar1"], bars=len(g["barStarts"]), key=k["key"], agree=k["agree"],
                   lufs=a["loudness"]["integratedLufs"], tempoRelation=a["tempoCheck"]["relation"],
                   midiKey=next((c["key"] for c in k["candidates"] if c["detector"] == "midi"), None))
    return row


# ─────────────────────────────── analyze ───────────────────────────────

def analyze(path, force=False, index_of=None) -> dict:
    path = Path(path).resolve()
    name = rel(path)
    if not path.is_file():
        raise WorkerError(f"no such file: {path}")
    step = Steps(name, "analyze")
    extra = {"index": index_of[0], "of": index_of[1]} if index_of else {}
    step("hash", **extra)
    h = content_hash(path)
    d = song_dir(h)
    if not force and analysis_complete(h):
        old = read_analysis(h)
        step("declaration")
        write_declaration(path, old)
        update_index({name: index_entry(path, h)})
        step.done()
        emit("cached", song=name, hash=h)
        return _row(name, h, "cached", old)

    step("decode")
    dec = decode(path, d / "audio.wav")
    x, sr = sf.read(str(d / "audio.wav"), dtype="float32", always_2d=True)
    if sr != SAMPLE_RATE:
        raise WorkerError(f"decoded audio is {sr} Hz, expected {SAMPLE_RATE}")
    mono = x.mean(axis=1)
    seconds = len(x) / sr

    step("beats")
    beats, downbeats = tempo.detect(x, sr)

    step("grid")
    try:
        g, gdiag = grid.build(beats, downbeats, seconds)
    except ValueError as e:
        raise WorkerError(str(e))
    for w in gdiag["warnings"]:
        emit("warning", song=name, message=w)

    step("tempo-check")
    tc = tempo.check(g["bpm"], tempo.essentia_bpm(mono, sr), tempo.librosa_bpm(mono, sr))

    step("key")
    edma, strength = keys.essentia_edma(mono, sr)
    candidates = [{"detector": "essentia-edma", "key": edma, "strength": round(strength, 3)},
                  {"detector": "libkeyfinder", "key": keys.libkeyfinder(x, sr)}]

    step("loudness")
    loud = loudness.measure(x, sr)

    step("peaks")
    peaks.write(d / "peaks", peaks.compute(mono, sr))

    step("write")
    with locked(d / "analysis.json"):
        # Read what is there now, inside the lock: a stems or midi job may have finished meanwhile.
        cur = read_analysis(h) or {}
        stems_ready = bool(cur.get("stems", {}).get("ready")) and stems_present(h)
        midi_ready = bool(cur.get("midi", {}).get("ready")) and midi_present(h)
        if midi_ready:  # the notes stay valid; their per-bar profiles follow the new grid
            nd = read_json(d / "notes.json")
            nd["bars"] = notes.bar_profiles(nd["parts"], notes.bar_bounds(g, seconds))
            atomic_write_json(d / "notes.json", nd)
            candidates += [c for c in cur["key"]["candidates"] if c["detector"] == "midi"]
        a = {
            "version": VERSION,
            "file": name,
            "hash": h,
            "analyzedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "sampleRate": sr,
            "frames": len(x),
            "seconds": round(seconds, 3),
            "loudness": loud,
            "detected": {"beats": [round(float(t), 4) for t in beats], "downbeats": [round(float(t), 4) for t in downbeats]},
            "grid": g,
            "tempoCheck": tc,
            "key": keys.summarise(candidates),
            "stems": {"ready": stems_ready},
            "midi": {"ready": midi_ready},
        }
        atomic_write_json(d / "analysis.json", a)

    step("declaration")
    write_declaration(path, a)
    update_index({name: index_entry(path, h)})
    timings = step.done()
    _worker_json(h, "analyze", {"timings": timings, "decode": dec, "grid": gdiag, "at": a["analyzedAt"]})
    emit("done", song=name, job="analyze", hash=h, seconds=a["seconds"], bpm=g["bpm"], steady=g["steady"],
         key=a["key"]["key"], timings=timings)
    return _row(name, h, "analyzed", a, timings)


# ───────────────────────────── stems and midi ─────────────────────────────

def resolve(target, force_analysis=False):
    """A path or a hash -> (hash, display name). Paths are analysed first if they are not yet."""
    if is_hash(target) and not Path(target).exists():
        a = read_analysis(target)
        if a is None:
            raise WorkerError(f"no analysis in the cache for hash {target}")
        return target, a["file"]
    row = analyze(target, force=force_analysis)
    return row["hash"], row["song"]


def stems(target, force=False) -> dict:
    h, name = resolve(target)
    a = read_analysis(h)
    if not force and a["stems"]["ready"] and stems_present(h):
        emit("cached", song=name, job="stems", hash=h)
        return _row(name, h, "cached", a)
    from . import stems as separator
    step = Steps(name, "stems")
    step("load-model")
    separator.model()
    step("separate")
    info = separator.separate(song_dir(h) / "audio.wav", song_dir(h) / "stems",
                              on_piece=lambda k, n: emit("progress", song=name, job="stems", step="separate", piece=k, of=n))
    a = update_analysis(h, lambda a: a["stems"].update(ready=True))
    timings = step.done()
    _worker_json(h, "stems", {"timings": timings, **info})
    emit("done", song=name, job="stems", hash=h, timings=timings, **info)
    return _row(name, h, "separated", a, timings)


def midi(target, force=False) -> dict:
    h, name = resolve(target)
    a = read_analysis(h)
    d = song_dir(h)
    if not force and a["midi"]["ready"] and midi_present(h):
        emit("cached", song=name, job="midi", hash=h)
        return _row(name, h, "cached", a)
    if not (a["stems"]["ready"] and stems_present(h)):
        stems(h)
    from . import midi as transcriber
    step = Steps(name, "midi")
    step("load-model")
    transcriber.model()
    parts = {}
    for part in MIDI_PARTS:
        step(f"transcribe-{part}")
        src = d / "audio.wav" if part == "mix" else d / "stems" / f"{part}.wav"
        parts[part], pm = transcriber.transcribe(src, part, bpm=a["grid"]["bpm"])
        atomic_write_bytes(d / "midi" / f"{part}.mid", transcriber.midi_bytes(pm))
    step("notes")
    doc = notes.document(parts, a["grid"], a["seconds"])
    atomic_write_json(d / "notes.json", doc)
    mk = doc["key"]

    def change(a):
        cands = [c for c in a["key"]["candidates"] if c["detector"] != "midi"]
        if mk["key"]:
            cands.append({"detector": "midi", "key": mk["key"], "strength": mk["strength"]})
        a["key"] = keys.summarise(cands)
        a["midi"]["ready"] = True

    a = update_analysis(h, change)
    refresh_declarations(h)
    # The same notes under the other profile and from the mix alone, to compare in docs/results.
    alt = {"temperley": notes.key_from_notes(parts, "temperley"),
           "krumhanslMix": notes.key_from_notes(parts, "krumhansl", which=("mix",)),
           "noteCounts": {p: len(n) for p, n in parts.items()}}
    timings = step.done()
    _worker_json(h, "midi", {"timings": timings, "key": mk, **alt})
    emit("done", song=name, job="midi", hash=h, key=mk, timings=timings)
    return _row(name, h, "transcribed", a, timings)


def refresh_declarations(h):
    """Rewrite the declaration of every song file in the index with this hash, from its current
    analysis (the hover lists the key candidates, which the midi job adds to)."""
    a = read_analysis(h)
    for name, entry in (read_json(index_path(), {}) or {}).items():
        p = Path(name) if os.path.isabs(name) else root() / name
        if entry.get("hash") == h and p.exists():
            write_declaration(p, a)
