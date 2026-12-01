// Marker resolution (spec section 4): on the marker's source, on what that was made from, on what
// was made from it, inside a Mix containing it; anywhere else an error; ambiguous inside a repeat.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parallel, resolve, serial } from "../src/index.ts";
import { asBus, clips, near, onlyClip, song, steady, throwsMix } from "./helpers.ts";

const lastGainT = (tl: ReturnType<typeof resolve>) => {
  const c = clips(tl.root);
  return c[0].controls.gain.points.at(-1)!.t;
};

test("bar(n) and beat(n) are the source's own, counted from 1", () => {
  const s = steady();
  assert.deepEqual(s.bar(1).at, { beat: 0 });
  assert.deepEqual(s.bar(9).at, { beat: 32 });
  assert.deepEqual(s.bar(-1).at, { beat: 124 });
  assert.deepEqual(s.bar(-16).at, { beat: 64 });
  assert.deepEqual(s.beat(1).at, { beat: 0 });
  assert.deepEqual(s.beat(-1).at, { beat: 127 });
  assert.equal(s.bar(3).label, "bar 3");
  assert.equal(s.bar(3).of, s);

  const piece = s.slice(s.bar(9), s.bar(13));
  assert.deepEqual(piece.bar(1).at, { beat: 0 }, "a slice counts its own bars");
  assert.equal(piece.info.bars, 4);
  assert.equal(piece.info.beats, 16);
  near(piece.info.seconds, 8);
  assert.deepEqual(piece.bar(5).at, { beat: 16 }, "bar(n + 1) is the bar line where the source ends");
  assert.deepEqual(piece.bar(-1).at, { beat: 12 });
  throwsMix(() => piece.bar(6), "bar-out-of-range", /only 4 bars/);
  throwsMix(() => piece.bar(-5), "bar-out-of-range");
  throwsMix(() => piece.beat(18), "bar-out-of-range");
});

test("a marker resolves on what its source was made from, on what was made from that, and across", () => {
  const s = steady();
  const ruler = s.slice(s.bar(9), s.bar(17));
  // up: a ruler's marker on the whole song (bar 3 of the ruler is bar 11 of the song: 20 s)
  near(lastGainT(resolve(s.gain(-6, ruler.bar(3)))), 20);
  // down: the song's marker on a piece of it
  near(lastGainT(resolve(s.slice(s.bar(5)).gain(-6, s.bar(11)))), 12);
  // across: the ruler's markers on a sibling slice
  const other = s.slice(s.bar(5), s.bar(21));
  const cut = other.slice(ruler.start, ruler.end);
  near(cut.info.seconds, 16);
  near(onlyClip(resolve(cut)).map[0][1], 16, 1e-9, "starts at bar 9 of the song");
  // through many steps, each a node
  const deep = s.tempo(120).effects({ lp: "lowpass" }).gain(-3).slice(s.bar(2)).slice(ruler.bar(2));
  near(onlyClip(resolve(deep)).map[0][1], 18);
  // the origin of a slice is a marker of its parent
  assert.equal(cut.origin?.of, other);
  assert.equal(cut.parent, other);
  assert.equal(s.parent, undefined);
});

test("a marker of an unrelated source is an error", () => {
  const a = steady("a");
  const b = steady("b");
  throwsMix(() => b.gain(-6, a.bar(2)), "unresolvable-marker", /is not a place in this source/);
  throwsMix(() => b.slice(a.bar(2)), "unresolvable-marker");
});

test("inside a Mix, a marker resolves in the layer made from its source, even nested", () => {
  const a = steady("a");
  const b = song("b", { bpm: 100, seconds: 60 });
  const aOutro = a.slice(a.bar(-8)); // bar 25 of a: 48 s
  const bIntro = b.slice(b.bar(1), b.bar(5)); // 16 beats at 100 BPM: 9.6 s
  const mix = parallel(a, b.startAt(aOutro.start));
  const [, cb] = clips(resolve(mix).root);
  near(cb.start, 48);
  const faded = mix.gain(-12, bIntro.end);
  near(asBus(resolve(faded).root).controls.gain.points.at(-1)!.t, 48 + 9.6);
  // the same marker one Mix further out
  const set = serial(steady("c"), mix).gain(-6, bIntro.end);
  near(asBus(resolve(set).root).controls.gain.points.at(-1)!.t, 64 + 48 + 9.6);
  // and a Mix's own start and end, from a Mix made from it
  const swept = mix.effects({ hp: "highpass" }).hp.cutoff(1000, mix.end, "exp");
  near(asBus(resolve(swept).root).controls.effects[0].controls.cutoff.points.at(-1)!.t, 48 + 60);
});

test("inside a repeat, a marker of the repeated piece (or what it was made from) is ambiguous", () => {
  const s = steady();
  const piece = s.slice(s.bar(1), s.bar(2));
  const loop = piece.repeat(4);
  const e = throwsMix(() => loop.gain(-6, piece.end), "ambiguous-marker", /repeat\(4\)/);
  assert.match(e.message, /falls once in every repetition/);
  throwsMix(() => loop.gain(-6, s.bar(1)), "ambiguous-marker");
  throwsMix(() => serial(loop).gain(-6, piece.end), "ambiguous-marker");
  // the repeat's own markers are fine, and so is repeat(1)
  near(loop.info.seconds, 8);
  near(asBus(resolve(loop.gain(-6, loop.bar(3))).root).controls.gain.points.at(-1)!.t, 4);
  near(asBus(resolve(piece.repeat(1).gain(-6, piece.end)).root).controls.gain.points.at(-1)!.t, 2);
});

test("a marker that falls in two layers at different times is an error; one outside its layer does not count", () => {
  const s = steady();
  const m = parallel(s.slice(s.bar(1), s.bar(9)), s.slice(s.bar(5), s.bar(13)));
  throwsMix(() => m.gain(-6, s.bar(6)), "ambiguous-marker", /more than one layer/);
  // bar 11 lies only inside the second layer (song 20 s, which starts at song 8 s)
  near(asBus(resolve(m.gain(-6, s.bar(11))).root).controls.gain.points.at(-1)!.t, 12);
  // two layers made from one source with the same timing agree, so that is fine
  const stems = parallel(s.stem("drums"), s.without("drums")).gain(-6, s.bar(3));
  near(asBus(resolve(stems).root).controls.gain.points.at(-1)!.t, 4);
});

test("Track.marker() is a cue point of the song, usable on any piece of it", () => {
  const s = song("cues", { bpm: 120, seconds: 64, markers: { drop: 9 } });
  assert.deepEqual(s.marker("drop").at, { beat: 32 });
  assert.equal(s.marker("drop").label, "drop");
  const tail = s.slice(s.bar(5));
  const build = tail.slice(undefined, tail.marker("drop"));
  near(build.info.seconds, 8);
  assert.deepEqual([...(s.meta.markers as unknown as string[])], ["drop"]);
  throwsMix(() => s.marker("outro"), "unresolvable-marker", /"drop"/);
});

test("doubleTime and halfTime count the same audio as twice or half as many beats; markers stay put", () => {
  const s = steady();
  const d = s.doubleTime();
  assert.equal(d.info.beats, 256);
  assert.equal(d.info.bars, 64);
  near(d.info.bpm, 240);
  near(d.info.seconds, 64);
  near(lastGainT(resolve(d.gain(-6, s.bar(9)))), 16, 1e-9, "a marker of s on d");
  near(d.slice(d.bar(2)).info.seconds, 63, 1e-9, "d's bar 2 is 4 of its beats in: 1 s");
  const h = s.halfTime();
  assert.equal(h.info.beats, 64);
  assert.equal(h.info.bars, 16);
  near(h.info.bpm, 60);
  near(lastGainT(resolve(h.gain(-6, s.bar(9)))), 16);
  near(h.slice(h.bar(2)).info.seconds, 60, 1e-9, "h's bar 2 is s's bar 3");
});
