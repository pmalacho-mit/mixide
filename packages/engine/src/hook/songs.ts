/**
 * Song imports at run time: `import x from "../songs/x.m4a"` becomes a Track built from the
 * analysis cache (brief 02):
 *
 *   $MIXIDE_CACHE/analysis/index.json            { "<path relative to the root>": { hash, size, mtimeMs } }
 *   $MIXIDE_CACHE/analysis/<hash>/analysis.json  the analysis
 *
 * Reads are synchronous: mix code may read `info` while it runs (spec section 6). A song with no
 * analysis, or changed since it was analysed, fails with code "needs-analysis"; the engine then
 * analyses it and runs the file again.
 *
 * Cue points (Track.marker) come from the analysis's "markers" field when there is one, and from
 * $ROOT/mixide.overrides.json: { "<song path>": { "markers": { "drop": 93.2 | { "bar": 65 } } } }.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { Loc } from "../../../core/src/api.ts";
import { type AnalysisLike, type CuePoint, createTrack, MixError, type RedetectRequest, type RedetectResult, relFile } from "../../../core/src/index.ts";
import { cacheDir, rootDir } from "../paths.ts";

/** Song URL -> the module that imported it first, and how. Filled by the resolve hook. */
export const songImports = new Map<string, { parent: string | undefined; specifier: string }>();
const tracks = new Map<string, unknown>();

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

let indexCache: Record<string, { hash: string; size: number; mtimeMs: number }> | undefined;
function index(): Record<string, { hash: string; size: number; mtimeMs: number }> {
  if (indexCache) return indexCache;
  const cache = cacheDir();
  if (!cache) return (indexCache = {});
  const p = join(cache, "analysis", "index.json");
  indexCache = existsSync(p) ? (readJson(p) as typeof indexCache) ?? {} : {};
  return indexCache!;
}

let overridesCache: Record<string, { markers?: Record<string, CuePoint> }> | undefined;
/**
 * Cue points per song from mixide.overrides.json. Two shapes are read: the hook's own
 * { "<song>": { "markers": { "drop": 93.2 | { "bar": 65 } } } } and the one the visualizer's Crate
 * writes, { "songs": { "<song>": { "cues": { "drop": { "t": 93.2, "bar": 65 } } } } } (t is the
 * bar line's time in the recording, which survives a changed grid; bar is for display).
 */
function overrides(): Record<string, { markers?: Record<string, CuePoint> }> {
  if (overridesCache) return overridesCache;
  const p = join(rootDir(), "mixide.overrides.json");
  const raw: any = existsSync(p) ? (readJson(p) ?? {}) : {};
  const out: Record<string, { markers?: Record<string, CuePoint> }> = {};
  for (const [k, v] of Object.entries(raw)) if (k !== "songs" && v && typeof v === "object") out[k] = v as { markers?: Record<string, CuePoint> };
  for (const [song, o] of Object.entries((raw.songs ?? {}) as Record<string, any>)) {
    const cues = o?.cues ?? {};
    const markers: Record<string, CuePoint> = { ...(out[song]?.markers ?? {}) };
    for (const [name, c] of Object.entries(cues as Record<string, any>)) {
      if (typeof c?.t === "number") markers[name] = c.t;
      else if (typeof c?.bar === "number") markers[name] = { bar: c.bar };
    }
    out[song] = { ...(out[song] ?? {}), markers };
  }
  overridesCache = out;
  return overridesCache;
}

/** Where the import of a song file is written, as best the source text says. */
function importLoc(url: string): Loc | undefined {
  const imp = songImports.get(url);
  if (!imp?.parent?.startsWith("file:")) return undefined;
  let text: string;
  try {
    text = readFileSync(fileURLToPath(imp.parent), "utf8");
  } catch {
    return undefined;
  }
  let at = -1;
  for (const q of ['"', "'", "`"]) {
    at = text.indexOf(q + imp.specifier + q);
    if (at >= 0) break;
  }
  if (at < 0) return { file: relFile(imp.parent), line: 1, col: 1 };
  const kw = text.lastIndexOf("import", at);
  const pos = kw >= 0 && at - kw < 400 ? kw : at;
  const before = text.slice(0, pos);
  const line = before.split("\n").length;
  const col = pos - before.lastIndexOf("\n");
  return { file: relFile(imp.parent), line, col };
}

function needsAnalysis(song: string, why: string, loc: Loc | undefined): MixError {
  return new MixError(`${song} ${why}; run the analysis (mixide analyze) and then run this file again`, { loc, code: "needs-analysis", detail: { song } });
}

/** The Track for a song file URL. Called by the module the load hook generates for it. */
export function songTrack(url: string): unknown {
  const hit = tracks.get(url);
  if (hit) return hit;
  const abs = fileURLToPath(url);
  const root = rootDir();
  const rel = relative(root, abs).split("\\").join("/");
  const key = rel.startsWith("..") || isAbsolute(rel) ? abs : rel;
  const loc = importLoc(url);
  if (!existsSync(abs)) throw new MixError(`${key}: no such song file`, { loc, code: "invalid-call" });
  const cache = cacheDir();
  if (!cache) throw needsAnalysis(key, "cannot be read: MIXIDE_CACHE is not set", loc);
  const entry = index()[key];
  if (!entry) throw needsAnalysis(key, "has not been analysed yet", loc);
  const st = statSync(abs);
  if (st.size !== entry.size || Math.abs(st.mtimeMs - entry.mtimeMs) > 2) throw needsAnalysis(key, "has changed since it was analysed", loc);
  const ap = join(cache, "analysis", entry.hash, "analysis.json");
  if (!existsSync(ap)) throw needsAnalysis(key, `has no analysis.json in the cache (${entry.hash})`, loc);
  const analysis = readJson(ap) as AnalysisLike;
  const track = createTrack(key, analysis, { loc, hash: entry.hash, markers: overrides()[key]?.markers });
  tracks.set(url, track);
  return track;
}

/**
 * redetect() pieces: $MIXIDE_CACHE/analysis/<hash>/redetect/<from>-<to>[-bpm<n>][-bpb<n>].json, with
 * from and to in milliseconds into the song: { beats: [s], barStarts: [i], beatsPerBar }. Nothing
 * writes these yet (milestone 9), so redetect() reports "needs-analysis".
 */
export function redetectKey(req: RedetectRequest): string {
  const ms = (s: number) => Math.round(s * 1000);
  return `${ms(req.from)}-${ms(req.to)}${req.hint?.bpm ? `-bpm${req.hint.bpm}` : ""}${req.hint?.beatsPerBar ? `-bpb${req.hint.beatsPerBar}` : ""}`;
}

export function redetectFromCache(req: RedetectRequest): RedetectResult | undefined {
  const cache = cacheDir();
  if (!cache || !req.hash) return undefined;
  const p = join(cache, "analysis", req.hash, "redetect", `${redetectKey(req)}.json`);
  return existsSync(p) ? (readJson(p) as RedetectResult) : undefined;
}
