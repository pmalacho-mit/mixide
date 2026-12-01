// The four examples run (with synthetic tracks standing in for their invented songs) and produce
// graphs whose default export has plausible, exactly placed clips.
import assert from "node:assert/strict";
import { test } from "node:test";
import { busesOf, checkRun, clipsOf, evalCli } from "./run.ts";

const near = (a: number | undefined, b: number, eps = 1e-3, what = "") => assert.ok(a !== undefined && Math.abs(a - b) <= eps, `${what} expected ${b}, got ${a}`);
const beatsAt = (n: number, bpm: number) => (n * 60) / bpm;
/** Seconds for n beats under a linear tempo ramp from a to b. */
const ramp = (n: number, a: number, b: number) => ((60 * n) / (b - a)) * Math.log(b / a);

function run(file: string) {
  const r = evalCli(file, ["--synthetic"]);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.result.ok, JSON.stringify(r.result.error));
  checkRun(r.result, file);
  assert.equal(r.result.exports[0].name, "default");
  return r.result;
}

test("01-house-set: three songs, each placed at the one before's ruler", () => {
  const r = run("examples/01-house-set.ts");
  const root = r.exports[0].timeline.root;
  assert.equal(root.kind, "bus");
  const [sun, har, glass] = clipsOf(root);
  const name = (id: number) => r.nodes.find((n) => n.id === id)?.name;
  assert.equal(name(sun.laneNodeId), "sun");
  assert.deepEqual([sun.song, har.song, glass.song], ["synthetic:sunrise", "synthetic:harbour", "synthetic:glasshouse"]);
  // sunrise's outro (cue point "outro") starts at its bar 161: 640 beats at 122 BPM
  const outroStart = beatsAt(640, 122);
  near(har.start, outroStart);
  // harbour's own outro (its last 16 bars, bar 169) under its tempo keyframes: 122 -> 124 over bars 1-33, then 124
  near(glass.start, outroStart + ramp(128, 122, 124) + beatsAt(136 * 4, 124));
  // both songs carry 122 -> 124 over the overlap
  near(sun.tempo.find((x) => Math.abs(x.t - outroStart) < 1e-6)?.bpm, 122);
  near(har.tempo[0].bpm, 122);
  near(har.tempo[128].bpm, 124);
  // sun fades over the second half of its outro, smoothly, and loses its bass at bar 17 of the outro
  const fade = sun.controls.gain.points;
  assert.deepEqual(fade.map((p) => [p.value, p.shape]), [[0, "jump"], [-60, "smooth"]]);
  near(fade[0].t, sun.beats[640 + 64], 1e-9, "the fade starts on bar 17 of the outro");
  near(fade[1].t, sun.end, 1e-9, "and ends at the song's end");
  assert.deepEqual(sun.controls.effects.map((e) => e.name), ["eq"]);
  assert.deepEqual(har.controls.effects.map((e) => `${e.name}:${e.kind}`), ["eq:eq3", "sweep:highpass"]);
  assert.deepEqual(har.controls.effects[1].controls.cutoff.points.map((p) => [p.value, p.shape]), [[20, "jump"], [1500, "exp"]]);
  // the variables' names reach the nodes
  for (const v of ["sunOutro", "harIntro", "harOutro", "glassIntro", "sun", "har", "glass"]) assert.ok(r.nodes.some((n) => n.name === v), `no node named ${v}`);
  assert.deepEqual(r.exports[0].loc, { file: "examples/01-house-set.ts", line: 90, col: 1 });
});

test("02-key-clash: two stems of one song in a Mix, shifted, gliding home", () => {
  const r = run("examples/02-key-clash.ts");
  const root = r.exports[0].timeline.root;
  const [em, ti] = root.kind === "bus" ? root.items : [];
  assert.equal(em.kind, "clip");
  assert.equal(ti.kind, "bus");
  if (ti.kind !== "bus") return;
  // ember's outro (bar 149 of 180) at 126 BPM
  near(ti.start, beatsAt(148 * 4, 126));
  const [music, drums] = clipsOf(ti);
  assert.deepEqual(music.stem, { without: ["drums"] });
  assert.deepEqual(drums.stem, { keep: "drums" });
  assert.deepEqual(music.controls.pitch.points.map((p) => [p.value, p.shape]), [[-3, "jump"], [-3, "jump"], [0, "linear"]]);
  // the breakdown (bar 97 of tidal) and 8 bars later
  near(music.controls.pitch.points[1].t, ti.start + beatsAt(96 * 4, 126));
  near(music.controls.pitch.points[2].t, ti.start + beatsAt(104 * 4, 126));
  assert.equal(drums.controls.pitch.points.length, 0, "drums are never shifted");
  // the EQ and fade are on the pair; tidal's markers work inside it
  assert.deepEqual(ti.controls.effects.map((e) => e.name), ["eq"]);
  near(ti.controls.effects[0].controls.low.points.at(-1)!.t, ti.start + beatsAt(32, 126));
  near(ti.controls.gain.points.at(-1)!.t, ti.start + beatsAt(32, 126));
  near(ti.controls.gain.points[0].value, -24);
});

test("03-drop-swap: a cut on the drop, a silent beat, a ducked vocal", () => {
  const r = run("examples/03-drop-swap.ts");
  const root = r.exports[0].timeline.root;
  assert.ok(root.kind === "bus" && root.arrangement === "serial");
  const [build, voltage, vocal] = clipsOf(root);
  const drop = beatsAt(56 * 4, 128); // aurora's drop: bar 57
  near(build.end, drop);
  assert.deepEqual(build.controls.gain.points.map((p) => [p.value, p.shape]), [[-60, "jump"]]);
  near(build.controls.gain.points[0].t, drop - beatsAt(1, 128), 1e-6, "the last beat is silent");
  near(voltage.start, drop);
  near(voltage.map[0][1], beatsAt(48 * 4, 128), 1e-6, "voltage starts at its own drop (bar 49)");
  assert.deepEqual(vocal.stem, { keep: "vocals" });
  near(vocal.end - vocal.start, beatsAt(32, 128));
  const duck = vocal.controls.effects[0];
  assert.equal(duck.kind, "duck");
  const by = duck.settings?.by;
  assert.ok(by, "the duck's key signal is resolved");
  const key = clipsOf(by!.root);
  assert.deepEqual(key[0].stem, { keep: "drums" });
  near(key[0].start, drop, 1e-6, "the key signal is placed where voltage's drums play");
});

test("04-speed-up: a loop that shortens and speeds up, then a hard cut", () => {
  const r = run("examples/04-speed-up.ts");
  const root = r.exports[0].timeline.root;
  assert.ok(root.kind === "bus");
  const [played, swept, nightbus] = root.kind === "bus" ? root.items : [];
  near(played.end, beatsAt((51 - 1 + 8) * 4, 100), 1e-6, "corner up to 8 bars into its last hook");
  assert.equal(swept.kind, "bus");
  // 32 beats gliding 100 -> 126 as three pieces: about 17.1 s
  const rollLen = ramp(16, 100, 113) + ramp(8, 113, 119.5) + ramp(8, 119.5, 126);
  near(swept.end - swept.start, rollLen, 1e-6);
  near(rollLen, 17.07, 0.01);
  const loopClips = clipsOf(swept);
  assert.equal(loopClips.length, 16, "4 + 4 + 8 repetitions");
  assert.deepEqual(busesOf(swept).slice(1).map((b) => clipsOf(b).length), [4, 4, 8]);
  near(loopClips.at(-1)!.tempo.at(-1)!.bpm, 126 - 6.5 / 8, 1e-6, "the last beat of the roll is just under 126");
  if (swept.kind === "bus") assert.deepEqual(swept.controls.effects[0].controls.cutoff.points.map((p) => [p.value, p.shape]), [[1200, "exp"]]);
  assert.equal(nightbus.kind, "clip");
  near(nightbus.start, swept.end);
  if (nightbus.kind === "clip") assert.ok(nightbus.tempo.every((x) => x.bpm === 126));
});

test("an example run without --synthetic says why its declared songs have no value, and where", () => {
  const r = evalCli("examples/01-house-set.ts");
  assert.equal(r.code, 1);
  assert.equal(r.result.ok, false);
  assert.equal(r.result.error?.code, "declared-only");
  assert.equal(r.result.error?.loc?.file, "examples/01-house-set.ts");
  assert.equal(r.result.error?.loc?.line, 45);
  assert.match(r.result.error!.message, /--synthetic/);
});
