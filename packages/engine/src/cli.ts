/**
 * The mixide command line (spec section 9).
 *
 *   node packages/engine/src/cli.ts eval [--synthetic] [--pretty] <file.ts>
 *       Run a mix file and print its RunResult (packages/core/src/resolved.ts) as JSON on stdout.
 *       Exit 0 when it ran; 1 when it threw or needs analysis (the JSON then says why, with the
 *       position, and diagnostics[].code "needs-analysis" for a song with no cached analysis).
 *       --synthetic stands in synthetic tracks for `declare const x: Track<{…}>` (the examples).
 *       --resolve 3,19 also resolves those nodes to timelines (RunResult.resolved), to play any node.
 *
 *   node packages/engine/src/cli.ts serve
 *       The HTTP and WebSocket server: packages/engine/src/server.ts (owned by the coordinator).
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const USAGE = `usage:
  node packages/engine/src/cli.ts eval [--synthetic] [--pretty] [--resolve <id,…>] <file.ts>
  node packages/engine/src/cli.ts serve`;

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "eval": {
      // --resolve <id,id,…>: also resolve these nodes to timelines (RunResult.resolved)
      const ri = rest.indexOf("--resolve");
      const resolveIds = ri >= 0 ? (rest[ri + 1] ?? "").split(",").filter(Boolean).map(Number) : [];
      const args = ri >= 0 ? [...rest.slice(0, ri), ...rest.slice(ri + 2)] : rest;
      const flags = args.filter((a) => a.startsWith("--"));
      const files = args.filter((a) => !a.startsWith("--"));
      const unknown = flags.filter((f) => f !== "--synthetic" && f !== "--pretty");
      if (ri >= 0 && (!resolveIds.length || resolveIds.some((x) => !Number.isInteger(x)))) {
        process.stderr.write(`--resolve takes node ids separated by commas, e.g. --resolve 3,19\n${USAGE}\n`);
        return 2;
      }
      if (files.length !== 1 || unknown.length) {
        process.stderr.write(`${unknown.length ? `unknown option ${unknown.join(", ")}\n` : ""}${USAGE}\n`);
        return 2;
      }
      const { evalFile } = await import("./eval.ts");
      const result = await evalFile(files[0], { synthetic: flags.includes("--synthetic"), resolve: resolveIds });
      await new Promise<void>((done) => process.stdout.write(JSON.stringify(result, null, flags.includes("--pretty") ? 2 : undefined) + "\n", () => done()));
      if (!result.ok) process.stderr.write(`${result.error?.message ?? result.diagnostics.find((d) => d.severity === "error")?.message ?? "the run failed"}\n`);
      return result.ok ? 0 : 1;
    }

    // ── serve ───────────────────────────────────────────────────────────────
    // The server lives in ./server.ts, which the coordinator owns. This only starts it.
    case "serve": {
      const url = new URL("./server.ts", import.meta.url);
      if (!existsSync(fileURLToPath(url))) {
        process.stderr.write("serve: packages/engine/src/server.ts is not there yet\n");
        return 2;
      }
      if (rest.length) process.stderr.write("serve: takes no arguments; the port is $MIXIDE_PORT (see server.ts)\n");
      const server = (await import(url.href)) as { serve?: () => unknown };
      if (typeof server.serve !== "function") {
        process.stderr.write("serve: packages/engine/src/server.ts does not export serve()\n");
        return 2;
      }
      await server.serve();
      return -1; // keep running
    }
    // ── end serve ───────────────────────────────────────────────────────────

    default:
      process.stderr.write(`${cmd ? `unknown command ${cmd}\n` : ""}${USAGE}\n`);
      return 2;
  }
}

const code = await main(process.argv.slice(2));
if (code >= 0) process.exitCode = code;
