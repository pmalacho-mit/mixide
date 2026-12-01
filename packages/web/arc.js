// Arc: plan a whole set, then write its skeleton. See index.html for what this option is for.
import { api, topbar, connect, showJob, toast, fmtTime, esc } from "/lib/api.js";
import { fitCanvas, energy } from "/lib/wave.js";
import { camelot, camelotColor, camelotNum, keyRelation, barProfiles, bestShift, tempoMatch, NOTES } from "/lib/music.js";
import { setCode, highlight } from "/lib/codegen.js";

topbar("arc");
connect(showJob);

let songs = [];            // analysed songs, with .energy and .prof loaded
let set = [];              // paths in order
const byPath = new Map();

// ── data ─────────────────────────────────────────────────────────────────────
async function loadSong(s) {
  const [a, notes, peaks] = await Promise.all([api.analysis(s.hash), api.notes(s.hash), api.peaks(s.hash, 16384)]);
  s.a = a;
  s.energy = energy(peaks ? { peaks, n: 16384 } : null, 4);
  s.barTimes = a.grid.barStarts.map((i) => a.grid.beats[i]);
  if (notes?.bars) {
    const all = barProfiles(notes);
    s.prof = s.barTimes.map((t) => { let best = null, bd = Infinity; for (const b of all) { const d = Math.abs(b.t - t); if (d < bd) { bd = d; best = b; } } return bd < 0.25 ? best : null; });
  }
  // energy at the start and end of the song, from the middle 60 % of the first and last 32 bars
  const e = s.energy, n = e.length;
  const avg = (xs) => xs.reduce((x, y) => x + y, 0) / Math.max(1, xs.length);
  s.eStart = avg(e.slice(Math.floor(n * 0.05), Math.floor(n * 0.2)));
  s.eEnd = avg(e.slice(Math.floor(n * 0.8), Math.floor(n * 0.95)));
  s.eMean = avg(e);
}

/** How well song a hands over to song b. Lower cost is better. */
const joinCache = new Map();
function join(a, b, overlapBars = 32) {
  const k = `${a.path}>${b.path}>${overlapBars}`;
  if (joinCache.has(k)) return joinCache.get(k);
  const t = tempoMatch(b.bpm, a.bpm);          // play b at a's tempo through the overlap
  const rel = keyRelation(a.key, b.key);
  let harmony = null, shift = 0;
  if (a.prof && b.prof) {
    const n = Math.min(overlapBars, a.prof.length, b.prof.length);
    const best = bestShift(a.prof, a.prof.length - n, b.prof, 0, n);
    const at0 = best.all.find((x) => x.shift === 0);
    harmony = at0 ? at0.mean : null;
    shift = best.shift;
    if (harmony !== null && best.raw - harmony < 0.1) shift = 0;
  }
  const keyCost = rel.good ? 0 : rel.ok ? 1 : 2.5;
  const cost = Math.abs(t.pct) / 2 + keyCost + (harmony === null ? 0.5 : (1 - harmony) * 1.5) + (t.factor !== 1 ? 0.5 : 0);
  const out = { tempo: t, rel, harmony, shift, cost };
  joinCache.set(k, out);
  return out;
}

// ── drawing ──────────────────────────────────────────────────────────────────
function spark(canvas, e, colour = "#8fb3ff") {
  const { g, w, h } = fitCanvas(canvas);
  if (!e?.length) return;
  g.beginPath(); g.moveTo(0, h);
  e.forEach((v, i) => g.lineTo((i / (e.length - 1)) * w, h - v * (h - 2)));
  g.lineTo(w, h); g.closePath();
  g.fillStyle = colour + "33"; g.fill();
  g.strokeStyle = colour; g.lineWidth = 1.2; g.stroke();
}

function renderTray() {
  const tray = document.getElementById("tray");
  tray.innerHTML = songs.map((s) => `
    <div class="card ${set.includes(s.path) ? "used" : ""}" draggable="true" data-path="${esc(s.path)}">
      <div class="name" title="${esc(s.name)}">${esc(s.name)}</div><div class="mono muted">${s.bpm.toFixed(1)}</div>
      <div class="row" style="grid-column:1/-1;gap:4px"><span class="chip solid" style="background:${camelotColor(s.camelot)}">${s.camelot}</span><span class="chip">${s.key}</span><span class="chip">${fmtTime(s.seconds)}</span>${s.steady ? "" : '<span class="chip warn">drifts</span>'}${s.midi ? "" : '<span class="chip" title="no MIDI: harmony unknown">no notes</span>'}</div>
      <canvas></canvas>
    </div>`).join("");
  for (const el of tray.querySelectorAll(".card")) {
    spark(el.querySelector("canvas"), byPath.get(el.dataset.path).energy);
    el.onclick = () => { if (!set.includes(el.dataset.path)) { set.push(el.dataset.path); render(); } };
    el.ondragstart = (e) => e.dataTransfer.setData("text/plain", el.dataset.path);
  }
}

function renderRiver() {
  const river = document.getElementById("river");
  river.classList.toggle("empty", set.length === 0);
  const ov = +document.getElementById("overlap").value;
  let html = "";
  set.forEach((p, i) => {
    const s = byPath.get(p);
    if (i > 0) {
      const j = join(byPath.get(set[i - 1]), s, ov);
      const tc = Math.abs(j.tempo.pct) > 8 ? "bad" : Math.abs(j.tempo.pct) > 4 ? "warn" : "ok";
      const kc = j.rel.good ? "ok" : j.rel.ok ? "warn" : "bad";
      const hc = j.harmony === null ? "faint" : j.harmony > 0.25 ? "ok" : j.harmony > 0 ? "warn" : "bad";
      const prev = byPath.get(set[i - 1]);
      html += `<div class="join">
        <div class="q"><span class="muted">tempo</span><b class="${tc}">${j.tempo.pct >= 0 ? "+" : ""}${j.tempo.pct.toFixed(1)}%${j.tempo.factor !== 1 ? (j.tempo.factor === 2 ? " ×2" : " ½") : ""}</b></div>
        <div class="ln" style="background:${{ ok: "var(--ok)", warn: "var(--warn)", bad: "var(--bad)" }[[tc, kc, hc].includes("bad") ? "bad" : [tc, kc, hc].includes("warn") ? "warn" : "ok"]}"></div>
        <div class="q"><span class="muted">key</span><b class="${kc}" title="${j.rel.label}">${j.rel.kind}</b></div>
        <div class="q"><span class="muted">notes</span><b class="${hc}">${j.harmony === null ? "?" : j.harmony.toFixed(2)}</b></div>
        ${j.shift ? `<div class="q"><span class="muted">try</span><b>${j.shift > 0 ? "+" : ""}${j.shift} st</b></div>` : ""}
        <a href="/lab.html?a=${encodeURIComponent(prev.path)}&b=${encodeURIComponent(s.path)}&bars=${Math.min(ov, 32)}${j.shift ? `&shift=${j.shift}` : ""}">design in Lab →</a>
      </div>`;
    }
    html += `<div class="slot" draggable="true" data-i="${i}"><span class="n">${i + 1}</span>
      <div class="name">${esc(s.name)}</div>
      <div class="row" style="gap:4px"><span class="chip solid" style="background:${camelotColor(s.camelot)}">${s.camelot}</span><span class="chip mono">${s.bpm.toFixed(1)}</span></div>
      <canvas></canvas><button class="x ghost" data-x="${i}" title="Remove">✕</button></div>`;
  });
  river.innerHTML = html;
  for (const el of river.querySelectorAll(".slot")) {
    spark(el.querySelector("canvas"), byPath.get(set[+el.dataset.i]).energy, "#c8a6ff");
    el.ondragstart = (e) => { e.dataTransfer.setData("text/plain", `#${el.dataset.i}`); el.classList.add("dragging"); };
    el.ondragend = () => el.classList.remove("dragging");
  }
  for (const b of river.querySelectorAll("[data-x]")) b.onclick = (e) => { e.stopPropagation(); set.splice(+b.dataset.x, 1); render(); };
}

// drop onto the river: append or move to the nearest gap
const river = document.getElementById("river");
river.ondragover = (e) => e.preventDefault();
river.ondrop = (e) => {
  e.preventDefault();
  const data = e.dataTransfer.getData("text/plain");
  const slots = [...river.querySelectorAll(".slot")];
  let at = slots.length;
  for (let i = 0; i < slots.length; i++) { const r = slots[i].getBoundingClientRect(); if (e.clientX < r.left + r.width / 2) { at = i; break; } }
  if (data.startsWith("#")) {
    const from = +data.slice(1);
    const [p] = set.splice(from, 1);
    set.splice(at > from ? at - 1 : at, 0, p);
  } else if (!set.includes(data)) set.splice(at, 0, data);
  render();
};

function drawChart() {
  const c = document.getElementById("chart");
  const { g, w, h } = fitCanvas(c);
  if (!set.length) { g.fillStyle = "#5b606a"; g.font = "13px system-ui"; g.fillText("Tempo and energy across the set appear here.", 14, 24); return; }
  const ov = +document.getElementById("overlap").value;
  // the set in seconds: each song after the first starts `ov` bars before the previous one ends
  const segs = [];
  let t = 0;
  set.forEach((p, i) => {
    const s = byPath.get(p);
    const barLen = (s.a.grid.beatsPerBar * 60) / s.bpm;
    const start = i === 0 ? 0 : t - ov * barLen;
    segs.push({ s, start, end: start + s.seconds });
    t = start + s.seconds;
  });
  const total = t;
  const pad = 36, X = (x) => pad + (x / total) * (w - pad - 8);
  const bpms = segs.map((x) => x.s.bpm);
  const lo = Math.min(...bpms) * 0.96, hi = Math.max(...bpms) * 1.04;
  const tempoH = h * 0.5, Y = (b) => 10 + (1 - (b - lo) / (hi - lo)) * (tempoH - 20);
  // tempo heard: the outgoing song's tempo through each overlap (the incoming song matches it),
  // then a ramp to the incoming song's own tempo over its next 16 bars, as the skeleton writes it
  g.strokeStyle = "#f6c453"; g.lineWidth = 2; g.beginPath();
  g.moveTo(X(0), Y(segs[0].s.bpm));
  segs.forEach((sg, i) => {
    if (i === 0) return;
    const prev = segs[i - 1], bpm = sg.s.bpm;
    const ramp = (16 * sg.s.a.grid.beatsPerBar * 60) / bpm;
    g.lineTo(X(prev.end), Y(prev.s.bpm));
    g.lineTo(X(Math.min(sg.end, prev.end + ramp)), Y(bpm));
  });
  g.lineTo(X(segs.at(-1).end), Y(segs.at(-1).s.bpm));
  g.stroke();
  g.fillStyle = "#8d919a"; g.font = "10px ui-monospace";
  for (const b of [lo / 0.96, hi / 1.04]) g.fillText(b.toFixed(0), 2, Y(b) + 3);
  g.fillText("BPM", 2, 10);
  // energy, concatenated, each song in its own colour band
  const eTop = tempoH + 10, eH = h - eTop - 22;
  segs.forEach((sg, i) => {
    const e = sg.s.energy;
    g.beginPath(); g.moveTo(X(sg.start), eTop + eH);
    e.forEach((v, k) => g.lineTo(X(sg.start + (k / (e.length - 1)) * sg.s.seconds), eTop + eH - v * eH));
    g.lineTo(X(sg.end), eTop + eH); g.closePath();
    g.fillStyle = i % 2 ? "#c8a6ff30" : "#8fb3ff30"; g.fill();
    g.strokeStyle = i % 2 ? "#c8a6ff" : "#8fb3ff"; g.lineWidth = 1; g.stroke();
    g.fillStyle = "#c9c9c9"; g.font = "10px system-ui";
    g.fillText(`${i + 1}`, X(sg.start) + 3, eTop + 10);
  });
  g.fillStyle = "#8d919a"; g.font = "10px ui-monospace"; g.fillText("energy", 2, eTop + 10);
  for (let m = 0; m <= total; m += 300) { g.fillStyle = "#5b606a"; g.fillText(fmtTime(m).replace(/\.\d$/, ""), X(m) - 10, h - 6); }
  document.getElementById("total").textContent = `${set.length} songs · ${fmtTime(total).replace(/\.\d$/, "")}`;
}

function drawWheel() {
  const svg = document.getElementById("wheel");
  let html = "";
  const pos = (code, r) => { const n = camelotNum(code); const a = ((n - 1) / 12) * 2 * Math.PI - Math.PI / 2; return [Math.cos(a) * r, Math.sin(a) * r]; };
  for (let n = 1; n <= 12; n++) {
    for (const [ring, r0, r1] of [["B", 72, 100], ["A", 44, 72]]) {
      const code = `${n}${ring}`;
      const a0 = ((n - 1.5) / 12) * 2 * Math.PI - Math.PI / 2, a1 = ((n - 0.5) / 12) * 2 * Math.PI - Math.PI / 2;
      const p = (r, a) => `${(Math.cos(a) * r).toFixed(2)} ${(Math.sin(a) * r).toFixed(2)}`;
      const used = set.some((x) => byPath.get(x).camelot === code);
      html += `<path d="M${p(r0, a0)} L${p(r1, a0)} A${r1} ${r1} 0 0 1 ${p(r1, a1)} L${p(r0, a1)} A${r0} ${r0} 0 0 0 ${p(r0, a0)}Z" fill="${camelotColor(code)}" opacity="${used ? 0.85 : 0.18}" stroke="#0d0e11" stroke-width="1"/>`;
      const [tx, ty] = pos(code, (r0 + r1) / 2);
      html += `<text x="${tx}" y="${ty + 3}" text-anchor="middle" font-size="8" font-family="ui-monospace,monospace" fill="${used ? "#0b0d12" : "#8d919a"}">${code}</text>`;
    }
  }
  // the path, slightly jittered so repeated keys stay visible
  const pts = set.map((p, i) => { const s = byPath.get(p); const [x, y] = pos(s.camelot, s.camelot.endsWith("A") ? 58 : 86); return [x + Math.sin(i * 2.1) * 3, y + Math.cos(i * 1.7) * 3]; });
  if (pts.length > 1) html += `<polyline points="${pts.map((p) => p.join(",")).join(" ")}" fill="none" stroke="#fff" stroke-width="1.5" stroke-linejoin="round" opacity="0.9" marker-mid="url(#dot)"/>`;
  pts.forEach(([x, y], i) => (html += `<circle cx="${x}" cy="${y}" r="5.5" fill="#0d0e11" stroke="#fff" stroke-width="1.2"/><text x="${x}" y="${y + 2.8}" text-anchor="middle" font-size="7" fill="#fff" font-family="ui-monospace">${i + 1}</text>`));
  svg.innerHTML = html;
}

function renderSummary() {
  const el = document.getElementById("summary");
  if (set.length < 2) { el.textContent = set.length ? "Add another song." : "Nothing yet."; return; }
  const ov = +document.getElementById("overlap").value;
  const joins = set.slice(1).map((p, i) => join(byPath.get(set[i]), byPath.get(p), ov));
  const bad = joins.filter((j) => Math.abs(j.tempo.pct) > 8 || !(j.rel.good || j.rel.ok)).length;
  const h = joins.map((j) => j.harmony).filter((x) => x !== null);
  el.innerHTML = `<div class="score">${joins.reduce((x, j) => x + j.cost, 0).toFixed(1)}</div><div>total join cost (lower is smoother): tempo stretch, key distance and how the notes overlap.</div>
    <div style="margin-top:6px">${bad ? `<span class="warn">${bad} join${bad > 1 ? "s" : ""} need care</span> (stretch over 8 % or keys that rub).` : '<span class="ok">Every join is workable.</span>'}</div>
    ${h.length ? `<div>Notes agree on average <b class="mono">${(h.reduce((x, y) => x + y, 0) / h.length).toFixed(2)}</b> across ${h.length} joins.</div>` : '<div>Make MIDI in the Crate to judge how the notes overlap.</div>'}`;
}

function renderCode() {
  if (set.length < 2) { document.getElementById("code").textContent = "// Add at least two songs."; return; }
  const name = document.getElementById("name").value.replace(/^mixes\//, "").replace(/\.ts$/, "");
  const list = set.map((p) => { const s = byPath.get(p); return { name: s.name, path: s.path, bpm: s.bpm, key: s.key, camelot: s.camelot }; });
  window.__code = setCode(name, list, +document.getElementById("overlap").value, document.getElementById("name").value.trim());
  document.getElementById("code").innerHTML = highlight(window.__code);
}

function render() {
  renderTray(); renderRiver(); drawChart(); drawWheel(); renderSummary(); renderCode();
  history.replaceState(null, "", set.length ? `?set=${set.map(encodeURIComponent).join(",")}` : location.pathname);
}

// ── suggesting an order ─────────────────────────────────────────────────────
function suggest() {
  const items = (set.length ? set : songs.map((s) => s.path)).map((p) => byPath.get(p));
  if (items.length < 3) { toast("Add at least three songs."); return; }
  const shape = document.getElementById("shape").value;
  const ov = +document.getElementById("overlap").value;
  const n = items.length;
  const C = items.map((a) => items.map((b) => (a === b ? Infinity : join(a, b, ov).cost)));
  // shape: a cost for where each song sits in the set, by its mean energy
  const target = (k) => (shape === "rise" ? k / (n - 1) : shape === "wave" ? (k < n * 0.6 ? k / (n * 0.6) : 0.55 + (0.45 * (k - n * 0.6)) / (n * 0.4)) : null);
  const es = items.map((s) => s.eMean), emin = Math.min(...es), emax = Math.max(...es);
  const eNorm = es.map((e) => (e - emin) / Math.max(1e-6, emax - emin));
  const total = (order) => {
    let c = 0;
    for (let k = 1; k < n; k++) c += C[order[k - 1]][order[k]];
    if (target(0) !== null) for (let k = 0; k < n; k++) c += 4 * Math.abs(eNorm[order[k]] - target(k));
    return c;
  };
  let best = null, bestCost = Infinity;
  for (let start = 0; start < n; start++) {
    // greedy, then 2-opt
    const order = [start], left = new Set([...Array(n).keys()].filter((i) => i !== start));
    while (left.size) { let bi = -1, bc = Infinity; for (const i of left) { if (C[order.at(-1)][i] < bc) { bc = C[order.at(-1)][i]; bi = i; } } order.push(bi); left.delete(bi); }
    let improved = true, cost = total(order);
    while (improved) {
      improved = false;
      for (let i = 0; i < n - 1; i++) for (let j = i + 1; j < n; j++) {
        const cand = order.slice(0, i).concat(order.slice(i, j + 1).reverse(), order.slice(j + 1));
        const cc = total(cand);
        if (cc < cost - 1e-9) { order.splice(0, n, ...cand); cost = cc; improved = true; }
      }
    }
    if (cost < bestCost) { bestCost = cost; best = order.slice(); }
  }
  set = best.map((i) => items[i].path);
  render();
  toast(`Ordered ${n} songs for ${shape === "rise" ? "rising energy" : shape === "wave" ? "a rise, a dip and a rise" : "the smoothest joins"}.`);
}

// ── start ───────────────────────────────────────────────────────────────────
async function main() {
  songs = (await api.songs()).filter((s) => s.analysed);
  for (const s of songs) byPath.set(s.path, s);
  await Promise.all(songs.map(loadSong));
  const q = new URLSearchParams(location.search).get("set");
  if (q) set = q.split(",").map(decodeURIComponent).filter((p) => byPath.has(p));
  document.getElementById("suggest").onclick = suggest;
  document.getElementById("all").onclick = () => { set = songs.map((s) => s.path); render(); };
  document.getElementById("clear").onclick = () => { set = []; render(); };
  document.getElementById("overlap").onchange = () => { joinCache.clear(); render(); };
  document.getElementById("name").oninput = renderCode;
  document.getElementById("save").onclick = async () => {
    if (set.length < 2) return toast("Add at least two songs.");
    try {
      const r = await api.save(document.getElementById("name").value.trim(), window.__code);
      toast(`Saved ${r.file}`);
      const a = document.getElementById("toMirror"); a.href = `/mirror.html?file=${encodeURIComponent(r.file)}`; a.style.display = "";
    } catch (e) { toast(e.message, { bad: true }); }
  };
  window.addEventListener("resize", () => { drawChart(); renderRiver(); });
  render();
}
main();
