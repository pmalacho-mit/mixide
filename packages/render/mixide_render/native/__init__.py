"""Builds (once) and loads the Signalsmith Stretch shim with ctypes.

The shared library is compiled with g++ into $MIXIDE_CACHE/render/lib/<hash of the sources>/ the
first time it is needed, so nothing binary lives in the repository and a source change rebuilds it.
"""
from __future__ import annotations

import ctypes
import hashlib
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCES = [HERE / "signalsmith_shim.cpp", *sorted((HERE / "signalsmith").rglob("*.h"))]
CXXFLAGS = ["-O3", "-std=c++17", "-shared", "-fPIC"]

_lib = None


class BuildError(RuntimeError):
    pass


def source_hash() -> str:
    h = hashlib.sha256()
    for p in SOURCES:
        h.update(p.relative_to(HERE).as_posix().encode())
        h.update(p.read_bytes())
    h.update(" ".join(CXXFLAGS).encode())
    return h.hexdigest()[:16]


def library_path(cache_dir: Path) -> Path:
    return cache_dir / "render" / "lib" / source_hash() / "libmixide_signalsmith.so"


def build(cache_dir: Path) -> Path:
    out = library_path(cache_dir)
    if out.exists():
        return out
    cxx = os.environ.get("CXX") or shutil.which("g++") or shutil.which("c++")
    if not cxx:
        raise BuildError("the default stretcher needs a C++ compiler to build its Signalsmith shim, and none was found "
                         "(install g++, or choose --stretcher rubberband, signalsmith-py or varispeed)")
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as d:
        tmp = Path(d) / out.name
        cmd = [cxx, *CXXFLAGS, "-o", str(tmp), str(HERE / "signalsmith_shim.cpp")]
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode != 0:
            raise BuildError(f"building the Signalsmith shim failed ({' '.join(cmd)}):\n{r.stderr[-4000:]}")
        os.replace(tmp, out)
    return out


def load(cache_dir: Path):
    global _lib
    if _lib is not None:
        return _lib
    lib = ctypes.CDLL(str(build(cache_dir)))
    vp, i, f, d, fp = ctypes.c_void_p, ctypes.c_int, ctypes.c_float, ctypes.c_double, ctypes.POINTER(ctypes.c_float)
    lib.mx_create.argtypes, lib.mx_create.restype = [i, f, ctypes.c_long], vp
    lib.mx_destroy.argtypes, lib.mx_destroy.restype = [vp], None
    for name in ("mx_input_latency", "mx_output_latency", "mx_block_samples", "mx_interval_samples"):
        getattr(lib, name).argtypes, getattr(lib, name).restype = [vp], i
    lib.mx_set_transpose.argtypes, lib.mx_set_transpose.restype = [vp, f], None
    lib.mx_seek.argtypes, lib.mx_seek.restype = [vp, fp, i, i, d], None
    lib.mx_process.argtypes, lib.mx_process.restype = [vp, fp, i, i, fp, i, i], None
    _lib = lib
    return lib
