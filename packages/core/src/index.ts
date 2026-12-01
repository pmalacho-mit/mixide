/**
 * The core, for the engine and for tests: the language's runtime (runtime.ts), tracks from
 * analysis, resolving to timelines, and the run as JSON. Pure TypeScript, no I/O.
 */
import type * as api from "./api.ts";
import type { Timeline } from "./resolved.ts";
import { session } from "./session.ts";
import { resolve as resolveImpl } from "./timeline.ts";
import * as values from "./values.ts";

export * from "./runtime.ts";
export type { AnalysisLike, CuePoint, RedetectRequest, RedetectResult, TrackOptions } from "./values.ts";
export { describeValue, setRedetectProvider } from "./values.ts";
export { clipsOf, shiftTimeline } from "./timeline.ts";
export { collectRun, diagnosticOf, markerJSON, nodeJSON, toJSONValue } from "./json.ts";
export { resetSession, session } from "./session.ts";
export { AUDIO_EXTENSIONS, captureStack, configureTrace, formatLoc, isAudioPath, isLibraryFile, relFile, stackFromText, toPath, traceRoot } from "./trace.ts";
export { isMixError, MixError } from "./errors.ts";
export { cueBar, syntheticAnalysis, type SyntheticOptions, type SyntheticSong } from "./synthetic.ts";
export { camelotOf, parseKey, semitonesBetween } from "./keys.ts";

/** Is this a Source or Mix made by the language? */
export const isPlayable = (x: unknown): x is api.Playable => values.isImpl(x);

/** A Track from a song's analysis (the analysis cache's analysis.json, brief 02). */
export function createTrack<M extends api.TrackMeta = api.TrackMeta>(path: string, analysis: values.AnalysisLike, opts?: values.TrackOptions): api.Track<M> {
  return values.createTrack(path, analysis, opts) as unknown as api.Track<M>;
}

/** Any Playable, resolved to seconds. */
export function resolve(p: api.Playable): Timeline {
  if (!values.isImpl(p)) throw new TypeError("resolve() takes a Source or Mix made by the language");
  return resolveImpl(p);
}

/** The node with this id in the current run, resolved on its own. */
export function resolveNode(id: number): Timeline {
  const rec = session.byId.get(id);
  if (!rec) throw new RangeError(`no node ${id} in this run`);
  return resolveImpl(rec.value as values.Impl);
}
