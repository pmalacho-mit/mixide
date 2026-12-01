"""Where things live: the repository, the cache, each song's cache directory, and the index.

Every file the worker writes is written whole to a temporary name and then renamed, and the
two files several processes may update (index.json and a song's analysis.json) are changed
under a lock, so an engine reading the cache never sees half a file."""
import contextlib
import fcntl
import hashlib
import json
import os
import tempfile
from pathlib import Path

VERSION = 1
REPO = Path(__file__).resolve().parents[3]
API_TS = REPO / "packages" / "core" / "src" / "api.ts"
PEAK_SIZES = (256, 1024, 4096, 16384)
STEM_NAMES = ("drums", "bass", "other", "vocals")
MIDI_PARTS = ("bass", "other", "vocals", "mix")


_UMASK = os.umask(0)
os.umask(_UMASK)


class WorkerError(Exception):
    """A step failed for a reason worth showing as it is: no traceback needed."""


def root() -> Path:
    """The directory song paths are relative to: the repository, unless MIXIDE_ROOT says otherwise
    (tests use a temporary one)."""
    return Path(os.environ.get("MIXIDE_ROOT") or REPO).resolve()


def cache() -> Path:
    c = os.environ.get("MIXIDE_CACHE")
    if not c:
        raise WorkerError("MIXIDE_CACHE is not set; it must name the cache directory (see AGENTS.md)")
    return Path(c)


def analysis_root() -> Path:
    return cache() / "analysis"


def song_dir(h: str) -> Path:
    return analysis_root() / h


def keyfinder_cli() -> Path:
    """libkeyfinder's command line: $MIXIDE_KEYFINDER, else $MIXIDE_CACHE/opt/keyfinder/keyfinder_cli."""
    p = os.environ.get("MIXIDE_KEYFINDER")
    return Path(p) if p else cache() / "opt" / "keyfinder" / "keyfinder_cli"


def content_hash(path) -> str:
    """First 16 hex digits of the SHA-256 of the file's bytes."""
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()[:16]


def rel(path) -> str:
    """A song's name in index.json and analysis.json: relative to root() with forward slashes when
    it is inside it, else absolute."""
    p = Path(path).resolve()
    try:
        return p.relative_to(root()).as_posix()
    except ValueError:
        return p.as_posix()


def default_songs() -> list:
    """Every file in songs/ except .gitkeep, hidden files and the generated *.d.*.ts declarations."""
    d = root() / "songs"
    if not d.is_dir():
        raise WorkerError(f"no songs directory at {d}")
    out = []
    for p in sorted(d.iterdir()):
        n = p.name
        if not p.is_file() or n.startswith(".") or (".d." in n and n.endswith(".ts")):
            continue
        out.append(p)
    return out


def is_hash(s: str) -> bool:
    return len(s) == 16 and all(c in "0123456789abcdef" for c in s)


# ── writing ──

def atomic_write_bytes(path, data: bytes) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".part")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.chmod(tmp, 0o666 & ~_UMASK)  # mkstemp makes 0600; give the file the usual mode
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(tmp)
        raise


def atomic_write_json(path, obj, indent=None) -> None:
    atomic_write_bytes(path, (json.dumps(obj, indent=indent, ensure_ascii=False) + "\n").encode())


def atomic_write_text(path, text: str) -> None:
    atomic_write_bytes(path, text.encode())


@contextlib.contextmanager
def locked(path):
    """An exclusive lock (on a hidden .<name>.lock beside it) for read-modify-write of a shared file."""
    path = Path(path)
    lock = path.with_name(f".{path.name}.lock")
    lock.parent.mkdir(parents=True, exist_ok=True)
    with open(lock, "w") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def read_json(path, default=None):
    try:
        with open(path) as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def index_path() -> Path:
    return analysis_root() / "index.json"


def update_index(entries: dict, prune_missing: bool = False) -> None:
    """Merge {relative path: {hash, size, mtimeMs}} into index.json. With prune_missing, drop entries
    whose file no longer exists (used after scanning the whole songs/ directory)."""
    p = index_path()
    with locked(p):
        index = read_json(p, {})
        index.update(entries)
        if prune_missing:
            for k in list(index):
                f = Path(k) if Path(k).is_absolute() else root() / k
                if not f.exists():
                    del index[k]
        atomic_write_json(p, dict(sorted(index.items())), indent=1)


def index_entry(path, h: str) -> dict:
    st = os.stat(path)
    return {"hash": h, "size": st.st_size, "mtimeMs": round(st.st_mtime_ns / 1e6, 3)}


def analysis_path(h: str) -> Path:
    return song_dir(h) / "analysis.json"


def read_analysis(h: str):
    return read_json(analysis_path(h))


def update_analysis(h: str, change) -> dict:
    """Apply change(analysis) to analysis.json under its lock and write it back. Returns it."""
    p = analysis_path(h)
    with locked(p):
        a = read_json(p)
        if a is None:
            raise WorkerError(f"no analysis.json for {h}; run analyze first")
        change(a)
        atomic_write_json(p, a)
    return a
