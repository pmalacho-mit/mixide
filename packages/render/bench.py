"""Speed of the renderer on a 3-minute synthetic two-clip timeline, through the command line.

    PYTHONPATH=packages/render $MIXIDE_CACHE/venv/bin/python packages/render/bench.py

Makes two synthetic songs (clicks over a tone, 120 and 126 BPM, 200 s each) in a temporary analysis
cache under $MIXIDE_CACHE/tmp, writes a timeline in which both play at 124 BPM with a 20 s blend
(gain fades, a high-pass sweep, an eq3 cut, a reverb on the bus), and renders it with each stretcher:
cold (empty render cache), warm (same timeline), after changing one gain keyframe, and a 10 s range.
Prints a Markdown table. Never writes into the repository; deletes its files at the end."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "tests"))
import synth  # noqa: E402

ROOT = HERE.parents[1]


def make_timeline(a, b, fade_db=-60.0, pitch_b=1.0):
    ra, rb = 124 / 120, 124 / 126
    beat = 60 / 124
    A = synth.clip(a, 0.0, 10.0, 100.0, rate=ra, id="a", map=synth.linear_map(0.0, 10.0, 100.0, ra, beat), ctl=synth.controls(
        gain=synth.curve(0, (80.0, 0.0), (100.0, fade_db, "smooth", "beat")),
        effects=[synth.effect("highpass", name="sweep", cutoff=[(80.0, 20.0), (100.0, 1500.0, "exp", "beat")])]))
    B = synth.clip(b, 80.0, 20.0, 100.0, rate=rb, id="b", map=synth.linear_map(80.0, 20.0, 100.0, rb, beat), ctl=synth.controls(
        gain=synth.curve(0, (80.0, -24.0), (100.0, 0.0, "smooth", "beat")),
        pitch=synth.curve(0, (80.0, pitch_b)),
        effects=[synth.effect("eq3", low=[(80.0, -60.0), (92.0, 0.0)])]))
    root = synth.bus([A, B], ctl=synth.controls(effects=[synth.effect("reverb", name="room", mix=[(150.0, 0.0), (170.0, 0.3, "linear")])]))
    return synth.timeline(root)


def run(args, cache):
    # numba's compiled kernels are shared with the real cache, so no run pays the one-off compile
    env = dict(os.environ, MIXIDE_CACHE=str(cache), PYTHONPATH=str(HERE),
               NUMBA_CACHE_DIR=str(Path(os.environ["MIXIDE_CACHE"]) / "numba"))
    t0 = time.perf_counter()
    r = subprocess.run([sys.executable, "-m", "mixide_render", *args, "--quiet"], capture_output=True, text=True, env=env, cwd=ROOT)
    wall = time.perf_counter() - t0
    if r.returncode != 0:
        raise SystemExit(r.stdout + r.stderr)
    return json.loads(r.stdout.splitlines()[-1]), wall


def main():
    real = Path(os.environ["MIXIDE_CACHE"])
    base = Path(tempfile.mkdtemp(prefix="render-bench-", dir=real / "tmp" if (real / "tmp").exists() or not (real / "tmp").mkdir() else real))
    cache = base / "cache"
    try:
        ca, ba = synth.click_train(200, 120)
        a, _ = synth.write_song(cache, "bench-a", {"drums": ca, "other": synth.tone(200, 220)}, ba, 120)
        cb, bb = synth.click_train(200, 126)
        b, _ = synth.write_song(cache, "bench-b", {"drums": cb, "other": synth.tone(200, 330)}, bb, 126)
        # the shim and numba kernels are built once per cache; share them with the real cache's
        (cache / "render").mkdir(parents=True, exist_ok=True)
        if (real / "render" / "lib").exists():
            shutil.copytree(real / "render" / "lib", cache / "render" / "lib", dirs_exist_ok=True)
        rows = []
        for stretcher in ("signalsmith", "signalsmith-py", "rubberband", "varispeed"):
            pitch = 0.0 if stretcher == "varispeed" else 1.0
            tl, tl2 = base / f"{stretcher}.json", base / f"{stretcher}-gain.json"
            tl.write_text(json.dumps(make_timeline(a, b, pitch_b=pitch)))
            tl2.write_text(json.dumps(make_timeline(a, b, fade_db=-40.0, pitch_b=pitch)))
            out = base / "out.wav"
            shutil.rmtree(cache / "render" / "stretch", ignore_errors=True)
            cold, cold_wall = run([str(tl), "-o", str(out), "--stretcher", stretcher], cache)
            warm, warm_wall = run([str(tl), "-o", str(out), "--stretcher", stretcher], cache)
            gain, gain_wall = run([str(tl2), "-o", str(out), "--stretcher", stretcher], cache)
            rng, rng_wall = run([str(tl2), "-o", str(out), "--stretcher", stretcher, "--from", "85", "--to", "95"], cache)
            rows.append((stretcher, cold, cold_wall, warm, warm_wall, gain, gain_wall, rng, rng_wall))
            print(f"{stretcher}: cold {cold_wall:.2f} s, warm {warm_wall:.2f} s (of which effects {warm['effectsWallSeconds']:.2f} s, "
                  f"limiter {warm['masterWallSeconds']:.2f} s), gain change {gain_wall:.2f} s, range {rng_wall:.2f} s", file=sys.stderr)
        secs = rows[0][1]["seconds"]
        print(f"\n{secs:.0f} s timeline, two clips of 100 s each (stretched 124/120 and 124/126, clip b pitched +1 st except under varispeed), "
              f"{os.cpu_count()} cores. Wall time of the whole command (process start included); x real time = audio seconds / wall seconds.\n")
        print("| Stretcher | Cold: wall (x real time) | Stretch only (x real time) | Warm, same timeline | One gain keyframe changed | 10 s range, warm | Cache hits warm / after gain change |")
        print("| --- | ---: | ---: | ---: | ---: | ---: | --- |")
        for s, c, cw, w, ww, g, gw, r, rw in rows:
            print(f"| {s} | {cw:.2f} s ({secs / cw:.0f}x) | {c['stretch']['wallSeconds']:.2f} s ({c['stretch']['speed']:.0f}x) | "
                  f"{ww:.2f} s ({secs / ww:.0f}x) | {gw:.2f} s ({secs / gw:.0f}x) | {rw:.2f} s | {w['cache']['hits']}/{w['cache']['misses']} miss, "
                  f"{g['cache']['hits']}/{g['cache']['misses']} miss |")
    finally:
        shutil.rmtree(base, ignore_errors=True)


if __name__ == "__main__":
    main()
