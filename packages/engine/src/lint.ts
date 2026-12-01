/**
 * Warnings about a run that type-checking cannot give (spec section 10, "Diagnostics"):
 *
 *  - stretch: a clip plays its song more than 8 % faster or slower than recorded;
 *  - off-bar slice: a slice bound made with beat(n) off the bar grid, or with seconds();
 *  - tempo-mismatch: two layers of a parallel() play together, both audible, at tempos that are
 *    not the same (nor half or double);
 *  - beats-apart: the same, at one tempo, but with their beats more than 30 ms apart.
 *
 * Each warning sits on the call to change: the tempo keyframe, the slice, the startAt() of the
 * later layer (else the parallel()). Pure: a RunResult in, diagnostics out.
 */
import type { Bus, Clip, Curve, Diagnostic, Item, MarkerJSON, NodeJSON, RunResult, Timeline } from "../../core/src/resolved.ts";

export const STRETCH_LIMIT = 0.08;
/** Below this gain (dB) a layer is treated as inaudible for the tempo and phase checks. */
export const AUDIBLE_DB = -24;
/** Tempos within this ratio count as the same. */
export const TEMPO_TOLERANCE = 0.006;
/** Beats further apart than this (seconds) are reported. */
export const PHASE_LIMIT = 0.03;

const fmt = (t: number): string => {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r < 10 ? "0" : ""}${r.toFixed(1)}`;
};
const round = (x: number, d = 1): number => Math.round(x * 10 ** d) / 10 ** d;

/** A curve's value at mix time t (linear between points: good enough to tell audible from not). */
export function curveAt(c: Curve, t: number, start: number): number {
  let t0 = start;
  let v0 = c.neutral;
  for (const p of c.points) {
    if (t < p.t) {
      if (p.shape === "jump" || p.t - t0 <= 1e-9) return v0;
      return v0 + ((p.value - v0) * (t - t0)) / (p.t - t0);
    }
    t0 = p.t;
    v0 = p.value;
  }
  return v0;
}

function clipsOf(it: Item, out: Clip[] = []): Clip[] {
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

/** The tempo a clip plays at, at mix time t (its nearest sample). */
function tempoAt(c: Clip, t: number): number | undefined {
  let best: number | undefined;
  let bd = Infinity;
  for (const s of c.tempo) {
    const d = Math.abs(s.t - t);
    if (d < bd) {
      bd = d;
      best = s.bpm;
    }
  }
  return best;
}

export function lint(run: Pick<RunResult, "nodes" | "exports" | "previews" | "songs">): Diagnostic[] {
  const byId = new Map<number, NodeJSON>(run.nodes.map((n) => [n.id, n]));
  // One warning per kind per call: the worst (highest score) wins.
  const out = new Map<string, { d: Diagnostic; score: number }>();
  const add = (d: Diagnostic, score = 0) => {
    const key = d.code === "off-bar-slice" ? `${d.code}|${d.nodeId}|${d.message}` : `${d.code}|${d.nodeId}`;
    const cur = out.get(key);
    if (!cur || score > cur.score) out.set(key, { d, score });
  };
  const at = (id: number | undefined) => (id === undefined ? undefined : byId.get(id));
  const songName = (path: string) => path.split("/").pop()!.replace(/\.[^.]+$/, "");
  const laneName = (c: Clip) => at(c.laneNodeId)?.name ?? songName(c.song);

  // ── slices off the bar grid ────────────────────────────────────────────────
  for (const n of run.nodes) {
    if (n.kind !== "slice") continue;
    for (const field of ["from", "to"] as const) {
      const p = n[field] as MarkerJSON | { unit: string; value: number } | undefined;
      if (!p || typeof p !== "object") continue;
      if ("unit" in p && p.unit === "seconds") {
        add({ severity: "info", code: "off-bar-slice", nodeId: n.id, loc: n.loc, message: `slice ${field === "from" ? "starts" : "ends"} at seconds(${p.value}), which need not be on a bar line; use bar(n) to cut on one` });
        continue;
      }
      if (!("of" in p) || typeof p.label !== "string") continue;
      const m = /^beat (\d+)$/.exec(p.label);
      if (!m) continue;
      const of = at(p.of);
      const bpb = of?.info.beats && of.info.bars ? Math.max(1, Math.round(of.info.beats / of.info.bars)) : 4;
      const k = Number(m[1]) - 1;
      if (k % bpb !== 0)
        add({ severity: "info", code: "off-bar-slice", nodeId: n.id, loc: n.loc, message: `slice ${field === "from" ? "starts" : "ends"} on beat ${k + 1}, beat ${(k % bpb) + 1} of its bar, not on a bar line` });
    }
  }

  const timelines: Timeline[] = [...run.exports.map((e) => e.timeline), ...run.previews.map((p) => p.timeline)];

  // ── stretch beyond 8 % ─────────────────────────────────────────────────────
  for (const tl of timelines) {
    for (const c of clipsOf(tl.root)) {
      const m = c.map;
      if (m.length < 2) continue;
      let worst = 0;
      let worstMix = c.start;
      let worstSong = m[0][1];
      // speed over about a bar (4 map steps), so one late beat in a drifting song does not count
      for (let i = 0; i + 1 < m.length; i++) {
        const j = Math.min(m.length - 1, i + 4);
        const dm = m[j][0] - m[i][0];
        if (dm <= 1e-6) continue;
        const speed = (m[j][1] - m[i][1]) / dm;
        if (Math.abs(speed - 1) > Math.abs(worst)) {
          worst = speed - 1;
          worstMix = m[i][0];
          worstSong = m[i][1];
        }
        if (j === m.length - 1) break;
      }
      if (Math.abs(worst) <= STRETCH_LIMIT) continue;
      // the tempo keyframe in force there: the last one (in song time) at or before the worst point
      const tempos = c.chain.map(at).filter((n): n is NodeJSON => !!n && n.kind === "keyframe" && n.control === "tempo");
      let blame: NodeJSON | undefined;
      let bestT = -Infinity;
      for (const k of tempos) {
        const st = (k.at as MarkerJSON | undefined)?.songTime;
        if (st !== undefined && st <= worstSong + 1e-3 && st > bestT) {
          bestT = st;
          blame = k;
        }
      }
      blame ??= tempos[tempos.length - 1] ?? at(c.laneNodeId);
      const played = tempoAt(c, worstMix);
      const own = played !== undefined ? played / (1 + worst) : undefined;
      const songBpm = run.songs[c.song]?.bpm;
      // Far from the song's own tempo: the detected beats there are probably wrong (double or half time, a gap).
      const gridSuspect = own !== undefined && songBpm !== undefined && Math.abs(own / songBpm - 1) > 0.25;
      add(
        {
          severity: "warning",
          code: "stretch",
          nodeId: blame?.id,
          loc: blame?.loc,
          message:
            `${songName(c.song)} plays ${round(Math.abs(worst) * 100)} % ${worst > 0 ? "faster" : "slower"} than recorded at ${fmt(worstMix)} in the mix (${fmt(worstSong)} in the song)` +
            (own !== undefined && played !== undefined ? `: its beats there run at ${round(own)} BPM, played at ${round(played)}` : "") +
            (gridSuspect
              ? `. The song's tempo is ${round(songBpm!)} BPM, so its beat grid is probably wrong there (double or half time, or a gap in the beats); every detected beat is held to the tempo you set`
              : `: beyond 8 %, the stretch may be audible`),
        },
        Math.abs(worst),
      );
    }
  }

  // ── layers together: tempo and beats ──────────────────────────────────────
  for (const tl of timelines) {
    for (const bus of bussesOf(tl.root)) {
      if (bus.arrangement !== "parallel") continue;
      const layers = bus.items.map((it) => clipsOf(it));
      for (let i = 0; i < layers.length; i++)
        for (let j = i + 1; j < layers.length; j++)
          for (const a of layers[i])
            for (const b of layers[j]) checkPair(a, b, bus);
    }
  }

  function checkPair(a: Clip, b: Clip, bus: Bus) {
    const lo = Math.max(a.start, b.start);
    const hi = Math.min(a.audioEnd, b.audioEnd);
    if (hi - lo < 0.5) return;
    const audible = (t: number) => curveAt(a.controls.gain, t, a.start) > AUDIBLE_DB && curveAt(b.controls.gain, t, b.start) > AUDIBLE_DB;
    // the later layer's placement is the call to change; else the mix
    const later = b.start >= a.start ? b : a;
    const earlier = later === b ? a : b;
    const place = later.chain.map(at).find((n) => n?.kind === "startAt") ?? at(bus.nodeId);
    const beatsA = earlier.beats.filter((t) => t >= lo && t <= hi && audible(t));
    if (beatsA.length < 2) return;

    // tempo: runs of beats where the two tempos differ (allowing half and double time)
    let runStart: number | undefined;
    let runEnd = 0;
    let worstPair: [number, number] = [0, 0];
    const runs: { from: number; to: number; ta: number; tb: number }[] = [];
    for (const t of beatsA) {
      const ta = tempoAt(earlier, t);
      const tb = tempoAt(later, t);
      if (ta === undefined || tb === undefined) continue;
      const r = ta / tb;
      const near = [0.5, 1, 2].reduce((x, y) => (Math.abs(r / y - 1) < Math.abs(r / x - 1) ? y : x));
      const off = Math.abs(r / near - 1) > TEMPO_TOLERANCE;
      if (off) {
        if (runStart === undefined) runStart = t;
        runEnd = t;
        if (Math.abs(ta - tb) > Math.abs(worstPair[0] - worstPair[1])) worstPair = [ta, tb];
      } else if (runStart !== undefined) {
        runs.push({ from: runStart, to: runEnd, ta: worstPair[0], tb: worstPair[1] });
        runStart = undefined;
        worstPair = [0, 0];
      }
    }
    if (runStart !== undefined) runs.push({ from: runStart, to: runEnd, ta: worstPair[0], tb: worstPair[1] });
    for (const r of runs) {
      if (r.to - r.from < 1) continue;
      add({
        severity: "warning",
        code: "tempo-mismatch",
        nodeId: place?.id,
        loc: place?.loc,
        message: `"${laneName(earlier)}" and "${laneName(later)}" play together at ${round(r.ta)} and ${round(r.tb)} BPM from ${fmt(r.from)} to ${fmt(r.to)} (both audible): their beats drift apart`,
      }, r.to - r.from);
    }
    if (runs.some((r) => r.to - r.from >= 1)) return;

    // phase: at one tempo, how far apart are the beats?
    const offsets: number[] = [];
    let period = Infinity;
    for (const t of beatsA) {
      let best = Infinity;
      for (const u of later.beats) if (Math.abs(u - t) < Math.abs(best)) best = u - t;
      if (Number.isFinite(best)) offsets.push(best);
    }
    for (let k = 1; k < beatsA.length; k++) period = Math.min(period, beatsA[k] - beatsA[k - 1]);
    if (offsets.length < 4) return;
    offsets.sort((x, y) => x - y);
    const med = offsets[Math.floor(offsets.length / 2)];
    if (Math.abs(med) <= PHASE_LIMIT) return;
    add({
      severity: "warning",
      code: "beats-apart",
      nodeId: place?.id,
      loc: place?.loc,
      message: `"${laneName(later)}"'s beats fall ${Math.round(Math.abs(med) * 1000)} ms ${med > 0 ? "after" : "before"} "${laneName(earlier)}"'s from ${fmt(beatsA[0])} to ${fmt(beatsA[beatsA.length - 1])} (both audible${Number.isFinite(period) ? `; a beat is ${Math.round(period * 1000)} ms` : ""}): line up a bar line of each, e.g. slice at bar(1) before startAt()`,
    }, Math.abs(med));
  }

  return [...out.values()].map((x) => x.d);
}
