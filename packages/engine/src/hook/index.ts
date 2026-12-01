/**
 * The module hook for running mix files (spec sections 4 and 6), in the same thread as the run
 * (module.registerHooks, Node 22.15+), so song analysis is read synchronously and the Tracks it
 * makes are the core's own objects.
 *
 * 1. api.ts -> runtime.ts. Mix files import the language from packages/core/src/api.ts, which is
 *    declarations only (the contract tsc and the editor read). At run time that import is sent to
 *    packages/core/src/runtime.ts, which exports the same names with their behaviour.
 * 2. Song files (any extension ffmpeg decodes) -> a generated module whose default export is the
 *    Track built from the analysis cache (./songs.ts).
 * 3. With `synthetic`, `declare const x: Track<{…}>` in user .ts files (the examples' invented
 *    songs) becomes a synthetic track with that metadata, keeping every position in the file.
 */
import { registerHooks } from "node:module";
import { AUDIO_EXTENSIONS, isLibraryFile } from "../../../core/src/index.ts";
import { songImports } from "./songs.ts";

const API_URL = new URL("../../../core/src/api.ts", import.meta.url).href;
const RUNTIME_URL = new URL("../../../core/src/runtime.ts", import.meta.url).href;
const SONGS_URL = new URL("./songs.ts", import.meta.url).href;
const AUDIO = new RegExp(`\\.(${AUDIO_EXTENSIONS.join("|")})$`, "i");

/** The global the synthetic substitution calls; eval.ts defines it. */
export const SYNTHETIC_FACTORY = 'globalThis[Symbol.for("mixide.synthetic")]';

let installed = false;

export async function installHooks(opts: { synthetic?: boolean } = {}): Promise<void> {
  if (installed) return;
  installed = true;
  const rewrite = opts.synthetic ? (await import("../source.ts")).substituteDeclaredTracks : undefined;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const bare = specifier.split(/[?#]/)[0];
      if (AUDIO.test(bare) && (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("file:"))) {
        const url = new URL(specifier, context.parentURL).href;
        if (!songImports.has(url)) songImports.set(url, { parent: context.parentURL, specifier });
        return { url, format: "module", shortCircuit: true };
      }
      const r = nextResolve(specifier, context);
      if (r.url === API_URL) return { ...r, url: RUNTIME_URL };
      return r;
    },
    load(url, context, nextLoad) {
      if (url.startsWith("file:") && AUDIO.test(new URL(url).pathname)) {
        return {
          format: "module",
          shortCircuit: true,
          source: `import { songTrack } from ${JSON.stringify(SONGS_URL)};\nexport default songTrack(${JSON.stringify(url)});\n`,
        };
      }
      if (rewrite && url.startsWith("file:") && /\.[cm]?ts$/.test(url) && !isLibraryFile(url)) {
        const r = nextLoad(url, context);
        if (r.source == null) return r;
        const text = typeof r.source === "string" ? r.source : Buffer.from(r.source as Uint8Array).toString("utf8");
        const out = rewrite(text, url, SYNTHETIC_FACTORY);
        return out.tracks.length ? { ...r, source: out.text, shortCircuit: true } : r;
      }
      return nextLoad(url, context);
    },
  });
}
