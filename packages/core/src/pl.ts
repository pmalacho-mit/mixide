/**
 * Piecewise-linear, strictly increasing maps. Used for a source's recorded timing (beat -> seconds)
 * and for where its audio comes from (beat -> seconds into the song). Beyond either end a map
 * continues along its end segment.
 */
const TINY = 1e-12;

export class PL {
  readonly xs: readonly number[];
  readonly ys: readonly number[];

  /** Knots must be strictly increasing in x; near-duplicates are dropped. At least two remain. */
  constructor(xs: readonly number[], ys: readonly number[]) {
    const X: number[] = [];
    const Y: number[] = [];
    for (let i = 0; i < xs.length; i++) {
      if (X.length && xs[i] - X[X.length - 1] <= TINY) continue;
      X.push(xs[i]);
      Y.push(ys[i]);
    }
    if (X.length < 2) throw new Error(`internal: a time map needs two distinct knots, got ${xs.length}`);
    this.xs = X;
    this.ys = Y;
  }

  static line(x0: number, y0: number, x1: number, y1: number): PL {
    return new PL([x0, x1], [y0, y1]);
  }

  /** Index i of the segment [xs[i], xs[i+1]] used for x (clamped to the end segments). */
  private seg(arr: readonly number[], v: number, side: "left" | "right" = "right"): number {
    const n = arr.length;
    if (v <= arr[0]) return 0;
    if (v >= arr[n - 1]) return n - 2;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (side === "right" ? arr[mid] <= v : arr[mid] < v) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  at(x: number): number {
    const i = this.seg(this.xs, x);
    const x0 = this.xs[i];
    const x1 = this.xs[i + 1];
    return this.ys[i] + ((this.ys[i + 1] - this.ys[i]) * (x - x0)) / (x1 - x0);
  }

  inv(y: number): number {
    const i = this.seg(this.ys, y);
    const y0 = this.ys[i];
    const y1 = this.ys[i + 1];
    return this.xs[i] + ((this.xs[i + 1] - this.xs[i]) * (y - y0)) / (y1 - y0);
  }

  /** Slope of the segment just left or right of x. */
  slope(x: number, side: "left" | "right"): number {
    const i = this.seg(this.xs, x, side);
    return (this.ys[i + 1] - this.ys[i]) / (this.xs[i + 1] - this.xs[i]);
  }

  get x0(): number {
    return this.xs[0];
  }
  get x1(): number {
    return this.xs[this.xs.length - 1];
  }

  /** The knots strictly inside (a, b). */
  knotsIn(a: number, b: number): number[] {
    const out: number[] = [];
    for (const x of this.xs) if (x > a + TINY && x < b - TINY) out.push(x);
    return out;
  }

  /** Map x through an increasing function. */
  mapX(f: (x: number) => number): PL {
    return new PL(this.xs.map(f), this.ys);
  }

  shift(dx: number, dy: number): PL {
    return new PL(
      this.xs.map((x) => x + dx),
      this.ys.map((y) => y + dy),
    );
  }

  /** The same map restricted to [a, b], with knots at both ends. */
  window(a: number, b: number): PL {
    const xs = [a, ...this.knotsIn(a, b), b];
    return new PL(
      xs,
      xs.map((x) => this.at(x)),
    );
  }

  /** Add a knot after the last one. */
  append(x: number, y: number): PL {
    return new PL([...this.xs, x], [...this.ys, y]);
  }
}

/** Sorted, de-duplicated numbers. */
export function uniqSorted(values: Iterable<number>, eps = 1e-9): number[] {
  const a = [...values].filter((v) => Number.isFinite(v)).sort((p, q) => p - q);
  const out: number[] = [];
  for (const v of a) if (!out.length || v - out[out.length - 1] > eps) out.push(v);
  return out;
}

/** Elements of a sorted array within [lo, hi) (with a small tolerance at lo). */
export function within(sorted: readonly number[], lo: number, hi: number, eps = 1e-9): number[] {
  const out: number[] = [];
  for (const v of sorted) if (v >= lo - eps && v < hi - eps) out.push(v);
  return out;
}
