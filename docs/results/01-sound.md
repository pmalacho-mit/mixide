# Spike 2: sound through desolate

Date: 2026-12-01. The author ran the page in their browser at 06:53 UTC; the measurements below are what the page reported to the server.

## What was built

`spikes/sound/server.ts`: one dependency-free Node file run directly as `.ts`, serving on `0.0.0.0:$MIXIDE_PORT` (4747):

- `/` a page; `/chime.wav` a 2-second synthetic WAV made in memory;
- `/ws` a WebSocket written by hand (RFC 6455 text and binary frames, ping, close; about 50 lines), which echoes, sends `play` after a delay, and streams;
- `/stream` the same audio over a chunked HTTP response;
- `/trigger` (called from the VM) sends `play` to every open page;
- `/listen/…` the rendered listening files from the other spikes, with HTTP Range support, and `/api/answers` to save the author's answers to `$MIXIDE_CACHE/spike01/answers/`.

The page reports everything it measures back over the WebSocket into `$MIXIDE_CACHE/spike01/sound-log.jsonl`, so the author only has to say what they heard.

```
node spikes/sound/server.ts
# open http://$DESOLATE_DEV_HOSTNAME:$MIXIDE_PORT   (here http://pmalacho-mit--mixide-main-bbe921.localhost:4747)
```

## Results

| Question | Result |
| --- | --- |
| Page loads from the Mac | Yes. Chrome 157 on macOS; `Host: pmalacho-mit--mixide-main-bbe921.localhost:4747` |
| Secure context | **Yes** (`isSecureContext: true`): `*.localhost` counts as secure, so AudioWorklet is available without HTTPS |
| Cross-origin isolated | **Yes** with `COOP: same-origin` and `COEP: require-corp` headers: `SharedArrayBuffer` is available. Both matter for the eventual real-time engine (WASM stretcher in an AudioWorklet) |
| WebSocket connects | Yes, first try |
| Round trip | median **0.6 ms**, worst 6.2 ms over 20 echoes |
| Sound after a click | Played; author heard it. AudioContext `running` at 44.1 kHz, base latency 5.8 ms, **output latency 264 ms** (the Mac's output device; large, possibly Bluetooth; worth knowing for a playhead) |
| Sound started by a WebSocket message after the first click | Played 3 s after asking, with no click; author heard it |
| HTTP streaming | Not buffered by desolate's proxy: bytes arrive in bursts about 0.68 s apart, matching the server's 0.667 s pacing (first burst at 318 ms after a deliberate 300 ms server delay). Author heard it as continuous |
| WebSocket streaming | First sound 370 ms after asking (300 ms deliberate server delay + 50 ms scheduling lead), no late chunks, author heard it as continuous. **But see below** |

## A flaw in the first version of the page, now fixed

In the log, the WebSocket stream's chunks arrive every ~0.35 s instead of every 0.667 s, and the "stream done" report came after 12 arrivals instead of 30. Starting a second stream did not stop the first, and both fed the same playback queue: the timings for the WebSocket stream are mixed up with another stream. The fact that WebSocket binary streaming works and starts playback early stands; the per-chunk timings for it do not.

Fixed in `server.ts` and `index.html`: every stream has an id, the server stops a superseded stream, the page drops chunks from any stream but the current one, and a new HTTP stream aborts the old fetch. Tested from the VM with a Node client: stream 1 stopped after 2 chunks when stream 2 started, and stream 2 arrived complete.

**For the author:** press "Stream over WebSocket" once on the Sound check tab and let it run the full minute, so the clean timings are recorded.

## Consequences for the design

- The spec's assumption holds: audio is played by a page in the Mac's browser, the engine streams to it, and a server message can start playback once the page has had one click.
- Both transports stream through desolate without buffering. Binary WebSocket frames are the simpler choice for the engine since the socket already exists; HTTP range requests remain useful for `<audio>` elements and seeking.
- The secure context and cross-origin isolation mean the real-time back end (spec section 8) is not blocked by the browser.
