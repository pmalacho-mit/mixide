import baby from "../songs/baby.mp3";
import pegate from "../songs/pegate.mp3";
import { mix, ramp } from "./stub.ts";

// type-level checks: literal metadata flows through the import
const bpm: 128 = baby.meta.bpm;
const key: "Cm" = pegate.meta.key;

const outro = baby.from(81).until(97)
  .gain(ramp(0, -60, 8));

const intro = pegate.from(1).until(33)
  .matchKey(baby)
  .pitch(ramp(-2, 0, 16));

export default mix(outro, intro);
