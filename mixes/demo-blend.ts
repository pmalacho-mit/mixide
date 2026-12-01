// 01 Silent Treatment (William Orbit Mix) -> 03 Fireball (feat. John Ryan)
//
// Made in the Lab: 32 bars of overlap, a bass swap.
// silentTreatment's bar 73 meets fireball's bar 1; both play at 118.5 BPM through the overlap.

import { parallel } from "../packages/core/src/api.ts";
import silentTreatment from "../songs/01 Silent Treatment (William Orbit Mix).m4a";
import fireball from "../songs/03 Fireball (feat. John Ryan).m4a";

// Rulers: the overlap, in each song's own bars.
const aOut = silentTreatment.slice(silentTreatment.bar(73), silentTreatment.bar(105));
const bIn = fireball.slice(fireball.bar(1), fireball.bar(33));

// 01 Silent Treatment (William Orbit Mix) loses its bass at bar 17 of the overlap, then fades.
const outgoing = silentTreatment
  .tempo(114, silentTreatment.bar(65))
  .tempo(118.5, aOut.start, "linear")        // reach the shared tempo as the overlap begins
  .effects({ eq: "eq3" })
  .eq.low(-60, aOut.bar(17))            // A's bass out…
  .gain(0, aOut.bar(17))
  .gain(-60, aOut.end, "smooth");

// 03 Fireball (feat. John Ryan) comes in without bass and takes the low end at bar 17.
const incoming = fireball
  .tempo(118.5, bIn.start)
  .tempo(118.5, bIn.end)
  .tempo(123, fireball.bar(41), "linear")   // back to its own tempo after the overlap
  .effects({ eq: "eq3" })
  .eq.low(-60, bIn.start)
  .eq.low(0, bIn.bar(17))               // …B's bass in, on the same bar
  .gain(-12, bIn.start)
  .gain(0, bIn.bar(17), "smooth");

// 8 bars of silentTreatment before the overlap, 8 of fireball after it.
export default parallel(
  outgoing.slice(silentTreatment.bar(65), aOut.end),
  incoming.slice(bIn.start, fireball.bar(41)).startAt(aOut.start),
);
