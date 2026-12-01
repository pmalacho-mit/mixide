/**
 * The run as plain JSON (resolved.ts): nodes with references replaced by ids, previews with their
 * timelines, and the songs used.
 */
import type { Info, Marker, SourceNode } from "./api.ts";
import type { Diagnostic, MarkerJSON, NodeJSON, PreviewJSON, SongRef } from "./resolved.ts";
import { MixError } from "./errors.ts";
import { type NodeRecord, session } from "./session.ts";
import { resolve } from "./timeline.ts";
import { I, type Impl, isImpl, isMarker, isSource, songDataOf, songsOf, uTotal } from "./values.ts";

/**
 * Where a marker falls in its song file, in seconds, when its value plays one song's audio there
 * (not in silence added by extend, and never for a Mix). For hints and hovers: `bar(73)` -> 153.4.
 */
function songTimeOf(m: Marker): number | undefined {
  const v = m.of as unknown as Impl;
  if (!isSource(v)) return undefined;
  const s = v[I].s;
  const u = m.at === "start" ? s.uStart : m.at === "end" ? uTotal(v) : m.at.beat;
  const eps = 1e-9;
  const segs = s.segs.filter((g) => g.song && g.map && u >= g.u0 - eps && u <= g.u1 + eps);
  // On a boundary between two stretches, the one that starts there (the end marker: the last one).
  const seg = segs.find((g) => u < g.u1 - eps) ?? segs[segs.length - 1];
  if (!seg?.map) return undefined;
  const t = seg.map.at(u);
  return Number.isFinite(t) ? Math.round(t * 1e6) / 1e6 : undefined;
}

export function markerJSON(m: Marker): MarkerJSON {
  const of = (m.of as unknown as Impl).node.id;
  const out: { of: number; at: Marker["at"]; label?: string; songTime?: number } = { of, at: m.at };
  if (m.label !== undefined) out.label = m.label;
  let songTime: number | undefined;
  try {
    songTime = songTimeOf(m);
  } catch {
    songTime = undefined;
  }
  if (songTime !== undefined) out.songTime = songTime;
  return out;
}

/** Any field of a node, as JSON: values and nodes become ids, markers MarkerJSON. */
export function toJSONValue(v: unknown): unknown {
  if (v === null || v === undefined) return v;
  if (typeof v === "function") return undefined;
  if (typeof v !== "object") return v;
  if (isImpl(v)) return v.node.id;
  if (session.nodeObjects.has(v)) return (v as SourceNode).id;
  if (Array.isArray(v)) return v.map(toJSONValue);
  if (isMarker(v)) return markerJSON(v);
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    const j = toJSONValue(x);
    if (j !== undefined) out[k] = j;
  }
  return out;
}

export function infoJSON(i: Info): NodeJSON["info"] {
  const out: { seconds: number; bars?: number; beats?: number; bpm?: number; key?: Info["key"] } = { seconds: Math.round(i.seconds * 1e6) / 1e6 };
  if (i.bars !== undefined) out.bars = i.bars;
  if (i.beats !== undefined) out.beats = i.beats;
  if (i.bpm !== undefined) out.bpm = i.bpm;
  if (i.key !== undefined) out.key = i.key;
  return out;
}

const FIXED = new Set(["id", "kind", "loc", "stack"]);

/**
 * One node. `name` is the variable it was assigned to. For a preview node, whose own field is also
 * called `name` (the preview's name, api.ts), the variable goes in `variable` instead.
 */
export function nodeJSON(rec: NodeRecord, variable?: string): NodeJSON {
  const n = rec.node as unknown as Record<string, unknown>;
  const v = rec.value as Impl;
  const out: Record<string, unknown> = { id: n.id, kind: n.kind, loc: n.loc, stack: n.stack };
  if (variable !== undefined) out[n.kind === "preview" ? "variable" : "name"] = variable;
  out.songs = songsOf(v);
  out.info = infoJSON(v.info);
  for (const [k, x] of Object.entries(n)) {
    if (FIXED.has(k)) continue;
    const j = toJSONValue(x);
    if (j !== undefined) out[k] = j;
  }
  return out as unknown as NodeJSON;
}

export function diagnosticOf(e: unknown, fallback?: { loc?: SourceNode["loc"]; nodeId?: number }): Diagnostic {
  if (e instanceof MixError) {
    const loc = e.loc ?? fallback?.loc;
    const nodeId = e.nodeId ?? fallback?.nodeId;
    return { severity: "error", message: e.message, ...(loc ? { loc } : {}), ...(nodeId !== undefined ? { nodeId } : {}), code: e.code };
  }
  const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  return { severity: "error", message: msg, ...(fallback?.loc ? { loc: fallback.loc } : {}), ...(fallback?.nodeId !== undefined ? { nodeId: fallback.nodeId } : {}), code: "internal" };
}

export interface RunParts {
  readonly nodes: NodeJSON[];
  readonly previews: PreviewJSON[];
  readonly songs: Record<string, SongRef>;
  readonly diagnostics: Diagnostic[];
}

/** Everything about the current run except its exports (which need the file's module). */
export function collectRun(names: ReadonlyMap<number, string> = new Map()): RunParts {
  const diagnostics: Diagnostic[] = [...session.diagnostics];
  const nodes: NodeJSON[] = [];
  for (const rec of session.nodes) {
    try {
      nodes.push(nodeJSON(rec, names.get(rec.node.id)));
    } catch (e) {
      diagnostics.push(diagnosticOf(e, { loc: rec.node.loc, nodeId: rec.node.id }));
      nodes.push({ id: rec.node.id, kind: rec.node.kind, loc: rec.node.loc, stack: rec.node.stack, songs: [], info: { seconds: 0 } });
    }
  }
  const previews: PreviewJSON[] = [];
  for (const p of session.previews) {
    try {
      previews.push({ name: p.name, nodeId: p.nodeId, loc: p.loc, timeline: resolve(p.value as Impl), ...(p.from !== undefined ? { from: p.from } : {}), ...(p.to !== undefined ? { to: p.to } : {}) });
    } catch (e) {
      diagnostics.push(diagnosticOf(e, { loc: p.loc, nodeId: p.nodeId }));
    }
  }
  const songs: Record<string, SongRef> = {};
  for (const rec of session.nodes) {
    if (rec.node.kind !== "file" || !isSource(rec.value)) continue;
    for (const [path, d] of songDataOf(rec.value)) songs[path] = { hash: d.hash, seconds: d.seconds, bpm: d.bpm, key: d.key, camelot: d.camelot };
  }
  return { nodes, previews, songs, diagnostics };
}
