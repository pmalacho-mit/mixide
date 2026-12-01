// Mirror: the mix file, mirrored live. See index.html for what this option is for.
// Reads a RunResult (packages/core/src/resolved.ts) from the engine, re-run on every save.
import { api, topbar, connect, showJob, toast, fmtTime, esc } from "/lib/api.js";
import { audioGate, onAudioEnabled, Player } from "/lib/audio.js";
import { View, fitCanvas, drawWave, peaksFor, interp } from "/lib/wave.js";
import { ident, highlight } from "/lib/codegen.js";

topbar("mirror");
audioGate();
const params = new URLSearchParams(location.search);
const FIXTURE = params.has("fixture");

const LANE_H = 104, RULER_H = 30, BUS_H = 30;
const player = new Player();
const view = new View({ t0: -2, spp: 0.1 });
let run = null, exp = null, lanes = [], source = "", lineNodes = new Map(), byId = new Map();
let sel = null, hover = null, cursor = 0, renderUrl = null, renderKey = null, hitLines = new Set();
const songInfo = new Map(), songVar = new Map();
const notes = [];   // listening notes on the mix: { t, lane, ref, text }
// What plays, in the mix's time: an export from 0; a preview's render starts at its `from`;
// a node on its own has no place in the mix (NaN: no playhead on the timeline).
let playOffset = 0, playingWhat = null;
const mixPos = () => player.pos() + playOffset;
// The editor (the MixIDE extension) through the engine: follow its cursor, play what it asks.
let followEditor = params.get("follow") !== "0", pendingEditor = null;

const ws = FIXTURE ? null : connect((m) => {
  showJob(m);
  if (m.type === "connected") {
    // say who this is, and resubscribe after a reconnect (the engine keeps no state across them)
    ws.send({ type: "hello", role: "page", name: "mirror" });
    if (audioOn) ws.send({ type: "audio", enabled: true });
    if (current()) ws.send({ type: "subscribe", file: current() });
  }
  // every run (including one caused by a save) comes with a fresh read of the source text
  if (m.type === "run" && m.file === current()) api.source(m.file).then((src) => { source = src; accept(m.result); runPending(); });
  if (m.type === "mixes-changed") listFiles(false);
  if (m.type === "select" && followEditor) fromEditor({ kind: "select", file: m.file, line: m.line });
  if (m.type === "play") fromEditor({ kind: "play", ...m });
  if (m.type === "stop") player.stop();
});
let audioOn = false;
onAudioEnabled(() => { audioOn = true; ws?.send({ type: "audio", enabled: true }); });
window.addEventListener("focus", () => ws?.send({ type: "focus" }));
document.getElementById("follow").checked = followEditor;
document.getElementById("follow").onchange = (e) => { followEditor = e.target.checked; };

/** Something the editor asked for: done now if its file is shown, else after opening it. */
function fromEditor(req) {
  if (req.file && req.file !== current()) {
    if (![...document.getElementById("file").options].some((o) => o.value === req.file)) return;
    pendingEditor = req;
    document.getElementById("file").value = req.file;
    open(req.file);
    return;
  }
  pendingEditor = req;
  if (run && run.file === req.file) runPending();
}
function runPending() {
  const req = pendingEditor;
  if (!req || !run || run.file !== req.file) return;
  pendingEditor = null;
  if (req.kind === "select") selectLine(req.line);
  if (req.kind === "play") {
    if (req.nodeId !== undefined) playNode(req.nodeId);
    else if (req.preview !== undefined) { const p = run.previews.find((x) => x.name === req.preview); if (p) playPreview(p, req.from ?? 0); }
    else {
      const es = document.getElementById("export");
      if (req.export && [...es.options].some((o) => o.value === req.export) && es.value !== req.export) { es.value = req.export; pickExport(false); }
      play(req.from ?? 0);
    }
  }
}
/** The editor's cursor: select what that line made, as clicking the line here does. */
function selectLine(no) {
  if (!lineNodes.has(no)) return;
  sel = null; hitLines = new Set([no]);
  renderSel(); drawCode(); draw(); highlightLine(no);
}
// the playhead, for the editor's "playing" highlight
let lastSent = null;
setInterval(() => {
  if (!ws || !run) return;
  const playing = player.playing;
  if (!playing && lastSent === false) return;
  lastSent = playing;
  ws.send({ type: "playhead", file: run.file, what: playingWhat, t: player.pos(), playing });
}, 150);
const current = () => document.getElementById("file").value;

// ── loading ─────────────────────────────────────────────────────────────────
async function listFiles(first = true) {
  const sel = document.getElementById("file");
  if (FIXTURE) { sel.innerHTML = `<option>mixes/fixture-transition.ts (fixture)</option>`; return; }
  const mixes = await api.mixes();
  const want = params.get("file") ?? (first ? mixes[0]?.file : current());
  sel.innerHTML = mixes.map((m) => `<option value="${esc(m.file)}" ${m.file === want ? "selected" : ""}>${esc(m.file)}</option>`).join("");
  if (first && want) open(want);
}
document.getElementById("file").onchange = (e) => open(e.target.value);

async function open(file) {
  history.replaceState(null, "", `?file=${encodeURIComponent(file)}`);
  setStatus("Running…");
  ws.send({ type: "subscribe", file });     // the engine answers with a run, and again on every save
}

function accept(result) {
  const shown = result.ok ? result : result.lastGood;
  const diags = [...(result.diagnostics ?? []), ...(result.error ? [result.error] : [])];
  if (!result.ok) setStatus(`<span class="bad">✕ ${esc(result.error?.message ?? "did not run")}</span>${result.lastGood ? ' <span class="muted">(showing the last good run)</span>' : ""}`);
  else setStatus(`<span class="ok">✓</span> ran in ${result.ms ?? "?"} ms · ${result.nodes.length} nodes · ${result.exports.length} export${result.exports.length === 1 ? "" : "s"}`);
  if (result.source) source = result.source;
  if (!shown) { run = null; renderBelow(diags); drawCode(); draw(); return; }
  const first = !run || run.file !== shown.file;
  run = shown;
  byId = new Map(run.nodes.map((n) => [n.id, n]));
  // each song's bars (for references in the song's own numbering, always valid) and its variable name
  for (const [path, ref] of Object.entries(run.songs)) {
    if (!songInfo.has(path)) songInfo.set(path, api.analysis(ref.hash).then((a) => ({ a, barTimes: a.grid.barStarts.map((i) => a.grid.beats[i]) })).catch(() => null));
    const fileNode = run.nodes.find((n) => n.kind === "file" && n.path === path);
    songVar.set(path, fileNode?.name ?? ident(path.split("/").pop()));
  }
  lineNodes = new Map();
  const base = (f) => String(f).split("/").pop();
  for (const n of run.nodes) for (const l of n.stack ?? []) if (base(l.file) === base(run.file)) {
    if (!lineNodes.has(l.line)) lineNodes.set(l.line, new Set());
    lineNodes.get(l.line).add(n.id);
  }
  const es = document.getElementById("export");
  const keep = es.value;
  es.innerHTML = run.exports.map((e) => `<option value="${esc(e.name)}">${e.name === "default" ? "default export" : `export ${esc(e.name)}`}</option>`).join("");
  if (run.exports.some((e) => e.name === keep)) es.value = keep;
  pickExport(first);
  renderBelow(diags);
  drawCode();
}
document.getElementById("export").onchange = () => pickExport(true);

function pickExport(fit) {
  exp = run.exports.find((e) => e.name === document.getElementById("export").value) ?? run.exports[0];
  lanes = [];
  if (exp) collect(exp.timeline.root, []);
  const key = JSON.stringify(exp?.timeline ?? null).length + ":" + (exp?.name ?? "");
  if (key !== renderKey) { renderUrl = null; renderKey = key; }
  const box = document.getElementById("tlbox");
  document.getElementById("tl").style.height = `${RULER_H + lanes.reduce((h, l) => h + (l.bus ? BUS_H : LANE_H), 0) + 10}px`;
  if (fit && exp) view.fit(-1, exp.timeline.seconds + 1, box.getBoundingClientRect().width);
  draw();
}

/** Lanes: one per distinct laneNodeId, in order of appearance; a bus lane where a mix has its own controls. */
function collect(item, buses) {
  if (item.kind === "bus") {
    const hasControls = item.controls.gain.points.length || item.controls.effects.length;
    if (hasControls) lanes.push({ bus: item, label: labelOf(item.nodeId) || item.arrangement });
    for (const it of item.items) collect(it, [...buses, item]);
    return;
  }
  let lane = lanes.find((l) => l.id === item.laneNodeId);
  if (!lane) { lane = { id: item.laneNodeId, clips: [], label: labelOf(item.laneNodeId) || ident(item.song.split("/").pop()), song: item.song }; lanes.push(lane); }
  lane.clips.push(item);
}
function labelOf(id) {
  // the nearest name: the node's own variable, or the closest named node it was built from
  let n = byId.get(id), hops = 0;
  while (n && hops++ < 40) {
    if (n.name) return n.name;
    const next = n.of ?? (n.parts ?? n.layers)?.[0];
    n = next !== undefined ? byId.get(next) : null;
  }
  return null;
}

// ── evaluating curves for drawing ───────────────────────────────────────────
function valueAt(curve, start, t) {
  let pt = start, pv = curve.neutral;
  for (const p of curve.points) {
    if (t < p.t) {
      if (p.shape === "jump") return pv;
      let f = (t - pt) / Math.max(1e-9, p.t - pt);
      if (p.shape === "smooth") f = f * f * (3 - 2 * f);
      if (p.shape === "exp" && pv > 0 && p.value > 0) return pv * (p.value / pv) ** f;
      return pv + (p.value - pv) * f;
    }
    pt = p.t; pv = p.value;
  }
  return pv;
}
const dbToLin = (db) => (db <= -60 ? 0 : 10 ** (db / 20));
function bandsOf(clip, t) {
  let lo = 1, mid = 1, hi = 1;
  for (const fx of clip.controls.effects) {
    const c = fx.controls;
    if (fx.kind === "eq3") { lo *= dbToLin(valueAt(c.low, clip.start, t)); mid *= dbToLin(valueAt(c.mid, clip.start, t)); hi *= dbToLin(valueAt(c.high, clip.start, t)); }
    if (fx.kind === "highpass") { const f = valueAt(c.cutoff, clip.start, t); if (f > 30) lo *= Math.max(0.03, 1 - Math.log10(f / 30) / Math.log10(400 / 30)); if (f > 300) mid *= Math.max(0.05, 1 - Math.log10(f / 300) / Math.log10(4000 / 300)); }
    if (fx.kind === "lowpass") { const f = valueAt(c.cutoff, clip.start, t); if (f < 12000) hi *= Math.max(0.03, Math.log10(f / 2000) / Math.log10(12000 / 2000)); if (f < 2000) mid *= Math.max(0.05, Math.log10(f / 200) / Math.log10(2000 / 200)); }
    if (fx.kind === "volume") { const g = dbToLin(valueAt(c.db, clip.start, t)); lo *= g; mid *= g; hi *= g; }
  }
  return [Math.max(0, lo), Math.max(0, mid), Math.max(0, hi)];
}

// ── drawing ──────────────────────────────────────────────────────────────────
let pending = false;
function draw() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(async () => { pending = false; await drawTimeline(); });
}

async function drawTimeline() {
  const c = document.getElementById("tl");
  const { g, w, h } = fitCanvas(c);
  if (!exp) { g.fillStyle = "#8d919a"; g.font = "14px system-ui"; g.fillText(run ? "This file exports nothing playable." : "Waiting for the mix file to run…", 20, 40); return; }
  // ruler
  g.fillStyle = "#15171c"; g.fillRect(0, 0, w, RULER_H);
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => s / view.spp > 70) ?? 600;
  g.font = "11px ui-monospace, monospace";
  for (let t = Math.floor(view.t0 / step) * step; t < view.t(w); t += step) {
    const x = view.x(t);
    g.fillStyle = "#ffffff30"; g.fillRect(Math.round(x), RULER_H - 8, 1, 8);
    g.fillStyle = "#8d919a"; g.fillText(fmtTime(t).replace(/\.0$/, ""), x + 3, 13);
  }
  // preview bookmarks
  for (const p of run.previews ?? []) {
    if (p.from === undefined) continue;
    const pl = previewPlacement(p);
    if (!pl) continue;
    const x0 = view.x(pl.from), x1 = view.x(pl.to);
    g.fillStyle = "#c8a6ff33"; g.fillRect(x0, RULER_H - 10, x1 - x0, 10);
    g.fillStyle = "#c8a6ff"; g.fillText(`▸ ${p.name}`, x0 + 3, RULER_H - 13);
  }
  let y = RULER_H;
  for (const lane of lanes) {
    if (lane.bus) { drawBusLane(g, w, y, lane); y += BUS_H; continue; }
    await drawLane(g, w, y, lane);
    y += LANE_H;
  }
  // cursor and playhead
  g.fillStyle = "#ffffff70"; g.fillRect(Math.round(view.x(cursor)), 0, 1, h);
  if (player.playing && Number.isFinite(playOffset)) { g.fillStyle = "#fff"; g.fillRect(Math.round(view.x(mixPos())), 0, 2, h); }
  if (hover && isFinite(hover.t)) { g.fillStyle = "#ffffff40"; g.fillRect(Math.round(view.x(hover.t)), RULER_H, 1, h - RULER_H); }
}

async function drawLane(g, w, y, lane) {
  const selected = sel?.lane === lane.id, hit = lane.clips.some((cl) => cl.chain.some((id) => hitIds().has(id)));
  g.fillStyle = selected ? "#1c2333" : hit ? "#22192e" : "#0f1014";
  g.fillRect(0, y, w, LANE_H - 2);
  const mid = y + 16 + (LANE_H - 22) / 2, half = (LANE_H - 26) / 2;
  const song = run.songs[lane.song];
  for (const clip of lane.clips) {
    const x0 = Math.max(0, Math.floor(view.x(clip.start))), x1 = Math.min(w, Math.ceil(view.x(clip.end)));
    if (x1 <= 0 || x0 >= w) continue;
    g.fillStyle = "#ffffff06"; g.fillRect(x0, y + 14, x1 - x0, LANE_H - 18);
    // pickup before bar 1
    if (clip.pickupUntil !== undefined && clip.pickupUntil > clip.start) {
      const px = view.x(clip.pickupUntil);
      g.fillStyle = "#c8a6ff14"; g.fillRect(x0, y + 14, Math.max(0, px - x0), LANE_H - 18);
      g.fillStyle = "#c8a6ff"; g.font = "10px system-ui"; if (px - x0 > 40) g.fillText("pickup", x0 + 3, y + LANE_H - 8);
    }
    const wave = song ? await peaksFor(song.hash, view.spp) : null;
    drawWave(g, wave, {
      x0, x1, yMid: mid, half,
      songAt: (x) => { const t = view.t(x); return t >= clip.start && t <= clip.audioEnd ? interp(clip.map, t) : NaN; },
      gain: (x) => dbToLin(valueAt(clip.controls.gain, clip.start, view.t(x))),
      bands: (x) => bandsOf(clip, view.t(x)),
    });
    // bars in this source's own numbering
    g.font = "10px ui-monospace, monospace";
    const every = view.spp < 0.02 ? 1 : view.spp < 0.06 ? 4 : view.spp < 0.2 ? 8 : 16;
    for (const b of clip.bars) {
      const x = Math.round(view.x(b.t));
      if (x < x0 || x > x1) continue;
      const phrase = (b.bar - 1) % 8 === 0;
      g.fillStyle = phrase ? "#8fb3ff55" : "#ffffff1a"; g.fillRect(x, y + 14, 1, LANE_H - 18);
      if ((b.bar - 1) % every === 0) { g.fillStyle = phrase ? "#8fb3ff" : "#9a9ea6"; g.fillText(String(b.bar), x + 2, y + 24); }
    }
    if (view.spp < 0.012) for (const t of clip.beats) { const x = view.x(t); if (x >= x0 && x <= x1) { g.fillStyle = "#ffffff12"; g.fillRect(Math.round(x), y + 26, 1, LANE_H - 30); } }
    // curves: gain in dB (top of lane = 0 dB, bottom = -60), and every effect control
    const top = y + 30, span = LANE_H - 42;
    const curveLine = (curve, colour, toY, dash = [], label = "") => {
      if (!curve.points.length) return;
      g.save(); g.setLineDash(dash); g.strokeStyle = colour; g.lineWidth = 1.5; g.beginPath();
      for (let x = x0; x <= x1; x += 2) { const v = valueAt(curve, clip.start, view.t(x)); const yy = toY(v); x === x0 ? g.moveTo(x, yy) : g.lineTo(x, yy); }
      g.stroke(); g.restore();
      const lx = view.x(curve.points[0].t);
      if (label && lx >= x0 && lx < x1 - 30) { g.fillStyle = colour; g.font = "10px ui-monospace, monospace"; g.fillText(label, lx + 3, toY(curve.points[0].value) + (curve.points[0].value < -30 ? -4 : 11)); }
    };
    const dbY = (v) => top + (Math.min(60, Math.max(0, -v)) / 60) * span;
    curveLine(clip.controls.gain, "#ffffffcc", dbY, [], "gain");
    for (const fx of clip.controls.effects) {
      for (const [name, curve] of Object.entries(fx.controls)) {
        const colour = fx.kind === "eq3" ? { low: "#ff5d3a", mid: "#f6c453", high: "#59c8f5" }[name] ?? "#c8a6ff" : "#c8a6ff";
        const toY = name === "cutoff" ? (v) => top + span - (Math.log10(Math.max(20, v) / 20) / 3) * span : ["mix", "feedback"].includes(name) ? (v) => top + span - v * span : dbY;
        curveLine(curve, colour, toY, [4, 3], `${fx.name}.${name}`);
      }
    }
    if (clip.controls.pitch.points.length) { g.fillStyle = "#c8a6ff"; g.font = "10px ui-monospace"; g.fillText(`pitch ${valueAt(clip.controls.pitch, clip.start, clip.start + 0.01) >= 0 ? "+" : ""}${valueAt(clip.controls.pitch, clip.start, Math.min(clip.end, view.t(x1) - 0.01)).toFixed(1)} st`, x0 + 4, y + LANE_H - 8); }
    if (clip.audioEnd < clip.end) { const xa = view.x(clip.audioEnd); g.fillStyle = "#ffffff10"; g.fillRect(xa, y + 14, view.x(clip.end) - xa, LANE_H - 18); g.fillStyle = "#8d919a"; g.font = "10px system-ui"; g.fillText("extended", xa + 3, y + LANE_H - 8); }
    g.strokeStyle = selected ? "#8fb3ff" : "#343944"; g.lineWidth = 1; g.strokeRect(x0 + 0.5, y + 14.5, x1 - x0 - 1, LANE_H - 19);
  }
  // label
  g.font = "600 12px system-ui";
  const label = `${lane.label}`, sub = lane.song.replace(/^songs\//, "");
  const tw = Math.max(g.measureText(label).width, 0);
  g.fillStyle = "#0d0e11cc"; g.fillRect(4, y + 1, tw + 12, 13);
  g.fillStyle = selected ? "#8fb3ff" : "#e9e7e2"; g.fillText(label, 10, y + 11);
  g.font = "11px system-ui"; g.fillStyle = "#5b606a"; g.fillText(sub, tw + 22, y + 11);
}

function drawBusLane(g, w, y, lane) {
  const b = lane.bus;
  g.fillStyle = "#121318"; g.fillRect(0, y, w, BUS_H - 2);
  g.fillStyle = "#8d919a"; g.font = "11px system-ui"; g.fillText(`${lane.label} (on the whole ${b.arrangement} mix)`, 8, y + 12);
  const x0 = Math.max(0, view.x(b.start)), x1 = Math.min(w, view.x(b.end));
  g.strokeStyle = "#ffffffaa"; g.beginPath();
  for (let x = x0; x <= x1; x += 2) { const v = valueAt(b.controls.gain, b.start, view.t(x)); const yy = y + 4 + (Math.min(60, -v) / 60) * (BUS_H - 8); x === x0 ? g.moveTo(x, yy) : g.lineTo(x, yy); }
  g.stroke();
}

/** Where a preview's range sits in the current export, if its node plays there. */
function previewPlacement(p) {
  for (const lane of lanes) for (const clip of lane.clips) {
    if (!clip.chain.includes(p.nodeId)) continue;
    // the preview's own timeline maps its node's song time; find the same song times in this clip
    const pc = findClips(p.timeline.root)[0];
    if (!pc || p.from === undefined) return null;
    const sFrom = interp(pc.map, p.from), sTo = interp(pc.map, p.to ?? p.timeline.seconds);
    const inv = clip.map.map(([m, s]) => [s, m]);
    const a = interp(inv, sFrom), b = interp(inv, sTo);
    if (isFinite(a) && isFinite(b)) return { from: a, to: b };
  }
  return null;
}
const findClips = (it) => (it.kind === "clip" ? [it] : it.items.flatMap(findClips));

// ── what is under the pointer ───────────────────────────────────────────────
function laneAt(yy) {
  let y = RULER_H;
  for (const lane of lanes) { const hgt = lane.bus ? BUS_H : LANE_H; if (yy >= y && yy < y + hgt) return lane; y += hgt; }
  return null;
}
function placeIn(lane, t) {
  const clip = lane?.clips?.find((cl) => t >= cl.start && t <= cl.end);
  if (!clip) return null;
  let bar = null;
  for (const b of clip.bars) if (b.t <= t + 1e-6) bar = b;
  const inPickup = clip.pickupUntil !== undefined && t < clip.pickupUntil;
  let beat = null;
  if (bar) { beat = 1; for (const bt of clip.beats) if (bt > bar.t + 1e-6 && bt <= t + 1e-6) beat++; }
  return { clip, bar: inPickup ? null : bar?.bar ?? null, beat, songT: interp(clip.map, t) };
}

const tl = document.getElementById("tl");
view.attach(tl, {
  async onHover(t, e) {
    if (!isFinite(t)) { hover = null; draw(); return; }
    const r = tl.getBoundingClientRect();
    const lane = laneAt(e.clientY - r.top);
    hover = { t, lane };
    const pl = lane && !lane.bus ? placeIn(lane, t) : null;
    const el = document.getElementById("hover");
    if (pl) {
      // the song's own bar under the pointer: a reference that resolves anywhere the song is used
      const info = await songInfo.get(pl.clip.song);
      let songBar = null, songBeat = null;
      if (info) {
        for (let i = 0; i < info.barTimes.length; i++) if (info.barTimes[i] <= pl.songT + 1e-3) songBar = i + 1;
        if (songBar) { const g = info.a.grid, i0 = g.barStarts[songBar - 1], i1 = g.barStarts[songBar] ?? g.beats.length; songBeat = 1; for (let i = i0 + 1; i < i1 && g.beats[i] <= pl.songT + 1e-3; i++) songBeat++; }
      }
      const v = songVar.get(pl.clip.song) ?? "song";
      const ref = songBar ? `${v}.bar(${songBar})` : `${v}.start`;
      el.innerHTML = `<code>${esc(ref)}</code>${songBar ? ` <span class="muted">beat ${songBeat}</span>` : ' <span class="muted">(pickup)</span>'}
        <br><span class="muted">${pl.bar ? `bar ${pl.bar} of ${esc(lane.label)}'s lane · ` : ""}mix ${fmtTime(t)} · song ${fmtTime(pl.songT)}</span>`;
      hover.ref = ref;
    } else el.innerHTML = `<span class="muted">mix ${fmtTime(t)}</span>`;
    draw();
  },
  onClick(t, e) {
    cursor = t;
    const r = tl.getBoundingClientRect();
    const lane = laneAt(e.clientY - r.top);
    if (lane && !lane.bus) select({ lane: lane.id, node: lane.id });
    else if (lane?.bus) select({ node: lane.bus.nodeId });
    if (e.detail === 2) play(t);
    if (e.shiftKey && lane && !lane.bus) addNote(t, lane);
    if (hover?.ref && (e.metaKey || e.altKey)) { navigator.clipboard?.writeText(hover.ref); toast(`Copied ${hover.ref}`); }
    draw();
  },
});
view.on(draw);

// ── selection: the top-down history of a lane, and ground-up from code lines ─
function select(s) { sel = s; hitLines = new Set(); renderSel(); drawCode(); draw(); }
function hitIds() {
  const ids = new Set();
  for (const l of hitLines) for (const id of lineNodes.get(l) ?? []) ids.add(id);
  return ids;
}

function renderSel() {
  const el = document.getElementById("sel");
  if (hitLines.size) {
    const [line] = hitLines;
    const ids = [...(lineNodes.get(line) ?? [])];
    // ground up: every node made at this line, grouped by the lane it ended up in
    const groups = new Map();
    for (const id of ids) {
      const lane = lanes.find((l) => !l.bus && l.clips.some((c) => c.chain.includes(id)));
      const key = lane ? lane.label : "not played by this export";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(byId.get(id));
    }
    el.innerHTML = `<h3>Line ${line}: ${ids.length} node${ids.length === 1 ? "" : "s"}</h3>` + [...groups].map(([k, ns]) => `<div class="muted" style="font-size:12px;margin-top:6px">${esc(k)}</div><div class="hist">${ns.map(stepHtml).join("")}</div>`).join("");
    wireSteps(el);
    return;
  }
  if (!sel) { el.innerHTML = '<div class="muted" style="font-size:13px">Click a lane to see the steps it was built from, or a line of code to see everything it made.</div>'; return; }
  const lane = lanes.find((l) => l.id === sel.lane);
  const chain = lane ? lane.clips[0].chain : [sel.node];
  el.innerHTML = `<h3>${esc(lane?.label ?? byId.get(sel.node)?.kind ?? "")}</h3><div class="muted" style="font-size:12px">Built from, newest first:</div><div class="hist">${chain.map((id) => stepHtml(byId.get(id))).join("")}</div>`;
  wireSteps(el);
}
function stepHtml(n) {
  if (!n) return "";
  const ctl = n.control === undefined ? null : typeof n.control === "string" ? n.control : `${n.control.effect}.${n.control.control}`;
  const what = n.kind === "keyframe" && ctl ? `${ctl}(${n.value ?? ""})` : n.kind;
  return `<div class="step" data-id="${n.id}"><span class="faint mono">${n.id}</span><span><span class="k">${esc(what)}</span>${n.name ? ` <span class="muted">${esc(n.name)}</span>` : ""}</span><span class="loc" data-line="${n.loc.line}" data-col="${n.loc.col}" data-file="${esc(n.loc.file)}" title="Reveal in the editor">${n.loc.line}:${n.loc.col}</span><button class="ghost" data-play="${n.id}" title="Play this step on its own" style="padding:0 6px">▶</button></div>`;
}
function wireSteps(el) {
  for (const s of el.querySelectorAll(".loc")) s.onclick = () => { reveal({ file: s.dataset.file, line: +s.dataset.line, col: +s.dataset.col }); highlightLine(+s.dataset.line); };
  for (const b of el.querySelectorAll("[data-play]")) b.onclick = () => playNode(+b.dataset.play);
}
function reveal(loc) {
  if (FIXTURE) { toast(`Would reveal ${loc.file}:${loc.line}:${loc.col} in the editor`); return; }
  api.reveal(loc).then((r) => toast(r?.via === "editor" ? `Revealed ${String(loc.file).split("/").pop()}:${loc.line} in the editor` : `Asked the editor to open ${String(loc.file).split("/").pop()}:${loc.line} (the MixIDE extension is not connected, so this goes through the editor's command line and can take a while)`)).catch((e) => toast(e.message, { bad: true }));
}

// ── the code, with what each line made ──────────────────────────────────────
function drawCode() {
  const el = document.getElementById("code");
  if (!source) { el.innerHTML = '<div class="empty">The source appears here.</div>'; return; }
  const selLines = new Set();
  if (sel) {
    const lane = lanes.find((l) => l.id === sel.lane);
    for (const id of lane ? lane.clips[0].chain : [sel.node]) for (const l of byId.get(id)?.stack ?? []) selLines.add(l.line);
  }
  const lines = highlight(source).split("\n");
  el.innerHTML = lines.map((html, i) => {
    const no = i + 1, made = lineNodes.get(no)?.size ?? 0;
    return `<div class="ln ${hitLines.has(no) ? "hit" : ""} ${selLines.has(no) ? "sel" : ""}" data-line="${no}"><span class="no">${no}</span><span class="dot" title="${made} node${made === 1 ? "" : "s"} made here">${made ? "●" : ""}</span><span>${html || " "}</span></div>`;
  }).join("");
  for (const ln of el.querySelectorAll(".ln")) ln.onclick = () => {
    const no = +ln.dataset.line;
    if (!lineNodes.has(no)) return;
    sel = null; hitLines = new Set([no]);
    renderSel(); drawCode(); draw();
  };
}
function highlightLine(no) {
  const el = document.querySelector(`.ln[data-line="${no}"]`);
  el?.scrollIntoView({ block: "center", behavior: "smooth" });
}

// ── below the timeline: bookmarks, unplayed nodes, diagnostics ──────────────
let lastDiags = [];
function renderBelow(diags = []) {
  lastDiags = diags;
  const el = document.getElementById("below");
  let html = "";
  html += `<div class="row"><h3>Listening notes</h3><span class="muted" style="font-size:12px">${notes.length ? "" : "<kbd>⇧</kbd>-click a lane, or press <kbd>N</kbd> while it plays, to note something; then copy a revision request for your language model."}</span>${notes.length ? '<button id="copyReq" class="primary" style="padding:2px 10px">Copy revision request</button>' : ""}</div>`;
  html += notes.map((n, i) => `<div class="row" style="gap:6px"><span class="mono muted">${fmtTime(n.t)}</span>${n.ref ? `<code style="color:var(--accent-2)">${esc(n.ref)}</code>` : ""}<input class="note-in" data-i="${i}" type="text" value="${esc(n.text)}" placeholder="what is wrong, or what you want here" style="flex:1;min-width:200px"><button class="ghost" data-del-note="${i}">✕</button></div>`).join("");
  for (const d of diags) html += `<div class="diag ${d.severity}">${esc(d.message)}${d.loc ? ` <span class="loc mono" style="cursor:pointer;text-decoration:underline" data-line="${d.loc.line}" data-col="${d.loc.col}" data-file="${esc(d.loc.file)}">${d.loc.line}:${d.loc.col}</span>` : ""}</div>`;
  if (run?.previews?.length) html += `<div class="row"><h3>Bookmarks</h3>${run.previews.map((p, i) => `<span class="chip" data-preview="${i}">▶ ${esc(p.name)}</span>`).join("")}</div>`;
  if (run) {
    const played = new Set();
    for (const e of run.exports) for (const c of findClips(e.timeline.root)) c.chain.forEach((id) => played.add(id));
    const named = run.nodes.filter((n) => n.name && !played.has(n.id));
    if (named.length) html += `<div class="row"><h3>Made but not played</h3>${named.map((n) => `<span class="chip" data-node="${n.id}" title="${n.kind} at line ${n.loc.line}">${esc(n.name)}</span>`).join("")}<span class="muted" style="font-size:12px">rulers and experiments; click to hear one</span></div>`;
  }
  el.innerHTML = html || '<span class="muted" style="font-size:12px">No diagnostics.</span>';
  for (const s of el.querySelectorAll(".loc")) s.onclick = () => reveal({ file: s.dataset.file, line: +s.dataset.line, col: +s.dataset.col });
  for (const s of el.querySelectorAll("[data-preview]")) s.onclick = () => playPreview(run.previews[+s.dataset.preview]);
  for (const s of el.querySelectorAll("[data-node]")) s.onclick = () => playNode(+s.dataset.node);
  for (const inp of el.querySelectorAll(".note-in")) inp.oninput = () => (notes[+inp.dataset.i].text = inp.value);
  for (const b of el.querySelectorAll("[data-del-note]")) b.onclick = () => { notes.splice(+b.dataset.delNote, 1); renderBelow(lastDiags); };
  el.querySelector("#copyReq")?.addEventListener("click", () => { navigator.clipboard?.writeText(revisionRequest()); toast("Copied the revision request."); });
}

// ── playing ─────────────────────────────────────────────────────────────────
async function renderNow(req) {
  if (FIXTURE) return api.render({ timeline: req.timeline ?? exp.timeline, songs: run.songs });
  return api.render({ file: run.file, ...req });
}
async function play(from = cursor) {
  if (!exp) return;
  try {
    if (!renderUrl) { setStatus("Rendering…"); const r = await renderNow({ export: exp.name, timeline: exp.timeline }); renderUrl = r.url; setStatus(`<span class="ok">✓</span> rendered${r.cached ? " (cached)" : r.ms ? ` in ${(r.ms / 1000).toFixed(1)} s` : ""}`); }
    playOffset = 0; playingWhat = { kind: "export", name: exp.name };
    await player.play(renderUrl, Math.max(0, from));
  } catch (e) { setStatus(""); toast(`Could not render: ${e.message}`, { bad: true, ms: 10000 }); }
}
async function playNode(id) {
  try {
    toast(`Rendering node ${id}…`);
    const r = await renderNow({ nodeId: id });
    playOffset = NaN; playingWhat = { kind: "node", nodeId: id };
    await player.play(r.url, 0);
  } catch (e) { toast(`Could not render node ${id}: ${e.message}`, { bad: true, ms: 10000 }); }
}
async function playPreview(p, from = 0) {
  try {
    const r = await renderNow({ preview: p.name, timeline: p.timeline });
    // the render is the bookmarked range only: its time 0 is the preview's `from`
    playOffset = p.from ?? 0; playingWhat = { kind: "preview", name: p.name };
    await player.play(r.url, from);
  } catch (e) { toast(`Could not render ${p.name}: ${e.message}`, { bad: true, ms: 10000 }); }
}
player.on(() => {
  const w = tl.getBoundingClientRect().width;
  if (player.playing && Number.isFinite(playOffset)) { const t = mixPos(); if (view.x(t) > w * 0.9 || view.x(t) < 0) view.set(t - w * 0.1 * view.spp); }
  draw();
});
document.getElementById("play").onclick = () => play(cursor);
document.getElementById("stop").onclick = () => player.stop();
document.getElementById("fit").onclick = () => exp && view.fit(-1, exp.timeline.seconds + 1, tl.getBoundingClientRect().width);
document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, select, textarea")) return;
  if (e.code === "Space") { e.preventDefault(); player.playing ? player.stop() : play(cursor); }
  if ((e.key === "n" || e.key === "N") && exp) {
    const t = player.playing && Number.isFinite(playOffset) ? mixPos() : cursor;
    const lane = (hover?.lane && !hover.lane.bus ? hover.lane : null) ?? lanes.find((l) => !l.bus && l.clips.some((c) => t >= c.start && t <= c.end));
    addNote(t, lane);
  }
});

async function addNote(t, lane) {
  let ref = null;
  const pl = lane ? placeIn(lane, t) : null;
  if (pl) {
    const info = await songInfo.get(pl.clip.song);
    let bar = null;
    if (info) for (let i = 0; i < info.barTimes.length; i++) if (info.barTimes[i] <= pl.songT + 1e-3) bar = i + 1;
    ref = bar ? `${songVar.get(pl.clip.song)}.bar(${bar})` : `${songVar.get(pl.clip.song)}.start`;
  }
  notes.push({ t, lane: lane?.label ?? null, ref, text: "" });
  notes.sort((a, b) => a.t - b.t);
  renderBelow(lastDiags);
  document.querySelector(`.note-in[data-i="${notes.findIndex((n) => n.text === "" && n.t === t)}"]`)?.focus();
}

function revisionRequest() {
  const L = [`Revise \`${run.file}\` (${exp.name === "default" ? "the default export" : `export \`${exp.name}\``}). I listened to it in the Mirror; at each place below, the time is in the mix and the reference is the song's own bar.`, ""];
  for (const n of notes) L.push(`- At ${fmtTime(n.t)}${n.lane ? ` in \`${n.lane}\`` : ""}${n.ref ? ` (\`${n.ref}\`)` : ""}: ${n.text.trim() || "(no note)"}`);
  L.push("", "Keep everything else as it is. Follow `packages/core/src/api.ts`; place changes by bars and markers.");
  return L.join("\n");
}
window.addEventListener("resize", draw);
function setStatus(html) { document.getElementById("status").innerHTML = html; }

// ── start ───────────────────────────────────────────────────────────────────
if (FIXTURE) {
  const { fixtureRun } = await import("/test/fixture-run.js");
  listFiles();
  accept(await fixtureRun(api));
} else listFiles(true);
renderSel();
