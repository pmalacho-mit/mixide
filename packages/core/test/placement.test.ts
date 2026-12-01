// serial, parallel, startAt, extend, repeat, stems, and Mix slices, as placed in a Timeline.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bars, fromSampler, parallel, resolve, seconds, serial } from "../src/index.ts";
import { asBus, clips, curveAt, near, onlyClip, song, steady, throwsMix } from "./helpers.ts";

test("serial plays one after another", () => {
  const s = steady();
  const a = s.slice(s.bar(1), s.bar(3)); // 4 s
  const b = s.slice(s.bar(9), s.bar(10)); // 2 s
  const tl = resolve(serial(a, b, a));
  near(tl.seconds, 10);
  const bus = asBus(tl.root);
  assert.equal(bus.arrangement, "serial");
  const cs = clips(bus);
  assert.deepEqual(cs.map((c) => [c.start, c.end, c.map[0][1]]), [
    [0, 4, 0],
    [4, 6, 16],
    [6, 10, 0],
  ]);
  assert.notEqual(cs[0].id, cs[2].id, "clip ids are unique within a timeline");
});

test("parallel starts layers together unless startAt says otherwise; it lasts as long as its longest layer", () => {
  const a = steady("a");
  const b = song("b", { bpm: 120, seconds: 20 });
  const c = song("c", { bpm: 120, seconds: 10 });
  near(resolve(parallel(a, b)).seconds, 64);
  assert.deepEqual(clips(resolve(parallel(a, b)).root).map((x) => x.start), [0, 0]);
  const placed = resolve(parallel(a, b.startAt(seconds(3))));
  near(clips(placed.root)[1].start, 3);
  // layers placed by each other's markers, listed in any order
  const chain = parallel(c.startAt(b.bar(3)), b.startAt(a.bar(5)), a);
  const [cc, cb, ca] = clips(resolve(chain).root);
  near(ca.start, 0);
  near(cb.start, 8);
  near(cc.start, 12);
  near(resolve(chain).seconds, 64);
  const long = parallel(a.slice(a.bar(1), a.bar(2)), b.startAt(seconds(50)));
  near(resolve(long).seconds, 70);
});

test("startAt is only for parallel, and never at bars", () => {
  const a = steady("a");
  const b = steady("b");
  throwsMix(() => serial(a, b.startAt(seconds(2))), "invalid-call", /only places a layer inside parallel/);
  throwsMix(() => b.startAt(bars(4) as never), "invalid-point", /whose bars/);
  const c = steady("c");
  const e = throwsMix(() => parallel(a, b.startAt(c.bar(2))), "unresolvable-marker", /not in any other layer/);
  assert.match(e.message, /startAt/);
});

test("nothing is heard past a source's end; extend adds silence that controls and effects run through", () => {
  const s = steady();
  const piece = s.slice(s.bar(1), s.bar(3)).effects({ verb: "reverb" }).verb.mix(0.4);
  const plain = onlyClip(resolve(piece));
  near(plain.end, 4);
  near(plain.audioEnd, 4);
  const rung = onlyClip(resolve(piece.extend(seconds(3)).gain(-60, seconds(6), "linear")));
  near(rung.audioEnd, 4);
  near(rung.end, 7);
  assert.equal(rung.controls.effects[0].name, "verb");
  near(curveAt(rung.controls.gain, 5, rung.start), -50, 1e-9, "the fade runs on through the silence");
  // extend(bars) on a source: more beats and bar lines, the last one added
  const e = s.slice(s.bar(1), s.bar(3)).extend(bars(2));
  const ec = onlyClip(resolve(e));
  near(ec.audioEnd, 4);
  near(ec.end, 8);
  assert.equal(ec.beats.length, 16);
  assert.deepEqual(ec.bars.map((b) => b.bar), [1, 2, 3, 4]);
  // a Mix extends by seconds only
  const m = parallel(s.slice(s.bar(1), s.bar(2))).extend(seconds(1));
  near(resolve(m).seconds, 3);
  near(asBus(resolve(m).root).end, 3);
  throwsMix(() => (m as unknown as { extend(b: unknown): unknown }).extend(bars(1)), "invalid-length", /no bars or beats/);
});

test("repeat: one clip per repetition, each as the piece was; later controls apply to the whole", () => {
  const s = steady();
  const piece = s.slice(s.bar(9), s.bar(10)).gain(-60, s.bar(10), "linear"); // a fade within each bar
  const loop = piece.repeat(3).gain(-6);
  near(loop.info.seconds, 6);
  assert.equal(loop.info.beats, 12);
  const bus = asBus(resolve(loop).root);
  assert.equal(bus.nodeId, loop.node.id);
  const cs = clips(bus);
  assert.deepEqual(cs.map((c) => [c.start, c.end, c.map[0][1], c.map.at(-1)![1]]), [
    [0, 2, 16, 18],
    [2, 4, 16, 18],
    [4, 6, 16, 18],
  ]);
  for (const c of cs) near(curveAt(c.controls.gain, c.start + 1, c.start, c.beats), -30, 1e-9, `clip ${c.id}`);
  near(curveAt(bus.controls.gain, 5, bus.start), -6, 1e-9, "the repeat's own gain is on the bus");
  assert.deepEqual(cs.map((c) => c.bars.map((b) => b.bar)), [[1], [2], [3]], "bars counted by the repeat");
  // the piece's effects belong to each repetition and take no new keyframes after repeat()
  const fx = s.slice(s.bar(1), s.bar(2)).effects({ v: "reverb" }).repeat(2);
  throwsMix(() => fx.v.mix(0.5), "invalid-effect", /belongs to the piece that was repeated/);
  throwsMix(() => s.repeat(0), "invalid-call");
});

test("stems are recorded on the clip; a Mix pushes them down", () => {
  const s = steady();
  assert.deepEqual(onlyClip(resolve(s.stem("drums"))).stem, { keep: "drums" });
  assert.deepEqual(onlyClip(resolve(s.without("drums", "bass"))).stem, { without: ["drums", "bass"] });
  assert.deepEqual(onlyClip(resolve(s.without("drums").stem("bass"))).stem, { keep: "bass" });
  assert.equal(onlyClip(resolve(s)).stem, undefined);
  throwsMix(() => s.stem("drums").stem("bass"), "invalid-call", /nothing would be left/);
  const m = parallel(s, steady("b").without("vocals")).stem("vocals");
  assert.deepEqual(clips(resolve(m.without()).root).map((c) => c.stem), [{ keep: "vocals" }, { without: ["drums", "bass", "vocals", "other"] }]);
});

test("a slice of a Mix cuts what is inside it", () => {
  const a = steady("a");
  const b = steady("b");
  const m = parallel(a, b.startAt(a.bar(9))); // b from 16 s
  const cut = m.slice(a.bar(5), b.bar(5)); // 8 s to 24 s
  const tl = resolve(cut);
  near(tl.seconds, 16);
  const [ca, cb] = clips(tl.root);
  assert.deepEqual([ca.start, ca.end, ca.map[0][1]], [0, 16, 8]);
  assert.deepEqual([cb.start, cb.end, cb.map[0][1]], [8, 16, 0]);
  // split gives the two sides
  const [before, after] = m.split(b.start);
  near(resolve(before).seconds, 16);
  near(resolve(after).seconds, 64);
});

test("a Mix's pitch is pushed into its clips; its gain and effects stay on the bus", () => {
  const s = steady();
  const m = parallel(s.slice(s.bar(1), s.bar(5)).pitch(2), s.slice(s.bar(1), s.bar(5)))
    .pitch(-3)
    .gain(-6)
    .effects({ lp: "lowpass" })
    .lp.cutoff(500, seconds(4), "exp");
  const bus = asBus(resolve(m).root);
  assert.equal(bus.controls.pitch.points.length, 0);
  near(curveAt(bus.controls.gain, 1, bus.start), -6);
  const [c1, c2] = clips(bus);
  near(curveAt(c1.controls.pitch, 3, c1.start), -1, 1e-9, "2 on the clip, -3 from the mix");
  near(curveAt(c2.controls.pitch, 3, c2.start), -3);
  assert.equal(m.info.key, undefined, "a mix of two keys has no single key");
});

test("fromSampler is a Playable in seconds, with no song", () => {
  const sm = fromSampler(seconds(2), () => [0, 0]).gain(-6).extend(seconds(1));
  const tl = resolve(sm);
  near(tl.seconds, 3);
  const c = onlyClip(tl);
  assert.match(c.song, /^sampler:\d+$/);
  near(c.audioEnd, 2);
  near(c.end, 3);
  assert.equal(c.beats.length, 0);
});
