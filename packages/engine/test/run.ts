// Running `mixide eval` as the engine does, in a child process, and checking a RunResult against
// the rules of resolved.ts that hold for every timeline.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Bus, Clip, Curve, Item, RunResult, Timeline } from "../../core/src/resolved.ts";

export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

export function evalCli(file: string, args: string[] = [], env: Record<string, string> = {}): { code: number | null; stderr: string; result: RunResult; ms: number } {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, [CLI, "eval", ...args, file], { cwd: ROOT, encoding: "utf8", env: { ...process.env, ...env } });
  const ms = performance.now() - t0;
  let result: RunResult;
  try {
    result = JSON.parse(r.stdout) as RunResult;
  } catch {
    assert.fail(`eval printed no JSON (exit ${r.status}):\n${r.stdout.slice(0, 500)}\n${r.stderr.slice(-2000)}`);
  }
  return { code: r.status, stderr: r.stderr, result, ms };
}

export function clipsOf(it: Item): Clip[] {
  return it.kind === "clip" ? [it] : it.items.flatMap(clipsOf);
}
export function busesOf(it: Item): Bus[] {
  return it.kind === "clip" ? [] : [it, ...it.items.flatMap(busesOf)];
}

const EPS = 1e-6;

function checkCurve(c: Curve, lo: number, hi: number, what: string): void {
  for (const p of c.points) assert.ok(p.t >= lo - EPS && p.t <= hi + EPS, `${what}: point at ${p.t} outside [${lo}, ${hi}]`);
}

/** What every timeline must satisfy (resolved.ts). */
export function checkTimeline(tl: Timeline, run: RunResult, what: string): void {
  const ids = new Set(run.nodes.map((n) => n.id));
  const kinds = new Map(run.nodes.map((n) => [n.id, n.kind]));
  assert.ok(tl.seconds > 0, `${what}: empty timeline`);
  const clipIds = new Set<string>();
  const walk = (it: Item, lo: number, hi: number) => {
    assert.ok(it.start >= lo - EPS && it.end <= hi + EPS && it.start < it.end, `${what}: item [${it.start}, ${it.end}] outside [${lo}, ${hi}]`);
    for (const c of [it.controls.gain, it.controls.pitch, ...it.controls.effects.flatMap((e) => Object.values(e.controls))]) checkCurve(c, it.start, it.end, `${what} ${it.kind}`);
    if (it.kind === "bus") {
      assert.ok(ids.has(it.nodeId), `${what}: bus node ${it.nodeId} unknown`);
      assert.equal(it.controls.pitch.points.length, 0, `${what}: a bus has no pitch`);
      for (const x of it.items) walk(x, it.start, it.end);
      return;
    }
    assert.ok(!clipIds.has(it.id), `${what}: clip id ${it.id} twice`);
    clipIds.add(it.id);
    assert.ok(it.audioEnd >= it.start - EPS && it.audioEnd <= it.end + EPS, `${what}: audioEnd outside the clip`);
    assert.ok(it.map.length >= 2, `${what}: clip ${it.id} map has ${it.map.length} points`);
    for (let i = 1; i < it.map.length; i++) assert.ok(it.map[i][0] > it.map[i - 1][0] && it.map[i][1] > it.map[i - 1][1], `${what}: clip ${it.id} map not increasing at ${i}`);
    assert.ok(Math.abs(it.map[0][0] - it.start) < EPS && Math.abs(it.map.at(-1)![0] - it.audioEnd) < EPS, `${what}: clip ${it.id} map does not span its audio`);
    assert.ok(it.song.startsWith("sampler:") || it.song in run.songs, `${what}: song ${it.song} not in songs`);
    assert.equal(it.chain[0], it.laneNodeId);
    assert.ok(it.chain.every((id) => ids.has(id)), `${what}: chain has unknown nodes`);
    assert.ok(["file", "sampler"].includes(kinds.get(it.chain.at(-1)!)!), `${what}: chain does not end at a file node`);
    for (let i = 1; i < it.beats.length; i++) assert.ok(it.beats[i] > it.beats[i - 1]);
    for (const b of it.beats) assert.ok(b >= it.start - EPS && b <= it.end + EPS, `${what}: beat ${b} outside the clip`);
    assert.equal(it.tempo.length, it.beats.length);
  };
  walk(tl.root, 0, tl.seconds);
}

export function checkRun(run: RunResult, what: string): void {
  assert.equal(run.version, 1);
  assert.deepEqual(run.nodes.map((n) => n.id), run.nodes.map((_, i) => i + 1), `${what}: node ids in creation order`);
  for (const n of run.nodes) assert.ok(n.loc && n.loc.line > 0 && n.stack.length > 0, `${what}: node ${n.id} has no position`);
  for (const e of run.exports) checkTimeline(e.timeline, run, `${what} export ${e.name}`);
  for (const p of run.previews) checkTimeline(p.timeline, run, `${what} preview ${p.name}`);
}
