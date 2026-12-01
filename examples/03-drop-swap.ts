// Drop swap with a vocal carried over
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

// No blend. aurora builds for 8 bars towards its drop, but the drop that lands
// is voltage's. To make the join feel intended:
//
//   - the last beat before the drop is silent (the classic "gap"), and
//   - aurora's vocal keeps going for 8 bars over voltage's drop, turned down
//     every time voltage's kick hits (sidechain) so it sits inside the groove.
//
//   mix bars          ...build (8 bars)   drop           +8
//   aurora            ===================_|                     "_" = 1 silent beat
//   aurora vocal                          |~~~~~~~~|            ducked by voltage's drums
//   voltage drop                          |==========================
//
// Here the songs really are cut: aurora stops, voltage starts mid-song.

declare const aurora: Track<{ bpm: 128; key: "Gm"; camelot: "6A"; seconds: 214; bars: 114; markers: "drop" }>;
declare const voltage: Track<{ bpm: 128; key: "Gm"; camelot: "6A"; seconds: 201; bars: 107; markers: "drop" }>;

const [auroraIn, auroraDrop] = aurora.tempo(128).split(aurora.marker("drop"));
const voltageDrop = voltage.tempo(128).slice(voltage.marker("drop"));

// One beat of silence before the drop: gain is untouched until the last
// beat, then jumps to silent.
const build = auroraIn.gain(-60, auroraIn.beat(-1));

// aurora's vocal, the first 8 bars of its own drop, ducked by voltage's drums.
const vocalPart = auroraDrop.stem("vocals").slice(auroraDrop.bar(1), auroraDrop.bar(9));
const vocal = fadeOut(
  vocalPart
    .effects({ pump: { type: "duck", by: voltageDrop.stem("drums") } })
    .pump.depth(-8),
  vocalPart.bar(7), //                  fade over its last 2 bars
  vocalPart.end,
);

// parallel() lasts as long as its longest layer, so voltage carries on
// after the vocal ends.
export default serial(build, parallel(voltageDrop, vocal));
