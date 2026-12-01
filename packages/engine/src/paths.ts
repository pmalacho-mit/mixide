/** Where the engine finds things: the repository root, the cache, its own sources. */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The directory song paths are relative to: the repository, unless MIXIDE_ROOT says otherwise (as for the worker). */
export function rootDir(): string {
  return resolve(process.env.MIXIDE_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), "../../.."));
}

export function cacheDir(): string | undefined {
  return process.env.MIXIDE_CACHE || undefined;
}

/** packages/engine/src/: frames from here are library frames, not user code. */
export const ENGINE_SRC = dirname(fileURLToPath(import.meta.url)) + "/";
