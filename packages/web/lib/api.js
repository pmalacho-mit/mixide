// Talking to the engine (packages/engine/src/server.ts). Contract: docs/briefs/02-visualization.md.

async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}
async function post(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const j = await r.json().catch(() => ({ error: `${r.status}` }));
  if (!r.ok) throw new Error(j.error || `${url}: ${r.status}`);
  return j;
}

const peakCache = new Map();
const analysisCache = new Map();
const notesCache = new Map();

export const api = {
  songs: () => get("/api/songs"),
  /** analysis.json for a song hash (cached for the page's life). */
  analysis(hash) {
    if (!analysisCache.has(hash)) analysisCache.set(hash, get(`/api/songs/${hash}/analysis`));
    return analysisCache.get(hash);
  },
  /** notes.json, or null when MIDI has not been made for this song. */
  notes(hash) {
    if (!notesCache.has(hash)) notesCache.set(hash, fetch(`/api/songs/${hash}/notes`).then((r) => (r.ok ? r.json() : null)));
    return notesCache.get(hash);
  },
  forgetNotes(hash) { notesCache.delete(hash); analysisCache.delete(hash); },
  /** Three-band peaks: Uint8Array of [low, mid, high] triples, n samples per bin. */
  peaks(hash, n) {
    const k = `${hash}/${n}`;
    if (!peakCache.has(k)) peakCache.set(k, fetch(`/api/songs/${hash}/peaks/${n}`).then(async (r) => (r.ok ? new Uint8Array(await r.arrayBuffer()) : null)));
    return peakCache.get(k);
  },
  audioUrl: (hash, stem) => `/api/songs/${hash}/audio${stem ? `?stem=${stem}` : ""}`,
  midiUrl: (hash, part) => `/api/songs/${hash}/midi/${part}`,
  make: (hash, what) => post(`/api/songs/${hash}/make/${what}`),
  mixes: () => get("/api/mixes"),
  run: (file) => get(`/api/mixes/run?file=${encodeURIComponent(file)}`),
  source: (file) => fetch(`/api/mixes/source?file=${encodeURIComponent(file)}`).then((r) => (r.ok ? r.text() : "")),
  save: (file, content) => post("/api/mixes/save", { file, content }),
  render: (req) => post("/api/render", req),
  reveal: (loc) => post("/api/reveal", { file: loc.file, line: loc.line, col: loc.col }),
  overrides: () => get("/api/overrides"),
  saveOverrides: (o) => post("/api/overrides", o),
};

/** One WebSocket to the engine, reconnecting. `on(msg)` gets every message; returns { send }. */
export function connect(on) {
  let ws, queue = [], alive = true;
  const open = () => {
    ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    ws.onopen = () => { for (const m of queue) ws.send(m); queue = []; on({ type: "connected" }); };
    ws.onmessage = (e) => { try { on(JSON.parse(e.data)); } catch {} };
    ws.onclose = () => { on({ type: "disconnected" }); if (alive) setTimeout(open, 1500); };
  };
  open();
  return {
    send(msg) { const s = JSON.stringify(msg); if (ws.readyState === 1) ws.send(s); else queue.push(s); },
    close() { alive = false; ws.close(); },
  };
}

/** Small toasts in the corner; returns an updater. */
export function toast(text, { bad = false, ms = 3500 } = {}) {
  let box = document.querySelector(".toasts");
  if (!box) { box = document.createElement("div"); box.className = "toasts"; document.body.append(box); }
  const t = document.createElement("div");
  t.className = "toast" + (bad ? " bad" : "");
  t.textContent = text;
  box.append(t);
  let timer = ms ? setTimeout(() => t.remove(), ms) : 0;
  return {
    set(text, opts = {}) { t.textContent = text; t.classList.toggle("bad", !!opts.bad); if (opts.ms) { clearTimeout(timer); timer = setTimeout(() => t.remove(), opts.ms); } },
    done(ms = 2500) { clearTimeout(timer); timer = setTimeout(() => t.remove(), ms); },
  };
}

/** Show engine jobs (renders, stems, MIDI) as toasts. Call with every WS message. */
const jobToasts = new Map();
export function showJob(msg) {
  if (msg.type !== "job") return;
  if (msg.state === "start") jobToasts.set(msg.id, toast(`${msg.label}…`, { ms: 0 }));
  const t = jobToasts.get(msg.id);
  if (!t) return;
  if (msg.state === "progress" && msg.progress) {
    const p = msg.progress;
    const frac = p.total ? ` ${Math.round((100 * p.done) / p.total)} %` : "";
    t.set(`${msg.label}: ${p.step ?? p.event}${p.song ? ` · ${String(p.song).replace(/^songs\//, "")}` : ""}${frac}`);
  }
  if (msg.state === "done") { t.set(`${msg.label}: done in ${(msg.ms / 1000).toFixed(1)} s`); t.done(); jobToasts.delete(msg.id); }
  if (msg.state === "failed") { t.set(`${msg.label}: failed. ${msg.error ?? ""}`, { bad: true, ms: 12000 }); jobToasts.delete(msg.id); }
}

/** The shared top bar. `here` is this page's id. */
export function topbar(here, extra = "") {
  const pages = [
    ["index", "Options", "/"],
    ["crate", "Crate", "/crate.html"],
    ["arc", "Arc", "/arc.html"],
    ["lab", "Lab", "/lab.html"],
    ["mirror", "Mirror", "/mirror.html"],
    ["brief", "Brief", "/brief.html"],
  ];
  const bar = document.createElement("header");
  bar.className = "topbar";
  bar.innerHTML = `<div class="brand">Mix<span>IDE</span></div><nav>${pages.map(([id, label, href]) => `<a href="${href}" class="${id === here ? "here" : ""}">${label}</a>`).join("")}</nav><div class="spacer"></div>${extra}`;
  document.body.prepend(bar);
  return bar;
}

export const fmtTime = (s) => {
  if (!isFinite(s)) return "–";
  const m = Math.floor(s / 60), r = s - m * 60;
  return `${m}:${r < 10 ? "0" : ""}${r.toFixed(1)}`;
};
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
