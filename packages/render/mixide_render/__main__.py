"""Command line: render a Timeline (or one timeline of a RunResult) to WAV.

    PYTHONPATH=packages/render $MIXIDE_CACHE/venv/bin/python -m mixide_render run.json -o out.wav [options]

stdout carries one JSON object per line for the engine ({"event": "progress", ...}, then "done" or
"error"); stderr carries the same in words. Exit status 0 on success, 1 on a render error, 2 on bad
arguments.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

from . import SR, RenderError, cache_dir


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m mixide_render", description="Render a MixIDE Timeline to WAV.")
    ap.add_argument("input", type=Path, help="a Timeline JSON, or a RunResult JSON (then pick with --export, --preview or --node)")
    ap.add_argument("-o", "--output", type=Path, required=True, help="WAV file to write")
    pick = ap.add_mutually_exclusive_group()
    pick.add_argument("--export", help="RunResult: render this export's timeline (default: the default export)")
    pick.add_argument("--preview", help="RunResult: render this preview's timeline, over its bookmarked range unless --from/--to say otherwise")
    pick.add_argument("--node", type=int, help="RunResult: render the export or preview whose nodeId is this")
    ap.add_argument("--from", dest="t_from", type=float, help="start of the range, in mix seconds")
    ap.add_argument("--to", dest="t_to", type=float, help="end of the range (exclusive), in mix seconds")
    ap.add_argument("--stretcher", default="signalsmith", choices=["signalsmith", "signalsmith-py", "rubberband", "varispeed"])
    ap.add_argument("--format", default="pcm16", choices=["pcm16", "float"], help="WAV sample format (default pcm16)")
    ap.add_argument("--songs", type=Path, help="song table for a bare Timeline: JSON {path: hash} or {path: {hash}} (a RunResult's songs work too)")
    ap.add_argument("--ceiling", type=float, default=-1.0, help="master limiter ceiling in dBFS (default -1)")
    ap.add_argument("--jobs", type=int, default=min(4, os.cpu_count() or 1), help="clips stretched in parallel (default: up to 4)")
    ap.add_argument("--no-cache", action="store_true", help="neither read nor write $MIXIDE_CACHE/render")
    ap.add_argument("--quiet", action="store_true", help="no progress events, only the final line")
    args = ap.parse_args(argv)

    def emit(ev: dict):
        if args.quiet and ev.get("event") == "progress":
            return
        print(json.dumps(ev), flush=True)

    if args.ceiling > 0:
        ap.error("--ceiling must be at most 0 dBFS")
    t_start = time.perf_counter()
    try:
        cache = cache_dir()
        from .render import Renderer
        from .timeline import load
        inp = load(args.input, export=args.export, node=args.node, preview=args.preview, songs_file=args.songs, cache=cache)
        t_from = args.t_from if args.t_from is not None else inp.default_range[0]
        t_to = args.t_to if args.t_to is not None else inp.default_range[1]
        r = Renderer(inp, cache, stretcher=args.stretcher, use_cache=not args.no_cache, jobs=args.jobs, emit=emit)
        y = r.render(t_from, t_to, ceiling_db=args.ceiling)
        _warn_if_in_repo(args.output)
        import soundfile as sf
        args.output.parent.mkdir(parents=True, exist_ok=True)
        sf.write(str(args.output), y.T, SR, subtype="PCM_16" if args.format == "pcm16" else "FLOAT")
    except RenderError as e:
        emit({"event": "error", "message": str(e)})
        print(f"mixide_render: error: {e}", file=sys.stderr)
        return 1
    except Exception as e:  # a bug, not a bad request: still tell the engine, with the traceback on stderr
        import traceback
        traceback.print_exc()
        emit({"event": "error", "message": f"internal error: {type(e).__name__}: {e}", "internal": True})
        return 1
    wall = time.perf_counter() - t_start
    secs = y.shape[1] / SR
    s = r.stats
    done = {
        "event": "done", "output": str(args.output), "label": inp.label, "stretcher": args.stretcher,
        "from": t_from or 0.0, "seconds": round(secs, 3), "wallSeconds": round(wall, 3),
        "speed": round(secs / wall, 2) if wall > 0 else None,
        "cache": {"hits": s.hits, "misses": s.misses, "copies": s.copies},
        "stretch": {"seconds": round(s.stretch_seconds, 3), "wallSeconds": round(s.stretch_wall, 3),
                    "speed": round(s.stretch_seconds / s.stretch_wall, 1) if s.stretch_wall > 0 else None},
        "effectsWallSeconds": round(s.effects_wall, 3), "masterWallSeconds": round(s.master_wall, 3),
        "limiterMaxReductionDb": round(-s.min_gain_db, 2),
    }
    emit(done)
    print(f"mixide_render: {inp.label}: {secs:.2f} s of audio in {wall:.2f} s ({done['speed']}x real time); "
          f"stretch cache {s.hits} hit, {s.misses} miss, {s.copies} without stretching; "
          f"limiter reduced up to {done['limiterMaxReductionDb']} dB -> {args.output}", file=sys.stderr)
    return 0


def _warn_if_in_repo(out: Path):
    p = out.resolve()
    for parent in [p.parent, *p.parents]:
        if (parent / ".git").exists():
            print(f"mixide_render: warning: {out} is inside the repository {parent}; rendered audio must never be committed",
                  file=sys.stderr)
            return


if __name__ == "__main__":
    sys.exit(main())
