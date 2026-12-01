/**
 * The language at run time: Sources (one line of music with its own beats) and Mixes (and
 * samplers), the calls on them, markers and points. Every call that makes a new value makes a
 * node (api.ts SourceNode) with its position and the user's full call stack.
 *
 * Model
 * -----
 * A Source has one coordinate, `u`, in beats: 0 is its first beat (the first entry of its grid),
 * one unit per beat. Its start may lie before beat 0 (a lead-in or pickup: negative u). Markers
 * and keyframes are stored in u. Tempo never changes u, only when each u happens:
 *
 *   rec   u -> seconds as recorded (the grid, drift and all)
 *   T     u -> seconds as played: rec when there is no tempo keyframe, else the integral of
 *         60 / tempo over u (tempo.ts)
 *   segs  where the audio comes from: stretches of u, each mapped to seconds in one song file,
 *         or silence (extend)
 *
 * A Mix (or a sampler) is in seconds. Its layers are placed at fixed offsets when it is made.
 *
 * Values never change. Deriving a value records its parent and how positions move between the
 * two (a Link), which is how markers resolve on related sources (spec section 4).
 */
import type {
  Camelot,
  ControlRef,
  EffectControls,
  Grid,
  Info,
  Key as MusicKey,
  Length,
  Loc,
  Marker,
  Musical,
  Sampler,
  Seconds,
  Shape,
  SourceNode,
  StemName,
} from "./api.ts";
import { fail, failAt, MixError } from "./errors.ts";
import { camelotOf, semitonesBetween, shiftKey } from "./keys.ts";
import { type BeatRef, constantOver, emptyLine, type Key, type Line, lineValue, mapLine, type Per, type Progress, SHAPES, withKey } from "./lines.ts";
import { PL, uniqSorted, within } from "./pl.ts";
import { session } from "./session.ts";
import { recordedMap, type TimeMap, tempoMap } from "./tempo.ts";
import { captureStack, formatLoc, UNKNOWN_LOC } from "./trace.ts";

const EPS = 1e-9;

// ───────────────────────────── stems ─────────────────────────────

export const STEMS: readonly StemName[] = ["drums", "bass", "vocals", "other"];
export const ALL_STEMS = 0b1111;
export function stemMaskToField(mask: number): { keep?: StemName; without?: StemName[] } | undefined {
  if (mask === ALL_STEMS) return undefined;
  const kept = STEMS.filter((_, i) => mask & (1 << i));
  if (kept.length === 1) return { keep: kept[0] };
  return { without: STEMS.filter((_, i) => !(mask & (1 << i))) };
}
function stemBit(name: unknown, what: string): number {
  const i = STEMS.indexOf(name as StemName);
  if (i < 0) fail(`${what}: ${JSON.stringify(name)} is not a stem; the stems are ${STEMS.map((s) => `"${s}"`).join(", ")}`);
  return 1 << i;
}

// ───────────────────────────── effects ─────────────────────────────

export type EffectKind = keyof EffectControls;
/** Every kind of effect, its controls and their neutral values (api.ts EffectControls). */
export const EFFECT_CONTROLS: Readonly<Record<EffectKind, Readonly<Record<string, number>>>> = {
  highpass: { cutoff: 20, q: 0.7 },
  lowpass: { cutoff: 20000, q: 0.7 },
  eq3: { low: 0, mid: 0, high: 0 },
  reverb: { mix: 0, decay: 1.5 },
  delay: { mix: 0, feedback: 0 },
  duck: { depth: 0 },
  volume: { db: 0 },
};
const NEEDS_SETTINGS = new Set<EffectKind>(["delay", "duck"]);

/** Names an effect may not take: every built-in property, and what JavaScript itself uses. */
export const RESERVED_NAMES: ReadonlySet<string> = new Set([
  "node", "info", "start", "end", "gain", "pitch", "effects", "slice", "split", "repeat", "extend", "stem", "without",
  "preview", "startAt", "grid", "parent", "origin", "bar", "beat", "tempo", "doubleTime", "halfTime", "redetect", "meta",
  "marker", "arrangement", "then", "toJSON", "constructor", "prototype", "__proto__", "toString", "valueOf",
  "toLocaleString", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable",
  "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__",
]);

export interface EffectState {
  readonly name: string;
  readonly kind: EffectKind;
  /** The effects() node that added it. */
  readonly nodeId: number;
  readonly time?: Length;
  readonly by?: Impl;
  readonly controls: Readonly<Record<string, Line>>;
}

export interface Scope {
  readonly gain: Line;
  readonly pitch: Line;
  readonly effects: readonly EffectState[];
}
export const EMPTY_SCOPE: Scope = Object.freeze({ gain: emptyLine(0), pitch: emptyLine(0), effects: [] as EffectState[] });

function mapScope(sc: Scope, f: (x: number) => number, back?: (x: number) => number): Scope {
  if (sc === EMPTY_SCOPE) return sc;
  return {
    gain: mapLine(sc.gain, f, back),
    pitch: mapLine(sc.pitch, f, back),
    effects: sc.effects.map((e) => {
      const controls: Record<string, Line> = {};
      for (const [c, l] of Object.entries(e.controls)) controls[c] = mapLine(l, f, back);
      return { ...e, controls };
    }),
  };
}

// ───────────────────────────── songs ─────────────────────────────

export interface SongData {
  /** Relative to the repository root (the key into RunResult.songs). */
  readonly path: string;
  readonly hash: string;
  readonly seconds: number;
  readonly bpm: number;
  readonly key: MusicKey;
  readonly camelot: Camelot;
  readonly beatsPerBar: number;
  /** Named cue points, as u of the song file's source. */
  readonly cues: ReadonlyMap<string, number>;
  readonly meta: Readonly<Record<string, unknown>>;
  /** The file node's source: what Track.marker() markers belong to. */
  file?: SourceImpl;
}

// ───────────────────────────── state ─────────────────────────────

/** A repetition's own controls (repeat() keeps each repetition exactly as the piece was). */
export interface ScopeRef {
  readonly key: string;
  /** The repeated piece's node. */
  readonly nodeId: number;
  readonly scope: Scope;
}

export interface Seg {
  readonly u0: number;
  readonly u1: number;
  /** null: silence (added by extend). */
  readonly song: SongData | null;
  /** u -> seconds into the song file. */
  readonly map: PL | null;
  readonly stems: number;
  /** Repetitions this stretch is inside, outermost first. */
  readonly scopes: readonly ScopeRef[];
}

export interface Placement {
  readonly at: Marker | Seconds;
  readonly nodeId: number;
  readonly loc: Loc;
}

export interface SrcState {
  readonly uStart: number;
  /** End of the beats (audio plus any extend(bars/beats)); extend(seconds) comes after. */
  readonly uEnd: number;
  readonly extSeconds: number;
  /** Beat positions (u), sorted, within [uStart, uEnd). */
  readonly grid: readonly number[];
  /** Bar lines (u), a subset of the grid: bar 1 first. */
  readonly downs: readonly number[];
  readonly bpb: number;
  /** u -> seconds from the start, as recorded. */
  readonly rec: PL;
  readonly segs: readonly Seg[];
  readonly scope: Scope;
  readonly tempo: Line | null;
  readonly song: SongData;
  readonly placement?: Placement;
}

export type Link =
  | { readonly kind: "same" }
  | { readonly kind: "shift"; readonly d: number }
  | { readonly kind: "repeat"; readonly len: number; readonly times: number; readonly start: number; readonly loc: Loc }
  | { readonly kind: "affine"; readonly f: number; readonly o: number }
  | { readonly kind: "remap"; readonly up: (x: number) => number; readonly down: (x: number) => number };
const SAME: Link = Object.freeze({ kind: "same" });

export type Content =
  | { readonly kind: "mix"; readonly nodeId: number; readonly arrangement: "serial" | "parallel"; readonly layers: readonly { readonly value: Impl; readonly offset: number }[]; readonly duration: number }
  | { readonly kind: "sampler"; readonly nodeId: number; readonly length: number; readonly fn: Sampler }
  | { readonly kind: "window"; readonly inner: Content; readonly a: number; readonly b: number }
  | { readonly kind: "repeat"; readonly nodeId: number; readonly value: TimeImpl; readonly times: number; readonly len: number };

export interface TimeState {
  readonly content: Content;
  readonly duration: number;
  readonly scope: Scope;
  readonly stems: number;
  readonly placement?: Placement;
}

export const I = Symbol("mixide.internal");

interface Base {
  readonly node: SourceNode;
  readonly parent: Impl | undefined;
  readonly link: Link;
}
export interface SrcInternal extends Base {
  readonly kind: "source";
  readonly s: SrcState;
  T?: TimeMap;
  uTotal?: number;
  info?: Info;
}
export interface TimeInternal extends Base {
  readonly kind: "time";
  readonly t: TimeState;
  lanes?: Lane[];
  info?: Info;
}

export type Impl = SourceImpl | TimeImpl;
export const isImpl = (x: unknown): x is Impl => x instanceof SourceImpl || x instanceof TimeImpl;
export const isSource = (x: unknown): x is SourceImpl => x instanceof SourceImpl;

// ───────────────────────────── nodes ─────────────────────────────

function newNode(kind: string, fields: Record<string, unknown>): SourceNode {
  const stack = captureStack();
  const id = session.nextId++;
  const node = { kind, id, loc: stack[0] ?? UNKNOWN_LOC, stack: Object.freeze(stack), ...fields };
  return Object.freeze(node) as unknown as SourceNode;
}

function makeSource(kind: string, fields: Record<string, unknown>, s: SrcState, parent?: SourceImpl, link: Link = SAME): SourceImpl {
  const node = newNode(kind, parent ? { of: parent.node, ...fields } : fields);
  const v = new SourceImpl({ kind: "source", node, parent, link, s });
  session.register(node, v);
  return v;
}

function makeTime(kind: string, fields: Record<string, unknown>, t: TimeState, parent?: TimeImpl, link: Link = SAME): TimeImpl {
  const node = newNode(kind, parent ? { of: parent.node, ...fields } : fields);
  const v = new TimeImpl({ kind: "time", node, parent, link, t });
  session.register(node, v);
  return v;
}

// ───────────────────────────── small checks ─────────────────────────────

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;
export const isMarker = (p: unknown): p is Marker => isObj(p) && isImpl(p.of) && (p.at === "start" || p.at === "end" || (isObj(p.at) && typeof p.at.beat === "number"));
export const isLength = (p: unknown): p is Length => isObj(p) && (p.unit === "bars" || p.unit === "beats" || p.unit === "seconds") && typeof p.value === "number";

function show(x: unknown): string {
  if (isLength(x)) return `${x.unit}(${x.value})`;
  if (isMarker(x)) return describeMarker(x);
  if (isImpl(x)) return describeValue(x);
  if (typeof x === "string") return JSON.stringify(x);
  if (typeof x === "number" || typeof x === "boolean" || x === undefined || x === null) return String(x);
  if (Array.isArray(x)) return "an array";
  return typeof x === "function" ? "a function" : "an object";
}
const fmt = (n: number) => String(Math.round(n * 1000) / 1000);

export function describeValue(v: Impl): string {
  const n = v.node;
  const song = isSource(v) ? ` of ${v[I].s.song.path}` : "";
  return `${n.kind}${song} (node ${n.id}, ${formatLoc(n.loc)})`;
}
export function describeMarker(m: Marker): string {
  const what = m.label ?? (m.at === "start" || m.at === "end" ? m.at : `beat ${fmt(m.at.beat)}`);
  return `the marker "${what}" of ${describeValue(m.of as unknown as Impl)}`;
}

function checkNumber(x: unknown, what: string): number {
  if (typeof x !== "number" || !Number.isFinite(x)) fail(`${what}: expected a finite number, got ${show(x)}`);
  return x;
}
function checkShape(shape: unknown, what: string): Shape {
  if (shape === undefined) return "jump";
  if (!SHAPES.includes(shape as Shape)) fail(`${what}: the shape must be one of ${SHAPES.map((s) => `"${s}"`).join(", ")}, got ${show(shape)}`);
  return shape as Shape;
}

function mkMarker(of: Impl, at: Marker["at"], label?: string): Marker {
  const m = label === undefined ? { of, at } : { of, at, label };
  return Object.freeze(m) as unknown as Marker;
}

// ───────────────────────────── lengths ─────────────────────────────

function length(unit: "bars" | "beats" | "seconds", n: unknown): Length {
  if (typeof n !== "number" || !Number.isFinite(n)) fail(`${unit}(${show(n)}): a length needs a finite number`, "invalid-length");
  if (n < 0) fail(`${unit}(${n}): a length is never negative`, "invalid-length");
  return Object.freeze({ unit, value: n }) as Length;
}
export const bars = (n: number): Musical => length("bars", n) as Musical;
export const beats = (n: number): Musical => length("beats", n) as Musical;
export const seconds = (n: number): Seconds => length("seconds", n) as Seconds;

// ───────────────────────────── time maps ─────────────────────────────

export function timeMap(v: SourceImpl): TimeMap {
  const si = v[I];
  if (!si.T) si.T = si.s.tempo && si.s.tempo.keys.length ? tempoMap(si.s.tempo, si.s.uStart) : recordedMap(si.s.rec);
  return si.T;
}

/** u of the very end, after any extend(seconds). */
export function uTotal(v: SourceImpl): number {
  const si = v[I];
  if (si.uTotal === undefined) {
    const s = si.s;
    if (s.extSeconds > 0) {
      const T = timeMap(v);
      si.uTotal = T.inv(T.at(s.uEnd) + s.extSeconds);
    } else si.uTotal = s.uEnd;
  }
  return si.uTotal;
}

export function durationOf(v: Impl): number {
  if (isSource(v)) return timeMap(v).at(uTotal(v));
  return v[I].t.duration;
}

/** The state with any extend(seconds) turned into silence at the end. */
export function materialized(v: SourceImpl): SrcState {
  const s = v[I].s;
  if (s.extSeconds <= 0) return s;
  const uT = uTotal(v);
  if (uT - s.uEnd <= EPS) return { ...s, extSeconds: 0 };
  const rec = s.rec.x1 < uT - EPS ? s.rec.append(uT, s.rec.at(uT)) : s.rec;
  return {
    ...s,
    uEnd: uT,
    extSeconds: 0,
    rec,
    segs: [...s.segs, { u0: s.uEnd, u1: uT, song: null, map: null, stems: ALL_STEMS, scopes: [] }],
  };
}

/** Per-beat and per-second progress on a Source's lines. */
export function sourceProgress(v: SourceImpl): Progress {
  const T = timeMap(v);
  return (x0, x1, x, key) => {
    if (key.per === "second") {
      const t0 = T.at(x0);
      const t1 = T.at(x1);
      return t1 - t0 > EPS ? (T.at(x) - t0) / (t1 - t0) : 1;
    }
    return (x - x0) / (x1 - x0);
  };
}

/** Per-second and per-layer-beat progress on a Mix's lines (x is seconds). */
export const timeProgress: Progress = (x0, x1, x, key) => {
  if (key.per === "beat" && key.ref) {
    const b0 = key.ref.beatAt(x0);
    const b1 = key.ref.beatAt(x1);
    return Math.abs(b1 - b0) > EPS ? (key.ref.beatAt(x) - b0) / (b1 - b0) : 1;
  }
  return (x - x0) / (x1 - x0);
};

// ───────────────────────────── markers: resolving ─────────────────────────────

function edgePos(v: Impl, at: Marker["at"], what: string): number {
  if (at === "start") return isSource(v) ? v[I].s.uStart : 0;
  if (at === "end") return isSource(v) ? uTotal(v) : v[I].t.duration;
  if (isObj(at) && typeof at.beat === "number" && Number.isFinite(at.beat)) {
    if (!isSource(v)) fail(`${what}: a Mix has no beats, so a marker of one can only be its start or end`, "invalid-point");
    return at.beat;
  }
  fail(`${what}: a marker's "at" must be "start", "end" or { beat: number }, got ${show(at)}`, "invalid-point");
}

function linkUp(link: Link, pos: number): number {
  switch (link.kind) {
    case "same":
      return pos;
    case "shift":
      return pos + link.d;
    case "repeat": {
      const r = pos - link.start;
      if (r >= link.len * link.times - EPS) return link.start + link.len;
      const m = r - Math.floor(r / link.len + EPS) * link.len;
      return link.start + Math.max(0, m);
    }
    case "affine":
      return pos / link.f + link.o;
    case "remap":
      return link.up(pos);
  }
}

function linkDown(child: Impl, pos: number, m: Marker, what: string): number {
  const link = child[I].link;
  switch (link.kind) {
    case "same":
      return pos;
    case "shift":
      return pos - link.d;
    case "repeat":
      if (link.times === 1) return pos;
      fail(
        `${what}: ${describeMarker(m)} is ambiguous here: it is inside repeat(${link.times}) at ${formatLoc(link.loc)}, so it falls once in every repetition. Use a marker of the repeated value itself (or of something made from it).`,
        "ambiguous-marker",
      );
    // eslint-disable-next-line no-fallthrough
    case "affine":
      return (pos - link.o) * link.f;
    case "remap":
      return link.down(pos);
  }
}

/**
 * Where marker m falls in target's own coordinate (u for a Source, seconds for a Mix), through
 * parent links: up from the marker's value to the nearest value target was also made from, then
 * down to target. Undefined when the two are unrelated.
 */
export function translate(m: Marker, target: Impl, what: string): number | undefined {
  const src = m.of as unknown as Impl;
  let pos = edgePos(src, m.at, what);
  const ancestors = new Set<Impl>();
  for (let w: Impl | undefined = target; w; w = w[I].parent) ancestors.add(w);
  let v: Impl = src;
  while (!ancestors.has(v)) {
    const p = v[I].parent;
    if (!p) return undefined;
    pos = linkUp(v[I].link, pos);
    v = p;
  }
  const path: Impl[] = [];
  for (let w: Impl = target; w !== v; w = w[I].parent as Impl) path.push(w);
  for (let k = path.length - 1; k >= 0; k--) pos = linkDown(path[k], pos, m, what);
  return pos;
}

/** A place in a Mix's layers, as seconds of the Mix. */
export interface Lane {
  readonly value: Impl;
  /** Mix time of the value's start. */
  readonly offset: number;
  /** The stretch of mix time where it is heard. */
  readonly lo: number;
  readonly hi: number;
  /** Inside a repeat(): a marker there would fall once per repetition. */
  readonly ambiguous: Loc | undefined;
}

function lanesOfContent(c: Content): Lane[] {
  switch (c.kind) {
    case "mix": {
      const out: Lane[] = [];
      for (const l of c.layers) {
        const dur = durationOf(l.value);
        out.push({ value: l.value, offset: l.offset, lo: l.offset, hi: l.offset + dur, ambiguous: undefined });
        if (!isSource(l.value)) {
          for (const sub of lanesOf(l.value)) out.push({ ...sub, offset: sub.offset + l.offset, lo: Math.max(sub.lo + l.offset, l.offset), hi: Math.min(sub.hi + l.offset, l.offset + dur) });
        }
      }
      return out;
    }
    case "sampler":
      return [];
    case "window":
      return lanesOfContent(c.inner).map((sub) => ({ ...sub, offset: sub.offset - c.a, lo: Math.max(sub.lo - c.a, 0), hi: Math.min(sub.hi - c.a, c.b - c.a) }));
    case "repeat": {
      const ambiguous = c.times > 1 ? (session.byId.get(c.nodeId)?.node.loc ?? UNKNOWN_LOC) : undefined;
      return [
        { value: c.value, offset: 0, lo: 0, hi: c.len, ambiguous },
        ...lanesOf(c.value).map((sub) => ({ ...sub, ambiguous: sub.ambiguous ?? ambiguous })),
      ];
    }
  }
}

export function lanesOf(v: TimeImpl): Lane[] {
  const ti = v[I];
  if (!ti.lanes) ti.lanes = lanesOfContent(ti.t.content);
  return ti.lanes;
}

/** Seconds of `v` at its own position x. */
const timeOf = (v: Impl, x: number): number => (isSource(v) ? timeMap(v).at(x) : x);

export interface TimeHit {
  readonly x: number;
  readonly ref?: BeatRef;
}

function beatRefFor(lane: Lane): BeatRef | undefined {
  if (!isSource(lane.value)) return undefined;
  const v = lane.value;
  const T = timeMap(v);
  const grid = v[I].s.grid;
  return {
    beatAt: (x) => T.inv(x - lane.offset),
    beatsIn: (a, b) => grid.map((u) => lane.offset + T.at(u)).filter((t) => t > a + EPS && t < b - EPS),
  };
}

/**
 * Where marker m falls in a Mix (seconds), or undefined when it is not there. Throws when it is
 * there more than once (in layers at different times, or inside a repeat).
 */
export function findInTime(m: Marker, v: TimeImpl, what: string): TimeHit | undefined {
  const direct = translate(m, v, what);
  if (direct !== undefined) return { x: direct };
  const hits: { lane: Lane; t: number; inside: boolean }[] = [];
  for (const lane of lanesOf(v)) {
    const x = translate(m, lane.value, what);
    if (x === undefined) continue;
    if (lane.ambiguous)
      fail(`${what}: ${describeMarker(m)} is ambiguous here: it is inside a repeat() (${formatLoc(lane.ambiguous)}), so it falls once in every repetition`, "ambiguous-marker");
    const t = lane.offset + timeOf(lane.value, x);
    hits.push({ lane, t, inside: t >= lane.lo - 1e-6 && t <= lane.hi + 1e-6 });
  }
  if (!hits.length) return undefined;
  const inside = hits.filter((h) => h.inside);
  const pool = inside.length ? inside : hits;
  const ts = pool.map((h) => h.t);
  if (Math.max(...ts) - Math.min(...ts) > 1e-6) {
    const where = pool.map((h) => `${describeValue(h.lane.value)} at ${fmt(h.t)} s`).join("; ");
    fail(`${what}: ${describeMarker(m)} is in more than one layer of this mix, at different times (${where}). Use a marker of one layer only.`, "ambiguous-marker");
  }
  return { x: pool[0].t, ref: beatRefFor(pool[0].lane) };
}

/** Local seconds of marker m inside a layer value, or undefined when unrelated. */
function timeIn(m: Marker, layer: Impl, what: string): number | undefined {
  if (isSource(layer)) {
    const x = translate(m, layer, what);
    return x === undefined ? undefined : timeMap(layer).at(x);
  }
  return findInTime(m, layer, what)?.x;
}

// ───────────────────────────── points ─────────────────────────────

function lastBarLen(s: SrcState): number {
  const d = s.downs;
  return d.length >= 2 ? d[d.length - 1] - d[d.length - 2] : s.bpb;
}

/** u of grid index i (fractional allowed; beyond the grid, one unit per beat). */
function gridPos(s: SrcState, i: number): number {
  const g = s.grid;
  if (!g.length) return s.uStart + i;
  if (i <= 0) return g[0] + i;
  if (i >= g.length - 1) return g[g.length - 1] + (i - (g.length - 1));
  const k = Math.floor(i);
  return g[k] + (i - k) * (g[k + 1] - g[k]);
}

function gridIndex(s: SrcState, u: number): number {
  const g = s.grid;
  let lo = 0;
  let hi = g.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (g[mid] < u - 1e-6) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Grid index of bar 1, or 0 when the source has no bar line. */
const bar1Index = (s: SrcState): number => (s.downs.length ? gridIndex(s, s.downs[0]) : 0);

/** A count of bars or beats from bar 1, as u (docs/questions.md 1a: Musical points count from bar 1). */
function musicalPos(v: SourceImpl, len: Musical, what: string): number {
  const s = v[I].s;
  if (len.unit === "bars") {
    const d = s.downs;
    if (!d.length) fail(`${what}: bars(${len.value}) counts from bar 1, but this source has no bar line`, "bar-out-of-range");
    const at = (i: number) => (i < d.length ? d[i] : d[d.length - 1] + (i - (d.length - 1)) * lastBarLen(s));
    const k = Math.floor(len.value);
    return at(k) + (len.value - k) * (at(k + 1) - at(k));
  }
  return gridPos(s, bar1Index(s) + len.value);
}

/** Where a point falls in a Source (u). */
function pointOnSource(v: SourceImpl, p: unknown, what: string, allow: { musical: boolean; seconds: boolean }): number {
  if (isMarker(p)) {
    const x = translate(p, v, what);
    if (x === undefined)
      fail(
        `${what}: ${describeMarker(p)} is not a place in this source (${describeValue(v)}): a marker only works on the source it came from, on what that was made from, and on what was made from it`,
        "unresolvable-marker",
      );
    return x;
  }
  if (isLength(p)) {
    if (!(p.value >= 0) || !Number.isFinite(p.value)) fail(`${what}: ${show(p)} is not a valid length`, "invalid-length");
    if (p.unit === "seconds") {
      if (!allow.seconds) fail(`${what}: this position must be a Marker, not a time in seconds`, "invalid-point");
      return timeMap(v).inv(p.value);
    }
    if (!allow.musical) fail(`${what}: ${show(p)} is a count of bars or beats; here the position must be a Marker or seconds()`, "invalid-point");
    return musicalPos(v, p as Musical, what);
  }
  fail(`${what}: a position is a Marker or a Length (bars, beats, seconds), never ${show(p)}`, "invalid-point");
}

/** Where a point falls in a Mix (seconds). */
function pointOnTime(v: TimeImpl, p: unknown, what: string): TimeHit {
  if (isMarker(p)) {
    const hit = findInTime(p, v, what);
    if (!hit)
      fail(
        `${what}: ${describeMarker(p)} is not in this mix (${describeValue(v)}): a marker works inside a Mix only when one of its layers was made from (or led to) the marker's source`,
        "unresolvable-marker",
      );
    return hit;
  }
  if (isLength(p)) {
    if (!(p.value >= 0) || !Number.isFinite(p.value)) fail(`${what}: ${show(p)} is not a valid length`, "invalid-length");
    if (p.unit === "seconds") return { x: p.value };
    fail(`${what}: a Mix has no bars or beats of its own; use a layer's marker (e.g. song.bar(9)) or seconds()`, "invalid-point");
  }
  fail(`${what}: a position is a Marker or seconds(), never ${show(p)}`, "invalid-point");
}

// ───────────────────────────── effects ─────────────────────────────

function allEffectNames(v: Impl): Set<string> {
  const names = new Set<string>();
  const scope = isSource(v) ? v[I].s.scope : v[I].t.scope;
  for (const e of scope.effects) names.add(e.name);
  if (isSource(v)) for (const seg of v[I].s.segs) for (const r of seg.scopes) for (const e of r.scope.effects) names.add(e.name);
  return names;
}

function checkEffects(v: Impl, fx: unknown, nodeId: number): { added: EffectState[]; field: { name: string; spec: unknown }[] } {
  const what = "effects()";
  if (!isObj(fx) || Array.isArray(fx)) fail(`${what}: takes an object of named effects, e.g. { sweep: "highpass" }; got ${show(fx)}`, "invalid-effect");
  const taken = allEffectNames(v);
  const added: EffectState[] = [];
  const field: { name: string; spec: unknown }[] = [];
  const onSource = isSource(v);
  for (const name of Object.keys(fx)) {
    if (/^\s*$/.test(name)) fail(`${what}: an effect needs a name`, "invalid-effect");
    if (Number.isFinite(Number(name))) fail(`${what}: a number cannot name an effect ("${name}"): JavaScript would move it to the front`, "invalid-effect");
    if (RESERVED_NAMES.has(name)) fail(`${what}: "${name}" is a built-in property and cannot name an effect`, "invalid-effect");
    if (taken.has(name)) fail(`${what}: the name "${name}" is already taken on this source`, "invalid-effect");
    taken.add(name);
    const spec = fx[name];
    const kind = (typeof spec === "string" ? spec : isObj(spec) ? spec.type : undefined) as EffectKind;
    if (!Object.hasOwn(EFFECT_CONTROLS, kind as string))
      fail(`${what}: ${show(typeof spec === "string" ? spec : isObj(spec) ? spec.type : spec)} is not a kind of effect; the kinds are ${Object.keys(EFFECT_CONTROLS).join(", ")}`, "invalid-effect");
    let time: Length | undefined;
    let by: Impl | undefined;
    if (typeof spec === "string" && NEEDS_SETTINGS.has(kind))
      fail(`${what}: a ${kind} needs its settings: ${kind === "delay" ? `{ type: "delay", time: beats(3) }` : `{ type: "duck", by: otherSource }`}`, "invalid-effect");
    if (kind === "delay" && isObj(spec)) {
      if (!isLength(spec.time)) fail(`${what}: a delay's time must be a Length, e.g. beats(3) or seconds(0.375); got ${show(spec.time)}`, "invalid-effect");
      if (!onSource && spec.time.unit !== "seconds") fail(`${what}: a delay on a Mix needs its time in seconds: a Mix has no beats`, "invalid-effect");
      time = spec.time;
    }
    if (kind === "duck" && isObj(spec)) {
      if (!isImpl(spec.by)) fail(`${what}: a duck's "by" must be a source or mix (what it ducks under); got ${show(spec.by)}`, "invalid-effect");
      by = spec.by;
    }
    const e: EffectState = { name, kind, nodeId, controls: {} };
    added.push(time ? { ...e, time } : by ? { ...e, by } : e);
    field.push({ name, spec: typeof spec === "string" ? spec : Object.freeze({ ...(spec as Record<string, unknown>) }) });
  }
  return { added, field };
}

function effectHandles(target: Impl, scope: Scope, inner: readonly ScopeRef[]): void {
  for (const e of scope.effects) defineHandle(target, e, false);
  for (const r of inner) for (const e of r.scope.effects) if (!Object.hasOwn(target, e.name)) defineHandle(target, e, true);
}

function defineHandle(target: Impl, e: EffectState, inner: boolean): void {
  const handle: Record<string, (value: number, at?: unknown, shape?: Shape) => Impl> = {};
  for (const control of Object.keys(EFFECT_CONTROLS[e.kind])) {
    handle[control] = (value: number, at?: unknown, shape?: Shape) => {
      if (inner)
        fail(
          `${e.name}.${control}(): the effect "${e.name}" belongs to the piece that was repeated: each repetition plays it exactly as it was. Set its keyframes before repeat(), or add a new effect after it`,
          "invalid-effect",
        );
      return keyframe(target, { effect: e.name, control }, value, at, shape, `${e.name}.${control}()`);
    };
  }
  Object.defineProperty(target, e.name, { value: Object.freeze(handle), enumerable: false, configurable: false, writable: false });
}

// ───────────────────────────── keyframes ─────────────────────────────

function scopeWithKey(scope: Scope, control: ControlRef, key: Key, origin: number, what: string): Scope {
  if (control === "gain") return { ...scope, gain: withKey(scope.gain, key, origin) };
  if (control === "pitch") return { ...scope, pitch: withKey(scope.pitch, key, origin) };
  if (control === "tempo") throw new Error("internal: tempo is not in a scope");
  const idx = scope.effects.findIndex((e) => e.name === control.effect);
  if (idx < 0) fail(`${what}: there is no effect called "${control.effect}" on this source`, "invalid-effect");
  const e = scope.effects[idx];
  const neutral = EFFECT_CONTROLS[e.kind][control.control];
  if (neutral === undefined) fail(`${what}: a ${e.kind} has no control "${control.control}"; it has ${Object.keys(EFFECT_CONTROLS[e.kind]).join(", ")}`, "invalid-effect");
  const line = withKey(e.controls[control.control] ?? emptyLine(neutral), key, origin);
  const effects = scope.effects.slice();
  effects[idx] = { ...e, controls: { ...e.controls, [control.control]: line } };
  return { ...scope, effects };
}

/**
 * The recorded tempo at a source's start: the neutral value of its tempo control. Averaged over
 * the first bar's worth of beats, since detected beats are quantised (20 ms frames for Beat This!)
 * and one interval alone can be several BPM off on a drifting grid.
 */
export function recordedTempoAtStart(s: SrcState): number {
  const g = s.grid;
  const k = g.findIndex((u) => u >= s.uStart - 1e-9);
  if (k >= 0) {
    const n = Math.min(Math.max(1, Math.round(s.bpb)), g.length - 1 - k);
    if (n >= 1) return (60 * (g[k + n] - g[k])) / (s.rec.at(g[k + n]) - s.rec.at(g[k]));
  }
  return 60 / s.rec.slope(s.uStart, "right");
}

function keyframe(v: Impl, control: ControlRef, value: unknown, at: unknown, shape: unknown, what: string): Impl {
  const val = checkNumber(value, what);
  const sh = checkShape(shape, what);
  const nodeId = session.nextId; // the node made below
  const fields = { control, value: val, at, shape: sh };
  if (isSource(v)) {
    const s = v[I].s;
    const isTempo = control === "tempo";
    if (isTempo) {
      if (!(val > 0)) fail(`${what}: a tempo must be above 0 BPM, got ${val}`);
      if (at !== undefined && !isMarker(at))
        fail(isLength(at) && at.unit === "seconds" ? `${what}: a tempo keyframe must be at a Marker, never at a time in seconds` : `${what}: a tempo keyframe must be at a Marker (e.g. song.bar(9)), got ${show(at)}`, "invalid-point");
    }
    const x = at === undefined ? s.uStart : pointOnSource(v, at, what, { musical: true, seconds: true });
    const per: Per = isLength(at) && at.unit === "seconds" ? "second" : "beat";
    const key: Key = { x, value: val, shape: sh, per, nodeId };
    if (isTempo) {
      const line = s.tempo ?? emptyLine(recordedTempoAtStart(s));
      return makeSource("keyframe", fields, { ...s, tempo: withKey(line, key, s.uStart) }, v);
    }
    return makeSource("keyframe", fields, { ...s, scope: scopeWithKey(s.scope, control, key, s.uStart, what) }, v);
  }
  const t = v[I].t;
  if (control === "tempo") fail(`${what}: a Mix has no tempo; set it on the sources inside`);
  const hit: TimeHit = at === undefined ? { x: 0 } : pointOnTime(v, at, what);
  const per: Per = isMarker(at) ? "beat" : "second";
  const key: Key = hit.ref && per === "beat" ? { x: hit.x, value: val, shape: sh, per, nodeId, ref: hit.ref } : { x: hit.x, value: val, shape: sh, per: "second", nodeId };
  return makeTime("keyframe", fields, { ...t, scope: scopeWithKey(t.scope, control, key, 0, what) }, v);
}

// ───────────────────────────── Source state operations ─────────────────────────────

function shiftSegs(segs: readonly Seg[], f: (x: number) => number, back?: (x: number) => number): Seg[] {
  return segs.map((seg) => ({
    ...seg,
    u0: f(seg.u0),
    u1: f(seg.u1),
    map: seg.map ? seg.map.mapX(f) : null,
    scopes: seg.scopes.map((r) => ({ ...r, scope: mapScope(r.scope, f, back) })),
  }));
}

/** The part of a state between ua and ub (in its u), renumbered so its first beat is 0. */
function windowState(s: SrcState, ua: number, ub: number): { s: SrcState; d: number } {
  const grid = within(s.grid, ua, ub);
  const d = grid.length ? grid[0] : ua;
  const f = (x: number) => x - d;
  const back = (x: number) => x + d;
  const segs: Seg[] = [];
  for (const seg of s.segs) {
    const lo = Math.max(seg.u0, ua);
    const hi = Math.min(seg.u1, ub);
    if (hi - lo > EPS) segs.push({ ...seg, u0: lo, u1: hi });
  }
  const recA = s.rec.at(ua);
  return {
    d,
    s: {
      ...s,
      uStart: f(ua),
      uEnd: f(ub),
      extSeconds: 0,
      grid: grid.map(f),
      downs: within(s.downs, ua, ub).map(f),
      rec: s.rec.window(ua, ub).shift(-d, -recA),
      segs: shiftSegs(segs, f, back),
      scope: mapScope(s.scope, f, back),
      tempo: s.tempo ? mapLine(s.tempo, f, back) : null,
    },
  };
}

function checkRange(v: SourceImpl, x: number, what: string, label: string): number {
  const s = v[I].s;
  const end = uTotal(v);
  if (x < s.uStart - 1e-6 || x > end + 1e-6) {
    const T = timeMap(v);
    fail(`${what}: ${label} falls outside this source (at ${fmt(T.at(x))} s; the source runs from 0 to ${fmt(T.at(end))} s)`, "invalid-point");
  }
  return Math.min(Math.max(x, s.uStart), end);
}

function sliceSource(v: SourceImpl, from: unknown, to: unknown, what: string, kind = "slice"): SourceImpl {
  const s0 = v[I].s;
  const ua = from === undefined ? s0.uStart : checkRange(v, pointOnSource(v, from, what, { musical: true, seconds: true }), what, "the start");
  const ub = to === undefined ? uTotal(v) : checkRange(v, pointOnSource(v, to, what, { musical: true, seconds: true }), what, "the end");
  if (ub - ua <= 1e-6) fail(`${what}: the slice is empty: it ${ub < ua ? "ends before it starts" : "starts where it ends"}`, "invalid-point");
  const s = materialized(v);
  const w = windowState(s, ua, ub);
  const fields: Record<string, unknown> = {};
  if (from !== undefined) fields.from = from;
  if (to !== undefined) fields.to = to;
  return makeSource(kind, fields, w.s, v, { kind: "shift", d: w.d });
}

function repeatSource(v: SourceImpl, times: unknown): SourceImpl {
  const what = `repeat(${show(times)})`;
  if (typeof times !== "number" || !Number.isInteger(times) || times < 1) fail(`${what}: repeat() takes a whole number of times, at least 1`);
  const s = materialized(v);
  const T = timeMap(v);
  const L = s.uEnd - s.uStart;
  const dur = T.at(s.uEnd);
  const knots = uniqSorted([
    s.uStart,
    ...s.rec.knotsIn(s.uStart, s.uEnd),
    ...s.grid,
    ...(s.tempo ? s.tempo.keys.map((k) => k.x).filter((x) => x > s.uStart && x < s.uEnd) : []),
    ...s.segs.map((g) => g.u0),
    s.uEnd,
  ]).filter((x) => x >= s.uStart - EPS && x <= s.uEnd + EPS);
  const xs: number[] = [];
  const ys: number[] = [];
  const grid: number[] = [];
  const downs: number[] = [];
  const segs: Seg[] = [];
  const pieceId = v.node.id;
  for (let i = 0; i < times; i++) {
    const dx = i * L;
    for (const k of knots) {
      xs.push(k + dx);
      ys.push(T.at(k) + i * dur);
    }
    for (const g of s.grid) grid.push(g + dx);
    for (const d of s.downs) downs.push(d + dx);
    const f = (x: number) => x + dx;
    const back = (x: number) => x - dx;
    const ref: ScopeRef = { key: `${pieceId}.${i}`, nodeId: pieceId, scope: mapScope(s.scope, f, back) };
    for (const seg of shiftSegs(s.segs, f, back)) segs.push({ ...seg, scopes: [ref, ...seg.scopes] });
  }
  const st: SrcState = {
    ...s,
    uEnd: s.uStart + times * L,
    grid,
    downs,
    rec: new PL(xs, ys),
    segs,
    scope: EMPTY_SCOPE,
    tempo: null,
  };
  const node = newNode("repeat", { of: v.node, times });
  const r = new SourceImpl({ kind: "source", node, parent: v, link: { kind: "repeat", len: L, times, start: s.uStart, loc: node.loc }, s: st });
  session.register(node, r);
  return r;
}

function extendSource(v: SourceImpl, by: unknown): SourceImpl {
  const what = `extend(${show(by)})`;
  if (!isLength(by)) fail(`${what}: extend() takes a Length: bars(2), beats(4) or seconds(3)`, "invalid-length");
  if (!(by.value >= 0)) fail(`${what}: a length is never negative`, "invalid-length");
  const s = v[I].s;
  if (by.unit === "seconds") return makeSource("extend", { by }, { ...s, extSeconds: s.extSeconds + by.value }, v);
  const barLen = lastBarLen(s);
  const n = by.unit === "beats" ? by.value : by.value * barLen;
  if (n <= 0) return makeSource("extend", { by }, s, v);
  const uEnd = s.uEnd + n;
  // The beats added continue at the tempo of the last recorded bar.
  const back = Math.max(s.uStart, s.uEnd - barLen);
  const secPerBeat = s.uEnd - back > EPS ? (s.rec.at(s.uEnd) - s.rec.at(back)) / (s.uEnd - back) : 1 / s.rec.slope(s.uEnd, "left");
  const keep = s.rec.xs.filter((x) => x < s.uEnd - EPS);
  const recEnd = s.rec.at(s.uEnd);
  const rec = new PL([...keep, s.uEnd, uEnd], [...keep.map((x) => s.rec.at(x)), recEnd, recEnd + n * secPerBeat]);
  const grid = s.grid.slice();
  let next = grid.length ? grid[grid.length - 1] + 1 : Math.ceil(s.uStart - EPS);
  while (next < uEnd - EPS) {
    if (next >= s.uEnd - EPS) grid.push(next);
    next += 1;
  }
  const downs = s.downs.slice();
  if (downs.length) {
    let b = downs[downs.length - 1] + barLen;
    while (b < uEnd - EPS) {
      if (b >= s.uEnd - EPS) downs.push(b);
      b += barLen;
    }
  } else {
    // No bar line yet: the added bars start where the source ended.
    for (let b = s.uEnd; b < uEnd - EPS; b += barLen) downs.push(b);
  }
  const segs: Seg[] = [...s.segs, { u0: s.uEnd, u1: uEnd, song: null, map: null, stems: ALL_STEMS, scopes: [] }];
  return makeSource("extend", { by }, { ...s, uEnd, rec, grid, downs, segs }, v);
}

function stemSource(v: SourceImpl, mask: number, fields: Record<string, unknown>, what: string): SourceImpl {
  const s = v[I].s;
  const segs = s.segs.map((seg) => (seg.song ? { ...seg, stems: seg.stems & mask } : seg));
  if (segs.some((seg) => seg.song && seg.stems === 0)) fail(`${what}: nothing would be left: this source already has only ${describeStems(s.segs)}`);
  return makeSource("stem", fields, { ...s, segs }, v);
}
function describeStems(segs: readonly Seg[]): string {
  const m = segs.find((g) => g.song)?.stems ?? ALL_STEMS;
  return STEMS.filter((_, i) => m & (1 << i)).join(", ") || "no stems";
}

function regrid(v: SourceImpl, factor: 2 | 0.5): SourceImpl {
  const s = materialized(v);
  let o: number;
  let grid: number[];
  let downs: number[];
  if (factor === 2) {
    o = s.grid.length ? s.grid[0] : s.uStart;
    const f = (x: number) => 2 * (x - o);
    grid = [];
    for (let k = 0; k < s.grid.length; k++) {
      grid.push(f(s.grid[k]));
      const next = k + 1 < s.grid.length ? s.grid[k + 1] : s.grid[k] + 1;
      const mid = (s.grid[k] + next) / 2;
      if (k + 1 < s.grid.length || mid < s.uEnd - EPS) grid.push(f(mid));
    }
    downs = [];
    for (let k = 0; k < s.downs.length; k++) {
      const len = k + 1 < s.downs.length ? s.downs[k + 1] - s.downs[k] : s.bpb;
      downs.push(f(s.downs[k]));
      const mid = s.downs[k] + len / 2;
      if (mid < s.uEnd - EPS) downs.push(f(mid));
    }
  } else {
    const anchor = bar1Index(s);
    const kept = s.grid.filter((_, i) => (i - anchor) % 2 === 0);
    o = kept.length ? kept[0] : s.uStart;
    const f = (x: number) => (x - o) / 2;
    grid = kept.map(f);
    downs = s.downs.filter((_, i) => i % 2 === 0).map(f);
  }
  const f = (x: number) => (x - o) * factor;
  const back = (x: number) => x / factor + o;
  const st: SrcState = {
    ...s,
    uStart: f(s.uStart),
    uEnd: f(s.uEnd),
    grid,
    downs: uniqSorted(downs),
    rec: s.rec.mapX(f),
    segs: shiftSegs(s.segs, f, back),
    scope: mapScope(s.scope, f, back),
    tempo: s.tempo ? mapLine(s.tempo, f, back, (bpm) => bpm * factor) : null,
  };
  return makeSource("regrid", { factor }, st, v, { kind: "affine", f: factor, o });
}

/** What the engine gives redetect(): beats of one piece of a song, analysed on their own. */
export interface RedetectRequest {
  readonly song: string;
  readonly hash: string;
  /** Seconds into the song file. */
  readonly from: number;
  readonly to: number;
  readonly hint?: { readonly bpm?: number; readonly beatsPerBar?: number };
}
export interface RedetectResult {
  /** Beat times in seconds into the song file, within [from, to). */
  readonly beats: readonly number[];
  /** Indexes into beats that start a bar, bar 1 first. */
  readonly barStarts: readonly number[];
  readonly beatsPerBar?: number;
}
let redetectProvider: ((req: RedetectRequest) => RedetectResult | undefined) | undefined;
export function setRedetectProvider(p: ((req: RedetectRequest) => RedetectResult | undefined) | undefined): void {
  redetectProvider = p;
}

function redetectSource(v: SourceImpl, hint: unknown): SourceImpl {
  const what = "redetect()";
  let h: { bpm?: number; beatsPerBar?: number } | undefined;
  if (hint !== undefined) {
    if (!isObj(hint)) fail(`${what}: the hint must be an object, e.g. { bpm: 96 }`);
    if (hint.bpm !== undefined && !(typeof hint.bpm === "number" && hint.bpm > 0)) fail(`${what}: hint.bpm must be a number above 0`);
    if (hint.beatsPerBar !== undefined && !(Number.isInteger(hint.beatsPerBar) && (hint.beatsPerBar as number) >= 1)) fail(`${what}: hint.beatsPerBar must be a whole number, at least 1`);
    h = { ...(hint.bpm !== undefined ? { bpm: hint.bpm as number } : {}), ...(hint.beatsPerBar !== undefined ? { beatsPerBar: hint.beatsPerBar as number } : {}) };
  }
  const s = v[I].s;
  const audio = s.segs.filter((g) => g.song);
  if (audio.length !== 1 || s.segs.length !== 1 || s.extSeconds > 0)
    fail(`${what}: needs one continuous stretch of one song; this source ${audio.length > 1 ? "is repeated" : "has added silence"}`);
  const seg = audio[0];
  const song = seg.song as SongData;
  const map = seg.map as PL;
  const from = map.at(s.uStart);
  const to = map.at(s.uEnd);
  const req: RedetectRequest = { song: song.path, hash: song.hash, from, to, ...(h ? { hint: h } : {}) };
  const res = redetectProvider?.(req);
  if (!res) fail(`${what}: ${song.path} from ${fmt(from)} s to ${fmt(to)} s has not been analysed on its own yet`, "needs-analysis", { redetect: req });
  const beatsIn = res.beats.filter((b) => b >= from - 1e-6 && b < to - 1e-6);
  const g = trackGrid(beatsIn.map((b) => b - from), to - from, h?.bpm ?? song.bpm);
  const songMap = g.rec.shift(0, from);
  const down = (x: number) => songMap.inv(map.at(x));
  const up = (x: number) => map.inv(songMap.at(x));
  const first = res.beats.findIndex((b) => b >= from - 1e-6);
  const barStarts = res.barStarts.map((i) => i - Math.max(0, first)).filter((i) => i >= 0 && i < beatsIn.length);
  const st: SrcState = {
    ...s,
    uStart: g.uStart,
    uEnd: g.uEnd,
    grid: g.grid,
    downs: barStarts,
    bpb: res.beatsPerBar ?? h?.beatsPerBar ?? s.bpb,
    rec: g.rec,
    segs: [{ ...seg, u0: g.uStart, u1: g.uEnd, map: songMap, scopes: seg.scopes.map((r) => ({ ...r, scope: mapScope(r.scope, down, up) })) }],
    scope: mapScope(s.scope, down, up),
    tempo: s.tempo ? mapLine(s.tempo, down, up) : null,
  };
  return makeSource("redetect", h ? { hint: h } : {}, st, v, { kind: "remap", up, down });
}

/** Beat coordinate and recorded timing for beats (seconds from a start at 0) over a duration. */
function trackGrid(beatTimes: readonly number[], dur: number, bpm: number): { uStart: number; uEnd: number; grid: number[]; rec: PL } {
  const b = beatTimes.filter((t) => t >= 0 && t < dur);
  const period = 60 / (bpm > 0 ? bpm : 120);
  if (b.length === 0) return { uStart: 0, uEnd: dur / period, grid: [], rec: PL.line(0, 0, dur / period, dur) };
  const p0 = b.length > 1 ? b[1] - b[0] : period;
  const p1 = b.length > 1 ? b[b.length - 1] - b[b.length - 2] : period;
  const uStart = -b[0] / p0;
  const last = b.length - 1;
  const uEnd = last + (dur - b[last]) / p1;
  const xs = [uStart, ...b.map((_, i) => i), uEnd];
  const ys = [0, ...b, dur];
  return { uStart, uEnd, grid: b.map((_, i) => i), rec: new PL(xs, ys) };
}

// ───────────────────────────── info ─────────────────────────────

function sourcePitchConstant(v: SourceImpl): number | undefined {
  const s = v[I].s;
  const prog = sourceProgress(v);
  const own = constantOver(s.scope.pitch, s.uStart, uTotal(v), prog);
  if (own === undefined) return undefined;
  let total: number | undefined;
  for (const seg of s.segs) {
    if (!seg.song) continue;
    let t = own;
    for (const r of seg.scopes) {
      const c = constantOver(r.scope.pitch, seg.u0, seg.u1, prog);
      if (c === undefined) return undefined;
      t += c;
    }
    if (total === undefined) total = t;
    else if (Math.abs(total - t) > 1e-9) return undefined;
  }
  return total ?? own;
}

function steadyBpm(v: SourceImpl): number | undefined {
  const s = v[I].s;
  const T = timeMap(v);
  const round = (x: number) => Math.round(x * 1000) / 1000;
  if (s.tempo && s.tempo.keys.length) {
    const c = constantOver(s.tempo, s.uStart, uTotal(v), (x0, x1, x) => (x - x0) / (x1 - x0));
    return c === undefined ? undefined : round(c);
  }
  const g = s.grid;
  if (g.length < 2) return round(T.bpm(s.uStart));
  const vals: number[] = [];
  for (let k = 0; k + 1 < g.length; k++) {
    const du = g[k + 1] - g[k];
    if (Math.abs(du - 1) > 1e-6) continue;
    vals.push(60 / (s.rec.at(g[k + 1]) - s.rec.at(g[k])));
  }
  if (!vals.length) return undefined;
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  if (hi - lo > 0.05) return undefined;
  return round(vals.reduce((a, b) => a + b, 0) / vals.length);
}

function sourceInfo(v: SourceImpl): Info {
  const s = v[I].s;
  const pitch = sourcePitchConstant(v);
  const key = pitch === undefined ? undefined : pitch === 0 ? s.song.key : shiftKey(s.song.key, pitch);
  return Object.freeze({ seconds: durationOf(v), bars: s.downs.length, beats: s.grid.length, bpm: steadyBpm(v), key });
}

function timeKeys(v: TimeImpl, out: Set<string | undefined>): void {
  const c = v[I].t;
  const pitch = constantOver(c.scope.pitch, 0, c.duration, timeProgress);
  const add = (k: MusicKey | undefined) => out.add(pitch === undefined ? undefined : pitch === 0 ? k : shiftKey(k, pitch));
  const walk = (content: Content): void => {
    switch (content.kind) {
      case "mix":
        for (const l of content.layers) {
          if (isSource(l.value)) add(l.value.info.key);
          else {
            const sub = new Set<string | undefined>();
            timeKeys(l.value, sub);
            for (const k of sub) add(k as MusicKey | undefined);
          }
        }
        return;
      case "sampler":
        out.add(undefined);
        return;
      case "window":
        walk(content.inner);
        return;
      case "repeat": {
        const sub = new Set<string | undefined>();
        timeKeys(content.value, sub);
        for (const k of sub) add(k as MusicKey | undefined);
        return;
      }
    }
  };
  walk(c.content);
}

function timeInfo(v: TimeImpl): Info {
  const keys = new Set<string | undefined>();
  timeKeys(v, keys);
  const key = keys.size === 1 ? ([...keys][0] as MusicKey | undefined) : undefined;
  return Object.freeze({ seconds: v[I].t.duration, bars: undefined, beats: undefined, bpm: undefined, key });
}

// ───────────────────────────── preview, startAt ─────────────────────────────

function previewOf(v: Impl, name: unknown, from: unknown, to: unknown): Impl {
  const what = `preview(${show(name)})`;
  if (typeof name !== "string" || !name.trim()) fail(`${what}: a preview needs a name`);
  const dup = session.previews.find((p) => p.name === name);
  if (dup) fail(`${what}: the name ${JSON.stringify(name)} is already used by the preview at ${formatLoc(dup.loc)}; names must be unique within a file`, "duplicate-preview");
  let a: number | undefined;
  let b: number | undefined;
  if (isSource(v)) {
    const T = timeMap(v);
    if (from !== undefined) a = T.at(checkRange(v, pointOnSource(v, from, what, { musical: true, seconds: true }), what, "from"));
    if (to !== undefined) b = T.at(checkRange(v, pointOnSource(v, to, what, { musical: true, seconds: true }), what, "to"));
  } else {
    const dur = v[I].t.duration;
    const clamp = (x: number, label: string) => {
      if (x < -1e-6 || x > dur + 1e-6) fail(`${what}: ${label} falls outside this mix (at ${fmt(x)} s; it lasts ${fmt(dur)} s)`, "invalid-point");
      return Math.min(Math.max(x, 0), dur);
    };
    if (from !== undefined) a = clamp(pointOnTime(v, from, what).x, "from");
    if (to !== undefined) b = clamp(pointOnTime(v, to, what).x, "to");
  }
  if (a !== undefined && b !== undefined && b - a <= 1e-6) fail(`${what}: the range is empty: "to" must come after "from"`, "invalid-point");
  const fields: Record<string, unknown> = { name };
  if (from !== undefined) fields.from = from;
  if (to !== undefined) fields.to = to;
  const out = isSource(v) ? makeSource("preview", fields, v[I].s, v) : makeTime("preview", fields, v[I].t, v);
  session.previews.push({ name, nodeId: out.node.id, loc: out.node.loc, value: out, ...(a !== undefined ? { from: a } : {}), ...(b !== undefined ? { to: b } : {}) });
  return out;
}

function startAtOf(v: Impl, at: unknown): Impl {
  const what = `startAt(${show(at)})`;
  if (isLength(at) && at.unit !== "seconds") fail(`${what}: whose bars? Place a layer at another layer's marker (e.g. other.bar(17)) or after seconds()`, "invalid-point");
  if (!isMarker(at) && !(isLength(at) && at.unit === "seconds")) fail(`${what}: startAt() takes a Marker of another layer or seconds()`, "invalid-point");
  if (isLength(at) && !(at.value >= 0)) fail(`${what}: a length is never negative`, "invalid-length");
  const nodeId = session.nextId;
  const placement = (loc: Loc): Placement => ({ at: at as Marker | Seconds, nodeId, loc });
  // The loc is known only once the node exists; make it, then patch the placement in.
  if (isSource(v)) {
    const out = makeSource("startAt", { at }, v[I].s, v);
    (out[I] as { s: SrcState }).s = { ...v[I].s, placement: placement(out.node.loc) };
    return out;
  }
  const out = makeTime("startAt", { at }, v[I].t, v);
  (out[I] as { t: TimeState }).t = { ...v[I].t, placement: placement(out.node.loc) };
  return out;
}

const placementOf = (v: Impl): Placement | undefined => (isSource(v) ? v[I].s.placement : v[I].t.placement);

// ───────────────────────────── Source ─────────────────────────────

export class SourceImpl {
  readonly [I]: SrcInternal;
  constructor(internal: SrcInternal) {
    this[I] = internal;
    const inner: ScopeRef[] = [];
    const seen = new Set<string>();
    for (const seg of internal.s.segs) for (const r of seg.scopes) if (!seen.has(r.key)) (seen.add(r.key), inner.push(r));
    effectHandles(this, internal.s.scope, inner);
  }

  get node(): SourceNode {
    return this[I].node;
  }
  get info(): Info {
    const si = this[I];
    if (!si.info) si.info = sourceInfo(this);
    return si.info;
  }
  get start(): Marker {
    return mkMarker(this, "start");
  }
  get end(): Marker {
    return mkMarker(this, "end");
  }
  get grid(): Grid {
    const s = this[I].s;
    const beatsArr = s.grid.map((u) => s.rec.at(u));
    const downbeats = s.downs.map((d) => gridIndex(s, d));
    return Object.freeze({ beats: Object.freeze(beatsArr), downbeats: Object.freeze(downbeats) });
  }
  get parent(): SourceImpl | undefined {
    return this[I].parent as SourceImpl | undefined;
  }
  get origin(): Marker | undefined {
    const p = this[I].parent;
    if (!p) return undefined;
    const link = this[I].link;
    if (link.kind === "shift") {
      const at = this[I].s.uStart + link.d;
      return Math.abs(at - (p as SourceImpl)[I].s.uStart) < EPS ? mkMarker(p, "start") : mkMarker(p, { beat: at });
    }
    return mkMarker(p, "start");
  }
  get meta(): Readonly<Record<string, unknown>> {
    return this[I].s.song.meta;
  }

  marker(name: unknown): Marker {
    const song = this[I].s.song;
    const what = `marker(${show(name)})`;
    if (typeof name !== "string") fail(`${what}: a cue point's name is a string`);
    const u = song.cues.get(name);
    if (u === undefined) {
      const known = [...song.cues.keys()];
      fail(`${what}: ${song.path} has no cue point called ${JSON.stringify(name)}; ${known.length ? `it has ${known.map((k) => JSON.stringify(k)).join(", ")}` : "it has none (add them in mixide.overrides.json)"}`, "unresolvable-marker");
    }
    return mkMarker(song.file ?? this, { beat: u }, name);
  }

  bar(n: unknown): Marker {
    const what = `bar(${show(n)})`;
    if (typeof n !== "number" || !Number.isInteger(n)) fail(`${what}: a bar number is a whole number`, "bar-out-of-range");
    if (n === 0) fail(`${what}: there is no bar 0. Bars count from 1, the first bar line; beats before it are a pickup, reached with start or seconds()`, "bar-out-of-range");
    const s = this[I].s;
    const d = s.downs;
    const count = d.length;
    if (!count) fail(`${what}: this source has no bar lines`, "bar-out-of-range");
    let u: number;
    if (n > 0) {
      if (n <= count) u = d[n - 1];
      else {
        u = d[count - 1] + lastBarLen(s);
        if (n !== count + 1 || u > uTotal(this) + 1e-6) fail(`${what}: this source has only ${count} bars`, "bar-out-of-range");
      }
    } else {
      if (-n > count) fail(`${what}: this source has only ${count} bars`, "bar-out-of-range");
      u = d[count + n];
    }
    return mkMarker(this, { beat: u }, `bar ${n}`);
  }

  beat(n: unknown): Marker {
    const what = `beat(${show(n)})`;
    if (typeof n !== "number" || !Number.isInteger(n)) fail(`${what}: a beat number is a whole number`, "bar-out-of-range");
    if (n === 0) fail(`${what}: there is no beat 0; beats count from 1, the first beat of bar 1`, "bar-out-of-range");
    const s = this[I].s;
    const g = s.grid;
    const i0 = bar1Index(s);
    const count = g.length - i0;
    if (count <= 0 && n > 0) fail(`${what}: this source has no beats`, "bar-out-of-range");
    let u: number;
    if (n > 0) {
      const i = i0 + n - 1;
      if (i < g.length) u = g[i];
      else {
        u = gridPos(s, i);
        if (i !== g.length || u > uTotal(this) + 1e-6) fail(`${what}: this source has only ${count} beats from bar 1`, "bar-out-of-range");
      }
    } else {
      if (-n > g.length) fail(`${what}: this source has only ${g.length} beats`, "bar-out-of-range");
      u = g[g.length + n];
    }
    return mkMarker(this, { beat: u }, `beat ${n}`);
  }

  gain(db: number, at?: unknown, shape?: Shape): Impl {
    return keyframe(this, "gain", db, at, shape, "gain()");
  }
  pitch(semitones: number, at?: unknown, shape?: Shape): Impl {
    return keyframe(this, "pitch", semitones, at, shape, "pitch()");
  }
  tempo(bpm: number, at?: unknown, shape?: Shape): Impl {
    return keyframe(this, "tempo", bpm, at, shape, "tempo()");
  }
  effects(fx: unknown): Impl {
    const nodeId = session.nextId;
    const { added, field } = checkEffects(this, fx, nodeId);
    const s = this[I].s;
    return makeSource("effects", { effects: field }, { ...s, scope: { ...s.scope, effects: [...s.scope.effects, ...added] } }, this);
  }
  slice(from?: unknown, to?: unknown): Impl {
    return sliceSource(this, from, to, "slice()");
  }
  split(at: unknown): [Impl, Impl] {
    if (at === undefined) fail("split(): needs a point to cut at", "invalid-point");
    return [sliceSource(this, undefined, at, "split()"), sliceSource(this, at, undefined, "split()")];
  }
  repeat(times: number): Impl {
    return repeatSource(this, times);
  }
  extend(by: unknown): Impl {
    return extendSource(this, by);
  }
  stem(name: StemName): Impl {
    const mask = stemBit(name, `stem(${show(name)})`);
    return stemSource(this, mask, { keep: name }, `stem(${show(name)})`);
  }
  without(...names: StemName[]): Impl {
    const what = `without(${names.map(show).join(", ")})`;
    let mask = ALL_STEMS;
    for (const n of names) mask &= ~stemBit(n, what);
    return stemSource(this, mask, { without: names.slice() }, what);
  }
  preview(name: string, from?: unknown, to?: unknown): Impl {
    return previewOf(this, name, from, to);
  }
  startAt(at: unknown): Impl {
    return startAtOf(this, at);
  }
  doubleTime(): Impl {
    return regrid(this, 2);
  }
  halfTime(): Impl {
    return regrid(this, 0.5);
  }
  redetect(hint?: unknown): Impl {
    return redetectSource(this, hint);
  }
  toJSON(): unknown {
    return { node: this.node.id, kind: this.node.kind };
  }
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    const i = this.info;
    return `Source #${this.node.id} ${this.node.kind} of ${this[I].s.song.path}: ${fmt(i.seconds)} s, ${i.bars} bars, ${i.beats} beats`;
  }
}

// ───────────────────────────── Mix (and sampler) ─────────────────────────────

export class TimeImpl {
  readonly [I]: TimeInternal;
  constructor(internal: TimeInternal) {
    this[I] = internal;
    effectHandles(this, internal.t.scope, []);
  }
  get node(): SourceNode {
    return this[I].node;
  }
  get info(): Info {
    const ti = this[I];
    if (!ti.info) ti.info = timeInfo(this);
    return ti.info;
  }
  get start(): Marker {
    return mkMarker(this, "start");
  }
  get end(): Marker {
    return mkMarker(this, "end");
  }
  get arrangement(): "serial" | "parallel" | undefined {
    let c: Content = this[I].t.content;
    while (c.kind === "window") c = c.inner;
    return c.kind === "mix" ? c.arrangement : c.kind === "repeat" ? "serial" : undefined;
  }
  gain(db: number, at?: unknown, shape?: Shape): Impl {
    return keyframe(this, "gain", db, at, shape, "gain()");
  }
  pitch(semitones: number, at?: unknown, shape?: Shape): Impl {
    return keyframe(this, "pitch", semitones, at, shape, "pitch()");
  }
  effects(fx: unknown): Impl {
    const nodeId = session.nextId;
    const { added, field } = checkEffects(this, fx, nodeId);
    const t = this[I].t;
    return makeTime("effects", { effects: field }, { ...t, scope: { ...t.scope, effects: [...t.scope.effects, ...added] } }, this);
  }
  slice(from?: unknown, to?: unknown): Impl {
    return sliceTime(this, from, to, "slice()");
  }
  split(at: unknown): [Impl, Impl] {
    if (at === undefined) fail("split(): needs a point to cut at", "invalid-point");
    return [sliceTime(this, undefined, at, "split()"), sliceTime(this, at, undefined, "split()")];
  }
  repeat(times: number): Impl {
    const what = `repeat(${show(times)})`;
    if (typeof times !== "number" || !Number.isInteger(times) || times < 1) fail(`${what}: repeat() takes a whole number of times, at least 1`);
    const len = this[I].t.duration;
    const nodeId = session.nextId;
    const node = newNode("repeat", { of: this.node, times });
    const t: TimeState = { content: { kind: "repeat", nodeId, value: this, times, len }, duration: len * times, scope: EMPTY_SCOPE, stems: ALL_STEMS };
    const r = new TimeImpl({ kind: "time", node, parent: this, link: { kind: "repeat", len, times, start: 0, loc: node.loc }, t });
    session.register(node, r);
    return r;
  }
  extend(by: unknown): Impl {
    const what = `extend(${show(by)})`;
    if (!isLength(by)) fail(`${what}: extend() takes a Length; on a Mix, seconds(n)`, "invalid-length");
    if (by.unit !== "seconds") fail(`${what}: a Mix has no bars or beats to extend by; use seconds()`, "invalid-length");
    if (!(by.value >= 0)) fail(`${what}: a length is never negative`, "invalid-length");
    const t = this[I].t;
    return makeTime("extend", { by }, { ...t, duration: t.duration + by.value }, this);
  }
  stem(name: StemName): Impl {
    const what = `stem(${show(name)})`;
    return stemTime(this, stemBit(name, what), { keep: name }, what);
  }
  without(...names: StemName[]): Impl {
    const what = `without(${names.map(show).join(", ")})`;
    let mask = ALL_STEMS;
    for (const n of names) mask &= ~stemBit(n, what);
    return stemTime(this, mask, { without: names.slice() }, what);
  }
  preview(name: string, from?: unknown, to?: unknown): Impl {
    return previewOf(this, name, from, to);
  }
  startAt(at: unknown): Impl {
    return startAtOf(this, at);
  }
  toJSON(): unknown {
    return { node: this.node.id, kind: this.node.kind };
  }
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `${this.arrangement ? "Mix" : "Playable"} #${this.node.id} ${this.node.kind}: ${fmt(this[I].t.duration)} s`;
  }
}

function sliceTime(v: TimeImpl, from: unknown, to: unknown, what: string): TimeImpl {
  const t = v[I].t;
  const dur = t.duration;
  const pos = (p: unknown, label: string) => {
    const x = pointOnTime(v, p, what).x;
    if (x < -1e-6 || x > dur + 1e-6) fail(`${what}: ${label} falls outside this mix (at ${fmt(x)} s; it lasts ${fmt(dur)} s)`, "invalid-point");
    return Math.min(Math.max(x, 0), dur);
  };
  const a = from === undefined ? 0 : pos(from, "the start");
  const b = to === undefined ? dur : pos(to, "the end");
  if (b - a <= 1e-6) fail(`${what}: the slice is empty: it ${b < a ? "ends before it starts" : "starts where it ends"}`, "invalid-point");
  const fields: Record<string, unknown> = {};
  if (from !== undefined) fields.from = from;
  if (to !== undefined) fields.to = to;
  const st: TimeState = {
    ...t,
    content: { kind: "window", inner: t.content, a, b },
    duration: b - a,
    scope: mapScope(t.scope, (x) => x - a, (x) => x + a),
  };
  return makeTime("slice", fields, st, v, { kind: "shift", d: a });
}

function stemTime(v: TimeImpl, mask: number, fields: Record<string, unknown>, what: string): TimeImpl {
  const t = v[I].t;
  if (v[I].t.content.kind === "sampler") fail(`${what}: a sampler has no songs inside, so it has no stems`);
  const stems = t.stems & mask;
  if (stems === 0) fail(`${what}: nothing would be left of this mix`);
  return makeTime("stem", fields, { ...t, stems }, v);
}

// ───────────────────────────── making things ─────────────────────────────

function checkParts(parts: readonly unknown[], what: string): Impl[] {
  return parts.map((p, i) => {
    if (!isImpl(p)) fail(`${what}: takes sources and mixes; argument ${i + 1} is ${show(p)}`);
    return p;
  });
}

export function serial(...parts: unknown[]): TimeImpl {
  const what = "serial()";
  const ps = checkParts(parts, what);
  if (!ps.length) fail(`${what}: needs at least one part`);
  for (const [i, p] of ps.entries()) {
    const pl = placementOf(p);
    if (pl) fail(`${what}: part ${i + 1} was placed with startAt() at ${formatLoc(pl.loc)}; startAt() only places a layer inside parallel()`);
  }
  const layers: { value: Impl; offset: number }[] = [];
  let t = 0;
  for (const p of ps) {
    layers.push({ value: p, offset: t });
    t += durationOf(p);
  }
  const nodeId = session.nextId;
  return makeTime("serial", { parts: ps.map((p) => p.node) }, { content: { kind: "mix", nodeId, arrangement: "serial", layers, duration: t }, duration: t, scope: EMPTY_SCOPE, stems: ALL_STEMS });
}

export function parallel(...layersIn: unknown[]): TimeImpl {
  const what = "parallel()";
  const ps = checkParts(layersIn, what);
  if (!ps.length) fail(`${what}: needs at least one layer`);
  const offsets: (number | undefined)[] = ps.map((p) => {
    const pl = placementOf(p);
    if (!pl) return 0;
    return isMarker(pl.at) ? undefined : pl.at.value;
  });
  // Place layers whose startAt marker is in an already-placed layer, until nothing changes.
  let changed = true;
  while (changed && offsets.some((o) => o === undefined)) {
    changed = false;
    for (let i = 0; i < ps.length; i++) {
      if (offsets[i] !== undefined) continue;
      const pl = placementOf(ps[i]) as Placement;
      const m = pl.at as Marker;
      const where = `startAt(${describeMarker(m)}) in ${what}`;
      const hits: { j: number; t: number }[] = [];
      let waiting = false;
      for (let j = 0; j < ps.length; j++) {
        if (j === i) continue;
        let local: number | undefined;
        try {
          local = timeIn(m, ps[j], where);
        } catch (e) {
          if (e instanceof MixError) failAt(pl.loc, e.bare, e.code);
          throw e;
        }
        if (local === undefined) continue;
        const oj = offsets[j];
        if (oj === undefined) waiting = true;
        else hits.push({ j, t: oj + local });
      }
      if (hits.length) {
        const ts = hits.map((h) => h.t);
        if (Math.max(...ts) - Math.min(...ts) > 1e-6)
          failAt(pl.loc, `${where}: the marker is in more than one layer, at different times (${hits.map((h) => `layer ${h.j + 1} at ${fmt(h.t)} s`).join(", ")})`, "ambiguous-marker");
        if (ts[0] < -1e-6) failAt(pl.loc, `${where}: this would start the layer ${fmt(-ts[0])} s before the mix starts`, "invalid-point");
        offsets[i] = Math.max(0, ts[0]);
        changed = true;
      } else if (!waiting) {
        failAt(pl.loc, `${where}: ${describeMarker(m)} is not in any other layer of this parallel() (made at ${formatLoc(captureStack()[0])})`, "unresolvable-marker");
      }
    }
  }
  const stuck = offsets.findIndex((o) => o === undefined);
  if (stuck >= 0) {
    const pl = placementOf(ps[stuck]) as Placement;
    failAt(pl.loc, `startAt() in ${what}: layers are placed by each other's markers in a circle; one of them must start at the beginning or at seconds()`, "unresolvable-marker");
  }
  const layers = ps.map((p, i) => ({ value: p, offset: offsets[i] as number }));
  const duration = Math.max(...layers.map((l) => l.offset + durationOf(l.value)));
  const nodeId = session.nextId;
  return makeTime("parallel", { layers: ps.map((p) => p.node) }, { content: { kind: "mix", nodeId, arrangement: "parallel", layers, duration }, duration, scope: EMPTY_SCOPE, stems: ALL_STEMS });
}

export function fromSampler(len: unknown, fn: unknown): TimeImpl {
  const what = "fromSampler()";
  if (!isLength(len) || len.unit !== "seconds") fail(`${what}: a sampler has no beats: its length must be seconds(n), got ${show(len)}`, "invalid-length");
  if (!(len.value > 0)) fail(`${what}: the length must be above 0 seconds`, "invalid-length");
  if (typeof fn !== "function") fail(`${what}: the second argument must be a function (at) => [left, right]`);
  const nodeId = session.nextId;
  return makeTime("sampler", { length: len }, { content: { kind: "sampler", nodeId, length: len.value, fn: fn as Sampler }, duration: len.value, scope: EMPTY_SCOPE, stems: ALL_STEMS });
}

export function keyShift(from: unknown, to: unknown): number {
  const what = "keyShift()";
  if (!isImpl(from) || !isImpl(to)) fail(`${what}: takes two sources`);
  const a = from.info.key;
  const b = to.info.key;
  if (!a || !b) fail(`${what}: ${!a ? describeValue(from) : describeValue(to)} has no single key (a mix of keys, or a pitch that changes)`);
  return semitonesBetween(a, b) as number;
}

// ───────────────────────────── tracks ─────────────────────────────

/** The parts of the analysis cache's analysis.json (brief 02) a Track is made from. */
export interface AnalysisLike {
  readonly seconds: number;
  readonly hash?: string;
  readonly grid: {
    readonly bpm: number;
    readonly beats: readonly number[];
    readonly barStarts: readonly number[];
    readonly bar1?: number;
    readonly beatsPerBar?: number;
    readonly steady?: boolean;
  };
  readonly key?: { readonly key?: string; readonly camelot?: string };
  /** Named cue points: seconds into the song, or { bar }, { beat } (counted from bar 1), { seconds }. */
  readonly markers?: Readonly<Record<string, CuePoint>>;
}
export type CuePoint = number | { readonly seconds: number } | { readonly bar: number } | { readonly beat: number };

export interface TrackOptions {
  /** Where the song was imported, when the import is not a call (the module hook knows). */
  readonly loc?: Loc;
  readonly hash?: string;
  /** Cue points from mixide.overrides.json; they win over the analysis's. */
  readonly markers?: Readonly<Record<string, CuePoint>>;
}

function checkAnalysis(path: string, a: AnalysisLike): void {
  const bad = (msg: string): never => failAt(undefined, `the analysis of ${path} is not usable: ${msg}`, "needs-analysis");
  if (!isObj(a)) bad("not an object");
  if (!(typeof a.seconds === "number" && a.seconds > 0)) bad("seconds must be above 0");
  if (!isObj(a.grid) || !Array.isArray(a.grid.beats) || !Array.isArray(a.grid.barStarts)) bad("grid.beats and grid.barStarts are missing");
  const b = a.grid.beats;
  for (let i = 1; i < b.length; i++) if (!(b[i] > b[i - 1])) bad(`grid.beats is not increasing at index ${i}`);
  const bs = a.grid.barStarts;
  for (let i = 0; i < bs.length; i++) if (!Number.isInteger(bs[i]) || bs[i] < 0 || bs[i] >= b.length || (i > 0 && bs[i] <= bs[i - 1])) bad(`grid.barStarts[${i}] is not an increasing index into grid.beats`);
}

/** A Track from a song's analysis. Core does no I/O: the engine reads the cache and calls this. */
export function createTrack(path: string, a: AnalysisLike, opts: TrackOptions = {}): SourceImpl {
  checkAnalysis(path, a);
  const dur = a.seconds;
  const beatTimes = a.grid.beats.filter((t) => t >= 0 && t < dur);
  const dropped = a.grid.beats.findIndex((t) => t >= 0);
  const firstKept = dropped < 0 ? 0 : dropped;
  const g = trackGrid(beatTimes, dur, a.grid.bpm);
  // Bar 1 is grid.bar1 (the first real bar line); barStarts lists bar 1 first, and anything before is dropped.
  const bar1 = typeof a.grid.bar1 === "number" ? a.grid.bar1 : (a.grid.barStarts[0] ?? 0);
  const downs = a.grid.barStarts.filter((i) => i >= bar1).map((i) => i - firstKept).filter((i) => i >= 0 && i < g.grid.length);
  const keyStr = a.key?.key;
  const key = (keyStr ?? "C") as MusicKey;
  const camelot = (a.key?.camelot ?? camelotOf(key) ?? "8B") as Camelot;
  const bpm = Math.round(a.grid.bpm * 1000) / 1000;
  const cuesIn: Record<string, CuePoint> = { ...(a.markers ?? {}), ...(opts.markers ?? {}) };
  const meta = Object.freeze({
    bpm,
    key,
    camelot,
    seconds: Math.round(dur * 1000) / 1000,
    bars: a.grid.barStarts.length,
    markers: Object.freeze(Object.keys(cuesIn)),
  });
  const cues = new Map<string, number>();
  const song: SongData = { path, hash: opts.hash ?? a.hash ?? "", seconds: dur, bpm, key, camelot, beatsPerBar: a.grid.beatsPerBar ?? 4, cues, meta };
  const s: SrcState = {
    uStart: g.uStart,
    uEnd: g.uEnd,
    extSeconds: 0,
    grid: g.grid,
    downs,
    bpb: a.grid.beatsPerBar ?? 4,
    rec: g.rec,
    segs: [{ u0: g.uStart, u1: g.uEnd, song, map: g.rec, stems: ALL_STEMS, scopes: [] }],
    scope: EMPTY_SCOPE,
    tempo: null,
    song,
  };
  for (const [name, cp] of Object.entries(cuesIn)) {
    let u: number;
    if (typeof cp === "number") u = g.rec.inv(cp);
    else if (isObj(cp) && typeof (cp as { seconds?: number }).seconds === "number") u = g.rec.inv((cp as { seconds: number }).seconds);
    else if (isObj(cp) && typeof (cp as { bar?: number }).bar === "number") {
      const n = (cp as { bar: number }).bar;
      if (!(n >= 1 && n <= downs.length)) failAt(opts.loc, `cue point ${JSON.stringify(name)} of ${path}: there is no bar ${n}`, "bar-out-of-range");
      u = downs[n - 1];
    } else if (isObj(cp) && typeof (cp as { beat?: number }).beat === "number") u = gridPos(s, (downs.length ? downs[0] : 0) + (cp as { beat: number }).beat - 1);
    else failAt(opts.loc, `cue point ${JSON.stringify(name)} of ${path}: expected seconds, { bar }, { beat } or { seconds }`);
    cues.set(name, u);
  }
  const stack = opts.loc ? [opts.loc] : captureStack();
  const id = session.nextId++;
  const node = Object.freeze({ kind: "file", id, loc: stack[0] ?? UNKNOWN_LOC, stack: Object.freeze(stack), path }) as unknown as SourceNode;
  const v = new SourceImpl({ kind: "source", node, parent: undefined, link: SAME, s });
  song.file = v;
  session.register(node, v);
  return v;
}

/** The songs a value's audio comes from. */
export function songsOf(v: Impl): string[] {
  const out = new Set<string>();
  const walk = (x: Impl): void => {
    if (isSource(x)) {
      for (const seg of x[I].s.segs) if (seg.song) out.add(seg.song.path);
      return;
    }
    const content = (c: Content): void => {
      if (c.kind === "mix") for (const l of c.layers) walk(l.value);
      else if (c.kind === "window") content(c.inner);
      else if (c.kind === "repeat") walk(c.value);
    };
    content(x[I].t.content);
  };
  walk(v);
  return [...out];
}

/** All SongData a value uses. */
export function songDataOf(v: Impl, out = new Map<string, SongData>()): Map<string, SongData> {
  if (isSource(v)) {
    for (const seg of v[I].s.segs) if (seg.song) out.set(seg.song.path, seg.song);
    return out;
  }
  const content = (c: Content): void => {
    if (c.kind === "mix") for (const l of c.layers) songDataOf(l.value, out);
    else if (c.kind === "window") content(c.inner);
    else if (c.kind === "repeat") songDataOf(c.value, out);
  };
  content(v[I].t.content);
  return out;
}

export { lineValue };
