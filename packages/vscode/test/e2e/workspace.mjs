// A throwaway MixIDE workspace and a private VSCodium server for the extension's end-to-end test.
//
// - a copy of the repository's files (tracked and new, not ignored) in a temporary directory, with
//   node_modules linked, so the engine's root is the copy;
// - three generated songs (packages/web/test/fixture.py) in its songs/ and a matching analysis cache;
// - a mix file using them (mixes/e2e.ts);
// - the same VSCodium server binary as the author's editor, on its own port, with its own data and
//   extensions folders, and the VSIX installed there. The author's editor is not touched.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
export const REAL_CACHE = process.env.MIXIDE_CACHE ?? join(process.env.HOME ?? "", ".cache/mixide");
export const SERVER = "/opt/desolate/editor/bin/codium-server";

export function freePort() {
  return new Promise((done, fail) => {
    const s = createServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });
}

export const E2E_MIX = `// The extension's end-to-end test mix: two generated songs (packages/web/test/fixture.py).
import { parallel } from "../packages/core/src/api.ts";
import a from "../songs/fixture-a.wav";
import b from "../songs/fixture-b.wav";

// Rulers: where things happen, in each song's own bars.
const aOut = a.slice(a.bar(17), a.bar(33));
const bIn = b.slice(b.bar(1), b.bar(17));

const outgoing = a
  .tempo(125, aOut.start, "linear")
  .gain(-6, aOut.bar(9))
  .gain(-60, aOut.end, "smooth");

const incoming = b
  .tempo(125, bIn.start)
  .gain(-12, bIn.start)
  .gain(0, bIn.bar(9), "smooth");

export default parallel(
  outgoing.slice(a.bar(13), aOut.end),
  incoming.slice(bIn.start, b.bar(21)).startAt(aOut.start),
).preview("the swap", aOut.bar(5), aOut.bar(11));

// Pushed too far: 124 to 136 BPM is 9.7 % faster, so the engine warns.
export const rushed = a.slice(a.bar(1), a.bar(5)).tempo(136);
`;

/** Build the workspace; returns its paths. */
export function makeWorkspace({ dir } = {}) {
  const T = dir ?? mkdtempSync(join(tmpdir(), "mixide-e2e-"));
  const repo = join(T, "repo");
  const cache = join(T, "cache");
  mkdirSync(repo, { recursive: true });
  mkdirSync(cache, { recursive: true });

  // the repository's files, as the author has them (tracked and new; not ignored)
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);
  for (const f of files) {
    if (!existsSync(join(ROOT, f)) || f.startsWith("songs/")) continue;
    mkdirSync(dirname(join(repo, f)), { recursive: true });
    copyFileSync(join(ROOT, f), join(repo, f));
  }
  // the built extension is not tracked; the engine needs node_modules only for types (none at run time)
  symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));

  // generated songs and their analysis
  const py = spawnSync(join(REAL_CACHE, "venv/bin/python"), [join(ROOT, "packages/web/test/fixture.py"), cache], { encoding: "utf8" });
  if (py.status !== 0) throw new Error(`fixture.py failed:\n${py.stderr}`);
  const indexPath = join(cache, "analysis", "index.json");
  const index = JSON.parse(readFileSync(indexPath, "utf8"));
  mkdirSync(join(repo, "songs"), { recursive: true });
  for (const [path, e] of Object.entries(index)) {
    const dst = join(repo, path);
    copyFileSync(join(cache, "analysis", e.hash, "audio.wav"), dst);
    const st = statSync(dst);
    e.size = st.size;
    e.mtimeMs = st.mtimeMs;
  }
  writeFileSync(indexPath, JSON.stringify(index, null, 1));
  // the typed declarations beside the songs (songs/x.d.wav.ts), as the worker writes them
  const decl = spawnSync(join(REAL_CACHE, "venv/bin/python"), ["-m", "mixide_worker", "declare"], { cwd: repo, encoding: "utf8", env: { ...process.env, MIXIDE_CACHE: cache, PYTHONPATH: join(repo, "packages/worker") } });
  if (decl.status !== 0) throw new Error(`mixide_worker declare failed:\n${decl.stderr}`);

  writeFileSync(join(repo, "mixes", "e2e.ts"), E2E_MIX);
  mkdirSync(join(repo, ".vscode"), { recursive: true });
  writeFileSync(
    join(repo, ".vscode", "settings.json"),
    JSON.stringify(
      {
        "workbench.startupEditor": "none",
        "workbench.tips.enabled": false,
        "workbench.welcomePage.walkthroughs.openOnInstall": false,
        "editor.inlayHints.enabled": "on",
        "editor.minimap.enabled": false,
        "git.enabled": false,
        "extensions.autoCheckUpdates": false,
        "extensions.autoUpdate": false,
        "mixide.preRoll": 1,
      },
      null,
      1,
    ),
  );
  return { T, repo, cache, state: join(T, "state.json"), ext: join(T, "ext"), data: join(T, "server-data"), logs: join(T, "logs") };
}

/** Install the VSIX into the workspace's own extensions folder (the server binary's CLI mode). */
export function installVsix(ws, vsix = join(ROOT, "dist/mixide.vsix")) {
  const r = spawnSync(SERVER, ["--extensions-dir", ws.ext, "--server-data-dir", ws.data, "--install-extension", vsix, "--force"], { encoding: "utf8", timeout: 60000 });
  if (r.status !== 0 || !/successfully installed/i.test(r.stdout + r.stderr)) throw new Error(`installing ${vsix} failed (exit ${r.status}):\n${r.stdout}\n${r.stderr}`);
  return r.stdout.trim();
}

/** Start the private server; resolves when it answers HTTP. */
export async function startServer(ws, { port, enginePort } = {}) {
  port ??= await freePort();
  enginePort ??= await freePort();
  const env = {
    ...process.env,
    MIXIDE_CACHE: ws.cache,
    MIXIDE_PORT: String(enginePort),
    MIXIDE_E2E_STATE: ws.state,
    DESOLATE_DEV_HOSTNAME: "127.0.0.1",
  };
  delete env.VSCODE_IPC_HOOK_CLI;
  const out = [];
  const child = spawn(
    SERVER,
    ["--host", "127.0.0.1", "--port", String(port), "--without-connection-token", "--accept-server-license-terms", "--disable-workspace-trust", "--telemetry-level", "off", "--server-data-dir", ws.data, "--extensions-dir", ws.ext, "--logsPath", ws.logs],
    { env, stdio: ["ignore", "pipe", "pipe"], detached: true },
  );
  child.stdout.on("data", (d) => out.push(String(d)));
  child.stderr.on("data", (d) => out.push(String(d)));
  for (let i = 0; i < 300; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) });
      if (r.ok) return { child, port, enginePort, url: `http://127.0.0.1:${port}/?folder=${encodeURIComponent(ws.repo)}`, out };
    } catch {}
    if (child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`the VSCodium server did not answer on ${port}:\n${out.join("")}`);
}

/** Stop the server (its whole process group) and the engine the extension started. */
export function stopAll(ws, server) {
  try {
    process.kill(-server.child.pid, "SIGTERM");
  } catch {}
  for (const f of existsSync(ws.cache) ? execFileSync("ls", [ws.cache], { encoding: "utf8" }).split("\n") : []) {
    if (!/^engine-.*\.json$/.test(f)) continue;
    try {
      const { pid } = JSON.parse(readFileSync(join(ws.cache, f), "utf8"));
      // the extension starts the engine in its own process group: stop its renders too
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        process.kill(pid, "SIGTERM");
      }
    } catch {}
  }
}
