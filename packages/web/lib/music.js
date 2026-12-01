// Keys, Camelot, and how well two songs' notes sit together. Pure functions, no DOM.

export const NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const CAMELOT_MAJOR = { B: 1, "F#": 2, "C#": 3, "G#": 4, "D#": 5, "A#": 6, F: 7, C: 8, G: 9, D: 10, A: 11, E: 12 };

export const isMinor = (key) => key.endsWith("m");
export const rootOf = (key) => NOTES.indexOf(isMinor(key) ? key.slice(0, -1) : key);

/** "Am" -> "8A", "C" -> "8B". */
export function camelot(key) {
  if (!key) return "";
  if (isMinor(key)) return `${CAMELOT_MAJOR[NOTES[(rootOf(key) + 3) % 12]]}A`;
  return `${CAMELOT_MAJOR[key]}B`;
}
export function camelotNum(code) { return parseInt(code, 10); }

/** A colour per Camelot hour, the usual wheel. */
export function camelotColor(code) {
  const n = camelotNum(code);
  const hue = ((n - 1) * 30 + 150) % 360;
  return `hsl(${hue} ${code?.endsWith("A") ? 65 : 75}% ${code?.endsWith("A") ? 62 : 70}%)`;
}

/** Semitones that move key `from` onto key `to` (or its relative), shortest way: -6..+6. As api.ts keyShift. */
export function keyShift(from, to) {
  const rel = (k) => (isMinor(k) ? (rootOf(k) + 3) % 12 : rootOf(k)); // compare via relative majors
  let d = (rel(to) - rel(from) + 12) % 12;
  if (d > 6) d -= 12;
  return d;
}

/** Transpose a key by semitones. */
export function transpose(key, semis) {
  const r = (rootOf(key) + semis + 120) % 12;
  return NOTES[r] + (isMinor(key) ? "m" : "");
}

/** How two keys relate for mixing. */
export function keyRelation(a, b) {
  if (!a || !b) return { kind: "unknown", label: "?" };
  if (a === b) return { kind: "same", label: "same key", good: true };
  const ca = camelot(a), cb = camelot(b);
  const na = camelotNum(ca), nb = camelotNum(cb);
  if (na === nb) return { kind: "relative", label: "relative major/minor", good: true };
  const step = ((nb - na + 12) % 12);
  if (ca.slice(-1) === cb.slice(-1) && (step === 1 || step === 11)) return { kind: "fifth", label: step === 1 ? "+1 on the wheel" : "−1 on the wheel", good: true };
  if (ca.slice(-1) === cb.slice(-1) && (step === 2 || step === 10)) return { kind: "energy", label: "±2 on the wheel (energy shift)", good: false, ok: true };
  if (rootOf(a) === rootOf(b)) return { kind: "parallel", label: "parallel major/minor", good: false, ok: true };
  return { kind: "clash", label: `${step <= 6 ? "+" : "−"}${step <= 6 ? step : 12 - step} on the wheel`, good: false };
}

// ── harmony from transcribed notes ──────────────────────────────────────────

/**
 * Consonance of two pitch classes an interval apart (interval class 0..6). Unisons, fifths and
 * fourths sit well; thirds and sixths are fine; seconds and the tritone rub.
 */
const CONSONANCE = [1.0, -1.0, -0.35, 0.45, 0.55, 0.75, -0.6];

export function normalise(v) {
  const s = Math.hypot(...v);
  return s > 0 ? v.map((x) => x / s) : v.slice();
}

/**
 * -1 (every note rubs) .. 1 (every note agrees) for two 12-bin pitch-class weightings: the
 * consonance of every pair of pitch classes sounding together, averaged by their weights.
 */
export function consonance(pa, pb) {
  let s = 0, w = 0;
  for (let i = 0; i < 12; i++) {
    if (!(pa[i] > 0)) continue;
    for (let j = 0; j < 12; j++) {
      if (!(pb[j] > 0)) continue;
      const ic = Math.min((i - j + 12) % 12, (j - i + 12) % 12);
      s += pa[i] * pb[j] * CONSONANCE[ic];
      w += pa[i] * pb[j];
    }
  }
  return w > 0 ? s / w : 0;
}

/** Rotate a profile up by `semis`. */
export const shiftProfile = (p, semis) => p.map((_, i) => p[(i - semis + 120) % 12]);

/** Sum the per-bar profiles of the chosen parts (notes.json "bars"). */
export function barProfiles(notes, parts = ["bass", "other", "vocals"]) {
  if (!notes?.bars) return [];
  return notes.bars.map((b) => {
    const v = new Array(12).fill(0);
    for (const part of parts) {
      const p = b.pc?.[part];
      if (p) for (let i = 0; i < 12; i++) v[i] += p[i];
    }
    return { t: b.t, pc: v, weight: v.reduce((x, y) => x + y, 0) };
  });
}

/**
 * Bar-by-bar consonance of song A's bars [a0, a0+n) against song B's bars [b0, b0+n), with B
 * shifted by `shift` semitones. Bars where either side is near silent count as neutral (null).
 */
export function overlap(profA, a0, profB, b0, n, shift = 0) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const A = profA[a0 + i], B = profB[b0 + i];
    if (!A || !B || A.weight < 1e-3 || B.weight < 1e-3) { out.push(null); continue; }
    out.push(consonance(A.pc, shiftProfile(B.pc, shift)));
  }
  return out;
}

export function mean(xs) {
  const v = xs.filter((x) => x !== null && isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

/** The shift in -6..+6 that makes the overlap agree best (a small cost per semitone moved). */
export function bestShift(profA, a0, profB, b0, n) {
  let best = { shift: 0, score: -Infinity, raw: null };
  const all = [];
  for (let s = -6; s <= 6; s++) {
    const m = mean(overlap(profA, a0, profB, b0, n, s));
    if (m === null) continue;
    const score = m - 0.04 * Math.abs(s);   // shifting far costs sound quality; it must clearly help
    all.push({ shift: s, mean: m });
    if (score > best.score) best = { shift: s, score, raw: m };
  }
  return { ...best, all };
}

// Krumhansl-Kessler key profiles.
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/** The best-matching key for a pitch-class profile, with the correlation of every key. */
export function keyOfProfile(pc) {
  const corr = (x, y) => {
    const mx = x.reduce((a, b) => a + b) / 12, my = y.reduce((a, b) => a + b) / 12;
    let n = 0, dx = 0, dy = 0;
    for (let i = 0; i < 12; i++) { n += (x[i] - mx) * (y[i] - my); dx += (x[i] - mx) ** 2; dy += (y[i] - my) ** 2; }
    return dx && dy ? n / Math.sqrt(dx * dy) : 0;
  };
  const scores = [];
  for (let r = 0; r < 12; r++) {
    scores.push({ key: NOTES[r], r: corr(pc, shiftProfile(KK_MAJOR, r)) });
    scores.push({ key: NOTES[r] + "m", r: corr(pc, shiftProfile(KK_MINOR, r)) });
  }
  scores.sort((a, b) => b.r - a.r);
  return { key: scores[0].key, r: scores[0].r, scores };
}

/** Stretch needed to bring tempo a to tempo b, in percent (positive = faster). */
export const stretchPct = (from, to) => 100 * (to / from - 1);

/** The cheapest way to play `from` at `to`'s tempo: as is, double or half time. */
export function tempoMatch(from, to) {
  const opts = [{ factor: 1, label: "" }, { factor: 2, label: "double time" }, { factor: 0.5, label: "half time" }]
    .map((o) => ({ ...o, pct: stretchPct(from * o.factor, to) }));
  opts.sort((a, b) => Math.abs(a.pct) - Math.abs(b.pct));
  return opts[0];
}
