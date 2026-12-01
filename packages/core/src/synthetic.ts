/**
 * Synthetic analyses: songs that exist only as a grid with a known tempo, for tests and for
 * running the examples, whose songs are invented (`declare const x: Track<{ … }>`).
 */
import type { AnalysisLike, CuePoint } from "./values.ts";
import { camelotOf } from "./keys.ts";

export interface SyntheticSong {
  readonly bpm: number;
  readonly seconds: number;
  readonly key?: string;
  readonly camelot?: string;
  /** How many bars the analysis would report; only used to place cue points by name. */
  readonly bars?: number;
  /** Cue points: names (placed by a rule, see cueBar) or name -> bar number. */
  readonly markers?: readonly string[] | Readonly<Record<string, number>>;
}

export interface SyntheticOptions {
  /** Seconds before the first beat (default 0: the first beat is at the very start). */
  readonly lead?: number;
  /** Beats before bar 1 (a pickup; default 0). */
  readonly pickup?: number;
  readonly beatsPerBar?: number;
  /** Seconds added to beat i, to make a drifting grid. */
  readonly drift?: (i: number) => number;
}

/**
 * Where a cue point with only a name lands, as a bar number. Outro-like names ("outro", "end",
 * "last…") start 32 bars before the last bar line; anything else sits in the middle, on an 8-bar
 * phrase line.
 */
export function cueBar(name: string, bars: number): number {
  if (/outro|end|last/i.test(name)) return Math.max(1, bars - 31);
  return Math.max(1, Math.floor(bars / 2 / 8) * 8 + 1);
}

export function syntheticAnalysis(song: SyntheticSong, opts: SyntheticOptions = {}): AnalysisLike & { readonly synthetic: true } {
  const period = 60 / song.bpm;
  const lead = opts.lead ?? 0;
  const pickup = opts.pickup ?? 0;
  const bpb = opts.beatsPerBar ?? 4;
  const beats: number[] = [];
  for (let i = 0; ; i++) {
    const t = lead + i * period + (opts.drift ? opts.drift(i) : 0);
    if (t >= song.seconds - 1e-9) break;
    beats.push(t);
  }
  const barStarts: number[] = [];
  for (let i = pickup; i < beats.length; i += bpb) barStarts.push(i);
  const markers: Record<string, CuePoint> = {};
  const nBars = barStarts.length;
  if (Array.isArray(song.markers)) {
    for (const name of song.markers as readonly string[]) markers[name] = { bar: Math.min(cueBar(name, song.bars ?? nBars), nBars) };
  } else if (song.markers) {
    for (const [name, bar] of Object.entries(song.markers)) markers[name] = { bar };
  }
  const key = song.key ?? "C";
  return {
    synthetic: true,
    seconds: song.seconds,
    hash: "synthetic",
    grid: { bpm: song.bpm, beats, barStarts, bar1: pickup, beatsPerBar: bpb, steady: !opts.drift },
    key: { key, camelot: song.camelot ?? camelotOf(key) ?? "8B" },
    markers,
  };
}
