// Drives a tsserver.js over its stdio protocol, the way the editor's TypeScript
// extension does, and prints what the editor would show for one file:
// the project (tsconfig) it was put in, its diagnostics, and hover (quickinfo) text.
//
//   node spikes/editor/tsserver-probe.mjs <tsserver.js> <file.ts> [<needle>...]
//
// Each <needle> is a substring of the file; quickinfo is asked at its first character.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const [tsserverPath, fileArg, ...needles] = process.argv.slice(2);
if (!tsserverPath || !fileArg) {
  console.error("usage: tsserver-probe.mjs <tsserver.js> <file.ts> [<needle>...]");
  process.exit(2);
}
const file = resolve(fileArg);
const text = readFileSync(file, "utf8");

const server = spawn(process.execPath, [tsserverPath, "--disableAutomaticTypingAcquisition"], {
  stdio: ["pipe", "pipe", "inherit"],
});
let seq = 0;
const pending = new Map();
let buffer = Buffer.alloc(0);
server.stdout.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const header = buffer.indexOf("\r\n\r\n");
    if (header < 0) return;
    const length = Number(/Content-Length: (\d+)/.exec(buffer.subarray(0, header).toString())[1]);
    if (buffer.length < header + 4 + length) return;
    const message = JSON.parse(buffer.subarray(header + 4, header + 4 + length).toString());
    buffer = buffer.subarray(header + 4 + length);
    if (message.type === "response" && pending.has(message.request_seq)) {
      pending.get(message.request_seq)(message);
      pending.delete(message.request_seq);
    }
  }
});
function request(command, args) {
  const id = ++seq;
  server.stdin.write(JSON.stringify({ seq: id, type: "request", command, arguments: args }) + "\n");
  return new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error(`tsserver did not answer ${command} in 60 s`)), 60_000);
    pending.set(id, (m) => (clearTimeout(timer), ok(m)));
  });
}
function position(offset) {
  const before = text.slice(0, offset).split("\n");
  return { line: before.length, offset: before.at(-1).length + 1 };
}

const started = performance.now();
const version = await request("status", {});
console.log("tsserver version:", version.body?.version ?? "(unknown)");
server.stdin.write(JSON.stringify({ seq: ++seq, type: "request", command: "open", arguments: { file } }) + "\n");
const project = await request("projectInfo", { file, needFileNameList: true });
console.log("project:", project.body?.configFileName);
console.log("files in project:", project.body?.fileNames?.filter((f) => !f.includes("/lib/lib.")).join(", "));
for (const kind of ["syntacticDiagnosticsSync", "semanticDiagnosticsSync", "suggestionDiagnosticsSync"]) {
  const r = await request(kind, { file });
  const list = r.body ?? [];
  console.log(`${kind}: ${list.length}`);
  for (const d of list) console.log(`  ${d.start.line}:${d.start.offset} TS${d.code} ${d.category}: ${d.text}`);
}
for (const needle of needles) {
  const at = text.indexOf(needle);
  if (at < 0) {
    console.log(`quickinfo "${needle}": NOT FOUND in file`);
    continue;
  }
  const r = await request("quickinfo", { file, ...position(at) });
  if (!r.success) {
    console.log(`quickinfo "${needle}": no answer (${r.message})`);
    continue;
  }
  console.log(`quickinfo "${needle}" at ${position(at).line}:${position(at).offset}:`);
  console.log("  type:", r.body.displayString.replace(/\n/g, "\n        "));
  console.log("  doc: ", r.body.documentation || "(none)");
}
console.log(`elapsed: ${Math.round(performance.now() - started)} ms`);
server.kill();
