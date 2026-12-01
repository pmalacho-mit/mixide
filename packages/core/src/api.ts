/**
 * MixIDE: the API contract.
 *
 * This file is the agreed design. Implement it; do not change it without asking.
 *
 * Nouns:
 *   Source  one line of music with its own beats: a song, or anything cut from one
 *   Track   a Source that came straight from a song file
 *   Mix     several things played one after another or at once; has no beats of its own
 *   Length  how much: bars(8), beats(2), seconds(1.5)
 *   Marker  a place in one particular source: verse.bar(9), verse.bar(-16), verse.end
 *   Point   where: a Marker, or a Length measured from the start
 *   Effect  a filter, reverb and so on, under a name you choose: { sweep: "highpass" }
 *
 * Rules:
 *   1. Nothing is automatic. Audio is only stretched, shifted or filtered where the code says so.
 *   2. Nothing is changed in place. Every call returns a new thing; the old one is untouched.
 *   3. Every source counts its own bars from 1 and remembers what it was made from.
 *   4. Every control is a line of keyframes. One call adds one keyframe.
 *   5. A control does nothing until its first keyframe.
 *   6. Nothing is heard past a source's end. To let an effect ring out, make the source longer.
 *   7. Bars and beats are counts, not times. They are only accepted where exactly one
 *      source can be meant: by a method of a Source, about that source.
 *
 * Everything below is declarations only. Nothing here touches audio.
 */

// ───────────────────────────── Length, Marker, Point ─────────────────────────

/**
 * A count of bars or beats. It is not a time and carries no tempo or time
 * signature: the Source it is handed to counts it in its own beats, and that
 * source's tempo then decides how long those beats last.
 */
export interface Musical {
  readonly unit: "bars" | "beats";
  readonly value: number;
}

/** An amount of real time. Means the same thing everywhere. */
export interface Seconds {
  readonly unit: "seconds";
  readonly value: number;
}

/** How much. Never negative. A bare number is never accepted where a Length is. */
export type Length = Musical | Seconds;

export declare function bars(n: number): Musical;
export declare function beats(n: number): Musical;
export declare function seconds(n: number): Seconds;

/**
 * A place in one particular source.
 *
 * A marker can be used on the source it came from, on anything made from that
 * source, on anything that source was made from, and inside any Mix that
 * contains it. Used anywhere else it is an error.
 */
export interface Marker {
  readonly of: Playable;
  /** A beat of that source (0 = its first beat), or one of its two edges. */
  readonly at: { readonly beat: number } | "start" | "end";
  readonly label?: string; // "bar 9", "drop"
}

/**
 * Where, in a form that works on anything.
 *  - Marker   a place in a source: verse.bar(9)
 *  - Seconds  that much time in from the start: seconds(30)
 */
export type Point = Marker | Seconds;

/**
 * Where in a Source. As Point, plus a count of that source's own bars or
 * beats from its start: bars(8).
 */
export type SourcePoint = Point | Musical;

// ───────────────────────────────── Keyframes ─────────────────────────────────

/**
 * How a control travels to a keyframe from the one before it.
 *  - "jump"    stay where it was, then change instantly at this keyframe (default)
 *  - "linear"  straight line
 *  - "exp"     equal ratios per step; right for frequencies
 *  - "smooth"  eases out of the previous keyframe and into this one
 */
export type Shape = "jump" | "linear" | "exp" | "smooth";

/**
 * Every control has this signature. One call adds one keyframe and returns a
 * new source.
 *
 *   value  what the control should be at that point
 *   at     where; omitted means the very start
 *   shape  how to arrive from the previous keyframe; omitted means "jump"
 *
 * Until its first keyframe a control sits at its neutral value, the one that
 * changes nothing: 0 dB, 0 semitones, the tempo as recorded, a filter fully
 * open, an effect fully dry. The first keyframe is arrived at from there, as
 * if there were a keyframe with the neutral value at the very start. After the
 * last keyframe the control holds the last value.
 *
 *   song.gain(-60, song.beat(-1))            untouched, then silent for the last beat
 *   song.gain(-60, song.end, "linear")       one long fade across the whole song
 *   song.gain(-6)                            6 dB down throughout
 */
export type Control<Self, Where = Point> = (value: number, at?: Where, shape?: Shape) => Self;

// ────────────────────────────────── Playable ─────────────────────────────────

export type Note = "C" | "C#" | "D" | "D#" | "E" | "F" | "F#" | "G" | "G#" | "A" | "A#" | "B";
/** "A#m" is A sharp minor, "C" is C major. */
export type Key = Note | `${Note}m`;
export type StemName = "drums" | "bass" | "vocals" | "other";

/** What a thing knows about itself. Recomputed for every new one. */
export interface Info {
  readonly seconds: number;
  /** Undefined for a Mix and for anything with no beat. */
  readonly bars: number | undefined;
  readonly beats: number | undefined;
  /** Tempo, when it is one steady number. */
  readonly bpm: number | undefined;
  /** Key after any pitch shift. Undefined for a mix of keys or no key. */
  readonly key: Key | undefined;
}

/**
 * What a Source and a Mix have in common: it can be played from its start
 * until it is done. Methods return the same kind of thing they were called on,
 * so a Track stays a Track and a source with effects keeps them.
 */
export interface Playable {
  /** The description the renderer, visualizer and editor all read. */
  readonly node: SourceNode;
  readonly info: Info;
  readonly start: Marker;
  /** The point just after the last sound. */
  readonly end: Marker;

  // ── controls ──
  /** Volume in dB, before any effects. Neutral is 0; -60 is silent. */
  gain(db: number, at?: Point, shape?: Shape): this;
  /** Pitch shift in semitones. Neutral is 0. Tempo is unaffected. */
  pitch(semitones: number, at?: Point, shape?: Shape): this;

  // ── effects ──
  /**
   * Add effects, each under a name you choose. The name becomes a property
   * holding that effect's controls:
   *
   *   harbour.effects({ sweep: "highpass", verb: "reverb" })
   *     .sweep.cutoff(20, harbour.bar(-24))
   *     .sweep.cutoff(1500, harbour.end, "exp")
   *     .verb.mix(0.3, harbour.bar(-8), "linear")
   *
   * Audio passes through the effects in the order they are written: the order
   * of the keys within one call, then one call after another. So these two are
   * the same, with the filter first and the reverb second:
   *
   *   harbour.effects({ sweep: "highpass", verb: "reverb" })
   *   harbour.effects({ sweep: "highpass" }).effects({ verb: "reverb" })
   *
   * gain() and pitch() always come before every effect, wherever they appear
   * in the chain.
   *
   * A name may not repeat one already used on this source, be the name of a
   * built-in property such as "gain" or "start", or be a number (JavaScript
   * would reorder it).
   *
   * An effect is only heard for as long as its source lasts: a reverb or echo
   * tail is cut off at the source's end. To let it ring out, see extend().
   *
   * On a Source, a setting such as a delay's time may be in that source's own
   * beats, and then follows its tempo. On a Mix it must be in seconds.
   */
  effects<const Fx extends Record<string, EffectSpec<this extends Source ? Length : Seconds>>>(effects: Fx & Reserved & Taken<this> & NoNumbers<Fx>): AddEffects<this, Fx>;

  // ── cutting ──
  /** The part between two points. Either may be omitted, as in Array.slice. */
  slice(from?: Point, to?: Point): this;
  /** Cut in two at a point. */
  split(at: Point): [before: this, after: this];
  /** Play it this many times in a row. */
  repeat(times: number): this;
  /**
   * Make it longer by adding silence after its end. Controls and effects keep
   * running through the added part, so this is how a reverb or echo tail is
   * allowed to ring out.
   */
  extend(by: Seconds): this;

  // ── stems ──
  /** One separated part of every song inside, with the same beats. */
  stem(name: StemName): this;
  /** Everything except these stems. */
  without(...names: StemName[]): this;

  // ── listening while you work ──
  /**
   * Mark this exact stage so the editor can play it by name. It changes
   * nothing about the sound and nothing about the final render; the returned
   * value is the same thing it was called on.
   *
   * What is played is the value at this point in the chain, so a preview
   * placed before a later gain() or effects() call does not include them.
   * `from` and `to` narrow it to one moment.
   *
   *   const blend = parallel(sun, har.startAt(sunOutro.start))
   *     .preview("bass swap", sunOutro.bar(15), sunOutro.bar(19))
   *
   * Names must be unique within a file.
   */
  preview(name: string, from?: Point, to?: Point): this;

  // ── placement inside parallel() ──
  /**
   * Start later than the first layer: at a Marker in another layer, or after
   * some seconds. Bars are refused here: it would be unclear whose bars.
   */
  startAt(at: Point): this;
}

// ─────────────────────────────────── Source ──────────────────────────────────

/** Which second each beat falls on, as recorded. */
export interface Grid {
  readonly beats: readonly number[];
  /** Indexes into `beats` that start a bar. */
  readonly downbeats: readonly number[];
}

/** One line of music with its own beats. */
export interface Source extends Playable {
  readonly grid: Grid;

  // ── where it came from ──
  /** The source this one was made from. Undefined for a song file. */
  readonly parent: Source | undefined;
  /** Where this source begins in its parent. Undefined when there is no parent. */
  readonly origin: Marker | undefined;

  // ── places in this source ──
  /**
   * The start of this source's own bar n. Bar 1 is this source's first real
   * bar: the first bar line at or after its start (author's decision,
   * 2026-12-01). Beats before it are a pickup, reached with `start` or seconds().
   * Negative numbers count from the end: bar(-1) is the start of the last bar,
   * so slice(bar(-16)) is the last 16 bars. bar(0) is an error.
   */
  bar(n: number): Marker;
  /** This source's own beat n, counting from 1; negative counts from the end. */
  beat(n: number): Marker;

  // ── timing ──
  /**
   * Tempo in BPM. A keyframe must sit at a Marker, never at a Length in seconds.
   * Neutral is "as recorded": until its first tempo keyframe a source plays
   * with its original timing, drift and all. From the first keyframe on, its
   * timing follows the keyframes exactly.
   *
   *   song.tempo(126)                          exactly 126 throughout
   *   song.tempo(126, outro.end, "linear")     from the recorded tempo to 126, over the whole song
   */
  tempo(bpm: number, at?: Marker, shape?: Shape): this;
  /** Count the same audio as twice / half as many beats. No audio change. */
  doubleTime(): this;
  halfTime(): this;
  /**
   * Find this piece's beats by analysing it on its own, instead of inheriting
   * them from the song it was cut from. For a song whose tempo or feel changes
   * between sections, or where the whole-song analysis got one section wrong:
   *
   *   const bridge = song.slice(song.marker("bridge"), song.marker("lastChorus")).redetect();
   *
   * The result counts its bars from 1 on the new beats. A marker from the song
   * still works on it: it is carried across by its time in the recording, and
   * may then fall between two of the new beats.
   *
   * `hint` narrows the analysis when you already know something.
   */
  redetect(hint?: { readonly bpm?: number; readonly beatsPerBar?: number }): this;

  // ── the same calls as on anything playable, but also accepting this source's own bars and beats ──
  gain(db: number, at?: SourcePoint, shape?: Shape): this;
  pitch(semitones: number, at?: SourcePoint, shape?: Shape): this;
  slice(from?: SourcePoint, to?: SourcePoint): this;
  split(at: SourcePoint): [before: this, after: this];
  preview(name: string, from?: SourcePoint, to?: SourcePoint): this;
  /**
   * Make it longer by adding silence after its end.
   *
   *   build.extend(bars(2))     two more of build's own bars
   *
   * Bars and beats here are counted, not timed: the source gains that many
   * beats, in the time signature of its last bar, and its tempo control decides
   * how long they last, as for every other beat. They come after the last
   * tempo keyframe, so they run at its value unless a keyframe is added inside
   * them. With no tempo keyframes at all, they continue at the tempo of the
   * last recorded bar.
   *
   * After extending, bar(-1) is the last added bar. Markers made before
   * extending still point where they did.
   */
  extend(by: Length): this;
}

/** Semitones to shift `from` so it is in `to`'s key, by the shortest route (-6 to +6). */
export declare function keyShift(from: Source, to: Source): number;

// ─────────────────────────────────── Track ───────────────────────────────────

/** Camelot code for a key: 1-12 plus A (minor) or B (major). */
export type Camelot = `${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12}${"A" | "B"}`;

/** What analysis found. Generated per file, so each field is a literal type. */
export interface TrackMeta {
  readonly bpm: number;
  readonly key: Key;
  readonly camelot: Camelot;
  readonly seconds: number;
  readonly bars: number;
  /** Names of this song's cue points, as a union: "drop" | "breakdownEnd". */
  readonly markers: string;
}

/** A Source that came straight from a song file. */
export interface Track<M extends TrackMeta = TrackMeta> extends Source {
  /** The song file's analysis. Slices keep it, since it describes the song. */
  readonly meta: M;
  /** A named cue point of the song. */
  marker(name: M["markers"]): Marker;
}

// ──────────────────────────────────── Mix ────────────────────────────────────

/**
 * Several things played together. A Mix has no beats of its own, so it has no
 * tempo(), bar() or beat(): set tempo on the sources inside it, and point into
 * it with their markers.
 */
export interface Mix extends Playable {
  readonly arrangement: "serial" | "parallel";
}

/** Play one after another. */
export declare function serial(...parts: Playable[]): Mix;

/**
 * Play at the same time, each layer exactly as it is. Layers start together
 * unless one says startAt(). Lasts as long as its longest layer.
 */
export declare function parallel(first: Playable, ...rest: Playable[]): Mix;

/** Escape hatch: compute samples yourself. `at` is seconds from the start. */
export type Sampler = (at: number) => [left: number, right: number];
export declare function fromSampler(length: Seconds, sampler: Sampler): Playable;

// ─────────────────────────────────── Effects ─────────────────────────────────

/**
 * Every kind of effect and the names of its controls. Each control's neutral
 * value makes the effect do nothing, so adding one never changes the sound by
 * itself.
 *
 * This is an interface so that new kinds can be added from other files.
 */
export interface EffectControls {
  /** cutoff in Hz (neutral 20: everything passes); q is resonance (neutral 0.7). */
  highpass: "cutoff" | "q";
  /** cutoff in Hz (neutral 20000: everything passes); q is resonance (neutral 0.7). */
  lowpass: "cutoff" | "q";
  /** Each band in dB (neutral 0); -60 removes the band. */
  eq3: "low" | "mid" | "high";
  /** mix from 0 to 1 (neutral 0: dry); decay in seconds (neutral 1.5). */
  reverb: "mix" | "decay";
  /** mix and feedback from 0 to 1 (neutral 0). The delay time is fixed in the spec. */
  delay: "mix" | "feedback";
  /** depth in dB (neutral 0): how far to turn down whenever `by` is loud. */
  duck: "depth";
  /** db (neutral 0): volume at this position among the effects. */
  volume: "db";
}

/** Extra settings some kinds need. They are fixed, not keyframed. */
export interface EffectSettings<Time = Length> {
  /** On a Source the time may be in its beats, and then follows its tempo. On a Mix it is in seconds. */
  delay: { readonly time: Time };
  duck: { readonly by: Playable };
}

/**
 * How to ask for an effect: its kind as a string, or, for kinds that need
 * settings, an object: { type: "delay", time: beats(3) }.
 */
export type EffectSpec<Time = Length> =
  | Exclude<keyof EffectControls, keyof EffectSettings>
  | { [K in keyof EffectControls]: { readonly type: K } & (K extends keyof EffectSettings ? EffectSettings<Time>[K] : {}) }[keyof EffectControls];

type KindOf<Spec> = Spec extends keyof EffectControls ? Spec : Spec extends { readonly type: infer K extends keyof EffectControls } ? K : never;

declare const fx: unique symbol;

// How the type is built. Each effect becomes a property named after it, holding
// one Control per control name; every control returns the whole source again,
// so chains can move freely between effects and source methods.
interface Self<B extends Playable, U> {
  readonly type: B & { readonly [fx]: { base: B; units: U } } & Handles<B, U>;
}
type Handles<B extends Playable, U> = {
  readonly [N in keyof U]: { readonly [C in EffectControls[KindOf<U[N]>]]: Control<Self<B, U>["type"], B extends Source ? SourcePoint : Point> };
};

/** A source (or mix) with named effects on it. */
export type WithEffects<B extends Playable, U> = Self<B, U>["type"];

// Names an effect may not take: built-in properties, names already used, and numbers.
type Reserved = { readonly [K in keyof Track]?: never };
type NoNumbers<Fx> = { readonly [K in keyof Fx as K extends number | `${number}` ? K : never]?: never };
type Taken<S> = S extends { readonly [fx]: { units: infer Old } } ? { readonly [K in keyof Old]?: never } : {};

export type AddEffects<S extends Playable, New> =
  S extends { readonly [fx]: { base: infer B extends Playable; units: infer Old } }
    ? WithEffects<B, Old & New>
    : WithEffects<S, New>;

// ───────────────────────── The description (source tree) ─────────────────────

/** A position in your code. */
export interface Loc {
  readonly file: string;
  readonly line: number;
  readonly col: number;
  /** The function this position is inside, when it has a name. */
  readonly fn?: string;
}

/**
 * Recorded on every node, for every call that makes a new source or mix.
 *
 * Together these give two ways in. Top down: from any node, `of` / `parts` /
 * `layers` lead to everything it was built from, each with its own position.
 * Ground up: from any line of code, every node whose `stack` passes through
 * that line, however many times and for however many songs it ran.
 */
export interface Trace {
  /** Unique within one run of the file, in order of creation. */
  readonly id: number;
  /** The call that made this node. Same as stack[0]. */
  readonly loc: Loc;
  /**
   * The whole chain of calls in your code that led here, innermost first.
   * A node made inside a helper has the helper's line first and the line that
   * called the helper after it.
   */
  readonly stack: readonly Loc[];
}

/** Which line of keyframes a keyframe belongs to. */
export type ControlRef = "gain" | "pitch" | "tempo" | { readonly effect: string; readonly control: string };

type N<Kind extends string, Fields = {}> = { readonly kind: Kind } & Trace & Readonly<Fields>;

export type SourceNode =
  // leaves
  | N<"file", { path: string }>
  | N<"sampler", { length: Seconds }>
  // cutting
  | N<"slice", { of: SourceNode; from?: SourcePoint; to?: SourcePoint }>
  | N<"repeat", { of: SourceNode; times: number }>
  | N<"extend", { of: SourceNode; by: Length }>
  | N<"stem", { of: SourceNode; keep?: StemName; without?: StemName[] }>
  // combining
  | N<"serial", { parts: SourceNode[] }>
  | N<"parallel", { layers: SourceNode[] }>
  | N<"startAt", { of: SourceNode; at: Point }>
  // controls and effects
  | N<"keyframe", { of: SourceNode; control: ControlRef; value: number; at?: SourcePoint; shape: Shape }>
  | N<"effects", { of: SourceNode; effects: { name: string; spec: EffectSpec }[] }>
  | N<"regrid", { of: SourceNode; factor: 2 | 0.5 }>
  | N<"redetect", { of: SourceNode; hint?: { bpm?: number; beatsPerBar?: number } }>
  // listening
  | N<"preview", { of: SourceNode; name: string; from?: SourcePoint; to?: SourcePoint }>;
