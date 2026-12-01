// Every call that makes a new source records the whole chain of user-code callers.
export type Loc = { file: string; line: number; col: number; fn?: string };
export type Node = { id: number; kind: string; of?: Node; parts?: Node[]; args?: unknown; stack: Loc[] };

Error.stackTraceLimit = 50;
export const created: Node[] = [];          // everything made while the file runs, used or not
let nextId = 1;

function callers(): Loc[] {
  const out: Loc[] = [];
  for (const l of new Error().stack!.split("\n").slice(1)) {
    if (l.includes("/lib.ts") || l.includes("node:")) continue;
    const m = l.match(/at (?:(.+?) \()?(?:file:\/\/)?(\/[^():]+):(\d+):(\d+)\)?$/);
    if (m) out.push({ fn: m[1], file: m[2].split("/").pop()!, line: +m[3], col: +m[4] });
  }
  return out;
}
function make(kind: string, rest: Partial<Node>): Src {
  const node: Node = { id: nextId++, kind, stack: callers(), ...rest };
  created.push(node);
  return src(node);
}
export interface Src { node: Node; gain(db: number, at?: string): Src; tempo(bpm: number): Src; slice(a: string, b?: string): Src }
const src = (node: Node): Src => ({
  node,
  gain: (db, at) => make("gain", { of: node, args: { db, at } }),
  tempo: (bpm) => make("tempo", { of: node, args: { bpm } }),
  slice: (a, b) => make("slice", { of: node, args: { a, b } }),
});
export const track = (name: string) => make("file", { args: name });
export const parallel = (...layers: Src[]) => make("parallel", { parts: layers.map((l) => l.node) });
