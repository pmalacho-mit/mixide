// Fixing a key clash, then gliding home in the breakdown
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

// ember is in F#m and tidal is in Am: three semitones apart, sour when blended.
// tidal comes in shifted down 3 semitones. Shifting drums makes them dull, so
// only the musical stems are shifted and the drums are layered back untouched.
//
// tidal's breakdown has no drums and a long held chord, the least noticeable
// place to move: the pitch glides back to the real key over its first 8 bars.
//
//   mix bars        1        17                 breakdown   +8
//   ember outro     |========|
//   tidal drums     |--------|==================|...........|=========   never shifted
//   tidal music     |--------|==================|...........|=========
//   tidal pitch     -3 st    -3 st              -3 -> 0     0

declare const ember: Track<{ bpm: 126; key: "F#m"; camelot: "11A"; seconds: 342; bars: 180; markers: "outro" }>;
declare const tidal: Track<{ bpm: 126; key: "Am"; camelot: "8A"; seconds: 390; bars: 204; markers: "breakdown" }>;

const shift = keyShift(tidal, ember); // -3

// Rulers.
const emberOutro = ember.slice(ember.marker("outro")); //       16 bars
const tidalIntro = tidal.slice(tidal.bar(1), tidal.bar(17)); // 16 bars
const breakdown = tidal.slice(tidal.marker("breakdown"));

// Both songs say 126 BPM, but two analysed grids never agree to the
// millisecond. One tempo keyframe on each pins both to exactly 126.
const em = fadeOut(
  ember
    .tempo(126)
    .effects({ eq: "eq3" })
    .eq.low(-60, emberOutro.bar(9)),
  emberOutro.bar(9),
  emberOutro.end,
);

// tidal as two layers cut from the same song. They are stems of one source
// with the same tempo keyframe, so they are in time with each other.
const music = tidal
  .without("drums")
  .tempo(126)
  .pitch(shift) //                                 3 down from the first note
  .pitch(shift, breakdown.start) //                still 3 down when the breakdown begins
  .pitch(0, breakdown.bar(9), "linear"); //        home 8 bars later
const drums = tidal.stem("drums").tempo(126);

// The EQ and the fade go on the pair, not on each layer. A Mix can be given effects
// and faded like anything else, and tidal's markers work inside it.
const ti = fadeIn(
  parallel(music, drums)
    .effects({ eq: "eq3" })
    .eq.low(-60)
    .eq.low(0, tidalIntro.bar(9)),
  tidalIntro.start,
  tidalIntro.bar(9),
);

export default parallel(em, ti.startAt(emberOutro.start));
