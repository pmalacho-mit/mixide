// The engine as the extension and the visualizer see it: health, the lock file, and the routing
// of messages between an editor client and page clients. A real server process, a temporary cache.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ROOT } from "./run.ts";

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}`;
let cache = "";
let server: ChildProcess;
let log = "";

before(async () => {
  cache = mkdtempSync(join(tmpdir(), "mixide-engine-test-"));
  server = spawn(process.execPath, [join(ROOT, "packages/engine/src/server.ts")], {
    cwd: ROOT,
    env: { ...process.env, MIXIDE_CACHE: cache, MIXIDE_ENGINE_PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout!.on("data", (d) => (log += d));
  server.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`the engine did not answer on ${PORT}:\n${log}`);
});

after(() => {
  server?.kill("SIGTERM");
  rmSync(cache, { recursive: true, force: true });
});

/** A WebSocket client that collects messages and can wait for one. */
async function connect(hello: object) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  const got: any[] = [];
  const waiters: { pred: (m: any) => boolean; done: (m: any) => void }[] = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    got.push(m);
    for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.done(m); }
  };
  await new Promise<void>((ok, bad) => { ws.onopen = () => ok(); ws.onerror = () => bad(new Error("ws error")); });
  ws.send(JSON.stringify(hello));
  return {
    ws,
    got,
    send: (m: object) => ws.send(JSON.stringify(m)),
    next: (pred: (m: any) => boolean, ms = 5000) =>
      new Promise<any>((done, fail) => {
        const hit = got.find(pred);
        if (hit) return done(hit);
        const t = setTimeout(() => fail(new Error(`no matching message in ${ms} ms; got ${JSON.stringify(got.map((g) => g.type))}`)), ms);
        waiters.push({ pred, done: (m) => { clearTimeout(t); done(m); } });
      }),
  };
}

test("health names the engine, its repository and cache; the lock file says where it is", async () => {
  const h = await (await fetch(`${BASE}/api/health`)).json();
  assert.equal(h.engine, "mixide");
  assert.equal(h.root, ROOT.replace(/\/$/, ""));
  assert.equal(h.cache, cache);
  assert.equal(h.port, PORT);
  const locks = readdirSync(cache).filter((f) => /^engine-[0-9a-f]{12}\.json$/.test(f));
  assert.equal(locks.length, 1, `lock files: ${readdirSync(cache).join(", ")}`);
  const lock = JSON.parse(readFileSync(join(cache, locks[0]), "utf8"));
  assert.equal(lock.port, PORT);
  assert.equal(lock.pid, h.pid);
});

test("an editor watching files gets a run for each; select reaches pages; reveal reaches the editor", async () => {
  const editor = await connect({ type: "hello", role: "editor" });
  const page = await connect({ type: "hello", role: "page" });
  editor.send({ type: "watch", files: ["examples/01-house-set.ts"] });
  const run = await editor.next((m) => m.type === "run", 20000);
  assert.equal(run.file, "examples/01-house-set.ts");
  assert.equal(run.result.ok, true, JSON.stringify(run.result.error));
  assert.ok(run.result.exports.length >= 1);

  editor.send({ type: "select", file: "examples/01-house-set.ts", line: 12, col: 3 });
  const sel = await page.next((m) => m.type === "select");
  assert.deepEqual([sel.file, sel.line, sel.col], ["examples/01-house-set.ts", 12, 3]);

  page.send({ type: "reveal", file: "examples/01-house-set.ts", line: 40, col: 7 });
  const rev = await editor.next((m) => m.type === "reveal");
  assert.deepEqual([rev.file, rev.line, rev.col], ["examples/01-house-set.ts", 40, 7]);
  const answer = await page.next((m) => m.type === "reveal-result");
  assert.equal(answer.via, "editor");

  // the HTTP route goes the same way
  const viaHttp = await (await fetch(`${BASE}/api/reveal`, { method: "POST", body: JSON.stringify({ file: "examples/02-key-clash.ts", line: 3, col: 1 }) })).json();
  assert.equal(viaHttp.via, "editor");
  await editor.next((m) => m.type === "reveal" && m.file === "examples/02-key-clash.ts");
  editor.ws.close();
  page.ws.close();
});

test("play goes to the page with sound enabled, used last; with none, the editor is told why", async () => {
  const editor = await connect({ type: "hello", role: "editor" });
  const quiet = await connect({ type: "hello", role: "page" });
  editor.send({ type: "play", id: 1, file: "examples/01-house-set.ts", export: "default", from: 3 });
  const refused = await editor.next((m) => m.type === "play-result" && m.id === 1);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /sound enabled/);

  const a = await connect({ type: "hello", role: "page" });
  const b = await connect({ type: "hello", role: "page" });
  a.send({ type: "audio", enabled: true });
  await new Promise((r) => setTimeout(r, 20));
  b.send({ type: "audio", enabled: true });
  await new Promise((r) => setTimeout(r, 50));
  editor.send({ type: "play", id: 2, file: "examples/01-house-set.ts", export: "default", from: 3 });
  const ok = await editor.next((m) => m.type === "play-result" && m.id === 2);
  assert.equal(ok.ok, true);
  const played = await b.next((m) => m.type === "play");
  assert.equal(played.from, 3);
  assert.ok(!a.got.some((m) => m.type === "play"), "only the page used last plays");
  assert.ok(!quiet.got.some((m) => m.type === "play"));

  // the page's playhead reaches the editor
  b.send({ type: "playhead", file: "examples/01-house-set.ts", t: 4.5, playing: true });
  const ph = await editor.next((m) => m.type === "playhead");
  assert.equal(ph.t, 4.5);
  for (const c of [editor, quiet, a, b]) c.ws.close();
});

test("rendering an example says plainly that its invented songs have no audio", async () => {
  // (Rendering a ruler or other node with real audio is checked by the extension's end-to-end test.)
  for (const req of [{ export: "default" }, { nodeId: 3 }]) {
    const r = await fetch(`${BASE}/api/render`, { method: "POST", body: JSON.stringify({ file: "examples/01-house-set.ts", ...req }) });
    const body = await r.json();
    assert.equal(r.status, 500);
    assert.match(body.error, /uses invented songs \(sunrise, harbour, glasshouse\).*cannot be played/s, body.error);
  }
});
