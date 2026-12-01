// Tempo to time (spec section 4): beats are the coordinate; with no tempo keyframes the recorded
// grid (drift and all); with any, the integral of 60 / tempo over beats, starting from the
// recorded tempo at the source's start.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bars, beats, resolve, seconds } from "../src/index.ts";
import { near, onlyClip, song, steady } from "./helpers.ts";

const barTime = (c: ReturnType<typeof onlyClip>, n: number) => c.bars.find((b) => b.bar === n)!.t;

test("constant: one keyframe at the start pins the whole source", () => {
  const s = steady().tempo(130);
  near(s.info.seconds, (128 * 60) / 130);
  near(s.info.bpm, 130);
  const c = onlyClip(resolve(s));
  near(barTime(c, 2), (4 * 60) / 130);
  assert.ok(c.tempo.every((x) => Math.abs(x.bpm - 130) < 1e-9));
  // the map runs song time against mix time at 120/130
  const [m0, m1] = [c.map[0], c.map[c.map.length - 1]];
  near((m1[1] - m0[1]) / (m1[0] - m0[0]), 130 / 120);
});

test("linear ramp: time is the integral of 60 / tempo over beats", () => {
  const s = steady();
  const r = s.tempo(120, s.bar(1)).tempo(60, s.bar(3), "linear"); // 8 beats from 120 to 60
  const c = onlyClip(resolve(r));
  near(barTime(c, 3), 8 * Math.LN2, 1e-9);
  near(barTime(c, 4), 8 * Math.LN2 + 4, 1e-9, "then 60 BPM");
  near(r.info.seconds, 8 * Math.LN2 + 120);
  assert.equal(r.info.bpm, undefined, "not one steady tempo");
  // tempo samples at each beat: 120, 112.5, ... 60
  assert.deepEqual(c.tempo.slice(0, 9).map((x) => x.bpm), [120, 112.5, 105, 97.5, 90, 82.5, 75, 67.5, 60]);
});

test("jump: hold, then change at the keyframe", () => {
  const s = steady();
  const c = onlyClip(resolve(s.tempo(120, s.bar(1)).tempo(60, s.bar(3))));
  near(barTime(c, 3), 4);
  near(barTime(c, 4), 8);
});

test("exp ramp: equal tempo ratios per beat", () => {
  const s = steady();
  const c = onlyClip(resolve(s.tempo(60, s.bar(3), "exp")));
  // ∫ 60 / (120 * 2^(-x/8)) dx over 8 beats = 8 / ln 2 * (2 - 1) / 2
  near(barTime(c, 3), 4 / Math.LN2, 1e-9);
  near(c.tempo[4].bpm, 120 / Math.SQRT2, 1e-6);
});

test("smooth ramp: eased tempo, integrated numerically", () => {
  const s = steady();
  const c = onlyClip(resolve(s.tempo(60, s.bar(3), "smooth")));
  // midpoint tempo is 90; total time between the linear (8 ln 2) and the jump-at-end (4) cases
  near(c.tempo[4].bpm, 90);
  const t3 = barTime(c, 3);
  assert.ok(t3 > 4 && t3 < 8, `bar 3 at ${t3}`);
  // check against a fine Riemann sum
  let sum = 0;
  const n = 100000;
  for (let i = 0; i < n; i++) {
    const f = (i + 0.5) / n;
    sum += (60 / (120 - 60 * f * f * (3 - 2 * f))) * (8 / n);
  }
  near(t3, sum, 1e-6);
});

test("a first keyframe that ramps starts from the recorded tempo at the source's start", () => {
  const s = song("rec", { bpm: 120, seconds: 64 });
  const c = onlyClip(resolve(s.tempo(100, s.bar(5), "linear"))); // 16 beats from 120 to 100
  near(barTime(c, 5), ((60 * 16) / (100 - 120)) * Math.log(100 / 120), 1e-9);
  near(c.tempo[0].bpm, 120);
});

test("the recorded tempo at the start is measured over the first bar, not one jittery beat", () => {
  // detected beats quantised to 20 ms: intervals alternate 0.52 s and 0.48 s, 120 BPM on average
  const s = song("jitter", { bpm: 120, seconds: 32 }, { drift: (i) => (i % 2 ? 0.02 : 0) });
  const c = onlyClip(resolve(s.tempo(100, s.bar(5), "linear")));
  near(c.tempo[0].bpm, 120, 1e-9);
  near(barTime(c, 5), ((60 * 16) / (100 - 120)) * Math.log(100 / 120), 1e-9);
});

test("with no tempo keyframes the recorded grid is kept, drift and all", () => {
  const drift = (i: number) => 0.012 * Math.sin(i / 3);
  const s = song("drift", { bpm: 120, seconds: 32 }, { drift });
  const c = onlyClip(resolve(s));
  for (const k of [0, 5, 17, 40]) near(c.beats[k], k * 0.5 + drift(k), 1e-9, `beat ${k}`);
  // map: mix time equals song time
  for (const [m, t] of c.map) near(m, t, 1e-9);
  assert.equal(s.info.bpm, undefined, "a drifting grid has no single tempo");
  // and with one keyframe, the timing follows it exactly instead
  near(s.tempo(120).info.seconds, 32, 0.05);
  assert.deepEqual(new Set(onlyClip(resolve(s.tempo(120))).tempo.map((x) => x.bpm)), new Set([120]));
});

test("tempo changes when a beat happens, never which beat it is", () => {
  const s = steady();
  const m = s.bar(9); // made before any tempo call
  const fast = s.tempo(240);
  const c = onlyClip(resolve(fast.gain(-6, m)));
  near(c.controls.gain.points.at(-1)!.t, 8);
  near(fast.info.seconds, 32);
  near(fast.slice(m).info.seconds, 24, 1e-9, "96 beats at 240 BPM");
});

test("extend(bars) adds beats that follow the tempo control; extend's place in the chain does not matter", () => {
  const s = steady();
  const two = s.slice(s.bar(1), s.bar(3)); // 8 beats, 4 s
  const e = two.extend(bars(1));
  assert.equal(e.info.beats, 12);
  assert.equal(e.info.bars, 3);
  near(e.info.seconds, 6, 1e-9, "the last recorded bar's tempo");
  assert.deepEqual(e.bar(-1).at, { beat: 8 }, "bar(-1) is the added bar");
  near(two.tempo(60).extend(bars(1)).info.seconds, 12);
  near(two.extend(bars(1)).tempo(60).info.seconds, 12);
  near(two.extend(beats(2)).info.seconds, 5);
  // seconds stay seconds whatever the tempo, wherever extend() is in the chain
  near(two.extend(seconds(2)).tempo(60).info.seconds, 10);
  near(two.tempo(60).extend(seconds(2)).info.seconds, 10);
  const c = onlyClip(resolve(two.extend(seconds(2))));
  near(c.audioEnd, 4);
  near(c.end, 6);
});
