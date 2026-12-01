// Three-band waveforms drawn from the analysis cache's peaks (docs/briefs/02-visualization.md).
// Nothing is rendered to draw a waveform: a clip is a window on its song's peaks, stretched by
// whatever maps screen x to song time (spec section 11, "derive waveforms, do not render them").
import { api } from "./api.js";

export const SR = 44100;
export const RESOLUTIONS = [256, 1024, 4096, 16384];

let colours = null;
function palette() {
  if (colours) return colours;
  const cs = getComputedStyle(document.documentElement);
  colours = { low: cs.getPropertyValue("--low").trim(), mid: cs.getPropertyValue("--mid").trim(), high: cs.getPropertyValue("--high").trim() };
  return colours;
}

/** The coarsest resolution that still gives at least one bin per pixel. */
export function pickRes(secondsPerPixel) {
  const spp = secondsPerPixel * SR;
  let best = RESOLUTIONS[0];
  for (const n of RESOLUTIONS) if (n <= spp) best = n;
  return best;
}

/** Load peaks for a song at the resolution suited to this zoom (cached by api). */
export function peaksFor(hash, secondsPerPixel) {
  const n = pickRes(secondsPerPixel);
  return api.peaks(hash, n).then((p) => (p ? { peaks: p, n } : null));
}

/**
 * Draw a waveform. `songAt(x)` gives the song time (seconds) under pixel column x, or NaN where
 * nothing plays. Heights are scaled by `gain(x)` (linear, 1 = as recorded) when given, and each band
 * by `bands(x)` -> [low, mid, high] multipliers (to show an EQ cut or a filter sweep).
 */
export function drawWave(g, wave, { x0, x1, yMid, half, songAt, gain, bands, alpha = 1, tint }) {
  if (!wave) return;
  const { peaks, n } = wave;
  const bins = peaks.length / 3;
  const c = palette();
  const rgb = (hex) => { const v = parseInt(hex.replace("#", ""), 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; };
  const L = rgb(c.low), M = rgb(c.mid), H = rgb(c.high), T = tint ? rgb(tint) : null;
  g.save();
  g.globalAlpha = alpha;
  // One column per pixel: height from the loudest band, colour from the bands' share of energy
  // (bass reads red, mids amber, highs blue), as DJ software draws them.
  let prev = songAt(x0);
  for (let x = x0; x < x1; x++) {
    const next = songAt(x + 1);
    if (!isFinite(prev) || !isFinite(next)) { prev = next; continue; }
    let i0 = Math.floor((Math.min(prev, next) * SR) / n), i1 = Math.ceil((Math.max(prev, next) * SR) / n);
    if (i1 <= i0) i1 = i0 + 1;
    i0 = Math.max(0, i0); i1 = Math.min(bins, i1);
    let lo = 0, mi = 0, hi = 0;
    for (let i = i0; i < i1; i++) {
      const k = i * 3;
      if (peaks[k] > lo) lo = peaks[k];
      if (peaks[k + 1] > mi) mi = peaks[k + 1];
      if (peaks[k + 2] > hi) hi = peaks[k + 2];
    }
    prev = next;
    if (bands) { const b = bands(x); lo *= b[0]; mi *= b[1]; hi *= b[2]; }
    const amp = Math.max(lo, mi, hi) * (gain ? gain(x) : 1);
    const h = (amp / 255) * half;
    if (h < 0.3) continue;
    const wl = lo * lo, wm = mi * mi, wh = hi * hi, ws = wl + wm + wh || 1;
    const col = T ?? [0, 1, 2].map((j) => Math.round((L[j] * wl + M[j] * wm + H[j] * wh) / ws));
    g.fillStyle = `rgb(${col[0]},${col[1]},${col[2]})`;
    g.fillRect(x, yMid - h, 1, h * 2);
    // a brighter core where the bass is strong, so kicks stand out at a glance
    const hl = (lo / 255) * half * (gain ? gain(x) : 1) * 0.55;
    if (!T && hl > 1) { g.fillStyle = `rgba(${L[0]},${L[1]},${L[2]},0.55)`; g.fillRect(x, yMid - hl, 1, hl * 2); }
  }
  g.restore();
}

/** Mean low+mid level per window of `seconds`, 0..1: a song's energy over time. */
export function energy(wave, seconds = 4) {
  if (!wave) return [];
  const { peaks, n } = wave;
  const per = Math.max(1, Math.round((seconds * SR) / n));
  const out = [];
  for (let i = 0; i < peaks.length / 3; i += per) {
    let s = 0, c = 0;
    for (let j = i; j < Math.min(i + per, peaks.length / 3); j++) { s += peaks[j * 3] * 0.6 + peaks[j * 3 + 1] * 0.4; c++; }
    out.push(c ? s / c / 255 : 0);
  }
  return out;
}

/** Size a canvas to its CSS box at the device's pixel ratio; returns a context in CSS pixels. */
export function fitCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const r = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  return { g, w, h };
}

/**
 * A horizontal view onto a time axis: `t0` seconds at the left edge, `spp` seconds per pixel.
 * Wheel scrolls, ctrl/cmd-wheel or pinch zooms around the pointer, drag pans.
 */
export class View {
  constructor({ t0 = 0, spp = 0.05, min = 0, max = 600, minSpp = 0.0015, maxSpp = 2 } = {}) {
    Object.assign(this, { t0, spp, min, max, minSpp, maxSpp });
    this.listeners = new Set();
  }
  x(t) { return (t - this.t0) / this.spp; }
  t(x) { return this.t0 + x * this.spp; }
  set(t0, spp = this.spp) {
    this.spp = Math.min(this.maxSpp, Math.max(this.minSpp, spp));
    this.t0 = t0;
    for (const f of this.listeners) f(this);
  }
  fit(t0, t1, width) { this.set(t0, (t1 - t0) / Math.max(1, width)); }
  on(f) { this.listeners.add(f); return () => this.listeners.delete(f); }
  /** Wheel and drag on an element; `onClick(t, ev)` for clicks that were not drags. */
  attach(el, { onClick, onHover } = {}) {
    el.addEventListener("wheel", (e) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left;
      if (e.ctrlKey || e.metaKey) {
        const t = this.t(x);
        const spp = this.spp * Math.exp(e.deltaY * 0.0025);
        const clamped = Math.min(this.maxSpp, Math.max(this.minSpp, spp));
        this.set(t - x * clamped, clamped);
      } else {
        const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        this.set(this.t0 + d * this.spp);
      }
    }, { passive: false });
    let down = null;
    el.addEventListener("pointerdown", (e) => { down = { x: e.clientX, t0: this.t0, moved: false }; try { el.setPointerCapture(e.pointerId); } catch {} });
    el.addEventListener("pointermove", (e) => {
      const rect = el.getBoundingClientRect();
      onHover?.(this.t(e.clientX - rect.left), e);
      if (!down) return;
      const dx = e.clientX - down.x;
      if (Math.abs(dx) > 3) down.moved = true;
      if (down.moved) this.set(down.t0 - dx * this.spp);
    });
    el.addEventListener("pointerup", (e) => {
      const rect = el.getBoundingClientRect();
      if (down && !down.moved) onClick?.(this.t(e.clientX - rect.left), e);
      down = null;
    });
    el.addEventListener("pointerleave", () => onHover?.(NaN));
  }
}

/** Piecewise-linear lookup in a sorted [[x, y], …] table (a Clip's map). NaN outside. */
export function interp(table, x) {
  if (!table.length || x < table[0][0] || x > table[table.length - 1][0]) return NaN;
  let lo = 0, hi = table.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (table[m][0] <= x) lo = m; else hi = m; }
  const [x0, y0] = table[lo], [x1, y1] = table[hi];
  return x1 === x0 ? y0 : y0 + ((x - x0) * (y1 - y0)) / (x1 - x0);
}
