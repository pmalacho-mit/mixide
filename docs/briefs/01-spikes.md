# Brief 01: spikes in the real workspace

Read `AGENTS.md` and `docs/spec.md` first.

## Goal

Replace the spec's untested assumptions with measurements taken inside this desolate workspace, before anything is built on them. You are not building MixIDE in this brief. Keep code small and disposable, under `spikes/`.

Stop when the results note is written. Do not start milestone 2.

## What you need from the author

Ask for these at the start, then carry on with whatever does not depend on them:

- 10 songs in `songs/`: about 6 electronic or pop with a steady beat, 2 with a live drummer, and 2 the author knows change tempo or feel partway through.
- At least two of them as `.m4a`, since the author's library is a mix of MP3 and M4A.
- For each, if the author knows them: the BPM and key. These are the reference for accuracy.
- The author's ears for spike 3. Give them files to listen to; do not judge sound quality yourself.

## Spikes

Write each result to `docs/results/01-<name>.md` with the commands run, what happened, and numbers.

### 1. The environment

- Run `bash .devcontainer/install-models.sh | tee docs/results/install-models.txt`.
- Record `uname -m`, CPU count, memory, free disk, Node and Python versions.
- For every package that failed to install, find out why and whether an alternative works on arm64. Do not spend more than an hour on any one package; record the dead end.
- Decode every file in `songs/` to WAV with ffmpeg. Confirm `.m4a` works, and that a file ffmpeg cannot decode produces a clear message naming the file.
- Confirm Node runs a `.ts` file directly and that `prototypes/typed-imports` and `prototypes/tracing` behave as their READMEs say.

### 2. Sound through desolate

The spec assumes the VM cannot play audio and that a web page in the Mac's browser must.

- Write a tiny Node server on `0.0.0.0:$MIXIDE_PORT` serving one HTML page.
- The page plays a WAV fetched from the server after a click, and opens a WebSocket that echoes messages.
- Print the URL (`http://$DESOLATE_DEV_HOSTNAME:$MIXIDE_PORT`) and ask the author to open it and confirm: sound plays, the WebSocket connects, and audio can be started by a WebSocket message after the first click.
- Also try streaming: send a long WAV in chunks and start playback before the last chunk arrives.

### 3. Stretch quality

Use `prototypes/stretch/stretch_test.py` as a starting point.

- Confirm its numeric results in this workspace for whichever stretchers installed.
- For 5 of the author's songs, render 30 seconds each at: tempo +3%, tempo +8%, tempo -8%, pitch +2 semitones, pitch -3 semitones, and a 16-bar tempo glide; once per stretcher. Also Rubber Band through the `rubberband` command line.
- Record the render speed of each as a multiple of real time.
- Give the author the files, named so the stretcher is not obvious, and record which they prefer for each case.

### 4. Beats, downbeats and key

- Run Beat This! on all 10 songs. Record time per song.
- For each song report: detected BPM against the reference, whether a steady grid fits (and how well), and where bar 1 was placed. Render a click track mixed over the first 30 seconds and the last 30 seconds of each song for the author to check by ear.
- Run whichever key detectors installed. Report key against the reference, counting relative major/minor confusions separately.
- For the two songs that change tempo: show what whole-song analysis does, then analyse the sections separately and compare. This is the case `redetect()` exists for.

### 5. Stems

- Run HT-Demucs on 3 songs. Record time per song, peak memory, and disk used.
- Give the author the stems to listen to.
- If it is too slow or runs out of memory, try the ONNX build under `onnxruntime` and record the same numbers.

### 6. Editor facts

- Find out which TypeScript version and server desolate's VSCodium uses, and confirm that a `*.d.mp3.ts` beside a file gives a typed import with hover text in the editor.
- Confirm a locally built VSIX can be installed in the workspace's editor, and how (command line, or the editor's "Install from VSIX"). Record whether it survives a workspace restart.
- Check whether the Testing API's gutter play buttons appear in this editor for a trivial extension.

## Deliver

`docs/results/01-summary.md`, one page:

- A table: each assumption in the spec that you tested, and whether it held.
- A recommendation for the default stretcher, the beat tracker, the key detector and the separator, each with the evidence.
- Changes the spec needs, as a list. Do not edit `docs/spec.md` or `api.ts` yourself; propose.
- Anything that surprised you.

Commit `spikes/` and `docs/results/`. Do not commit anything from `songs/` or any rendered audio.
