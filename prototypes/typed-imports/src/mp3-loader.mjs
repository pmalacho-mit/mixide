// Resolve `import x from "./song.mp3"` to a Track built from cached analysis.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { basename } from "node:path";
const analysis = JSON.parse(readFileSync(new URL("./analysis.json", import.meta.url)));
const core = new URL("./stub.ts", import.meta.url).href;
export async function load(url, ctx, next) {
  if (!url.endsWith(".mp3")) return next(url, ctx);
  const file = fileURLToPath(url);
  const meta = analysis[basename(file)];
  return { format: "module", shortCircuit: true,
    source: `import { track } from ${JSON.stringify(core)}; export default track(${JSON.stringify(file)}, ${JSON.stringify(meta)});` };
}
