// Runtime checks: every error names the offending call by file, line and column, and every node
// records the user's whole call chain (spec sections 4 and 5).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Source } from "../src/api.ts";
import { bars, beats, parallel, resetSession, seconds } from "../src/index.ts";
import { posOf, steady, throwsMix } from "./helpers.ts";

const HERE = new URL(import.meta.url);
const FILE = "packages/core/test/errors.test.ts";
const at = (tag: string, needle: string) => ({ file: FILE, ...posOf(HERE, tag, needle) });
const locOf = (e: { loc?: { file: string; line: number; col: number } }) => ({ file: e.loc?.file, line: e.loc?.line, col: e.loc?.col });

test("errors name the call: file, line, column, in the message too", () => {
  const s = steady();
  const e = throwsMix(() => s.bar(0), "bar-out-of-range"); // @bar0
  assert.deepEqual(locOf(e), at("bar0", "bar(0)"));
  const p = at("bar0", "bar(0)");
  assert.ok(e.message.startsWith(`${FILE}:${p.line}:${p.col}: bar(0): there is no bar 0`), e.message);

  const neg = throwsMix(() => bars(-1), "invalid-length", /never negative/); // @neg
  assert.deepEqual(locOf(neg), at("neg", "bars(-1)"));
  throwsMix(() => seconds(-2), "invalid-length");
  throwsMix(() => beats(Number.NaN), "invalid-length");
});

test("effect names: no numbers, no duplicates, no built-in names, only known kinds", () => {
  const s = steady();
  const loose = s as unknown as { effects(fx: unknown): Source & Record<string, unknown> };
  const num = throwsMix(() => loose.effects({ 1: "reverb" }), "invalid-effect", /a number cannot name an effect/); // @num
  assert.deepEqual(locOf(num), at("num", "effects("));
  throwsMix(() => loose.effects({ "2.5": "reverb" }), "invalid-effect", /a number/);
  throwsMix(() => loose.effects({ gain: "volume" }), "invalid-effect", /built-in property/);
  throwsMix(() => loose.effects({ then: "volume" }), "invalid-effect", /built-in property/);
  const v = s.effects({ v: "reverb" }) as unknown as { effects(fx: unknown): unknown };
  throwsMix(() => v.effects({ v: "reverb" }), "invalid-effect", /already taken/);
  throwsMix(() => loose.effects({ fx: "flanger" }), "invalid-effect", /not a kind of effect/);
  throwsMix(() => loose.effects({ echo: "delay" }), "invalid-effect", /needs its settings/);
  throwsMix(() => loose.effects({ pump: { type: "duck", by: 3 } }), "invalid-effect", /source or mix/);
  const mix = parallel(s) as unknown as { effects(fx: unknown): unknown };
  throwsMix(() => mix.effects({ echo: { type: "delay", time: beats(3) } }), "invalid-effect", /needs its time in seconds/);
});

test("tempo keyframes only at markers; positions are never bare numbers", () => {
  const s = steady();
  const loose = s as unknown as { tempo(b: number, at?: unknown): unknown; gain(d: number, at?: unknown): unknown };
  const t = throwsMix(() => loose.tempo(126, seconds(30)), "invalid-point", /must be at a Marker, never at a time in seconds/); // @tempo
  assert.deepEqual(locOf(t), at("tempo", "tempo("));
  throwsMix(() => loose.tempo(0), "invalid-call", /above 0/);
  throwsMix(() => loose.gain(-6, 16), "invalid-point", /never 16/);
  const mix = parallel(s) as unknown as { gain(d: number, at?: unknown): unknown };
  throwsMix(() => mix.gain(-6, bars(8)), "invalid-point", /a Mix has no bars/);
  throwsMix(() => s.slice(s.bar(5), s.bar(3)), "invalid-point", /ends before it starts/);
  throwsMix(() => s.slice(seconds(500)), "invalid-point", /outside this source/);
});

test("a startAt marker in no other layer names the startAt call", () => {
  const a = steady("a");
  const b = steady("b");
  const c = steady("c");
  const placed = b.startAt(c.bar(2)); // @startat
  const e = throwsMix(() => parallel(a, placed), "unresolvable-marker");
  assert.deepEqual(locOf(e), at("startat", "startAt("));
});

test("preview names are unique within a run", () => {
  resetSession();
  const s = steady();
  s.preview("drop"); // @first
  const e = throwsMix(() => s.gain(-3).preview("drop"), "duplicate-preview"); // @second
  assert.deepEqual(locOf(e), at("second", "preview("));
  const first = at("first", "preview(");
  assert.match(e.message, new RegExp(`already used by the preview at ${FILE}:${first.line}:${first.col}`));
});

test("every node records the whole user call chain, innermost first", () => {
  const s = steady();
  function fade<S extends Source>(x: S): S {
    return x.gain(-60, x.end, "linear"); // @inner
  }
  const faded = fade(s); // @outer
  const inner = at("inner", "gain(");
  const outer = at("outer", "fade(s)");
  assert.deepEqual(locOf(faded.node), inner);
  assert.deepEqual(
    faded.node.stack.slice(0, 2).map((l) => ({ file: l.file, line: l.line, col: l.col })),
    [inner, outer],
  );
  assert.equal(faded.node.stack[0].fn, "fade");
  assert.equal(faded.node.kind, "keyframe");
  assert.equal((faded.node as { of?: unknown }).of, s.node);
});
