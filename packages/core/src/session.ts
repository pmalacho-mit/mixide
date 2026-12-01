/**
 * One run of a mix file: every node created (reachable or not), the preview() bookmarks, and
 * diagnostics. The engine resets it before each run.
 */
import type { Loc, SourceNode } from "./api.ts";
import type { Diagnostic } from "./resolved.ts";

export interface NodeRecord {
  readonly node: SourceNode;
  /** The Source or Mix this node describes. */
  readonly value: object;
}

export interface PreviewRecord {
  readonly name: string;
  readonly nodeId: number;
  readonly loc: Loc;
  readonly value: object;
  /** The bookmarked range, in seconds from the previewed value's start. */
  readonly from?: number;
  readonly to?: number;
}

export class Session {
  readonly nodes: NodeRecord[] = [];
  readonly byId = new Map<number, NodeRecord>();
  readonly previews: PreviewRecord[] = [];
  readonly diagnostics: Diagnostic[] = [];
  /** Every node object created in this run, to tell them apart from look-alikes. */
  readonly nodeObjects = new WeakSet<object>();
  nextId = 1;

  register(node: SourceNode, value: object): void {
    const rec = { node, value };
    this.nodes.push(rec);
    this.byId.set(node.id, rec);
    this.nodeObjects.add(node);
  }
}

export let session = new Session();

export function resetSession(): Session {
  session = new Session();
  return session;
}
