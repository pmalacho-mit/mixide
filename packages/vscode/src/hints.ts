/**
 * Inlay hints for a mix file (spec section 10): where each marker falls in its song, where each
 * call lands in the mix ("@ 0:42.1"), lengths, tempo stretch and keys. Clicking a time plays from
 * there. Pure: the editor turns these into InlayHints.
 *
 * Plain times are song time (seconds into the song file); "@" times are mix time.
 */
import { callName, mixTimeOfSong, type RunIndex, songName } from "./runs.ts";
import type { PlayRequest, Target } from "./targets.ts";
import { callArgs, callParens, fmtTime, type Lines } from "./text.ts";
import type { Clip, MarkerJSON, NodeJSON } from "./types.ts";

export interface HintPart {
  readonly text: string;
  readonly tooltip?: string;
  /** Play this when the part is clicked. */
  readonly play?: PlayRequest;
}

export interface Hint {
  readonly offset: number;
  readonly parts: readonly HintPart[];
}

export interface HintOptions {
  readonly markers: boolean;
  readonly calls: boolean;
  readonly imports: boolean;
  readonly preRoll: number;
}

/**
 * Where a node's call is in the current text. Positions come from the last run (of the saved
 * file); `mapLine` carries a saved line to the current one, and the call's name is checked, so a
 * hint never lands on the wrong call while the file is being edited.
 */
export function locate(n: NodeJSON, lines: Lines, mapLine: (line: number) => number | undefined): number | undefined {
  const name = callName(n);
  const line = mapLine(n.loc.line);
  if (line === undefined || line < 1 || line > lines.count) return undefined;
  const at = lines.offset(line, n.loc.col);
  if (!name) return at;
  if (name === "import") return /^\s*import\b/.test(lines.lineText(line)) ? at : undefined;
  if (lines.text.startsWith(name, at) && !/[A-Za-z0-9_$]/.test(lines.text[at + name.length] ?? "")) return at;
  // the line was edited: the nearest call of that name on it
  const lt = lines.lineText(line);
  const re = new RegExp(`\\b${name}\\s*[(<]`, "g");
  let best: number | undefined;
  for (let m = re.exec(lt); m; m = re.exec(lt)) if (best === undefined || Math.abs(m.index + 1 - n.loc.col) < Math.abs(best + 1 - n.loc.col)) best = m.index;
  return best === undefined ? undefined : lines.offset(line, best + 1);
}

/** Which arguments of a call hold which marker fields. */
const MARKER_ARGS: Record<string, readonly (readonly [number, string])[]> = {
  slice: [
    [0, "from"],
    [1, "to"],
  ],
  keyframe: [[1, "at"]],
  startAt: [[0, "at"]],
  preview: [
    [1, "from"],
    [2, "to"],
  ],
};

const isMarker = (x: unknown): x is MarkerJSON => !!x && typeof x === "object" && "of" in x && "at" in x;

function pct(x: number): string {
  const v = Math.round(x * 1000) / 10;
  return `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v)} %`;
}

/** Speed (song seconds per mix second) of a clip at mix time t: just after it, or just before at the clip's end. */
function speedAt(c: Clip, t: number): number | undefined {
  const m = c.map;
  const slope = (i: number) => {
    const dx = m[i + 1][0] - m[i][0];
    return dx > 1e-9 ? (m[i + 1][1] - m[i][1]) / dx : undefined;
  };
  for (let i = 0; i + 1 < m.length; i++) if (m[i + 1][0] > t + 1e-6) return slope(i);
  return m.length >= 2 ? slope(m.length - 2) : undefined;
}

/** After a call's ")" when it is on the call's line; for a call over several lines, at the end of its first line. */
function callHintAt(lines: Lines, at: number, close: number): number {
  const line = lines.pos(at).line;
  return lines.pos(close).line === line ? close + 1 : lines.lineEnd(line);
}

export function hintsFor(index: RunIndex, file: string, lines: Lines, mapLine: (line: number) => number | undefined, opts: HintOptions): Hint[] {
  const out: Hint[] = [];
  const text = lines.text;
  const playFrom = (target: Target, t: number): PlayRequest => ({ target, from: Math.max(0, t - opts.preRoll) });
  const targetOf = (p: { kind: "export" | "preview"; name: string }): Target => ({ kind: p.kind, file, name: p.name });
  const songs = index.run.songs;

  // Group the nodes made in this file by call position: a line in a loop or helper runs several times.
  const groups = new Map<string, NodeJSON[]>();
  for (const n of index.run.nodes) {
    if (n.loc.file !== file) continue;
    const k = `${n.loc.line}:${n.loc.col}`;
    const g = groups.get(k);
    if (g) g.push(n);
    else groups.set(k, [n]);
  }

  for (const g of groups.values()) {
    const n = g[0];
    const at = locate(n, lines, mapLine);
    if (at === undefined) continue;

    // ── a song import: its facts at the end of the line ──────────────────────
    if (n.kind === "file") {
      if (!opts.imports) continue;
      const path = String(n.path ?? "");
      const ref = songs[path];
      if (!ref) continue;
      const line = lines.pos(at).line;
      const bars = n.info.bars !== undefined ? ` · ${n.info.bars} bars` : "";
      out.push({
        offset: lines.lineEnd(line),
        parts: [
          { text: `${Math.round(ref.bpm * 10) / 10} BPM · ${ref.key} (${ref.camelot}) · ${fmtTime(ref.seconds, 0)}${bars}`, tooltip: `${songName(path)}, from the analysis cache. Hover the path for more.` },
          { text: " ▶", tooltip: `Ctrl+click (⌘+click on a Mac) to play ${songName(path)} as recorded`, play: { target: { kind: "song", path, hash: ref.hash }, from: 0 } },
        ],
      });
      continue;
    }

    const parens = callParens(text, at);
    if (!parens) continue;

    // ── markers in the arguments: where each falls in its song ────────────────
    if (opts.markers && g.length === 1) {
      const fields = MARKER_ARGS[n.kind];
      if (fields) {
        const args = callArgs(text, parens.open, parens.close);
        for (const [i, field] of fields) {
          const m = n[field];
          const a = args[i];
          if (!a || !isMarker(m) || m.songTime === undefined) continue;
          const of = index.node(m.of);
          const song = of?.songs.length === 1 ? of.songs[0] : undefined;
          const ref = song ? songs[song] : undefined;
          const label = m.label ?? (m.at === "start" ? "start" : m.at === "end" ? "end" : "marker");
          out.push({
            offset: a.end,
            parts: [
              {
                text: fmtTime(m.songTime),
                tooltip: `${label} of ${of?.name ?? (song ? songName(song) : `node ${m.of}`)}: ${fmtTime(m.songTime, 2)} into ${song ? songName(song) : "the song"}. Ctrl+click (⌘+click on a Mac) to hear the song from a little before it.`,
                ...(song && ref ? { play: { target: { kind: "song", path: song, hash: ref.hash }, from: Math.max(0, m.songTime - opts.preRoll) } } : {}),
              },
            ],
          });
        }
      }
    }

    if (!opts.calls) continue;

    // ── the call itself ───────────────────────────────────────────────────────
    const parts: HintPart[] = [];
    if (g.length > 1) {
      const where = g.map((x) => ({ n: x, w: index.where(x.id) })).filter((x) => x.w);
      const lst = where.slice(0, 12).map((x) => `- ${x.n.songs.map(songName).join(", ") || x.n.kind}: @ ${fmtTime(x.w!.t)} in ${x.w!.p.name}`).join("\n");
      parts.push({ text: `×${g.length}`, tooltip: `This call ran ${g.length} times in the last run.${lst ? `\n\n${lst}` : ""}` });
      const firstW = where[0]?.w;
      if (firstW) parts.push({ text: ` @ ${fmtTime(firstW.t)}…`, tooltip: "The first time it plays. Ctrl+click (⌘+click on a Mac) to hear it.", play: playFrom(targetOf(firstW.p), firstW.t) });
      out.push({ offset: callHintAt(lines, at, parens.close), parts });
      continue;
    }

    // a preview: its bookmarked range, which plays it
    if (n.kind === "preview") {
      const pv = index.run.previews.find((x) => x.nodeId === n.id);
      if (pv) {
        const a = pv.from ?? 0;
        const b = pv.to ?? pv.timeline.seconds;
        out.push({ offset: callHintAt(lines, at, parens.close), parts: [{ text: `${fmtTime(a)}–${fmtTime(b)} ▶`, tooltip: `Preview "${pv.name}": ${fmtTime(a, 2)} to ${fmtTime(b, 2)} of what it marks. Ctrl+click (⌘+click on a Mac) to hear it.`, play: { target: { kind: "preview", file, name: pv.name }, from: 0 } }] });
      }
      continue;
    }
    const w = index.where(n.id);
    const len = n.info.bars !== undefined && n.kind !== "keyframe" && n.kind !== "effects" ? `${n.info.bars} bars · ${fmtTime(n.info.seconds)}` : undefined;
    switch (n.kind) {
      case "slice":
      case "repeat":
      case "extend":
      case "stem":
      case "redetect":
      case "double":
      case "half":
        if (len) parts.push({ text: len, tooltip: `${n.name ?? n.kind}: ${n.info.bars} bars, ${fmtTime(n.info.seconds, 2)}${n.info.bpm ? ` at ${Math.round(n.info.bpm * 10) / 10} BPM` : ""}${n.info.key ? `, ${n.info.key}` : ""}` });
        break;
      case "parallel":
      case "serial":
        parts.push({ text: fmtTime(n.info.seconds), tooltip: `${n.name ?? n.kind}: ${fmtTime(n.info.seconds, 2)} long` });
        break;
      case "keyframe": {
        if (n.control === "tempo" && w) {
          const c = index.clips.get(n.id)?.find((x) => x.p === w.p && w.t >= x.clip.start - 1e-6 && w.t <= x.clip.end + 1e-6)?.clip;
          const sp = c ? speedAt(c, w.t) : undefined;
          if (sp !== undefined) {
            const over = Math.abs(sp - 1) > 0.08;
            parts.push({ text: `${pct(sp - 1)}${over ? " ⚠" : ""}`, tooltip: `Plays the song ${Math.abs(Math.round((sp - 1) * 1000) / 10)} % ${sp >= 1 ? "faster" : "slower"} than recorded at this point${over ? ": beyond 8 %, the stretch may be audible" : ""}.` });
          }
        }
        if (n.control === "pitch" && n.info.key) parts.push({ text: `→ ${n.info.key}`, tooltip: `The key after this pitch change: ${n.info.key}` });
        break;
      }
    }
    if (w && n.kind !== "effects") {
      const sep = parts.length ? " " : "";
      parts.push({ text: `${sep}@ ${fmtTime(w.t)}`, tooltip: `${n.kind === "keyframe" ? "Takes effect" : "Starts"} at ${fmtTime(w.t, 2)} in ${w.p.kind === "export" ? (w.p.name === "default" ? "the default export" : `export ${w.p.name}`) : `preview "${w.p.name}"`}. Ctrl+click (⌘+click on a Mac) to hear it from ${opts.preRoll} s before.`, play: playFrom(targetOf(w.p), w.t) });
    } else if (n.kind !== "effects" && n.kind !== "keyframe" && (n.kind === "slice" || n.name)) {
      parts.push({ text: `${parts.length ? " " : ""}▶`, tooltip: `Not in any export or preview. Ctrl+click (⌘+click on a Mac) to hear ${n.name ?? "it"} on its own.`, play: { target: { kind: "node", file, nodeId: n.id, label: n.name ?? n.kind }, from: 0 } });
    } else if (n.kind === "keyframe" && !index.played(n.id)) {
      parts.push({ text: `${parts.length ? " " : ""}not played`, tooltip: "This keyframe is on something that no export or preview plays." });
    }
    if (parts.length) out.push({ offset: callHintAt(lines, at, parens.close), parts });
  }
  return out.sort((a, b) => a.offset - b.offset);
}

/** Exported for tests: the song time to mix time inverse used by markerWhere. */
export { mixTimeOfSong };
