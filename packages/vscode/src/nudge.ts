/**
 * Nudging the number under the cursor by a step suited to what it controls (spec section 10):
 * a decibel for gain, a semitone for pitch, half a BPM for tempo, a bar for bar(n). Pure.
 */
import { enclosingCall, numberAt } from "./text.ts";

export interface Rule {
  /** What the number is, for the status message. */
  readonly what: string;
  readonly step: number;
  readonly big: number;
  /** Multiply instead of add (frequencies). */
  readonly factor?: boolean;
  readonly min?: number;
  readonly max?: number;
  readonly integer?: boolean;
  /** Skip this value (bar 0 and beat 0 do not exist). */
  readonly skip?: number;
}

const decimalsOf = (s: string): number => {
  const m = /\.(\d+)/.exec(s);
  return m ? m[1].length : 0;
};

/** The rule for a number that is argument `arg` of a call named `name` (undefined: not in a call). */
export function ruleFor(name: string | undefined, arg: number, literal: string): Rule {
  const fine = 10 ** -Math.max(decimalsOf(literal), 0);
  if (arg === 0) {
    switch (name) {
      case "gain":
      case "low":
      case "mid":
      case "high":
      case "db":
        return { what: "dB", step: 1, big: 6 };
      case "depth":
        return { what: "dB of ducking", step: 1, big: 6, max: 0 };
      case "pitch":
        return { what: "semitones", step: 1, big: 12, integer: !literal.includes(".") };
      case "tempo":
        return { what: "BPM", step: 0.5, big: 5, min: 1 };
      case "bar":
        return { what: "bar", step: 1, big: 8, integer: true, skip: 0 };
      case "beat":
        return { what: "beat", step: 1, big: 4, integer: true, skip: 0 };
      case "bars":
        return { what: "bars", step: 1, big: 8, min: 0 };
      case "beats":
        return { what: "beats", step: 1, big: 4, min: 0 };
      case "seconds":
        return { what: "seconds", step: 0.1, big: 1, min: 0 };
      case "repeat":
        return { what: "repetitions", step: 1, big: 4, min: 1, integer: true };
      case "cutoff":
        return { what: "Hz", step: 2 ** (1 / 6), big: 2, factor: true, min: 10, max: 22000 };
      case "q":
        return { what: "Q", step: 0.1, big: 0.5, min: 0.1 };
      case "mix":
      case "feedback":
        return { what: "", step: 0.05, big: 0.25, min: 0, max: 1 };
      case "decay":
        return { what: "seconds of decay", step: 0.25, big: 1, min: 0.1 };
    }
  }
  return { what: "", step: fine, big: fine * 10 };
}

/** The number at `offset` nudged by `steps` (negative: down). Undefined when there is no number there. */
export function nudge(text: string, offset: number, steps: number, big = false): { start: number; end: number; text: string; value: number; rule: Rule; from: number } | undefined {
  const n = numberAt(text, offset);
  if (!n) return undefined;
  const call = enclosingCall(text, n.start);
  const rule = ruleFor(call?.name, call?.arg ?? -1, n.text);
  const step = big ? rule.big : rule.step;
  let v: number;
  if (rule.factor) v = n.value * step ** steps;
  else {
    v = n.value + step * steps;
    if (rule.skip !== undefined && Math.abs(v - rule.skip) < 1e-9) v += step * Math.sign(steps);
  }
  if (rule.min !== undefined) v = Math.max(rule.min, v);
  if (rule.max !== undefined) v = Math.min(rule.max, v);
  let decimals = Math.max(decimalsOf(n.text), rule.factor ? 0 : decimalsOf(String(step)));
  if (rule.integer) decimals = 0;
  if (rule.factor) v = Math.round(v); // whole hertz
  let s = v.toFixed(decimals);
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  if (s === "-0") s = "0";
  return { start: n.start, end: n.end, text: s, value: Number(s), rule, from: n.value };
}
