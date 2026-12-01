// Shared by the core tests: synthetic songs (no audio needed), and a reader for resolved curves
// that follows the contract in resolved.ts, so tests check what a renderer would do.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Track, TrackMeta } from "../src/api.ts";
import { createTrack, MixError, syntheticAnalysis, type SyntheticOptions, type SyntheticSong } from "../src/index.ts";
import type { Bus, Clip, Item, Timeline } from "../src/resolved.ts";

export function song(name: string, s: SyntheticSong, opts?: SyntheticOptions): Track<TrackMeta & { markers: string }> {
  return createTrack(`songs/${name}.mp3`, syntheticAnalysis(s, opts));
}

/** 120 BPM, 4/4, 64 s: beat k at k/2 s, bar n at (n - 1) * 2 s, 32 bars. */
export const steady = (name = "steady", extra: Partial<SyntheticSong> = {}, opts?: SyntheticOptions) => song(name, { bpm: 120, seconds: 64, ...extra }, opts);

export function near(actual: number | undefined, expected: number, eps = 1e-6, what = ""): void {
  assert.ok(actual !== undefined && Math.abs(actual - expected) <= eps, `${what ? what + ": " : ""}expected ${expected}, got ${actual}`);
}

export function clips(it: Item): Clip[] {
  return it.kind === "clip" ? [it] : it.items.flatMap(clips);
}
export function onlyClip(tl: Timeline): Clip {
  const cs = clips(tl.root);
  assert.equal(cs.length, 1, `expected one clip, got ${cs.length}`);
  return cs[0];
}
export function asBus(it: Item): Bus {
  assert.equal(it.kind, "bus");
  return it as Bus;
}

type CurveLike = { readonly neutral: number; readonly points: ReadonlyArray<{ t: number; value: number; shape: string; per: string }> };

/** The beat coordinate at time t through a clip's beats (extended at both ends). */
export function beatCoord(beats: readonly number[]): (t: number) => number {
  return (t) => {
    const n = beats.length;
    if (n < 2) return t;
    if (t <= beats[0]) return (t - beats[0]) / (beats[1] - beats[0]);
    if (t >= beats[n - 1]) return n - 1 + (t - beats[n - 1]) / (beats[n - 1] - beats[n - 2]);
    let i = 0;
    while (beats[i + 1] < t) i++;
    return i + (t - beats[i]) / (beats[i + 1] - beats[i]);
  };
}

function shapeAt(shape: string, f: number, v0: number, v1: number): number {
  const g = Math.min(1, Math.max(0, f));
  if (shape === "linear") return v0 + (v1 - v0) * g;
  if (shape === "smooth") return v0 + (v1 - v0) * g * g * (3 - 2 * g);
  if (shape === "exp") return (v0 > 0 && v1 > 0) || (v0 < 0 && v1 < 0) ? v0 * Math.pow(v1 / v0, g) : v0 + (v1 - v0) * g;
  return g < 1 ? v0 : v1;
}

/** A resolved Curve's value at time t, read as resolved.ts says. */
export function curveAt(c: CurveLike, t: number, start: number, beats?: readonly number[]): number {
  let pt = start;
  let pv = c.neutral;
  for (const p of c.points) {
    if (t < p.t - 1e-12) {
      if (p.shape === "jump" || p.t <= pt) return pv;
      let f: number;
      if (p.per === "beat" && beats && beats.length >= 2) {
        const b = beatCoord(beats);
        f = (b(t) - b(pt)) / (b(p.t) - b(pt));
      } else f = (t - pt) / (p.t - pt);
      return shapeAt(p.shape, f, pv, p.value);
    }
    pt = Math.max(pt, p.t);
    pv = p.value;
  }
  return pv;
}

/** Run fn, expecting a MixError; returns it. */
export function throwsMix(fn: () => unknown, code?: string, pattern?: RegExp): MixError {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof MixError, `expected a MixError, got ${e instanceof Error ? e.stack : String(e)}`);
    if (code) assert.equal(e.code, code, e.message);
    if (pattern) assert.match(e.message, pattern);
    return e;
  }
  assert.fail("expected an error");
}

/** Line and column of `needle` on the line carrying the comment `// @${tag}` in a file. */
export function posOf(file: URL, tag: string, needle: string): { line: number; col: number } {
  const lines = readFileSync(file, "utf8").split("\n");
  const i = lines.findIndex((l) => l.includes(`// @${tag}`));
  assert.ok(i >= 0, `no line tagged @${tag}`);
  const col = lines[i].indexOf(needle);
  assert.ok(col >= 0, `"${needle}" not on the line tagged @${tag}`);
  return { line: i + 1, col: col + 1 };
}
