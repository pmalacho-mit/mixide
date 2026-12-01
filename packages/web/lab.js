// Lab: design one transition, hear it, take the code. See index.html for what this option is for.
//
// Positions in the Lab are in bars of the overlap: u = 0 is where A's bar aBar meets B's bar bBar,
// u = bars is the end of the overlap. A plays from u = -lead, B until u = bars + lead.
import { api, topbar, connect, showJob, toast, fmtTime, esc } from "/lib/api.js";
import { audioGate, enable, audioContext, Player } from "/lib/audio.js";
import { fitCanvas, drawWave, peaksFor } from "/lib/wave.js";
import { camelot, camelotColor, keyRelation, transpose, barProfiles, overlap, consonance, shiftProfile, bestShift, mean, stretchPct, tempoMatch } from "/lib/music.js";
import { ident, transitionCode, highlight } from "/lib/codegen.js";

topbar("lab");
audioGate();
connect(showJob);

const st = { bars: 16, lead: 8, recipe: "bass-swap", tempo: "meet", shift: 0, swapAt: null, aBar: 1, bBar: 1 };
let songs = [];
const decks = { A: null, B: null };
const player = new Player();

// ── loading a song onto a deck ──────────────────────────────────────────────
async function load(path) {
  const song = songs.find((s) => s.path === path);
  const [a, notes] = await Promise.all([api.analysis(song.hash), api.notes(song.hash)]);
  const barTimes = a.grid.barStarts.map((i) => a.grid.beats[i]);
  const d = { song, a, notes, barTimes, id: null, prof: [] };
  // per-bar note profiles, indexed by bar number - 1 (matched on time, whatever notes.json starts with)
  if (notes?.bars?.length) {
    const all = barProfiles(notes);
    d.prof = barTimes.map((t) => {
      let best = null, bd = Infinity;
      for (const b of all) { const dd = Math.abs(b.t - t); if (dd < bd) { bd = dd; best = b; } }
      return bd < 0.25 ? best : null;
    });
    d.bassW = barTimes.map((t, i) => { const p = d.prof[i]; return p ? 0 : 0; });
    const bassOnly = barProfiles(notes, ["bass"]);
    d.bass = barTimes.map((t) => { let best = null, bd = Infinity; for (const b of bassOnly) { const dd = Math.abs(b.t - t); if (dd < bd) { bd = dd; best = b; } } return bd < 0.25 ? best.weight : 0; });
    const sorted = d.bass.filter((x) => x > 0).sort((x, y) => x - y);
    d.bassThreshold = sorted.length ? sorted[Math.floor(sorted.length * 0.25)] * 0.5 : Infinity;
  }
  return d;
}

/** Song time at a (fractional) bar of a deck's own numbering. Interpolates through the beats. */
function songAtBar(d, b) {
  const bt = d.barTimes, n = bt.length, g = d.a.grid;
  const avg = n > 1 ? (bt[n - 1] - bt[0]) / (n - 1) : 2;
  const i = Math.floor(b) - 1, f = b - Math.floor(b);
  let t;
  if (i < 0) t = bt[0] + (b - 1) * avg;
  else if (i >= n - 1) t = bt[n - 1] + (b - n) * avg;
  else {
    const j0 = g.barStarts[i], j1 = g.barStarts[i + 1], pos = f * (j1 - j0), k = Math.floor(pos), ff = pos - k;
    const t0 = g.beats[j0 + k], t1 = g.beats[Math.min(j0 + k + 1, g.beats.length - 1)];
    t = t0 + (t1 - t0) * ff;
  }
  return t;
}
const inSong = (d, t) => (t >= 0 && t <= d.a.seconds ? t : NaN);

// ── the recipe as keyframes in u (bars of the overlap) ─────────────────────
const NEUTRAL = { gain: 0, low: 0, hp: 20, echo: 0 };
function automation() {
  const { bars } = st, s = swapBar() - 1;
  const A = { gain: [], low: [], hp: [], echo: [] }, B = { gain: [], low: [], hp: [], echo: [] };
  ({
    blend() { A.gain.push([s, 0, "jump"], [bars, -60, "smooth"]); B.gain.push([0, -60, "jump"], [s, 0, "smooth"]); },
    "bass-swap"() { A.low.push([s, 1, "jump"]); A.gain.push([s, 0, "jump"], [bars, -60, "smooth"]); B.low.push([0, 1, "jump"], [s, 0, "jump"]); B.gain.push([0, -12, "jump"], [s, 0, "smooth"]); },
    filter() { const f = Math.max(s + 1, bars - 3) - 1; A.hp.push([0, 20, "jump"], [bars, 1500, "exp"]); A.gain.push([f, 0, "jump"], [bars, -60, "smooth"]); B.gain.push([0, -30, "jump"], [s, 0, "smooth"]); },
    echo() { A.echo.push([s, 1, "jump"]); A.gain.push([Math.min(bars, s + 1), -60, "smooth"]); B.gain.push([0, -60, "jump"], [s, 0, "jump"]); },
    cut() { A.gain.push([s, -60, "jump"]); B.gain.push([0, -60, "jump"], [s, 0, "jump"]); },
  })[st.recipe]();
  return { A: { ...A, start: -st.lead, end: bars }, B: { ...B, start: 0, end: bars + st.lead } };
}
const swapBar = () => Math.max(1, Math.min(st.bars, st.swapAt ?? Math.floor(st.bars / 2) + 1));

function ease(shape, a, b, f, kind) {
  if (shape === "jump") return f >= 1 ? b : a;
  if (shape === "smooth") f = f * f * (3 - 2 * f);
  if (shape === "exp" && a > 0 && b > 0) return a * (b / a) ** f;
  return a + (b - a) * f;
}
/** A control's value at u: neutral from the deck's start, each keyframe arrived at by its shape. */
function valueAt(points, neutral, start, u) {
  let pu = start, pv = neutral;
  for (const [ku, kv, shape] of points) {
    if (u < ku) return shape === "jump" ? pv : ease(shape, pv, kv, (u - pu) / Math.max(1e-9, ku - pu));
    pu = ku; pv = kv;
  }
  return pv;
}
const gainAt = (auto, u) => 10 ** (valueAt(auto.gain, 0, auto.start, u) / 20);
function bandsAt(auto, u) {
  let lo = 1, mid = 1;
  if (valueAt(auto.low, 0, auto.start, u) >= 0.5) lo = 0.06;
  const hp = valueAt(auto.hp, 20, auto.start, u);
  if (hp > 30) { lo *= Math.max(0.03, 1 - Math.log10(hp / 30) / Math.log10(400 / 30)); }
  if (hp > 300) mid *= Math.max(0.05, 1 - Math.log10(hp / 300) / Math.log10(4000 / 300));
  return [lo, mid, 1];
}

// ── tempo ───────────────────────────────────────────────────────────────────
function shared() {
  const a = decks.A.a.grid.bpm, b = decks.B.a.grid.bpm;
  return st.tempo === "a" ? a : st.tempo === "b" ? b : (a + b) / 2;
}

// ── drawing ──────────────────────────────────────────────────────────────────
let playU = NaN;
function geometry(w) {
  const u0 = -st.lead, u1 = st.bars + st.lead;
  const pad = 40;
  return { u0, u1, x: (u) => pad + ((u - u0) / (u1 - u0)) * (w - 2 * pad), u: (x) => u0 + ((x - pad) / (w - 2 * pad)) * (u1 - u0) };
}

async function drawAll() {
  if (!decks.A || !decks.B) return;
  await Promise.all([drawOverview("A"), drawOverview("B"), drawAlign()]);
  drawHarmony();
}

async function drawOverview(which) {
  const d = decks[which], c = document.getElementById(which === "A" ? "ovA" : "ovB");
  const { g, w, h } = fitCanvas(c);
  const S = d.a.seconds;
  const wave = await peaksFor(d.song.hash, S / w);
  drawWave(g, wave, { x0: 0, x1: w, yMid: h / 2, half: h / 2 - 2, songAt: (x) => (x / w) * S, alpha: 0.55 });
  const [b0, b1] = which === "A" ? [st.aBar - st.lead, st.aBar + st.bars] : [st.bBar, st.bBar + st.bars + st.lead];
  const [o0, o1] = which === "A" ? [st.aBar, st.aBar + st.bars] : [st.bBar, st.bBar + st.bars];
  const x = (b) => (songAtBar(d, b) / S) * w;
  g.fillStyle = which === "A" ? "#ff8f6b22" : "#6bd5ff22"; g.fillRect(x(b0), 0, x(b1) - x(b0), h);
  g.fillStyle = which === "A" ? "#ff8f6b55" : "#6bd5ff55"; g.fillRect(x(o0), 0, x(o1) - x(o0), h);
  g.fillStyle = which === "A" ? "#ff8f6b" : "#6bd5ff"; g.font = "bold 11px system-ui"; g.fillText(which, 4, 13);
}

async function drawAlign() {
  const c = document.getElementById("align");
  const { g, w, h } = fitCanvas(c);
  const G = geometry(w), auto = automation();
  const laneH = (h - 34) / 2, aMid = 6 + laneH / 2, bMid = 28 + laneH * 1.5;
  // the overlap
  g.fillStyle = "#ffffff08"; g.fillRect(G.x(0), 0, G.x(st.bars) - G.x(0), h);
  // bar grid shared by both decks (they are beat-matched), with each deck's own bar numbers
  g.font = "10px ui-monospace, monospace";
  for (let u = Math.ceil(G.u0); u <= G.u1; u++) {
    const x = Math.round(G.x(u)), phrase = u % 8 === 0;
    g.fillStyle = phrase ? "#8fb3ff66" : "#ffffff1c"; g.fillRect(x, 0, phrase ? 2 : 1, h);
    if (u >= G.u0 && u <= st.bars && (phrase || u % 4 === 0)) { g.fillStyle = "#ff8f6bcc"; g.fillText(String(st.aBar + u), x + 3, 12); }
    if (u >= 0 && (phrase || u % 4 === 0)) { g.fillStyle = "#6bd5ffcc"; g.fillText(String(st.bBar + u), x + 3, h - 4); }
  }
  const [wa, wb] = await Promise.all([peaksFor(decks.A.song.hash, 0.01), peaksFor(decks.B.song.hash, 0.01)]);
  const lane = (d, wave, mid, au, from, to) => drawWave(g, wave, {
    x0: Math.max(0, Math.floor(G.x(from))), x1: Math.min(w, Math.ceil(G.x(to))), yMid: mid, half: laneH / 2 - 4,
    songAt: (x) => inSong(d, songAtBar(d, (d === decks.A ? st.aBar : st.bBar) + G.u(x))),
    gain: (x) => gainAt(au, G.u(x)), bands: (x) => bandsAt(au, G.u(x)),
  });
  lane(decks.A, wa, aMid, auto.A, -st.lead, st.bars);
  lane(decks.B, wb, bMid, auto.B, 0, st.bars + st.lead);
  // gain curves (dB, -60 at the lane's bottom edge)
  const curve = (au, mid, colour, from, to) => {
    g.strokeStyle = colour; g.lineWidth = 1.5; g.beginPath();
    for (let x = Math.floor(G.x(from)); x <= G.x(to); x += 2) {
      const db = valueAt(au.gain, 0, au.start, G.u(x));
      const y = mid - laneH / 2 + 4 + (-db / 60) * (laneH - 8);
      x === Math.floor(G.x(from)) ? g.moveTo(x, y) : g.lineTo(x, y);
    }
    g.stroke();
  };
  curve(auto.A, aMid, "#ff8f6b", -st.lead, st.bars);
  curve(auto.B, bMid, "#6bd5ff", 0, st.bars + st.lead);
  // the swap / turn bar
  const sx = G.x(swapBar() - 1);
  g.fillStyle = "#c8a6ff"; g.fillRect(sx - 1, 16, 2, h - 32);
  g.font = "11px system-ui"; g.fillText({ "bass-swap": "bass swap", blend: "halfway", filter: "B full", echo: "echo out", cut: "cut" }[st.recipe], sx + 4, h / 2 + 4);
  // labels
  g.font = "bold 11px system-ui";
  g.fillStyle = "#ff8f6b"; g.fillText(`A  ${decks.A.song.name}`, 6, 26);
  g.fillStyle = "#6bd5ff"; g.fillText(`B  ${decks.B.song.name}`, 6, h - 16);
  if (isFinite(playU)) { g.fillStyle = "#fff"; g.fillRect(G.x(playU), 0, 2, h); }
}

function drawHarmony() {
  const c = document.getElementById("harm");
  const { g, w, h } = fitCanvas(c);
  const G = geometry(w), auto = automation();
  const A = decks.A, B = decks.B;
  if (!A.notes || !B.notes) {
    g.fillStyle = "#8d919a"; g.font = "13px system-ui";
    const missing = [!A.notes && A.song.name, !B.notes && B.song.name].filter(Boolean).join(" and ");
    g.fillText(`No transcribed notes for ${missing} yet: make MIDI in the Crate to see where the notes rub.`, 14, 28);
    return;
  }
  const heatH = 12;
  // strips: as heard (weighted by each side's gain), and raw
  for (let i = 0; i < st.bars; i++) {
    const pa = A.prof[st.aBar - 1 + i], pb = B.prof[st.bBar - 1 + i];
    const x0 = G.x(i), x1 = G.x(i + 1);
    const colour = (v) => (v === null ? "#272b33" : v > 0.25 ? "#5fd39a" : v > 0 ? "#f2c14e" : "#ff6b5e");
    const raw = pa && pb && pa.weight > 1e-3 && pb.weight > 1e-3 ? consonance(pa.pc, shiftProfile(pb.pc, st.shift)) : null;
    const ga = gainAt(auto.A, i + 0.5), gb = gainAt(auto.B, i + 0.5);
    const heard = raw === null || ga < 0.05 || gb < 0.05 ? null : raw;
    g.fillStyle = colour(heard); g.fillRect(x0 + 1, 4, x1 - x0 - 2, heatH);
    g.globalAlpha = 0.5; g.fillStyle = colour(raw); g.fillRect(x0 + 1, 4 + heatH + 3, x1 - x0 - 2, 5); g.globalAlpha = 1;
  }
  // piano roll of both decks over the visible range
  const top = 30, rows = h - top - 4;
  const notesIn = (d, barOf, shift, from, to) => {
    const t0 = songAtBar(d, barOf + from), t1 = songAtBar(d, barOf + to);
    const out = [];
    for (const [part, ns] of Object.entries(d.notes.parts)) {
      if (part === "mix") continue;
      for (const n of ns) if (n[1] > t0 && n[0] < t1) out.push([n[0], n[1], n[2] + shift, n[3]]);
    }
    return { out, t0, t1 };
  };
  const na = notesIn(A, st.aBar, 0, -st.lead, st.bars), nb = notesIn(B, st.bBar, st.shift, 0, st.bars + st.lead);
  let lo = 127, hi = 0;
  for (const n of [...na.out, ...nb.out]) { lo = Math.min(lo, n[2]); hi = Math.max(hi, n[2]); }
  if (hi < lo) return;
  const rowH = rows / Math.max(24, hi - lo + 1);
  // map song time back to u for each deck by inverting songAtBar on a fine grid
  const toU = (d, barOf, from, to) => {
    const table = [];
    for (let u = from; u <= to + 1e-9; u += 0.0625) table.push([songAtBar(d, barOf + u), u]);
    return (t) => { let lo2 = 0, hi2 = table.length - 1; if (t <= table[0][0]) return table[0][1]; if (t >= table[hi2][0]) return table[hi2][1]; while (hi2 - lo2 > 1) { const m = (lo2 + hi2) >> 1; if (table[m][0] <= t) lo2 = m; else hi2 = m; } const [ta, ua] = table[lo2], [tb, ub] = table[hi2]; return ua + ((t - ta) / (tb - ta)) * (ub - ua); };
  };
  const ua = toU(A, st.aBar, -st.lead, st.bars), ub = toU(B, st.bBar, 0, st.bars + st.lead);
  const drawNotes = (list, toUfn, colour, au) => {
    for (const [t0, t1, p, vel] of list) {
      const u0 = toUfn(t0), u1 = toUfn(t1);
      const gmul = gainAt(au, (u0 + u1) / 2);
      g.fillStyle = colour; g.globalAlpha = Math.max(0.08, (0.3 + 0.7 * vel) * Math.min(1, gmul * 1.5));
      g.fillRect(G.x(u0), top + rows - (p - lo + 1) * rowH, Math.max(1.5, G.x(u1) - G.x(u0)), Math.max(1.5, rowH - 0.5));
    }
    g.globalAlpha = 1;
  };
  drawNotes(na.out, ua, "#ff8f6b", auto.A);
  drawNotes(nb.out, ub, "#6bd5ff", auto.B);
  for (let p = lo; p <= hi; p++) if (p % 12 === 0) { g.fillStyle = "#5b606a"; g.font = "9px ui-monospace"; g.fillText(`C${p / 12 - 1}`, 2, top + rows - (p - lo) * rowH - 1); }
}

function drawShiftChart(best) {
  const c = document.getElementById("shiftChart");
  const { g, w, h } = fitCanvas(c);
  if (!best?.all?.length) return;
  const bw = w / 13;
  const vals = best.all.map((x) => x.mean);
  const lo = Math.min(0, ...vals), hi = Math.max(0.05, ...vals);
  const y = (v) => h - 16 - ((v - lo) / (hi - lo)) * (h - 24);
  g.fillStyle = "#ffffff22"; g.fillRect(0, y(0), w, 1);
  for (const { shift, mean: m } of best.all) {
    const x = (shift + 6) * bw;
    g.fillStyle = shift === st.shift ? "#c8a6ff" : shift === best.shift ? "#5fd39a" : m > 0 ? "#5b6a8a" : "#7a4a4a";
    g.fillRect(x + 2, Math.min(y(m), y(0)), bw - 4, Math.max(1, Math.abs(y(m) - y(0))));
    g.fillStyle = "#8d919a"; g.font = "9px ui-monospace"; g.fillText(shift > 0 ? `+${shift}` : String(shift), x + bw / 2 - 6, h - 3);
  }
  c.onclick = (e) => { const r = c.getBoundingClientRect(); setShift(Math.round(((e.clientX - r.left) / r.width) * 13 - 0.5) - 6); };
}

// ── panels and code ─────────────────────────────────────────────────────────
function update() {
  if (!decks.A || !decks.B) return;
  const A = decks.A, B = decks.B, T = shared();
  const ga = A.a.grid, gb = B.a.grid;
  const pa = stretchPct(ga.bpm, T), pb = stretchPct(gb.bpm, T);
  const warn = (p) => (Math.abs(p) > 8 ? "bad" : Math.abs(p) > 4 ? "warn" : "ok");
  const m = tempoMatch(gb.bpm, ga.bpm);
  document.getElementById("tempoKv").innerHTML = `
    <dt class="deckA">A</dt><dd>${ga.bpm.toFixed(2)} → ${T.toFixed(2)} <span class="${warn(pa)}">${pa >= 0 ? "+" : ""}${pa.toFixed(1)} %</span></dd>
    <dt class="deckB">B</dt><dd>${gb.bpm.toFixed(2)} → ${T.toFixed(2)} <span class="${warn(pb)}">${pb >= 0 ? "+" : ""}${pb.toFixed(1)} %</span></dd>
    <dt>Shared</dt><dd class="big">${T.toFixed(2)}</dd>
    ${m.factor !== 1 ? `<dt></dt><dd class="warn" style="font-family:inherit">B is ${Math.abs(m.pct).toFixed(1)} % from A as ${m.label}. Count it that way with .${m.factor === 2 ? "doubleTime" : "halfTime"}().</dd>` : ""}
    ${!ga.steady || !gb.steady ? `<dt></dt><dd class="warn" style="font-family:inherit">${!ga.steady ? "A" : "B"} drifts; its tempo keyframes will straighten it in the overlap.</dd>` : ""}`;
  const kb = transpose(B.a.key.key, st.shift), rel = keyRelation(A.a.key.key, kb);
  document.getElementById("keyKv").innerHTML = `
    <dt class="deckA">A</dt><dd>${A.a.key.key} <span class="chip solid" style="background:${camelotColor(A.a.key.camelot)}">${A.a.key.camelot}</span>${A.a.key.agree === false ? ' <span class="warn">?</span>' : ""}</dd>
    <dt class="deckB">B</dt><dd>${B.a.key.key}${st.shift ? ` → ${kb}` : ""} <span class="chip solid" style="background:${camelotColor(camelot(kb))}">${camelot(kb)}</span>${B.a.key.agree === false ? ' <span class="warn">?</span>' : ""}</dd>
    <dt>Together</dt><dd class="${rel.good ? "ok" : rel.ok ? "warn" : "bad"}" style="font-family:inherit">${rel.label}</dd>`;
  document.getElementById("shiftVal").textContent = st.shift > 0 ? `+${st.shift}` : String(st.shift);
  document.getElementById("shift").value = st.shift;

  // harmony from notes
  const hs = document.getElementById("harmSummary");
  if (A.notes && B.notes) {
    const per = overlap(A.prof, st.aBar - 1, B.prof, st.bBar - 1, st.bars, st.shift);
    const mm = mean(per);
    const best = bestShift(A.prof, st.aBar - 1, B.prof, st.bBar - 1, st.bars);
    const word = mm === null ? "–" : mm > 0.25 ? '<span class="ok">agree</span>' : mm > 0 ? '<span class="warn">neutral</span>' : '<span class="bad">rub</span>';
    const rubs = per.filter((v) => v !== null && v < 0).length;
    hs.innerHTML = `<div class="big">${mm === null ? "–" : mm.toFixed(2)} ${word}</div><div class="muted" style="font-size:12px">mean agreement of the two songs' notes over the ${st.bars} bars (−1 to 1); ${rubs} bar${rubs === 1 ? "" : "s"} rub.${best.shift !== st.shift ? ` Best shift for B: <a href="#" id="useBest">${best.shift > 0 ? "+" : ""}${best.shift}</a> (${best.raw.toFixed(2)}).` : " This is the best shift."}</div>`;
    document.getElementById("useBest")?.addEventListener("click", (e) => { e.preventDefault(); setShift(best.shift); });
    drawShiftChart(best);
    document.getElementById("harmNote").textContent = "From the transcribed notes of each song's bass, other and vocal stems, bar by bar.";
  } else {
    hs.innerHTML = '<div class="muted">Needs MIDI for both songs (make it in the Crate).</div>';
    fitCanvas(document.getElementById("shiftChart"));
  }
  // basslines
  const bassEl = document.getElementById("bass");
  if (A.bass && B.bass) {
    const auto = automation();
    let raw = 0, heard = 0;
    for (let i = 0; i < st.bars; i++) {
      const a = (A.bass[st.aBar - 1 + i] ?? 0) > A.bassThreshold, b = (B.bass[st.bBar - 1 + i] ?? 0) > B.bassThreshold;
      if (a && b) {
        raw++;
        const u = i + 0.5;
        const aOn = gainAt(auto.A, u) > 0.15 && bandsAt(auto.A, u)[0] > 0.3, bOn = gainAt(auto.B, u) > 0.15 && bandsAt(auto.B, u)[0] > 0.3;
        if (aOn && bOn) heard++;
      }
    }
    bassEl.innerHTML = `<div><b class="mono">${raw}</b> of ${st.bars} bars have both basslines playing; <b class="${heard ? "warn" : "ok"} mono">${heard}</b> with this recipe.</div>${heard && st.recipe !== "bass-swap" ? '<div class="note">A bass swap would keep them apart.</div>' : ""}`;
  } else bassEl.innerHTML = '<div class="muted">Needs MIDI for both songs.</div>';

  // the code
  const taken = new Set();
  const a = { id: ident(A.song.name, taken), name: A.song.name, path: A.song.path, bpm: ga.bpm, key: A.a.key.key };
  const b = { id: ident(B.song.name, taken), name: B.song.name, path: B.song.path, bpm: gb.bpm, key: B.a.key.key };
  st.design = { a, b, aBar: st.aBar, bBar: st.bBar, bars: st.bars, tempo: st.tempo, shift: st.shift, recipe: st.recipe, swapAt: swapBar(), lead: st.lead };
  st.codeName = `${a.id}-to-${b.id}`;
  const nameIn0 = document.getElementById("saveName");
  st.code = transitionCode({ ...st.design, file: nameIn0.dataset.touched ? nameIn0.value.trim() : `mixes/${st.codeName}.ts` });
  document.getElementById("code").innerHTML = highlight(st.code);
  const nameIn = document.getElementById("saveName");
  if (!nameIn.dataset.touched) nameIn.value = `mixes/${st.codeName}.ts`;
  history.replaceState(null, "", `?a=${encodeURIComponent(A.song.path)}&b=${encodeURIComponent(B.song.path)}&aBar=${st.aBar}&bBar=${st.bBar}&bars=${st.bars}&recipe=${st.recipe}&tempo=${st.tempo}&shift=${st.shift}`);
  drawAll();
}

function setShift(s) { st.shift = Math.max(-6, Math.min(6, s)); update(); }

// ── quick listen: both songs in this page, sample-accurate, varispeed ──────
const pcmCache = new Map();
async function pcm(d, from, to) {
  const k = `${d.song.hash}:${from.toFixed(3)}:${to.toFixed(3)}`;
  if (!pcmCache.has(k)) pcmCache.set(k, (async () => {
    const r = await fetch(`/api/songs/${d.song.hash}/pcm?from=${from}&to=${to}`);
    if (!r.ok) throw new Error(`audio for ${d.song.name}: ${r.status}`);
    const i16 = new Int16Array(await r.arrayBuffer());
    const c = enable(), n = i16.length / 2;
    const buf = c.createBuffer(2, n, 44100);
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    for (let i = 0; i < n; i++) { L[i] = i16[2 * i] / 32768; R[i] = i16[2 * i + 1] / 32768; }
    return buf;
  })());
  return pcmCache.get(k);
}

let live = null;
async function quickListen(fromU = -st.lead) {
  stop();
  const c = enable();
  const A = decks.A, B = decks.B, T = shared();
  const bpb = A.a.grid.beatsPerBar || 4, spb = (bpb * 60) / T;
  const m = (u) => (u + st.lead) * spb;
  const sA0 = Math.max(0, songAtBar(A, st.aBar - st.lead)), sA1 = Math.min(A.a.seconds, songAtBar(A, st.aBar + st.bars));
  const sB0 = Math.max(0, songAtBar(B, st.bBar)), sB1 = Math.min(B.a.seconds, songAtBar(B, st.bBar + st.bars + st.lead));
  setStatus("Loading audio…");
  const [bufA, bufB] = await Promise.all([pcm(A, sA0, sA1), pcm(B, sB0, sB1)]);
  const rateA = (sA1 - sA0) / (m(st.bars) - m(-st.lead)), rateB = (sB1 - sB0) / (m(st.bars + st.lead) - m(0));
  const auto = automation();
  const t0 = c.currentTime + 0.12;
  const when = (u) => t0 + m(u) - m(fromU);
  const out = c.createGain(); out.gain.value = 0.8; out.connect(c.destination);
  const deck = (buf, rate, au, startU, endU) => {
    if (endU <= fromU) return null;
    const src = c.createBufferSource(); src.buffer = buf; src.playbackRate.value = rate;
    const gain = c.createGain(), low = c.createBiquadFilter(), hp = c.createBiquadFilter();
    low.type = "highpass"; low.Q.value = 0.7; hp.type = "highpass"; hp.Q.value = 0.7;
    const dry = c.createGain(), wet = c.createGain(), delay = c.createDelay(4), fb = c.createGain();
    delay.delayTime.value = 60 / T; fb.gain.value = 0;
    src.connect(gain).connect(low).connect(hp);
    hp.connect(dry).connect(out);
    hp.connect(delay); delay.connect(fb).connect(delay); delay.connect(wet).connect(out);
    // automation curves sampled 32 times a bar
    const steps = Math.max(2, Math.ceil((endU - Math.max(fromU, startU)) * 32));
    const u0 = Math.max(fromU, startU);
    const curve = (fn) => { const a = new Float32Array(steps); for (let i = 0; i < steps; i++) a[i] = fn(u0 + ((endU - u0) * i) / (steps - 1)); return a; };
    const dur = m(endU) - m(u0);
    gain.gain.setValueCurveAtTime(curve((u) => gainAt(au, u)), when(u0), dur);
    low.frequency.setValueCurveAtTime(curve((u) => (valueAt(au.low, 0, au.start, u) >= 0.5 ? 220 : 10)), when(u0), dur);
    hp.frequency.setValueCurveAtTime(curve((u) => valueAt(au.hp, 20, au.start, u)), when(u0), dur);
    wet.gain.setValueCurveAtTime(curve((u) => 0.5 * valueAt(au.echo, 0, au.start, u)), when(u0), dur);
    fb.gain.setValueCurveAtTime(curve((u) => 0.6 * valueAt(au.echo, 0, au.start, u)), when(u0), dur + 0.01);
    const offset = (u0 - startU) * spb * rate;
    src.start(when(u0), offset);
    src.stop(when(endU) + 0.05);
    return src;
  };
  live = { srcs: [deck(bufA, rateA, auto.A, -st.lead, st.bars), deck(bufB, rateB, auto.B, 0, st.bars + st.lead)].filter(Boolean), out, t0, fromU, spb };
  setStatus(`Quick listen at ${T.toFixed(2)} BPM`);
  const tick = () => {
    if (!live) return;
    const lat = c.outputLatency || c.baseLatency || 0;
    playU = live.fromU + (c.currentTime - live.t0 - lat) / live.spb;
    if (playU > st.bars + st.lead) { stop(); return; }
    drawAlign();
    live.raf = requestAnimationFrame(tick);
  };
  tick();
}
function stop() {
  if (live) { for (const s of live.srcs) try { s.stop(); } catch {} live.out.disconnect(); cancelAnimationFrame(live.raf); live = null; }
  player.stop();
  playU = NaN;
  drawAlign();
  setStatus("");
}
const setStatus = (s) => (document.getElementById("status").textContent = s);

async function renderExactly() {
  stop();
  const file = `mixes/.lab/${st.codeName}.ts`;
  setStatus("Saving the code and running it…");
  try {
    await api.save(file, transitionCode({ ...st.design, file }));
    const run = await api.run(file);
    if (!run.ok) throw new Error(run.error?.message ?? "the code did not run");
    setStatus("Rendering…");
    const r = await api.render({ file });
    setStatus(`Rendered${r.cached ? " (cached)" : r.ms ? ` in ${(r.ms / 1000).toFixed(1)} s` : ""}. Playing.`);
    await player.play(r.url, 0);
  } catch (e) {
    setStatus("");
    toast(`Render exactly: ${e.message}`, { bad: true, ms: 10000 });
  }
}

// ── controls ─────────────────────────────────────────────────────────────────
function seg(id, options, key, after = update) {
  const el = document.getElementById(id);
  el.innerHTML = options.map(([v, label]) => `<button data-v="${v}">${label}</button>`).join("");
  const sync = () => { for (const b of el.children) b.setAttribute("aria-pressed", String(b.dataset.v) === String(st[key])); };
  for (const b of el.children) b.onclick = () => { st[key] = isNaN(+b.dataset.v) ? b.dataset.v : +b.dataset.v; if (key === "bars") st.swapAt = null; sync(); after(); };
  sync();
  return sync;
}

function defaultsFor() {
  const nA = decks.A.barTimes.length;
  // end the overlap a few bars before A's last bar line, starting on a phrase (every 8 bars from bar 1)
  let a = Math.max(1, nA - st.bars - 3);
  a = Math.max(1, a - ((a - 1) % 8));
  st.aBar = a;
  st.bBar = 1;
}

async function setDeck(which, path, keepPositions = false) {
  decks[which] = await load(path);
  document.getElementById(which === "A" ? "selA" : "selB").value = path;
  if (!keepPositions && decks.A && decks.B) defaultsFor();
}

async function main() {
  songs = (await api.songs()).filter((s) => s.analysed);
  if (songs.length < 2) { document.querySelector(".layout").innerHTML = '<div class="muted" style="padding:40px">The Lab needs at least two analysed songs.</div>'; return; }
  const opts = songs.map((s) => `<option value="${esc(s.path)}">${esc(s.name)} · ${s.bpm.toFixed(0)} · ${s.camelot}</option>`).join("");
  document.getElementById("selA").innerHTML = opts;
  document.getElementById("selB").innerHTML = opts;
  seg("bars", [[8, "8"], [16, "16"], [32, "32"], [64, "64"]], "bars", () => { update(); });
  seg("recipe", [["blend", "Blend"], ["bass-swap", "Bass swap"], ["filter", "Filter out"], ["echo", "Echo out"], ["cut", "Cut"]], "recipe");
  seg("tempo", [["a", "A's"], ["meet", "Meet"], ["b", "B's"]], "tempo");
  const q = new URLSearchParams(location.search);
  // a pleasant default pair: the two steady songs closest in tempo
  let pa = q.get("a"), pb = q.get("b");
  if (!pa || !pb) {
    const steady = songs.filter((s) => s.steady);
    let best = [songs[0], songs[1]], bd = Infinity;
    for (const x of steady) for (const y of steady) if (x !== y) { const d = Math.abs(x.bpm - y.bpm); if (d < bd) { bd = d; best = [x, y]; } }
    pa = best[0].path; pb = best[1].path;
  }
  await setDeck("A", pa); await setDeck("B", pb);
  for (const k of ["aBar", "bBar", "bars", "shift"]) if (q.get(k)) st[k] = +q.get(k);
  for (const k of ["recipe", "tempo"]) if (q.get(k)) st[k] = q.get(k);
  seg("bars", [[8, "8"], [16, "16"], [32, "32"], [64, "64"]], "bars");
  seg("recipe", [["blend", "Blend"], ["bass-swap", "Bass swap"], ["filter", "Filter out"], ["echo", "Echo out"], ["cut", "Cut"]], "recipe");
  seg("tempo", [["a", "A's"], ["meet", "Meet"], ["b", "B's"]], "tempo");

  document.getElementById("selA").onchange = async (e) => { await setDeck("A", e.target.value); update(); };
  document.getElementById("selB").onchange = async (e) => { await setDeck("B", e.target.value); update(); };
  document.getElementById("swap").onclick = async () => { const a = decks.A.song.path, b = decks.B.song.path; await setDeck("A", b); await setDeck("B", a); update(); };
  document.getElementById("shift").oninput = (e) => setShift(+e.target.value);
  document.getElementById("quick").onclick = () => quickListen(-st.lead).catch((e) => toast(e.message, { bad: true }));
  document.getElementById("exact").onclick = renderExactly;
  document.getElementById("stop").onclick = stop;
  document.getElementById("copy").onclick = () => { navigator.clipboard?.writeText(st.code); toast("Copied the mix file."); };
  document.getElementById("saveName").oninput = (e) => (e.target.dataset.touched = "1");
  document.getElementById("save").onclick = async () => {
    const file = document.getElementById("saveName").value.trim();
    try {
      const r = await api.save(file, transitionCode({ ...st.design, file }));
      toast(`Saved ${r.file}`);
      const link = document.getElementById("toMirror");
      link.href = `/mirror.html?file=${encodeURIComponent(r.file)}`; link.style.display = "";
    } catch (e) { toast(e.message, { bad: true }); }
  };

  // drag on the alignment view: slide B against A, a bar at a time; click: quick listen from there
  const align = document.getElementById("align");
  let drag = null;
  align.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, bBar: st.bBar, aBar: st.aBar, moved: false, y: e.offsetY }; try { align.setPointerCapture(e.pointerId); } catch {} });
  align.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const w = align.getBoundingClientRect().width, G = geometry(w);
    const bars = Math.round((e.clientX - drag.x) / (G.x(1) - G.x(0)));
    if (bars) drag.moved = true;
    const nB = decks.B.barTimes.length;
    st.bBar = Math.max(1, Math.min(nB - st.bars, drag.bBar - bars));
    update();
  });
  align.addEventListener("pointerup", (e) => {
    if (drag && !drag.moved) { const w = align.getBoundingClientRect().width; quickListen(Math.max(-st.lead, Math.floor(geometry(w).u(e.offsetX)))); }
    drag = null;
  });
  // click the overviews to move the overlap in A, or B's entry
  for (const [id, which] of [["ovA", "A"], ["ovB", "B"]]) {
    document.getElementById(id).onclick = (e) => {
      const r = e.currentTarget.getBoundingClientRect(), d = decks[which];
      const t = ((e.clientX - r.left) / r.width) * d.a.seconds;
      let bar = 1; d.barTimes.forEach((bt, i) => { if (bt <= t) bar = i + 1; });
      if (which === "A") st.aBar = Math.max(1, Math.min(d.barTimes.length - st.bars, bar));
      else st.bBar = Math.max(1, Math.min(d.barTimes.length - st.bars, bar));
      update();
    };
  }
  document.addEventListener("keydown", (e) => {
    if (e.target.matches("input, select")) return;
    if (e.code === "Space") { e.preventDefault(); live ? stop() : quickListen(-st.lead); }
    if (e.key === "ArrowRight") { st.bBar = Math.max(1, st.bBar - (e.shiftKey ? 8 : 1)); update(); }
    if (e.key === "ArrowLeft") { st.bBar += e.shiftKey ? 8 : 1; update(); }
  });
  window.addEventListener("resize", drawAll);
  update();
}
main();
