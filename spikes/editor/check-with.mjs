// Type-checks a tsconfig project with a given typescript.js (for builds that ship no tsc.js,
// such as the editor's bundled TypeScript), so its verdict can be compared with `npm run check`.
//
//   node spikes/editor/check-with.mjs <path/to/typescript.js> <tsconfig.json>
import { createRequire } from "node:module";
import { resolve } from "node:path";

const [tsPath, configArg] = process.argv.slice(2);
if (!tsPath || !configArg) {
  console.error("usage: check-with.mjs <typescript.js> <tsconfig.json>");
  process.exit(2);
}
const ts = createRequire(import.meta.url)(resolve(tsPath));
const host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n")); } };
const config = ts.getParsedCommandLineOfConfigFile(resolve(configArg), {}, host);
const started = performance.now();
const program = ts.createProgram({ rootNames: config.fileNames, options: config.options, projectReferences: config.projectReferences });
const diagnostics = [...config.errors, ...ts.getPreEmitDiagnostics(program)];
console.log(`TypeScript ${ts.version}: ${config.fileNames.length} root files, ${diagnostics.length} diagnostics, ${Math.round(performance.now() - started)} ms`);
console.log(ts.formatDiagnostics(diagnostics, { getCanonicalFileName: (f) => f, getCurrentDirectory: () => process.cwd(), getNewLine: () => "\n" }));
process.exit(diagnostics.length ? 1 : 0);
