/**
 * What running a mix file produces, resolved to seconds: the one document the renderer plays,
 * the visualizer draws and the extension reads. Plain JSON (no functions, no cycles).
 *
 * Producer: `mixide eval <file>` (packages/core + the engine's module hook).
 * Consumers: the renderer (packages/render), the visualizer (packages/web), the extension.
 *
 * Coordinates: every time below is in seconds. "Mix time" is seconds from the start of the
 * Playable being resolved; "song time" is seconds into the decoded song file (the analysis
 * cache's audio.wav, which is the one decoder's output).
 */
import type { Loc, Key, Camelot, StemName, Shape, EffectControls } from "./api.ts";

export interface RunResult {
  readonly version: 1;
  /** The mix file, relative to the repository root. */
  readonly file: string;
  readonly ranAt: string;
  /** False when the file threw; `error` then says where. Nodes made before the throw are kept. */
  readonly ok: boolean;
  readonly error?: Diagnostic;
  readonly diagnostics: readonly Diagnostic[];
  /** Every node created during the run, reachable or not, in id order. */
  readonly nodes: readonly NodeJSON[];
  /** Exported Playable values, the default export first. Each with its resolved timeline. */
  readonly exports: readonly ExportJSON[];
  /** Every preview() bookmark, in call order. */
  readonly previews: readonly PreviewJSON[];
  /** The songs used, by file path (relative to the repository root). */
  readonly songs: Readonly<Record<string, SongRef>>;
  /** Timelines of other nodes, by id, when the run was asked for them (`eval --resolve <ids>`). */
  readonly resolved?: Readonly<Record<number, Timeline>>;
}

export interface Diagnostic {
  readonly severity: "error" | "warning" | "info";
  readonly message: string;
  readonly loc?: Loc;
  readonly nodeId?: number;
  /** Machine-readable kind, e.g. "needs-analysis", "unresolvable-marker", "tempo-mismatch". */
  readonly code?: string;
}

export interface SongRef {
  /** Content hash: the analysis cache directory is $MIXIDE_CACHE/analysis/<hash>/. */
  readonly hash: string;
  readonly seconds: number;
  readonly bpm: number;
  readonly key: Key;
  readonly camelot: Camelot;
}

/** A marker, serialised: a beat of one node (0 = that node's first beat), or one of its edges. */
export interface MarkerJSON {
  readonly of: number;
  readonly at: { readonly beat: number } | "start" | "end";
  readonly label?: string;
  /** Where it falls in its song file, in seconds, when its node plays one song's audio there. For display. */
  readonly songTime?: number;
}
export type LengthJSON = { readonly unit: "bars" | "beats" | "seconds"; readonly value: number };
export type PointJSON = MarkerJSON | LengthJSON;

/**
 * One SourceNode (api.ts) with references replaced by node ids and markers by MarkerJSON.
 * Kind-specific fields keep their api.ts names: of, parts, layers, from, to, at, by, times,
 * control, value, shape, effects, factor, hint, name, keep, without, path.
 */
export interface NodeJSON {
  readonly id: number;
  readonly kind: string;
  readonly loc: Loc;
  readonly stack: readonly Loc[];
  /** The variable this node was assigned to, when there is one. */
  readonly name?: string;
  /** Song files this node's audio comes from. */
  readonly songs: readonly string[];
  /** Its Info (api.ts), as resolved. */
  readonly info: { readonly seconds: number; readonly bars?: number; readonly beats?: number; readonly bpm?: number; readonly key?: Key };
  readonly [field: string]: unknown;
}

export interface ExportJSON {
  /** "default" or the export's name. */
  readonly name: string;
  readonly nodeId: number;
  /** Where the export is declared, for a lens or play button. */
  readonly loc: Loc;
  readonly timeline: Timeline;
}

export interface PreviewJSON {
  readonly name: string;
  readonly nodeId: number;
  readonly loc: Loc;
  /** The previewed node, resolved on its own. */
  readonly timeline: Timeline;
  /** The bookmarked range within that timeline, in its mix time. */
  readonly from?: number;
  readonly to?: number;
}

/** One Playable, resolved: a tree of buses (mixes with their own controls) and clips. */
export interface Timeline {
  readonly seconds: number;
  readonly root: Item;
}

export type Item = Clip | Bus;

/** A Mix (serial or parallel) placed in time, with any controls and effects set on the Mix itself. */
export interface Bus {
  readonly kind: "bus";
  readonly nodeId: number;
  readonly arrangement: "serial" | "parallel";
  /** Mix time of this bus's start and end. */
  readonly start: number;
  readonly end: number;
  readonly items: readonly Item[];
  /** Controls on the mix, in mix time; applied to the sum of its items. */
  readonly controls: ResolvedControls;
}

/**
 * One continuous stretch of one song (or of its stems) playing: what the visualizer draws as one
 * lane segment and the renderer processes in one pass. A repeat produces one clip per repetition.
 */
export interface Clip {
  readonly kind: "clip";
  /** Unique within its timeline, stable across runs while the file's structure is unchanged. */
  readonly id: string;
  /**
   * The lane: the outermost Source node directly inside a Mix (or the resolved node itself).
   * Clips of the same lane share it; the visualizer draws one lane per distinct laneNodeId.
   */
  readonly laneNodeId: number;
  /** Node ids from the lane node down to the file node: the top-down history. */
  readonly chain: readonly number[];
  /** Song file path (key into RunResult.songs). */
  readonly song: string;
  readonly stem?: { readonly keep?: StemName; readonly without?: readonly StemName[] };
  /** Mix time this clip starts and ends. Audio ends at audioEnd; after it (extend) is silence. */
  readonly start: number;
  readonly end: number;
  readonly audioEnd: number;
  /**
   * Mix time -> song time, piecewise linear: at least one point per beat and per tempo keyframe,
   * strictly increasing in both. Speed at any moment is the slope.
   */
  readonly map: ReadonlyArray<readonly [mix: number, song: number]>;
  /** Beats of the lane source in mix time, in its own numbering. */
  readonly beats: readonly number[];
  /** Bar lines of the lane source in mix time, numbered in its own numbering (bar 1 = first real bar). */
  readonly bars: ReadonlyArray<{ readonly t: number; readonly bar: number }>;
  /** When the clip begins before its source's bar 1: mix time where the pickup ends (bar 1). */
  readonly pickupUntil?: number;
  /** Tempo the lane source plays at, sampled at each beat, for display. */
  readonly tempo: ReadonlyArray<{ readonly t: number; readonly bpm: number }>;
  readonly controls: ResolvedControls;
}

/**
 * A line of keyframes in mix time. Before the first point the control sits at `neutral`; a point's
 * shape says how it is reached from the previous point (or from neutral at the clip start); after
 * the last point it holds. A ramp is even per beat for musical positions and per second for
 * seconds() positions: `per` says which, and for "beat" the renderer interpolates through `map`.
 */
export interface Curve {
  readonly neutral: number;
  readonly points: ReadonlyArray<{ readonly t: number; readonly value: number; readonly shape: Shape; readonly per: "beat" | "second"; readonly nodeId: number }>;
}

export interface ResolvedControls {
  /** dB; neutral 0. Applied after tempo and pitch, before effects. */
  readonly gain: Curve;
  /** Semitones; neutral 0. Applied with tempo, by the stretcher. Always neutral on a Bus. */
  readonly pitch: Curve;
  /** Effects in signal order (key order within one effects() call, then call order). */
  readonly effects: readonly ResolvedEffect[];
}

export interface ResolvedEffect {
  readonly name: string;
  readonly kind: keyof EffectControls;
  readonly nodeId: number;
  /** Fixed settings, resolved: a delay's time in seconds; a duck's key signal as its own timeline (in this item's mix time). */
  readonly settings?: { readonly time?: number; readonly by?: Timeline };
  readonly controls: Readonly<Record<string, Curve>>;
}
