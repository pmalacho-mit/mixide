// The module hook end to end, against a cache made up in a temporary directory: song imports
// become Tracks, a song with no analysis is a "needs-analysis" diagnostic at the import, errors
// carry the mix file's position, and console output stays off stdout. No real songs, no audio.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { syntheticAnalysis } from "../../core/src/index.ts";
import { runInChild } from "../src/eval.ts";
import { checkRun, clipsOf, evalCli, ROOT } from "./run.ts";

const API = JSON.stringify(join(ROOT, "packages/core/src/api.ts"));
let dir = "";
let env: Record<string, string> = {};

function writeSong(rel: string, hash: string | undefined, index: Record<string, unknown>, cache: string, seconds = 32) {
  const abs = join(dir, rel);
  writeFileSync(abs, "not audio: the hook never reads the song's bytes");
  if (!hash) return;
  const st = statSync(abs);
  index[rel] = { hash, size: st.size, mtimeMs: Math.round(st.mtimeMs * 1000) / 1000 };
  mkdirSync(join(cache, "analysis", hash), { recursive: true });
  writeFileSync(join(cache, "analysis", hash, "analysis.json"), JSON.stringify({ version: 1, file: rel, ...syntheticAnalysis({ bpm: 120, seconds, key: "Am" }), hash }));
}

before(() => {
  dir = mkdtempSync(join(tmpdir(), "mixide-hook-"));
  const cache = join(dir, "cache");
  mkdirSync(join(dir, "songs"), { recursive: true });
  mkdirSync(join(cache, "analysis"), { recursive: true });
  const index: Record<string, unknown> = {};
  writeSong("songs/fake.mp3", "00000000000000aa", index, cache);
  writeSong("songs/other track.m4a", "00000000000000bb", index, cache, 20);
  writeSong("songs/new.mp3", undefined, index, cache);
  writeSong("songs/changed.wav", "00000000000000cc", index, cache);
  writeFileSync(join(dir, "songs/changed.wav"), "this file has changed since it was analysed");
  writeFileSync(join(cache, "analysis", "index.json"), JSON.stringify(index));
  writeFileSync(join(dir, "mixide.overrides.json"), JSON.stringify({ "songs/fake.mp3": { markers: { drop: { bar: 5 } } } }));
  env = { MIXIDE_ROOT: dir, MIXIDE_CACHE: cache };

  writeFileSync(
    join(dir, "mix.ts"),
    [
      `import { parallel, seconds } from ${API};`,
      `import fake from "./songs/fake.mp3";`,
      `import other from "./songs/other track.m4a";`,
      ``,
      `const intro = fake.slice(fake.bar(1), fake.marker("drop"));`,
      `console.log("hello from the mix", intro.info.seconds);`,
      `export const loud = intro.gain(3).preview("loud intro", seconds(1));`,
      `export default parallel(fake, other.startAt(intro.end));`,
      `export const count = 3;`,
    ].join("\n"),
  );
  writeFileSync(join(dir, "needs.ts"), `import { serial } from ${API};\nimport n from "./songs/new.mp3";\nexport default serial(n);\n`);
  writeFileSync(join(dir, "changed.ts"), `import c from "./songs/changed.wav";\nexport default c;\n`);
  writeFileSync(join(dir, "bad.ts"), `import fake from "./songs/fake.mp3";\nconst a = fake.slice(fake.bar(2));\nexport default a.gain(-6, a.bar(0));\n`);
  writeFileSync(join(dir, "oops.ts"), `import fake from "./songs/fake.mp3";\nconst x = fake as any;\nexport default x.gian(-6);\n`);
  writeFileSync(join(dir, "loop.ts"), `while (true) {}\nexport default 1;\n`);
});

after(() => rmSync(dir, { recursive: true, force: true }));

test("song imports become Tracks from the analysis cache; the run describes everything", () => {
  const r = evalCli(join(dir, "mix.ts"), [], env);
  assert.equal(r.code, 0, r.stderr);
  const run = r.result;
  assert.ok(run.ok);
  checkRun(run, "mix.ts");
  assert.equal(run.file, "mix.ts", "relative to MIXIDE_ROOT");
  assert.match(r.stderr, /hello from the mix 8/, "console output goes to stderr");
  assert.deepEqual(run.songs["songs/fake.mp3"], { hash: "00000000000000aa", seconds: 32, bpm: 120, key: "Am", camelot: "8A" });
  assert.ok(run.songs["songs/other track.m4a"]);
  const files = run.nodes.filter((n) => n.kind === "file");
  assert.deepEqual(files.map((n) => [n.path, n.loc.line, n.loc.col]), [
    ["songs/fake.mp3", 2, 1],
    ["songs/other track.m4a", 3, 1],
  ]);
  assert.deepEqual(run.exports.map((e) => [e.name, e.loc.line]), [
    ["default", 8],
    ["loud", 7],
  ]);
  const [a, b] = clipsOf(run.exports[0].timeline.root);
  assert.equal(a.song, "songs/fake.mp3");
  assert.ok(Math.abs(b.start - 8) < 1e-9, "other starts where the intro (bars 1-4 of fake, cue point drop at bar 5) ends");
  assert.equal(run.nodes.find((n) => n.name === "intro")?.kind, "slice");
  assert.deepEqual(run.previews.map((p) => [p.name, p.from, p.loc.line]), [["loud intro", 1, 7]]);
  const preview = run.nodes.find((n) => n.kind === "preview")!;
  assert.equal(preview.name, "loud intro");
  assert.equal(preview.variable, "loud");
});

test("a song with no cached analysis is a needs-analysis diagnostic at its import", () => {
  const r = evalCli(join(dir, "needs.ts"), [], env);
  assert.equal(r.code, 1);
  assert.equal(r.result.ok, false);
  assert.equal(r.result.error?.code, "needs-analysis");
  assert.deepEqual(r.result.error?.loc, { file: "needs.ts", line: 2, col: 1 });
  assert.match(r.result.error!.message, /songs\/new\.mp3 has not been analysed yet/);
  const changed = evalCli(join(dir, "changed.ts"), [], env);
  assert.equal(changed.result.error?.code, "needs-analysis");
  assert.match(changed.result.error!.message, /changed since it was analysed/);
  const nocache = evalCli(join(dir, "mix.ts"), [], { MIXIDE_ROOT: dir, MIXIDE_CACHE: join(dir, "nowhere") });
  assert.equal(nocache.result.error?.code, "needs-analysis");
});

test("errors in the mix file carry its position; nodes made before the error are kept", () => {
  const r = evalCli(join(dir, "bad.ts"), [], env);
  assert.equal(r.code, 1);
  assert.equal(r.result.error?.code, "bar-out-of-range");
  assert.deepEqual(r.result.error?.loc, { file: "bad.ts", line: 3, col: 29 });
  assert.match(r.result.error!.message, /^bad\.ts:3:29: bar\(0\)/);
  assert.deepEqual(r.result.nodes.map((n) => n.kind), ["file", "slice"]);
  const oops = evalCli(join(dir, "oops.ts"), [], env);
  assert.equal(oops.result.error?.code, "runtime-error");
  assert.deepEqual(oops.result.error?.loc, { file: "oops.ts", line: 3, col: 18 });
  assert.match(oops.result.error!.message, /x\.gian is not a function/);
});

test("runInChild stops a file that runs too long", async () => {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try {
    const r = await runInChild(join(dir, "loop.ts"), { timeoutMs: 1500 });
    assert.equal(r.ok, false);
    assert.equal(r.error?.code, "timeout");
  } finally {
    for (const k of Object.keys(env)) if (saved[k] === undefined) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
