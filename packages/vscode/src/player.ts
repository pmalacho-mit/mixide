/**
 * Sound in the editor: a webview panel (media/player.js) that plays in the author's browser tab.
 * The extension renders through the engine, reads the WAV from disk and streams PCM chunks to the
 * panel as it asks for them, so playback starts at once and seeking costs one chunk.
 */
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { Engine } from "./engine.ts";
import { clipsOf, type RunIndex } from "./runs.ts";
import { sameTarget, type Target, targetLabel } from "./targets.ts";

export interface WavInfo {
  readonly path: string;
  readonly dataOffset: number;
  readonly frames: number;
  readonly rate: number;
  readonly channels: number;
  readonly bits: number;
  readonly float: boolean;
}

/** A WAV file's format and where its samples are, walking its chunks. */
export function readWavInfo(path: string): WavInfo {
  const fd = openSync(path, "r");
  try {
    const head = Buffer.alloc(8192);
    const n = readSync(fd, head, 0, head.length, 0);
    if (n < 12 || head.toString("ascii", 0, 4) !== "RIFF" || head.toString("ascii", 8, 12) !== "WAVE") throw new Error(`not a WAV file: ${path}`);
    let off = 12;
    let rate = 44100;
    let channels = 2;
    let bits = 16;
    let format = 1;
    while (off + 8 <= n) {
      const id = head.toString("ascii", off, off + 4);
      const size = head.readUInt32LE(off + 4);
      if (id === "fmt ") {
        format = head.readUInt16LE(off + 8);
        channels = head.readUInt16LE(off + 10);
        rate = head.readUInt32LE(off + 12);
        bits = head.readUInt16LE(off + 22);
        if (format === 0xfffe && size >= 40) format = head.readUInt16LE(off + 32); // WAVE_FORMAT_EXTENSIBLE: the sub-format
      }
      if (id === "data") {
        const dataBytes = Math.min(size, statSync(path).size - off - 8);
        const float = format === 3;
        if (!(format === 1 && bits === 16) && !(float && bits === 32)) throw new Error(`${path}: only 16-bit PCM and 32-bit float WAV are supported (format ${format}, ${bits} bits)`);
        return { path, dataOffset: off + 8, frames: Math.floor(dataBytes / ((bits / 8) * channels)), rate, channels, bits, float };
      }
      off += 8 + size + (size & 1);
    }
    throw new Error(`${path}: no data chunk in its first 8 KB`);
  } finally {
    closeSync(fd);
  }
}

export function readFrames(w: WavInfo, from: number, count: number): Buffer {
  const bpf = (w.bits / 8) * w.channels;
  const start = Math.max(0, Math.min(from, w.frames));
  const n = Math.max(0, Math.min(count, w.frames - start));
  const buf = Buffer.alloc(n * bpf);
  if (!n) return buf;
  const fd = openSync(w.path, "r");
  try {
    readSync(fd, buf, 0, buf.length, w.dataOffset + start * bpf);
  } finally {
    closeSync(fd);
  }
  return buf;
}

/** Min and max per column over the whole file (mono), for the panel's overview. Samples long files. */
export function overview(w: WavInfo, columns = 1000): Float32Array {
  const out = new Float32Array(columns * 2);
  const per = w.frames / columns;
  const bpf = (w.bits / 8) * w.channels;
  // read at most ~4096 frames per column
  const take = Math.max(1, Math.min(Math.ceil(per), 4096));
  const fd = openSync(w.path, "r");
  try {
    const buf = Buffer.alloc(take * bpf);
    for (let c = 0; c < columns; c++) {
      const f0 = Math.floor(c * per);
      const n = Math.min(take, w.frames - f0);
      if (n <= 0) break;
      readSync(fd, buf, 0, n * bpf, w.dataOffset + f0 * bpf);
      let lo = 0;
      let hi = 0;
      for (let i = 0; i < n * w.channels; i += w.channels) {
        let v = 0;
        for (let k = 0; k < w.channels; k++) v += w.float ? buf.readFloatLE((i + k) * 4) : buf.readInt16LE((i + k) * 2) / 32768;
        v /= w.channels;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      out[2 * c] = lo;
      out[2 * c + 1] = hi;
    }
  } finally {
    closeSync(fd);
  }
  return out;
}

const CHUNK_SECONDS = 4;

export interface Playing {
  readonly id: number;
  readonly target: Target;
  readonly file?: string;
  readonly duration: number;
  readonly playing: boolean;
  /** Track time last reported by the panel. */
  readonly t: number;
}

export class Player implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = "mixide.player";
  private view?: vscode.WebviewView;
  private viewReady?: Promise<void>;
  private markReady?: () => void;
  private wav?: WavInfo;
  private current?: { id: number; target: Target; duration: number; file?: string };
  private seq = 0;
  private t = 0;
  private isPlaying = false;
  private blockedShown = false;
  /** Rendering: the latest request wins. */
  private pending = 0;
  readonly onPlayhead = new vscode.EventEmitter<Playing>();
  readonly onState = new vscode.EventEmitter<{ state: string; detail?: string }>();
  private readonly subs: vscode.Disposable[] = [];
  private readonly extensionUri: vscode.Uri;
  private readonly engine: Engine;
  private readonly log: vscode.LogOutputChannel;

  constructor(extensionUri: vscode.Uri, engine: Engine, log: vscode.LogOutputChannel) {
    this.extensionUri = extensionUri;
    this.engine = engine;
    this.log = log;
    this.viewReady = new Promise((r) => (this.markReady = r));
  }

  get playing(): Playing | undefined {
    return this.current ? { ...this.current, playing: this.isPlaying, t: this.t } : undefined;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.extensionUri, "media");
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    const nonce = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    const css = view.webview.asWebviewUri(vscode.Uri.joinPath(media, "player.css"));
    const js = view.webview.asWebviewUri(vscode.Uri.joinPath(media, "player.js"));
    view.webview.html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource}; script-src 'nonce-${nonce}'; img-src data:;">
<link rel="stylesheet" href="${css}"></head><body>
<div class="bar">
  <button id="play" title="Play (Space)">▶</button><button id="stop" title="Stop (Esc)">■</button><button id="loop" title="Loop">⟲</button>
  <span id="time"></span><span id="title" class="empty">Nothing played yet: press ▶ on an export in a mix file.</span><span id="sub"></span><span id="status"></span>
</div>
<div class="stage"><canvas id="view"></canvas><div id="gate" hidden>▶ Click here once to let this panel play sound</div></div>
<script nonce="${nonce}" src="${js}"></script></body></html>`;
    this.subs.push(
      view.webview.onDidReceiveMessage((m) => this.onMessage(m)),
      view.onDidDispose(() => {
        this.view = undefined;
        this.viewReady = new Promise((r) => (this.markReady = r));
      }),
    );
  }

  private onMessage(m: any) {
    switch (m.type) {
      case "ready":
        this.markReady?.();
        break;
      case "need": {
        if (!this.wav || !this.current || m.id !== this.current.id) return;
        const f0 = m.index * CHUNK_SECONDS * this.wav.rate;
        const data = readFrames(this.wav, f0, CHUNK_SECONDS * this.wav.rate);
        // an ArrayBuffer of exactly the chunk (a Buffer may share a larger pool)
        const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        this.view?.webview.postMessage({ type: "chunk", id: m.id, index: m.index, data: ab });
        break;
      }
      case "playhead":
        if (!this.current || m.id !== this.current.id) return;
        this.t = m.t;
        this.isPlaying = !!m.playing;
        this.onPlayhead.fire(this.playing!);
        break;
      case "state":
        this.log.info(`player: ${m.state}${m.detail ? ` (${m.detail})` : ""}`);
        if (m.state === "blocked" && !this.blockedShown) {
          this.blockedShown = true;
          vscode.window.showInformationMessage("MixIDE: the browser wants one click in the Player panel before it plays sound. Click the panel once; after that, play buttons work directly.");
        }
        if (m.state === "ended") {
          this.isPlaying = false;
          if (this.current) this.onPlayhead.fire(this.playing!);
        }
        this.onState.fire({ state: m.state, detail: m.detail });
        break;
    }
  }

  /** Show the panel (creating it the first time) without taking the keyboard from the editor. */
  async reveal(): Promise<void> {
    if (this.view) {
      if (!this.view.visible) this.view.show(true);
      return this.viewReady;
    }
    const editor = vscode.window.activeTextEditor;
    await vscode.commands.executeCommand(`${Player.viewId}.focus`);
    await Promise.race([this.viewReady, new Promise((r) => setTimeout(r, 5000))]);
    if (editor) await vscode.window.showTextDocument(editor.document, { viewColumn: editor.viewColumn, preserveFocus: false, selection: editor.selection });
  }

  private post(m: object) {
    this.view?.webview.postMessage(m);
  }

  status(text: string, bad = false) {
    this.post({ type: "status", text, bad });
  }

  /**
   * Play a target from a time. Exports, previews and nodes are rendered by the engine (cached
   * there); a song plays from its analysis cache's decoded audio, with no render.
   */
  async play(target: Target, from = 0, opts: { index?: RunIndex; keepLoop?: boolean; autoplay?: boolean } = {}): Promise<{ ms: number; cached?: boolean }> {
    const ticket = ++this.pending;
    await this.reveal();
    const label = targetLabel(target);
    const t0 = Date.now();
    let path: string;
    let cached: boolean | undefined;
    let file: string | undefined;
    if (target.kind === "song") {
      path = join(this.engine.info?.cache ?? "", "analysis", target.hash, "audio.wav");
      if (!existsSync(path)) throw new Error(`no decoded audio for ${target.path} in the analysis cache (${path}): rescan songs`);
    } else {
      file = target.file;
      this.status(`Rendering ${label}…`);
      let req: object;
      if (target.kind === "node") req = { file, nodeId: target.nodeId };
      else if (target.kind === "preview") req = { file, preview: target.name };
      else req = { file, export: target.name };
      const r = await this.engine.post<{ url: string; path?: string; cached?: boolean; ms?: number }>("/api/render", req);
      if (ticket !== this.pending) return { ms: Date.now() - t0 }; // a newer request won
      if (!r.path) throw new Error("the engine did not say where the render is (an engine from before brief 03?): restart it with MixIDE: Restart the Engine");
      path = r.path;
      cached = r.cached;
    }
    const wav = readWavInfo(path);
    const ms = Date.now() - t0;
    this.wav = wav;
    const id = ++this.seq;
    const duration = wav.frames / wav.rate;
    this.current = { id, target, duration, file };
    this.t = from;
    const lanes = opts.index ? lanesFor(opts.index, target) : [];
    const sub = target.kind === "song" ? "as recorded" : cached ? "cached render" : `rendered in ${(ms / 1000).toFixed(1)} s`;
    this.post({
      type: "track",
      id,
      label,
      sub,
      rate: wav.rate,
      channels: wav.channels,
      bits: wav.bits,
      float: wav.float,
      frames: wav.frames,
      duration,
      chunkSeconds: CHUNK_SECONDS,
      from: Math.max(0, Math.min(from, duration)),
      lanes,
      keepLoop: !!opts.keepLoop,
      autoplay: opts.autoplay !== false,
    });
    this.log.info(`play ${label} from ${from.toFixed(2)} s: ${sub} (${(duration / 60).toFixed(1)} min, ${path})`);
    // the overview comes after: playback does not wait for it
    setTimeout(() => {
      if (this.current?.id !== id) return;
      try {
        const peaks = overview(wav);
        this.post({ type: "overview", id, peaks: peaks.buffer });
      } catch (e) {
        this.log.warn(`overview: ${e}`);
      }
    }, 10);
    return { ms, cached };
  }

  /** Render again (after a save) and carry on from the same place, keeping the loop. */
  async replay(target: Target, index?: RunIndex): Promise<{ from: number; ms: number } | undefined> {
    if (!this.current || !sameTarget(this.current.target, target)) return undefined;
    const wasPlaying = this.isPlaying;
    const from = this.t;
    const r = await this.play(target, from, { index, keepLoop: true, autoplay: wasPlaying });
    return { from, ms: r.ms };
  }

  stop() {
    this.post({ type: "stop" });
    this.isPlaying = false;
    if (this.current) this.onPlayhead.fire(this.playing!);
  }

  toggle() {
    this.post({ type: "toggle" });
  }

  seek(t: number) {
    this.post({ type: "seek", t });
  }

  dispose() {
    for (const s of this.subs) s.dispose();
    this.onPlayhead.dispose();
    this.onState.dispose();
  }
}

/** The lanes of a playable, for the panel's strip: one bar per clip, named by its lane. */
export function lanesFor(index: RunIndex, target: Target): { lane: string; start: number; end: number }[] {
  if (target.kind !== "export" && target.kind !== "preview") return [];
  const p = index.playable(target.kind, target.name);
  if (!p) return [];
  // a preview renders only its bookmarked range: its audio starts at `from`
  const off = timelineOffset(index, target);
  const end = (p.to ?? p.timeline.seconds) - off;
  return clipsOf(p.timeline.root)
    .map((c) => ({ lane: index.laneName(c), start: Math.max(0, c.start - off), end: Math.min(end, c.end - off) }))
    .filter((l) => l.end > l.start);
}

/** Where the rendered audio of a target starts in its timeline (a preview's `from`; else 0). */
export function timelineOffset(index: RunIndex | undefined, target: Target): number {
  if (target.kind !== "preview" || !index) return 0;
  return index.playable("preview", target.name)?.from ?? 0;
}
