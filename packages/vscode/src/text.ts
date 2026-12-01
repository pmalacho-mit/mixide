/**
 * Reading a mix file's text, without the TypeScript compiler: where a call's parentheses and
 * arguments are, which call and argument an offset is in, the number or song path under the
 * cursor. Strings, template literals and comments are skipped. Pure: no editor here.
 *
 * Lines and columns are 1-based, as in a Loc (packages/core/src/api.ts); offsets are 0-based.
 */

export class Lines {
  private readonly starts: number[] = [0];
  readonly text: string;
  constructor(text: string) {
    this.text = text;
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) this.starts.push(i + 1);
  }
  get count(): number {
    return this.starts.length;
  }
  /** Offset of (line, col), clamped to the text. */
  offset(line: number, col: number): number {
    const l = Math.min(Math.max(line, 1), this.starts.length);
    const start = this.starts[l - 1];
    const end = l < this.starts.length ? this.starts[l] - 1 : this.text.length;
    return Math.min(start + Math.max(col, 1) - 1, end);
  }
  pos(offset: number): { line: number; col: number } {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - this.starts[lo] + 1 };
  }
  lineText(line: number): string {
    const l = Math.min(Math.max(line, 1), this.starts.length);
    const end = l < this.starts.length ? this.starts[l] - 1 : this.text.length;
    return this.text.slice(this.starts[l - 1], end);
  }
  lineEnd(line: number): number {
    const l = Math.min(Math.max(line, 1), this.starts.length);
    return l < this.starts.length ? this.starts[l] - 1 : this.text.length;
  }
}

const isIdent = (c: string) => /[A-Za-z0-9_$]/.test(c);

/**
 * If a string, template literal or comment starts at i, the offset just after it; else i.
 * Template literals with ${…} are skipped whole (their expressions included).
 */
export function skipTrivia(text: string, i: number): number {
  const c = text[i];
  if (c === "/" && text[i + 1] === "/") {
    const e = text.indexOf("\n", i);
    return e < 0 ? text.length : e;
  }
  if (c === "/" && text[i + 1] === "*") {
    const e = text.indexOf("*/", i + 2);
    return e < 0 ? text.length : e + 2;
  }
  if (c === '"' || c === "'") {
    let j = i + 1;
    while (j < text.length && text[j] !== c && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
    return Math.min(j + 1, text.length);
  }
  if (c === "`") {
    let j = i + 1;
    let depth = 0;
    while (j < text.length) {
      const d = text[j];
      if (d === "\\") j += 2;
      else if (depth === 0 && d === "`") return j + 1;
      else if (d === "$" && text[j + 1] === "{") (depth++, (j += 2));
      else if (depth > 0 && d === "}") (depth--, j++);
      else if (depth > 0 && (d === '"' || d === "'" || d === "`" || (d === "/" && (text[j + 1] === "/" || text[j + 1] === "*")))) j = skipTrivia(text, j);
      else j++;
    }
    return text.length;
  }
  return i;
}

/** The ( and its matching ) of the call whose name starts at `at` (a Loc's offset). */
export function callParens(text: string, at: number): { open: number; close: number } | undefined {
  let i = at;
  while (i < text.length && isIdent(text[i])) i++;
  while (i < text.length && /\s/.test(text[i])) i++;
  // generic arguments: name<T>(…)
  if (text[i] === "<") {
    let d = 0;
    for (; i < text.length; i++) {
      if (text[i] === "<") d++;
      else if (text[i] === ">" && --d === 0) {
        i++;
        break;
      }
    }
    while (i < text.length && /\s/.test(text[i])) i++;
  }
  if (text[i] !== "(") return undefined;
  const open = i;
  let depth = 0;
  while (i < text.length) {
    const j = skipTrivia(text, i);
    if (j !== i) {
      i = j;
      continue;
    }
    const c = text[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) return c === ")" ? { open, close: i } : undefined;
    }
    i++;
  }
  return undefined;
}

/** The top-level arguments between a call's parentheses, trimmed: [start, end) offsets. */
export function callArgs(text: string, open: number, close: number): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let depth = 0;
  // first and last offsets of real content (not whitespace, not comments) in the current argument
  let first = -1;
  let last = -1;
  const take = (s: number, e: number) => {
    if (first < 0) first = s;
    last = e;
  };
  let i = open + 1;
  while (i < close) {
    const c = text[i];
    const j = skipTrivia(text, i);
    if (j !== i) {
      if (c === '"' || c === "'" || c === "`") take(i, j); // a string is content; a comment is not
      i = j;
      continue;
    }
    if (c === "," && depth === 0) {
      if (first >= 0) out.push({ start: first, end: last });
      first = last = -1;
    } else if (!/\s/.test(c)) {
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth--;
      take(i, i + 1);
    }
    i++;
  }
  if (first >= 0) out.push({ start: first, end: last });
  return out;
}

/**
 * The innermost call an offset is inside the parentheses of: its name, the offset of the name, and
 * which argument (0-based) the offset is in. Scans from the start of the text.
 */
export function enclosingCall(text: string, offset: number): { name: string; nameAt: number; open: number; arg: number } | undefined {
  const stack: { open: number; kind: string; arg: number }[] = [];
  let i = 0;
  while (i < offset && i < text.length) {
    const j = skipTrivia(text, i);
    if (j !== i) {
      if (j > offset) return undefined; // the offset is inside a string or comment
      i = j;
      continue;
    }
    const c = text[i];
    if (c === "(" || c === "[" || c === "{") stack.push({ open: i, kind: c, arg: 0 });
    else if (c === ")" || c === "]" || c === "}") stack.pop();
    else if (c === "," && stack.length) stack[stack.length - 1].arg++;
    i++;
  }
  for (let k = stack.length - 1; k >= 0; k--) {
    const s = stack[k];
    if (s.kind !== "(") return undefined;
    let e = s.open;
    while (e > 0 && /\s/.test(text[e - 1])) e--;
    let b = e;
    while (b > 0 && isIdent(text[b - 1])) b--;
    if (b === e) return undefined; // a parenthesised expression, not a call
    return { name: text.slice(b, e), nameAt: b, open: s.open, arg: s.arg };
  }
  return undefined;
}

/** The numeric literal at an offset (or touching it), with a leading minus sign when it has one. */
export function numberAt(text: string, offset: number): { start: number; end: number; value: number; text: string } | undefined {
  const re = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
  let ls = offset;
  while (ls > 0 && text[ls - 1] !== "\n") ls--;
  let le = offset;
  while (le < text.length && text[le] !== "\n") le++;
  const line = text.slice(ls, le);
  for (let m = re.exec(line); m; m = re.exec(line)) {
    let start = ls + m.index;
    const end = start + m[0].length;
    if (offset < start || offset > end) continue;
    // part of an identifier (x2, bar1) is not a number
    if (start > 0 && isIdent(text[start - 1]) && text[start] !== "-") continue;
    if (end < text.length && /[A-Za-z_$]/.test(text[end])) continue;
    // a minus is a sign only where a value starts: after ( , [ = : or an operator, not after a value
    let lit = m[0];
    if (lit.startsWith("-")) {
      let k = start - 1;
      while (k >= 0 && text[k] === " ") k--;
      if (k >= 0 && /[A-Za-z0-9_$)\]]/.test(text[k])) {
        start++;
        lit = lit.slice(1);
      }
    }
    const value = Number(lit);
    if (!Number.isFinite(value)) continue;
    return { start, end, value, text: lit };
  }
  return undefined;
}

/** A song path in an import at an offset: `import x from "../songs/a.mp3"`. */
export function importPathAt(text: string, offset: number): { start: number; end: number; path: string; name?: string } | undefined {
  const lines = new Lines(text);
  const { line } = lines.pos(offset);
  const lt = lines.lineText(line);
  const m = /^\s*import\s+(?:(\w+)\s+from\s+)?(["'])([^"']+)\2/.exec(lt);
  if (!m) return undefined;
  const lineStart = lines.offset(line, 1);
  const start = lineStart + lt.indexOf(m[2] + m[3]);
  const end = start + m[3].length + 2;
  if (offset < start || offset > end) return undefined;
  return { start, end, path: m[3], ...(m[1] ? { name: m[1] } : {}) };
}

/** Every song import in a file: the variable, the path as written, and where the string is. */
export function songImports(text: string): { name?: string; path: string; line: number; start: number; end: number }[] {
  const out: { name?: string; path: string; line: number; start: number; end: number }[] = [];
  const re = /^[ \t]*import\s+(?:(\w+)\s+from\s+)?(["'])([^"']+\.(?:mp3|m4a|mp4|aac|wav|flac|aif|aiff|ogg|opus|alac))\2/gim;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const start = m.index + m[0].length - m[3].length - 2;
    const line = text.slice(0, m.index).split("\n").length;
    out.push({ ...(m[1] ? { name: m[1] } : {}), path: m[3], line, start, end: start + m[3].length + 2 });
  }
  return out;
}

/** A path as written in an import, relative to the repository root ("../songs/a.mp3" from "mixes/x.ts" -> "songs/a.mp3"). */
export function resolveImport(fromFile: string, spec: string): string {
  const parts = fromFile.split("/").slice(0, -1);
  for (const seg of spec.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== "." && seg !== "") parts.push(seg);
  }
  return parts.join("/");
}

/** m:ss.s */
export function fmtTime(t: number, decimals = 1): string {
  const neg = t < 0;
  const s = Math.abs(t);
  let m = Math.floor(s / 60);
  let r = Number((s - m * 60).toFixed(decimals));
  if (r >= 60) {
    m += 1;
    r -= 60;
  }
  const rs = r.toFixed(decimals);
  return `${neg ? "-" : ""}${m}:${r < 10 ? "0" : ""}${rs}`;
}
