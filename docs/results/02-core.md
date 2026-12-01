# Core: packages/core and `mixide eval`

Date: 2026-12-01. Built and measured by an agent on 4 arm64 cores, Node 24.23. Milestone 3 of the spec (the language, with no audio) plus the engine's `eval` command and its module hook.

```
node packages/engine/src/cli.ts eval <file.ts>                 print the RunResult (packages/core/src/resolved.ts) as JSON
node packages/engine/src/cli.ts eval --synthetic examples/01-house-set.ts   the examples, with synthetic songs for their `declare const`
node packages/engine/src/cli.ts eval --pretty <file.ts>        indented
MIXIDE_TIMING=1 node packages/engine/src/cli.ts eval <file.ts> where the time goes, on stderr
npm test                                                       59 tests, no songs, about 4.5 s
npm run check                                                  tsc over api.ts, checks.ts, the examples, the implementation and the tests
```

`eval` exits 0 when the file ran, 1 when it threw or needs analysis (the JSON still comes out, with `ok: false`, `error` and its position), 2 for a usage error. Song paths are relative to `$MIXIDE_ROOT` (default: the repository), as for the worker; analysis is read from `$MIXIDE_CACHE/analysis`. `node packages/engine/src/cli.ts serve` starts the coordinator's `server.ts` (it has a marked place in `cli.ts` and does nothing else).

## What is implemented

| Part | State |
| --- | --- |
| `api.ts` runtime | Every export and method: `bars`, `beats`, `seconds`, `serial`, `parallel`, `fromSampler`, `keyShift`; on values `node`, `info`, `start`, `end`, `gain`, `pitch`, `effects` (named effects as properties whose controls return the whole value), `slice`, `split`, `repeat`, `extend`, `stem`, `without`, `preview`, `startAt`; on Sources `grid`, `parent`, `origin`, `bar`, `beat`, `tempo`, `doubleTime`, `halfTime`, `redetect`; on Tracks `meta`, `marker`; on Mixes `arrangement` |
| Nodes and tracing | Every call that makes a value makes a node (`api.ts` `SourceNode`): id in creation order, `loc`, and the user's whole stack, innermost first (library frames filtered, `Error.stackTraceLimit` raised). Every node of a run is kept, reachable or not |
| Runtime checks | All with the offending call's file, line and column, and a `code`: unresolvable and ambiguous markers, `bar(0)`, bars or beats out of range, numeric, duplicate and reserved effect names, unknown effect kinds and controls, missing delay/duck settings, negative or non-finite lengths, tempo keyframes not at a Marker, bars where a Mix has none, empty or out-of-range slices, `startAt` outside `parallel`, duplicate preview names, stems that leave nothing |
| Tracks | `createTrack(path, analysis)` from the cache schema of brief 02 (`grid.beats`, `grid.barStarts`, `grid.bar1`, `grid.bpm`, `grid.beatsPerBar`, `key.key`, `key.camelot`, `seconds`). Core does no I/O; the engine's hook reads the cache |
| Maths | Beats as the coordinate; time as the integral of 60 / tempo (closed forms for jump, linear and exp, Simpson's rule for smooth); controls with the implicit neutral keyframe, four shapes, per-beat and per-second ramps; serial, parallel, startAt, repeat, extend, slices of Mixes, stems |
| `resolve()` | Any value to a `Timeline`; the whole `RunResult`: nodes as `NodeJSON` (with the variable each was assigned to), exports (default first, with the declaration's position), previews with their timelines and ranges, songs, diagnostics |
| Engine | `cli.ts eval`, `eval.ts` (`evalFile`, and `runInChild` with a time limit), the module hook, variable names and export positions from the TypeScript parser, `--synthetic` |

Not implemented here: `mixide analyze` and `render` (other packages), the editor's diagnostics for tempo mismatches and stretch beyond 8 % (spec section 10), a `redetect()` analysis (the hook looks for one and otherwise reports "needs-analysis"; nothing writes it yet), and sampler audio (a `fromSampler` clip cannot be rendered yet).

## How a mix file gets the runtime

`api.ts` is declarations only, so `import { serial } from "../packages/core/src/api.ts"` has nothing to import at run time. The engine registers an in-thread module hook (`module.registerHooks`, Node 22.15+; `packages/engine/src/hook/index.ts`) that:

1. sends the resolved URL of `api.ts` to `packages/core/src/runtime.ts`, which exports the same seven names, each typed as the `api.ts` declaration it implements. The type checker and the editor keep reading `api.ts`; nothing in a mix file changes.
2. turns an import of a song file (any of 19 audio extensions) into a generated module whose default export is the Track built from `$MIXIDE_CACHE/analysis/index.json` and `<hash>/analysis.json` (`hook/songs.ts`), read synchronously. A song not in the index, changed since (size or mtime), or with no `analysis.json` fails with code `needs-analysis` at the import's line. Cue points come from an `analysis.markers` field if the worker ever writes one, and from `mixide.overrides.json` at the root: `{ "songs/x.m4a": { "markers": { "drop": 93.2, "outro": { "bar": 161 } } } }`.
3. with `--synthetic`, rewrites `declare const x: Track<{ bpm: …; … }>` in user `.ts` files to a synthetic track with that metadata, on the same lines, so every other position in the file stays exact.

In-thread hooks mean the Tracks the hook makes are the core's own objects and analysis is read synchronously, as the spec asks. A run happens once per process (modules are cached by URL), so the server runs `eval` in a child process, as spec section 6 says anyway.

## Interpretations of the spec

- **The beat coordinate.** A Source's positions are in beats: 0 is its first grid beat, one unit per beat, negative before it (lead-in and pickup). Markers store `{ beat }` in it (`MarkerJSON.at.beat` too). Tempo never changes it. Where a repeated piece is not a whole number of beats long, later repetitions' beats fall on fractional coordinates.
- **Bar 1 and the pickup** follow `docs/questions.md` 1: bar 1 is the first bar line at or after a source's start (`grid.bar1` for a song); `bars(n)` and `beats(n)` as places count from bar 1; `beat(1)` is bar 1's first beat; the pickup has no numbers. A slice's grid holds the beats in [start, end): a beat at the start is its beat 0, one at the end is not its. `bar(n + 1)` is accepted when it is exactly the source's end (so `glassIntro.bar(17)` of a 16-bar slice is its end).
- **Marker resolution.** From the marker's value up its parents to the nearest value the target was also made from, then down to the target (so a ruler slice's marker works on a sibling decorated from the same song). Down through `repeat(n)` with n > 1 is the ambiguous case. Inside a Mix: the Mix's own parents first, then every layer and sub-layer; a hit inside that layer's audible range wins over one outside it; hits at different times are an error.
- **The implicit neutral keyframe** sits at the start of the source the control line began on (or at the first keyframe, if that is earlier). A piece cut from a decorated source keeps the line: a ramp in progress at the cut starts the piece at its value.
- **"The recorded tempo at the source's start"** (the tempo control's neutral value) is the average over the first bar's beats. One interval is not enough on a drifting grid: Beat This! beats are quantised to 20 ms, so single intervals of "Girl U Want" read 166.7 or 176.5 BPM; a bar reads 171.4.
- **`seconds()` keyframes on a Source** are converted to beats when made (spec: "control keyframes are stored in beats") and keep a per-second ramp.
- **`exp` between values of different sign or through 0** (gain from 0 dB) is linear, as in the renderer: a straight line in dB already is equal ratios of amplitude. `smooth` is smoothstep.
- **repeat()** plays the piece exactly as it was each time, its own controls and effects included (effect tails stop at the piece's end). Controls added after `repeat()` belong to the repeat, over the whole. Keyframes for a repeated piece's effects after `repeat()` are refused (`docs/questions.md` 3).
- **extend()**: seconds stay seconds wherever the call is in the chain (the extra beats are worked out from the final tempo); bars and beats are added in the last bar's metre and follow the tempo control. A Mix extends by seconds only.
- **startAt()** places the layer's start (its first sample) at the point, as `api.ts` says; layers placed by each other's markers can be listed in any order; a cycle or a marker in no other layer is an error at the `startAt` call; `startAt` inside `serial` is an error. With real songs this does not put bar 1 on the marker (`docs/questions.md` 2).
- **Pitch and stems on a Mix** are pushed down into every clip inside (a Bus has no pitch). Where a clip then has pitch keyframes from two places, its curve is sampled (every keyframe, plus every 50 ms) as linear points.
- **A duck's key** is resolved as its own Timeline and placed where `by`'s start falls in the value being resolved (in example 3, where voltage's drop starts); when it is not in there, at the start of the item carrying the duck.
- **A delay's time in beats** is converted at the tempo where its clip starts (`docs/questions.md` 4).
- **keyShift()** gives -5 to +6; between a major and a minor key it aims for the target's relative key (Am to C is 0).
- **Variable names** come from the TypeScript parser: the last node made by the call a variable is assigned from (per call instance, so a helper called twice names both results; when a helper's own variable and its caller's both qualify, the caller's wins; `const [a, b] = x.split(m)` names both; calls like `xs.map(f)` name nothing).
- **Track.meta** matches the worker's generated declarations (`bpm` and `seconds` to 3 places, `bars` = number of bar starts). At run time `meta.markers` is the list of cue point names (its type is a string union).

## Where the output differs from resolved.ts

1. **Preview nodes:** `name` is the preview's name (`api.ts` field), and the variable goes in `variable` (`docs/questions.md` 5). Every other node has the variable in `name`.
2. **A repeated Source is a serial Bus** whose `nodeId` is that Source's node (not a Mix), with one item per repetition: the piece's controls on each repetition, the repeat's gain and effects on the Bus, its pitch added into the clips. This keeps a reverb added after `repeat()` continuous across repetitions.
3. **On a Bus, per-beat ramps are written as one point per beat, `per: "second"`**, since a Bus has no beats or map. Clips keep `per: "beat"`.
4. **`settings.time`** of a delay is one number (see above).
5. **Samplers:** a `fromSampler` clip has `song: "sampler:<nodeId>"`, which is not a key of `songs`, and an identity map.
6. **Synthetic songs** (`--synthetic`) are in `songs` as `synthetic:<name>` with hash `synthetic`; there is no audio for them in the cache.
7. Diagnostic codes used: `needs-analysis`, `unresolvable-marker`, `ambiguous-marker`, `bar-out-of-range`, `invalid-call`, `invalid-point`, `invalid-length`, `invalid-effect`, `duplicate-preview`, `runtime-error`, `syntax-error`, `declared-only` (a `declare const` song with no `--synthetic`), `synthetic` (info), `timeout`, `eval-failed`, `internal`.

## Tests

59 tests, `npm test`, 4.4 s; no songs, no audio. Core tests build tracks from synthetic grids; engine tests run the CLI as a child process.

| File | Covers |
| --- | --- |
| `core/test/markers.test.ts` | own bar and beat numbers, up/down/across parent links, unrelated markers, markers inside nested Mixes and on a Mix's own edges, the ambiguous repeat (and `repeat(1)`), a marker in two layers, cue points, `doubleTime`/`halfTime` |
| `core/test/controls.test.ts` | the four shapes, implicit neutral start, hold, per-beat vs per-second under a tempo ramp (values checked at half way in beats and in seconds), per-beat ramps on a Mix, ramps cut by a slice (exact for linear, close for smooth), call order, effect order and settings |
| `core/test/tempo.test.ts` | constant, linear ramp (8 beats 120→60 take 8 ln 2 s), jump, exp, smooth (against a Riemann sum), first keyframe ramping from the recorded tempo, a jittery grid's start tempo, recorded drift kept, markers unmoved by tempo, `extend` with tempo in either chain order |
| `core/test/pickup.test.ts` | bar 1 after a lead-in and two pickup beats, Musical points from bar 1, the pickup by `start`/`seconds()`, a slice starting mid-bar |
| `core/test/placement.test.ts` | serial, parallel, chained `startAt` in any order, `startAt` errors, extend (silence that controls run through), repeat, stems, Mix slices and split, Mix pitch push-down, samplers |
| `core/test/errors.test.ts` | exact file:line:col of errors and of node stacks (through a helper), effect-name rules, tempo at seconds, duplicate previews |
| `core/test/misc.test.ts` | keys and `keyShift`, `Info`, `redetect()` with and without an analysis provider, the run as JSON |
| `engine/test/examples.test.ts` | the four examples under `--synthetic`, checked against the timeline rules and against closed-form placements (e.g. example 4's roll lasts Σ 60n/(b−a)·ln(b/a) = 17.067 s, the "about 17.1 seconds" its comment says); an example without `--synthetic` fails with `declared-only` at line 45 |
| `engine/test/hook.test.ts` | song imports from a made-up cache (paths with spaces, overrides cue points, export order and positions, variable names, previews, console output kept off stdout), `needs-analysis` at the import (not analysed, changed, no cache), error positions in the mix file, the time limit |

Every timeline in the engine tests is also checked for: items inside their parents, maps strictly increasing with at least two points and spanning the audio, beats inside clips, curve points inside items, unique clip ids, chains ending at a file node, no pitch on a Bus.

## Timings

Wall time of `node packages/engine/src/cli.ts eval …`, process start included (a bare `node -e 1` takes 35 ms), three runs each. The breakdown is from `MIXIDE_TIMING=1`: "run" is importing and running the mix file; "parser" is loading the TypeScript parser (about 165 ms) and using it.

| File | Wall (ms) | run (ms) | parser + exports (ms) | JSON |
| --- | --- | --- | --- | --- |
| `examples/01-house-set.ts --synthetic` | 365, 392, 393 | 22–32 | 167–186 (loaded before the run, to rewrite `declare const`) + 13–16 | 198 kB |
| `examples/02-key-clash.ts --synthetic` | 352, 370, 397 | 27–45 | 162–167 + 14–19 | |
| `examples/03-drop-swap.ts --synthetic` | 310, 338, 384 | 24–36 | 169–184 + 7–9 | |
| `examples/04-speed-up.ts --synthetic` | 340, 363, 367 | 26–38 | 159–175 + 13–31 | |
| two real songs, blend and preview (scratch file) | 336, 355, 363 | 7–14 | 184–190 | 247 kB |
| all 11 analysed songs, sliced, ramped, repeated (scratch file) | 302, 322, 337 | 27–32 | 158–176 | 143 kB |

The language itself costs tens of milliseconds; most of each run is Node starting and the TypeScript parser loading. Replacing the parser with a small scanner for export and variable positions would bring `eval` to about 100 ms.

## Checked end to end

- `eval` on scratch files (outside the repository) importing real songs from `songs/` through the hook: all 11 analysed songs import, slice, ramp, repeat and place without error. Their bar 1 lies 13 ms to 1.44 s into the file; 4 have 2 or 3 pickup beats.
- The renderer (`packages/render`) took a `RunResult` from `eval` as it is and rendered a 20 s range of the export and the preview (`--preview blend`). Only that it runs is checked here; how it sounds is for the author, and the files stayed outside the repository.

## Known limitations

- A repeated piece's per-second ramps are evaluated with the repeat's timing, which differs from the piece's only when the repeat has its own tempo keyframes.
- `info.bpm` is a number only when the tempo control is constant, or, with no tempo keyframes, when every beat interval is within 0.05 BPM of the others (a fitted steady grid); otherwise undefined.
- A Mix stem filter that leaves a layer with nothing gives that clip `without` all four stems (silence) rather than an error.
- `startAt` on a value that is not inside a `parallel` is ignored when that value is resolved on its own.
- Re-running a file needs a new process; the server already does that.
