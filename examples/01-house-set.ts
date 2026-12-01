// Three-song house set: one long blend, one quick filter mix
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

// Keys are Camelot neighbours (8A, 9A, 10A), so nothing is pitch-shifted.
// Tempos step up 122 -> 124 -> 126.
//
// Transition 1 (32 bars): sunrise's outro over harbour's intro. They swap bass
// halfway, on a phrase boundary, so there are never two basslines at once.
// Both songs carry the same tempo keyframes over the overlap, which is what
// keeps them in time.
//
//   bars of overlap   1               17              33
//   sunrise outro     |================|--------        |      bass out at 17, fade from 17
//   harbour intro     |----------------|================|      bass in at 17
//   tempo (both)      122 ................................ 124
//
// Transition 2 (16 bars): harbour is swept away with a high-pass filter while
// glasshouse fades in underneath.
//
//   bars of overlap   1               17
//   harbour outro     |=====-----  ..  |                       high-pass 20 Hz -> 1.5 kHz
//   glasshouse intro  |--------========|
//   tempo (both)      124 .......... 126

declare const sunrise: Track<{ bpm: 122; key: "Am"; camelot: "8A"; seconds: 378; bars: 192; markers: "outro" }>;
declare const harbour: Track<{ bpm: 124; key: "Em"; camelot: "9A"; seconds: 356; bars: 184; markers: never }>;
declare const glasshouse: Track<{ bpm: 126; key: "Bm"; camelot: "10A"; seconds: 366; bars: 192; markers: never }>;

// Rulers. None of these is played; they exist to name places.
const sunOutro = sunrise.slice(sunrise.marker("outro")); //             32 bars
const harIntro = harbour.slice(harbour.bar(1), harbour.bar(33)); //     32 bars
const harOutro = harbour.slice(harbour.bar(-16)); //                    16 bars
const glassIntro = glasshouse.slice(glasshouse.bar(1), glasshouse.bar(17)); // 16 bars

// sunrise: steady 122 until its outro, then up to 124 across it.
// Bass out halfway through the outro; fade over the second half.
const sun = fadeOut(
  sunrise
    .tempo(122, sunOutro.start)
    .tempo(124, sunOutro.end, "linear")
    .effects({ eq: "eq3" })
    .eq.low(-60, sunOutro.bar(17)), //       untouched until then, then the bass is gone
  sunOutro.bar(17),
  sunOutro.end,
);

// harbour: one song, both transitions, all in its own bar numbers.
const har = fadeOut(
  harbour
    .effects({ eq: "eq3", sweep: "highpass" })
    // coming in: the same 122 -> 124 that sunrise is doing
    .tempo(122, harIntro.start)
    .tempo(124, harIntro.end, "linear")
    .eq.low(-60, harIntro.start)
    .eq.low(0, harIntro.bar(17))
    // going out: 124 -> 126, swept away by the filter
    .tempo(124, harOutro.start)
    .tempo(126, harOutro.end, "linear")
    .sweep.cutoff(20, harOutro.start)
    .sweep.cutoff(1500, harOutro.end, "exp"),
  harOutro.bar(9),
  harOutro.end,
);

// glasshouse: arrives at harbour's tempo, reaches its own by the end of its intro.
const glass = fadeIn(
  glasshouse
    .tempo(124, glassIntro.start)
    .tempo(126, glassIntro.end, "linear"),
  glassIntro.start,
  glassIntro.bar(9),
);

// The whole set is one parallel: each song placed against the one before it.
export default parallel(
  sun,
  har.startAt(sunOutro.start),
  glass.startAt(harOutro.start),
);
