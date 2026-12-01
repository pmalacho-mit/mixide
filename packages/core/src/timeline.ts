/**
 * resolve(): any Playable to a Timeline (resolved.ts), everything in seconds of the resolved value.
 *
 * - A Source with one stretch of audio is one Clip carrying all its controls.
 * - A repeated Source is a serial Bus (nodeId: the source) with one item per repetition. Each
 *   repetition carries the repeated piece's own controls and effects (so its effect tails stop at
 *   the piece's end, as for any source); controls added after repeat() are on the Bus, applied to
 *   the sum, except pitch, which a Bus never has: it is added into every clip below.
 * - A Mix is a Bus (nodeId: the Mix value's own node) with its layers placed inside it, and its
 *   controls applied to their sum. Pitch and stems set on a Mix are pushed down into its clips.
 * - A window (a slice or split of a Mix) is resolved by cutting what lies inside it.
 */
import type { Bus, Clip, Item, ResolvedControls, ResolvedEffect, Timeline } from "./resolved.ts";
import { type Curve, type CurveContext, emptyLine, type Line, lineToCurve, type Progress, sumToCurve } from "./lines.ts";
import { uniqSorted } from "./pl.ts";
import type { TimeMap } from "./tempo.ts";
import {
  ALL_STEMS,
  type Content,
  durationOf,
  EFFECT_CONTROLS,
  type EffectState,
  findInTime,
  I,
  type Impl,
  isSource,
  materialized,
  type Scope,
  type Seg,
  type SourceImpl,
  sourceProgress,
  type SrcState,
  stemMaskToField,
  type TimeImpl,
  timeMap,
  timeProgress,
  translate,
} from "./values.ts";

const EPS = 1e-9;
const round = (x: number, places = 9) => {
  const f = 10 ** places;
  return Math.round(x * f) / f;
};

interface Ctx {
  readonly root: Impl;
  readonly ids: Map<string, number>;
  readonly depth: number;
}

/** Pitch set further out (a Mix, or a source around a repetition), added into a clip's pitch. */
interface PitchLayer {
  readonly line: Line;
  readonly ctx: CurveContext;
  /** The layer's own position at a time of the timeline. */
  xOf(t: number): number;
}

const neutralCurve = (n: number): Curve => ({ neutral: n, points: [] });
const NEUTRAL_CONTROLS: ResolvedControls = { gain: neutralCurve(0), pitch: neutralCurve(0), effects: [] };

export function resolve(v: Impl): Timeline {
  return resolveIn(v, { root: v, ids: new Map(), depth: 0 });
}

function resolveIn(v: Impl, ctx: Ctx): Timeline {
  const dur = durationOf(v);
  const item = resolveValue(v, 0, [0, dur], ctx, v.node.id, String(v.node.id), [], ALL_STEMS);
  return {
    seconds: dur,
    root: item ?? { kind: "bus", nodeId: v.node.id, arrangement: "serial", start: 0, end: dur, items: [], controls: NEUTRAL_CONTROLS },
  };
}

function resolveValue(v: Impl, offset: number, win: readonly [number, number], ctx: Ctx, laneId: number, idBase: string, pushed: readonly PitchLayer[], stemMask: number): Item | null {
  return isSource(v) ? resolveSource(v, offset, win, ctx, laneId, idBase, pushed, stemMask) : resolveTime(v, offset, win, ctx, laneId, idBase, pushed, stemMask);
}

function chainOf(laneId: number, v: Impl): number[] {
  const out: number[] = [];
  let n: { id: number; of?: unknown } | undefined = v.node as unknown as { id: number; of?: unknown };
  // The lane node first; `v` is the lane itself or lies below it.
  if (n.id !== laneId) out.push(laneId);
  while (n) {
    out.push(n.id);
    n = n.of as { id: number; of?: unknown } | undefined;
  }
  return out;
}

function uniqueId(ctx: Ctx, id: string): string {
  const n = ctx.ids.get(id) ?? 0;
  ctx.ids.set(id, n + 1);
  return n === 0 ? id : `${id}#${n + 1}`;
}

// ───────────────────────────── sources ─────────────────────────────

interface SrcEnv {
  readonly v: SourceImpl;
  readonly s: SrcState;
  readonly T: TimeMap;
  readonly offset: number;
  readonly ctx: Ctx;
  readonly laneId: number;
  readonly chain: number[];
  readonly stemMask: number;
  readonly progress: Progress;
  toTime(x: number): number;
}

function resolveSource(v: SourceImpl, offset: number, win: readonly [number, number], ctx: Ctx, laneId: number, idBase: string, pushed: readonly PitchLayer[], stemMask: number): Item | null {
  const T = timeMap(v);
  const s = materialized(v);
  const dur = T.at(s.uEnd);
  const lo = Math.max(win[0], offset);
  const hi = Math.min(win[1], offset + dur);
  if (hi - lo <= EPS) return null;
  const ua = lo - offset <= EPS ? s.uStart : T.inv(lo - offset);
  const ub = offset + dur - hi <= EPS ? s.uEnd : T.inv(hi - offset);
  const segs: Seg[] = [];
  for (const g of s.segs) {
    const a = Math.max(g.u0, ua);
    const b = Math.min(g.u1, ub);
    if (b - a > EPS) segs.push({ ...g, u0: a, u1: b });
  }
  const env: SrcEnv = { v, s, T, offset, ctx, laneId, chain: chainOf(laneId, v), stemMask, progress: sourceProgress(v), toTime: (x) => offset + T.at(x) };
  return build(env, segs, 0, s.scope, laneId, pushed, idBase);
}

function build(env: SrcEnv, segs: readonly Seg[], level: number, scope: Scope, nodeId: number, pushed: readonly PitchLayer[], idPath: string): Item | null {
  const audio = segs.filter((g) => g.song);
  if (!audio.length) return null;
  const u0 = Math.min(...segs.map((g) => g.u0));
  const u1 = Math.max(...segs.map((g) => g.u1));
  const deeper = audio.some((g) => g.scopes.length > level);
  if (!deeper && audio.length === 1) return clipOf(env, audio[0], u1, scope, pushed, idPath);

  const own: PitchLayer = { line: scope.pitch, ctx: { toTime: env.toTime, progress: env.progress }, xOf: (t) => env.T.inv(t - env.offset) };
  const inner = scope.pitch.keys.length ? [...pushed, own] : pushed;
  const items: Item[] = [];
  if (deeper) {
    let group: Seg[] = [];
    let key: string | null = null;
    const flush = () => {
      if (key !== null && group.length) {
        const ref = group.find((g) => g.scopes[level])!.scopes[level];
        const rep = ref.key.split(".").pop();
        const it = build(env, group, level + 1, ref.scope, ref.nodeId, inner, `${idPath}.r${rep}`);
        if (it) items.push(it);
      }
      group = [];
    };
    for (const g of segs) {
      const k = g.scopes[level]?.key ?? null;
      if (k !== key) {
        flush();
        key = k;
      }
      group.push(g);
    }
    flush();
  } else {
    // Several stretches with no repetition between them: one plain clip each.
    audio.forEach((g, i) => items.push(clipOf(env, g, g.u1, { gain: emptyLine(0), pitch: emptyLine(0), effects: [] }, inner, `${idPath}.s${i}`)));
  }
  const busCtx: CurveContext = { toTime: env.toTime, progress: env.progress, beatsIn: (a, b) => env.s.grid.filter((u) => u > a + EPS && u < b - EPS) };
  const start = env.toTime(u0);
  const end = env.toTime(u1);
  const bus: Bus = {
    kind: "bus",
    nodeId,
    arrangement: "serial",
    start,
    end,
    items,
    controls: {
      gain: lineToCurve(scope.gain, u0, u1, busCtx),
      pitch: neutralCurve(0),
      effects: effectsOf(scope.effects, u0, u1, busCtx, env.ctx, start, (len) => delaySecondsOnSource(env, len, u0)),
    },
  };
  return bus;
}

function delaySecondsOnSource(env: SrcEnv, len: { unit: string; value: number }, u: number): number {
  if (len.unit === "seconds") return len.value;
  const beatsN = len.unit === "beats" ? len.value : len.value * (env.s.downs.length >= 2 ? env.s.downs[env.s.downs.length - 1] - env.s.downs[env.s.downs.length - 2] : env.s.bpb);
  return (beatsN * 60) / env.T.bpm(u);
}

function clipOf(env: SrcEnv, a: Seg, endU: number, scope: Scope, pushed: readonly PitchLayer[], idPath: string): Clip {
  const { s, T, toTime } = env;
  const map = a.map!;
  const start = toTime(a.u0);
  const audioEnd = toTime(a.u1);
  const end = toTime(endU);
  const tempoKeys = s.tempo ? s.tempo.keys.map((k) => k.x) : [];
  const xs = uniqSorted([a.u0, ...map.knotsIn(a.u0, a.u1), ...s.grid.filter((u) => u > a.u0 && u < a.u1), ...tempoKeys.filter((u) => u > a.u0 && u < a.u1), a.u1]);
  const pts: [number, number][] = [];
  for (const x of xs) {
    const p: [number, number] = [round(toTime(x)), round(map.at(x))];
    const last = pts[pts.length - 1];
    if (!last || (p[0] > last[0] + 1e-9 && p[1] > last[1] + 1e-9)) pts.push(p);
  }
  const beatsU = s.grid.filter((u) => u >= a.u0 - 1e-9 && u < endU - 1e-9);
  const bars = s.downs.flatMap((u, i) => (u >= a.u0 - 1e-9 && u < endU - 1e-9 ? [{ t: round(toTime(u)), bar: i + 1 }] : []));
  const pickup = s.downs.length && s.downs[0] > a.u0 + 1e-6 ? round(toTime(s.downs[0])) : undefined;
  const ctx: CurveContext = { toTime, progress: env.progress };
  const own: PitchLayer = { line: scope.pitch, ctx, xOf: (t) => T.inv(t - env.offset) };
  const stem = stemMaskToField(a.stems & env.stemMask);
  const clip: Clip = {
    kind: "clip",
    id: uniqueId(env.ctx, idPath),
    laneNodeId: env.laneId,
    chain: env.chain,
    song: a.song!.path,
    ...(stem ? { stem } : {}),
    start: round(start),
    end: round(end),
    audioEnd: round(audioEnd),
    map: pts,
    beats: beatsU.map((u) => round(toTime(u))),
    bars,
    ...(pickup !== undefined ? { pickupUntil: pickup } : {}),
    tempo: beatsU.map((u) => ({ t: round(toTime(u)), bpm: round(T.bpm(u), 6) })),
    controls: {
      gain: lineToCurve(scope.gain, a.u0, endU, ctx),
      pitch: pitchCurve([own, ...pushed], start, end),
      effects: effectsOf(scope.effects, a.u0, endU, ctx, env.ctx, start, (len) => delaySecondsOnSource(env, len, a.u0)),
    },
  };
  return clip;
}

function pitchCurve(layers: readonly PitchLayer[], t0: number, t1: number): Curve {
  const live = layers.filter((l) => l.line.keys.length);
  if (!live.length) return neutralCurve(0);
  const parts = live.map((l) => ({ line: l.line, ctx: l.ctx, x0: l.xOf(t0), x1: l.xOf(t1) }));
  if (parts.length === 1) return lineToCurve(parts[0].line, parts[0].x0, parts[0].x1, parts[0].ctx);
  return sumToCurve(parts, t0, t1);
}

// ───────────────────────────── effects ─────────────────────────────

function effectsOf(
  effects: readonly EffectState[],
  x0: number,
  x1: number,
  cctx: CurveContext,
  ctx: Ctx,
  itemStart: number,
  delaySeconds: (len: { unit: string; value: number }) => number,
): ResolvedEffect[] {
  return effects.map((e) => {
    const controls: Record<string, Curve> = {};
    for (const [c, neutral] of Object.entries(EFFECT_CONTROLS[e.kind])) controls[c] = lineToCurve(e.controls[c] ?? emptyLine(neutral), x0, x1, cctx);
    let settings: ResolvedEffect["settings"];
    if (e.kind === "delay" && e.time) settings = { time: round(delaySeconds(e.time)) };
    if (e.kind === "duck" && e.by && ctx.depth < 6) {
      const at = placeInRoot(e.by, ctx) ?? itemStart;
      settings = { by: shiftTimeline(resolveIn(e.by, { root: e.by, ids: new Map(), depth: ctx.depth + 1 }), at) };
    }
    return { name: e.name, kind: e.kind, nodeId: e.nodeId, ...(settings ? { settings } : {}), controls };
  });
}

/** Where `by` starts in the value being resolved, when it (or what it was made from) is in there. */
function placeInRoot(by: Impl, ctx: Ctx): number | undefined {
  const m = by.start;
  try {
    if (isSource(ctx.root)) {
      const x = translate(m, ctx.root, "duck");
      return x === undefined ? undefined : timeMap(ctx.root).at(x);
    }
    return findInTime(m, ctx.root, "duck")?.x;
  } catch {
    return undefined;
  }
}

function shiftCurve(c: Curve, dt: number): Curve {
  return dt === 0 || !c.points.length ? c : { neutral: c.neutral, points: c.points.map((p) => ({ ...p, t: round(p.t + dt) })) };
}
function shiftControls(c: ResolvedControls, dt: number): ResolvedControls {
  return {
    gain: shiftCurve(c.gain, dt),
    pitch: shiftCurve(c.pitch, dt),
    effects: c.effects.map((e) => {
      const controls: Record<string, Curve> = {};
      for (const [k, cv] of Object.entries(e.controls)) controls[k] = shiftCurve(cv, dt);
      const settings = e.settings?.by ? { ...e.settings, by: shiftTimeline(e.settings.by, dt) } : e.settings;
      return { ...e, ...(settings ? { settings } : {}), controls };
    }),
  };
}
export function shiftItem(it: Item, dt: number): Item {
  if (it.kind === "bus") return { ...it, start: round(it.start + dt), end: round(it.end + dt), items: it.items.map((x) => shiftItem(x, dt)), controls: shiftControls(it.controls, dt) };
  return {
    ...it,
    start: round(it.start + dt),
    end: round(it.end + dt),
    audioEnd: round(it.audioEnd + dt),
    map: it.map.map(([m, s]) => [round(m + dt), s] as const),
    beats: it.beats.map((t) => round(t + dt)),
    bars: it.bars.map((b) => ({ ...b, t: round(b.t + dt) })),
    ...(it.pickupUntil !== undefined ? { pickupUntil: round(it.pickupUntil + dt) } : {}),
    tempo: it.tempo.map((x) => ({ ...x, t: round(x.t + dt) })),
    controls: shiftControls(it.controls, dt),
  };
}
export function shiftTimeline(tl: Timeline, dt: number): Timeline {
  return dt === 0 ? tl : { seconds: tl.seconds, root: shiftItem(tl.root, dt) };
}

// ───────────────────────────── mixes ─────────────────────────────

function mixCtx(offset: number): CurveContext {
  return { toTime: (x) => offset + x, progress: timeProgress };
}

function resolveTime(v: TimeImpl, offset: number, win: readonly [number, number], ctx: Ctx, laneId: number, idBase: string, pushed: readonly PitchLayer[], stemMask: number): Item | null {
  const t = v[I].t;
  const lo = Math.max(win[0], offset);
  const hi = Math.min(win[1], offset + t.duration);
  if (hi - lo <= EPS) return null;
  const mask = stemMask & t.stems;
  const cctx = mixCtx(offset);
  const own: PitchLayer = { line: t.scope.pitch, ctx: cctx, xOf: (tt) => tt - offset };
  const below = t.scope.pitch.keys.length ? [...pushed, own] : pushed;
  const item = resolveContent(t.content, offset, [lo, hi], ctx, laneId, idBase, below, mask, v);
  const x0 = lo - offset;
  const x1 = hi - offset;
  const gain = lineToCurve(t.scope.gain, x0, x1, cctx);
  const effects = effectsOf(t.scope.effects, x0, x1, cctx, ctx, lo, (len) => len.value);
  if (!item) {
    return { kind: "bus", nodeId: v.node.id, arrangement: v.arrangement ?? "serial", start: round(lo), end: round(hi), items: [], controls: { gain, pitch: neutralCurve(0), effects } };
  }
  if (item.kind === "bus") return { ...item, nodeId: v.node.id, start: round(lo), end: round(hi), controls: { gain, pitch: neutralCurve(0), effects } };
  return { ...item, end: round(hi), controls: { gain, pitch: item.controls.pitch, effects } };
}

function resolveContent(c: Content, offset: number, win: readonly [number, number], ctx: Ctx, laneId: number, idBase: string, pushed: readonly PitchLayer[], mask: number, owner: TimeImpl): Item | null {
  const lo = Math.max(win[0], offset);
  switch (c.kind) {
    case "mix": {
      const hi = Math.min(win[1], offset + c.duration);
      if (hi - lo <= EPS) return null;
      const prefix = idBase.includes("/") ? idBase.slice(0, idBase.lastIndexOf("/") + 1) : "";
      const items: Item[] = [];
      for (const l of c.layers) {
        const it = resolveValue(l.value, offset + l.offset, [lo, hi], ctx, l.value.node.id, `${prefix}${l.value.node.id}`, pushed, mask);
        if (it) items.push(it);
      }
      return { kind: "bus", nodeId: c.nodeId, arrangement: c.arrangement, start: round(lo), end: round(hi), items, controls: NEUTRAL_CONTROLS };
    }
    case "sampler": {
      const hi = Math.min(win[1], offset + c.length);
      if (hi - lo <= EPS) return null;
      return {
        kind: "clip",
        id: uniqueId(ctx, idBase),
        laneNodeId: laneId,
        chain: chainOf(laneId, owner),
        song: `sampler:${c.nodeId}`,
        start: round(lo),
        end: round(hi),
        audioEnd: round(hi),
        map: [
          [round(lo), round(lo - offset)],
          [round(hi), round(hi - offset)],
        ],
        beats: [],
        bars: [],
        tempo: [],
        controls: { gain: neutralCurve(0), pitch: pitchCurve(pushed, lo, hi), effects: [] },
      };
    }
    case "window": {
      const len = c.b - c.a;
      return resolveContent(c.inner, offset - c.a, [lo, Math.min(win[1], offset + len)], ctx, laneId, idBase, pushed, mask, owner);
    }
    case "repeat": {
      const hi = Math.min(win[1], offset + c.len * c.times);
      if (hi - lo <= EPS) return null;
      const prefix = idBase.includes("/") ? idBase.slice(0, idBase.lastIndexOf("/") + 1) : "";
      const items: Item[] = [];
      for (let i = 0; i < c.times; i++) {
        const it = resolveValue(c.value, offset + i * c.len, [lo, hi], ctx, laneId, `${prefix}r${i}/${c.value.node.id}`, pushed, mask);
        if (it) items.push(it);
      }
      return { kind: "bus", nodeId: c.nodeId, arrangement: "serial", start: round(lo), end: round(hi), items, controls: NEUTRAL_CONTROLS };
    }
  }
}

/** Every Clip in an item, in time order of the tree. */
export function clipsOf(it: Item): Clip[] {
  return it.kind === "clip" ? [it] : it.items.flatMap(clipsOf);
}
