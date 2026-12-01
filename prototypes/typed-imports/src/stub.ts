// A throwaway stand-in for the library, in the FIRST draft of the API.
// It exists to demonstrate two mechanisms only. The real API is packages/core/src/api.ts.
// Minimal core: every builder call records where in user code it was made.
export type Loc = { file: string; line: number; col: number };
export type Meta = { bpm: number; key: string; camelot: string; seconds: number; bars: number };
export type Node = { kind: string; loc: Loc; [k: string]: unknown };

function here(): Loc {
  const lines = new Error().stack!.split("\n").slice(1);
  for (const l of lines) {
    if (l.includes("/src/stub.")) continue;           // skip library frames
    const m = l.match(/\(?((?:file:\/\/)?\/[^():]+):(\d+):(\d+)\)?$/);
    if (m) return { file: m[1].replace("file://", ""), line: +m[2], col: +m[3] };
  }
  return { file: "?", line: 0, col: 0 };
}

export interface Track<M extends Meta = Meta> {
  meta: M;
  bar(n: number): number;                      // mix-independent: seconds in the song's own frame
  from(startBar: number): Clip<M>;
}
export interface Clip<M extends Meta = Meta> {
  node: Node;
  until(endBar: number): Clip<M>;
  gain(curve: Curve): Clip<M>;
  pitch(curve: Curve | number): Clip<M>;
  matchKey<K extends Meta>(other: Track<K>): Clip<M>;
}
export type Curve = { node: Node };
export const ramp = (from: number, to: number, bars: number): Curve =>
  ({ node: { kind: "ramp", from, to, bars, loc: here() } });

export function track<M extends Meta>(file: string, meta: M): Track<M> {
  const clip = (n: Node): Clip<M> => ({
    node: n,
    until: (endBar) => clip({ ...n, endBar, loc: n.loc }),
    gain: (c) => clip({ ...n, ops: [...(n.ops as Node[]), { kind: "gain", curve: c.node, loc: here() }] }),
    pitch: (c) => clip({ ...n, ops: [...(n.ops as Node[]), { kind: "pitch", curve: typeof c === "number" ? c : c.node, loc: here() }] }),
    matchKey: (o) => clip({ ...n, ops: [...(n.ops as Node[]), { kind: "matchKey", to: o.meta.key, loc: here() }] }),
  });
  return {
    meta,
    bar: (n) => ((n - 1) * 4 * 60) / meta.bpm,
    from: (startBar) => clip({ kind: "clip", file, startBar, ops: [], loc: here() }),
  };
}
export const mix = (...clips: Clip[]) => ({ kind: "mix", clips: clips.map((c) => c.node) });
