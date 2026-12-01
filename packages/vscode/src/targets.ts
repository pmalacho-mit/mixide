/** What can be played, as the commands, lenses, hints and the player pass it around. Pure. */

export type Target =
  /** An export or a preview of a mix file, by name. */
  | { readonly kind: "export" | "preview"; readonly file: string; readonly name: string }
  /** Any node of a mix file (a ruler, an intermediate step), resolved on its own. */
  | { readonly kind: "node"; readonly file: string; readonly nodeId: number; readonly label?: string }
  /** A song as recorded: the analysis cache's decoded audio. */
  | { readonly kind: "song"; readonly path: string; readonly hash: string };

export interface PlayRequest {
  readonly target: Target;
  /** Seconds into the target to start from. */
  readonly from?: number;
}

export function sameTarget(a: Target | undefined, b: Target | undefined): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "song") return a.hash === (b as typeof a).hash;
  if (a.kind === "node") return a.file === (b as typeof a).file && a.nodeId === (b as typeof a).nodeId;
  return a.file === (b as typeof a).file && a.name === (b as typeof a).name;
}

export function targetLabel(t: Target): string {
  const short = (f: string) => f.split("/").pop()!.replace(/\.ts$/, "");
  switch (t.kind) {
    case "export":
      return `${short(t.file)} · ${t.name === "default" ? "default export" : t.name}`;
    case "preview":
      return `${short(t.file)} · preview "${t.name}"`;
    case "node":
      return `${short(t.file)} · ${t.label ?? `node ${t.nodeId}`}`;
    case "song":
      return t.path.split("/").pop()!.replace(/\.[^.]+$/, "");
  }
}
