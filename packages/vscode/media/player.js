// @ts-check
// The MixIDE player: a webview in the editor (so it plays in the author's browser tab). The
// extension sends a track's format, then PCM chunks on request; this page plays them back to back
// on the WebAudio clock (gapless, sample-accurate), loops, seeks, and reports the playhead.
//
// Messages in:  track {id,label,sub,rate,channels,bits,float,frames,duration,chunkSeconds,from,lanes,keepLoop,autoplay}
//               chunk {id,index,data}  overview {id,peaks}  stop  toggle  status {text,bad}
// Messages out: ready  need {id,index}  playhead {id,t,playing}  state {state,detail}  seek-request

/* global acquireVsCodeApi */
// @ts-ignore
const vscode = acquireVsCodeApi();

/** @type {AudioContext | null} */
let ctx = null;
/** @type {GainNode | null} */
let master = null;
/** @type {any} */
let track = null;
/** @type {Map<number, AudioBuffer>} */
const buffers = new Map();
const requested = new Set();
/** @type {{ src: AudioBufferSourceNode, index: number }[]} */
let sources = [];
let playing = false;
let stalled = false;
let blocked = false;
let wantPlay = false;
/** Anchors map the audio clock to track time: the latest one at or before now applies. */
/** @type {{ ctx: number, pos: number }[]} */
let anchors = [{ ctx: 0, pos: 0 }];
let nextIndex = 0;
/** @type {{ a: number, b: number } | null} */
let loop = null;
let loopOn = false;
let restPos = 0; // where the playhead rests when not playing
/** @type {Float32Array | null} */
let peaks = null;

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const canvas = /** @type {HTMLCanvasElement} */ ($("view"));
const g = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));

function fmt(/** @type {number} */ t) {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r < 10 ? "0" : ""}${r.toFixed(1)}`;
}

function ensureCtx() {
  if (ctx && ctx.sampleRate === (track?.rate ?? 44100)) return ctx;
  if (ctx) ctx.close();
  ctx = new AudioContext({ sampleRate: track?.rate ?? 44100, latencyHint: "playback" });
  master = ctx.createGain();
  master.connect(ctx.destination);
  ctx.onstatechange = () => post("state", { state: ctx?.state });
  return ctx;
}

function post(/** @type {string} */ type, /** @type {any} */ body = {}) {
  vscode.postMessage({ type, ...body });
}

/** Track time at audio-clock time c. */
function posAt(/** @type {number} */ c) {
  let a = anchors[0];
  for (const x of anchors) if (x.ctx <= c + 1e-6) a = x;
  return a.pos + (c - a.ctx);
}
/** Where the listener is now (the output device's latency taken off). */
function pos() {
  if (!playing || !ctx) return restPos;
  const lat = ctx.outputLatency || ctx.baseLatency || 0;
  return Math.max(0, Math.min(track?.duration ?? 0, posAt(ctx.currentTime - lat)));
}

function stopSources(when = 0) {
  for (const s of sources) {
    try { s.src.stop(when); } catch {}
  }
  sources = [];
}

function chunkCount() {
  return track ? Math.ceil(track.duration / track.chunkSeconds) : 0;
}

function request(/** @type {number} */ k) {
  if (!track || k < 0 || k >= chunkCount() || buffers.has(k) || requested.has(k)) return;
  requested.add(k);
  post("need", { id: track.id, index: k });
}

/** Start playing at track time p. */
async function startAt(/** @type {number} */ p) {
  if (!track) return;
  const c = ensureCtx();
  stopSources();
  restPos = Math.max(0, Math.min(p, track.duration));
  wantPlay = true;
  if (c.state !== "running") {
    try { await Promise.race([c.resume(), new Promise((r) => setTimeout(r, 400))]); } catch {}
  }
  if (c.state !== "running") {
    setBlocked(true);
    return;
  }
  setBlocked(false);
  const k = Math.floor(restPos / track.chunkSeconds);
  for (let i = k; i < k + 3; i++) request(i);
  if (!buffers.has(k)) {
    stalled = true;
    playing = false;
    render();
    return;
  }
  if (stalled) setStatus("");
  stalled = false;
  playing = true;
  anchors = [{ ctx: c.currentTime + 0.06, pos: restPos }];
  nextIndex = k;
  pump();
  render();
}

function pause() {
  restPos = pos();
  playing = false;
  wantPlay = false;
  stalled = false;
  stopSources();
  post("playhead", { id: track?.id, t: restPos, playing: false });
  render();
}

function stop() {
  pause();
  restPos = loopOn && loop ? loop.a : 0;
  post("playhead", { id: track?.id, t: restPos, playing: false });
  render();
}

/** Schedule what is due, fetch what is next, loop, recover from a missing chunk. */
function pump() {
  if (!playing || !ctx || !track) return;
  const CH = track.chunkSeconds;
  const now = ctx.currentTime;
  const anchor = anchors[anchors.length - 1];
  const p = posAt(now);
  const n = chunkCount();
  for (let k = Math.floor(Math.max(0, p) / CH); k <= Math.floor((p + 3 * CH) / CH); k++) request(k);

  const end = loopOn && loop ? loop.b : track.duration;
  while (nextIndex < n) {
    const cs = nextIndex * CH;
    if (cs >= end - 1e-6) break;
    const when = anchor.ctx + (cs - anchor.pos);
    if (when > now + CH * 1.5) break;
    const buf = buffers.get(nextIndex);
    if (!buf) {
      if (when < now + 0.08) {
        // underrun: wait for the chunk, then carry on from here
        restPos = Math.max(0, p);
        playing = false;
        stalled = true;
        stopSources();
        request(nextIndex);
        render();
      }
      break;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(/** @type {GainNode} */ (master));
    const offset = Math.max(0, anchor.pos - cs);
    src.start(Math.max(when + offset, now), offset);
    if (cs + CH > end) src.stop(anchor.ctx + (end - anchor.pos));
    sources.push({ src, index: nextIndex });
    nextIndex++;
  }

  // the loop's end: from there, the loop's start (sample-accurate, scheduled ahead)
  if (loopOn && loop && nextIndex * CH >= end - 1e-6) {
    const whenB = anchor.ctx + (end - anchor.pos);
    if (whenB < now + 0.5 && whenB > anchor.ctx) {
      anchors.push({ ctx: whenB, pos: loop.a });
      nextIndex = Math.floor(loop.a / CH);
      pump();
      return;
    }
  }
  if (!loopOn && p >= track.duration) {
    playing = false;
    restPos = 0;
    wantPlay = false;
    post("playhead", { id: track.id, t: track.duration, playing: false });
    post("state", { state: "ended" });
  }
  // keep memory bounded: drop chunks well behind (but not the loop's)
  for (const k of buffers.keys()) {
    const keep = loopOn && loop && k * CH < loop.b && (k + 1) * CH > loop.a;
    if (!keep && (k + 1) * CH < p - 2 * CH) buffers.delete(k);
  }
  for (const k of [...requested]) if (buffers.has(k)) requested.delete(k);
  if (anchors.length > 4) anchors = anchors.slice(-2);
}

setInterval(pump, 40);
setInterval(() => {
  if (track && playing) post("playhead", { id: track.id, t: pos(), playing: true });
  if (playing) render();
}, 100);

function toBuffer(/** @type {ArrayBuffer} */ data) {
  const c = ensureCtx();
  const ch = track.channels;
  const frames = track.float ? data.byteLength / 4 / ch : data.byteLength / 2 / ch;
  const buf = c.createBuffer(ch, Math.max(1, frames), track.rate);
  const outs = [];
  for (let k = 0; k < ch; k++) outs.push(buf.getChannelData(k));
  if (track.float) {
    const src = new Float32Array(data, 0, frames * ch);
    for (let i = 0; i < frames; i++) for (let k = 0; k < ch; k++) outs[k][i] = src[i * ch + k];
  } else {
    const src = new Int16Array(data, 0, frames * ch);
    for (let i = 0; i < frames; i++) for (let k = 0; k < ch; k++) outs[k][i] = src[i * ch + k] / 32768;
  }
  return buf;
}

function setBlocked(/** @type {boolean} */ b) {
  if (b === blocked) return;
  blocked = b;
  $("gate").hidden = !b;
  if (b) post("state", { state: "blocked" });
}

// ── messages ────────────────────────────────────────────────────────────────
window.addEventListener("message", (e) => {
  const m = e.data;
  switch (m.type) {
    case "track": {
      const same = track && track.label === m.label;
      const at = m.from ?? 0;
      stopSources();
      playing = false;
      buffers.clear();
      requested.clear();
      track = m;
      peaks = null;
      if (!(m.keepLoop && same)) {
        loop = null;
        loopOn = false;
      }
      $("title").textContent = m.label;
      $("sub").textContent = m.sub ?? "";
      setStatus("");
      restPos = at;
      if (m.autoplay !== false) startAt(at);
      else render();
      break;
    }
    case "chunk": {
      if (!track || m.id !== track.id) return;
      const data = m.data instanceof ArrayBuffer ? m.data : m.data.buffer.slice(m.data.byteOffset, m.data.byteOffset + m.data.byteLength);
      buffers.set(m.index, toBuffer(data));
      requested.delete(m.index);
      if (stalled && wantPlay && Math.floor(restPos / track.chunkSeconds) === m.index) startAt(restPos);
      break;
    }
    case "overview":
      if (track && m.id === track.id) {
        peaks = new Float32Array(m.peaks);
        render();
      }
      break;
    case "stop":
      stop();
      break;
    case "pause":
      pause();
      break;
    case "toggle":
      toggle();
      break;
    case "seek":
      if (playing) startAt(m.t);
      else {
        restPos = m.t;
        render();
      }
      break;
    case "status":
      setStatus(m.text, m.bad);
      break;
  }
});

function setStatus(/** @type {string} */ text, bad = false) {
  const s = $("status");
  s.textContent = text ?? "";
  s.className = bad ? "bad" : "";
}

function toggle() {
  if (!track) return;
  if (playing || stalled) pause();
  else startAt(restPos >= track.duration - 0.05 ? 0 : restPos);
}

// ── drawing ─────────────────────────────────────────────────────────────────
const css = (/** @type {string} */ v, /** @type {string} */ d) => getComputedStyle(document.body).getPropertyValue(v).trim() || d;
const HUES = [210, 28, 140, 300, 50, 180, 0, 260];

function xOf(/** @type {number} */ t, /** @type {number} */ w) {
  return track && track.duration > 0 ? (t / track.duration) * w : 0;
}

function render() {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const fg = css("--vscode-foreground", "#ccc");
  const dim = css("--vscode-descriptionForeground", "#888");
  const accent = css("--vscode-focusBorder", "#3794ff");
  const lanes = track?.lanes ?? [];
  const laneNames = [...new Set(lanes.map((/** @type {any} */ l) => l.lane))];
  const laneH = lanes.length ? Math.min(16, Math.max(9, (h * 0.45) / laneNames.length)) : 0;
  const waveH = h - laneH * laneNames.length - 14;

  // waveform overview
  g.fillStyle = dim;
  g.globalAlpha = 0.55;
  if (peaks && peaks.length >= 2) {
    const n = peaks.length / 2;
    const mid = 6 + waveH / 2;
    for (let x = 0; x < w; x++) {
      const i = Math.min(n - 1, Math.floor((x / w) * n));
      const lo = peaks[2 * i];
      const hi = peaks[2 * i + 1];
      g.fillRect(x, mid - hi * (waveH / 2), 1, Math.max(1, (hi - lo) * (waveH / 2)));
    }
  } else if (track) {
    g.fillRect(0, 6 + waveH / 2, w, 1);
  }
  g.globalAlpha = 1;

  // lanes: one row per lane, a bar per clip
  g.font = `${Math.max(9, laneH - 3)}px var(--vscode-font-family, sans-serif)`;
  g.textBaseline = "middle";
  for (const l of lanes) {
    const row = laneNames.indexOf(l.lane);
    const y = waveH + 10 + row * laneH;
    const x0 = xOf(l.start, w);
    const x1 = Math.max(x0 + 2, xOf(l.end, w));
    g.fillStyle = `hsla(${HUES[row % HUES.length]}, 60%, 55%, 0.55)`;
    g.fillRect(x0, y, x1 - x0, laneH - 2);
    if (x1 - x0 > 40) {
      g.fillStyle = fg;
      g.fillText(l.lane, x0 + 3, y + (laneH - 2) / 2, x1 - x0 - 6);
    }
  }

  // the loop
  if (loop) {
    g.fillStyle = accent;
    g.globalAlpha = loopOn ? 0.18 : 0.07;
    g.fillRect(xOf(loop.a, w), 0, xOf(loop.b, w) - xOf(loop.a, w), h);
    g.globalAlpha = 1;
  }

  // the playhead
  const p = pos();
  g.fillStyle = accent;
  g.fillRect(Math.round(xOf(p, w)), 0, 2, h);

  $("time").textContent = track ? `${fmt(p)} / ${fmt(track.duration)}` : "";
  $("play").textContent = playing || stalled ? "❚❚" : "▶";
  $("play").title = playing ? "Pause (Space)" : "Play (Space)";
  $("loop").classList.toggle("on", loopOn);
  $("loop").title = loop ? `Loop ${fmt(loop.a)}–${fmt(loop.b)} (L)` : "Shift-drag across the waveform to choose a loop (L toggles it)";
  if (stalled) setStatus("Buffering…");
}

// ── input ───────────────────────────────────────────────────────────────────
/** @type {{ x: number, t: number, shift: boolean } | null} */
let drag = null;
const tOf = (/** @type {MouseEvent} */ e) => {
  const r = canvas.getBoundingClientRect();
  return track ? Math.max(0, Math.min(track.duration, ((e.clientX - r.left) / r.width) * track.duration)) : 0;
};
canvas.addEventListener("mousedown", (e) => {
  if (!track) return;
  drag = { x: e.clientX, t: tOf(e), shift: e.shiftKey };
});
window.addEventListener("mousemove", (e) => {
  if (!drag || !track) return;
  if (drag.shift && Math.abs(e.clientX - drag.x) > 3) {
    const t = tOf(e);
    loop = { a: Math.min(drag.t, t), b: Math.max(drag.t, t) };
    loopOn = true;
    render();
  }
});
window.addEventListener("mouseup", (e) => {
  if (!drag || !track) return;
  const t = tOf(e);
  if (drag.shift && loop && loop.b - loop.a > 0.1) {
    startAt(loop.a);
  } else if (Math.abs(e.clientX - drag.x) <= 3) {
    if (playing) startAt(t);
    else {
      restPos = t;
      post("playhead", { id: track.id, t, playing: false });
      render();
    }
  }
  drag = null;
});
canvas.addEventListener("dblclick", () => {
  loop = null;
  loopOn = false;
  render();
});
$("play").onclick = () => toggle();
$("stop").onclick = () => stop();
$("loop").onclick = () => {
  if (!loop) return setStatus("Shift-drag across the waveform to choose a loop.");
  loopOn = !loopOn;
  if (playing) startAt(pos());
  render();
};
$("gate").onclick = async () => {
  const c = ensureCtx();
  try { await c.resume(); } catch {}
  if (c.state === "running") {
    setBlocked(false);
    post("state", { state: "unblocked" });
    if (wantPlay) startAt(restPos);
  }
};
window.addEventListener("keydown", (e) => {
  if (e.code === "Space") {
    e.preventDefault();
    toggle();
  } else if (e.key === "l" || e.key === "L") $("loop").click();
  else if (e.key === "Escape") stop();
  else if (e.key === "ArrowLeft" && track) startAt(Math.max(0, pos() - 5));
  else if (e.key === "ArrowRight" && track) startAt(Math.min(track.duration, pos() + 5));
});
new ResizeObserver(() => render()).observe(canvas);
// A click anywhere in the panel counts as the gesture the browser needs for sound.
document.addEventListener("pointerdown", () => {
  if (ctx && ctx.state !== "running") ctx.resume().then(() => {
    if (ctx?.state === "running" && blocked) {
      setBlocked(false);
      post("state", { state: "unblocked" });
      if (wantPlay) startAt(restPos);
    }
  });
}, true);
render();
post("ready");
// For the extension's end-to-end test (packages/vscode/test/e2e): what this panel is doing.
// @ts-ignore
window.mixidePlayer = {
  get ctxState() { return ctx?.state ?? "none"; },
  get pos() { return pos(); },
  get playing() { return playing; },
  get blocked() { return blocked; },
  get label() { return track?.label ?? null; },
  get chunks() { return buffers.size; },
};
