// End-to-end test of the MixIDE extension in a private, headless VSCodium (spec section 10).
//
//   npm run test:vscode                       (packages the VSIX first)
//   node packages/vscode/test/e2e/run.mjs [--no-build] [--keep] [--shots <dir>]
//
// The same VSCodium server binary as the author's editor runs on its own port with its own data and
// extensions folders (workspace.mjs), on a temporary copy of the repository with generated songs.
// Chromium (Playwright) opens it with Chrome's default autoplay policy. Every check is printed;
// the exit code is 1 if any failed. Nothing of the author's editor or songs/ is touched.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { installVsix, makeWorkspace, REAL_CACHE, ROOT, startServer, stopAll } from "./workspace.mjs";

const args = process.argv.slice(2);
const KEEP = args.includes("--keep");
const SHOTS = args.includes("--shots") ? args[args.indexOf("--shots") + 1] : undefined;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
process.env.PLAYWRIGHT_BROWSERS_PATH ??= `${REAL_CACHE}/tools/pw/browsers`;
const { chromium } = createRequire(`${REAL_CACHE}/tools/pw/`)("playwright");

const results = [];
const timings = {};
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, every = 200) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    try {
      last = await fn();
      if (last) return last;
    } catch {}
    await sleep(every);
  }
  return last;
}

if (!args.includes("--no-build")) {
  const b = spawnSync("npm", ["run", "package:vscode"], { cwd: ROOT, encoding: "utf8" });
  if (b.status !== 0) {
    console.error(b.stdout, b.stderr);
    process.exit(1);
  }
}

const ws = makeWorkspace();
console.log(`workspace: ${ws.T}`);
installVsix(ws);
const server = await startServer(ws);
const state = () => {
  for (let i = 0; i < 20; i++) {
    try {
      return JSON.parse(readFileSync(ws.state, "utf8"));
    } catch {}
  }
  return {};
};
const browser = await chromium.launch({ args: ["--autoplay-policy=document-user-activation-required"] });
const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
const shot = async (name) => SHOTS && page.screenshot({ path: join(SHOTS, `${name}.png`) });
const line = (text) => page.locator(".view-line").filter({ hasText: text }).first();
const hintSpan = (lineText, text) => line(lineText).locator("span[class*=dyn-rule]", { hasText: text }).first();
async function command(title) {
  await page.keyboard.press("F1");
  await page.waitForSelector(".quick-input-widget input");
  await page.keyboard.type(title);
  await sleep(600);
  await page.keyboard.press("Enter");
}
async function playerFrame() {
  return waitFor(async () => {
    for (const f of page.frames()) if (await f.evaluate(() => typeof window.mixidePlayer === "object").catch(() => false)) return f;
  }, 15000);
}
const playerState = (f) => f.evaluate(() => ({ ctx: mixidePlayer.ctxState, pos: mixidePlayer.pos, playing: mixidePlayer.playing, blocked: mixidePlayer.blocked, label: mixidePlayer.label }));

let failed = false;
try {
  await page.goto(server.url);
  await page.waitForSelector(".monaco-workbench", { timeout: 60000 });
  await sleep(1500);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+P");
  await page.waitForSelector(".quick-input-widget input");
  await page.keyboard.type("e2e.ts");
  await sleep(800);
  await page.keyboard.press("Enter");

  // ── the engine, the run, lenses, gutter buttons ───────────────────────────
  const lenses = await waitFor(async () => {
    const t = await page.locator(".codelens-decoration").allInnerTexts();
    return t.some((x) => x.includes("▶ Play · 0:46")) && t;
  }, 90000);
  const st0 = state();
  check("the extension started the engine and ran the file", st0.engine?.state === "connected" && st0.runs?.["mixes/e2e.ts"]?.ok, `engine ${st0.engine?.info?.url}`);
  check("lens on the default export", lenses && lenses.some((x) => /▶ Play · 0:46/.test(x) && /Visualizer/.test(x) && /WAV/.test(x)));
  check("lens on the preview", lenses && lenses.some((x) => x.includes("▶ the swap · 0:12")));
  check("lens on a ruler, marked as not in the mix", lenses && lenses.some((x) => x.includes("▶ aOut · 16 bars · 0:31 · not in the mix")));
  // the Testing API's buttons are drawn a moment after the lenses; the third may be scrolled out of view
  const glyphs = await waitFor(async () => {
    // drawn in the glyph margin's overlays or its widget layer, depending on the editor version
    const n = await page.locator(".monaco-editor .codicon-testing-run-icon").count();
    return n >= 2 && n;
  }, 15000);
  check("gutter play buttons (Testing API) on the exports and the preview", glyphs >= 2, `${glyphs}; test items: ${JSON.stringify(state().tests)}`);
  if (!(glyphs >= 2)) await shot("no-gutter");

  // ── hints ─────────────────────────────────────────────────────────────────
  await waitFor(() => hintSpan("const aOut", "0:31.2").count(), 15000);
  check("hint: where a marker falls in its song (a.bar(17) → 0:31.2)", await hintSpan("const aOut", "0:31.2").count());
  check("hint: a slice's length", await hintSpan("const aOut", "16 bars").count());
  check("hint: where a keyframe lands in the mix (@ 0:23.0)", await hintSpan(".gain(-6", "0:23.0").count());
  check("hint: tempo stretch on a tempo keyframe (+0.8 %)", await hintSpan(".tempo(125, aOut.start", "+0.8 %").count());
  check("hint: a preview's range", await hintSpan(".preview(", "0:15.4–0:26.9").count());
  check("hint: a song's facts at its import", await hintSpan("fixture-a.wav", "124 BPM").count());

  // ── diagnostics ───────────────────────────────────────────────────────────
  const diags = state().runs["mixes/e2e.ts"].diagnostics;
  check("the engine's stretch warning, at the tempo call", diags.some((d) => /^warning stretch mixes\/e2e\.ts:26:/.test(d)), diags.join("; "));
  const squiggles = { warning: await page.locator(".squiggly-warning").count(), error: await page.locator(".squiggly-error").count() };
  check("a warning squiggle in the editor, and no errors (song imports type-check)", squiggles.warning >= 1 && squiggles.error === 0, JSON.stringify(squiggles));
  await shot("editor");

  // ── hovers ────────────────────────────────────────────────────────────────
  const pathBox = await line("fixture-a.wav").locator("span", { hasText: "fixture-a.wav" }).last().boundingBox();
  await page.mouse.move(pathBox.x + 30, pathBox.y + pathBox.height / 2);
  const songHover = await waitFor(async () => (await page.locator(".monaco-hover").allInnerTexts()).join(" ").match(/124 BPM.*Am \(8A\)/s)?.[0], 8000);
  check("hover on a song path: its analysis", !!songHover, songHover?.replace(/\s+/g, " ").slice(0, 80));
  await shot("hover-song");
  await page.mouse.move(5, 300);
  await page.keyboard.press("Escape");
  await sleep(300);
  await line(".gain(-6").locator("span", { hasText: /^gain$/ }).first().hover();
  const callHover = await waitFor(async () => (await page.locator(".monaco-hover").allInnerTexts()).join(" ").match(/gain keyframe[\s\S]*0:23\.0 in the mix/)?.[0], 8000);
  check("hover on a call: what it made and where it plays", !!callHover);
  await page.mouse.move(5, 300);
  await page.keyboard.press("Escape");

  // ── play from a lens: sound starts in the editor's panel ─────────────────
  const tPlay = Date.now();
  await page.locator(".codelens-decoration a", { hasText: "▶ Play · 0:46" }).click();
  const frame = await playerFrame();
  check("the player panel opens", !!frame);
  const sounding = frame && (await waitFor(async () => {
    const s = await playerState(frame);
    return s.playing && s.pos > 0.05 && s;
  }, 30000, 50));
  timings.firstSoundMs = Date.now() - tPlay;
  check("a click in the editor is enough: the panel's audio runs without a click in it", sounding && sounding.ctx === "running" && !sounding.blocked, JSON.stringify(sounding));
  const p1 = frame && (await playerState(frame)).pos;
  await sleep(1500);
  const p2 = frame && (await playerState(frame)).pos;
  check("the playhead advances in real time", p2 - p1 > 1.2 && p2 - p1 < 1.8, `${(p2 - p1).toFixed(2)} s in 1.5 s`);
  const lit = await waitFor(() => (state().sounding?.["mixes/e2e.ts"] ?? []).length && state().sounding["mixes/e2e.ts"], 3000);
  check("the code that sounds is lit (outgoing's lines at the start)", lit && [11, 12, 13, 21].every((l) => lit.includes(l)) && !lit.includes(22), JSON.stringify(lit));
  const sb = (await page.locator(".statusbar-item").allInnerTexts()).find((t) => / \/ 0:46\.1/.test(t));
  check("the status bar shows the playhead", !!sb, sb?.trim());
  await shot("playing");

  // ── a hint, Ctrl+clicked: play from there ─────────────────────────────────
  let n0 = state().plays.length;
  const hb = await hintSpan(".gain(-6", "0:23.0").boundingBox();
  await page.keyboard.down("Control");
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await sleep(300);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Control");
  const fromHint = await waitFor(() => state().plays.slice(n0).find((p) => p.ok), 10000);
  check("Ctrl+click on a time hint plays from just before it", fromHint && Math.abs(fromHint.from - 22.05) < 0.05, JSON.stringify(fromHint));
  const now = await waitFor(() => {
    const s = state();
    return (s.now?.["mixes/e2e.ts"] ?? []).length && s.now["mixes/e2e.ts"];
  }, 6000);
  check("the keyframes happening now are marked (the swap at 0:23.0: lines 12 and 18)", now && now.includes(12) && now.includes(18), JSON.stringify(now));

  // ── nudge: the number under the cursor, saved, heard again ────────────────
  n0 = state().plays.length;
  await line(".gain(-6").locator("span", { hasText: /^6$/ }).first().click();
  const tNudge = Date.now();
  await page.keyboard.press("Control+Alt+ArrowUp");
  const nudged = await waitFor(async () => (await line(".gain(").innerText()).includes("gain(-5"), 3000);
  check("nudge raises -6 dB to -5", nudged);
  const replay = await waitFor(() => state().plays.slice(n0).find((p) => /after a save/.test(p.label)), 15000);
  timings.nudgeToReplayMs = Date.now() - tNudge;
  check("after the save the engine re-runs and the player carries on from the same place", replay?.ok && replay.from > 22, JSON.stringify(replay));
  check("the file on disk has the new value", readFileSync(join(ws.repo, "mixes/e2e.ts"), "utf8").includes(".gain(-5, aOut.bar(9))"));

  // ── the Testing API's run handler: the test at the cursor plays the preview ──
  n0 = state().plays.length;
  await line(".preview(").click();
  await command("Test: Run Test at Cursor");
  const pv = await waitFor(() => state().plays.slice(n0).find((p) => /preview "the swap"/.test(p.label)), 15000);
  check("running the test at the cursor plays the preview", pv?.ok, JSON.stringify(pv));

  // ── a ruler's lens: any node, resolved and rendered on its own ─────────────
  n0 = state().plays.length;
  await page.locator(".codelens-decoration a", { hasText: "▶ aOut · 16 bars" }).click();
  const ruler = await waitFor(() => state().plays.slice(n0).find((p) => /aOut/.test(p.label)), 20000);
  const rulerSound = ruler?.ok && (await waitFor(async () => {
    const s = await playerState(frame);
    return s.playing && /aOut/.test(s.label ?? "") && s;
  }, 8000));
  check("a ruler's lens plays that node on its own (16 bars, never in the mix)", rulerSound, JSON.stringify(ruler));

  // ── stop ──────────────────────────────────────────────────────────────────
  await command("MixIDE: Stop");
  const stopped = await waitFor(async () => !(await playerState(frame)).playing, 4000);
  check("MixIDE: Stop stops the panel", stopped);

  // ── cursor follows and reveal, through the engine (a page client stands in for the visualizer) ──
  const port = state().engine.info.port;
  const sock = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const got = [];
  sock.onmessage = (e) => got.push(JSON.parse(e.data));
  await new Promise((r) => (sock.onopen = r));
  sock.send(JSON.stringify({ type: "hello", role: "page" }));
  await line(".tempo(125, bIn.start").click();
  const sel = await waitFor(() => got.find((m) => m.type === "select" && m.line === 16), 4000);
  check("cursor follows: moving the cursor tells the visualizer the line", sel?.file === "mixes/e2e.ts", JSON.stringify(sel));
  sock.send(JSON.stringify({ type: "reveal", file: "mixes/e2e.ts", line: 18, col: 5 }));
  const ln = await waitFor(async () => (await page.locator(".statusbar-item").allInnerTexts()).find((t) => t.includes("Ln 18, Col 5")), 5000);
  check("reveal: the visualizer moves the editor to a call", !!ln && got.some((m) => m.type === "reveal-result" && m.via === "editor"));
  sock.close();

  // ── visualizer mode: the Mirror tab plays, the editor follows its playhead ──
  const settingsPath = join(ws.repo, ".vscode/settings.json");
  const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
  writeFileSync(settingsPath, JSON.stringify({ ...settings, "mixide.playIn": "visualizer" }, null, 1));
  const mirror = await page.context().newPage();
  await mirror.goto(`http://127.0.0.1:${port}/mirror.html?file=mixes/e2e.ts`);
  await mirror.waitForSelector(".ln", { timeout: 20000 });
  await mirror.mouse.click(700, 120); // the click a browser needs before sound
  await sleep(800);
  await page.bringToFront();
  await line(".tempo(125, bIn.start").click();
  const hit = await waitFor(() => mirror.evaluate(() => document.querySelector(".ln.hit")?.dataset.line), 5000);
  check("the Mirror selects what the editor's cursor is on", hit === "16", `line ${hit}`);
  await sleep(1500); // the setting change reaches the extension
  await page.locator(".codelens-decoration a", { hasText: "▶ Play · 0:46" }).click();
  const mirrorLit = await waitFor(() => (state().sounding?.["mixes/e2e.ts"] ?? []).length > 0 && state().sounding["mixes/e2e.ts"], 20000);
  check("visualizer mode: the Mirror plays, and its playhead lights the code", !!mirrorLit, JSON.stringify(mirrorLit));
  if (SHOTS) await mirror.screenshot({ path: join(SHOTS, "mirror.png") });
  await mirror.close();
} catch (e) {
  check("the test ran to the end", false, e.stack ?? String(e));
  await shot("failure");
} finally {
  console.log(`\ntimings: ${JSON.stringify(timings)}`);
  await browser.close().catch(() => {});
  stopAll(ws, server);
  if (!KEEP) rmSync(ws.T, { recursive: true, force: true });
  failed = results.some((r) => !r.ok);
  console.log(`${results.filter((r) => r.ok).length} of ${results.length} checks passed${failed ? "" : ""}`);
}
process.exit(failed ? 1 : 0);
