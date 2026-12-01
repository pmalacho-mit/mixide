// The engine's warnings (lint.ts) on real core runs of synthetic songs: what they catch, where
// they point, and that a clean blend gets none.
import assert from "node:assert/strict";
import { test } from "node:test";
import { collectRun, parallel, resetSession, resolve, seconds } from "../../core/src/index.ts";
import type { ExportJSON } from "../../core/src/resolved.ts";
import { song, steady } from "../../core/test/helpers.ts";
import { lint } from "../src/lint.ts";

type Value = Parameters<typeof resolve>[0];

function runOf(value: Value) {
  const parts = collectRun();
  const node = (value as unknown as { node: { id: number; loc: ExportJSON["loc"] } }).node;
  const exports: ExportJSON[] = [{ name: "default", nodeId: node.id, loc: node.loc, timeline: resolve(value) }];
  return { ...parts, exports };
}
const codes = (ds: ReturnType<typeof lint>) => ds.map((d) => d.code).sort();

test("a blend at one tempo with bar lines together: no warnings", () => {
  resetSession();
  const a = steady("a");
  const b = steady("b");
  const out = a.slice(a.bar(1), a.bar(17));
  const mix = parallel(out, b.slice(b.bar(1), b.bar(17)).startAt(out.bar(9)));
  assert.deepEqual(lint(runOf(mix)), []);
});

test("stretch beyond 8 %: on the tempo keyframe, with both tempos", () => {
  resetSession();
  const a = steady("a");
  const fast = a.slice(a.bar(1), a.bar(9)).tempo(132); // 120 -> 132: 10 %
  const ok = a.slice(a.bar(1), a.bar(9)).tempo(126); // 5 %: fine
  const ds = lint(runOf(parallel(fast, ok.startAt(seconds(40)))));
  assert.deepEqual(codes(ds), ["stretch"]);
  const d = ds[0];
  assert.equal(d.severity, "warning");
  assert.match(d.message, /plays 10 % faster than recorded/);
  assert.match(d.message, /run at 120 BPM, played at 132/);
  const kf = collectRun().nodes.find((n) => n.id === d.nodeId);
  assert.equal(kf?.kind, "keyframe");
  assert.equal(kf?.control, "tempo");
  assert.equal(kf?.value, 132);
});

test("two layers together at different tempos: tempo-mismatch on the later layer's startAt", () => {
  resetSession();
  const a = steady("a");
  const b = song("b", { bpm: 126, seconds: 64 });
  const out = a.slice(a.bar(1), a.bar(17));
  const mix = parallel(out, b.slice(b.bar(1), b.bar(9)).startAt(out.bar(9)));
  const ds = lint(runOf(mix));
  assert.deepEqual(codes(ds), ["tempo-mismatch"]);
  assert.match(ds[0].message, /at 120 and 126 BPM from 0:16\.0/);
  assert.equal(collectRun().nodes.find((n) => n.id === ds[0].nodeId)?.kind, "startAt");
});

test("half and double time together are not a mismatch", () => {
  resetSession();
  const a = steady("a");
  const b = song("b", { bpm: 60, seconds: 128 });
  const out = a.slice(a.bar(1), a.bar(17));
  assert.deepEqual(lint(runOf(parallel(out, b.slice(b.bar(1), b.bar(5)).startAt(out.bar(9))))), []);
});

test("one tempo, beats 200 ms apart: beats-apart", () => {
  resetSession();
  const a = steady("a");
  const b = steady("b");
  const out = a.slice(a.bar(1), a.bar(17));
  // b's bar 1 placed 0.2 s after a's bar 9 (a beat is 0.5 s)
  const mix = parallel(out, b.slice(b.bar(1), b.bar(9)).startAt(seconds(16.2)));
  const ds = lint(runOf(mix));
  assert.deepEqual(codes(ds), ["beats-apart"]);
  assert.match(ds[0].message, /beats fall 200 ms after/);
});

test("an inaudible layer is not checked: a fade to -60 dB hides a tempo clash", () => {
  resetSession();
  const a = steady("a");
  const b = song("b", { bpm: 126, seconds: 64 });
  const out = a.slice(a.bar(1), a.bar(17));
  const quiet = b.slice(b.bar(1), b.bar(9)).gain(-60);
  assert.deepEqual(lint(runOf(parallel(out, quiet.startAt(out.bar(9))))), []);
});

test("a slice cut with beat(n) off the bar grid, or with seconds(): off-bar-slice, as info", () => {
  resetSession();
  const a = steady("a");
  const half = a.slice(a.bar(1), a.beat(3));
  const onBar = a.slice(a.beat(5), a.bar(3));
  const secs = a.slice(seconds(1.3), a.bar(4));
  const ds = lint(runOf(parallel(half, onBar.startAt(seconds(20)), secs.startAt(seconds(40)))));
  assert.deepEqual(codes(ds), ["off-bar-slice", "off-bar-slice"]);
  assert.ok(ds.every((d) => d.severity === "info"));
  assert.match(ds[0].message, /ends on beat 3, beat 3 of its bar/);
  assert.match(ds[1].message, /starts at seconds\(1\.3\)/);
});
