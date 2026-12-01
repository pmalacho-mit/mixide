import os
import sys
from pathlib import Path

import numpy as np
import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))

import synth  # noqa: E402
from synth import SR  # noqa: E402

BPM = 120.0
BEAT = 60.0 / BPM
F0 = 220.0


@pytest.fixture(scope="session")
def cache(tmp_path_factory):
    """A temporary $MIXIDE_CACHE with synthetic songs. Never songs/."""
    c = tmp_path_factory.mktemp("mixide-cache")
    songs = {}
    clicks, beats = synth.click_train(40, BPM)
    songs["clicktone"] = synth.write_song(c, "clicktone", {"drums": clicks, "other": synth.tone(40, F0)}, beats, BPM)
    kicks, kb = synth.kick_train(30, BPM)
    songs["kicks"] = synth.write_song(c, "kicks", {"drums": kicks}, kb, BPM)
    t3 = synth.tone(20, 80, 0.1, (1,)) + synth.tone(20, 700, 0.1, (1,)) + synth.tone(20, 6000, 0.1, (1,))
    songs["tones3"] = synth.write_song(c, "tones3", {"other": t3}, np.arange(0, 20, BEAT), BPM)
    pure = synth.tone(30, F0, 0.2, (1,))
    songs["pure"] = synth.write_song(c, "pure", {"other": pure}, np.arange(0, 30, BEAT), BPM)
    c2, b2 = synth.click_train(20, BPM)
    songs["stemmed"] = synth.write_song(c, "stemmed", {"drums": c2, "bass": synth.tone(20, 110, 0.1, (1,)),
                                                        "vocals": synth.tone(20, 880, 0.1, (1,))}, b2, BPM, stems=True)
    songs["nostems"] = synth.write_song(c, "nostems", {"other": synth.tone(10, 330, 0.1, (1,))}, np.arange(0, 10, BEAT), BPM)
    songs["loud"] = synth.write_song(c, "loud", {"other": synth.tone(20, 150, 0.45, (1,)), "drums": synth.kick_train(20, BPM)[0]},
                                     np.arange(0, 20, BEAT), BPM, gain_db=6.0)
    return c, {k: v[0] for k, v in songs.items()}


@pytest.fixture(scope="session")
def render(cache):
    from mixide_render.render import Renderer
    from mixide_render.timeline import Input

    c, songs = cache
    table = {}
    import json
    for p, v in json.loads((c / "analysis" / "index.json").read_text()).items():
        table[p] = v["hash"]

    def _render(tl, stretcher="signalsmith", t_from=None, t_to=None, ceiling=-1.0, use_cache=True, locs=None, stats=False):
        r = Renderer(Input(tl, dict(table), locs or {}), c, stretcher=stretcher, use_cache=use_cache, jobs=2)
        y = r.render(t_from, t_to, ceiling_db=ceiling)
        return (y, r.stats) if stats else y

    return _render


@pytest.fixture(scope="session")
def songs(cache):
    return cache[1]
