/**
 * The extension's side of the engine (spec section 3: the extension is a thin client). Finds the
 * engine for this repository through its lock file, or starts one detached (it then outlives
 * editor reloads), and keeps one WebSocket to it.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import * as vscode from "vscode";

export interface EngineInfo {
  readonly url: string;
  readonly port: number;
  readonly root: string;
  readonly cache: string;
  readonly pid: number;
  /** True when this extension started it. */
  readonly started: boolean;
}

export type EngineState = "starting" | "connected" | "offline";

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

export function cacheDir(): string {
  return process.env.MIXIDE_CACHE ?? join(homedir(), ".cache/mixide");
}

/** The lock file the engine writes (packages/engine/src/server.ts, lockPath). */
export function lockFile(root: string, cache = cacheDir()): string {
  return join(cache, `engine-${createHash("sha256").update(root).digest("hex").slice(0, 12)}.json`);
}

async function health(url: string): Promise<any | undefined> {
  try {
    const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return undefined;
    const h = await r.json();
    return h && h.engine === "mixide" ? h : undefined;
  } catch {
    return undefined;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function portFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const s = createServer();
    s.once("error", () => done(false));
    s.listen(port, "0.0.0.0", () => s.close(() => done(true)));
  });
}

/** A Node that runs .ts files (type stripping, Node 23.6 or later) for the engine. The editor's own is 22. */
export function findNode(): string | undefined {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const candidates = [...dirs.map((d) => join(d, "node")), "/usr/local/bin/node", "/usr/bin/node"];
  for (const c of candidates) {
    try {
      if (!existsSync(c) || !statSync(c).isFile()) continue;
      const v = execFileSync(c, ["--version"], { encoding: "utf8", timeout: 3000 }).trim();
      const [maj, min] = v.replace(/^v/, "").split(".").map(Number);
      if (maj > 23 || (maj === 23 && min >= 6)) return c;
    } catch {}
  }
  return undefined;
}

export class Engine implements vscode.Disposable {
  info?: EngineInfo;
  state: EngineState = "offline";
  readonly onMessage = new vscode.EventEmitter<any>();
  readonly onState = new vscode.EventEmitter<EngineState>();
  private ws?: WebSocket;
  private files: string[] = [];
  private disposed = false;
  private failures = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private starting?: Promise<void>;
  readonly root: string;
  private readonly log: vscode.LogOutputChannel;

  constructor(root: string, log: vscode.LogOutputChannel) {
    this.root = root;
    this.log = log;
  }

  private setState(s: EngineState) {
    if (s === this.state) return;
    this.state = s;
    this.onState.fire(s);
  }

  /** Find or start the engine, then connect. Safe to call again (it reconnects). */
  start(): Promise<void> {
    this.starting ??= this.doStart().finally(() => (this.starting = undefined));
    return this.starting;
  }

  private async doStart(): Promise<void> {
    this.setState("starting");
    try {
      this.info = (await this.discover()) ?? (await this.launch());
      this.log.info(`engine ${this.info.started ? "started" : "found"} at ${this.info.url} (pid ${this.info.pid}, cache ${this.info.cache})`);
      this.connect();
    } catch (e) {
      this.setState("offline");
      throw e;
    }
  }

  async discover(): Promise<EngineInfo | undefined> {
    const cfg = vscode.workspace.getConfiguration("mixide").get<string>("engine.url", "").replace(/\/$/, "");
    const fromHealth = (url: string, h: any): EngineInfo => ({ url, port: h.port, root: h.root, cache: h.cache, pid: h.pid, started: false });
    if (cfg) {
      const h = await health(cfg);
      if (!h) throw new Error(`no MixIDE engine answers at ${cfg} (the setting mixide.engine.url)`);
      return fromHealth(cfg, h);
    }
    const mine = (h: any) => h && real(h.root) === real(this.root);
    const lock = lockFile(this.root);
    if (existsSync(lock)) {
      try {
        const l = JSON.parse(readFileSync(lock, "utf8"));
        if (alive(l.pid)) {
          const url = `http://127.0.0.1:${l.port}`;
          const h = await health(url);
          if (mine(h)) return fromHealth(url, h);
        }
      } catch (e) {
        this.log.warn(`ignoring ${lock}: ${e}`);
      }
    }
    // an engine started before lock files existed, on the usual port
    const port = Number(process.env.MIXIDE_PORT ?? 4747);
    for (const p of [port, port + 1]) {
      const url = `http://127.0.0.1:${p}`;
      const h = await health(url);
      if (mine(h)) return fromHealth(url, h);
    }
    return undefined;
  }

  async launch(): Promise<EngineInfo> {
    if (!vscode.workspace.getConfiguration("mixide").get<boolean>("engine.autoStart", true))
      throw new Error("no engine is running for this repository, and mixide.engine.autoStart is off. Start one with `npm run serve`.");
    const node = findNode();
    if (!node) throw new Error("the engine needs Node 23.6 or later on PATH (it runs .ts files directly); none was found. The editor's own Node is 22.");
    const base = Number(process.env.MIXIDE_PORT ?? 4747);
    let port: number | undefined;
    for (let p = base; p < base + 12; p++) {
      if (await portFree(p)) {
        port = p;
        break;
      }
    }
    if (port === undefined) throw new Error(`no free port from ${base} to ${base + 11} for the engine`);
    const cache = cacheDir();
    mkdirSync(cache, { recursive: true });
    const logPath = join(cache, "engine.log");
    const out = openSync(logPath, "a");
    this.log.info(`starting the engine: ${node} packages/engine/src/cli.ts serve on port ${port} (log: ${logPath})`);
    const child = spawn(node, [join(this.root, "packages/engine/src/cli.ts"), "serve"], {
      cwd: this.root,
      detached: true,
      stdio: ["ignore", out, out],
      env: { ...process.env, MIXIDE_ENGINE_PORT: String(port) },
    });
    let exited: number | null | undefined;
    child.on("exit", (code) => (exited = code));
    child.unref();
    const url = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 200; i++) {
      const h = await health(url);
      if (h) return { url, port, root: h.root, cache: h.cache, pid: h.pid, started: true };
      if (exited !== undefined) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    let tail = "";
    try {
      tail = readFileSync(logPath, "utf8").split("\n").slice(-8).join("\n");
    } catch {}
    throw new Error(`the engine did not start on port ${port}${exited !== undefined ? ` (it exited with ${exited})` : " within 20 s"}. The end of ${logPath}:\n${tail}`);
  }

  private connect() {
    if (!this.info || this.disposed) return;
    this.ws?.close();
    const ws = new WebSocket(`${this.info.url.replace(/^http/, "ws")}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.failures = 0;
      ws.send(JSON.stringify({ type: "hello", role: "editor", name: vscode.env.appName }));
      if (this.files.length) ws.send(JSON.stringify({ type: "watch", files: this.files }));
      this.setState("connected");
    };
    ws.onmessage = (e) => {
      let m: any;
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      this.onMessage.fire(m);
    };
    ws.onclose = () => {
      if (this.ws !== ws || this.disposed) return;
      this.setState("offline");
      this.failures++;
      clearTimeout(this.timer);
      // reconnect; after a few failures, look for (or start) the engine again
      this.timer = setTimeout(() => {
        if (this.failures >= 3) this.start().catch((err) => this.log.error(`engine: ${err.message ?? err}`));
        else this.connect();
      }, Math.min(5000, 500 * 2 ** this.failures));
    };
    ws.onerror = () => {};
  }

  send(msg: object): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  /** The mix files the editor has open: the engine re-runs them on every save. */
  watch(files: string[]) {
    const same = files.length === this.files.length && files.every((f, i) => f === this.files[i]);
    this.files = files;
    if (!same) this.send({ type: "watch", files });
  }

  async get<T = any>(path: string): Promise<T> {
    if (!this.info) throw new Error("the engine is not connected");
    const r = await fetch(this.info.url + path);
    const body = await r.json();
    if (!r.ok) throw new Error(body?.error ?? `${path}: HTTP ${r.status}`);
    return body as T;
  }

  async post<T = any>(path: string, payload: unknown): Promise<T> {
    if (!this.info) throw new Error("the engine is not connected");
    const r = await fetch(this.info.url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const body = await r.json();
    if (!r.ok || body?.error) throw new Error(body?.error ?? `${path}: HTTP ${r.status}`);
    return body as T;
  }

  /** Stop the engine this extension is attached to (it is restarted by start()). */
  async kill(): Promise<void> {
    const pid = this.info?.pid;
    this.ws?.close();
    this.ws = undefined;
    if (pid && alive(pid)) {
      process.kill(pid, "SIGTERM");
      for (let i = 0; i < 30 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
    }
    this.info = undefined;
    this.setState("offline");
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.ws?.close();
    this.onMessage.dispose();
    this.onState.dispose();
  }
}
