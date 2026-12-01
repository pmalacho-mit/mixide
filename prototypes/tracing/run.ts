import { created, type Node } from "./lib.ts";
const m = await import("./mix.ts");
const show = (n: Node) => `#${n.id} ${n.kind}${n.of ? ` of #${n.of.id}` : ""}${n.parts ? ` of ${n.parts.map((p) => "#" + p.id).join(", ")}` : ""}`;
const root = (n: Node): Node => (n.of ? root(n.of) : n);

console.log("== everything created, with its call chain ==");
for (const n of created) console.log(show(n).padEnd(22), n.stack.map((s) => `${s.fn && s.fn !== "<anonymous>" ? s.fn + " " : ""}${s.line}:${s.col}`).join("  <-  "));

console.log("\n== ground up: what was made at mix.ts line 7 (inside fadeOut)? ==");
for (const n of created.filter((n) => n.stack[0]?.line === 7))
  console.log(" ", show(n).padEnd(16), "song:", root(n).args, "| reached from line", n.stack.at(-1)!.line);

console.log("\n== top down: history of each layer of the exported set ==");
for (const layer of m.set.node.parts!) {
  const steps: Node[] = []; for (let n: Node | undefined = layer; n; n = n.of) steps.unshift(n);
  console.log(" ", steps.map((s) => `${s.kind}@${s.stack[0].line}:${s.stack[0].col}`).join("  ->  "));
}
const used = new Set<number>(); const walk = (n: Node) => { used.add(n.id); n.of && walk(n.of); n.parts?.forEach(walk); }; walk(m.set.node);
console.log("\n== made but not in any export ==\n ", created.filter((n) => !used.has(n.id)).map(show).join("; "));
