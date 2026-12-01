// Changing tempo for real: 100 BPM into 126 BPM
//
// The songs are invented. For real files each `declare const` below becomes an
// import (import sunrise from "../songs/sunrise.mp3"), and every BPM, key and
// cue point comes from analysis and your own corrections.
//
// The style:
//   1. Make slices to use as rulers ("the outro", "the first 32 bars").
//   2. Decorate each whole song with keyframes, placed with those rulers.
//   3. Place the decorated songs against each other with startAt().
// Songs are only actually cut up when the music is rearranged.
//
// Reading the timeline: each row is one layer, each character is 2 bars,
// "=" is full volume, "-" is reduced or filtered, and "|" is a phrase boundary.

import { type Source, type Track, serial, parallel, keyShift } from "../packages/core/src/api.ts";
import { fadeIn, fadeOut } from "./helpers.ts";

// 26% is too big a jump to beat-match. Instead, loop a small piece of the slow
// song, speed the loop up until it reaches the fast song's tempo, and cut to
// the fast song on the one. The loop gets shorter as it goes, so the
// acceleration sounds deliberate.
//
//   8 bars of loop:   1 bar x4      1/2 bar x4    1 beat x8
//   corner loop       |====|====|====|====|==|==|==|==|=|=|=|=|=|=|=|=|
//   tempo             100 ............ 113 ...... 119.5 ...... 126
//   high-pass         20 Hz .......................................... 1.2 kHz
//   nightbus                                                          |=========
//
// The loop section is always 32 beats, but lasts about 17.1 seconds under the
// ramp instead of the 19.2 seconds it would take at a steady 100 BPM.

declare const corner: Track<{ bpm: 100; key: "Dm"; camelot: "7A"; seconds: 196; bars: 82; markers: "lastHook" }>;
declare const nightbus: Track<{ bpm: 126; key: "Dm"; camelot: "7A"; seconds: 372; bars: 195; markers: never }>;

/**
 * Spread one straight tempo ramp across several sources played in a row.
 * Tempo belongs to each source, so each gets its own two keyframes; this works
 * out what they should be from each piece's length in beats.
 */
function glide<S extends Source>(pieces: S[], from: number, to: number): S[] {
  const total = pieces.reduce((sum, p) => sum + (p.info.beats ?? 0), 0);
  let done = 0;
  return pieces.map((p) => {
    const enter = from + ((to - from) * done) / total;
    done += p.info.beats ?? 0;
    const leave = from + ((to - from) * done) / total;
    return p.tempo(enter, p.start).tempo(leave, p.end, "linear");
  });
}

const hook = corner.slice(corner.marker("lastHook")); //   ruler
const played = corner.slice(corner.start, hook.bar(9)).tempo(100); // the song, up to 8 bars into the hook

// Loop pieces. Each is a slice of the one before, counting its own beats.
const bar = hook.slice(hook.bar(9), hook.bar(10));
const half = bar.slice(bar.beat(1), bar.beat(3));
const beat = bar.slice(bar.beat(1), bar.beat(2));

//                 16 beats        8 beats         8 beats
const pieces = [bar.repeat(4), half.repeat(4), beat.repeat(8)];
const roll = serial(...glide(pieces, 100, 126)); // 100->113, 113->119.5, 119.5->126

// The filter spans all three pieces, so it goes on the Mix.
const swept = roll
  .effects({ sweep: "highpass" })
  .sweep.cutoff(1200, roll.end, "exp"); // from fully open at the start

// Hard cut. The roll has just reached 126, which is where nightbus is pinned.
export default serial(played, swept, nightbus.tempo(126));
