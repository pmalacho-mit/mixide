/**
 * Where calls come from (spec section 5). Every node records the whole chain of user-code calls
 * that led to it, innermost first; every error names the user's call.
 *
 * "User code" is every frame except the library's own: this directory (packages/core/src), any
 * prefix the engine registers (its hook and runner), Node internals, node_modules, and the
 * generated modules that stand for song files. No source maps are needed: Node runs .ts files
 * with type stripping, which keeps every position exact.
 *
 * No I/O here: paths are worked out from URLs as strings.
 */
import type { Loc } from "./api.ts";

export const UNKNOWN_LOC: Loc = Object.freeze({ file: "<unknown>", line: 0, col: 0 });

/** Audio files: the module hook turns their imports into generated modules, which are not user code. */
export const AUDIO_EXTENSIONS = ["mp3", "m4a", "mp4", "aac", "wav", "wave", "flac", "ogg", "oga", "opus", "aif", "aiff", "aifc", "alac", "caf", "wma", "webm", "mka", "m4b"];
const AUDIO = new RegExp(`\\.(${AUDIO_EXTENSIONS.join("|")})$`, "i");
export const isAudioPath = (p: string): boolean => AUDIO.test(p);

/** A file:// URL or a path, as a plain absolute path. */
export function toPath(fileOrUrl: string): string {
  if (fileOrUrl.startsWith("file://")) {
    try {
      return decodeURIComponent(fileOrUrl.slice("file://".length));
    } catch {
      return fileOrUrl.slice("file://".length);
    }
  }
  return fileOrUrl;
}

const CORE_DIR = toPath(new URL("./", import.meta.url).href);
let rootDir = toPath(new URL("../../../", import.meta.url).href).replace(/\/+$/, "");
const library: string[] = [CORE_DIR];

/**
 * root: the directory locations are reported relative to (default: the repository).
 * library: more directories whose frames are not user code (the engine adds its own).
 */
export function configureTrace(opts: { root?: string; library?: readonly string[] }): void {
  if (opts.root) rootDir = toPath(opts.root).replace(/\/+$/, "");
  for (const l of opts.library ?? []) {
    const p = toPath(l);
    const dir = p.endsWith("/") ? p : p + "/";
    if (!library.includes(dir)) library.push(dir);
  }
}

export const traceRoot = (): string => rootDir;

/** A path relative to the root when it is inside it, else absolute. */
export function relFile(fileOrUrl: string): string {
  const p = toPath(fileOrUrl);
  return p.startsWith(rootDir + "/") ? p.slice(rootDir.length + 1) : p;
}

export function isLibraryFile(fileOrUrl: string | null | undefined): boolean {
  if (!fileOrUrl) return true;
  if (fileOrUrl.startsWith("node:") || fileOrUrl.startsWith("internal/") || fileOrUrl === "<anonymous>") return true;
  const p = toPath(fileOrUrl);
  if (!p.startsWith("/")) return true;
  if (p.includes("/node_modules/")) return true;
  if (isAudioPath(p)) return true;
  return library.some((dir) => p.startsWith(dir));
}

function siteLoc(cs: NodeJS.CallSite): Loc | undefined {
  const file = cs.getFileName();
  if (isLibraryFile(file)) return undefined;
  const line = cs.getLineNumber();
  const col = cs.getColumnNumber();
  if (!file || line == null || col == null) return undefined;
  const fn = cs.getFunctionName() ?? undefined;
  const loc: Loc = fn && fn !== "<anonymous>" ? { file: relFile(file), line, col, fn } : { file: relFile(file), line, col };
  return Object.freeze(loc);
}

/** The user-code frames of the current call, innermost first. */
export function captureStack(): Loc[] {
  const prevPrepare = Error.prepareStackTrace;
  const prevLimit = Error.stackTraceLimit;
  let sites: NodeJS.CallSite[] = [];
  try {
    Error.stackTraceLimit = 200;
    Error.prepareStackTrace = (_e, cs) => cs;
    const holder: { stack?: unknown } = {};
    Error.captureStackTrace(holder, captureStack);
    sites = (holder.stack as NodeJS.CallSite[] | undefined) ?? [];
  } finally {
    Error.prepareStackTrace = prevPrepare;
    Error.stackTraceLimit = prevLimit;
  }
  const out: Loc[] = [];
  for (const cs of sites) {
    const loc = siteLoc(cs);
    if (loc) out.push(loc);
  }
  return out;
}

/**
 * The user-code frames in an error's printed stack, innermost first. For errors that did not come
 * from the language (a TypeError in the mix file, a syntax error).
 */
export function stackFromText(stack: string | undefined): Loc[] {
  if (!stack) return [];
  const out: Loc[] = [];
  const lines = stack.split("\n");
  // A SyntaxError from the loader starts with "file:///…/x.ts:12" on its own line.
  const head = /^(file:\/\/\/?[^\s]+?):(\d+)$/.exec(lines[0]?.trim() ?? "");
  if (head && !isLibraryFile(head[1])) out.push({ file: relFile(head[1]), line: Number(head[2]), col: 1 });
  for (const l of lines) {
    const m = /^\s*at (?:(.*?) \()?((?:file:\/\/)?\/[^()]*?):(\d+):(\d+)\)?\s*$/.exec(l);
    if (!m) continue;
    const file = m[2].startsWith("/") ? "file://" + m[2] : m[2];
    if (isLibraryFile(file)) continue;
    const fn = m[1]?.replace(/^async /, "");
    const loc: Loc = fn && fn !== "<anonymous>" ? { file: relFile(file), line: Number(m[3]), col: Number(m[4]), fn } : { file: relFile(file), line: Number(m[3]), col: Number(m[4]) };
    out.push(loc);
  }
  return out;
}

export const formatLoc = (loc: Loc | undefined): string => (loc ? `${loc.file}:${loc.line}:${loc.col}` : "<unknown>");
