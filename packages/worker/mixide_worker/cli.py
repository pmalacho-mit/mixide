"""Command line: python -m mixide_worker analyze|stems|midi|all [paths or hashes…] [--force]

stdout carries one JSON object per line (events for the engine); the summary table and anything
libraries print go to stderr. Exit status 1 when any song failed."""
import argparse
import sys
import time
import traceback
from pathlib import Path

from . import jobs
from .events import claim_stdout, emit, say
from .paths import WorkerError, default_songs, is_hash, rel, update_index


def expand(targets, allow_hash=False):
    """Files and hashes as given; directories become the song files in them; nothing means songs/."""
    if not targets:
        return [str(p) for p in default_songs()], True
    out = []
    for t in targets:
        p = Path(t)
        if p.is_dir():
            out += [str(f) for f in sorted(p.iterdir()) if f.is_file() and not f.name.startswith(".")
                    and not (".d." in f.name and f.name.endswith(".ts"))]
        elif allow_hash and is_hash(t) and not p.exists():
            out.append(t)
        else:
            out.append(t)
    return out, False


def run(job, targets, force, label):
    rows = []
    for i, t in enumerate(targets):
        name = t if is_hash(t) else rel(t)
        t0 = time.time()
        try:
            if job == "analyze":
                row = jobs.analyze(t, force=force, index_of=(i + 1, len(targets)))
            else:
                row = getattr(jobs, job)(t, force=force)
        except WorkerError as e:
            row = {"song": name, "status": "failed", "reason": str(e)}
        except Exception as e:  # noqa: BLE001 - one song failing must not stop the scan
            traceback.print_exc(file=sys.stderr)
            row = {"song": name, "status": "failed", "reason": f"{type(e).__name__}: {e}"}
        row["wall"] = round(time.time() - t0, 1)
        row["job"] = label
        if row["status"] == "failed":
            emit("failed", song=row["song"], job=label, reason=row["reason"])
        rows.append(row)
    return rows


def table(rows) -> str:
    head = f"{'job':8s} {'song':44s} {'status':11s} {'time':>7s} {'length':>7s} {'BPM':>8s} {'steady':>6s} {'bar1':>4s} {'bars':>4s} {'key':>4s} {'agree':>5s} {'midi':>4s} {'LUFS':>6s} {'tempo':>6s}"
    lines = [head, "-" * len(head)]
    for r in rows:
        if r["status"] == "failed":
            lines.append(f"{r['job']:8s} {r['song'][:44]:44s} {'FAILED':11s} {r['wall']:7.1f}  {r['reason']}")
            continue
        g = lambda k, f="{}": f.format(r[k]) if r.get(k) is not None else "-"  # noqa: E731
        length = f"{int(r['seconds'] // 60)}:{int(r['seconds'] % 60):02d}" if r.get("seconds") else "-"
        lines.append(f"{r['job']:8s} {r['song'][:44]:44s} {r['status']:11s} {r['wall']:7.1f} {length:>7s} {g('bpm', '{:.3f}'):>8s} "
                     f"{('yes' if r.get('steady') else 'no'):>6s} {g('bar1'):>4s} {g('bars'):>4s} {g('key'):>4s} "
                     f"{('yes' if r.get('agree') else 'no'):>5s} {g('midiKey'):>4s} {g('lufs', '{:.1f}'):>6s} {g('tempoRelation'):>6s}")
    return "\n".join(lines)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m mixide_worker", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)
    for name, help_ in (("analyze", "decode, beats, bar grid, key, loudness, peaks, typed declaration"),
                        ("stems", "HT-Demucs stems (analyses first if needed); kept once made"),
                        ("midi", "basic-pitch notes for bass, other, vocals and the mix (makes stems first if needed)"),
                        ("all", "analyze, then stems, then midi"),
                        ("declare", "rewrite the typed declarations from the cache (after cue points change)")):
        p = sub.add_parser(name, help=help_)
        p.add_argument("targets", nargs="*", help="song files or directories (stems and midi also take hashes); default: songs/")
        p.add_argument("--force", action="store_true", help="redo the work even if the cache has it")
    args = ap.parse_args(argv)
    claim_stdout()
    t0 = time.time()
    try:
        targets, whole_dir = expand(args.targets, allow_hash=args.command in ("stems", "midi"))
    except WorkerError as e:
        emit("failed", job=args.command, reason=str(e))
        say(f"FAILED: {e}")
        return 1
    if args.command == "declare":
        from .jobs import write_declaration
        from .paths import read_json, song_dir, index_path, rel
        index = read_json(index_path(), {})
        written = 0
        for t in targets:
            entry = index.get(rel(t))
            a = read_json(song_dir(entry["hash"]) / "analysis.json", None) if entry else None
            if a is None:
                say(f"skipped (not analysed): {rel(t)}")
                continue
            write_declaration(Path(t), a)
            written += 1
        emit("summary", command="declare", songs=written)
        say(f"{written} declaration(s) written")
        return 0
    emit("start", command=args.command, songs=len(targets))
    rows = []
    if args.command in ("analyze", "all"):
        rows += run("analyze", targets, args.force, "analyze")
        if whole_dir:
            update_index({}, prune_missing=True)
    if args.command == "all":
        ok = [t for t, r in zip(targets, rows) if r["status"] != "failed"]
        rows += run("stems", ok, args.force, "stems")
        ok = [t for t, r in zip(ok, rows[len(targets):]) if r["status"] != "failed"]
        rows += run("midi", ok, args.force, "midi")
    elif args.command in ("stems", "midi"):
        rows += run(args.command, targets, args.force, args.command)
    failed = [r for r in rows if r["status"] == "failed"]
    emit("summary", command=args.command, songs=len(targets), failed=len(failed), seconds=round(time.time() - t0, 1),
         rows=[{k: v for k, v in r.items() if k != "timings"} | {"timings": r.get("timings", {})} for r in rows])
    say("\n" + table(rows))
    say(f"\n{len(rows) - len(failed)} of {len(rows)} ok, {len(failed)} failed, {time.time() - t0:.1f} s")
    return 1 if failed else 0
