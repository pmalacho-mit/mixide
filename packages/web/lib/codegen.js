// Writing mix code in the style of api.ts and examples/: rulers first, then decorated songs, then
// placement. Every page that designs something visually ends by producing this code, because the
// code is what MixIDE plays.

const RESERVED = new Set("break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await".split(" "));

/** A readable identifier for a song: "03 Fireball (feat. John Ryan)" -> "fireball". */
export function ident(name, taken = new Set()) {
  let s = name
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/^[\d\s.-]+/, "")
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/['’]/g, "")
    .replace(/&/g, " and ")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "");
  const words = s.split(/[^A-Za-z0-9]+/).filter(Boolean);
  let id = words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join("").slice(0, 28) || "song";
  if (/^\d/.test(id)) id = "s" + id;
  if (RESERVED.has(id)) id += "Song";
  let k = id, i = 2;
  while (taken.has(k)) k = id + i++;
  taken.add(k);
  return k;
}

/** "../" back to the repository root from a file path relative to it ("mixes/x.ts" -> "../"). */
export const toRoot = (file = "mixes/x.ts") => "../".repeat(Math.max(1, file.split("/").length - 1));
/** The import line for a song, from a mix file at `file` (relative to the repository root). */
export const importLine = (id, path, file) => `import ${id} from "${toRoot(file)}${path}";`;

const header = (names, file) => `import { ${names.join(", ")} } from "${toRoot(file)}packages/core/src/api.ts";`;

/**
 * A transition designed in the Lab, as a complete mix file.
 *   a, b      { id, name, path, bpm, key }
 *   aBar      A's bar where B's bar `bBar` lands
 *   bars      overlap length in bars
 *   tempo     "a" | "b" | "meet": the tempo both songs share through the overlap
 *   shift     semitones applied to B
 *   recipe    "blend" | "bass-swap" | "filter" | "echo" | "cut"
 *   swapAt    bar of the overlap (1-based) where the basslines swap, the fade turns or the cut lands
 *   lead      bars of A to play before the overlap, and of B after it
 */
export function transitionCode(t) {
  const { a, b, aBar, bBar, bars, tempo, shift, recipe, lead = 8, file } = t;
  const A = a.id, B = b.id;
  const T = tempo === "a" ? a.bpm : tempo === "b" ? b.bpm : (a.bpm + b.bpm) / 2;
  const f = (x) => +x.toFixed(2);
  const swap = Math.max(1, Math.min(bars, t.swapAt ?? Math.floor(bars / 2) + 1));
  const aFrom = Math.max(1, aBar - lead);
  const L = [];
  L.push(`// ${a.name} -> ${b.name}`);
  L.push(`//`);
  L.push(`// Made in the Lab: ${bars} bars of overlap, ${recipeName(recipe)}${shift ? `, ${b.name} shifted ${shift > 0 ? "+" : ""}${shift} semitones` : ""}.`);
  L.push(`// ${A}'s bar ${aBar} meets ${B}'s bar ${bBar}; both play at ${f(T)} BPM through the overlap.`);
  L.push("");
  L.push(header(recipe === "echo" ? ["parallel", "beats"] : ["parallel"], file));
  L.push(importLine(A, a.path, file));
  L.push(importLine(B, b.path, file));
  L.push("");
  L.push("// Rulers: the overlap, in each song's own bars.");
  L.push(`const aOut = ${A}.slice(${A}.bar(${aBar}), ${A}.bar(${aBar + bars}));`);
  L.push(`const bIn = ${B}.slice(${B}.bar(${bBar}), ${B}.bar(${bBar + bars}));`);
  L.push("");
  const out = [`const outgoing = ${A}`];
  if (Math.abs(a.bpm - T) < 0.005) out.push(`  .tempo(${f(T)}, ${A}.bar(${aFrom}))`);
  else out.push(`  .tempo(${f(a.bpm)}, ${A}.bar(${aFrom}))`, `  .tempo(${f(T)}, aOut.start, "linear")        // reach the shared tempo as the overlap begins`);
  const inc = [`const incoming = ${B}`, `  .tempo(${f(T)}, bIn.start)`];
  if (Math.abs(b.bpm - T) >= 0.005) inc.push(`  .tempo(${f(T)}, bIn.end)`, `  .tempo(${f(b.bpm)}, ${B}.bar(${bBar + bars + lead}), "linear")   // back to its own tempo after the overlap`);
  if (shift) inc.push(`  .pitch(${shift})`);
  const R = {
    blend: () => {
      out.push(`  .gain(0, aOut.bar(${swap}))`, `  .gain(-60, aOut.end, "smooth")`);
      inc.push(`  .gain(-60, bIn.start)`, `  .gain(0, bIn.bar(${swap}), "smooth")`);
    },
    "bass-swap": () => {
      out.push(`  .effects({ eq: "eq3" })`, `  .eq.low(-60, aOut.bar(${swap}))            // A's bass out…`, `  .gain(0, aOut.bar(${swap}))`, `  .gain(-60, aOut.end, "smooth")`);
      inc.push(`  .effects({ eq: "eq3" })`, `  .eq.low(-60, bIn.start)`, `  .eq.low(0, bIn.bar(${swap}))               // …B's bass in, on the same bar`, `  .gain(-12, bIn.start)`, `  .gain(0, bIn.bar(${swap}), "smooth")`);
    },
    filter: () => {
      out.push(`  .effects({ sweep: "highpass" })`, `  .sweep.cutoff(20, aOut.start)`, `  .sweep.cutoff(1500, aOut.end, "exp")`, `  .gain(0, aOut.bar(${Math.max(swap, bars - 3)}))`, `  .gain(-60, aOut.end, "smooth")`);
      inc.push(`  .gain(-30, bIn.start)`, `  .gain(0, bIn.bar(${swap}), "smooth")`);
    },
    echo: () => {
      out.push(`  .effects({ echo: { type: "delay", time: beats(1) } })`, `  .echo.mix(0.5, aOut.bar(${swap}))`, `  .echo.feedback(0.6, aOut.bar(${swap}))`, `  .gain(-60, aOut.bar(${Math.min(bars, swap + 1)}), "smooth")   // the echoes ring on after the dry signal stops`);
      inc.push(`  .gain(-60, bIn.start)`, `  .gain(0, bIn.bar(${swap}))`);
    },
    cut: () => {
      out.push(`  .gain(-60, aOut.bar(${swap}))`);
      inc.push(`  .gain(-60, bIn.start)`, `  .gain(0, bIn.bar(${swap}))`);
    },
  };
  R[recipe]?.();
  out[out.length - 1] = withSemicolon(out[out.length - 1]);
  inc[inc.length - 1] = withSemicolon(inc[inc.length - 1]);
  L.push(`// ${a.name} ${aOutDesc(recipe, swap)}`, ...out, "");
  L.push(`// ${b.name} ${bInDesc(recipe, swap)}`, ...inc, "");
  L.push(`// ${lead} bars of ${A} before the overlap, ${lead} of ${B} after it.`);
  L.push(`export default parallel(`);
  L.push(`  outgoing.slice(${A}.bar(${aFrom}), aOut.end),`);
  L.push(`  incoming.slice(bIn.start, ${B}.bar(${bBar + bars + lead})).startAt(aOut.start),`);
  L.push(`);`);
  return L.join("\n") + "\n";
}

/** Put the semicolon before a trailing comment. */
const withSemicolon = (line) => line.replace(/^(.*?)(\s*\/\/.*)?$/, (_, code, c) => code + ";" + (c ?? ""));

function recipeName(r) {
  return { blend: "a long blend", "bass-swap": "a bass swap", filter: "a high-pass sweep out", echo: "an echo out", cut: "a cut on the phrase" }[r] ?? r;
}
const aOutDesc = (r, s) => ({ blend: `fades out over the second half of the overlap.`, "bass-swap": `loses its bass at bar ${s} of the overlap, then fades.`, filter: "is swept away by a high-pass filter.", echo: `echoes out from bar ${s} of the overlap.`, cut: `stops dead at bar ${s} of the overlap.` })[r];
const bInDesc = (r, s) => ({ blend: `fades in, full by bar ${s} of the overlap.`, "bass-swap": `comes in without bass and takes the low end at bar ${s}.`, filter: `comes up underneath, full by bar ${s}.`, echo: `drops in at bar ${s} of the overlap.`, cut: `drops in at bar ${s} of the overlap.` })[r];

/**
 * A skeleton set from the Arc: every song placed against the one before, each incoming song
 * playing at the outgoing song's tempo through the overlap. Transitions are plain crossfades
 * marked TODO, to refine by hand, in the Lab, or by asking a language model.
 */
export function setCode(name, songs, overlapBars = 32, file = `mixes/${name}.ts`) {
  const taken = new Set();
  const ids = songs.map((s) => ident(s.name, taken));
  const f = (x) => +x.toFixed(2);
  const half = Math.floor(overlapBars / 2) + 1;
  const L = [];
  L.push(`// ${name}: planned in the Arc.`, `//`);
  songs.forEach((s, i) => L.push(`//   ${String(i + 1).padStart(2)}. ${s.name} · ${s.bpm.toFixed(1)} BPM · ${s.key} (${s.camelot})`));
  L.push(`//`, `// Each song's last ${overlapBars} bars overlap the next song's first ${overlapBars}. The incoming song plays at the`, `// outgoing song's tempo through the overlap, then returns to its own over the next 16 bars.`, "");
  L.push(header(["parallel"], file));
  songs.forEach((s, i) => L.push(importLine(ids[i], s.path, file)));
  L.push("");
  songs.forEach((s, i) => {
    const id = ids[i], prev = songs[i - 1], next = songs[i + 1];
    L.push(`// ${i + 1}. ${s.name}`);
    if (prev) L.push(`const ${id}In = ${id}.slice(${id}.bar(1), ${id}.bar(${overlapBars + 1}));`);
    if (next) L.push(`const ${id}Out = ${id}.slice(${id}.bar(-${overlapBars}));`);
    const lines = [`const ${id}Deck = ${id}`];
    if (prev) {
      lines.push(`  .tempo(${f(prev.bpm)}, ${id}In.start)`, `  .tempo(${f(prev.bpm)}, ${id}In.end)`, `  .tempo(${f(s.bpm)}, ${id}.bar(${overlapBars + 17}), "linear")`);
      lines.push(`  .gain(-60, ${id}In.start)`, `  .gain(0, ${id}In.bar(${half}), "smooth")      // TODO: transition in`);
    }
    if (next) lines.push(`  .gain(0, ${id}Out.bar(${half}))`, `  .gain(-60, ${id}Out.end, "smooth")      // TODO: transition out`);
    if (lines.length === 1) lines.push(`  .gain(0)`);
    lines[lines.length - 1] = withSemicolon(lines[lines.length - 1]);
    L.push(...lines, "");
  });
  L.push("export default parallel(");
  // startAt() puts a layer's first sample on the marker, so each incoming song is cut at its bar 1
  // (its first real bar line) first; otherwise its lead-in would make it late.
  songs.forEach((s, i) => L.push(i === 0 ? `  ${ids[i]}Deck,` : `  ${ids[i]}Deck.slice(${ids[i]}In.start).startAt(${ids[i - 1]}Out.start),`));
  L.push(");");
  return L.join("\n") + "\n";
}

/** Light syntax colouring for display (not a parser). */
export function highlight(code) {
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
  return code.split("\n").map((line) => {
    const ci = line.indexOf("//");
    const body = ci >= 0 ? line.slice(0, ci) : line, comment = ci >= 0 ? line.slice(ci) : "";
    let h = esc(body)
      .replace(/("[^"]*")/g, '<span class="s">$1</span>')
      .replace(/\b(import|from|export|default|const|type)\b/g, '<span class="k">$1</span>')
      .replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="n">$1</span>')
      .replace(/\.(\w+)\(/g, '.<span class="f">$1</span>(');
    return h + (comment ? `<span class="c">${esc(comment)}</span>` : "");
  }).join("\n");
}
