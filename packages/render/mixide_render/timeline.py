"""Reading the input: a Timeline, or a RunResult plus a choice of export / preview / node, and the song table."""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

from . import RenderError


@dataclass
class Input:
    timeline: dict
    #: song path -> content hash
    songs: dict[str, str]
    #: node id -> "file:line:col", when the input was a RunResult
    locs: dict[int, str] = field(default_factory=dict)
    #: a preview's bookmarked range, used when --from/--to are not given
    default_range: tuple[Optional[float], Optional[float]] = (None, None)
    label: str = "timeline"


def _loc_str(loc: Any) -> Optional[str]:
    if not isinstance(loc, dict) or "file" not in loc:
        return None
    s = f"{loc['file']}:{loc.get('line', '?')}:{loc.get('col', '?')}"
    return s + (f" (in {loc['fn']})" if loc.get("fn") else "")


def load(path: Path, export: Optional[str] = None, node: Optional[int] = None, preview: Optional[str] = None,
         songs_file: Optional[Path] = None, cache: Optional[Path] = None) -> Input:
    try:
        doc = json.loads(Path(path).read_text())
    except FileNotFoundError:
        raise RenderError(f"input file not found: {path}")
    except json.JSONDecodeError as e:
        raise RenderError(f"{path} is not JSON: {e}")
    if isinstance(doc, dict) and "root" in doc and "seconds" in doc:
        if export is not None or node is not None or preview is not None:
            raise RenderError(f"{path} is a single Timeline; --export, --node and --preview only apply to a RunResult")
        inp = Input(timeline=doc, songs={}, label=str(path))
    elif isinstance(doc, dict) and "exports" in doc and "nodes" in doc:
        inp = _from_run(doc, path, export, node, preview)
    else:
        raise RenderError(f"{path} is neither a Timeline (with root and seconds) nor a RunResult (with nodes and exports)")
    if songs_file is not None:
        inp.songs.update(_read_song_table(Path(songs_file)))
    if cache is not None:
        index = cache / "analysis" / "index.json"
        if index.exists():
            for p, v in json.loads(index.read_text()).items():
                inp.songs.setdefault(p, v["hash"] if isinstance(v, dict) else v)
    return inp


def _read_song_table(p: Path) -> dict[str, str]:
    doc = json.loads(p.read_text())
    if "songs" in doc and isinstance(doc["songs"], dict):
        doc = doc["songs"]
    return {k: (v["hash"] if isinstance(v, dict) else v) for k, v in doc.items()}


def _from_run(run: dict, path: Path, export: Optional[str], node: Optional[int], preview: Optional[str]) -> Input:
    locs = {n["id"]: s for n in run.get("nodes", []) if (s := _loc_str(n.get("loc")))}
    songs = {p: v["hash"] for p, v in run.get("songs", {}).items()}
    exports, previews = run.get("exports", []), run.get("previews", [])
    chosen = sum(x is not None for x in (export, node, preview))
    if chosen > 1:
        raise RenderError("give only one of --export, --node and --preview")
    if not run.get("ok", True):
        err = run.get("error") or {}
        where = _loc_str(err.get("loc"))
        # Rendering a partial run would play something other than what the file says; refuse.
        raise RenderError(f"{path}: the mix file threw" + (f" at {where}" if where else "") + f": {err.get('message', 'unknown error')}")
    if preview is not None:
        for p in previews:
            if p["name"] == preview:
                return Input(p["timeline"], songs, locs, (p.get("from"), p.get("to")), f"preview {preview!r}")
        raise RenderError(f"no preview named {preview!r}; previews: {', '.join(repr(p['name']) for p in previews) or 'none'}")
    if node is not None:
        for e in exports:
            if e["nodeId"] == node:
                return Input(e["timeline"], songs, locs, label=f"export {e['name']!r} (node {node})")
        for p in previews:
            if p["nodeId"] == node:
                return Input(p["timeline"], songs, locs, (p.get("from"), p.get("to")), f"preview {p['name']!r} (node {node})")
        raise RenderError(f"node {node} is not an export or a preview of this run, so it has no resolved timeline "
                          f"(exports: {', '.join(str(e['nodeId']) for e in exports) or 'none'}; "
                          f"previews: {', '.join(str(p['nodeId']) for p in previews) or 'none'})")
    if not exports:
        raise RenderError(f"{path} has no exports to render")
    name = export if export is not None else "default"
    for e in exports:
        if e["name"] == name:
            return Input(e["timeline"], songs, locs, label=f"export {name!r}")
    if export is None and len(exports) == 1:
        e = exports[0]
        return Input(e["timeline"], songs, locs, label=f"export {e['name']!r}")
    raise RenderError(f"no export named {name!r}; exports: {', '.join(repr(e['name']) for e in exports)}")


class Where:
    """Names positions in the mix file for error messages."""

    def __init__(self, locs: dict[int, str]):
        self.locs = locs

    def node(self, node_id: Optional[int]) -> str:
        if node_id is None:
            return "unknown position"
        loc = self.locs.get(node_id)
        return f"{loc} (node {node_id})" if loc else f"node {node_id} (no position: render a RunResult to get file:line:col)"

    def clip(self, clip: dict) -> str:
        return f"clip {clip.get('id')!r} of {clip.get('song')!r}, made at {self.node((clip.get('chain') or [clip.get('laneNodeId')])[0])}"
