"""Tests use synthetic audio only (AGENTS.md): nothing here reads songs/. Each test that touches the
cache gets its own temporary MIXIDE_CACHE and MIXIDE_ROOT."""
import os
import sys
from pathlib import Path

import pytest

WORKER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER))
sys.path.insert(0, str(Path(__file__).resolve().parent))

# libkeyfinder's command line lives in the real cache; tests point at it before swapping the cache.
_REAL_CACHE = os.environ.get("MIXIDE_CACHE")
KEYFINDER = os.environ.get("MIXIDE_KEYFINDER") or (
    str(Path(_REAL_CACHE) / "opt" / "keyfinder" / "keyfinder_cli") if _REAL_CACHE else None)


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    """A temporary root (with songs/) and cache, set in the environment. Returns (root, cache)."""
    root, cache = tmp_path / "root", tmp_path / "cache"
    (root / "songs").mkdir(parents=True)
    cache.mkdir()
    monkeypatch.setenv("MIXIDE_ROOT", str(root))
    monkeypatch.setenv("MIXIDE_CACHE", str(cache))
    if KEYFINDER:
        monkeypatch.setenv("MIXIDE_KEYFINDER", KEYFINDER)
    return root, cache


def env_for(root, cache):
    """Environment for running the worker as a subprocess against a temporary workspace."""
    env = dict(os.environ, MIXIDE_ROOT=str(root), MIXIDE_CACHE=str(cache), PYTHONPATH=str(WORKER))
    if KEYFINDER:
        env["MIXIDE_KEYFINDER"] = KEYFINDER
    return env
