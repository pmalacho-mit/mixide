/**
 * MixIDE in the editor (spec section 10). Thin: the engine runs mix files on every save and
 * renders; this turns its answers into editor UI and plays sound in a panel (player.ts).
 *
 *   play buttons      CodeLens and the Testing API's gutter buttons on exports, previews, named sources
 *   inlay hints       hints.ts: song times on markers, mix times, lengths, stretch, keys
 *   hovers            a song's analysis on its import path; what a call made and where it plays
 *   diagnostics       run errors at their position and the engine's warnings (packages/engine/src/lint.ts)
 *   cursor follows    the visualizer selects what was made at the cursor
 *   reveal            the visualizer moves the editor to a call
 *   playhead in code  the calls that are sounding, while playing
 *   nudge             the number under the cursor, by a step suited to it, then hear it again
 */
import { copyFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import * as vscode from "vscode";
import { Engine } from "./engine.ts";
import { hintsFor, locate } from "./hints.ts";
import { nudge } from "./nudge.ts";
import { Player, timelineOffset } from "./player.ts";
import { callName, type Playable, RunIndex, type RunMessage, songName } from "./runs.ts";
import { type PlayRequest, sameTarget, type Target, targetLabel } from "./targets.ts";
import { callArgs, callParens, fmtTime, importPathAt, Lines, resolveImport } from "./text.ts";
import type { Diagnostic, MarkerJSON, NodeJSON, RunResult } from "./types.ts";

// ── where the repository is, and which files are mix files ──────────────────

function findRoot(): string | undefined {
  for (const f of vscode.workspace.workspaceFolders ?? []) {
    const p = f.uri.fsPath;
    if (existsSync(join(p, "packages/core/src/api.ts")) && existsSync(join(p, "packages/engine/src/cli.ts"))) return p;
  }
  return undefined;
}

// ── edits since the last save: carrying a run's line numbers to the current text ──

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly delta: number;
}

class Shifts {
  private readonly edits = new Map<string, Edit[]>();
  change(e: vscode.TextDocumentChangeEvent) {
    const key = e.document.uri.toString();
    const list = this.edits.get(key) ?? [];
    for (const c of e.contentChanges) {
      const added = (c.text.match(/\n/g) ?? []).length;
      const removed = c.range.end.line - c.range.start.line;
      if (added !== removed) list.push({ start: c.range.start.line + 1, end: c.range.end.line + 1, delta: added - removed });
    }
    this.edits.set(key, list);
  }
  reset(uri: vscode.Uri) {
    this.edits.delete(uri.toString());
  }
  /** A line of the saved file, in the current text (undefined: it was edited away). */
  toCurrent(uri: vscode.Uri, line: number): number | undefined {
    let l: number | undefined = line;
    for (const e of this.edits.get(uri.toString()) ?? []) {
      if (l === undefined) break;
      if (l > e.end) l += e.delta;
      else if (l > e.start) l = undefined;
    }
    return l;
  }
  /** A line of the current text, in the saved file (approximately, for the visualizer). */
  toSaved(uri: vscode.Uri, line: number): number {
    let l = line;
    for (const e of [...(this.edits.get(uri.toString()) ?? [])].reverse()) {
      if (l > e.end + e.delta) l -= e.delta;
      else if (l > e.start) l = e.start;
    }
    return l;
  }
}

interface FileRun {
  readonly msg: RunMessage;
  /** The run shown: this one when it ran, else the last good one. */
  readonly shown?: RunResult;
  readonly index?: RunIndex;
}

const SEVERITY: Record<Diagnostic["severity"], vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  info: vscode.DiagnosticSeverity.Information,
};

export function activate(context: vscode.ExtensionContext) {
  const log = vscode.window.createOutputChannel("MixIDE", { log: true });
  context.subscriptions.push(log);
  const root = findRoot();
  if (!root) {
    log.info("no MixIDE repository in this workspace (no packages/core/src/api.ts and packages/engine/src/cli.ts): staying idle");
    return;
  }
  const session = new Session(root, context, log);
  context.subscriptions.push(session);
  session.start();
  return session;
}

export function deactivate() {}

export class Session implements vscode.Disposable {
  readonly engine: Engine;
  readonly player: Player;
  readonly runs = new Map<string, FileRun>();
  private readonly shifts = new Shifts();
  private readonly diagnostics = vscode.languages.createDiagnosticCollection("mixide");
  private readonly lensChanged = new vscode.EventEmitter<void>();
  private readonly hintsChanged = new vscode.EventEmitter<void>();
  private readonly tests = vscode.tests.createTestController("mixide", "MixIDE");
  private readonly engineItem = vscode.window.createStatusBarItem("mixide.engine", vscode.StatusBarAlignment.Left, 50);
  private readonly playItem = vscode.window.createStatusBarItem("mixide.play", vscode.StatusBarAlignment.Left, 49);
  private readonly sounding = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: "rgba(80, 160, 255, 0.07)",
    borderWidth: "0 0 0 2px",
    borderStyle: "solid",
    borderColor: "rgba(80, 160, 255, 0.55)",
    overviewRulerColor: "rgba(80, 160, 255, 0.6)",
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
  private readonly now = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: "rgba(255, 190, 70, 0.16)",
    after: { contentText: "  ◀ now", color: "rgba(255, 190, 70, 0.9)" },
  });
  private readonly flash = vscode.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: "rgba(255, 220, 90, 0.22)" });
  private readonly subs: vscode.Disposable[] = [];
  private songs: any[] | undefined;
  private warnedNeedsAnalysis = new Set<string>();
  private selectTimer?: ReturnType<typeof setTimeout>;
  private saveTimer?: ReturnType<typeof setTimeout>;
  /** In visualizer mode: the target the page plays, for the playhead in code. */
  private pagePlaying?: { target: Target; t: number; playing: boolean };
  readonly root: string;
  private readonly context: vscode.ExtensionContext;
  readonly log: vscode.LogOutputChannel;

  constructor(root: string, context: vscode.ExtensionContext, log: vscode.LogOutputChannel) {
    this.root = root;
    this.context = context;
    this.log = log;
    this.engine = new Engine(root, log);
    this.player = new Player(context.extensionUri, this.engine, log);
  }

  private cfg<T>(key: string, fallback: T): T {
    return vscode.workspace.getConfiguration("mixide").get<T>(key, fallback);
  }

  // ── files ─────────────────────────────────────────────────────────────────

  rel(uri: vscode.Uri): string | undefined {
    if (uri.scheme !== "file") return undefined;
    const r = relative(this.root, uri.fsPath);
    return r.startsWith("..") || r.startsWith(sep) ? undefined : r.split(sep).join("/");
  }

  uriOf(file: string): vscode.Uri {
    return vscode.Uri.file(join(this.root, file));
  }

  isMixFile(doc: vscode.TextDocument): boolean {
    if (doc.languageId !== "typescript") return false;
    const r = this.rel(doc.uri);
    if (!r || r.endsWith(".d.ts") || r.startsWith("packages/")) return false;
    if (/^(mixes|examples)\/.+\.ts$/.test(r) && basename(r) !== "helpers.ts") return true;
    const t = doc.getText();
    return /from\s+["'][^"']*packages\/core\/src\/api\.ts["']/.test(t) && /^export\s+(default|const)\b/m.test(t);
  }

  /** The run for a file, and the line map for its open document. */
  runOf(file: string): FileRun | undefined {
    return this.runs.get(file);
  }

  // ── start ─────────────────────────────────────────────────────────────────

  start() {
    const S = this.subs;
    S.push(
      this.diagnostics,
      this.lensChanged,
      this.hintsChanged,
      this.tests,
      this.engineItem,
      this.playItem,
      this.sounding,
      this.now,
      this.flash,
      this.engine,
      this.player,
      vscode.window.registerWebviewViewProvider(Player.viewId, this.player, { webviewOptions: { retainContextWhenHidden: true } }),
    );
    this.engineItem.name = "MixIDE engine";
    this.playItem.name = "MixIDE player";
    this.engineItem.show();
    this.renderEngineItem();

    S.push(
      this.engine.onState.event(() => {
        this.renderEngineItem();
        this.writeState();
      }),
      this.engine.onMessage.event((m) => this.onEngineMessage(m)),
      this.player.onPlayhead.event((p) => {
        this.renderPlayItem();
        this.drawPlayhead(p.target, p.t, p.playing);
      }),
      vscode.workspace.onDidOpenTextDocument(() => this.updateWatch()),
      vscode.workspace.onDidCloseTextDocument(() => this.updateWatch()),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (!e.contentChanges.length) return;
        this.shifts.change(e);
        if (this.rel(e.document.uri)) this.hintsChanged.fire();
      }),
      vscode.workspace.onDidSaveTextDocument((doc) => {
        this.shifts.reset(doc.uri);
        const r = this.rel(doc.uri);
        // mixes/ and examples/ are watched by the engine; anything else is run on request
        if (r && this.isMixFile(doc) && !/^(mixes|examples)\//.test(r)) this.engine.send({ type: "run", file: r });
      }),
      vscode.window.onDidChangeActiveTextEditor(() => this.updateContext()),
      vscode.window.onDidChangeTextEditorSelection((e) => this.onSelection(e)),
      vscode.window.onDidChangeVisibleTextEditors(() => this.redrawPlayhead()),
      vscode.window.onDidChangeWindowState((s) => {
        if (s.focused) this.engine.send({ type: "focus" });
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("mixide")) {
          this.lensChanged.fire();
          this.hintsChanged.fire();
        }
      }),
    );

    this.registerProviders();
    this.registerCommands();
    this.updateContext();
    this.engine
      .start()
      .then(() => this.updateWatch())
      .catch((e) => {
        this.log.error(`engine: ${e.message ?? e}`);
        vscode.window.showErrorMessage(`MixIDE: ${e.message ?? e}`, "Show Log", "Retry").then((a) => {
          if (a === "Show Log") this.log.show();
          if (a === "Retry") this.engine.start().then(() => this.updateWatch(), (err) => this.log.error(String(err)));
        });
      });
  }

  private updateWatch() {
    const files = vscode.workspace.textDocuments.filter((d) => this.isMixFile(d)).map((d) => this.rel(d.uri)!);
    this.engine.watch([...new Set(files)].sort());
    this.updateContext();
  }

  private updateContext() {
    const ed = vscode.window.activeTextEditor;
    vscode.commands.executeCommand("setContext", "mixide.mixFile", !!ed && this.isMixFile(ed.document));
    this.renderEngineItem();
  }

  // ── messages from the engine ──────────────────────────────────────────────

  private onEngineMessage(m: any) {
    switch (m.type) {
      case "run":
        this.acceptRun(m.file, { ...m.result, file: m.file });
        break;
      case "reveal":
        this.reveal(m.file, m.line, m.col);
        break;
      case "playhead":
        // the visualizer tab is playing (visualizer mode)
        if (this.pagePlaying && m.file === (this.pagePlaying.target as { file?: string }).file) {
          this.pagePlaying = { ...this.pagePlaying, t: m.t, playing: !!m.playing };
          this.drawPlayhead(this.pagePlaying.target, m.t, !!m.playing);
        }
        break;
      case "songs-changed":
        this.songs = undefined;
        break;
    }
  }

  private acceptRun(file: string, msg: RunMessage) {
    const shown = msg.ok ? (msg as unknown as RunResult) : msg.lastGood;
    let index: RunIndex | undefined;
    try {
      index = shown ? new RunIndex(shown) : undefined;
    } catch (e) {
      this.log.error(`could not index the run of ${file}: ${e}`);
    }
    this.runs.set(file, { msg, shown, index });
    this.log.info(`run ${file}: ${msg.ok ? "ok" : `failed: ${msg.error?.message ?? "?"}`}${msg.ms !== undefined ? ` (${msg.ms} ms)` : ""}${!msg.ok && shown ? " (showing the last good run)" : ""}`);
    this.renderDiagnostics();
    this.lensChanged.fire();
    this.hintsChanged.fire();
    this.renderTests(file);
    this.renderEngineItem();
    this.writeState();
    if (!msg.ok && (msg.error?.code === "needs-analysis" || msg.diagnostics.some((d) => d.code === "needs-analysis")) && !this.warnedNeedsAnalysis.has(file)) {
      this.warnedNeedsAnalysis.add(file);
      vscode.window.showWarningMessage(`MixIDE: ${file} uses a song that has not been analysed yet.`, "Analyse songs").then((a) => {
        if (a) vscode.commands.executeCommand("mixide.rescanSongs");
      });
    }
    // follow saves: render again what is playing from this file and carry on
    const p = this.player.playing;
    if (msg.ok && index && p && this.cfg("followSaves", true) && p.target.kind !== "song" && p.target.file === file) {
      let target = p.target;
      if (target.kind === "node") {
        // ids restart each run: find the node again by its variable
        const label = target.label;
        const again = label ? index.run.nodes.find((n) => n.name === label) : undefined;
        if (!again) return;
        target = { ...target, nodeId: again.id };
      }
      if (target.kind !== "node" && !index.playable(target.kind, target.name)) return;
      // A run that changed nothing that plays (a reconnect, a save of something else): carry on.
      const key = this.timelineKey(index, target);
      if (key !== undefined && key === this.playedKey) return;
      this.playedKey = key;
      const label = `${targetLabel(target)} (after a save)`;
      this.player
        .replay(target, index)
        .then((r) => {
          if (r) this.e2e.plays.push({ label, from: r.from, ok: true, ms: r.ms });
          this.writeState();
        })
        .catch((e) => {
          this.player.status(`Could not render: ${e.message ?? e}`, true);
          this.e2e.plays.push({ label, from: -1, ok: false, error: String(e.message ?? e) });
          this.writeState();
        });
    }
  }

  // ── diagnostics ───────────────────────────────────────────────────────────

  private renderDiagnostics() {
    const byFile = new Map<string, vscode.Diagnostic[]>();
    const seen = new Set<string>();
    for (const [file, r] of this.runs) {
      const ds = [...r.msg.diagnostics];
      if (r.msg.error && !ds.some((d) => d.message === r.msg.error!.message)) ds.unshift(r.msg.error);
      for (const d of ds) {
        if (d.code === "synthetic") continue; // the examples' stand-in songs: expected, not news
        const where = d.loc && !d.loc.file.startsWith("<") ? d.loc : undefined;
        const f = where?.file ?? file;
        const key = `${f}|${where?.line}|${where?.col}|${d.message}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const range = this.rangeOf(f, where?.line ?? 1, where?.col ?? 1, !where);
        const diag = new vscode.Diagnostic(range, where ? d.message : `${file}: ${d.message}`, SEVERITY[d.severity] ?? vscode.DiagnosticSeverity.Error);
        diag.source = "MixIDE";
        if (d.code) diag.code = d.code;
        const list = byFile.get(f) ?? [];
        list.push(diag);
        byFile.set(f, list);
      }
    }
    this.diagnostics.clear();
    for (const [f, list] of byFile) this.diagnostics.set(this.uriOf(f), list);
  }

  /** The range of a call at (line, col) of the saved file: its name through its ")" when the text is at hand. */
  private rangeOf(file: string, line: number, col: number, wholeLine = false): vscode.Range {
    const uri = this.uriOf(file);
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    const l = (this.shifts.toCurrent(uri, line) ?? line) - 1;
    if (!doc || wholeLine) return new vscode.Range(Math.max(0, l), 0, Math.max(0, l), wholeLine ? 1000 : col);
    const text = doc.getText();
    const lines = new Lines(text);
    const at = lines.offset(l + 1, col);
    const p = callParens(text, at);
    const end = p && lines.pos(p.close).line === l + 1 ? p.close + 1 : at + (/^[\w$]+/.exec(text.slice(at))?.[0].length ?? 1);
    return new vscode.Range(doc.positionAt(at), doc.positionAt(end));
  }

  // ── lenses, tests, hints, hovers ──────────────────────────────────────────

  private registerProviders() {
    const ts = [{ language: "typescript", scheme: "file" }];
    this.subs.push(
      vscode.languages.registerCodeLensProvider(ts, { onDidChangeCodeLenses: this.lensChanged.event, provideCodeLenses: (doc) => this.lenses(doc) }),
      vscode.languages.registerInlayHintsProvider(ts, { onDidChangeInlayHints: this.hintsChanged.event, provideInlayHints: (doc, range) => this.hints(doc, range) }),
      vscode.languages.registerHoverProvider(ts, { provideHover: (doc, pos) => this.hover(doc, pos) }),
    );
    const profile = this.tests.createRunProfile("Play", vscode.TestRunProfileKind.Run, (req, token) => this.runTests(req, token), true);
    this.subs.push(profile);
  }

  private lenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    const file = this.rel(doc.uri);
    const r = file ? this.runs.get(file) : undefined;
    if (!file || !r?.index) return [];
    const out: vscode.CodeLens[] = [];
    const lineOf = (saved: number) => this.shifts.toCurrent(doc.uri, saved);
    const stale = !r.msg.ok;
    for (const p of r.index.playables) {
      if (p.loc.file !== file) continue;
      const l = lineOf(p.loc.line);
      if (l === undefined || l > doc.lineCount) continue;
      const range = new vscode.Range(l - 1, 0, l - 1, 0);
      const target: Target = { kind: p.kind, file, name: p.name };
      const len = (p.to ?? p.timeline.seconds) - (p.from ?? 0);
      const title = p.kind === "export" ? `▶ Play${p.name === "default" ? "" : ` ${p.name}`} · ${fmtTime(len, 0)}` : `▶ ${p.name} · ${fmtTime(len, 0)}`;
      out.push(new vscode.CodeLens(range, { title: stale ? `${title} (last good run)` : title, command: "mixide.play", arguments: [{ target, from: 0 }], tooltip: `Render and play ${targetLabel(target)} in the MixIDE player` }));
      if (p.kind === "export") {
        out.push(new vscode.CodeLens(range, { title: "Visualizer", command: "mixide.openVisualizer", arguments: [{ file }], tooltip: "Open this file in the Mirror (a browser tab)" }));
        out.push(new vscode.CodeLens(range, { title: "WAV", command: "mixide.renderWav", arguments: [{ target }], tooltip: "Render to a WAV file under renders/ (not committed)" }));
      }
    }
    if (this.cfg("lenses.variables", true)) {
      const text = doc.getText();
      const exported = new Set(r.index.playables.map((p) => p.nodeId));
      const named = new Map<string, NodeJSON>();
      for (const n of r.index.run.nodes) if (n.name && n.loc.file === file && !exported.has(n.id) && n.kind !== "preview") named.set(n.name, n); // the last node a name holds
      for (const [name, n] of named) {
        const m = new RegExp(`^[ \\t]*(?:export\\s+)?(?:const|let|var)\\s+${name}\\b`, "m").exec(text);
        if (!m) continue;
        const pos = doc.positionAt(m.index);
        const played = r.index.played(n.id);
        const bars = n.info.bars !== undefined ? `${n.info.bars} bars · ` : "";
        out.push(
          new vscode.CodeLens(new vscode.Range(pos, pos), {
            title: `▶ ${name} · ${bars}${fmtTime(n.info.seconds, 0)}${played ? "" : " · not in the mix"}`,
            command: "mixide.play",
            arguments: [{ target: { kind: "node", file, nodeId: n.id, label: name }, from: 0 }],
            tooltip: `Render and play ${name} on its own (${n.kind}, made at line ${n.loc.line})`,
          }),
        );
      }
    }
    return out;
  }

  private renderTests(file: string) {
    const r = this.runs.get(file);
    const id = file;
    if (!r?.index) {
      this.tests.items.delete(id);
      return;
    }
    const item = this.tests.items.get(id) ?? this.tests.createTestItem(id, file, this.uriOf(file));
    const children: vscode.TestItem[] = [];
    for (const p of r.index.playables) {
      if (p.loc.file !== file) continue;
      const cid = `${file}#${p.kind}:${p.name}`;
      const c = this.tests.createTestItem(cid, p.kind === "export" ? (p.name === "default" ? "export default" : `export ${p.name}`) : `preview "${p.name}"`, this.uriOf(file));
      const l = (this.shifts.toCurrent(this.uriOf(file), p.loc.line) ?? p.loc.line) - 1;
      c.range = new vscode.Range(l, 0, l, 0);
      c.description = fmtTime((p.to ?? p.timeline.seconds) - (p.from ?? 0), 0);
      children.push(c);
    }
    item.children.replace(children);
    this.tests.items.add(item);
  }

  private async runTests(req: vscode.TestRunRequest, token: vscode.CancellationToken) {
    const run = this.tests.createTestRun(req);
    // one thing plays at a time: the first requested item (a file: its first export)
    let item = req.include?.[0];
    if (item && !item.id.includes("#")) item = [...item.children].map(([, c]) => c)[0];
    if (!item) {
      run.end();
      return;
    }
    const [file, rest] = item.id.split("#");
    const [kind, ...nameParts] = rest.split(":");
    const target: Target = { kind: kind as "export" | "preview", file, name: nameParts.join(":") };
    run.started(item);
    const t0 = Date.now();
    try {
      if (token.isCancellationRequested) {
        run.skipped(item);
        return;
      }
      await this.play({ target, from: 0 });
      run.appendOutput(`Playing ${targetLabel(target)} (${((Date.now() - t0) / 1000).toFixed(1)} s to render)\r\n`, undefined, item);
      run.passed(item, Date.now() - t0);
    } catch (e: any) {
      const msg = new vscode.TestMessage(e.message ?? String(e));
      if (item.uri && item.range) msg.location = new vscode.Location(item.uri, item.range);
      run.failed(item, msg, Date.now() - t0);
    } finally {
      run.end();
    }
  }

  private hints(doc: vscode.TextDocument, range: vscode.Range): vscode.InlayHint[] {
    const file = this.rel(doc.uri);
    if (!file) return [];
    const opts = { markers: this.cfg("hints.markers", true), calls: this.cfg("hints.calls", true), imports: this.cfg("hints.imports", true), preRoll: this.cfg("preRoll", 4) };
    // this file's own run; for a helper file, every run with nodes made in it
    const own = this.runs.get(file);
    const sources = own?.index ? [own.index] : [...this.runs.values()].map((r) => r.index).filter((i): i is RunIndex => !!i && i.run.nodes.some((n) => n.loc.file === file));
    const lines = new Lines(doc.getText());
    const out: vscode.InlayHint[] = [];
    for (const index of sources) {
      for (const h of hintsFor(index, file, lines, (l) => this.shifts.toCurrent(doc.uri, l), opts)) {
        const pos = doc.positionAt(h.offset);
        if (!range.contains(pos)) continue;
        const parts = h.parts.map((p) => {
          const part = new vscode.InlayHintLabelPart(p.text);
          if (p.tooltip) part.tooltip = new vscode.MarkdownString(p.tooltip);
          if (p.play) part.command = { title: "Play from here", command: "mixide.play", arguments: [p.play] };
          return part;
        });
        const hint = new vscode.InlayHint(pos, parts);
        hint.paddingLeft = true;
        out.push(hint);
      }
    }
    return out;
  }

  private async songList(): Promise<any[]> {
    if (!this.songs) this.songs = await this.engine.get<any[]>("/api/songs");
    return this.songs;
  }

  private async hover(doc: vscode.TextDocument, pos: vscode.Position): Promise<vscode.Hover | undefined> {
    const file = this.rel(doc.uri);
    if (!file) return undefined;
    const text = doc.getText();
    const offset = doc.offsetAt(pos);
    const cmd = (name: string, arg: unknown) => `command:${name}?${encodeURIComponent(JSON.stringify([arg]))}`;
    const md = new vscode.MarkdownString(undefined, true);
    md.isTrusted = { enabledCommands: ["mixide.play", "mixide.openVisualizer", "mixide.rescanSongs"] };

    // a song's import path: its analysis
    const imp = importPathAt(text, offset);
    if (imp && /\.(mp3|m4a|mp4|aac|wav|flac|aif|aiff|ogg|opus|alac)$/i.test(imp.path)) {
      const path = resolveImport(file, imp.path);
      let s: any;
      try {
        s = (await this.songList()).find((x) => x.path === path);
      } catch (e: any) {
        md.appendMarkdown(`MixIDE: the engine is not available (${e.message ?? e}).`);
        return new vscode.Hover(md, new vscode.Range(doc.positionAt(imp.start), doc.positionAt(imp.end)));
      }
      if (!s) md.appendMarkdown(`**${basename(path)}** is not in \`songs/\`.`);
      else if (!s.analysed) md.appendMarkdown(`**${s.name}** has not been analysed yet. [Analyse songs](${cmd("mixide.rescanSongs", {})})`);
      else {
        const pct = (x: number) => `${Math.round(x * 100)} %`;
        md.appendMarkdown(`**${s.name}**\n\n`);
        md.appendMarkdown(`${Math.round(s.bpm * 100) / 100} BPM, ${s.steady ? `steady (${pct(s.within25Ms)} of beats within 25 ms of one grid)` : `**not steady** (${pct(s.within25Ms ?? 0)} of beats within 25 ms): the BPM is an average`} · `);
        md.appendMarkdown(`${s.key} (${s.camelot})${s.keyAgree === false ? ", **the key detectors disagree**" : ""} · ${fmtTime(s.seconds, 0)} · ${s.bars} bars of ${s.beatsPerBar}`);
        md.appendMarkdown(s.pickupBeats ? ` · ${s.pickupBeats}-beat pickup before bar 1\n\n` : "\n\n");
        if (s.keyCandidates?.length) md.appendMarkdown(`Key candidates: ${s.keyCandidates.map((c: any) => `${c.key} (${c.detector}${c.confidence !== undefined ? ` ${Math.round(c.confidence * 100) / 100}` : ""})`).join(", ")}\n\n`);
        if (s.tempoCheck) md.appendMarkdown(`Tempo check: Essentia ${s.tempoCheck.essentiaBpm}, librosa ${s.tempoCheck.librosaBpm} BPM (${s.tempoCheck.relation})\n\n`);
        md.appendMarkdown(`${s.loudness?.integrated !== undefined ? `${s.loudness.integrated} LUFS · ` : ""}stems ${s.stems ? "✓" : "–"} · MIDI ${s.midi ? "✓" : "–"}\n\n`);
        md.appendMarkdown(`[▶ Play as recorded](${cmd("mixide.play", { target: { kind: "song", path, hash: s.hash }, from: 0 })}) · [Open in the Crate](${cmd("mixide.openVisualizer", { page: "crate", song: path })})`);
      }
      return new vscode.Hover(md, new vscode.Range(doc.positionAt(imp.start), doc.positionAt(imp.end)));
    }

    // a call: what it made, and where that plays
    const word = doc.getWordRangeAtPosition(pos, /[A-Za-z_$][\w$]*/);
    if (!word) return undefined;
    const name = doc.getText(word);
    const savedLine = this.shifts.toSaved(doc.uri, pos.line + 1);
    const index = this.runs.get(file)?.index ?? [...this.runs.values()].find((r) => r.index?.run.nodes.some((n) => n.loc.file === file))?.index;
    if (!index) return undefined;
    const lines = new Lines(text);
    const made = index.run.nodes.filter((n) => n.loc.file === file && n.loc.line === savedLine && callName(n) === name && locate(n, lines, (l) => this.shifts.toCurrent(doc.uri, l)) === doc.offsetAt(word.start));
    if (!made.length) return undefined;
    const n = made[0];
    const what = n.kind === "keyframe" ? `${typeof n.control === "string" ? n.control : (n.control as any)?.control} keyframe` : n.kind;
    md.appendMarkdown(`**MixIDE** · ${what}${n.name ? ` → \`${n.name}\`` : ""}${made.length > 1 ? ` · ran ${made.length} times` : ""}\n\n`);
    for (const x of made.slice(0, 8)) {
      const info = x.info;
      const facts = [info.bars !== undefined ? `${info.bars} bars` : undefined, fmtTime(info.seconds, 2), info.bpm ? `${Math.round(info.bpm * 10) / 10} BPM` : undefined, info.key].filter(Boolean).join(" · ");
      const w = index.where(x.id);
      const songs = x.songs.map(songName).join(", ");
      md.appendMarkdown(`- ${songs ? `${songs}: ` : ""}${facts}`);
      if (w) md.appendMarkdown(` · ${x.kind === "keyframe" ? "at" : "starts"} **${fmtTime(w.t)}** in ${w.p.kind === "export" ? (w.p.name === "default" ? "the mix" : w.p.name) : `preview "${w.p.name}"`} [▶ from there](${cmd("mixide.play", { target: { kind: w.p.kind, file, name: w.p.name }, from: Math.max(0, w.t - this.cfg("preRoll", 4)) })})`);
      else md.appendMarkdown(" · not in any export or preview");
      if (x.kind !== "keyframe" && x.kind !== "effects") md.appendMarkdown(` · [▶ on its own](${cmd("mixide.play", { target: { kind: "node", file, nodeId: x.id, label: x.name ?? x.kind }, from: 0 })})`);
      md.appendMarkdown("\n");
    }
    md.appendMarkdown(`\n[Show in the visualizer](${cmd("mixide.openVisualizer", { file, line: savedLine })})`);
    return new vscode.Hover(md, word);
  }

  // ── playing ───────────────────────────────────────────────────────────────

  /** What a target sounds like in a run, as a string to compare runs by (undefined: unknown, e.g. a node). */
  private playedKey?: string;
  private timelineKey(index: RunIndex | undefined, target: Target): string | undefined {
    if (!index || (target.kind !== "export" && target.kind !== "preview")) return undefined;
    const p = index.playable(target.kind, target.name);
    return p ? JSON.stringify([p.timeline, p.from, p.to, index.run.songs]) : undefined;
  }

  async play(req: PlayRequest): Promise<void> {
    const target = req.target;
    const from = req.from ?? 0;
    const index = target.kind !== "song" ? this.runs.get(target.file)?.index : undefined;
    this.playedKey = this.timelineKey(index, target);
    if (this.cfg<string>("playIn", "editor") === "visualizer" && target.kind !== "song") {
      const id = Date.now();
      const msg: Record<string, unknown> = { type: "play", id, file: target.file, from };
      if (target.kind === "node") msg.nodeId = target.nodeId;
      else msg[target.kind] = target.name;
      const answer = new Promise<any>((done) => {
        const sub = this.engine.onMessage.event((m) => {
          if (m.type === "play-result" && m.id === id) {
            sub.dispose();
            done(m);
          }
        });
        setTimeout(() => (sub.dispose(), done({ ok: false, error: "the engine did not answer" })), 5000);
      });
      if (!this.engine.send(msg)) throw new Error("the engine is not connected");
      const a = await answer;
      if (!a.ok) {
        const pick = await vscode.window.showWarningMessage(`MixIDE: ${a.error}`, "Open the Mirror", "Play in the editor instead");
        if (pick === "Open the Mirror") vscode.commands.executeCommand("mixide.openVisualizer", { file: target.file });
        if (pick === "Play in the editor instead") await this.player.play(target, from, { index });
        return;
      }
      this.pagePlaying = { target, t: from, playing: true };
      return;
    }
    try {
      const r = await this.player.play(target, from, { index });
      vscode.commands.executeCommand("setContext", "mixide.playing", true);
      this.e2e.plays.push({ label: targetLabel(target), from, ok: true, ms: r.ms });
      this.writeState();
    } catch (e: any) {
      this.player.status(`${e.message ?? e}`, true);
      this.e2e.plays.push({ label: targetLabel(target), from, ok: false, error: String(e.message ?? e) });
      this.writeState();
      throw e;
    }
  }

  /** The playable and mix time for the cursor: a marker under it, a keyframe or call on its line, else what the line made. */
  playFromCursor(): PlayRequest | undefined {
    const ed = vscode.window.activeTextEditor;
    if (!ed) return undefined;
    const file = this.rel(ed.document.uri);
    const r = file ? this.runs.get(file) : undefined;
    if (!file || !r?.index) return undefined;
    const index = r.index;
    const text = ed.document.getText();
    const lines = new Lines(text);
    const offset = ed.document.offsetAt(ed.selection.active);
    const line = this.shifts.toSaved(ed.document.uri, ed.selection.active.line + 1);
    const preRoll = this.cfg("preRoll", 4);
    const req = (p: Playable, t: number): PlayRequest => ({ target: { kind: p.kind, file, name: p.name }, from: Math.max(0, t - (p.from ?? 0) - preRoll) });
    const here = index.nodesAt(file, line);
    // a marker argument under the cursor
    for (const n of here) {
      const at = locate(n, lines, (l) => this.shifts.toCurrent(ed.document.uri, l));
      const parens = at !== undefined ? callParens(text, at) : undefined;
      if (!parens || offset < parens.open || offset > parens.close) continue;
      const args = callArgs(text, parens.open, parens.close);
      const k = args.findIndex((a) => offset >= a.start && offset <= a.end);
      const field = n.kind === "slice" || n.kind === "preview" ? (["from", "to"] as const)[n.kind === "preview" ? k - 1 : k] : n.kind === "keyframe" && k === 1 ? "at" : n.kind === "startAt" && k === 0 ? "at" : undefined;
      const m = field ? (n[field] as MarkerJSON | undefined) : undefined;
      if (m && typeof m === "object" && "of" in m) {
        const w = index.markerWhere(m);
        if (w) return req(w.p, w.t);
      }
    }
    const ws = [...here, ...index.groundUp(file, line)].map((n) => index.where(n.id)).filter((w): w is NonNullable<typeof w> => !!w);
    if (ws.length) {
      const w = ws.reduce((a, b) => (b.t < a.t ? b : a));
      return req(w.p, w.t);
    }
    // nothing at the cursor: the first export from the start
    const p = index.playables.find((x) => x.kind === "export");
    return p ? { target: { kind: "export", file, name: p.name }, from: 0 } : undefined;
  }

  // ── the playhead in code ──────────────────────────────────────────────────

  private lastPlayhead?: { target: Target; t: number; playing: boolean };

  private redrawPlayhead() {
    if (this.lastPlayhead) this.drawPlayhead(this.lastPlayhead.target, this.lastPlayhead.t, this.lastPlayhead.playing);
  }

  private drawPlayhead(target: Target, t: number, playing: boolean) {
    this.lastPlayhead = { target, t, playing };
    vscode.commands.executeCommand("setContext", "mixide.playing", playing);
    const clear = () => {
      for (const ed of vscode.window.visibleTextEditors) {
        ed.setDecorations(this.sounding, []);
        ed.setDecorations(this.now, []);
      }
    };
    if (!playing || !this.cfg("playheadInCode", true) || target.kind === "song") return clear();
    const r = this.runs.get(target.file);
    const index = r?.index;
    if (!index) return clear();
    let p: Playable | undefined;
    let tt = t;
    if (target.kind === "node") {
      // a node on its own: its clips are its own history; light its lines
      p = undefined;
    } else {
      p = index.playable(target.kind, target.name);
      tt = t + timelineOffset(index, target);
    }
    const soundingIds = new Set<number>();
    const nowIds = new Set<number>();
    if (p) {
      for (const c of index.activeAt(p, tt)) for (const id of c.chain) soundingIds.add(id);
      for (const [id, pts] of index.points) if (pts.some((x) => x.p === p && tt >= x.t - 0.25 && tt <= x.t + 1.5)) nowIds.add(id);
      for (const n of index.run.nodes)
        if (n.kind === "keyframe" && n.control === "tempo") {
          const w = index.where(n.id);
          if (w && w.p === p && tt >= w.t - 0.25 && tt <= w.t + 1.5) nowIds.add(n.id);
        }
    } else if (target.kind === "node") {
      soundingIds.add(target.nodeId);
    }
    for (const ed of vscode.window.visibleTextEditors) {
      const file = this.rel(ed.document.uri);
      if (!file) continue;
      const lineRanges = (ids: Set<number>) => {
        const ls = new Set<number>();
        for (const id of ids) {
          const n = index.node(id);
          if (!n || n.loc.file !== file || n.kind === "file") continue;
          const l = this.shifts.toCurrent(ed.document.uri, n.loc.line);
          if (l !== undefined && l <= ed.document.lineCount) ls.add(l - 1);
        }
        return [...ls].map((l) => new vscode.Range(l, 0, l, 0));
      };
      const sounding = lineRanges(soundingIds);
      const now = lineRanges(nowIds);
      ed.setDecorations(this.sounding, sounding);
      ed.setDecorations(this.now, now);
      this.e2e.sounding[file] = sounding.map((r) => r.start.line + 1);
      this.e2e.now[file] = now.map((r) => r.start.line + 1);
    }
    this.writeState();
  }

  // ── cursor follows; reveal ────────────────────────────────────────────────

  private onSelection(e: vscode.TextEditorSelectionChangeEvent) {
    this.updateContext();
    if (!this.cfg("cursorFollows", true) || e.textEditor !== vscode.window.activeTextEditor) return;
    const file = this.rel(e.textEditor.document.uri);
    if (!file) return;
    const pos = e.selections[0].active;
    clearTimeout(this.selectTimer);
    this.selectTimer = setTimeout(() => {
      this.engine.send({ type: "select", file, line: this.shifts.toSaved(e.textEditor.document.uri, pos.line + 1), col: pos.character + 1 });
    }, 150);
  }

  async reveal(file: string, line: number, col: number) {
    const uri = this.uriOf(file);
    const doc = await vscode.workspace.openTextDocument(uri);
    const l = Math.max(0, Math.min(doc.lineCount - 1, (this.shifts.toCurrent(uri, line) ?? line) - 1));
    const p = new vscode.Position(l, Math.max(0, col - 1));
    const ed = await vscode.window.showTextDocument(doc, { selection: new vscode.Range(p, p), preserveFocus: false });
    ed.revealRange(new vscode.Range(p, p), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    ed.setDecorations(this.flash, [new vscode.Range(l, 0, l, 0)]);
    setTimeout(() => ed.setDecorations(this.flash, []), 1500);
    this.log.info(`revealed ${file}:${line}:${col} (from the visualizer)`);
    this.e2e.reveals.push(`${file}:${line}:${col}`);
    this.writeState();
  }

  // ── status bar ────────────────────────────────────────────────────────────

  private renderEngineItem() {
    const s = this.engine.state;
    const ed = vscode.window.activeTextEditor;
    const file = ed ? this.rel(ed.document.uri) : undefined;
    const r = file ? this.runs.get(file) : undefined;
    if (s !== "connected") {
      this.engineItem.text = s === "starting" ? "$(sync~spin) MixIDE" : "$(debug-disconnect) MixIDE";
      this.engineItem.tooltip = s === "starting" ? "Finding or starting the MixIDE engine…" : "The MixIDE engine is not connected. Click to restart it.";
      this.engineItem.command = s === "starting" ? "mixide.showLog" : "mixide.restartEngine";
      return;
    }
    this.engineItem.command = "mixide.showLog";
    if (!r) {
      this.engineItem.text = "$(pulse) MixIDE";
      this.engineItem.tooltip = `Engine at ${this.engine.info?.url} (pid ${this.engine.info?.pid})`;
      return;
    }
    if (r.msg.ok) {
      const warnings = r.msg.diagnostics.filter((d) => d.severity === "warning").length;
      this.engineItem.text = `$(pass) MixIDE${r.msg.ms !== undefined ? ` ${(r.msg.ms / 1000).toFixed(1)} s` : ""}${warnings ? ` $(warning) ${warnings}` : ""}`;
      this.engineItem.tooltip = `${file} ran in ${r.msg.ms ?? "?"} ms: ${r.msg.nodes?.length ?? 0} nodes, ${r.msg.exports?.length ?? 0} exports, ${r.msg.previews?.length ?? 0} previews${warnings ? `, ${warnings} warnings` : ""}. Re-runs on every save.`;
    } else {
      const loc = r.msg.error?.loc;
      this.engineItem.text = `$(error) MixIDE${loc ? ` ${loc.line}:${loc.col}` : ""}`;
      this.engineItem.tooltip = `${file} failed: ${r.msg.error?.message ?? "?"}${r.shown ? "\nShowing the last good run." : ""}`;
    }
  }

  private renderPlayItem() {
    const p = this.player.playing;
    if (!p) {
      this.playItem.hide();
      return;
    }
    this.playItem.text = `${p.playing ? "$(debug-pause)" : "$(play)"} ${fmtTime(p.t)} / ${fmtTime(p.duration)}`;
    this.playItem.tooltip = `${targetLabel(p.target)}: click to ${p.playing ? "pause" : "play"}`;
    this.playItem.command = "mixide.togglePause";
    this.playItem.show();
  }

  // ── commands ──────────────────────────────────────────────────────────────

  private registerCommands() {
    const reg = (id: string, fn: (...a: any[]) => unknown) =>
      this.subs.push(
        vscode.commands.registerCommand(id, async (...a: any[]) => {
          try {
            return await fn(...a);
          } catch (e: any) {
            this.log.error(`${id}: ${e.stack ?? e}`);
            vscode.window.showErrorMessage(`MixIDE: ${e.message ?? e}`);
          }
        }),
      );

    reg("mixide.play", async (req?: PlayRequest) => {
      if (req?.target) return this.play(req);
      // no arguments (the title bar button): the export at the cursor's line, else the first
      const ed = vscode.window.activeTextEditor;
      const file = ed ? this.rel(ed.document.uri) : undefined;
      const index = file ? this.runs.get(file)?.index : undefined;
      if (!file || !index) throw new Error("open a mix file first (it needs a successful run)");
      const line = this.shifts.toSaved(ed!.document.uri, ed!.selection.active.line + 1);
      const p = index.playables.find((x) => x.loc.file === file && x.loc.line === line) ?? index.playables.find((x) => x.kind === "export");
      if (!p) throw new Error(`${file} exports nothing playable`);
      return this.play({ target: { kind: p.kind, file, name: p.name }, from: 0 });
    });
    reg("mixide.playFromCursor", async () => {
      const req = this.playFromCursor();
      if (!req) throw new Error("nothing to play here: open a mix file with a successful run");
      return this.play(req);
    });
    reg("mixide.stop", () => {
      this.player.stop();
      if (this.pagePlaying) this.engine.send({ type: "stop" });
      this.pagePlaying = undefined;
      vscode.commands.executeCommand("setContext", "mixide.playing", false);
    });
    reg("mixide.togglePause", () => this.player.toggle());
    reg("mixide.renderWav", async (arg?: { target?: Target }) => {
      let target = arg?.target;
      if (!target) {
        const req = this.playFromCursor();
        target = req?.target;
      }
      if (!target || target.kind === "song") throw new Error("open a mix file first");
      const t = target;
      const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `MixIDE: rendering ${targetLabel(t)}…` }, () => {
        let body: object;
        if (t.kind === "node") body = { file: t.file, nodeId: t.nodeId };
        else if (t.kind === "preview") body = { file: t.file, preview: t.name };
        else body = { file: t.file, export: t.name };
        return this.engine.post<{ path: string }>("/api/render", body);
      });
      const dir = join(this.root, "renders");
      mkdirSync(dir, { recursive: true });
      const name = `${basename(t.file, ".ts")}-${t.kind === "node" ? (t.label ?? `node${t.nodeId}`) : t.name}.wav`.replace(/[^\w.-]+/g, "_");
      const out = join(dir, name);
      copyFileSync(r.path, out);
      const a = await vscode.window.showInformationMessage(`MixIDE: rendered to renders/${name} (not committed).`, "Reveal in Explorer");
      if (a) vscode.commands.executeCommand("revealInExplorer", vscode.Uri.file(out));
    });
    reg("mixide.openVisualizer", async (arg?: { file?: string; line?: number; page?: string; song?: string }) => {
      const info = this.engine.info;
      if (!info) throw new Error("the engine is not connected");
      const host = process.env.DESOLATE_DEV_HOSTNAME ?? "localhost";
      const ed = vscode.window.activeTextEditor;
      const file = arg?.file ?? (ed ? this.rel(ed.document.uri) : undefined);
      let url: string;
      if (arg?.page === "crate") url = `http://${host}:${info.port}/crate.html${arg.song ? `?song=${encodeURIComponent(arg.song)}` : ""}`;
      else url = `http://${host}:${info.port}/mirror.html${file ? `?file=${encodeURIComponent(file)}` : ""}`;
      await vscode.env.openExternal(vscode.Uri.parse(url, true));
      if (file && arg?.line) setTimeout(() => this.engine.send({ type: "select", file, line: arg.line, col: 1 }), 1500);
    });
    reg("mixide.rescanSongs", () =>
      vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "MixIDE: analysing new songs in songs/…" }, async () => {
        const r = await this.engine.post<{ ok: boolean; output?: string; error?: string; ms: number }>("/api/analyze", {});
        this.songs = undefined;
        this.log.info(`rescan: ${r.output ?? ""}`);
        if (!r.ok) throw new Error(r.error ?? "the analysis failed");
        vscode.window.showInformationMessage(`MixIDE: songs analysed in ${(r.ms / 1000).toFixed(0)} s. ${(r.output ?? "").trim().split("\n").slice(-1)[0] ?? ""}`);
        for (const f of this.runs.keys()) this.engine.send({ type: "run", file: f });
      }),
    );
    reg("mixide.restartEngine", async () => {
      await this.engine.kill();
      await this.engine.start();
      this.updateWatch();
      vscode.window.showInformationMessage(`MixIDE: engine restarted at ${this.engine.info?.url}.`);
    });
    reg("mixide.showLog", () => this.log.show());
    for (const [id, steps, big] of [
      ["mixide.nudgeUp", 1, false],
      ["mixide.nudgeDown", -1, false],
      ["mixide.nudgeUpBig", 1, true],
      ["mixide.nudgeDownBig", -1, true],
    ] as const)
      reg(id, () => this.nudge(steps, big));
  }

  private async nudge(steps: number, big: boolean) {
    const ed = vscode.window.activeTextEditor;
    if (!ed) return;
    const doc = ed.document;
    const offset = doc.offsetAt(ed.selection.active);
    const r = nudge(doc.getText(), offset, steps, big);
    if (!r) {
      vscode.window.setStatusBarMessage("MixIDE: no number at the cursor", 2000);
      return;
    }
    const range = new vscode.Range(doc.positionAt(r.start), doc.positionAt(r.end));
    const ok = await ed.edit((e) => e.replace(range, r.text), { undoStopBefore: true, undoStopAfter: true });
    if (!ok) return;
    const caret = doc.positionAt(r.start + Math.min(r.text.length, offset - r.start));
    ed.selection = new vscode.Selection(caret, caret);
    vscode.window.setStatusBarMessage(`MixIDE: ${r.from} → ${r.text}${r.rule.what ? ` ${r.rule.what}` : ""}`, 2500);
    this.e2e.nudges.push(`${r.from} -> ${r.text}`);
    this.writeState();
    // save once the nudging pauses: the engine re-runs, and what is playing is rendered again
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => doc.save(), 350);
  }

  // ── state for the end-to-end test (only when MIXIDE_E2E_STATE names a file) ──

  private stateTimer?: ReturnType<typeof setTimeout>;
  readonly e2e: { plays: { label: string; from: number; ok: boolean; error?: string; ms?: number }[]; reveals: string[]; sounding: Record<string, number[]>; now: Record<string, number[]>; nudges: string[] } = { plays: [], reveals: [], sounding: {}, now: {}, nudges: [] };

  writeState() {
    const path = process.env.MIXIDE_E2E_STATE;
    if (!path) return;
    clearTimeout(this.stateTimer);
    this.stateTimer = setTimeout(() => {
      const runs: Record<string, unknown> = {};
      for (const [f, r] of this.runs) runs[f] = { ok: r.msg.ok, error: r.msg.error?.message, diagnostics: r.msg.diagnostics.map((d) => `${d.severity} ${d.code ?? ""} ${d.loc ? `${d.loc.file}:${d.loc.line}:${d.loc.col}` : ""}`), playables: r.index?.playables.map((p) => `${p.kind}:${p.name}`) };
      const tests: string[] = [];
      this.tests.items.forEach((f) => f.children.forEach((c) => tests.push(`${c.id} @${c.range ? c.range.start.line + 1 : "?"}`)));
      const state = { at: new Date().toISOString(), engine: { state: this.engine.state, info: this.engine.info }, runs, tests, playing: this.player.playing, ...this.e2e };
      try {
        writeFileSync(`${path}.tmp`, JSON.stringify(state, null, 1));
        renameSync(`${path}.tmp`, path); // whole, never half-written
      } catch (e) {
        this.log.warn(`MIXIDE_E2E_STATE: ${e}`);
      }
    }, 50);
  }

  dispose() {
    clearTimeout(this.stateTimer);
    clearTimeout(this.selectTimer);
    clearTimeout(this.saveTimer);
    for (const s of this.subs) s.dispose();
  }
}

export { sameTarget };
