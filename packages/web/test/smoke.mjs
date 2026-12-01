// Smoke test for every page of the visualizer, on synthetic data only.
//
//   node packages/web/test/smoke.mjs
//
// Builds the fixture cache (fixture.py) in a temporary directory, starts the engine on it, opens
// each page in headless Chromium (Playwright, installed under $MIXIDE_CACHE/tools/pw; see shot.mjs),
// checks for console errors and for one thing each page must show, and exits 1 on any failure.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const CACHE = process.env.MIXIDE_CACHE;
process.env.PLAYWRIGHT_BROWSERS_PATH ??= `${CACHE}/tools/pw/browsers`;
const { chromium } = createRequire(`${CACHE}/tools/pw/`)("playwright");

const dir = mkdtempSync(join(tmpdir(), "mixide-web-"));
const py = spawnSync(`${CACHE}/venv/bin/python`, [join(ROOT, "packages/web/test/fixture.py"), dir], { encoding: "utf8" });
if (py.status !== 0) { console.error(py.stderr); process.exit(1); }
const port = 4790 + Math.floor(Math.random() * 100);
const engine = spawn(process.execPath, [join(ROOT, "packages/engine/src/server.ts")], { env: { ...process.env, MIXIDE_CACHE: dir, MIXIDE_ENGINE_PORT: String(port) }, stdio: "pipe" });
await new Promise((r) => engine.stdout.on("data", (d) => String(d).includes("engine on") && r()));
const base = `http://localhost:${port}`;

const pages = [
  ["/", "options", (p) => p.locator(".opt").count(), (n) => n === 5],
  ["/crate.html?song=songs/fixture-b.wav", "crate: pickup and bar 1", (p) => p.locator("#gridKv").innerText(), (t) => /3-beat pickup/.test(t)],
  ["/arc.html?set=songs%2Ffixture-c.wav,songs%2Ffixture-a.wav,songs%2Ffixture-b.wav", "arc: three joins", (p) => p.locator(".join").count(), (n) => n === 2],
  ["/lab.html?a=songs/fixture-a.wav&b=songs/fixture-b.wav", "lab: code written", (p) => p.locator("#code").innerText(), (t) => t.includes("export default parallel(") && t.includes("bIn.bar(")],
  ["/brief.html", "brief: request written", (p) => p.locator("#prompt").innerText(), (t) => t.includes("## Rules")],
  ["/mirror.html?fixture=1", "mirror: lanes", (p) => p.evaluate(() => document.getElementById("tl").getBoundingClientRect().height), (h) => h > 200],
];

const browser = await chromium.launch();
let failed = 0;
for (const [path, what, probe, ok] of pages) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base + path, { waitUntil: "networkidle" });
  await page.waitForTimeout(700);
  let value, good = false;
  try { value = await probe(page); good = ok(value); } catch (e) { value = e.message; }
  const pass = good && errors.length === 0;
  if (!pass) failed++;
  console.log(`${pass ? "ok    " : "FAILED"} ${what.padEnd(28)} ${pass ? "" : JSON.stringify({ value, errors }).slice(0, 400)}`);
  await page.close();
}
await browser.close();
engine.kill();
rmSync(dir, { recursive: true, force: true });
console.log(failed ? `${failed} page(s) failed` : "all pages ok");
process.exit(failed ? 1 : 0);
