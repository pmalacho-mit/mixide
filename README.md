# mixide

Write DJ-style mixes as TypeScript, hear them, and inspect every stage from the editor.

Nothing is implemented yet. This repository currently holds the agreed design and the material to start building from.

- `docs/spec.md`: the build spec
- `packages/core/src/api.ts`: the language, as types
- `examples/`: four mixes written in it
- `docs/briefs/01-spikes.md`: the first piece of work
- `AGENTS.md`: rules for whoever builds it

It is meant to run in a [desolate](https://github.com/pmalacho-mit/desolate) workspace. `.devcontainer/` sets one up; drag MP3 or M4A files into `songs/` (they are gitignored).
