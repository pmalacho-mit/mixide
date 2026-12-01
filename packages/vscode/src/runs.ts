/**
 * One run of a mix file (packages/core/src/resolved.ts), indexed for the editor: which nodes were
 * made at a line, where each node plays in each export and preview, when its keyframes fall, and
 * what sounds at a moment. Pure: no editor here.
 */
import type { Bus, Clip, Curve, Diagnostic, Item, Loc, MarkerJSON, NodeJSON, RunResult, Timeline } from "./types.ts";

/** Something that can be played as a whole: an export or a preview. */
export interface Playable {
  readonly kind: "export" | "preview";
  readonly name: string;
  readonly nodeId: number;
  readonly loc: Loc;
  readonly timeline: Timeline;
  /** A preview's bookmarked range. */
  readonly from?: number;
  readonly to?: number;
}

export interface Where {
  readonly p: Playable;
  /** Mix time. */
  readonly t: number;
  readonly end?: number;
}

/** The engine's message for a run: the result, or a failed one with the last good result. */
export interface RunMessage extends Partial<RunResult> {
  readonly ok: boolean;
  readonly file: string;
  readonly error?: Diagnostic;
  readonly diagnostics: readonly Diagnostic[];
  readonly lastGood?: RunResult;
  readonly ms?: number;
}

export function clipsOf(it: Item, out: Clip[] = []): Clip[] {
  if (it.kind === "clip") out.push(it);
  else for (const x of it.items) clipsOf(x, out);
  return out;
}

function bussesOf(it: Item, out: Bus[] = []): Bus[] {
  if (it.kind === "bus") {
    out.push(it);
    for (const x of it.items) bussesOf(x, out);
  }
  return out;
}

/** Mix time where a clip plays song time s, if it does (the map inverted). */
export function mixTimeOfSong(c: Clip, s: number): number | undefined {
  const m = c.map;
  for (let i = 0; i + 1 < m.length; i++) {
    const [x0, y0] = m[i];
    const [x1, y1] = m[i + 1];
    if (s >= y0 - 1e-6 && s <= y1 + 1e-6) return y1 - y0 > 1e-9 ? x0 + ((s - y0) * (x1 - x0)) / (y1 - y0) : x0;
  }
  return undefined;
}

/** Song time a clip plays at mix time t. */
export function songTimeOfMix(c: Clip, t: number): number | undefined {
  const m = c.map;
  for (let i = 0; i + 1 < m.length; i++) {
    const [x0, y0] = m[i];
    const [x1, y1] = m[i + 1];
    if (t >= x0 - 1e-6 && t <= x1 + 1e-6) return x1 - x0 > 1e-9 ? y0 + ((t - x0) * (y1 - y0)) / (x1 - x0) : y0;
  }
  return undefined;
}

export const songName = (path: string): string => path.split("/").pop()!.replace(/\.[^.]+$/, "");

/** The method name a node's call starts with in the source, to check a position still holds it. */
export function callName(n: NodeJSON): string | undefined {
  switch (n.kind) {
    case "file":
      return "import";
    case "keyframe": {
      const c = n.control as string | { effect: string; control: string } | undefined;
      return typeof c === "string" ? c : c?.control;
    }
    case "stem":
      return typeof n.keep === "string" ? "stem" : "without";
    default:
      return n.kind;
  }
}

export class RunIndex {
  readonly byId: Map<number, NodeJSON>;
  readonly playables: Playable[];
  /** Node id -> the clips whose history (chain) includes it, in each playable. */
  readonly clips = new Map<number, { p: Playable; clip: Clip }[]>();
  /** Node id -> keyframe points it made (gain, pitch, effect controls), in mix time. */
  readonly points = new Map<number, { p: Playable; t: number; value: number; clip?: Clip }[]>();
  /** Node id -> the buses it is. */
  readonly busses = new Map<number, { p: Playable; bus: Bus }[]>();

  readonly run: RunResult;
  constructor(run: RunResult) {
    this.run = run;
    this.byId = new Map(run.nodes.map((n) => [n.id, n]));
    this.playables = [
      ...run.exports.map((e): Playable => ({ kind: "export", name: e.name, nodeId: e.nodeId, loc: e.loc, timeline: e.timeline })),
      ...run.previews.map((p): Playable => ({ kind: "preview", name: p.name, nodeId: p.nodeId, loc: p.loc, timeline: p.timeline, from: p.from, to: p.to })),
    ];
    const push = <T>(m: Map<number, T[]>, id: number, v: T) => {
      const a = m.get(id);
      if (a) a.push(v);
      else m.set(id, [v]);
    };
    const curvePoints = (p: Playable, curve: Curve, clip?: Clip) => {
      for (const pt of curve.points) push(this.points, pt.nodeId, { p, t: pt.t, value: pt.value, clip });
    };
    for (const p of this.playables) {
      for (const clip of clipsOf(p.timeline.root)) {
        for (const id of clip.chain) push(this.clips, id, { p, clip });
        curvePoints(p, clip.controls.gain, clip);
        curvePoints(p, clip.controls.pitch, clip);
        for (const e of clip.controls.effects) for (const c of Object.values(e.controls)) curvePoints(p, c, clip);
      }
      for (const bus of bussesOf(p.timeline.root)) {
        push(this.busses, bus.nodeId, { p, bus });
        curvePoints(p, bus.controls.gain);
        for (const e of bus.controls.effects) for (const c of Object.values(e.controls)) curvePoints(p, c);
      }
    }
  }

  node(id: number): NodeJSON | undefined {
    return this.byId.get(id);
  }

  /** Nodes whose call is at this line of this file (their own position, not a caller's). */
  nodesAt(file: string, line: number): NodeJSON[] {
    return this.run.nodes.filter((n) => n.loc.file === file && n.loc.line === line);
  }

  /** Ground up (spec section 5): every node whose call stack passes through this line. */
  groundUp(file: string, line: number): NodeJSON[] {
    return this.run.nodes.filter((n) => n.stack.some((f) => f.file === file && f.line === line));
  }

  /** Is this node heard in any export or preview? */
  played(id: number): boolean {
    return this.clips.has(id) || this.points.has(id) || this.busses.has(id);
  }

  /**
   * Where a node first takes effect, in the first playable (exports before previews) it is in:
   * a keyframe's point (a tempo keyframe through its song time), a bus's start, else the start of
   * the first clip it is in the history of.
   */
  where(id: number): Where | undefined {
    const n = this.byId.get(id);
    if (!n) return undefined;
    const first = <T extends { p: Playable }>(xs: T[] | undefined) => {
      if (!xs?.length) return undefined;
      const p = this.playables.find((q) => xs.some((x) => x.p === q))!;
      return xs.filter((x) => x.p === p);
    };
    if (n.kind === "keyframe") {
      // Where its marker's song time plays, in a clip that has the keyframe in its history. (A
      // keyframe before a clip's start is in force from that start: the fallbacks below.)
      const st = (n.at as MarkerJSON | undefined)?.songTime;
      const cs = first(this.clips.get(id));
      if (cs && st !== undefined) {
        for (const { p, clip } of cs) {
          const t = mixTimeOfSong(clip, st);
          if (t !== undefined && t >= clip.start - 1e-6 && t <= clip.end + 1e-6) return { p, t };
        }
      }
      if (cs && n.control === "tempo") return { p: cs[0].p, t: Math.min(...cs.map((c) => c.clip.start)) };
    }
    // A curve can start with an implicit point (the value in force where a slice begins) credited
    // to the keyframe that follows: a keyframe's own points are the ones with its value.
    const own = this.points.get(id)?.filter((x) => typeof n.value !== "number" || Math.abs(x.value - n.value) < 1e-9);
    const pts = first(own?.length ? own : this.points.get(id));
    if (pts) return { p: pts[0].p, t: Math.min(...pts.map((x) => x.t)) };
    const bs = first(this.busses.get(id));
    if (bs) return { p: bs[0].p, t: bs[0].bus.start, end: bs[0].bus.end };
    const cs = first(this.clips.get(id));
    if (cs) return { p: cs[0].p, t: Math.min(...cs.map((c) => c.clip.start)), end: Math.max(...cs.map((c) => c.clip.end)) };
    return undefined;
  }

  /** Mix time where a marker plays, in a playable: through the clips of its song that contain its node. */
  markerWhere(m: MarkerJSON, p?: Playable): Where | undefined {
    if (m.songTime === undefined) return undefined;
    const of = this.byId.get(m.of);
    const song = of?.songs.length === 1 ? of.songs[0] : undefined;
    if (!song) return undefined;
    for (const q of p ? [p] : this.playables) {
      // prefer clips with the marker's node in their history, then any clip of the song
      const cs = clipsOf(q.timeline.root).filter((c) => c.song === song);
      const ranked = [...cs.filter((c) => c.chain.includes(m.of)), ...cs.filter((c) => !c.chain.includes(m.of))];
      for (const c of ranked) {
        const t = mixTimeOfSong(c, m.songTime);
        if (t !== undefined && t >= c.start - 1e-6 && t <= c.end + 1e-6) return { p: q, t };
      }
    }
    return undefined;
  }

  /** The clips sounding at mix time t in a playable. */
  activeAt(p: Playable, t: number): Clip[] {
    return clipsOf(p.timeline.root).filter((c) => t >= c.start && t < c.audioEnd);
  }

  /** A lane's name: the first variable in its history (outgoing.slice(…) is "outgoing"), else its song. */
  laneName(c: Clip): string {
    for (const id of c.chain) {
      const n = this.byId.get(id);
      if (n?.name && n.kind !== "file") return n.name;
    }
    return songName(c.song);
  }

  playable(kind: "export" | "preview", name: string): Playable | undefined {
    return this.playables.find((p) => p.kind === kind && p.name === name);
  }
}
