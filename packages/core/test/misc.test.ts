// keyShift and keys, Info after pitch, redetect() through a provider, and the run as JSON.
import assert from "node:assert/strict";
import { test } from "node:test";
import { camelotOf, collectRun, keyShift, parallel, resetSession, resolve, seconds, semitonesBetween, setRedetectProvider } from "../src/index.ts";
import { near, onlyClip, song, steady, throwsMix } from "./helpers.ts";

test("keys: Camelot codes and the shortest shift between keys", () => {
  assert.equal(camelotOf("Am"), "8A");
  assert.equal(camelotOf("C"), "8B");
  assert.equal(camelotOf("F#m"), "11A");
  assert.equal(camelotOf("Bbm"), "3A");
  assert.equal(semitonesBetween("Am", "F#m"), -3);
  assert.equal(semitonesBetween("F#m", "Am"), 3);
  assert.equal(semitonesBetween("Am", "C"), 0, "relative keys need no shift");
  assert.equal(semitonesBetween("C", "F#"), 6);
  assert.equal(semitonesBetween("Am", "G"), -5, "to G's relative minor, Em");
  const tidal = song("tidal", { bpm: 126, seconds: 60, key: "Am" });
  const ember = song("ember", { bpm: 126, seconds: 60, key: "F#m" });
  assert.equal(keyShift(tidal, ember), -3);
  assert.equal(keyShift(tidal.pitch(-3), ember), 0, "info.key follows pitch");
  throwsMix(() => keyShift(tidal.pitch(-3, tidal.bar(5), "linear"), ember), "invalid-call", /no single key/);
});

test("Info: key after pitch, steady bpm, a Mix's key when its layers agree", () => {
  const s = song("k", { bpm: 124, seconds: 60, key: "Em" });
  assert.deepEqual(s.info, { seconds: 60, bars: 31, beats: 124, bpm: 124, key: "Em" });
  assert.equal(s.pitch(2).info.key, "F#m");
  assert.equal(s.pitch(0.5).info.key, undefined);
  assert.equal(parallel(s, s.slice(s.bar(2))).info.key, "Em");
  assert.equal(parallel(s, s.pitch(1)).info.key, undefined);
  assert.equal(parallel(s).pitch(-2).info.key, "Dm");
  assert.equal(parallel(s).info.bpm, undefined, "a Mix has no tempo");
});

test("redetect(): a piece gets beats of its own; markers cross over by their time in the recording", () => {
  const s = steady();
  const piece = s.slice(s.bar(5), s.bar(9)); // song 8 s to 16 s
  setRedetectProvider(undefined);
  const e = throwsMix(() => piece.redetect({ bpm: 90 }), "needs-analysis", /has not been analysed on its own/);
  assert.deepEqual(e.detail, { redetect: { song: "songs/steady.mp3", hash: "synthetic", from: 8, to: 16, hint: { bpm: 90 } } });
  // the provider answers with beats at 90 BPM (in song seconds), bar lines every 3 beats
  setRedetectProvider((req) => {
    const beats: number[] = [];
    for (let t = req.from; t < req.to - 1e-9; t += 60 / 90) beats.push(t);
    return { beats, barStarts: beats.map((_, i) => i).filter((i) => i % 3 === 0), beatsPerBar: 3 };
  });
  try {
    const r = piece.redetect({ bpm: 90 });
    assert.equal(r.info.beats, 12);
    assert.equal(r.info.bars, 4);
    near(r.info.bpm, 90);
    near(r.info.seconds, 8);
    // s's bar 7 (song 12 s) is 4 s into the piece: on r's grid that is beat 6
    near(onlyClip(resolve(r.gain(-6, s.bar(7)))).controls.gain.points.at(-1)!.t, 4);
    near(onlyClip(resolve(r.slice(r.bar(2)))).map[0][1], 10);
    throwsMix(() => piece.repeat(2).redetect(), "invalid-call", /one continuous stretch/);
  } finally {
    setRedetectProvider(undefined);
  }
});

test("the run as JSON: every node, references as ids, markers as MarkerJSON, previews with timelines", () => {
  resetSession();
  const s = steady();
  const ruler = s.slice(s.bar(9), s.bar(17));
  const set = parallel(s.gain(-6, ruler.bar(2)), s.stem("drums").startAt(ruler.start)).preview("both", seconds(16), seconds(32));
  void set;
  const run = collectRun(new Map([[2, "ruler"]]));
  assert.deepEqual(run.nodes.map((n) => n.kind), ["file", "slice", "keyframe", "stem", "startAt", "parallel", "preview"]);
  const [file, slice, kf, stem, startAt, par, prev] = run.nodes;
  assert.equal(file.path, "songs/steady.mp3");
  assert.equal(slice.name, "ruler");
  assert.equal(slice.of, 1);
  // songTime: where the marker falls in the song file (120 BPM from 0 s: bar 9 at 16 s, the ruler's bar 2 at 18 s).
  assert.deepEqual(slice.from, { of: 1, at: { beat: 32 }, label: "bar 9", songTime: 16 });
  assert.deepEqual(kf.at, { of: 2, at: { beat: 4 }, label: "bar 2", songTime: 18 });
  assert.equal(kf.control, "gain");
  assert.equal(stem.keep, "drums");
  assert.deepEqual(startAt.at, { of: 2, at: "start", songTime: 16 });
  assert.deepEqual(par.layers, [3, 5]);
  assert.equal(prev.name, "both");
  assert.deepEqual(run.songs["songs/steady.mp3"], { hash: "synthetic", seconds: 64, bpm: 120, key: "C", camelot: "8B" });
  assert.deepEqual(file.info, { seconds: 64, bars: 32, beats: 128, bpm: 120, key: "C" });
  assert.deepEqual(par.info, { seconds: 80, key: "C" });
  assert.equal(run.previews.length, 1);
  assert.deepEqual([run.previews[0].from, run.previews[0].to], [16, 32]);
  near(run.previews[0].timeline.seconds, 80);
  JSON.parse(JSON.stringify(run)); // plain JSON
});
