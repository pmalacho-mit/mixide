/**
 * Errors from the language. Every one names the offending call's file, line and column.
 */
import type { Loc } from "./api.ts";
import { captureStack, formatLoc } from "./trace.ts";

/**
 * Machine-readable kinds. "needs-analysis" means a song or a redetect() piece has no cached
 * analysis yet: the engine runs the analysis and then runs the file again.
 */
export type ErrorCode =
  | "invalid-call"
  | "invalid-length"
  | "invalid-point"
  | "unresolvable-marker"
  | "ambiguous-marker"
  | "bar-out-of-range"
  | "invalid-effect"
  | "duplicate-preview"
  | "needs-analysis"
  | "internal";

export class MixError extends Error {
  /** The call that went wrong. */
  readonly loc: Loc | undefined;
  readonly code: ErrorCode;
  readonly nodeId: number | undefined;
  /** The message without the position prefix. */
  readonly bare: string;
  /** Extra data, e.g. what analysis is needed. */
  readonly detail: unknown;
  constructor(message: string, opts: { loc?: Loc; code?: ErrorCode; nodeId?: number; detail?: unknown } = {}) {
    super(opts.loc ? `${formatLoc(opts.loc)}: ${message}` : message);
    this.name = "MixError";
    this.loc = opts.loc;
    this.code = opts.code ?? "invalid-call";
    this.nodeId = opts.nodeId;
    this.bare = message;
    this.detail = opts.detail;
  }
}

/** Throw, naming the user's call that is running now. */
export function fail(message: string, code: ErrorCode = "invalid-call", detail?: unknown): never {
  throw new MixError(message, { loc: captureStack()[0], code, detail });
}

/** Throw, naming a given call (for problems found after the call that caused them). */
export function failAt(loc: Loc | undefined, message: string, code: ErrorCode = "invalid-call", nodeId?: number): never {
  throw new MixError(message, { loc, code, nodeId });
}

export const isMixError = (e: unknown): e is MixError => e instanceof MixError;
