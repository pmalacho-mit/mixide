/**
 * Reading mix files with the TypeScript parser (no type checking): where exports are declared,
 * which variable each call's result is assigned to, and the `declare const x: Track<{…}>` lines of
 * the examples. Loaded only when needed: the parser takes about 0.2 s to load.
 */
import ts from "typescript";
import type { Loc } from "../../core/src/api.ts";

function parse(text: string, file: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function locAt(sf: ts.SourceFile, pos: number, file: string): Loc {
  const lc = sf.getLineAndCharacterOfPosition(pos);
  return { file, line: lc.line + 1, col: lc.character + 1 };
}

const hasModifier = (n: ts.Node, kind: ts.SyntaxKind) => !!(ts.canHaveModifiers(n) && ts.getModifiers(n)?.some((m) => m.kind === kind));

export interface ExportDecl {
  readonly name: string;
  readonly loc: Loc;
}

/** Exported names in declaration order, each with where it is declared. */
export function exportDecls(text: string, file: string): ExportDecl[] {
  const sf = parse(text, file);
  const out: ExportDecl[] = [];
  for (const st of sf.statements) {
    if (ts.isExportAssignment(st) && !st.isExportEquals) out.push({ name: "default", loc: locAt(sf, st.getStart(sf), file) });
    else if (ts.isVariableStatement(st) && hasModifier(st, ts.SyntaxKind.ExportKeyword)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) out.push({ name: d.name.text, loc: locAt(sf, d.name.getStart(sf), file) });
        else for (const el of bindingNames(d.name)) out.push({ name: el.name, loc: locAt(sf, el.pos, file) });
      }
    } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && hasModifier(st, ts.SyntaxKind.ExportKeyword)) {
      const name = hasModifier(st, ts.SyntaxKind.DefaultKeyword) ? "default" : st.name?.text;
      if (name) out.push({ name, loc: locAt(sf, st.getStart(sf), file) });
    } else if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause) && !st.isTypeOnly) {
      for (const el of st.exportClause.elements) if (!el.isTypeOnly) out.push({ name: el.name.text, loc: locAt(sf, el.getStart(sf), file) });
    }
  }
  return out;
}

function bindingNames(b: ts.BindingName): { name: string; pos: number }[] {
  if (ts.isIdentifier(b)) return [{ name: b.text, pos: b.getStart() }];
  const out: { name: string; pos: number }[] = [];
  for (const el of b.elements) if (!ts.isOmittedExpression(el)) out.push(...bindingNames(el.name));
  return out;
}

function unwrap(e: ts.Expression): ts.Expression {
  for (;;) {
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e) || ts.isAwaitExpression(e)) e = e.expression;
    else return e;
  }
}

/**
 * Where V8 reports a call in a stack frame: the method's name for `a.b(…)`, else the start of
 * the callee (`f(…)`).
 */
function callPos(call: ts.CallExpression, sf: ts.SourceFile): number {
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.getStart(sf);
  return callee.getStart(sf);
}

/** Calls whose result is an array or the like, not the last value made inside them: `xs.map(f)`. */
const COLLECTION_METHODS = new Set(["map", "flatMap", "filter", "reduce", "reduceRight", "forEach", "find", "findLast", "some", "every", "sort", "toSorted", "toReversed", "concat", "flat", "reverse", "splice", "push", "unshift", "entries", "keys", "values", "join", "from", "of", "all", "allSettled"]);
function returnsCollection(call: ts.CallExpression): boolean {
  const callee = call.expression;
  return ts.isPropertyAccessExpression(callee) && COLLECTION_METHODS.has(callee.name.text);
}

/**
 * Variable declarations whose value is a call: "line:col" of the call (as a stack frame shows
 * it) -> the names bound. An array pattern binds several names, in order (`const [a, b] = x.split(m)`).
 */
export function callNames(text: string, file: string): Map<string, (string | null)[]> {
  const sf = parse(text, file);
  const out = new Map<string, (string | null)[]>();
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && n.initializer) {
      const init = unwrap(n.initializer);
      if (ts.isCallExpression(init) && !returnsCollection(init)) {
        const loc = locAt(sf, callPos(init, sf), file);
        let names: (string | null)[] | undefined;
        if (ts.isIdentifier(n.name)) names = [n.name.text];
        else if (ts.isArrayBindingPattern(n.name)) names = n.name.elements.map((el) => (ts.isBindingElement(el) && ts.isIdentifier(el.name) ? el.name.text : null));
        if (names) out.set(`${loc.line}:${loc.col}`, names);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

export interface DeclaredTrack {
  readonly name: string;
  readonly meta: Record<string, unknown>;
}

/** Literal values of a type: 124, "Em", "drop" | "outro" (as an array), never (as []). */
function literalOf(t: ts.TypeNode): unknown {
  if (ts.isLiteralTypeNode(t)) {
    const l = t.literal;
    if (ts.isNumericLiteral(l)) return Number(l.text);
    if (ts.isStringLiteral(l)) return l.text;
    if (ts.isPrefixUnaryExpression(l) && l.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(l.operand)) return -Number(l.operand.text);
    return undefined;
  }
  if (t.kind === ts.SyntaxKind.NeverKeyword) return [];
  if (ts.isUnionTypeNode(t)) return t.types.map(literalOf).filter((x) => typeof x === "string");
  return undefined;
}

/**
 * Replace each `declare const x: Track<{ bpm: …; … }>` with a call that makes a synthetic track
 * with that metadata, keeping every other position in the file where it was (same lines, and the
 * replacement fits on the declaration's own lines).
 */
export function substituteDeclaredTracks(text: string, file: string, factory: string): { text: string; tracks: DeclaredTrack[] } {
  if (!text.includes("declare")) return { text, tracks: [] };
  const sf = parse(text, file);
  const edits: { start: number; end: number; repl: string }[] = [];
  const tracks: DeclaredTrack[] = [];
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st) || !hasModifier(st, ts.SyntaxKind.DeclareKeyword)) continue;
    const parts: string[] = [];
    for (const d of st.declarationList.declarations) {
      const t = d.type;
      if (!ts.isIdentifier(d.name) || !t || !ts.isTypeReferenceNode(t) || t.typeName.getText(sf) !== "Track") continue;
      const arg = t.typeArguments?.[0];
      const meta: Record<string, unknown> = {};
      if (arg && ts.isTypeLiteralNode(arg)) {
        for (const m of arg.members) {
          if (ts.isPropertySignature(m) && m.type && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))) {
            const v = literalOf(m.type);
            if (v !== undefined) meta[m.name.text] = v;
          }
        }
      }
      tracks.push({ name: d.name.text, meta });
      parts.push(`const ${d.name.text} = ${factory}(${JSON.stringify(d.name.text)}, ${JSON.stringify(meta)});`);
    }
    if (!parts.length) continue;
    const start = st.getStart(sf);
    const original = text.slice(start, st.end);
    const newlines = original.split("\n").length - 1;
    edits.push({ start, end: st.end, repl: parts.join(" ") + "\n".repeat(newlines) });
  }
  let out = text;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.repl + out.slice(e.end);
  return { text: out, tracks };
}
