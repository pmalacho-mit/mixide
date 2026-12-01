"""End to end on synthetic songs in a temporary cache, with the real models. Marked slow.

    pytest packages/worker/tests -m slow"""
import hashlib
import json
import subprocess
import sys

import numpy as np
import pretty_midi
import pytest
import soundfile as sf

import synth
from conftest import env_for
from mixide_worker import declaration, notes
from mixide_worker.paths import PEAK_SIZES, STEM_NAMES

pytestmark = pytest.mark.slow
SR = 44100


def run(root, cache, *args):
    r = subprocess.run([sys.executable, "-m", "mixide_worker", *args], cwd=root, env=env_for(root, cache),
                       capture_output=True, text=True, timeout=900)
    events = [json.loads(line) for line in r.stdout.splitlines()]   # stdout is JSON lines and nothing else
    return r, events


def make_m4a(path, x):
    wav = path.with_suffix(".src.wav")
    sf.write(wav, x, SR)
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(wav), "-c:a", "aac", "-b:a", "192k", str(path)],
                   check=True)
    wav.unlink()
    return path


@pytest.fixture(scope="module")
def analysed(tmp_path_factory):
    """One synthetic song (124 BPM, first downbeat on the 3rd beat, A minor) and one broken file,
    analysed through the command line in a temporary root and cache."""
    base = tmp_path_factory.mktemp("e2e")
    root, cache = base / "root", base / "cache"
    (root / "songs").mkdir(parents=True)
    cache.mkdir()
    x, beats, downbeats = synth.song(bpm=124, seconds=30, key="A", minor=True, pickup=2, offset=0.5)
    song = make_m4a(root / "songs" / "Synthetic (124, Am).m4a", x)
    (root / "songs" / "broken.m4a").write_text("this is not audio\n" * 50)
    (root / "songs" / ".gitkeep").write_text("")
    r, events = run(root, cache, "analyze")
    return {"root": root, "cache": cache, "song": song, "beats": beats, "downbeats": downbeats,
            "result": r, "events": events}


def test_scan_reports_the_broken_file_by_name_and_carries_on(analysed):
    r, events = analysed["result"], analysed["events"]
    assert r.returncode == 1, r.stderr
    failed = [e for e in events if e["event"] == "failed"]
    assert [e["song"] for e in failed] == ["songs/broken.m4a"]
    assert "ffprobe cannot read it" in failed[0]["reason"]
    done = [e for e in events if e["event"] == "done"]
    assert [e["song"] for e in done] == ["songs/Synthetic (124, Am).m4a"]
    steps = [e["step"] for e in events if e["event"] == "progress" and e["song"] == done[0]["song"]]
    assert steps == ["hash", "decode", "beats", "grid", "tempo-check", "key", "loudness", "peaks", "write", "declaration"]
    assert "FAILED" in r.stderr and "songs/broken.m4a" in r.stderr     # the summary table


def test_analysis_json(analysed):
    song, cache = analysed["song"], analysed["cache"]
    h = hashlib.sha256(song.read_bytes()).hexdigest()[:16]
    d = cache / "analysis" / h
    a = json.loads((d / "analysis.json").read_text())
    assert list(a) == ["version", "file", "hash", "analyzedAt", "sampleRate", "frames", "seconds", "loudness",
                       "detected", "grid", "tempoCheck", "key", "stems", "midi"]
    assert (a["version"], a["file"], a["hash"], a["sampleRate"]) == (1, "songs/Synthetic (124, Am).m4a", h, 44100)
    assert a["frames"] == sf.info(d / "audio.wav").frames and abs(a["seconds"] - 30) < 0.05
    g = a["grid"]
    assert g["steady"] and abs(g["bpm"] - 124) < 0.1 and g["beatsPerBar"] == 4
    # bar 1 is the first real bar line: the first downbeat, 2 beats after the first beat
    assert abs(g["beats"][g["bar1"]] - analysed["downbeats"][0]) < 0.03
    assert all(t < analysed["downbeats"][0] - 0.1 for t in g["beats"][: g["bar1"]])     # the pickup
    starts = np.array(g["beats"])[g["barStarts"]]
    truth = analysed["downbeats"]
    assert len(starts) >= len(truth) - 1
    assert np.max(np.abs(starts[: len(truth)] - truth[: len(starts)])) < 0.03
    assert a["tempoCheck"]["relation"] == "same"
    assert a["key"]["key"] == "Am" and a["key"]["camelot"] == "8A" and a["key"]["agree"]
    assert [c["detector"] for c in a["key"]["candidates"]] == ["essentia-edma", "libkeyfinder"]
    assert abs(a["loudness"]["gainDb"] - (-14 - a["loudness"]["integratedLufs"])) < 0.011
    assert a["stems"] == {"ready": False} and a["midi"] == {"ready": False}
    assert len(a["detected"]["beats"]) >= 55 and a["detected"]["downbeats"]
    for n in PEAK_SIZES:
        assert (d / "peaks" / f"{n}.bin").stat().st_size == 3 * -(-a["frames"] // n)
    i = sf.info(d / "audio.wav")
    assert (i.samplerate, i.channels, i.subtype) == (44100, 2, "PCM_16")


def test_index_and_declaration(analysed):
    root, cache, song = analysed["root"], analysed["cache"], analysed["song"]
    index = json.loads((cache / "analysis" / "index.json").read_text())
    assert list(index) == ["songs/Synthetic (124, Am).m4a"]
    e = index["songs/Synthetic (124, Am).m4a"]
    assert e["size"] == song.stat().st_size and e["hash"] == hashlib.sha256(song.read_bytes()).hexdigest()[:16]
    a = json.loads((cache / "analysis" / e["hash"] / "analysis.json").read_text())
    decl = root / "songs" / "Synthetic (124, Am).d.m4a.ts"
    assert decl.read_text() == declaration.text(a, song)
    assert "— 124 BPM · Am (8A) · 0:30 */" in decl.read_text()
    assert not (root / "songs" / "broken.d.m4a.ts").exists()


def test_second_run_uses_the_cache(analysed):
    root, cache, song = analysed["root"], analysed["cache"], analysed["song"]
    r, events = run(root, cache, "analyze", str(song))
    assert r.returncode == 0, r.stderr
    assert [e["event"] for e in events if e["event"] in ("cached", "done")] == ["cached"]


def test_stems_then_midi(analysed):
    """midi on a song without stems makes them first, then transcribes four parts."""
    root, cache, song = analysed["root"], analysed["cache"], analysed["song"]
    r, events = run(root, cache, "midi", str(song))
    assert r.returncode == 0, r.stderr
    jobs = [e["job"] for e in events if e["event"] == "done"]
    assert jobs == ["stems", "midi"]
    h = hashlib.sha256(song.read_bytes()).hexdigest()[:16]
    d = cache / "analysis" / h
    a = json.loads((d / "analysis.json").read_text())
    assert a["stems"] == {"ready": True} and a["midi"] == {"ready": True}
    for s in STEM_NAMES:
        i = sf.info(d / "stems" / f"{s}.wav")
        assert (i.samplerate, i.channels, i.subtype, i.frames) == (44100, 2, "PCM_16", a["frames"])
    for part in ("bass", "other", "vocals", "mix"):
        pm = pretty_midi.PrettyMIDI(str(d / "midi" / f"{part}.mid"))
        assert pm.instruments[0].name == part
    n = json.loads((d / "notes.json").read_text())
    assert n["version"] == 1 and set(n["parts"]) == {"bass", "other", "vocals", "mix"}
    assert len(n["bars"]) == len(a["grid"]["barStarts"])
    assert n["bars"][0]["t"] == round(a["grid"]["beats"][a["grid"]["bar1"]], 4)
    assert n["key"]["key"] == "Am"
    midi = [c for c in a["key"]["candidates"] if c["detector"] == "midi"]
    assert midi == [{"detector": "midi", "key": "Am", "strength": n["key"]["strength"]}]
    # the song is a sustained A minor triad: A, C and E carry most of every bar's weight in "other"
    for bar in n["bars"][1:-1]:
        w = np.array(bar["pc"]["other"])
        assert w[[9, 0, 4]].sum() > 0.8 * w.sum()
    # stems are kept: a second run separates nothing
    r, events = run(root, cache, "stems", h)
    assert r.returncode == 0 and [e["event"] for e in events if e["event"] in ("cached", "done")] == ["cached"]


def test_reanalysis_keeps_stems_and_notes(analysed):
    root, cache, song = analysed["root"], analysed["cache"], analysed["song"]
    h = hashlib.sha256(song.read_bytes()).hexdigest()[:16]
    if not (cache / "analysis" / h / "notes.json").exists():
        pytest.skip("needs test_stems_then_midi to have run first")
    r, _ = run(root, cache, "analyze", "--force", str(song))
    assert r.returncode == 0, r.stderr
    a = json.loads((cache / "analysis" / h / "analysis.json").read_text())
    assert a["stems"]["ready"] and a["midi"]["ready"]
    assert "midi" in [c["detector"] for c in a["key"]["candidates"]]


def test_separation_in_pieces_matches_one_piece(tmp_path):
    """Long songs are separated in overlapping pieces to bound memory; the cuts must not show.

    HT-Demucs's output depends a little on where its own 7.8 s segments fall: padding a song with
    1 s of silence changes nearly empty stems by as much as cutting it into pieces does (measured
    2026-12-01). So differences are measured against the song's energy, and the windows around
    each cut must be no worse than the rest."""
    from mixide_worker import stems
    x, _, _ = synth.song(bpm=124, seconds=14, key="E", minor=False)
    wav = tmp_path / "a.wav"
    sf.write(wav, x, SR, subtype="PCM_16")
    # shifts=0: no random offset, so the two runs differ only by how the song was cut
    one = stems.separate(wav, tmp_path / "one", shifts=0)
    pieces = stems.separate(wav, tmp_path / "pieces", piece_s=5, overlap_s=1, shifts=0)
    assert one["pieces"] == 1 and pieces["pieces"] == 3
    song = np.sum(x.astype(float) ** 2)
    diff = np.zeros(len(x))
    for s in STEM_NAMES:
        a, _ = sf.read(tmp_path / "one" / f"{s}.wav")
        b, _ = sf.read(tmp_path / "pieces" / f"{s}.wav")
        assert a.shape == b.shape == x.shape
        err = 10 * np.log10(np.sum((a - b) ** 2) / song)
        assert err < -25, f"{s}: pieces differ from one piece by {err:.1f} dB of the song's energy"
        diff += np.sum((a - b) ** 2, axis=1)
    w = SR // 2
    per = diff[: len(diff) // w * w].reshape(-1, w).sum(axis=1)
    hop = int(np.ceil(len(x) / 3))
    cuts = [hop // w, 2 * hop // w]
    assert max(per[c] for c in cuts) < 4 * np.median(per), f"cuts {[per[c] for c in cuts]}, median {np.median(per)}"
    assert pieces["sumMinusSongDb"] < -15


def test_transcribed_chord_progression_per_bar(tmp_path):
    """basic-pitch on a synthetic C F G Am progression: each bar's strongest pitch classes are its chord."""
    from mixide_worker import midi
    chords = [(60, 64, 67), (65, 69, 72), (67, 71, 74), (69, 72, 76)]
    x, starts = synth.chords(chords, bpm=120, offset=0.5)
    wav = tmp_path / "chords.wav"
    sf.write(wav, x, SR)
    found, pm = midi.transcribe(wav, "other", bpm=120)
    assert found and len(midi.midi_bytes(pm)) > 0
    beats = [round(0.5 + i * 0.5, 4) for i in range(16)]
    grid = {"beats": beats, "barStarts": [0, 4, 8, 12], "beatsPerBar": 4, "bar1": 0}
    bars = notes.bar_profiles({"other": found}, notes.bar_bounds(grid, seconds=len(x) / SR))
    for bar, chord in zip(bars, chords):
        w = np.array(bar["pc"]["other"])
        top = set(np.argsort(w)[-3:])
        assert top == {p % 12 for p in chord}, f"bar at {bar['t']}: {np.round(w, 2)}"
