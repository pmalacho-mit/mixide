// Bar 1 is a source's first real bar line (author, 2026-12-01). The beats before it are a pickup,
// reached with start and seconds(); Musical points count from bar 1; slices follow the same rule
// (docs/questions.md 1).
import assert from "node:assert/strict";
import { test } from "node:test";
import { bars, beats, resolve, seconds } from "../src/index.ts";
import { near, onlyClip, song, throwsMix } from "./helpers.ts";

// 0.3 s of silence, then two pickup beats, then bar 1 at 1.3 s; 120 BPM.
const withPickup = () => song("pickup", { bpm: 120, seconds: 40 }, { lead: 0.3, pickup: 2 });

test("bar 1 is the first bar line, not the start", () => {
  const p = withPickup();
  assert.deepEqual(p.bar(1).at, { beat: 2 });
  assert.deepEqual(p.beat(1).at, { beat: 2 }, "beat 1 is bar 1's first beat");
  assert.deepEqual(p.grid.beats.slice(0, 3), [0.3, 0.8, 1.3]);
  assert.deepEqual(p.grid.downbeats.slice(0, 2), [2, 6]);
  const c = onlyClip(resolve(p));
  near(c.pickupUntil, 1.3);
  assert.deepEqual(c.bars[0], { t: 1.3, bar: 1 });
  near(c.beats[0], 0.3);
  near(c.start, 0);
});

test("Musical points count from bar 1: bars(8) is bar 9, beats(0) is bar 1", () => {
  const p = withPickup();
  near(onlyClip(resolve(p.slice(beats(0)))).map[0][1], 1.3);
  near(onlyClip(resolve(p.slice(bars(2)))).map[0][1], 1.3 + 4);
  near(onlyClip(resolve(p.slice(beats(3)))).map[0][1], 1.3 + 1.5);
  near(onlyClip(resolve(p.gain(-6, bars(1)))).controls.gain.points[0].t, 3.3);
});

test("the pickup is reached with start and seconds(), and has no bar numbers", () => {
  const p = withPickup();
  const pick = p.slice(p.start, p.bar(1));
  near(pick.info.seconds, 1.3);
  assert.equal(pick.info.bars, 0);
  assert.equal(pick.info.beats, 2);
  throwsMix(() => pick.bar(1), "bar-out-of-range", /no bar lines/);
  near(onlyClip(resolve(p.gain(-6, seconds(0.5)))).controls.gain.points[0].t, 0.5);
  near(onlyClip(resolve(p.slice(seconds(0.5)))).map[0][1], 0.5);
  throwsMix(() => p.bar(0), "bar-out-of-range", /pickup, reached with start or seconds\(\)/);
});

test("a slice that starts mid-bar: its bar 1 is the next bar line, the part before is its pickup", () => {
  const p = withPickup();
  const q = p.slice(p.beat(3)); // the third beat of bar 1: 2.3 s
  assert.deepEqual(q.grid.beats.slice(0, 3), [0, 0.5, 1]);
  assert.deepEqual(q.grid.downbeats[0], 2);
  near(onlyClip(resolve(q.slice(q.bar(1)))).map[0][1], 3.3, 1e-9, "q's bar 1 is p's bar 2");
  near(onlyClip(resolve(q)).pickupUntil, 1);
  // a slice cut on a bar line has no pickup
  assert.equal(onlyClip(resolve(p.slice(p.bar(2)))).pickupUntil, undefined);
});
