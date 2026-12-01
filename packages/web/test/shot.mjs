// Screenshot a page of the visualizer in headless Chromium and report console errors.
//
//   node packages/web/test/shot.mjs <url> <out.png> [width] [height] [--click <selector>]... [--wait <ms>] [--eval <js>]
//
// Needs Playwright, installed outside the repository:
//   cd $MIXIDE_CACHE/tools/pw && npm install playwright@1.49.1 && PLAYWRIGHT_BROWSERS_PATH=$PWD/browsers npx playwright install --with-deps chromium
import { createRequire } from "node:module";
const cache = process.env.MIXIDE_CACHE;
process.env.PLAYWRIGHT_BROWSERS_PATH ??= `${cache}/tools/pw/browsers`;
const require = createRequire(`${cache}/tools/pw/`);
const { chromium } = require("playwright");

const [url, out, w = "1440", h = "900", ...rest] = process.argv.slice(2);
const actions = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === "--click") actions.push(["click", rest[++i]]);
  else if (rest[i] === "--wait") actions.push(["wait", Number(rest[++i])]);
  else if (rest[i] === "--eval") actions.push(["eval", rest[++i]]);
  else if (rest[i] === "--full") actions.push(["full"]);
}
const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage({ viewport: { width: Number(w), height: Number(h) }, deviceScaleFactor: 1 });
const problems = [];
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") problems.push(`${m.type()}: ${m.text()}`); });
page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}\n${e.stack?.split("\n").slice(1, 4).join("\n")}`));
page.on("requestfailed", (r) => problems.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));
await page.goto(url, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
let full = false;
for (const [kind, arg] of actions) {
  if (kind === "click") await page.click(arg);
  if (kind === "wait") await page.waitForTimeout(arg);
  if (kind === "eval") console.log("eval:", JSON.stringify(await page.evaluate(arg)));
  if (kind === "full") full = true;
}
await page.waitForTimeout(400);
await page.screenshot({ path: out, fullPage: full });
console.log(problems.length ? problems.join("\n") : "no console errors");
await browser.close();
