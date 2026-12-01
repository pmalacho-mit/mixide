// Crate: prepare one song at a time. See index.html for what this option is for.
import { api, topbar, connect, showJob, toast, fmtTime, esc } from "/lib/api.js";
import { audioGate, Player, Clicker, playChord } from "/lib/audio.js";
import { View, fitCanvas, drawWave, peaksFor, interp } from "/lib/wave.js";
import { camelot, camelotColor, keyOfProfile, NOTES, keyRelation } from "/lib/music.js";
import { ident } from "/lib/codegen.js";

topbar("crate");
audioGate();
const ws = connect((m) => {
  showJob(m);
  if (m.type === "songs-changed") refreshList();
});

const player = new Player();
const clicker = new Clicker(player);
const PART_COLOURS = { bass: "#ff8f6b", other: "#f6c453", vocals: "#c8a6ff", mix: "#8d919a" };
let songs = [], cur = null, overrides = {};

// ── song list ────────────────────────────────────────────────────────────────
async function refreshList() {
  songs = await api.songs();
  overrides = await api.overrides().catch(() => ({}));
  renderList();
}
function renderList() {
  const q = document.getElementById("filter").value.toLowerCase();
  document.getElementById("list").innerHTML = songs.filter((s) => s.name.toLowerCase().includes(q)).map((s) => `
    <div class="song ${cur?.song.path === s.path ? "sel" : ""}" data-path="${esc(s.path)}">
      <div class="name" title="${esc(s.name)}">${esc(s.name)}</div>
      <div class="mono muted">${s.bpm ? s.bpm.toFixed(1) : ""}</div>
      <div class="meta">${s.analysed ? `
        <span class="chip solid" style="background:${camelotColor(s.camelot)}">${s.camelot}</span>
        <span class="chip">${s.key}${s.keyAgree === false ? " ?" : ""}</span>
        <span class="chip ${s.steady ? "" : "warn"}" title="beats within 25 ms of one steady grid">${s.steady ? "steady" : "drifts"}</span>
        ${s.tempoCheck && s.tempoCheck.relation !== "same" ? `<span class="chip warn" title="other estimators: ${s.tempoCheck.essentiaBpm} / ${s.tempoCheck.librosaBpm}">${s.tempoCheck.relation}?</span>` : ""}
        ${s.midi ? '<span class="chip">MIDI</span>' : ""}${s.stems ? '<span class="chip">stems</span>' : ""}` : '<span class="chip">not analysed</span>'}
      </div>
    </div>`).join("");
  for (const el of document.querySelectorAll(".song")) el.onclick = () => open(el.dataset.path);
}
document.getElementById("filter").oninput = renderList;

// ── one song ─────────────────────────────────────────────────────────────────
async function open(path) {
  const song = songs.find((s) => s.path === path);
  if (!song?.analysed) { toast("This song has not been analysed yet."); return; }
  history.replaceState(null, "", `?song=${encodeURIComponent(path)}`);
  player.stop();
  const [a, notes] = await Promise.all([api.analysis(song.hash), api.notes(song.hash)]);
  const main = document.getElementById("main");
  main.innerHTML = "";
  main.append(document.getElementById("songview").content.cloneNode(true));
  const grid = a.grid;
  const barTimes = grid.barStarts.map((i) => grid.beats[i]);
  const id = ident(song.name);
  const ov = overrides.songs?.[path] ?? {};
  cur = { song, a, notes, barTimes, id, ov, view: new View({ t0: 0, spp: 0.02, min: 0, max: a.seconds }), stem: "" };
  renderList();

  document.getElementById("title").textContent = song.name;
  document.getElementById("chips").innerHTML = `
    <span class="chip solid" style="background:${camelotColor(a.key.camelot)}">${a.key.camelot}</span>
    <span class="chip">${a.key.key}</span>
    <span class="chip mono">${grid.bpm.toFixed(2)} BPM</span>
    <span class="chip">${fmtTime(a.seconds)}</span>
    <span class="chip">${barTimes.length} bars</span>
    <span class="chip mono" title="the name this song gets in code">${id}</span>`;

  // views: show 16 bars from bar 1 to start with
  const det = document.getElementById("detail");
  const w = det.getBoundingClientRect().width;
  const barLen = barTimes.length > 1 ? barTimes[1] - barTimes[0] : 2;
  cur.view.fit(Math.max(0, barTimes[0] - barLen), barTimes[0] + 15 * barLen, w);
  cur.view.on(draw);
  cur.view.attach(det, { onClick: (t) => seek(t), onHover: (t) => { cur.hover = t; draw(); } });
  document.getElementById("overview").onclick = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = ((e.clientX - r.left) / r.width) * a.seconds;
    cur.view.set(t - (cur.view.spp * r.width) / 2);
    seek(t);
  };

  // transport
  document.getElementById("play").onclick = () => togglePlay();
  const clickBtn = document.getElementById("clicks");
  clickBtn.onclick = () => clickBtn.setAttribute("aria-pressed", clicker.toggle());
  clicker.set(grid.beats, barTimes);
  const follow = document.getElementById("follow");
  follow.onclick = () => follow.setAttribute("aria-pressed", follow.getAttribute("aria-pressed") !== "true");
  const src = document.getElementById("source");
  for (const s of ["vocals", "drums", "bass", "other"]) src.insertAdjacentHTML("beforeend", `<option value="${s}" ${song.stems ? "" : "disabled"}>${s[0].toUpperCase() + s.slice(1)} only</option>`);
  if (!song.stems) src.insertAdjacentHTML("beforeend", `<option value="make">Make stems (about 1.5 min)…</option>`);
  src.onchange = async () => {
    if (src.value === "make") {
      src.value = "";
      await api.make(song.hash, "stems").catch((e) => toast(e.message, { bad: true }));
      await refreshList();
      return open(path);
    }
    const t = player.pos(), was = player.playing;
    cur.stem = src.value;
    player.url = null;
    if (was) player.play(api.audioUrl(song.hash, cur.stem), t);
  };

  renderGrid();
  renderKey();
  renderCues();
  draw();
}

function seek(t) {
  if (!cur) return;
  if (player.playing) player.play(api.audioUrl(cur.song.hash, cur.stem), t);
  else { player.el.src = api.audioUrl(cur.song.hash, cur.stem); player.url = player.el.src; player.el.currentTime = t; player.url = api.audioUrl(cur.song.hash, cur.stem); }
  cur.cursor = t;
  draw();
}
function togglePlay() {
  if (!cur) return;
  if (player.playing) player.stop();
  else player.play(api.audioUrl(cur.song.hash, cur.stem), cur.cursor ?? player.el.currentTime ?? 0);
}
player.on(() => {
  if (!cur) return;
  const t = player.pos();
  cur.cursor = player.playing ? t : cur.cursor;
  document.getElementById("play").textContent = player.playing ? "❚❚ Pause" : "▶ Play";
  const follow = document.getElementById("follow")?.getAttribute("aria-pressed") === "true";
  const v = cur.view, w = document.getElementById("detail").getBoundingClientRect().width;
  if (player.playing && follow && (t > v.t(w * 0.75) || t < v.t0)) v.set(t - w * 0.25 * v.spp);
  else draw();
});

// ── bars and beats in this song's own numbering (bar 1 = first real bar line) ─
function barAt(t) {
  const bt = cur.barTimes;
  if (t < bt[0]) return { bar: null, pickup: true };
  let lo = 0, hi = bt.length - 1;
  while (hi > lo) { const m = (lo + hi + 1) >> 1; if (bt[m] <= t) lo = m; else hi = m - 1; }
  const beats = cur.a.grid.beats, i0 = cur.a.grid.barStarts[lo];
  let beat = 1;
  for (let i = i0 + 1; i < beats.length && beats[i] <= t + 1e-6 && i < (cur.a.grid.barStarts[lo + 1] ?? Infinity); i++) beat++;
  return { bar: lo + 1, beat };
}
function nearestBar(t) {
  let best = 0;
  cur.barTimes.forEach((bt, i) => { if (Math.abs(bt - t) < Math.abs(cur.barTimes[best] - t)) best = i; });
  return best + 1;
}

// ── drawing ──────────────────────────────────────────────────────────────────
let drawPending = false;
function draw() {
  if (drawPending) return;
  drawPending = true;
  requestAnimationFrame(async () => {
    drawPending = false;
    if (!cur) return;
    await Promise.all([drawOverview(), drawDetail()]);
    drawRoll();
    const t = cur.cursor ?? 0, b = barAt(t);
    const pos = document.getElementById("pos");
    if (pos) pos.textContent = `${fmtTime(t)}  ·  ${b.pickup ? (cur.a.grid.bar1 > 0 ? "pickup" : "before bar 1") : `bar ${b.bar}.${b.beat}`}`;
  });
}

async function drawOverview() {
  const c = document.getElementById("overview");
  const { g, w, h } = fitCanvas(c);
  const a = cur.a, S = a.seconds;
  const wave = await peaksFor(cur.song.hash, S / w);
  drawWave(g, wave, { x0: 0, x1: w, yMid: h / 2, half: h / 2 - 4, songAt: (x) => (x / w) * S });
  // every 16 bars
  g.fillStyle = "#ffffff55"; g.font = "10px ui-monospace, monospace";
  cur.barTimes.forEach((t, i) => { if (i % 16 === 0) { const x = (t / S) * w; g.fillRect(x, 0, 1, 8); g.fillText(String(i + 1), x + 2, 9); } });
  for (const [name, c2] of Object.entries(cur.ov.cues ?? {})) { const x = (c2.t / S) * w; g.fillStyle = "#c8a6ff"; g.fillRect(x, 0, 2, h); }
  // the detail's window and the playhead
  const v = cur.view, dw = document.getElementById("detail").getBoundingClientRect().width;
  g.strokeStyle = "#8fb3ff"; g.lineWidth = 1;
  g.strokeRect((v.t0 / S) * w + 0.5, 0.5, Math.max(2, ((dw * v.spp) / S) * w), h - 1);
  g.fillStyle = "#fff"; g.fillRect(((cur.cursor ?? 0) / S) * w, 0, 1, h);
}

async function drawDetail() {
  const c = document.getElementById("detail");
  const { g, w, h } = fitCanvas(c);
  const v = cur.view, a = cur.a, grid = a.grid;
  const wave = await peaksFor(cur.song.hash, v.spp);
  const top = 20, mid = top + (h - top) / 2;
  // the pickup, before bar 1
  const b1 = cur.barTimes[0];
  if (cur.a.grid.bar1 > 0 && v.x(b1) > 0) {   // beats before bar 1: a pickup (not just leading silence)
    g.fillStyle = "#c8a6ff14"; g.fillRect(0, top, Math.min(w, v.x(b1)), h - top);
    g.fillStyle = "#c8a6ff"; g.font = "11px system-ui"; g.fillText("pickup", Math.max(4, Math.min(v.x(b1) - 46, w - 50)), top + 14);
  }
  drawWave(g, wave, { x0: 0, x1: w, yMid: mid, half: (h - top) / 2 - 6, songAt: (x) => { const t = v.t(x); return t >= 0 && t <= a.seconds ? t : NaN; } });
  // beats, bars (numbered), phrases
  g.font = "11px ui-monospace, monospace";
  for (const t of grid.beats) { const x = v.x(t); if (x < -2 || x > w + 2) continue; g.fillStyle = "#ffffff22"; g.fillRect(Math.round(x), top, 1, h - top); }
  cur.barTimes.forEach((t, i) => {
    const x = Math.round(v.x(t));
    if (x < -40 || x > w + 2) return;
    const phrase = i % 8 === 0;
    g.fillStyle = phrase ? "#8fb3ffcc" : "#ffffff66";
    g.fillRect(x, phrase ? 0 : 10, phrase ? 2 : 1, h);
    if (phrase || v.spp < 0.03 || i % 4 === 0) { g.fillStyle = phrase ? "#8fb3ff" : "#c9c9c9"; g.fillText(String(i + 1), x + 3, 12); }
  });
  for (const [name, cue] of Object.entries(cur.ov.cues ?? {})) {
    const x = v.x(cue.t);
    if (x < -60 || x > w) continue;
    g.fillStyle = "#c8a6ff"; g.fillRect(x - 1, 0, 3, h);
    g.fillRect(x, 0, g.measureText(name).width + 10, 16); g.fillStyle = "#0b0d12"; g.fillText(name, x + 5, 12);
  }
  if (isFinite(cur.hover)) { g.fillStyle = "#ffffff55"; g.fillRect(v.x(cur.hover), top, 1, h - top); }
  g.fillStyle = "#fff"; g.fillRect(Math.round(v.x(cur.cursor ?? 0)), 0, 2, h);
}

function drawRoll() {
  const c = document.getElementById("roll");
  const { g, w, h } = fitCanvas(c);
  const v = cur.view;
  if (!cur.notes) {
    g.fillStyle = "#8d919a"; g.font = "13px system-ui";
    g.fillText(cur.song.midi === false ? "No MIDI for this song yet." : "No MIDI for this song yet.", 14, 26);
    if (!cur.makeMidiButton) {
      cur.makeMidiButton = true;
      const b = document.createElement("button");
      b.textContent = "Transcribe notes (MIDI)";
      b.style.cssText = "position:relative;top:-110px;left:14px";
      b.onclick = async () => { b.disabled = true; b.textContent = "Transcribing…"; await api.make(cur.song.hash, "midi").catch((e) => toast(e.message, { bad: true })); api.forgetNotes(cur.song.hash); await refreshList(); open(cur.song.path); };
      c.after(b);
    }
    return;
  }
  const parts = Object.entries(cur.notes.parts).filter(([p]) => p !== "mix");
  let lo = 127, hi = 0;
  for (const [, ns] of parts) for (const n of ns) { lo = Math.min(lo, n[2]); hi = Math.max(hi, n[2]); }
  lo = Math.max(0, lo - 1); hi = Math.min(127, hi + 1);
  const rowH = (h - 4) / Math.max(12, hi - lo + 1);
  // octave lines on C
  for (let p = lo; p <= hi; p++) if (p % 12 === 0) { g.fillStyle = "#ffffff12"; g.fillRect(0, h - 2 - (p - lo + 1) * rowH, w, 1); g.fillStyle = "#5b606a"; g.font = "9px ui-monospace"; g.fillText(`C${p / 12 - 1}`, 2, h - 4 - (p - lo) * rowH); }
  for (const t of cur.barTimes) { const x = v.x(t); if (x >= 0 && x <= w) { g.fillStyle = "#ffffff14"; g.fillRect(Math.round(x), 0, 1, h); } }
  for (const [part, ns] of parts) {
    g.fillStyle = PART_COLOURS[part] ?? "#ccc";
    for (const [t0, t1, p, vel] of ns) {
      const x0 = v.x(t0), x1 = v.x(t1);
      if (x1 < 0 || x0 > w) continue;
      g.globalAlpha = 0.35 + 0.65 * vel;
      g.fillRect(x0, h - 2 - (p - lo + 1) * rowH, Math.max(1.5, x1 - x0), Math.max(1.5, rowH - 0.5));
    }
  }
  g.globalAlpha = 1;
  g.font = "11px system-ui";
  let x = w - 8;
  for (const [part] of parts.slice().reverse()) { const tw = g.measureText(part).width; x -= tw + 18; g.fillStyle = PART_COLOURS[part]; g.fillRect(x, 6, 10, 10); g.fillStyle = "#c9c9c9"; g.fillText(part, x + 14, 15); }
  g.fillStyle = "#fff"; g.fillRect(Math.round(v.x(cur.cursor ?? 0)), 0, 2, h);
}

// ── panels ───────────────────────────────────────────────────────────────────
function renderGrid() {
  const a = cur.a, g = a.grid, tc = a.tempoCheck ?? {};
  const pickup = g.bar1;
  document.getElementById("gridKv").innerHTML = `
    <dt>Tempo</dt><dd>${g.bpm.toFixed(3)} BPM ${g.steady ? '<span class="ok">steady</span>' : '<span class="warn">drifts</span>'}</dd>
    <dt>Fit</dt><dd>${Math.round(100 * g.within25Ms)} % of beats within 25 ms of one grid</dd>
    <dt>Bars</dt><dd>${g.beatsPerBar} beats each · ${cur.barTimes.length} bars</dd>
    <dt>Bar 1</dt><dd>${fmtTime(cur.barTimes[0])}${pickup ? ` · after a ${pickup}-beat pickup` : ""}</dd>
    <dt>Cross-check</dt><dd>Essentia ${tc.essentiaBpm ?? "–"} · librosa ${tc.librosaBpm ?? "–"} <span class="${tc.relation === "same" ? "ok" : "warn"}">${tc.relation ?? ""}</span></dd>`;
  const hint = [];
  if (tc.relation === "double" || tc.relation === "half") hint.push(`The other estimators count ${tc.relation === "double" ? "half" : "twice"} as many beats. Turn the click track on: if it feels ${tc.relation === "double" ? "twice too busy" : "too slow"}, this song may be ${tc.relation === "double" ? "half" : "double"} time.`);
  if (!g.steady) hint.push("Not steady: MixIDE keeps the detected beats instead of snapping them to one grid.");
  document.getElementById("gridHint").textContent = hint.join(" ");
  const act = document.getElementById("gridActions");
  act.innerHTML = `<button id="b1early" title="Bar 1 is really one beat earlier">Bar 1 ← beat</button><button id="b1late" title="Bar 1 is really one beat later">Bar 1 → beat</button><button id="copyBar">Copy <code>${cur.id}.bar(n)</code> at playhead</button>`;
  const shift = (d) => {
    const g2 = cur.a.grid, i = g2.barStarts[0] + d;
    if (i < 0 || i >= g2.beats.length) return;
    setOverride({ firstDownbeat: +g2.beats[i].toFixed(4) });
    toast(`Saved: bar 1 should be at ${fmtTime(g2.beats[i])}. Not applied yet: the worker reads only cue names from the overrides so far.`, { ms: 7000 });
  };
  document.getElementById("b1early").onclick = () => shift(-1);
  document.getElementById("b1late").onclick = () => shift(1);
  document.getElementById("copyBar").onclick = () => {
    const b = barAt(cur.cursor ?? 0);
    const text = b.pickup ? `${cur.id}.start` : `${cur.id}.bar(${b.bar})`;
    navigator.clipboard?.writeText(text);
    toast(`Copied ${text}`);
  };
}

function renderKey() {
  const a = cur.a, k = a.key;
  const box = document.getElementById("cands");
  const cands = k.candidates ?? [];
  const seen = new Set();
  box.innerHTML = cands.map((c) => {
    const first = !seen.has(c.key); seen.add(c.key);
    const rel = keyRelation(k.key, c.key);
    return `<div class="cand"><div><b>${c.key}</b> <span class="chip solid" style="background:${camelotColor(camelot(c.key))}">${camelot(c.key)}</span>
      <span class="muted">${c.detector}${c.strength !== undefined ? ` · ${c.strength.toFixed(2)}` : ""}</span>${c.key !== k.key ? ` <span class="warn" style="font-size:12px">${rel.label}</span>` : ""}</div>
      ${first ? `<button data-k="${c.key}" class="aud">Audition</button>` : "<span></span>"}<button data-pin="${c.key}" class="ghost" title="Pin this key in mixide.overrides.json">${cur.ov.key === c.key ? "pinned" : "pin"}</button></div>`;
  }).join("");
  let chord = null;
  for (const b of box.querySelectorAll(".aud")) b.onclick = () => {
    chord?.stop();
    if (!player.playing) togglePlay();
    chord = playChord(b.dataset.k, 8);
    toast(`A ${b.dataset.k} chord over the song for 8 seconds: does it sit, or rub?`);
  };
  for (const b of box.querySelectorAll("[data-pin]")) b.onclick = () => { setOverride({ key: b.dataset.pin }); renderKey(); };
  document.getElementById("keyHint").textContent = k.agree === false
    ? "The detectors disagree. Audition each: the one that sits under the song is right."
    : "The detectors agree.";
  drawPitchClasses();
}

function drawPitchClasses() {
  const c = document.getElementById("pc");
  const { g, w, h } = fitCanvas(c);
  if (!cur.notes?.bars?.length) { g.fillStyle = "#5b606a"; g.font = "12px system-ui"; g.fillText("The notes' pitch classes appear here once MIDI is made.", 4, 18); return; }
  const tot = new Array(12).fill(0);
  for (const b of cur.notes.bars) for (const [part, v] of Object.entries(b.pc)) if (part !== "mix") v.forEach((x, i) => (tot[i] += x));
  const max = Math.max(...tot) || 1;
  const best = keyOfProfile(tot);
  const scale = new Set();
  const root = NOTES.indexOf(best.key.replace("m", ""));
  for (const s of best.key.endsWith("m") ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]) scale.add((root + s) % 12);
  const bw = w / 12;
  tot.forEach((v, i) => {
    const bh = (v / max) * (h - 40);
    g.fillStyle = scale.has(i) ? "#8fb3ff" : "#5b606a";
    g.fillRect(i * bw + 3, h - 16 - bh, bw - 6, bh);
    g.fillStyle = "#c9c9c9"; g.font = "11px ui-monospace"; g.fillText(NOTES[i], i * bw + bw / 2 - 6, h - 3);
  });
  g.fillStyle = "#e9e7e2"; g.font = "12px system-ui";
  g.fillText(`Notes say ${best.key} (r = ${best.r.toFixed(2)}); blue = its scale`, 4, 12);
}

function renderCues() {
  const cues = Object.entries(cur.ov.cues ?? {}).sort((x, y) => x[1].t - y[1].t);
  const el = document.getElementById("cueList");
  el.innerHTML = cues.length ? cues.map(([name, c]) => `<div class="cue"><button class="ghost" data-go="${c.t}">▶</button><span><b>${esc(name)}</b> <span class="muted">bar ${c.bar} · ${fmtTime(c.t)}</span></span><code title="click to copy">${cur.id}.marker("${esc(name)}")</code><button class="ghost" data-del="${esc(name)}">✕</button></div>`).join("") : '<div class="muted">None yet. Play, and press M where something starts.</div>';
  for (const b of el.querySelectorAll("[data-go]")) b.onclick = () => { seek(+b.dataset.go); cur.view.set(+b.dataset.go - 4 * cur.view.spp * 100); };
  for (const b of el.querySelectorAll("code")) b.onclick = () => { navigator.clipboard?.writeText(b.textContent); toast(`Copied ${b.textContent}`); };
  for (const b of el.querySelectorAll("[data-del]")) b.onclick = () => { const cues2 = { ...(cur.ov.cues ?? {}) }; delete cues2[b.dataset.del]; setOverride({ cues: cues2 }); renderCues(); draw(); };
  document.getElementById("addCue").onclick = addCue;
}

function addCue() {
  const input = document.getElementById("cueName");
  const bar = nearestBar(cur.cursor ?? 0);
  let name = input.value.trim().replace(/[^A-Za-z0-9_]/g, "") || `cue${Object.keys(cur.ov.cues ?? {}).length + 1}`;
  const t = cur.barTimes[bar - 1];
  setOverride({ cues: { ...(cur.ov.cues ?? {}), [name]: { t: +t.toFixed(4), bar } } });
  input.value = "";
  renderCues();
  draw();
  toast(`Cue "${name}" at bar ${bar}`);
}

async function setOverride(patch) {
  overrides.songs ??= {};
  overrides.songs[cur.song.path] = { ...(overrides.songs[cur.song.path] ?? {}), ...patch };
  cur.ov = overrides.songs[cur.song.path];
  await api.saveOverrides(overrides).catch((e) => toast(`Could not save: ${e.message}`, { bad: true }));
}

// ── keys ─────────────────────────────────────────────────────────────────────
document.addEventListener("keydown", (e) => {
  if (!cur || e.target.matches("input, select, textarea")) return;
  const step = (n) => {
    const b = barAt(cur.cursor ?? 0);
    const i = Math.max(0, Math.min(cur.barTimes.length - 1, (b.bar ?? 1) - 1 + n));
    seek(cur.barTimes[i]);
    const v = cur.view, w = document.getElementById("detail").getBoundingClientRect().width;
    if (v.x(cur.barTimes[i]) > w * 0.8 || v.x(cur.barTimes[i]) < 0) v.set(cur.barTimes[i] - w * 0.2 * v.spp);
  };
  if (e.code === "Space") { e.preventDefault(); togglePlay(); }
  else if (e.key === "ArrowRight") step(e.shiftKey ? 8 : 1);
  else if (e.key === "ArrowLeft") step(e.shiftKey ? -8 : -1);
  else if (e.key === "c" || e.key === "C") document.getElementById("clicks").click();
  else if (e.key === "m" || e.key === "M") addCue();
});
window.addEventListener("resize", () => draw());

await refreshList();
const want = new URLSearchParams(location.search).get("song");
if (want) open(want);
else if (songs.find((s) => s.analysed)) open(songs.find((s) => s.analysed).path);
