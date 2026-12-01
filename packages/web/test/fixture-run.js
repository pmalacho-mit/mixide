// A hand-made RunResult (packages/core/src/resolved.ts) for the synthetic fixture songs, so the
// Mirror can be developed and tested before (and independently of) the core. Open
// /mirror.html?fixture=1 against an engine serving the fixture cache (packages/web/test/fixture.py).
//
// It describes this mix file (also returned as `source`):
const SOURCE = `import { parallel } from "../packages/core/src/api.ts";
import fixtureA from "../songs/fixture-a.wav";
import fixtureB from "../songs/fixture-b.wav";

// Rulers
const aOut = fixtureA.slice(fixtureA.bar(25), fixtureA.bar(41));
const bIn = fixtureB.slice(fixtureB.bar(1), fixtureB.bar(17));

const outgoing = fixtureA
  .tempo(124, fixtureA.bar(17))
  .tempo(125, aOut.start, "linear")
  .effects({ eq: "eq3" })
  .eq.low(-60, aOut.bar(9))
  .gain(0, aOut.bar(9))
  .gain(-60, aOut.end, "smooth");

const incoming = fixtureB
  .tempo(125, bIn.start)
  .effects({ eq: "eq3" })
  .eq.low(-60, bIn.start)
  .eq.low(0, bIn.bar(9))
  .gain(-12, bIn.start)
  .gain(0, bIn.bar(9), "smooth")
  .preview("swap", bIn.bar(5), bIn.bar(13));

export default parallel(
  outgoing.slice(fixtureA.bar(17), aOut.end),
  incoming.slice(bIn.start, fixtureB.bar(25)).startAt(aOut.start),
);
`;

export async function fixtureRun(api) {
  const songs = await api.songs();
  const A = songs.find((s) => s.path === "songs/fixture-a.wav"), B = songs.find((s) => s.path === "songs/fixture-b.wav");
  const [a, b] = await Promise.all([api.analysis(A.hash), api.analysis(B.hash)]);
  const file = "mixes/fixture-transition.ts";
  const loc = (line, col) => ({ file, line, col });
  let id = 0;
  const nodes = [];
  const node = (kind, line, col, fields, extra = {}) => {
    const n = { id: ++id, kind, loc: loc(line, col), stack: [loc(line, col)], songs: [], info: { seconds: 0 }, ...fields, ...extra };
    nodes.push(n);
    return n;
  };
  const barsA = a.grid.barStarts.map((i) => a.grid.beats[i]), barsB = b.grid.barStarts.map((i) => b.grid.beats[i]);
  const fA = node("file", 2, 8, { path: A.path }, { name: "fixtureA", songs: [A.path], info: { seconds: a.seconds, bars: barsA.length, bpm: 124, key: "Am" } });
  const fB = node("file", 3, 8, { path: B.path }, { name: "fixtureB", songs: [B.path], info: { seconds: b.seconds, bars: barsB.length, bpm: 126, key: "Em" } });
  node("slice", 6, 23, { of: fA.id }, { name: "aOut", songs: [A.path] });
  node("slice", 7, 22, { of: fB.id }, { name: "bIn", songs: [B.path] });
  const chainA = [fA.id];
  for (const [line, kind] of [[10, "keyframe"], [11, "keyframe"], [12, "effects"], [13, "keyframe"], [14, "keyframe"], [15, "keyframe"]]) chainA.unshift(node(kind, line, 4, { of: chainA[0] }, { songs: [A.path] }).id);
  nodes.find((n) => n.id === chainA[0]).name = "outgoing";
  const chainB = [fB.id];
  for (const [line, kind] of [[18, "keyframe"], [19, "effects"], [20, "keyframe"], [21, "keyframe"], [22, "keyframe"], [23, "keyframe"], [24, "preview"]]) chainB.unshift(node(kind, line, 4, { of: chainB[0] }, { songs: [B.path] }).id);
  nodes.find((n) => n.id === chainB[0]).name = "incoming";
  const sliceA = node("slice", 27, 12, { of: chainA[0] }, { songs: [A.path] });
  const sliceB = node("slice", 28, 12, { of: chainB[0] }, { songs: [B.path] });
  const startB = node("startAt", 28, 66, { of: sliceB.id }, { songs: [B.path] });
  const par = node("parallel", 26, 16, { layers: [sliceA.id, startB.id] }, { songs: [A.path, B.path] });

  // timing: A from its bar 17 at 124 BPM, ramping to 125 by bar 25; overlap of 16 bars at 125
  const T = 125, spbeat = 60 / T;
  const mapA = [], beatsA = [], barLinesA = [];
  let m = 0;
  const i17 = a.grid.barStarts[16], i41 = a.grid.barStarts[40];
  for (let i = i17; i <= i41; i++) {
    const k = i - i17;
    mapA.push([+m.toFixed(4), a.grid.beats[i]]);
    beatsA.push(+m.toFixed(4));
    const barIdx = a.grid.barStarts.indexOf(i);
    if (barIdx >= 0) barLinesA.push({ t: +m.toFixed(4), bar: barIdx + 1 });
    const bpm = k < 32 ? 124 + k / 32 : T;
    m += 60 / bpm;
  }
  const overlapStart = barLinesA.find((x) => x.bar === 25).t, aEnd = barLinesA.at(-1).t;
  const mapB = [], beatsB = [], barLinesB = [];
  const j1 = b.grid.barStarts[0], j25 = b.grid.barStarts[24];
  for (let j = j1; j <= j25; j++) {
    const mt = overlapStart + (j - j1) * spbeat;
    mapB.push([+mt.toFixed(4), b.grid.beats[j]]);
    beatsB.push(+mt.toFixed(4));
    const barIdx = b.grid.barStarts.indexOf(j);
    if (barIdx >= 0) barLinesB.push({ t: +mt.toFixed(4), bar: barIdx + 1 });
  }
  const tA = (bar) => barLinesA.find((x) => x.bar === bar).t, tB = (bar) => barLinesB.find((x) => x.bar === bar).t;
  const curve = (neutral, pts) => ({ neutral, points: pts.map(([t, value, shape, nodeId]) => ({ t, value, shape, per: "beat", nodeId })) });
  const clipA = {
    kind: "clip", id: "default/0", laneNodeId: chainA[0], chain: [sliceA.id, ...chainA], song: A.path,
    start: 0, end: aEnd, audioEnd: aEnd, map: mapA, beats: beatsA, bars: barLinesA,
    tempo: beatsA.map((t, k) => ({ t, bpm: k < 32 ? 124 + k / 32 : T })),
    controls: {
      gain: curve(0, [[tA(33), 0, "jump", chainA[1]], [aEnd, -60, "smooth", chainA[0]]]),
      pitch: curve(0, []),
      effects: [{ name: "eq", kind: "eq3", nodeId: chainA[3], controls: { low: curve(0, [[tA(33), -60, "jump", chainA[2]]]), mid: curve(0, []), high: curve(0, []) } }],
    },
  };
  const clipB = {
    kind: "clip", id: "default/1", laneNodeId: chainB[0], chain: [startB.id, sliceB.id, ...chainB], song: B.path,
    start: overlapStart, end: beatsB.at(-1), audioEnd: beatsB.at(-1), map: mapB, beats: beatsB, bars: barLinesB,
    pickupUntil: undefined,
    tempo: beatsB.map((t) => ({ t, bpm: T })),
    controls: {
      gain: curve(0, [[overlapStart, -12, "jump", chainB[3]], [tB(9), 0, "smooth", chainB[2]]]),
      pitch: curve(0, []),
      effects: [{ name: "eq", kind: "eq3", nodeId: chainB[5], controls: { low: curve(0, [[overlapStart, -60, "jump", chainB[4]], [tB(9), 0, "jump", chainB[3]]]), mid: curve(0, []), high: curve(0, []) } }],
    },
  };
  const neutral = { gain: curve(0, []), pitch: curve(0, []), effects: [] };
  const timeline = { seconds: clipB.end, root: { kind: "bus", nodeId: par.id, arrangement: "parallel", start: 0, end: clipB.end, items: [clipA, clipB], controls: neutral } };
  return {
    version: 1, file, ranAt: new Date().toISOString(), ok: true, diagnostics: [{ severity: "info", message: "A fixture run made by packages/web/test/fixture-run.js, not by the core.", loc: loc(1, 1) }],
    nodes, exports: [{ name: "default", nodeId: par.id, loc: loc(26, 1), timeline }],
    previews: [{ name: "swap", nodeId: chainB[0], loc: loc(24, 4), timeline, from: tB(5), to: tB(13) }],
    songs: { [A.path]: { hash: A.hash, seconds: a.seconds, bpm: 124, key: "Am", camelot: "8A" }, [B.path]: { hash: B.hash, seconds: b.seconds, bpm: 126, key: "Em", camelot: "9A" } },
    source: SOURCE,
  };
}
