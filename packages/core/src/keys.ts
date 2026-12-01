/** Musical keys: parsing, shifting, Camelot codes, keyShift(). */
import type { Camelot, Key } from "./api.ts";

const NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;
const FLATS: Record<string, string> = { Db: "C#", Eb: "D#", Gb: "F#", Ab: "G#", Bb: "A#", Cb: "B", Fb: "E", "E#": "F", "B#": "C" };

export interface ParsedKey {
  readonly tonic: number;
  readonly minor: boolean;
}

/** "A#m", "Bbm", "C", "F# minor", "Am" -> tonic and mode. */
export function parseKey(k: unknown): ParsedKey | undefined {
  if (typeof k !== "string") return undefined;
  const m = /^\s*([A-Ga-g])([#b♯♭]?)\s*(m|min|minor|maj|major)?\s*$/.exec(k);
  if (!m) return undefined;
  let note = m[1].toUpperCase() + (m[2] === "♯" ? "#" : m[2] === "♭" ? "b" : m[2]);
  note = FLATS[note] ?? note;
  const tonic = (NOTES as readonly string[]).indexOf(note);
  if (tonic < 0) return undefined;
  const minor = m[3] === "m" || m[3] === "min" || m[3] === "minor";
  return { tonic, minor };
}

export const formatKey = (p: ParsedKey): Key => `${NOTES[((p.tonic % 12) + 12) % 12]}${p.minor ? "m" : ""}` as Key;

/** The key after shifting by a whole number of semitones. */
export function shiftKey(k: Key | undefined, semitones: number): Key | undefined {
  const p = parseKey(k);
  if (!p || !Number.isInteger(semitones)) return undefined;
  return formatKey({ tonic: p.tonic + semitones, minor: p.minor });
}

// Camelot numbers by tonic: minor keys are "A", major keys "B".
const CAMELOT_MINOR = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10]; // Cm=5A, C#m=12A, Dm=7A, ...
const CAMELOT_MAJOR = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1]; // C=8B, C#=3B, D=10B, ...

export function camelotOf(k: Key | string | undefined): Camelot | undefined {
  const p = parseKey(k);
  if (!p) return undefined;
  return `${(p.minor ? CAMELOT_MINOR : CAMELOT_MAJOR)[p.tonic]}${p.minor ? "A" : "B"}` as Camelot;
}

/**
 * Semitones to shift a key `from` so it sits in `to`'s key, by the shortest route (-5 to +6).
 * Between a minor and a major key, the target is `to`'s relative key in `from`'s mode
 * (Am and C share Camelot 8: no shift).
 */
export function semitonesBetween(from: Key, to: Key): number | undefined {
  const a = parseKey(from);
  const b = parseKey(to);
  if (!a || !b) return undefined;
  let target = b.tonic;
  if (a.minor && !b.minor) target = b.tonic + 9;
  if (!a.minor && b.minor) target = b.tonic + 3;
  const d = (((target - a.tonic) % 12) + 12) % 12;
  return d > 6 ? d - 12 : d;
}
