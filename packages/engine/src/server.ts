// The engine's HTTP and WebSocket server: serves the visualizer (packages/web), the analysis cache,
// runs mix files, renders, and reveals code in the editor. API: docs/briefs/02-visualization.md.
//
//   node packages/engine/src/server.ts            (or: node packages/engine/src/cli.ts serve)
//
// Port: $MIXIDE_ENGINE_PORT, else $MIXIDE_PORT, else 4747. Binds 0.0.0.0.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, watch, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { acceptWebSocket, type Socket } from "./ws.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const WEB = join(ROOT, "packages/web");
const CACHE = process.env.MIXIDE_CACHE ?? join(process.env.HOME ?? "/tmp", ".cache/mixide");
const ANALYSIS = join(CACHE, "analysis");
const RENDERS = join(CACHE, "render", "out");
const RUNS = join(CACHE, "runs");
// The Python environment: $MIXIDE_PYTHON, else the cache's venv, else the default cache's venv (a test cache has none).
const PY = [process.env.MIXIDE_PYTHON, join(CACHE, "venv/bin/python"), join(process.env.HOME ?? "", ".cache/mixide/venv/bin/python")].find((p) => p && existsSync(p)) ?? "python3";
const MIX_DIRS = ["mixes", "examples"];
mkdirSync(RENDERS, { recursive: true });
mkdirSync(RUNS, { recursive: true });

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
  ".wav": "audio/wav", ".bin": "application/octet-stream", ".mid": "audio/midi", ".ts": "text/plain; charset=utf-8",
};

// ── small helpers ────────────────────────────────────────────────────────────

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage): Promise<any> {
  let s = "";
  for await (const c of req) s += c;
  return s ? JSON.parse(s) : {};
}

function sendFile(req: IncomingMessage, res: ServerResponse, path: string, type?: string) {
  if (!existsSync(path) || !statSync(path).isFile()) return json(res, 404, { error: `not found: ${relative(ROOT, path)}` });
  const size = statSync(path).size;
  const ct = type ?? TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (range && size > 0) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    res.writeHead(206, { "Content-Type": ct, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
    createReadStream(path, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { "Content-Type": ct, "Content-Length": size, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
    createReadStream(path).pipe(res);
  }
}

/** A path under `base` from user input, or undefined if it escapes. */
function inside(base: string, rel: string): string | undefined {
  const p = resolve(base, rel);
  return p === base || p.startsWith(base + sep) ? p : undefined;
}

/** Where a WAV file's samples start, walking its chunks (headers are not always 44 bytes). */
function wavInfo(path: string) {
  const head = Buffer.alloc(4096);
  const fd = openSync(path, "r");
  try { readSync(fd, head, 0, head.length, 0); } finally { closeSync(fd); }
  if (head.toString("ascii", 0, 4) !== "RIFF" || head.toString("ascii", 8, 12) !== "WAVE") throw new Error(`not a WAV file: ${path}`);
  let off = 12, rate = 44100, channels = 2, bits = 16;
  while (off + 8 <= head.length) {
    const id = head.toString("ascii", off, off + 4), size = head.readUInt32LE(off + 4);
    if (id === "fmt ") { channels = head.readUInt16LE(off + 10); rate = head.readUInt32LE(off + 12); bits = head.readUInt16LE(off + 22); }
    if (id === "data") return { dataOffset: off + 8, dataBytes: Math.min(size, statSync(path).size - off - 8), rate, channels, bits };
    off += 8 + size + (size & 1);
  }
  throw new Error(`no data chunk in the first 4 KB of ${path}`);
}

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, "utf8"));
}

// ── jobs: child processes with progress lines ───────────────────────────────

const sockets = new Set<Socket>();
function broadcast(msg: object) {
  const s = JSON.stringify(msg);
  for (const c of sockets) c.send(s);
}

let jobSeq = 1;
interface JobResult { code: number | null; stdout: string; stderr: string; timedOut: boolean; ms: number }

/** Run a command; forward JSON progress lines from stdout to every page as {type:"job"}. */
function run(cmd: string, args: string[], opts: { label: string; timeoutMs?: number; env?: Record<string, string> }): Promise<JobResult> {
  const id = jobSeq++;
  const t0 = Date.now();
  broadcast({ type: "job", id, label: opts.label, state: "start" });
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...opts.env } });
    let stdout = "", stderr = "", timedOut = false, partial = "";
    const timer = opts.timeoutMs ? setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, opts.timeoutMs) : undefined;
    child.stdout.on("data", (d: Buffer) => {
      const text = d.toString();
      stdout += text;
      partial += text;
      const lines = partial.split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("{") && line.includes('"event"')) {
          try { broadcast({ type: "job", id, label: opts.label, state: "progress", progress: JSON.parse(line) }); } catch {}
        }
      }
    });
    child.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });
    child.on("error", (e) => { stderr += `could not start ${cmd}: ${e.message}`; });   // then "close" fires with code -2 or null
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      const ms = Date.now() - t0;
      broadcast({ type: "job", id, label: opts.label, state: code === 0 ? "done" : "failed", ms, error: code === 0 ? undefined : (timedOut ? "timed out" : stderr.trim().split("\n").slice(-3).join(" ")) });
      done({ code, stdout, stderr, timedOut, ms });
    });
  });
}

// ── songs ────────────────────────────────────────────────────────────────────

function songIndex(): Record<string, { hash: string; size?: number; mtimeMs?: number }> {
  const p = join(ANALYSIS, "index.json");
  return existsSync(p) ? readJson(p) : {};
}

const AUDIO = /\.(mp3|m4a|mp4|aac|wav|flac|aif|aiff|ogg|opus|alac)$/i;

function listSongs() {
  const index = songIndex();
  const files = existsSync(join(ROOT, "songs")) ? readdirSync(join(ROOT, "songs")).filter((f) => AUDIO.test(f) && !f.includes(".d.")) : [];
  // Songs in the index but not in songs/ (a test fixture cache) are listed too.
  const paths = new Set([...files.map((f) => `songs/${f}`), ...Object.keys(index)]);
  const out = [];
  for (const path of [...paths].sort()) {
    const f = path.replace(/^songs\//, "");
    const entry = index[path];
    const dir = entry && join(ANALYSIS, entry.hash);
    if (!dir || !existsSync(join(dir, "analysis.json"))) {
      out.push({ path, name: f.replace(AUDIO, ""), analysed: false });
      continue;
    }
    const a = readJson(join(dir, "analysis.json"));
    out.push({
      path, name: f.replace(AUDIO, ""), analysed: true, hash: entry.hash,
      seconds: a.seconds, bpm: a.grid?.bpm, steady: a.grid?.steady, within25Ms: a.grid?.within25Ms, beatsPerBar: a.grid?.beatsPerBar,
      bars: a.grid?.barStarts?.length, pickupBeats: a.grid?.bar1, key: a.key?.key, camelot: a.key?.camelot, keyAgree: a.key?.agree,
      keyCandidates: a.key?.candidates, tempoCheck: a.tempoCheck, loudness: a.loudness,
      stems: existsSync(join(dir, "stems", "vocals.wav")), midi: existsSync(join(dir, "notes.json")),
    });
  }
  return out;
}

function hashDir(hash: string): string | undefined {
  return /^[0-9a-f]{8,64}$/.test(hash) && existsSync(join(ANALYSIS, hash)) ? join(ANALYSIS, hash) : undefined;
}

// ── mixes: run, cache the last good result, watch for saves ─────────────────

function listMixes() {
  const out: { file: string; mtimeMs: number }[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (!e.name.startsWith(".") || e.name === ".lab") walk(p); }
      else if (e.name.endsWith(".ts") && !e.name.endsWith(".d.ts") && e.name !== "helpers.ts") out.push({ file: relative(ROOT, p), mtimeMs: statSync(p).mtimeMs });
    }
  };
  for (const d of MIX_DIRS) walk(join(ROOT, d));
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

const lastGood = new Map<string, any>();

async function runMix(file: string): Promise<any> {
  const abs = inside(ROOT, file);
  if (!abs || !existsSync(abs)) return { ok: false, file, error: { severity: "error", message: `no such mix file: ${file}` }, diagnostics: [] };
  const cli = join(ROOT, "packages/engine/src/cli.ts");
  if (!existsSync(cli)) return { ok: false, file, error: { severity: "error", message: "the core is not built yet (packages/engine/src/cli.ts is missing)", code: "no-core" }, diagnostics: [] };
  // examples/ only declare their songs (`declare const x: Track<…>`); eval stands in synthetic ones.
  const args = [cli, "eval", ...(file.startsWith("examples/") ? ["--synthetic"] : []), file];
  const r = await run(process.execPath, args, { label: `run ${file}`, timeoutMs: 20000 });
  let result: any;
  try {
    result = JSON.parse(r.stdout);
  } catch {
    result = { ok: false, file, diagnostics: [], error: { severity: "error", message: r.timedOut ? "the mix file took longer than 20 s to run" : (r.stderr.trim() || "eval printed no result").slice(-2000) } };
  }
  if (result.ok) {
    lastGood.set(file, result);
    writeFileSync(join(RUNS, createHash("sha256").update(file).digest("hex").slice(0, 16) + ".json"), JSON.stringify(result));
  } else if (lastGood.has(file)) {
    result.lastGood = lastGood.get(file);
  }
  result.ms = r.ms;
  return result;
}

const watchers: ReturnType<typeof watch>[] = [];
const pendingRuns = new Map<string, ReturnType<typeof setTimeout>>();
function watchMixes() {
  for (const d of [...MIX_DIRS, "songs"]) {
    const dir = join(ROOT, d);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    try {
      watchers.push(watch(dir, { recursive: true }, (_ev, name) => {
        if (!name) return;
        const file = relative(ROOT, join(dir, name.toString()));
        if (d === "songs") { broadcast({ type: "songs-changed" }); return; }
        if (!file.endsWith(".ts")) return;
        // Re-run every file someone is looking at (a helper change can affect all of them).
        const subscribed = new Set<string>();
        for (const s of sockets) if (typeof s.state.file === "string") subscribed.add(s.state.file);
        for (const f of subscribed) {
          clearTimeout(pendingRuns.get(f));
          pendingRuns.set(f, setTimeout(async () => {
            const result = await runMix(f);
            for (const s of sockets) if (s.state.file === f) s.send(JSON.stringify({ type: "run", file: f, result }));
          }, 150));
        }
        broadcast({ type: "mixes-changed" });
      }));
    } catch (e) {
      console.error(`cannot watch ${dir}: ${e}`);
    }
  }
}

// ── rendering ────────────────────────────────────────────────────────────────

/** Render a timeline (from a RunResult, or posted directly) to a cached WAV; returns its URL. */
async function render(req: { file?: string; export?: string; nodeId?: number; preview?: string; timeline?: any; songs?: any; from?: number; to?: number; stretcher?: string }) {
  let runResult: any;
  if (req.timeline) {
    runResult = { version: 1, file: "(posted)", ok: true, nodes: [], diagnostics: [], previews: [], songs: req.songs ?? {}, exports: [{ name: "default", nodeId: 0, loc: { file: "", line: 0, col: 0 }, timeline: req.timeline }] };
  } else if (req.file) {
    runResult = lastGood.get(req.file) ?? (await runMix(req.file));
    if (!runResult.ok && !runResult.lastGood) return { error: runResult.error?.message ?? "the mix file did not run" };
    if (!runResult.ok) runResult = runResult.lastGood;
  } else return { error: "nothing to render" };
  const pick = { export: req.export, nodeId: req.nodeId, preview: req.preview };
  const key = createHash("sha256").update(JSON.stringify({ runResult: { songs: runResult.songs, exports: runResult.exports, previews: runResult.previews }, pick, from: req.from, to: req.to, stretcher: req.stretcher })).digest("hex").slice(0, 24);
  const out = join(RENDERS, key + ".wav");
  if (existsSync(out)) return { url: `/api/renders/${key}.wav`, cached: true };
  const input = join(RENDERS, key + ".run.json");
  writeFileSync(input, JSON.stringify(runResult));
  const args = ["-m", "mixide_render", input, "-o", out];
  if (req.nodeId !== undefined) args.push("--node", String(req.nodeId));
  else if (req.preview) args.push("--preview", req.preview);
  else args.push("--export", req.export ?? "default");
  if (req.from !== undefined) args.push("--from", String(req.from));
  if (req.to !== undefined) args.push("--to", String(req.to));
  if (req.stretcher) args.push("--stretcher", req.stretcher);
  const r = await run(PY, args, { label: `render ${req.file ?? "timeline"}`, timeoutMs: 600000, env: { PYTHONPATH: join(ROOT, "packages/render") } });
  if (r.code !== 0 || !existsSync(out)) return { error: (r.stderr.trim() || r.stdout.trim() || "render failed").split("\n").slice(-6).join("\n") };
  return { url: `/api/renders/${key}.wav`, ms: r.ms };
}

// ── the server ───────────────────────────────────────────────────────────────

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://x");
  const p = decodeURIComponent(url.pathname);
  let m: RegExpExecArray | null;

  if (p === "/api/songs") return json(res, 200, listSongs());
  if ((m = /^\/api\/songs\/([0-9a-f]+)\/(analysis|notes|peaks\/(\d+)|audio|midi\/(\w+))$/.exec(p))) {
    const dir = hashDir(m[1]);
    if (!dir) return json(res, 404, { error: "unknown song hash" });
    if (m[2] === "analysis") return sendFile(req, res, join(dir, "analysis.json"));
    // Not transcribed yet is a normal state, not an error: answer null rather than 404.
    if (m[2] === "notes") return existsSync(join(dir, "notes.json")) ? sendFile(req, res, join(dir, "notes.json")) : json(res, 200, null);
    if (m[3]) return sendFile(req, res, join(dir, "peaks", `${m[3]}.bin`));
    if (m[4]) return sendFile(req, res, join(dir, "midi", `${m[4]}.mid`));
    const stem = url.searchParams.get("stem");
    if (stem && !/^(drums|bass|other|vocals)$/.test(stem)) return json(res, 400, { error: "bad stem" });
    return sendFile(req, res, stem ? join(dir, "stems", `${stem}.wav`) : join(dir, "audio.wav"));
  }
  if ((m = /^\/api\/songs\/([0-9a-f]+)\/pcm$/.exec(p))) {
    // Raw 16-bit stereo PCM for [from, to) seconds, for sample-accurate previews in the page.
    const dir = hashDir(m[1]);
    if (!dir) return json(res, 404, { error: "unknown song hash" });
    const stem = url.searchParams.get("stem");
    if (stem && !/^(drums|bass|other|vocals)$/.test(stem)) return json(res, 400, { error: "bad stem" });
    const file = stem ? join(dir, "stems", `${stem}.wav`) : join(dir, "audio.wav");
    if (!existsSync(file)) return json(res, 404, { error: "no such audio" });
    const { dataOffset, dataBytes, rate, channels, bits } = wavInfo(file);
    if (bits !== 16 || channels !== 2) return json(res, 500, { error: `expected 16-bit stereo, got ${bits}-bit ${channels}ch` });
    const frame = 4, total = dataBytes / frame;
    const f0 = Math.max(0, Math.floor(Number(url.searchParams.get("from") ?? 0) * rate));
    const f1 = Math.min(total, Math.ceil(Number(url.searchParams.get("to") ?? total / rate) * rate));
    if (f1 <= f0) return json(res, 400, { error: "empty range" });
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": (f1 - f0) * frame, "X-Sample-Rate": String(rate), "X-From-Frame": String(f0), "Cache-Control": "no-store" });
    createReadStream(file, { start: dataOffset + f0 * frame, end: dataOffset + f1 * frame - 1 }).pipe(res);
    return;
  }
  if ((m = /^\/api\/songs\/([0-9a-f]+)\/make\/(stems|midi)$/.exec(p)) && req.method === "POST") {
    if (!hashDir(m[1])) return json(res, 404, { error: "unknown song hash" });
    const r = await run(PY, ["-m", "mixide_worker", m[2], m[1]], { label: `${m[2]} ${m[1]}`, env: { PYTHONPATH: join(ROOT, "packages/worker") } });
    return json(res, r.code === 0 ? 200 : 500, { ok: r.code === 0, ms: r.ms, error: r.code === 0 ? undefined : r.stderr.trim().split("\n").slice(-5).join("\n") });
  }
  if (p === "/api/analyze" && req.method === "POST") {
    const r = await run(PY, ["-m", "mixide_worker", "analyze"], { label: "analyze songs/", env: { PYTHONPATH: join(ROOT, "packages/worker") } });
    return json(res, 200, { ok: r.code === 0, ms: r.ms, output: r.stdout.split("\n").filter((l) => !l.startsWith("{")).join("\n").slice(-4000), error: r.code === 0 ? undefined : r.stderr.trim().split("\n").slice(-5).join("\n") });
  }
  if (p === "/api/mixes") return json(res, 200, listMixes());
  if (p === "/api/mixes/run") return json(res, 200, await runMix(url.searchParams.get("file") ?? ""));
  if (p === "/api/mixes/source") {
    const abs = inside(ROOT, url.searchParams.get("file") ?? "");
    if (!abs || !MIX_DIRS.some((d) => abs.startsWith(join(ROOT, d) + sep)) || !existsSync(abs)) return json(res, 404, { error: "not found" });
    return sendFile(req, res, abs, "text/plain; charset=utf-8");
  }
  if (p === "/api/mixes/save" && req.method === "POST") {
    const b = await body(req);
    const abs = inside(join(ROOT, "mixes"), String(b.file ?? "").replace(/^mixes\//, ""));
    if (!abs || !/\.(ts|md)$/.test(abs)) return json(res, 400, { error: "mix files (.ts) and notes (.md) are saved under mixes/" });
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, String(b.content ?? ""));
    return json(res, 200, { ok: true, file: relative(ROOT, abs) });
  }
  if (p === "/api/render" && req.method === "POST") {
    const r = await render(await body(req));
    return json(res, r.error ? 500 : 200, r);
  }
  if ((m = /^\/api\/renders\/([0-9a-f]+)\.wav$/.exec(p))) return sendFile(req, res, join(RENDERS, m[1] + ".wav"));
  if (p === "/api/reveal" && req.method === "POST") {
    const b = await body(req);
    const abs = inside(ROOT, String(b.file ?? ""));
    if (!abs) return json(res, 400, { error: "bad file" });
    // The editor's remote CLI talks to the browser tab; it can be slow, so do not wait for it.
    const child = spawn("codium", ["--reuse-window", "--goto", `${abs}:${b.line ?? 1}:${b.col ?? 1}`], { cwd: ROOT, detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
    return json(res, 200, { ok: true });
  }
  if (p === "/api/overrides") {
    const file = join(ROOT, "mixide.overrides.json");
    if (req.method === "POST") {
      const b = await body(req);
      writeFileSync(file, JSON.stringify(b, null, 2) + "\n");
      // Cue names become each song's `markers` union: rewrite the typed declarations (fast, from the cache).
      run(PY, ["-m", "mixide_worker", "declare"], { label: "update song declarations", env: { PYTHONPATH: join(ROOT, "packages/worker") } });
      return json(res, 200, { ok: true });
    }
    return json(res, 200, existsSync(file) ? readJson(file) : {});
  }

  // static: packages/web
  const rel = p === "/" ? "index.html" : p.slice(1);
  const abs = inside(WEB, rel);
  if (abs && existsSync(abs) && statSync(abs).isDirectory()) return sendFile(req, res, join(abs, "index.html"));
  if (abs) return sendFile(req, res, abs);
  return json(res, 404, { error: "not found" });
}

export function serve(port = Number(process.env.MIXIDE_ENGINE_PORT ?? process.env.MIXIDE_PORT ?? 4747)) {
  // One long-lived process (spec section 8): a bad request or a child's odd output must not end it.
  process.on("uncaughtException", (e) => console.error(`[${new Date().toISOString()}] uncaught: ${e?.stack ?? e}`));
  process.on("unhandledRejection", (e: any) => console.error(`[${new Date().toISOString()}] unhandled: ${e?.stack ?? e}`));
  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error(e);
      if (!res.headersSent) json(res, 500, { error: String(e?.message ?? e) });
      else res.end();
    });
  });
  server.on("upgrade", (req, socket) => {
    if (!req.url?.startsWith("/ws")) return socket.destroy();
    acceptWebSocket(req, socket, {
      open: (s) => { sockets.add(s); s.send(JSON.stringify({ type: "hello", id: s.id })); },
      close: (s) => sockets.delete(s),
      message: async (s, text) => {
        let msg: any;
        try { msg = JSON.parse(text); } catch { return; }
        if (msg.type === "subscribe" && typeof msg.file === "string") {
          s.state.file = msg.file;
          s.send(JSON.stringify({ type: "run", file: msg.file, result: await runMix(msg.file) }));
        }
        if (msg.type === "ping") s.send(JSON.stringify({ type: "pong", t: msg.t }));
      },
    });
  });
  watchMixes();
  server.listen(port, "0.0.0.0", () => {
    console.log(`mixide engine on 0.0.0.0:${port}`);
    console.log(`open http://${process.env.DESOLATE_DEV_HOSTNAME ?? "localhost"}:${port}`);
  });
  return server;
}

if (import.meta.main) serve();
