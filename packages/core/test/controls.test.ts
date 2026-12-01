// Control evaluation (spec section 4): an implicit neutral keyframe at the start, four shapes,
// per-beat ramps at markers and per-second ramps at seconds(), holding after the last keyframe,
// and keyframes folded in where a piece is cut.
import assert from "node:assert/strict";
import { test } from "node:test";
import { lineValue, shapeAt } from "../src/lines.ts";
import { parallel, resolve, seconds } from "../src/index.ts";
import { asBus, clips, curveAt, near, onlyClip, steady } from "./helpers.ts";

test("the shapes, a fraction of the way between two values", () => {
  near(shapeAt("jump", 0.5, 0, 10), 0);
  near(shapeAt("jump", 1, 0, 10), 10);
  near(shapeAt("linear", 0.25, 0, 10), 2.5);
  near(shapeAt("exp", 0.5, 20, 2000), 200);
  near(shapeAt("exp", 0.5, 0, -60), -30, 1e-9, "exp with a zero end is linear");
  near(shapeAt("smooth", 0.25, 0, 10), 1.5625);
  near(shapeAt("smooth", 0.5, 0, 10), 5);
});

test("jump: untouched until the keyframe, then the new value", () => {
  const s = steady();
  const c = onlyClip(resolve(s.gain(-60, s.beat(-1))));
  assert.deepEqual(
    c.controls.gain.points.map((p) => [p.t, p.value, p.shape]),
    [[63.5, -60, "jump"]],
  );
  near(curveAt(c.controls.gain, 63.4, c.start), 0);
  near(curveAt(c.controls.gain, 63.5, c.start), -60);
});

test("linear, exp and smooth ramp from the neutral value at the source's start, then hold", () => {
  const s = steady();
  const at = (c: ReturnType<typeof onlyClip>, cv: Parameters<typeof curveAt>[0], t: number) => curveAt(cv, t, c.start, c.beats);
  const lin = onlyClip(resolve(s.gain(-60, s.bar(5), "linear"))); // bar 5 is at 8 s
  assert.deepEqual(lin.controls.gain.points.map((p) => [p.t, p.value, p.shape, p.per]), [[8, -60, "linear", "beat"]]);
  near(at(lin, lin.controls.gain, 2), -15);
  near(at(lin, lin.controls.gain, 4), -30);
  near(at(lin, lin.controls.gain, 30), -60, 1e-9, "holds after the last keyframe");

  const sm = onlyClip(resolve(s.gain(-60, s.bar(5), "smooth")));
  near(at(sm, sm.controls.gain, 2), -9.375);
  near(at(sm, sm.controls.gain, 4), -30);

  const ex = onlyClip(resolve(s.effects({ sweep: "highpass" }).sweep.cutoff(2000, s.bar(5), "exp")));
  const cutoff = ex.controls.effects[0].controls.cutoff;
  assert.equal(cutoff.neutral, 20);
  near(at(ex, cutoff, 4), 200, 1e-6, "from the neutral 20 Hz, equal ratios per beat");
  near(at(ex, cutoff, 2), 20 * Math.pow(100, 0.25));
  assert.equal(ex.controls.effects[0].controls.q.points.length, 0, "an untouched control is neutral");

  const fade = onlyClip(resolve(s.gain(0, s.bar(3)).gain(-60, s.bar(5), "smooth")));
  near(at(fade, fade.controls.gain, 3), 0, 1e-9, "untouched before the first keyframe");
  near(at(fade, fade.controls.gain, 6), -30);
  near(at(fade, fade.controls.gain, 9), -60);
});

test("a ramp is even per beat at a marker and per second at seconds()", () => {
  // 120 BPM slowing to 60 over the first 16 beats: bar 5 at 16 ln 2 s; beat 8 (half way) at 16 ln(4/3) s.
  const s = steady();
  const ramp = s.tempo(60, s.bar(5), "linear");
  const tBar5 = 16 * Math.LN2;
  const tBeat8 = 16 * Math.log(4 / 3);
  near(onlyClip(resolve(ramp)).bars[4].t, tBar5);

  const perBeat = onlyClip(resolve(ramp.gain(-60, ramp.bar(5), "linear")));
  assert.equal(perBeat.controls.gain.points[0].per, "beat");
  near(perBeat.beats[8], tBeat8);
  near(curveAt(perBeat.controls.gain, tBeat8, perBeat.start, perBeat.beats), -30, 1e-6, "half way in beats");

  const perSecond = onlyClip(resolve(ramp.gain(-60, seconds(tBar5), "linear")));
  assert.equal(perSecond.controls.gain.points[0].per, "second");
  near(perSecond.controls.gain.points[0].t, tBar5);
  near(curveAt(perSecond.controls.gain, tBar5 / 2, perSecond.start, perSecond.beats), -30, 1e-6, "half way in seconds");
  assert.ok(Math.abs(curveAt(perSecond.controls.gain, tBeat8, perSecond.start) + 30) > 1, "the two differ under a tempo change");
});

test("on a Mix, a per-beat ramp is written as one point per beat of the marker's layer", () => {
  const s = steady();
  const slow = s.tempo(60, s.bar(5), "linear");
  const bus = asBus(resolve(parallel(slow).gain(-60, slow.bar(5), "linear")).root);
  const pts = bus.controls.gain.points;
  assert.equal(pts.length, 16, "one per beat up to bar 5");
  assert.ok(pts.every((p) => p.per === "second"));
  near(curveAt(bus.controls.gain, 16 * Math.log(4 / 3), bus.start), -30);
});

test("where a piece is cut from a decorated source, a ramp in progress continues exactly", () => {
  const s = steady();
  const faded = s.gain(-64, s.end, "linear"); // -0.5 dB per beat over 128 beats
  const piece = faded.slice(faded.bar(9), faded.bar(13)); // beats 32 to 48
  const c = onlyClip(resolve(piece));
  assert.deepEqual(
    c.controls.gain.points.map((p) => [p.t, p.value, p.shape]),
    [
      [0, -16, "jump"],
      [8, -24, "linear"],
    ],
  );
  near(curveAt(c.controls.gain, 4, c.start, c.beats), -20);
  // a cut smooth ramp is written as short linear steps, close to the real curve
  const sm = onlyClip(resolve(s.gain(-60, s.end, "smooth").slice(s.bar(9), s.bar(13))));
  const smooth = (u: number) => -60 * (3 * (u / 128) ** 2 - 2 * (u / 128) ** 3);
  for (const t of [1, 3.3, 7.9]) near(curveAt(sm.controls.gain, t, sm.start, sm.beats), smooth(32 + 2 * t), 0.05);
  // a piece that starts after a jump carries the jumped-to value
  const after = onlyClip(resolve(s.gain(-6, s.bar(2)).slice(s.bar(5))));
  assert.deepEqual(after.controls.gain.points.map((p) => [p.t, p.value]), [[0, -6]]);
});

test("keyframes at the same place keep call order: the later one wins", () => {
  const s = steady();
  const c = onlyClip(resolve(s.gain(-6, s.bar(2)).gain(-12, s.bar(2))));
  near(curveAt(c.controls.gain, 2.5, c.start), -12);
  // and a keyframe added before an existing one is sorted into place
  const d = onlyClip(resolve(s.gain(-12, s.bar(5)).gain(-6, s.bar(2))));
  assert.deepEqual(d.controls.gain.points.map((p) => p.value), [-6, -12]);
});

test("lineValue: implicit neutral keyframe at the origin, hold after the last", () => {
  const line = { neutral: 0, origin: 0, keys: [{ x: 4, value: -12, shape: "linear" as const, per: "beat" as const, nodeId: 1 }] };
  const prog = (x0: number, x1: number, x: number) => (x - x0) / (x1 - x0);
  near(lineValue(line, 0, prog), 0);
  near(lineValue(line, 1, prog), -3);
  near(lineValue(line, 10, prog), -12);
});

test("effects keep their order and are in signal order on the clip", () => {
  const s = steady();
  const fx = s.effects({ sweep: "highpass", verb: "reverb" }).effects({ echo: { type: "delay", time: { unit: "beats", value: 3 } } });
  const c = onlyClip(resolve(fx));
  assert.deepEqual(c.controls.effects.map((e) => `${e.name}:${e.kind}`), ["sweep:highpass", "verb:reverb", "echo:delay"]);
  near(c.controls.effects[2].settings?.time, 1.5, 1e-9, "3 beats at 120 BPM");
  assert.equal(clips(resolve(fx).root).length, 1);
});
