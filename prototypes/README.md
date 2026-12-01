# Prototypes

Small experiments that showed three mechanisms work. They are starting points, not code to keep. Two of them use throwaway stand-ins for the library written before the API settled; the real API is `packages/core/src/api.ts`.

All were run on x86-64 Linux with Node 22 and Python 3.13, on synthetic input. None has been run in the desolate workspace yet (brief 01 does that).

## typed-imports

Shows that `import baby from "../songs/baby.mp3"` can be fully typed and can run.

- `songs/*.d.mp3.ts` are what analysis would generate: a `Track` type with literal BPM and key.
- `src/mp3-loader.mjs` is a Node module hook that turns an `.mp3` import into an object built from `src/analysis.json`.
- `src/stub.ts` records the position of each call from a stack trace.

```
cd prototypes/typed-imports
npx tsc -p .                                  # type-checks; baby.meta.bpm has type 128
node --import ./src/register.mjs src/run.mjs  # prints the description with exact line:col per call
```

Trap found: with `skipLibCheck` on, a broken generated declaration silently makes the import `any`. Type-check generated declarations with it off.

## tracing

Shows that every call can record its whole chain of callers, and the two queries built on that.

```
cd prototypes/tracing
node run.ts
```

Prints every node with its call chain, then "what was made at line 7" (four nodes: two songs passing through the same helper) and each exported layer's history.

## stretch

Shows tempo and pitch can be changed independently, measured on a synthetic song (kicks at 120 BPM over a 220 Hz tone), with Signalsmith Stretch and Rubber Band.

```
$MIXIDE_CACHE/venv/bin/pip install python-stretch pylibrb scipy
$MIXIDE_CACHE/venv/bin/python prototypes/stretch/stretch_test.py
```

Results on 2 x86-64 cores: durations exact, pitch within about 6 cents, kick spacing within 0.3%. Signalsmith ran at 61 to 72 times real time, Rubber Band R3 at 11 to 16. These measure correctness, not how it sounds.
