/**
 * Beats to seconds (spec section 4, "Tempo to time").
 *
 * Beats are the coordinate. With no tempo keyframes a source keeps its recorded timing (its grid,
 * drift and all). With any, its timing is the integral of 60 / tempo over beats: before the first
 * keyframe the tempo is the recorded tempo at the source's start (the line's neutral value), and a
 * non-"jump" first keyframe ramps from there. Tempo ramps are always even per beat.
 */
import type { Line } from "./lines.ts";
import { lineStart, lineValue } from "./lines.ts";
import type { PL } from "./pl.ts";

export interface TimeMap {
  /** Seconds from the source's start at beat coordinate u. */
  at(u: number): number;
  inv(t: number): number;
  /** Tempo (BPM) at u, from the right. */
  bpm(u: number): number;
}

export function recordedMap(rec: PL): TimeMap {
  return {
    at: (u) => rec.at(u),
    inv: (t) => rec.inv(t),
    bpm: (u) => 60 / rec.slope(u, "right"),
  };
}

const perBeat = (x0: number, x1: number, x: number) => (x - x0) / (x1 - x0);

type Piece = { xa: number; xb: number; va: number; vb: number; shape: "const" | "linear" | "exp" | "smooth"; cumA: number; cumB: number };

const SIMPSON = 48;

function smoothBpm(p: Piece, x: number): number {
  const f = (x - p.xa) / (p.xb - p.xa);
  const g = f <= 0 ? 0 : f >= 1 ? 1 : f;
  return p.va + (p.vb - p.va) * g * g * (3 - 2 * g);
}

/** ∫ from p.xa to x of 60 / bpm. */
function partial(p: Piece, x: number): number {
  const d = x - p.xa;
  switch (p.shape) {
    case "const":
      return (d * 60) / p.va;
    case "linear": {
      const m = (p.vb - p.va) / (p.xb - p.xa);
      if (Math.abs(m) < 1e-12) return (d * 60) / p.va;
      return (60 / m) * Math.log((p.va + m * d) / p.va);
    }
    case "exp": {
      const k = Math.log(p.vb / p.va) / (p.xb - p.xa);
      if (Math.abs(k) < 1e-12) return (d * 60) / p.va;
      return (60 / (p.va * k)) * (1 - Math.exp(-k * d));
    }
    case "smooth": {
      if (d <= 0) return 0;
      const h = d / SIMPSON;
      let s = 60 / smoothBpm(p, p.xa) + 60 / smoothBpm(p, x);
      for (let i = 1; i < SIMPSON; i++) s += (i % 2 ? 4 : 2) * (60 / smoothBpm(p, p.xa + i * h));
      return (s * h) / 3;
    }
  }
}

/** x in the piece where the partial integral is y. */
function partialInv(p: Piece, y: number): number {
  switch (p.shape) {
    case "const":
      return p.xa + (y * p.va) / 60;
    case "linear": {
      const m = (p.vb - p.va) / (p.xb - p.xa);
      if (Math.abs(m) < 1e-12) return p.xa + (y * p.va) / 60;
      return p.xa + (p.va * (Math.exp((y * m) / 60) - 1)) / m;
    }
    case "exp": {
      const k = Math.log(p.vb / p.va) / (p.xb - p.xa);
      if (Math.abs(k) < 1e-12) return p.xa + (y * p.va) / 60;
      return p.xa - Math.log(1 - (y * p.va * k) / 60) / k;
    }
    case "smooth": {
      let lo = p.xa;
      let hi = p.xb;
      for (let n = 0; n < 60; n++) {
        const mid = (lo + hi) / 2;
        if (partial(p, mid) < y) lo = mid;
        else hi = mid;
      }
      return (lo + hi) / 2;
    }
  }
}

/** The time map of a tempo line, measured from uStart. The line must have keyframes. */
export function tempoMap(line: Line, uStart: number): TimeMap {
  const x0 = lineStart(line);
  const pieces: Piece[] = [];
  let px = x0;
  let pv = line.neutral;
  let cum = 0;
  for (const k of line.keys) {
    if (k.x > px + 1e-12) {
      const shape = k.shape === "jump" ? "const" : k.shape === "exp" ? "exp" : k.shape === "smooth" ? "smooth" : "linear";
      const piece: Piece = { xa: px, xb: k.x, va: pv, vb: shape === "const" ? pv : k.value, shape, cumA: cum, cumB: 0 };
      piece.cumB = cum + partial(piece, k.x);
      cum = piece.cumB;
      pieces.push(piece);
      px = k.x;
    }
    pv = k.value;
  }
  const lastX = px;
  const lastV = pv;
  const lastCum = cum;

  // F(x): ∫ from x0 to x of 60 / bpm.
  const F = (x: number): number => {
    if (x <= x0) return ((x - x0) * 60) / line.neutral;
    if (x >= lastX) return lastCum + ((x - lastX) * 60) / lastV;
    let lo = 0;
    let hi = pieces.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pieces[mid].xb < x) lo = mid + 1;
      else hi = mid;
    }
    const p = pieces[lo];
    return p.cumA + partial(p, x);
  };
  const Finv = (y: number): number => {
    if (y <= 0) return x0 + (y * line.neutral) / 60;
    if (y >= lastCum) return lastX + ((y - lastCum) * lastV) / 60;
    let lo = 0;
    let hi = pieces.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pieces[mid].cumB < y) lo = mid + 1;
      else hi = mid;
    }
    const p = pieces[lo];
    return partialInv(p, y - p.cumA);
  };
  const base = F(uStart);
  return {
    at: (u) => F(u) - base,
    inv: (t) => Finv(t + base),
    bpm: (u) => lineValue(line, u, perBeat),
  };
}
