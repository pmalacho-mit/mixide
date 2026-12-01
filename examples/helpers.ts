// Small helpers shared by the examples. Ordinary functions over the core calls.
// Because every method returns the kind of thing it was called on, a helper
// gives back exactly what it was given: a Track stays a Track, a source with
// effects keeps them.
import type { Playable, Point } from "../packages/core/src/api.ts";

/** Full volume until `from`, silent by `to`. */
export const fadeOut = <S extends Playable>(s: S, from: Point, to: Point): S =>
  s.gain(0, from).gain(-60, to, "smooth");

/** Starts at `level` dB at `from`, full volume by `to`. */
export const fadeIn = <S extends Playable>(s: S, from: Point, to: Point, level = -24): S =>
  s.gain(level, from).gain(0, to, "smooth");
