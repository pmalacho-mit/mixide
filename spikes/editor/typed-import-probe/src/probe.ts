// Probe for spike 6: does the editor's TypeScript type `demo` from songs/demo.d.mp3.ts?
// Expected: exactly one error, on `bad` (Type '128' is not assignable to type '127').
import demo from "../songs/demo.mp3";

export const ok: 128 = demo.meta.bpm;
export const bad: 127 = demo.meta.bpm;
