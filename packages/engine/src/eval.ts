/**
 * Running a mix file (spec section 6): import it with the module hook in place, then describe
 * what it made as a RunResult (packages/core/src/resolved.ts).
 *
 * A run happens once per process: modules are cached by URL, so running a file again means a new
 * process. The CLI (`node packages/engine/src/cli.ts eval <file>`) is that process; runInChild()
 * starts one with a time limit.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { format } from "node:util";
import type { Loc } from "../../core/src/api.ts";
import {
  collectRun,
  configureTrace,
  createTrack,
  diagnosticOf,
  isMixError,
  isPlayable,
  relFile,
  resetSession,
  resolve,
  session,
  setRedetectProvider,
  stackFromText,
  syntheticAnalysis,
} from "../../core/src/index.ts";
import type { Diagnostic, ExportJSON, RunResult } from "../../core/src/resolved.ts";
import { installHooks } from "./hook/index.ts";
import { lint } from "./lint.ts";
import { redetectFromCache } from "./hook/songs.ts";
import { ENGINE_SRC, rootDir } from "./paths.ts";

export interface EvalOptions {
  /**
   * Stand in synthetic tracks for `declare const x: Track<{…}>` (the examples' invented songs):
   * a steady grid at the declared BPM, bar 1 at the very start, cue points placed by name
   * (core/src/synthetic.ts). Their song paths are "synthetic:<name>".
   */
  readonly synthetic?: boolean;
  /** Node ids to resolve to timelines as well (any node, played or not): RunResult.resolved. */
  readonly resolve?: readonly number[];
}

/** The mix file's absolute path: as given, else relative to the working directory, else to the root. */
export function findFile(file: string): string {
  if (isAbsolute(file)) return file;
  const here = resolvePath(process.cwd(), file);
  if (existsSync(here)) return here;
  return resolvePath(rootDir(), file);
}

function errorDiagnostic(e: unknown, fileText: string | undefined): Diagnostic {
  if (isMixError(e)) return diagnosticOf(e);
  const err = e instanceof Error ? e : new Error(String(e));
  const frames = stackFromText(err.stack);
  const loc: Loc | undefined = frames[0];
  let message = `${err.name}: ${err.message}`;
  let code = err.name === "SyntaxError" ? "syntax-error" : "runtime-error";
  const undeclared = /^(\w+) is not defined$/.exec(err.message);
  if (err.name === "ReferenceError" && undeclared && fileText && new RegExp(`declare\\s+const\\s+${undeclared[1]}\\b`).test(fileText)) {
    message += ` (it is written with \`declare const\`, so it has no value when the file runs: import the song file instead, or run with --synthetic to stand in a synthetic track)`;
    code = "declared-only";
  }
  if (loc) message = `${loc.file}:${loc.line}:${loc.col}: ${message}`;
  return { severity: "error", message, ...(loc ? { loc } : {}), code };
}

/** Names of the variables nodes were assigned to, from the source of every user file in their stacks. */
async function variableNames(fileTexts: Map<string, string>): Promise<Map<number, string>> {
  const { callNames } = await import("./source.ts");
  const root = rootDir();
  const byFile = new Map<string, Map<string, (string | null)[]>>();
  const namesIn = (file: string) => {
    let m = byFile.get(file);
    if (!m) {
      let text = fileTexts.get(file);
      if (text === undefined) {
        const abs = isAbsolute(file) ? file : resolvePath(root, file);
        try {
          text = readFileSync(abs, "utf8");
        } catch {
          text = "";
        }
      }
      m = text ? callNames(text, file) : new Map();
      byFile.set(file, m);
    }
    return m;
  };
  // Group nodes by call instance: the frame of the call a variable is assigned from, plus every
  // frame outside it. The last node made in each group is the value the variable holds.
  const groups = new Map<string, { names: (string | null)[]; depth: number; ids: number[] }>();
  for (const rec of session.nodes) {
    const st = rec.node.stack;
    for (let k = 0; k < st.length; k++) {
      const f = st[k];
      const names = namesIn(f.file).get(`${f.line}:${f.col}`);
      if (!names) continue;
      const key = st.slice(k).map((x) => `${x.file}:${x.line}:${x.col}`).join("|");
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { names, depth: st.length - k, ids: [] }));
      g.ids.push(rec.node.id);
    }
  }
  // A node can end two groups (a helper's own variable, and the caller's): the outermost wins.
  const best = new Map<number, { name: string; depth: number }>();
  for (const g of groups.values()) {
    const last = g.ids.slice(-g.names.length);
    const names = g.names.slice(-last.length);
    last.forEach((id, i) => {
      const name = names[i];
      if (!name) return;
      const cur = best.get(id);
      if (!cur || g.depth < cur.depth) best.set(id, { name, depth: g.depth });
    });
  }
  return new Map([...best].map(([id, v]) => [id, v.name]));
}

export async function evalFile(file: string, opts: EvalOptions = {}): Promise<RunResult> {
  const marks: [string, number][] = [["start", performance.now()]];
  const mark = (what: string) => marks.push([what, performance.now()]);
  const abs = findFile(file);
  const root = rootDir();
  configureTrace({ root, library: [ENGINE_SRC] });
  setRedetectProvider(redetectFromCache);
  (globalThis as Record<symbol, unknown>)[Symbol.for("mixide.synthetic")] = (name: string, meta: Record<string, unknown>) =>
    createTrack(
      `synthetic:${name}`,
      syntheticAnalysis({
        bpm: Number(meta.bpm ?? 120),
        seconds: Number(meta.seconds ?? 300),
        key: typeof meta.key === "string" ? meta.key : undefined,
        camelot: typeof meta.camelot === "string" ? meta.camelot : undefined,
        bars: typeof meta.bars === "number" ? meta.bars : undefined,
        markers: Array.isArray(meta.markers) ? (meta.markers as string[]) : typeof meta.markers === "string" ? [meta.markers] : [],
      }),
    );
  await installHooks({ synthetic: opts.synthetic });
  resetSession();
  mark("hooks");

  const rel = relFile(abs);
  const fileText = existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
  const diagnostics: Diagnostic[] = [];
  let error: Diagnostic | undefined;
  let ns: Record<string, unknown> | undefined;

  // A mix file's console output must not mix with the JSON on stdout.
  const saved = { log: console.log, info: console.info, debug: console.debug };
  const toErr = (...a: unknown[]) => void process.stderr.write(format(...a) + "\n");
  console.log = console.info = console.debug = toErr;
  try {
    if (!fileText) throw Object.assign(new Error(`no such mix file: ${abs}`), { name: "FileNotFound" });
    ns = (await import(pathToFileURL(abs).href)) as Record<string, unknown>;
  } catch (e) {
    error = errorDiagnostic(e, fileText);
  } finally {
    Object.assign(console, saved);
  }

  mark("run");
  const exports: ExportJSON[] = [];
  const texts = new Map<string, string>(fileText ? [[rel, fileText]] : []);
  if (ns && fileText) {
    const { exportDecls } = await import("./source.ts");
    const decls = exportDecls(fileText, rel);
    const order = [...decls.filter((d) => d.name === "default"), ...decls.filter((d) => d.name !== "default")];
    for (const name of Object.keys(ns)) if (!order.some((d) => d.name === name)) order.push({ name, loc: { file: rel, line: 1, col: 1 } });
    const seen = new Set<string>();
    for (const d of order) {
      if (seen.has(d.name)) continue;
      seen.add(d.name);
      const value = ns[d.name];
      if (!isPlayable(value)) continue;
      try {
        exports.push({ name: d.name, nodeId: value.node.id, loc: d.loc, timeline: resolve(value) });
      } catch (e) {
        diagnostics.push(diagnosticOf(e, { loc: d.loc, nodeId: value.node.id }));
      }
    }
  }
  mark("exports");
  let names = new Map<number, string>();
  try {
    names = await variableNames(texts);
  } catch (e) {
    diagnostics.push({ severity: "warning", message: `could not read variable names: ${e instanceof Error ? e.message : String(e)}`, code: "internal" });
  }
  mark("names");
  const parts = collectRun(names);
  mark("nodes");
  // Timelines for nodes asked for by id (playing a ruler or an intermediate step).
  const resolved: Record<number, ReturnType<typeof resolve>> = {};
  for (const id of opts.resolve ?? []) {
    const rec = session.nodes.find((r) => r.node.id === id);
    if (!rec) {
      diagnostics.push({ severity: "error", message: `--resolve ${id}: this run made no node ${id} (it made ${session.nodes.length})`, code: "no-such-node" });
      continue;
    }
    if (!isPlayable(rec.value)) {
      diagnostics.push({ severity: "error", message: `--resolve ${id}: node ${id} (${rec.node.kind}) is not playable`, loc: rec.node.loc, nodeId: id, code: "not-playable" });
      continue;
    }
    try {
      resolved[id] = resolve(rec.value);
    } catch (e) {
      diagnostics.push(diagnosticOf(e, { loc: rec.node.loc, nodeId: id }));
    }
  }
  // The engine's own warnings (stretch, off-bar slices, layers out of tempo or phase).
  if (!error) {
    try {
      diagnostics.push(...lint({ nodes: parts.nodes, exports, previews: parts.previews, songs: parts.songs }));
    } catch (e) {
      diagnostics.push({ severity: "warning", message: `the engine's checks failed: ${e instanceof Error ? e.message : String(e)}`, code: "internal" });
    }
  }
  mark("lint");
  if (process.env.MIXIDE_TIMING) {
    const steps = marks.slice(1).map(([w, t], i) => `${w} ${(t - marks[i][1]).toFixed(1)} ms`);
    process.stderr.write(`eval timing (since process start ${performance.now().toFixed(0)} ms): ${steps.join(", ")}\n`);
  }
  if (opts.synthetic && parts.nodes.some((n) => n.kind === "file" && String(n.path).startsWith("synthetic:")))
    diagnostics.push({ severity: "info", message: "songs declared with `declare const` were stood in by synthetic tracks (--synthetic)", code: "synthetic" });
  const ok = !error && !parts.diagnostics.some((d) => d.severity === "error") && !diagnostics.some((d) => d.severity === "error");
  return {
    version: 1,
    file: rel,
    ranAt: new Date().toISOString(),
    ok,
    ...(error ? { error } : {}),
    diagnostics: [...(error ? [error] : []), ...parts.diagnostics, ...diagnostics],
    nodes: parts.nodes,
    exports,
    previews: parts.previews,
    songs: parts.songs,
    ...(opts.resolve?.length ? { resolved } : {}),
  };
}

/** Run a file in a child process with a time limit (spec section 6). */
export function runInChild(file: string, opts: EvalOptions & { timeoutMs?: number } = {}): Promise<RunResult> {
  const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
  const args = [cli, "eval", ...(opts.synthetic ? ["--synthetic"] : []), file];
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs ?? 20000);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      try {
        done(JSON.parse(out) as RunResult);
      } catch {
        const message = signal === "SIGKILL" ? `the mix file took longer than ${(opts.timeoutMs ?? 20000) / 1000} s to run` : err.trim().slice(-2000) || `eval exited with ${code} and printed no result`;
        const error: Diagnostic = { severity: "error", message, code: signal === "SIGKILL" ? "timeout" : "eval-failed" };
        done({ version: 1, file, ranAt: new Date().toISOString(), ok: false, error, diagnostics: [error], nodes: [], exports: [], previews: [], songs: {} });
      }
    });
  });
}
