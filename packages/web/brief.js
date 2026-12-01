// Brief: listen, pin moments, and get an exact request for a language model to write the mix.
import { api, topbar, connect, showJob, toast, fmtTime, esc } from "/lib/api.js";
import { audioGate, Player } from "/lib/audio.js";
import { fitCanvas, drawWave, peaksFor } from "/lib/wave.js";
import { keyRelation, barProfiles, bestShift, tempoMatch } from "/lib/music.js";
import { ident } from "/lib/codegen.js";

topbar("brief");
audioGate();
connect(showJob);

let songs = [], overrides = {};
const lanes = [];               // { song, a, id, barTimes, pins: [{t, bar, beat, note}], prof }
const player = new Player();
let playing = null;             // the lane being played

const STORE = "mixide.brief";
function persist() {
  try { localStorage.setItem(STORE, JSON.stringify({ goal: g("goal").value, file: g("file").value, lanes: lanes.map((l) => ({ path: l.song.path, pins: l.pins })) })); } catch {}
}
const g = (id) => document.getElementById(id);

async function addLane(path, pins = []) {
  const song = songs.find((s) => s.path === path);
  if (!song || lanes.some((l) => l.song.path === path)) return;
  const [a, notes] = await Promise.all([api.analysis(song.hash), api.notes(song.hash)]);
  const taken = new Set(lanes.map((l) => l.id));
  const lane = { song, a, notes, id: ident(song.name, taken), barTimes: a.grid.barStarts.map((i) => a.grid.beats[i]), pins };
  if (notes?.bars) {
    const all = barProfiles(notes);
    lane.prof = lane.barTimes.map((t) => { let best = null, bd = Infinity; for (const b of all) { const d = Math.abs(b.t - t); if (d < bd) { bd = d; best = b; } } return bd < 0.25 ? best : null; });
  }
  lanes.push(lane);
  renderLanes();
}

function place(lane, t, toBeat) {
  const g2 = lane.a.grid;
  if (t < lane.barTimes[0]) return { t: lane.barTimes[0], bar: 1, beat: 1, pickup: true };
  let bar = 1;
  lane.barTimes.forEach((bt, i) => { if (bt <= t) bar = i + 1; });
  if (!toBeat) {
    // nearest bar line
    const next = lane.barTimes[bar];
    if (next !== undefined && next - t < t - lane.barTimes[bar - 1]) bar += 1;
    return { t: lane.barTimes[bar - 1], bar, beat: 1 };
  }
  const i0 = g2.barStarts[bar - 1], i1 = g2.barStarts[bar] ?? g2.beats.length;
  let best = i0;
  for (let i = i0; i < i1; i++) if (Math.abs(g2.beats[i] - t) < Math.abs(g2.beats[best] - t)) best = i;
  return { t: g2.beats[best], bar, beat: best - i0 + 1, n: best - g2.barStarts[0] + 1 };
}
/** Code naming a pin: a bar line, or for a beat inside a bar, the song's own beat counted from bar 1. */
const refOf = (lane, p) => (p.beat > 1 && p.n ? `${lane.id}.beat(${p.n})` : `${lane.id}.bar(${p.bar})`);
const whereOf = (lane, p) => (p.beat > 1 ? `bar ${p.bar}, beat ${p.beat}` : `bar ${p.bar}`);

function renderLanes() {
  const box = g("lanes");
  box.innerHTML = "";
  for (const lane of lanes) {
    const el = document.createElement("section");
    el.className = "lane";
    const cues = Object.entries(overrides.songs?.[lane.song.path]?.cues ?? {});
    el.innerHTML = `<header><button class="ghost play">▶</button><b>${esc(lane.song.name)}</b><span class="chip mono">${lane.id}</span><span class="chip">${lane.a.grid.bpm.toFixed(1)} BPM</span><span class="chip">${lane.a.key.key} · ${lane.a.key.camelot}</span>${cues.length ? `<span class="chip">cues: ${cues.map(([n]) => esc(n)).join(", ")}</span>` : ""}<span style="flex:1"></span><button class="ghost up" title="Earlier in the set">↑</button><button class="ghost rm" title="Remove">✕</button></header>
      <canvas></canvas><div class="pins"></div>`;
    box.append(el);
    lane.el = el;
    const c = el.querySelector("canvas");
    c.onclick = (e) => {
      const r = c.getBoundingClientRect();
      const t = ((e.clientX - r.left) / r.width) * lane.a.seconds;
      if (e.altKey) { playFrom(lane, t); return; }
      lane.pins.push({ ...place(lane, t, e.shiftKey), note: "" });
      lane.pins.sort((x, y) => x.t - y.t);
      renderPins(lane); drawLane(lane); update();
      el.querySelectorAll(".pins input")[lane.pins.findIndex((p) => p.note === "")]?.focus();
    };
    el.querySelector(".play").onclick = () => (playing === lane && player.playing ? player.stop() : playFrom(lane, lane.pins[0]?.t ?? lane.barTimes[0]));
    el.querySelector(".rm").onclick = () => { lanes.splice(lanes.indexOf(lane), 1); renderLanes(); };
    el.querySelector(".up").onclick = () => { const i = lanes.indexOf(lane); if (i > 0) { lanes.splice(i, 1); lanes.splice(i - 1, 0, lane); renderLanes(); } };
    renderPins(lane);
    drawLane(lane);
  }
  update();
}

function renderPins(lane) {
  const box = lane.el.querySelector(".pins");
  box.innerHTML = lane.pins.map((p, i) => `<div class="pin"><button class="ghost" data-go="${i}">▶</button><code>${esc(refOf(lane, p))}</code><input type="text" data-i="${i}" placeholder="what happens here, or what you want here" value="${esc(p.note)}"><button class="ghost" data-x="${i}">✕</button></div>`).join("") || '<div class="hint">No pins yet. Click the waveform where something matters.</div>';
  for (const inp of box.querySelectorAll("input")) inp.oninput = () => { lane.pins[+inp.dataset.i].note = inp.value; update(); };
  for (const b of box.querySelectorAll("[data-go]")) b.onclick = () => playFrom(lane, Math.max(0, lane.pins[+b.dataset.go].t - 2));
  for (const b of box.querySelectorAll("[data-x]")) b.onclick = () => { lane.pins.splice(+b.dataset.x, 1); renderPins(lane); drawLane(lane); update(); };
}

async function drawLane(lane) {
  const c = lane.el.querySelector("canvas");
  const { g: gc, w, h } = fitCanvas(c);
  const S = lane.a.seconds;
  const wave = await peaksFor(lane.song.hash, S / w);
  if (lane.barTimes[0] > 0) { gc.fillStyle = "#c8a6ff14"; gc.fillRect(0, 0, (lane.barTimes[0] / S) * w, h); }
  drawWave(gc, wave, { x0: 0, x1: w, yMid: h / 2 + 6, half: h / 2 - 10, songAt: (x) => (x / w) * S });
  gc.font = "10px ui-monospace, monospace";
  lane.barTimes.forEach((t, i) => { if (i % 16 === 0) { const x = (t / S) * w; gc.fillStyle = "#8fb3ff88"; gc.fillRect(x, 0, 1, h); gc.fillStyle = "#8fb3ff"; gc.fillText(String(i + 1), x + 2, 10); } });
  for (const [name, cue] of Object.entries(overrides.songs?.[lane.song.path]?.cues ?? {})) { const x = (cue.t / S) * w; gc.fillStyle = "#c8a6ff"; gc.fillRect(x, 0, 2, h); gc.fillText(name, x + 4, h - 4); }
  lane.pins.forEach((p, i) => { const x = (p.t / S) * w; gc.fillStyle = "#f6c453"; gc.fillRect(x - 1, 0, 2, h); gc.beginPath(); gc.arc(x, 14, 7, 0, 7); gc.fill(); gc.fillStyle = "#0b0d12"; gc.font = "bold 9px system-ui"; gc.fillText(String(i + 1), x - 2.5, 17); });
  if (playing === lane && player.playing) { gc.fillStyle = "#fff"; gc.fillRect((player.pos() / S) * w, 0, 2, h); }
}

function playFrom(lane, t) { playing = lane; player.play(api.audioUrl(lane.song.hash), t); }
player.on(() => playing && drawLane(playing));
document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, textarea, select")) return;
  if ((e.key === "p" || e.key === "P") && playing && player.playing) {
    playing.pins.push({ ...place(playing, player.pos(), e.shiftKey), note: "" });
    playing.pins.sort((x, y) => x.t - y.t);
    renderPins(playing); drawLane(playing); update();
  }
  if (e.code === "Space") { e.preventDefault(); player.toggle(); }
});

// ── the request ─────────────────────────────────────────────────────────────
function update() {
  persist();
  const L = [];
  const file = g("file").value.trim() || "mixes/my-mix.ts";
  L.push(`Write the MixIDE mix file \`${file}\`.`, "");
  L.push("## What it should do", "", g("goal").value.trim() || "(describe the mix above)", "");
  if (lanes.length) {
    L.push("## Songs, in set order", "");
    L.push("Import each as shown; the name is the one to use in code. Bars are each song's own bars: bar 1 is its first real bar line.", "");
    for (const lane of lanes) {
      const a = lane.a, gr = a.grid, tc = a.tempoCheck ?? {};
      L.push(`- \`import ${lane.id} from "../${lane.song.path}";\``);
      if (g("facts").checked) {
        const facts = [`${gr.bpm.toFixed(2)} BPM${gr.steady ? "" : " (drifts: it is not on one steady grid, so give it tempo keyframes wherever it must line up)"}`, `${gr.beatsPerBar} beats per bar`, `${gr.barStarts.length} bars, ${fmtTime(a.seconds).replace(/\.\d$/, "")}`];
        if (gr.bar1) facts.push(`${gr.bar1}-beat pickup before bar 1 (reach it with \`${lane.id}.start\`)`);
        facts.push(`key ${a.key.key} (${a.key.camelot})${a.key.agree === false ? `, but the detectors disagree: ${(a.key.candidates ?? []).map((c) => `${c.detector} ${c.key}`).join(", ")}` : ""}`);
        if (tc.relation === "double" || tc.relation === "half") facts.push(`other estimators hear ${tc.relation === "double" ? "half" : "twice"} this tempo (${tc.essentiaBpm} / ${tc.librosaBpm}); use .${tc.relation === "double" ? "halfTime" : "doubleTime"}() if that is how it should count`);
        L.push(`  - ${facts.join("; ")}.`);
        const cues = Object.entries(overrides.songs?.[lane.song.path]?.cues ?? {});
        if (cues.length) L.push(`  - Cue points: ${cues.map(([n, c]) => `\`${lane.id}.marker("${n}")\` (bar ${c.bar})`).join(", ")}.`);
      }
      for (const p of lane.pins) L.push(`  - At \`${refOf(lane, p)}\` (${whereOf(lane, p)}, ${fmtTime(p.t)} into the song): ${p.note.trim() || "(no note)"}`);
    }
    L.push("");
  }
  if (g("pairs").checked && lanes.length > 1) {
    L.push("## How each pair fits", "");
    for (let i = 1; i < lanes.length; i++) {
      const A = lanes[i - 1], B = lanes[i];
      const t = tempoMatch(B.a.grid.bpm, A.a.grid.bpm), rel = keyRelation(A.a.key.key, B.a.key.key);
      let line = `- \`${A.id}\` → \`${B.id}\`: ${B.id} needs ${t.pct >= 0 ? "+" : ""}${t.pct.toFixed(1)} % to match ${A.id}'s tempo${t.factor !== 1 ? ` counted at ${t.label}` : ""}${Math.abs(t.pct) > 8 ? " (more than 8 %: consider meeting in the middle)" : ""}; keys: ${rel.label}`;
      if (A.prof && B.prof) {
        const n = Math.min(32, A.prof.length, B.prof.length);
        const best = bestShift(A.prof, A.prof.length - n, B.prof, 0, n);
        const at0 = best.all.find((x) => x.shift === 0);
        if (at0) line += `; their transcribed notes agree ${at0.mean.toFixed(2)} (−1 rub … 1 agree) over ${A.id}'s last ${n} bars and ${B.id}'s first ${n}${best.shift && best.raw - at0.mean > 0.1 ? `, ${best.raw.toFixed(2)} with ${B.id} shifted ${best.shift > 0 ? "+" : ""}${best.shift} semitones (\`.pitch(${best.shift})\`)` : ""}`;
      }
      L.push(line + ".");
    }
    L.push("");
  }
  L.push("## Rules", "");
  L.push("- Follow `packages/core/src/api.ts` and the style of `examples/`: rulers (slices that name places), then each song decorated with keyframes placed by those rulers, then placement with `parallel` and `startAt`.");
  L.push("- Nothing is automatic: songs only line up where their tempo keyframes agree, and only change key where you call `.pitch()`.");
  L.push("- Place things by bars and markers from the songs above, not by seconds, unless a note asks for a time.");
  L.push("- Put a `.preview(\"name\", from, to)` on each transition so it can be auditioned on its own.");
  L.push(`- When done, I will open it in the Mirror (/mirror.html?file=${encodeURIComponent(file)}) to hear it.`);
  window.__prompt = L.join("\n");
  g("prompt").textContent = window.__prompt;
}

async function main() {
  songs = (await api.songs()).filter((s) => s.analysed);
  overrides = await api.overrides().catch(() => ({}));
  g("add").innerHTML = songs.map((s) => `<option value="${esc(s.path)}">${esc(s.name)} · ${s.bpm.toFixed(0)} · ${s.camelot}</option>`).join("");
  g("addBtn").onclick = () => addLane(g("add").value);
  for (const id of ["goal", "file", "facts", "pairs"]) g(id).oninput = g(id).onchange = update;
  g("copy").onclick = () => { navigator.clipboard?.writeText(window.__prompt); toast("Copied the request."); };
  g("save").onclick = async () => {
    const file = g("file").value.trim().replace(/\.ts$/, "") + ".brief.md";
    try {
      const r = await api.save(file, window.__prompt + "\n");
      toast(`Saved ${r.file}: point the model at it.`);
    } catch (e) { toast(e.message, { bad: true }); }
  };
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE) ?? "null"); } catch {}
  if (saved) { g("goal").value = saved.goal ?? ""; g("file").value = saved.file ?? g("file").value; for (const l of saved.lanes ?? []) await addLane(l.path, l.pins ?? []); }
  update();
  window.addEventListener("resize", () => lanes.forEach(drawLane));
}
main();
