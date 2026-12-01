"""The command line, on a hand-written RunResult."""
import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
import synth

ROOT = Path(__file__).resolve().parents[3]


def run_result(songs, cache):
    tl = synth.timeline(synth.clip(songs["clicktone"], 0.0, 0.0, 6.0, rate=1.02))
    prev = synth.timeline(synth.clip(songs["pure"], 0.0, 0.0, 4.0))
    index = json.loads((cache / "analysis" / "index.json").read_text())
    loc = {"file": "mixes/test.ts", "line": 3, "col": 7}
    return {
        "version": 1, "file": "mixes/test.ts", "ranAt": "2026-12-01T00:00:00Z", "ok": True, "diagnostics": [],
        "nodes": [{"id": 10, "kind": "file", "loc": loc, "stack": [loc], "songs": [], "info": {"seconds": 6}},
                  {"id": 11, "kind": "preview", "loc": {"file": "mixes/test.ts", "line": 9, "col": 3}, "stack": [], "songs": [], "info": {"seconds": 4}}],
        "exports": [{"name": "default", "nodeId": 10, "loc": loc, "timeline": tl}],
        "previews": [{"name": "intro", "nodeId": 11, "loc": loc, "timeline": prev, "from": 1.0, "to": 2.5}],
        "songs": {p: {"hash": v["hash"], "seconds": 10, "bpm": 120, "key": "A", "camelot": "11B"} for p, v in index.items()},
    }


def cli(args, cache):
    env = dict(os.environ, MIXIDE_CACHE=str(cache), PYTHONPATH=str(ROOT / "packages" / "render"))
    return subprocess.run([sys.executable, "-m", "mixide_render", *args], capture_output=True, text=True, env=env, cwd=ROOT)


def test_cli_renders_an_export_range_with_progress(cache, songs, tmp_path):
    c, _ = cache
    rr = tmp_path / "run.json"
    rr.write_text(json.dumps(run_result(songs, c)))
    out = tmp_path / "out.wav"
    r = cli([str(rr), "-o", str(out), "--from", "1", "--to", "4"], c)
    assert r.returncode == 0, r.stderr
    events = [json.loads(line) for line in r.stdout.splitlines()]
    prog = [e for e in events if e["event"] == "progress"]
    assert prog and prog[-1]["done"] == prog[-1]["total"] and all(e["done"] <= e["total"] for e in prog)
    done = events[-1]
    assert done["event"] == "done" and done["seconds"] == 3.0 and done["speed"] > 0
    assert set(done["cache"]) == {"hits", "misses", "copies"}
    info = sf.info(str(out))
    assert (info.samplerate, info.channels, info.frames, info.subtype) == (44100, 2, 3 * 44100, "PCM_16")
    assert "x real time" in r.stderr


def test_cli_preview_uses_its_bookmark_and_float_output(cache, songs, tmp_path):
    c, _ = cache
    rr = tmp_path / "run.json"
    rr.write_text(json.dumps(run_result(songs, c)))
    out = tmp_path / "p.wav"
    r = cli([str(rr), "-o", str(out), "--preview", "intro", "--format", "float", "--quiet"], c)
    assert r.returncode == 0, r.stderr
    y, sr = sf.read(str(out))
    assert len(y) == int(1.5 * 44100) and sf.info(str(out)).subtype == "FLOAT"
    assert len(r.stdout.splitlines()) == 1  # --quiet: only the final line


def test_cli_errors_are_json_and_exit_1(cache, songs, tmp_path):
    c, _ = cache
    rr = tmp_path / "run.json"
    rr.write_text(json.dumps(run_result(songs, c)))
    r = cli([str(rr), "-o", str(tmp_path / "x.wav"), "--export", "nope"], c)
    assert r.returncode == 1
    ev = json.loads(r.stdout.splitlines()[-1])
    assert ev["event"] == "error" and "no export named 'nope'" in ev["message"]
    assert not (tmp_path / "x.wav").exists()


def test_cli_bare_timeline_with_song_table(cache, songs, tmp_path):
    c, _ = cache
    tl = synth.timeline(synth.clip(songs["pure"], 0.5, 0.0, 2.0))
    p = tmp_path / "tl.json"
    p.write_text(json.dumps(tl))
    r = cli([str(p), "-o", str(tmp_path / "t.wav"), "--stretcher", "varispeed"], c)
    assert r.returncode == 0, r.stderr
    y, _ = sf.read(str(tmp_path / "t.wav"))
    assert np.max(np.abs(y[:int(0.5 * 44100)])) == 0 and np.max(np.abs(y[int(0.6 * 44100):])) > 0.1
