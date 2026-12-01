// The extension's logic without the editor: reading mix-file text, nudge steps, the run index and
// the inlay hints, on example 1 run with synthetic songs (never songs/).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Loc } from "../../core/src/api.ts";
import { collectRun, parallel, resetSession, resolve } from "../../core/src/index.ts";
import { steady } from "../../core/test/helpers.ts";
import { evalCli, ROOT } from "../../engine/test/run.ts";
import { hintsFor, locate } from "../src/hints.ts";
import { nudge } from "../src/nudge.ts";
import { RunIndex } from "../src/runs.ts";
import { callArgs, callParens, enclosingCall, fmtTime, importPathAt, Lines, numberAt, resolveImport, songImports } from "../src/text.ts";

const at = (text: string, needle: string, k = 0) => {
  const i = text.indexOf(needle);
  assert.ok(i >= 0, `"${needle}" not in text`);
  return i + k;
};

test("text: a call's parentheses and arguments, skipping strings and comments", () => {
  const t = `x.slice(a.bar(3), /* ) */ b.end, ")", \`\${f(1)}\`) // )`;
  const p = callParens(t, at(t, "slice"))!;
  assert.equal(t[p.open], "(");
  assert.equal(p.close, t.lastIndexOf(")", t.indexOf("//")));
  const args = callArgs(t, p.open, p.close).map((a) => t.slice(a.start, a.end));
  assert.deepEqual(args, ["a.bar(3)", "b.end", '")"', "`${f(1)}`"]);
  // arguments across lines with comments between them
  const u = `parallel(\n  a.slice(x), // one\n  b, // two\n)`;
  const q = callParens(u, 0)!;
  assert.deepEqual(callArgs(u, q.open, q.close).map((a) => u.slice(a.start, a.end)), ["a.slice(x)", "b"]);
  assert.equal(callParens("notACall + 1", 0), undefined);
});

test("text: the call and argument an offset is in", () => {
  const t = `s.gain(-6, s.bar(17), "smooth")`;
  assert.deepEqual(pick(enclosingCall(t, at(t, "-6", 1))), { name: "gain", arg: 0 });
  assert.deepEqual(pick(enclosingCall(t, at(t, "17"))), { name: "bar", arg: 0 });
  assert.equal(enclosingCall(t, at(t, "smooth", 2)), undefined, "inside a string");
  function pick(c: ReturnType<typeof enclosingCall>) {
    return c && { name: c.name, arg: c.arg };
  }
});

test("text: the number under the cursor, with its sign only where a value starts", () => {
  const t = "a.gain(-60, x.bar(17)); y = n-3; z = 1.25e2";
  assert.deepEqual(only(numberAt(t, at(t, "-60", 2))), { text: "-60", value: -60 });
  assert.deepEqual(only(numberAt(t, at(t, "17", 1))), { text: "17", value: 17 });
  assert.deepEqual(only(numberAt(t, at(t, "-3", 1))), { text: "3", value: 3 }, "n-3 is a subtraction");
  assert.deepEqual(only(numberAt(t, at(t, "1.25e2", 3))), { text: "1.25e2", value: 125 });
  assert.equal(numberAt("bar1 + x", 3), undefined, "part of an identifier");
  function only(n: ReturnType<typeof numberAt>) {
    return n && { text: n.text, value: n.value };
  }
});

test("text: song imports and paths", () => {
  const t = `import { parallel } from "../packages/core/src/api.ts";\nimport fireball from "../songs/03 Fireball (feat. John Ryan).m4a";\n`;
  const imps = songImports(t);
  assert.deepEqual(imps.map((i) => [i.name, i.path, i.line]), [["fireball", "../songs/03 Fireball (feat. John Ryan).m4a", 2]]);
  assert.equal(t.slice(imps[0].start, imps[0].end), `"../songs/03 Fireball (feat. John Ryan).m4a"`);
  assert.equal(importPathAt(t, at(t, "Fireball"))?.path, "../songs/03 Fireball (feat. John Ryan).m4a");
  assert.equal(importPathAt(t, at(t, "fireball from")), undefined, "the variable, not the path");
  assert.equal(resolveImport("mixes/demo.ts", "../songs/a b.mp3"), "songs/a b.mp3");
  assert.equal(resolveImport("mixes/sets/x.ts", "../../songs/a.mp3"), "songs/a.mp3");
  assert.equal(fmtTime(61.935), "1:01.9");
  assert.equal(fmtTime(59.96), "1:00.0");
  assert.equal(fmtTime(3.5, 0), "0:04");
});

test("nudge: steps by what the number controls", () => {
  const n = (t: string, needle: string, steps: number, big = false) => nudge(t, at(t, needle, 1), steps, big)?.text;
  assert.equal(n("s.gain(-60, s.bar(17))", "-60", 1), "-59");
  assert.equal(n("s.gain(-60, s.bar(17))", "-60", 1, true), "-54");
  assert.equal(n("s.gain(-6, s.bar(17))", "17", -1), "16");
  assert.equal(n("s.gain(-6, s.bar(17))", "17", 1, true), "25");
  assert.equal(n("s.slice(s.bar(1))", "1)", -1), "-1", "there is no bar 0");
  assert.equal(n("s.tempo(118.5, x.start)", "118.5", 1), "119");
  assert.equal(n("s.tempo(118.5, x.start)", "118.5", -1), "118");
  assert.equal(n("s.tempo(120)", "120", 1), "120.5");
  assert.equal(n("s.pitch(-3)", "-3", 1), "-2");
  assert.equal(n("f.sweep.cutoff(1500, x.end)", "1500", 1, true), "3000");
  assert.equal(n("f.sweep.cutoff(1000, x.end)", "1000", 1), "1122");
  assert.equal(n("v.verb.mix(0.95, x.end)", "0.95", 1, true), "1", "mix stops at 1");
  assert.equal(n("x.extend(bars(2))", "2", -1), "1");
  assert.equal(n("x.extend(seconds(0.5))", "0.5", -1), "0.4");
  assert.equal(n("const k = 0.25;", "0.25", 1), "0.26", "unknown: the literal's own last digit");
  assert.equal(nudge("no numbers here", 3, 1), undefined);
});

// ── the run index and hints, on example 1 ──────────────────────────────────
const FILE = "examples/01-house-set.ts";
const text = readFileSync(join(ROOT, FILE), "utf8");
const r = evalCli(FILE, ["--synthetic"]);
assert.ok(r.result.ok, JSON.stringify(r.result.error));
const index = new RunIndex(r.result);
const lines = new Lines(text);
const same = (l: number) => l;
const OPTS = { markers: true, calls: true, imports: true, preRoll: 4 };

const hintsAtLine = (hs: ReturnType<typeof hintsFor>, line: number) => hs.filter((h) => lines.pos(h.offset).line === line).map((h) => h.parts.map((p) => p.text).join(""));

test("runs: what was made at a line, and where it plays", () => {
  const startAt = index.nodesAt(FILE, 92).find((n) => n.kind === "startAt")!;
  assert.ok(startAt, "a startAt node at line 92");
  const w = index.where(startAt.id)!;
  assert.equal(w.p.kind, "export");
  assert.equal(w.p.name, "default");
  // har starts where sunOutro starts (its first beat in the mix)
  const sunOutro = index.run.nodes.find((n) => n.name === "sunOutro")!;
  assert.ok(w.t > 0);
  assert.ok(Math.abs(w.t - index.markerWhere({ of: sunOutro.id, at: "start", songTime: (startAt.at as { songTime: number }).songTime })!.t) < 1e-6);
  // ground up: line 9 of helpers.ts (fadeOut's gains) made nodes for both songs faded out
  const helperNodes = index.groundUp("examples/helpers.ts", 9);
  assert.equal(new Set(helperNodes.flatMap((n) => n.songs)).size, 2, `helpers.ts:9 made ${helperNodes.length} nodes`);
  assert.equal(index.played(sunOutro.id), false, "a ruler is not played");
});

test("hints: song times on markers, lengths, mix times on calls, and a play button on rulers", () => {
  const hs = hintsFor(index, FILE, lines, same, OPTS);
  // line 46: harIntro = harbour.slice(harbour.bar(1), harbour.bar(33)): bar 33 at 32 bars of 124 BPM
  const l46 = hintsAtLine(hs, 46);
  assert.deepEqual(l46.slice(0, 2), ["0:00.0", "1:01.9"], `line 46: ${JSON.stringify(l46)}`);
  assert.match(l46[2], /^32 bars · 1:01\.9 ▶$/, "a ruler: its length, and play it on its own");
  const ruler = hs.find((h) => lines.pos(h.offset).line === 46 && h.parts.some((p) => p.play?.target.kind === "node"))!;
  assert.equal(ruler.parts.find((p) => p.play)!.play!.target.kind, "node");
  // line 54: sunrise at its own 122 BPM; line 55: ramped to 124 at the outro's end (+1.6 %)
  assert.ok(hintsAtLine(hs, 54).some((s) => /^±0 % @ \d:\d\d\.\d$/.test(s)), `line 54: ${hintsAtLine(hs, 54)}`);
  assert.ok(hintsAtLine(hs, 55).some((s) => /^\+1\.6 % @ \d:\d\d\.\d$/.test(s)), `line 55: ${hintsAtLine(hs, 55)}`);
  // line 92: har.startAt(sunOutro.start) -> "@ <mix time>", which plays the default export from 4 s before
  const l92 = hs.filter((h) => lines.pos(h.offset).line === 92);
  const startHint = l92.find((h) => h.parts.some((p) => p.text.startsWith("@")))!;
  const part = startHint.parts.find((p) => p.text.startsWith("@"))!;
  const t = index.where(index.nodesAt(FILE, 92).find((n) => n.kind === "startAt")!.id)!.t;
  assert.equal(part.text, `@ ${fmtTime(t)}`);
  assert.deepEqual(part.play, { target: { kind: "export", file: FILE, name: "default" }, from: t - 4 });
  // the parallel over lines 90 to 94: its length and start, at the end of its first line
  assert.ok(hintsAtLine(hs, 90).some((s) => /^\d+:\d\d\.\d @ 0:00\.0$/.test(s)), JSON.stringify(hintsAtLine(hs, 90)));
  assert.deepEqual(hintsAtLine(hs, 94), []);
  assert.deepEqual(hintsAtLine(hs, 56), [], "effects() gets no time");
});

test("runs: a keyframe whose value is the neutral one is placed by its marker, not the clip's start", () => {
  // gain(0, bar 9) first, on a slice from bar 5: the curve starts with an implicit 0 dB point at the
  // clip's start credited to the same keyframe. Bar 9 is 4 bars (8 s at 120 BPM) into the clip.
  resetSession();
  const s = steady();
  const x = s.gain(0, s.bar(9)).gain(-60, s.bar(17), "smooth");
  const mix = parallel(x.slice(s.bar(5), s.bar(20)));
  const node = (mix as unknown as { node: { id: number; loc: Loc } }).node;
  const run = { ...collectRun(), exports: [{ name: "default", nodeId: node.id, loc: node.loc, timeline: resolve(mix) }], version: 1 as const, file: "t.ts", ranAt: "", ok: true };
  const idx = new RunIndex(run);
  const kf = run.nodes.find((n) => n.kind === "keyframe" && n.value === 0)!;
  assert.ok(Math.abs(idx.where(kf.id)!.t - 8) < 1e-6, `at ${idx.where(kf.id)?.t}`);
  const fade = run.nodes.find((n) => n.kind === "keyframe" && n.value === -60)!;
  assert.ok(Math.abs(idx.where(fade.id)!.t - 24) < 1e-6, `at ${idx.where(fade.id)?.t}`);
});

test("hints: a helper line that ran several times shows how many", () => {
  const helpers = readFileSync(join(ROOT, "examples/helpers.ts"), "utf8");
  const hs = hintsFor(index, "examples/helpers.ts", new Lines(helpers), same, OPTS);
  assert.ok(hs.some((h) => /^×\d+ @ /.test(h.parts.map((p) => p.text).join(""))), JSON.stringify(hs.map((h) => h.parts.map((p) => p.text).join(""))));
});

test("hints follow edits: a line inserted above moves them, a changed call drops them", () => {
  const marker = "// Rulers. None of these is played";
  const edited = text.replace(marker, `${marker}\n// a new line`);
  assert.notEqual(edited, text);
  const shifted = new Lines(edited);
  const insertedAt = text.split("\n").findIndex((l) => l.includes(marker)) + 1;
  const map = (l: number) => (l > insertedAt ? l + 1 : l);
  const before = hintsFor(index, FILE, lines, same, OPTS).map((h) => h.parts.map((p) => p.text).join(""));
  const after = hintsFor(index, FILE, shifted, map, OPTS).map((h) => h.parts.map((p) => p.text).join(""));
  assert.deepEqual(after, before);
  // without the map, every hint below the new line would be checked against the wrong text and dropped
  const unmapped = hintsFor(index, FILE, shifted, same, OPTS);
  assert.ok(unmapped.length < before.length);
  const n = index.nodesAt(FILE, 92).find((x) => x.kind === "startAt")!;
  assert.equal(locate(n, new Lines(text.replace("har.startAt(", "har.placeAt(")), same), undefined);
});
