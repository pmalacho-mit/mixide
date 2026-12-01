"""MixIDE's interim renderer: a resolved Timeline (packages/core/src/resolved.ts) in, WAV out.

Run as `python -m mixide_render`; see packages/render/README.md.
"""
import os
from pathlib import Path

# Bumped whenever rendering changes in a way that should invalidate cached clip audio.
RENDER_VERSION = "1"
SR = 44100


def cache_dir() -> Path:
    d = os.environ.get("MIXIDE_CACHE")
    if not d:
        raise RenderError("MIXIDE_CACHE is not set: it names the directory holding the analysis and render caches")
    return Path(d)


def _numba_cache():
    # numba writes compiled kernels next to the source by default; keep them out of the repository.
    if "NUMBA_CACHE_DIR" not in os.environ and os.environ.get("MIXIDE_CACHE"):
        os.environ["NUMBA_CACHE_DIR"] = str(Path(os.environ["MIXIDE_CACHE"]) / "numba")


_numba_cache()


class RenderError(Exception):
    """A render that cannot be done as asked. The message says why and, when known, where in the mix file."""
