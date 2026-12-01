# packages/render: the interim renderer

Python. A resolved `Timeline` (`packages/core/src/resolved.ts`) in, a WAV file out: stretch and pitch per clip, gain, effects, buses, a master limiter, with a content-addressed cache of stretched clip audio. It is interim: the spec's renderer is Node, and the `Timeline` contract keeps the swap local (brief 02).

Measurements, design choices and what is missing: `docs/results/02-render.md`.

## Command

From the repository root:

```
PYTHONPATH=packages/render $MIXIDE_CACHE/venv/bin/python -m mixide_render INPUT.json -o OUT.wav [options]
```

`INPUT.json` is a `Timeline`, or a `RunResult` (what `mixide eval` prints) and then one of:

| Option | Renders |
| --- | --- |
| *(none)* | the default export (or the only export) |
| `--export NAME` | `exports[i].timeline` for that name |
| `--preview NAME` | `previews[i].timeline`, over the preview's `from`/`to` unless `--from`/`--to` are given |
| `--node ID` | the export or preview whose `nodeId` is `ID` |

Other options:

| Option | Meaning |
| --- | --- |
| `--from S`, `--to S` | render only `[from, to)` in mix seconds; the result is the same samples as that range of a full render (pre-roll is added internally) |
| `--stretcher NAME` | `signalsmith` (default), `rubberband`, `varispeed`, or `signalsmith-py`; see below |
| `--format pcm16\|float` | WAV sample format, 44.1 kHz stereo (default `pcm16`) |
| `--songs FILE` | song table for a bare `Timeline`: `{path: hash}` or `{path: {hash}}`. Without it, `$MIXIDE_CACHE/analysis/index.json` is used; a `RunResult` carries its own (`songs`) |
| `--ceiling DB` | master limiter ceiling in dBFS (default -1, at most 0) |
| `--jobs N` | clips stretched in parallel (default up to 4) |
| `--no-cache` | neither read nor write the render cache |
| `--quiet` | no progress events |

Output for the engine: stdout carries one JSON object per line and nothing else.

```jsonc
{"event":"progress","stage":"stretch","done":1,"total":5,"item":"a"}     // stage: stretch | effects | master
{"event":"done","output":"out.wav","seconds":180.0,"wallSeconds":1.4,"speed":128.6,
 "cache":{"hits":2,"misses":0,"copies":0},"stretch":{"seconds":0,"wallSeconds":0,"speed":null},
 "limiterMaxReductionDb":0.4, …}
{"event":"error","message":"clip 'b' of 'songs/x.m4a', made at mixes/a.ts:12:5 (node 31): …"}
```

stderr has the same in words, including the speed (x real time) and cache hits. Exit status: 0 done, 1 render error, 2 bad arguments. Errors about a clip or effect name the call (`file:line:col`) when the input is a `RunResult`; for a bare `Timeline` they give node ids.

## Inputs it reads

`$MIXIDE_CACHE/analysis/<hash>/audio.wav` (or `stems/<name>.wav` for clips with `stem`) and `analysis.json`, whose `loudness.gainDb` is applied to every song so 0 dB means the same loudness everywhere. Missing stems fail with the song's name and the command that makes them (`python -m mixide_worker stems <song>`).

## Stretchers

All implement `process(audio, plan) -> samples`, where the plan holds the clip's map (mix time to song time) and pitch curve. A clip with no tempo change and no pitch is copied, not stretched, whichever is chosen.

| Name | What | Notes |
| --- | --- | --- |
| `signalsmith` | Signalsmith Stretch 1.1.1 (MIT), one continuous stream per clip | Driven through a small C shim (`mixide_render/native/`) compiled with g++ on first use into `$MIXIDE_CACHE/render/lib/<source hash>/` (about 1.6 s, once). Exact input and output sample counts per 512-sample block follow the map; pitch is set per block. The headers are vendored from the python-stretch 0.3.1 sdist |
| `rubberband` | Rubber Band R3 via the `rubberband` command line, `--timemap` with a key frame per map point | About 6x slower. Refuses clips whose pitch changes: `--pitchmap` forces realtime mode, which ignores `--timemap` |
| `varispeed` | Plain resampling (windowed sinc) | Pitch follows speed; refuses clips with pitch keyframes |
| `signalsmith-py` | The same library through python-stretch | Fallback without a compiler. Its `process()` resets the stretcher on every call, so a clip is cut into constant-rate regions joined by 6 ms crossfades |

## Cache

`$MIXIDE_CACHE/render/stretch/<key[:2]>/<key>.npy`: one clip's stretched and pitched audio (float32), keyed by the renderer version, the stretcher and its version, the song's hash and stem choice, its loudness gain, and the clip's map and pitch curve relative to the clip's start. Gain, effects, bus controls and moving a clip in the mix do not change the key, so they never re-stretch. Nothing is evicted yet. numba's compiled kernels go to `$MIXIDE_CACHE/numba`.

## Tests

Synthetic audio only (clicks over tones in a temporary cache; never `songs/`):

```
$MIXIDE_CACHE/venv/bin/python -m pytest packages/render
PYTHONPATH=packages/render $MIXIDE_CACHE/venv/bin/python packages/render/bench.py     # speed on a 3-minute timeline
```

Needs `numpy scipy soundfile numba python-stretch pytest` in the venv, `g++`, and the `rubberband` command line for the Rubber Band tests.
