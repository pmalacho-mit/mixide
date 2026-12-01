// Spike 2: sound and WebSockets through desolate, plus a listening page for
// the files the other spikes render. Disposable; no dependencies.
//
//   node spikes/sound/server.ts
//
// Serves on 0.0.0.0:$MIXIDE_PORT:
//   /                     the page (spikes/sound/index.html)
//   /chime.wav            a short synthetic WAV, made here
//   /stream               synthetic PCM sent in timed chunks over HTTP
//   /ws                   WebSocket: echo, play-later, stream, report
//   /trigger              (from the VM) broadcast "play" to every open page
//   /listen/<set>/<file>  rendered files under $MIXIDE_CACHE/spike01/listen (with Range support)
//   /api/sets             the listening sets and their manifests
//   /api/answers          POST the author's answers for one set
//
// Everything the page measures is appended to $MIXIDE_CACHE/spike01/sound-log.jsonl.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, createReadStream, appendFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, resolve, normalize, extname } from "node:path";
import type { Duplex } from "node:stream";

const PORT = Number(process.env.MIXIDE_PORT ?? 4747);
const CACHE = process.env.MIXIDE_CACHE;
if (!CACHE) throw new Error("MIXIDE_CACHE is not set");
const ROOT = join(CACHE, "spike01");
const LISTEN = join(ROOT, "listen");
const ANSWERS = join(ROOT, "answers");
const LOG = join(ROOT, "sound-log.jsonl");
mkdirSync(LISTEN, { recursive: true });
mkdirSync(ANSWERS, { recursive: true });
const PAGE = new URL("./index.html", import.meta.url);
const SR = 44100;

function log(entry: object) {
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry });
  appendFileSync(LOG, line + "\n");
  console.log(line);
}

// ── synthetic audio ──────────────────────────────────────────────────────────

/** Mono float samples -> 16-bit stereo WAV. */
function wav(samples: Float32Array): Buffer {
  const data = Buffer.alloc(samples.length * 4);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i])) * 32767;
    data.writeInt16LE(v | 0, i * 4);
    data.writeInt16LE(v | 0, i * 4 + 2);
  }
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
  h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** A rising C major arpeggio, about 2 seconds. */
function chime(): Float32Array {
  const out = new Float32Array(SR * 2.2);
  [261.63, 329.63, 392.0, 523.25].forEach((f, k) => {
    const start = Math.round(k * 0.25 * SR);
    for (let i = 0; i < SR * 1.4 && start + i < out.length; i++) {
      const t = i / SR;
      out[start + i] += 0.2 * Math.sin(2 * Math.PI * f * t) * Math.exp(-3 * t) * Math.min(1, t * 200);
    }
  });
  return out;
}
const CHIME = wav(chime());

/**
 * A long continuous signal for the streaming test: a slow sine glide with a
 * soft tick each second. Any gap or overlap between chunks is audible as a click
 * or a jump in the glide. Returned one chunk at a time as interleaved Int16 stereo.
 */
function streamChunk(index: number, chunkSeconds: number): Buffer {
  const n = Math.round(chunkSeconds * SR);
  const buf = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const s = index * n + i;
    const t = s / SR;
    // phase of a glide 220 -> 440 Hz over 60 s, back down over the next 60: integral of frequency
    const period = 120, half = period / 2, tt = t % period;
    const cycles = tt < half ? 220 * tt + (110 * tt * tt) / half : 330 * half + 440 * (tt - half) - (110 * (tt - half) ** 2) / half;
    let v = 0.15 * Math.sin(2 * Math.PI * (cycles % 1));
    const tick = t % 1;
    if (tick < 0.02) v += 0.25 * Math.sin(2 * Math.PI * 1500 * tick) * (1 - tick / 0.02);
    const q = Math.max(-1, Math.min(1, v)) * 32767;
    buf.writeInt16LE(q | 0, i * 4);
    buf.writeInt16LE(q | 0, i * 4 + 2);
  }
  return buf;
}

// ── minimal WebSocket (RFC 6455): text and binary frames, ping, close ───────

type Client = { socket: Duplex; send: (data: string | Buffer) => void; id: number; streamId?: number };
const clients = new Set<Client>();
let nextId = 1;

function frame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, len])
    : len < 65536 ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 255])
    : (() => { const b = Buffer.alloc(10); b[0] = 0x80 | opcode; b[1] = 127; b.writeBigUInt64BE(BigInt(len), 2); return b; })();
  return Buffer.concat([head, payload]);
}

function upgrade(req: IncomingMessage, socket: Duplex) {
  const key = req.headers["sec-websocket-key"];
  if (req.url !== "/ws" || typeof key !== "string") { socket.destroy(); return; }
  const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const client: Client = {
    socket, id: nextId++,
    send: (data) => { if (!socket.destroyed) socket.write(typeof data === "string" ? frame(1, Buffer.from(data)) : frame(2, data)); },
  };
  clients.add(client);
  log({ event: "ws-open", client: client.id, ua: req.headers["user-agent"], host: req.headers.host, forwardedFor: req.headers["x-forwarded-for"] });

  let buf = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const opcode = buf[0] & 15, masked = buf[1] & 128;
      let len = buf[1] & 127, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      const maskAt = off; if (masked) off += 4;
      if (buf.length < off + len) return;
      const payload = Buffer.from(buf.subarray(off, off + len));
      if (masked) for (let i = 0; i < len; i++) payload[i] ^= buf[maskAt + (i & 3)];
      buf = buf.subarray(off + len);
      if (opcode === 8) { socket.end(frame(8, Buffer.alloc(0))); return; }
      if (opcode === 9) { socket.write(frame(10, payload)); continue; }
      if (opcode === 1) onMessage(client, payload.toString("utf8"));
    }
  });
  const close = () => { if (clients.delete(client)) log({ event: "ws-close", client: client.id }); };
  socket.on("close", close);
  socket.on("error", close);
}

async function onMessage(client: Client, text: string) {
  let msg: any;
  try { msg = JSON.parse(text); } catch { client.send(JSON.stringify({ type: "error", error: "not JSON" })); return; }
  switch (msg.type) {
    case "echo":
      client.send(JSON.stringify({ ...msg, serverAt: Date.now() }));
      break;
    case "play-later":
      setTimeout(() => client.send(JSON.stringify({ type: "play", sound: "chime", reason: `asked ${msg.delayMs} ms ago` })), msg.delayMs ?? 3000);
      break;
    case "stream": {
      // Send `seconds` of audio in chunks of `chunkSeconds`, at `pace` x real time. Each chunk carries
      // the stream id and its index; a newer stream (or stream-stop) ends this one.
      const chunkSeconds = msg.chunkSeconds ?? 2, seconds = msg.seconds ?? 60, pace = msg.pace ?? 3, id = Number(msg.id) >>> 0;
      const count = Math.ceil(seconds / chunkSeconds);
      client.streamId = id;
      log({ event: "stream-start", client: client.id, id, count, chunkSeconds, pace });
      client.send(JSON.stringify({ type: "stream-begin", id, sampleRate: SR, channels: 2, chunkSeconds, count, pace }));
      for (let i = 0; i < count; i++) {
        await new Promise((r) => setTimeout(r, i === 0 ? 300 : (chunkSeconds * 1000) / pace));
        if (client.streamId !== id) { log({ event: "stream-superseded", client: client.id, id, sent: i }); return; }
        const header = Buffer.alloc(8); header.writeUInt32LE(id, 0); header.writeUInt32LE(i, 4);
        client.send(Buffer.concat([header, streamChunk(i, chunkSeconds)]));
      }
      client.send(JSON.stringify({ type: "stream-end", id, count }));
      break;
    }
    case "stream-stop":
      client.streamId = undefined;
      break;
    case "report":
      log({ event: "report", client: client.id, ...msg });
      break;
    default:
      client.send(JSON.stringify({ type: "error", error: `unknown type ${msg.type}` }));
  }
}

// ── HTTP ─────────────────────────────────────────────────────────────────────

const TYPES: Record<string, string> = { ".wav": "audio/wav", ".flac": "audio/flac", ".mp3": "audio/mpeg", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".html": "text/html; charset=utf-8" };

function sendFile(req: IncomingMessage, res: ServerResponse, path: string) {
  const size = statSync(path).size;
  const type = TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (range) {
    const start = range[1] ? Number(range[1]) : size - Number(range[2]);
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    res.writeHead(206, { "Content-Type": type, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes" });
    createReadStream(path, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes" });
    createReadStream(path).pipe(res);
  }
}

function sets() {
  return readdirSync(LISTEN).filter((d) => existsSync(join(LISTEN, d, "manifest.json"))).sort().map((d) => ({
    id: d,
    manifest: JSON.parse(readFileSync(join(LISTEN, d, "manifest.json"), "utf8")),
    answers: existsSync(join(ANSWERS, d + ".json")) ? JSON.parse(readFileSync(join(ANSWERS, d + ".json"), "utf8")) : null,
  }));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  // Cross-origin isolation, so the page can report whether SharedArrayBuffer would be available
  // to a future real-time engine.
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("Cache-Control", "no-store");
  try {
    if (url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(readFileSync(PAGE));
    } else if (url.pathname === "/chime.wav") {
      res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": CHIME.length });
      res.end(CHIME);
    } else if (url.pathname === "/stream") {
      const chunkSeconds = Number(url.searchParams.get("chunkSeconds") ?? 2);
      const seconds = Number(url.searchParams.get("seconds") ?? 60);
      const pace = Number(url.searchParams.get("pace") ?? 3);
      res.writeHead(200, { "Content-Type": "application/octet-stream", "X-Sample-Rate": String(SR), "X-Accel-Buffering": "no" });
      for (let i = 0; i < Math.ceil(seconds / chunkSeconds) && !res.destroyed; i++) {
        await new Promise((r) => setTimeout(r, i === 0 ? 300 : (chunkSeconds * 1000) / pace));
        res.write(streamChunk(i, chunkSeconds));
      }
      res.end();
    } else if (url.pathname === "/trigger") {
      for (const c of clients) c.send(JSON.stringify({ type: "play", sound: "chime", reason: "/trigger from the VM" }));
      log({ event: "trigger", clients: clients.size });
      res.end(`sent play to ${clients.size} page(s)\n`);
    } else if (url.pathname === "/api/sets") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(sets()));
    } else if (url.pathname === "/api/answers" && req.method === "POST") {
      let body = "";
      for await (const c of req) body += c;
      const { set, answers } = JSON.parse(body);
      if (!/^[\w-]+$/.test(set)) throw new Error("bad set name");
      writeFileSync(join(ANSWERS, set + ".json"), JSON.stringify({ savedAt: new Date().toISOString(), answers }, null, 2));
      log({ event: "answers", set, count: Object.keys(answers).length });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    } else if (url.pathname.startsWith("/listen/")) {
      const path = resolve(LISTEN, normalize(decodeURIComponent(url.pathname.slice("/listen/".length))));
      if (!path.startsWith(LISTEN + "/") || !existsSync(path)) { res.writeHead(404); res.end("not found"); return; }
      sendFile(req, res, path);
    } else {
      res.writeHead(404); res.end("not found");
    }
  } catch (e) {
    log({ event: "http-error", url: req.url, error: String(e) });
    if (!res.headersSent) res.writeHead(500);
    res.end(String(e));
  }
});
server.on("upgrade", upgrade);
server.listen(PORT, "0.0.0.0", () => {
  const host = process.env.DESOLATE_DEV_HOSTNAME ?? "localhost";
  console.log(`listening on 0.0.0.0:${PORT}`);
  console.log(`open http://${host}:${PORT}`);
});
