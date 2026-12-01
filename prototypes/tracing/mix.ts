import { track, parallel, type Src } from "./lib.ts";

const harbour = track("harbour.mp3");
const glasshouse = track("glasshouse.mp3");

function fadeOut(s: Src, from: string) {
  return s.gain(0, from).gain(-60, "end");
}
function prepare(s: Src, bpm: number) {
  return fadeOut(s.tempo(bpm), "bar -8");
}

const ruler = harbour.slice("bar -16");            // made, never played
const har = prepare(harbour, 124);
const glass = prepare(glasshouse, 126);
export const set = parallel(har, glass);
