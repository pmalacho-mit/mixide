/**
 * Controls as lines of keyframes (spec section 4, "Control evaluation").
 *
 * A line lives in one coordinate `x`: a Source's beats, or a Mix's seconds. Keyframes are stored
 * there. The line has an implicit keyframe holding its neutral value at its origin (the start of
 * the source the line began on); a keyframe's shape says how it is reached from the one before;
 * after the last keyframe the line holds. A ramp is even "per beat" (in x for a Source) or "per
 * second" (in time), as the caller's `progress` function decides.
 *
 * Shapes:
 *   jump    hold the previous value, change exactly at the keyframe
 *   linear  straight line
 *   exp     equal ratios per step, v0 * (v1 / v0)^f. Only defined when both values have the same
 *           sign and neither is 0; otherwise (e.g. gain from 0 dB to -60 dB, where a straight line
 *           in dB already is equal ratios of amplitude) it is linear. The renderer does the same.
 *   smooth  smoothstep 3f^2 - 2f^3: eases out of the previous keyframe and into this one
 */
import type { Shape } from "./api.ts";

export type Per = "beat" | "second";

/** How a Mix's keyframe placed at a layer's marker measures "per beat": that layer's beats. */
export interface BeatRef {
  /** The layer's beat coordinate at a position of the line. */
  beatAt(x: number): number;
  /** The line positions of the layer's beats strictly between a and b. */
  beatsIn(a: number, b: number): number[];
}

export interface Key {
  readonly x: number;
  readonly value: number;
  readonly shape: Shape;
  readonly per: Per;
  readonly nodeId: number;
  readonly ref?: BeatRef;
}

export interface Line {
  readonly neutral: number;
  /** Where the implicit neutral keyframe sits (NaN until the first keyframe). */
  readonly origin: number;
  /** Sorted by x; keyframes at the same x keep call order, and the later one wins. */
  readonly keys: readonly Key[];
}

/** A point of a resolved Curve (resolved.ts). */
export interface CurvePoint {
  readonly t: number;
  readonly value: number;
  readonly shape: Shape;
  readonly per: Per;
  readonly nodeId: number;
}
export interface Curve {
  readonly neutral: number;
  readonly points: readonly CurvePoint[];
}

export const SHAPES: readonly Shape[] = ["jump", "linear", "exp", "smooth"];
const EPS = 1e-9;

export const emptyLine = (neutral: number): Line => ({ neutral, origin: Number.NaN, keys: [] });

export function withKey(line: Line, key: Key, origin: number): Line {
  const keys = line.keys.slice();
  let i = keys.length;
  while (i > 0 && keys[i - 1].x > key.x) i--;
  keys.splice(i, 0, key);
  return { neutral: line.neutral, origin: line.keys.length ? line.origin : origin, keys };
}

/** Move a line to another coordinate. `back` maps new positions to old ones (for BeatRefs). */
export function mapLine(line: Line, f: (x: number) => number, back?: (x: number) => number, value?: (v: number) => number): Line {
  if (!line.keys.length) return line;
  const vf = value ?? ((v: number) => v);
  return {
    neutral: vf(line.neutral),
    origin: f(line.origin),
    keys: line.keys.map((k) => {
      const ref = k.ref && back ? mapRef(k.ref, f, back) : k.ref;
      return { ...k, x: f(k.x), value: vf(k.value), ref };
    }),
  };
}

function mapRef(ref: BeatRef, f: (x: number) => number, back: (x: number) => number): BeatRef {
  return {
    beatAt: (x) => ref.beatAt(back(x)),
    beatsIn: (a, b) => ref.beatsIn(back(a), back(b)).map(f),
  };
}

export function sameSign(a: number, b: number): boolean {
  return (a > 0 && b > 0) || (a < 0 && b < 0);
}

/** The value a fraction f of the way from v0 to v1. */
export function shapeAt(shape: Shape, f: number, v0: number, v1: number): number {
  const g = f <= 0 ? 0 : f >= 1 ? 1 : f;
  switch (shape) {
    case "jump":
      return g < 1 ? v0 : v1;
    case "linear":
      return v0 + (v1 - v0) * g;
    case "exp":
      return sameSign(v0, v1) ? v0 * Math.pow(v1 / v0, g) : v0 + (v1 - v0) * g;
    case "smooth": {
      const s = g * g * (3 - 2 * g);
      return v0 + (v1 - v0) * s;
    }
  }
}

/** Fraction of the way from x0 to x1 that x is, in the key's unit (beat or second). */
export type Progress = (x0: number, x1: number, x: number, key: Key) => number;

/** Where the implicit neutral keyframe sits: the origin, or the first keyframe if that is earlier. */
export const lineStart = (line: Line): number => (line.keys.length ? Math.min(line.origin, line.keys[0].x) : Number.NaN);

/** Value of the segment arriving at `k` from (px, pv), at x. */
function segValue(px: number, pv: number, k: Key, x: number, progress: Progress): number {
  if (k.shape === "jump") return x < k.x - EPS ? pv : k.value;
  if (k.x - px <= EPS) return k.value;
  return shapeAt(k.shape, progress(px, k.x, x, k), pv, k.value);
}

export function lineValue(line: Line, x: number, progress: Progress): number {
  if (!line.keys.length) return line.neutral;
  let px = lineStart(line);
  let pv = line.neutral;
  for (const k of line.keys) {
    if (x < k.x - EPS) return segValue(px, pv, k, x, progress);
    px = Math.max(px, k.x);
    pv = k.value;
  }
  return pv;
}

/** Is the line one value everywhere in [a, b]? Returns it, or undefined. */
export function constantOver(line: Line, a: number, b: number, progress: Progress): number | undefined {
  if (!line.keys.length) return line.neutral;
  const xs = [a, b, ...line.keys.map((k) => k.x).filter((x) => x > a && x < b)];
  const vals = new Set<number>();
  for (const x of xs) {
    vals.add(lineValue(line, x, progress));
    if (x > a + 1e-6) vals.add(lineValue(line, x - 1e-6, progress));
  }
  const arr = [...vals];
  const lo = Math.min(...arr);
  const hi = Math.max(...arr);
  return hi - lo < 1e-9 ? lo : undefined;
}

export interface CurveContext {
  toTime(x: number): number;
  progress: Progress;
  /**
   * When set, per-beat ramps are written as per-second points at every beat (for a Bus, which has
   * no beats of its own): the beat positions strictly inside (a, b).
   */
  beatsIn?: (a: number, b: number) => number[];
}

/**
 * A line as a resolved Curve over the item [x0, x1]: before the first point the item sits at
 * neutral, and the first point is reached from neutral at the item's start.
 *
 * Keyframes outside the item are folded in: when the line already has a value at the item's
 * start (it began earlier), a "jump" point at the start holds that value; a ramp in progress at
 * either edge is cut there. Cutting is exact for jump, linear and exp; a cut "smooth" ramp is
 * written as short linear steps.
 */
export function lineToCurve(line: Line, x0: number, x1: number, ctx: CurveContext): Curve {
  const neutral = line.neutral;
  if (!line.keys.length) return { neutral, points: [] };
  const keys = line.keys;
  const points: CurvePoint[] = [];
  const push = (x: number, value: number, shape: Shape, per: Per, nodeId: number) => {
    points.push({ t: ctx.toTime(x), value, shape, per, nodeId });
  };

  // The original breakpoint before the item, and the first keyframe after its start.
  let px = lineStart(line);
  let pv = neutral;
  let i = 0;
  while (i < keys.length && keys[i].x <= x0 + EPS) {
    px = Math.max(px, keys[i].x);
    pv = keys[i].value;
    i++;
  }
  let cx: number; // where the emitted curve currently is
  let cutStart = false;
  if (i === 0 && px >= x0 - EPS) {
    // The line starts at (or after) the item: its implicit keyframe is the item's start.
    cx = x0;
    if (px > x0 + EPS && keys[0].shape !== "jump") {
      push(px, neutral, "jump", "second", keys[0].nodeId);
      cx = px;
    }
  } else {
    const v0 = i < keys.length ? segValue(px, pv, keys[i], x0, ctx.progress) : pv;
    const nodeId = i > 0 ? keys[i - 1].nodeId : keys[0].nodeId;
    push(x0, v0, "jump", "second", nodeId);
    cx = x0;
    cutStart = i < keys.length && px < x0 - EPS;
  }

  for (; i < keys.length; i++) {
    const k = keys[i];
    const beyond = k.x > x1 + EPS;
    const endX = beyond ? x1 : k.x;
    if (beyond && (k.shape === "jump" || cx >= x1 - EPS)) break;
    emitSegment(px, pv, k, cx, endX, cutStart || beyond, ctx, push);
    if (beyond) break;
    px = Math.max(px, k.x);
    pv = k.value;
    cx = k.x;
    cutStart = false;
  }
  return { neutral, points };
}

function emitSegment(
  px: number,
  pv: number,
  k: Key,
  fromX: number,
  toX: number,
  cut: boolean,
  ctx: CurveContext,
  push: (x: number, value: number, shape: Shape, per: Per, nodeId: number) => void,
): void {
  const val = (x: number) => segValue(px, pv, k, x, ctx.progress);
  if (k.shape === "jump" || toX - fromX <= EPS) {
    push(toX, val(toX), k.shape === "jump" ? "jump" : k.shape, k.per, k.nodeId);
    return;
  }
  // The shape the emitted points use between themselves.
  const expOk = k.shape === "exp" && sameSign(pv, k.value);
  const plain: Shape = k.shape === "exp" ? (expOk ? "exp" : "linear") : k.shape;
  const beatsHere = k.per === "beat" ? (k.ref ? k.ref.beatsIn.bind(k.ref) : ctx.beatsIn) : undefined;
  const byBeats = k.per === "beat" && (k.ref !== undefined || ctx.beatsIn !== undefined);
  if (byBeats && beatsHere) {
    // Per-beat ramp where the reader has no beats: one point per beat, per second in between.
    const step: Shape = plain === "exp" ? "exp" : "linear";
    for (const x of beatsHere(fromX, toX)) push(x, val(x), step, "second", k.nodeId);
    push(toX, val(toX), step, "second", k.nodeId);
    return;
  }
  if (plain === "smooth" && cut) {
    const n = 16;
    for (let j = 1; j < n; j++) {
      const x = fromX + ((toX - fromX) * j) / n;
      push(x, val(x), "linear", k.per, k.nodeId);
    }
    push(toX, val(toX), "linear", k.per, k.nodeId);
    return;
  }
  push(toX, val(toX), plain, k.per, k.nodeId);
}

/**
 * Several lines added together (pitch from a Mix and from the source inside it), as one Curve,
 * sampled: exact at every keyframe, linear between samples at most `step` seconds apart.
 */
export function sumToCurve(parts: { line: Line; ctx: CurveContext; x0: number; x1: number }[], t0: number, t1: number, step = 0.05): Curve {
  const live = parts.filter((p) => p.line.keys.length);
  const neutral = parts.reduce((s, p) => s + p.line.neutral, 0);
  if (!live.length) return { neutral, points: [] };
  if (live.length === 1 && parts.length === 1) return lineToCurve(live[0].line, live[0].x0, live[0].x1, live[0].ctx);
  // Times to sample: every keyframe of every part, plus a regular grid.
  const ts = new Set<number>();
  for (const p of live) for (const k of p.line.keys) {
    const t = p.ctx.toTime(k.x);
    if (t > t0 && t < t1) ts.add(t);
  }
  for (let t = t0; t < t1; t += step) ts.add(t);
  ts.add(t0);
  ts.add(t1);
  const times = [...ts].sort((a, b) => a - b);
  const valueAt = (t: number, before: boolean) =>
    parts.reduce((s, p) => {
      const x = invertTime(p.ctx, p.x0, p.x1, t);
      return s + lineValue(p.line, before ? x - 1e-7 : x, p.ctx.progress);
    }, 0);
  const points: CurvePoint[] = [];
  const nodeId = live[0].line.keys[0].nodeId;
  for (const t of times) {
    const before = valueAt(t, true);
    const after = valueAt(t, false);
    if (Math.abs(after - before) > 1e-9 && t > t0) points.push({ t, value: after, shape: "jump", per: "second", nodeId });
    else points.push({ t, value: after, shape: t === t0 ? "jump" : "linear", per: "second", nodeId });
  }
  return { neutral, points };
}

/** x where ctx.toTime(x) = t, by bisection on [x0, x1] (toTime is increasing). */
function invertTime(ctx: CurveContext, x0: number, x1: number, t: number): number {
  let lo = x0;
  let hi = x1;
  if (t <= ctx.toTime(lo)) return lo;
  if (t >= ctx.toTime(hi)) return hi;
  for (let n = 0; n < 60; n++) {
    const mid = (lo + hi) / 2;
    if (ctx.toTime(mid) < t) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
