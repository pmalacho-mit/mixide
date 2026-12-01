/**
 * What a mix file's `import { … } from "…/packages/core/src/api.ts"` runs.
 *
 * api.ts is declarations only: the contract the type checker reads. At run time the engine's
 * module hook (packages/engine/src/hook) sends imports of api.ts here, so the same names get their
 * behaviour while the editor and `npm run check` keep reading api.ts. Each export is typed as the
 * declaration it implements.
 */
import type * as api from "./api.ts";
import * as v from "./values.ts";

export const bars: typeof api.bars = (n) => v.bars(n);
export const beats: typeof api.beats = (n) => v.beats(n);
export const seconds: typeof api.seconds = (n) => v.seconds(n);
export const serial: typeof api.serial = (...parts) => v.serial(...parts) as unknown as api.Mix;
export const parallel: typeof api.parallel = (first, ...rest) => v.parallel(first, ...rest) as unknown as api.Mix;
export const fromSampler: typeof api.fromSampler = (length, sampler) => v.fromSampler(length, sampler) as unknown as api.Playable;
export const keyShift: typeof api.keyShift = (from, to) => v.keyShift(from, to);
