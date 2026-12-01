# Working on MixIDE

MixIDE lets someone write DJ-style mixes as TypeScript, hear them, and inspect every stage from the editor. The design is agreed; nothing is implemented yet.

## Read in this order

1. `docs/spec.md`: what to build and why.
2. `packages/core/src/api.ts`: the language. This is a contract.
3. `packages/core/test/checks.ts`: what the language must accept and refuse.
4. `examples/`: four complete mixes written in the language.
5. `docs/briefs/`: your current assignment is the highest-numbered brief without a matching `docs/results/NN-summary.md`.

## Rules

- **Do not change `api.ts` or `checks.ts` on your own.** If the design looks wrong or cannot be implemented, write the problem and a proposal in `docs/questions.md` and carry on with something else.
- **`npm run check` passes at every commit.** Every `@ts-expect-error` in `checks.ts` must still be an error.
- **Nothing from `songs/` and no rendered audio is ever committed.** Songs are the author's own files.
- **Tests never depend on `songs/`.** Generate synthetic audio with known tempo and pitch and assert on samples.
- **Fail loudly.** A step that cannot be verified fails and says why. Never report success for something that was skipped.
- **Errors name a position.** Runtime errors from the language must say which call, with file, line and column.
- **Measure, then write it down.** Timings and listening notes go in `docs/results/`, dated.
- **You cannot hear.** Judgements about sound quality belong to the author. Prepare files for them to compare.

## The environment

A desolate workspace: an arm64 Linux VM with no GPU, whose editor runs in a browser on the author's Mac. Section 2 of the spec lists what follows from that. The essentials:

- Sound is played by a web page, never by the VM.
- Serve on `0.0.0.0:$MIXIDE_PORT`; the page is at `http://$DESOLATE_DEV_HOSTNAME:$MIXIDE_PORT`.
- Caches, models and the Python environment live in `$MIXIDE_CACHE`, not in the repository.
- Python is at `$MIXIDE_CACHE/venv/bin/python`.

## Commands

```
npm install
npm run check                               type-check the API, its checks and the examples
bash .devcontainer/install-models.sh        install PyTorch and the models; reports what failed
```

## Layout

```
packages/core/     the language: api.ts (contract), implementation to come
examples/          four mixes that must eventually render
prototypes/        small working experiments to start from; see its README
docs/              spec, briefs, results, questions
songs/             the author's audio files (MP3, M4A); gitignored
ideas.ts           the author's first sketch; kept for history, superseded by api.ts
```
