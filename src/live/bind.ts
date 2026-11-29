import * as Y from "yjs";
import type { AppNode, Board, Look, NoteEdge } from "../types";
import { edgeFields, edgesOf, isGhostEdge, isGhostNode, makeEntry, metaOf, nextOrd, nodeFields, nodesOf, readFields, readLook, docToBoard, toEdge, toNode, writeFields, type Fields } from "./doc";

/** Transaction origins: what Ctrl+Z may undo (both), and what "Undo" on an assistant turn undoes (AI only). */
export const LOCAL = { who: "me" };
export const AI = { who: "ai" };

export interface Host {
  get(): Board;
  set(b: Board): void;
  /** something in the board's look (card width, font, text size) changed */
  onLook(l: Look): void;
  onUndoState(canUndo: boolean, canRedo: boolean): void;
  /** a change was put back because this account may only view the board */
  onRefused(): void;
  canEdit(): boolean;
}

type Seen<T> = { ref: T; f: Fields };

/**
 * Keeps a board in the app and its Yjs document the same, in both directions, without the app's actions knowing:
 * after every change of the board it compares each card / frame / link with the copy both sides last agreed on
 * (`seen`) and writes only the fields that differ; remote changes are merged field by field into the board.
 */
export class Binding {
  readonly undo: Y.UndoManager;
  /** tracks only what the assistant did since the last `startAI` */
  readonly aiUndo: Y.UndoManager;
  private nodes = new Map<string, Seen<AppNode>>();
  private edges = new Map<string, Seen<NoteEdge>>();
  private name = "";
  private lookKey = "";
  private holding = false;
  private applying = false;
  private dead = false;
  private settleUntil = 0;
  private settleTimer: ReturnType<typeof setTimeout> | undefined;
  private off: () => void;

  constructor(readonly doc: Y.Doc, readonly id: string, private host: Host) {
    const scope = [nodesOf(doc), edgesOf(doc)];
    this.undo = new Y.UndoManager(scope, { trackedOrigins: new Set([LOCAL, AI]), captureTimeout: 400 });
    this.aiUndo = new Y.UndoManager(scope, { trackedOrigins: new Set([AI]), captureTimeout: 1e9 });
    this.undo.addTrackedOrigin(this.aiUndo); // undoing an assistant turn can itself be undone
    const st = () => this.host.onUndoState(this.undo.undoStack.length > 0, this.undo.redoStack.length > 0);
    for (const ev of ["stack-item-added", "stack-item-popped", "stack-cleared"] as const) this.undo.on(ev, st);
    const onTx = (tx: Y.Transaction) => {
      if (this.dead || tx.origin === LOCAL || tx.origin === AI) return;
      this.pull(tx);
    };
    doc.on("afterTransaction", onTx);
    this.off = () => doc.off("afterTransaction", onTx);
  }

  /** The board as the document has it now; from here on both are kept in step. `extra`: private suggestions to put back. */
  start(): Board {
    const b = docToBoard(this.doc, this.id);
    for (const n of b.nodes) this.nodes.set(n.id, { ref: n, f: nodeFields(n) });
    for (const e of b.edges) this.edges.set(e.id, { ref: e, f: edgeFields(e) });
    this.name = b.name;
    this.lookKey = JSON.stringify(b.look);
    return b;
  }

  stop() {
    this.holding = false;
    this.flush();
    this.dead = true;
    clearTimeout(this.settleTimer);
    this.off();
    this.undo.destroy();
    this.aiUndo.destroy();
  }

  /** While something is dragged its positions stay local; they are written when it is dropped. */
  hold(on: boolean) {
    if (this.holding === on) return;
    this.holding = on;
    if (!on) this.flush();
  }
  get held() { return this.holding; }

  /** positions that differ from what others see (during a drag), to show the drag to them */
  moving(): Record<string, [number, number]> {
    const out: Record<string, [number, number]> = {};
    for (const n of this.host.get().nodes) {
      const s = this.nodes.get(n.id);
      if (!s || s.ref === n) continue;
      const p = s.f.pos as [number, number];
      if (Math.abs(p[0] - n.position.x) > 0.5 || Math.abs(p[1] - n.position.y) > 0.5) out[n.id] = [Math.round(n.position.x), Math.round(n.position.y)];
    }
    return out;
  }

  /** Board changed in the app: write what differs. */
  flush(origin: object = LOCAL) {
    if (this.dead || this.applying || this.holding) return;
    const b = this.host.get();
    if (b.id !== this.id) return;
    const todo: ((ns: ReturnType<typeof nodesOf>, es: ReturnType<typeof edgesOf>, meta: Y.Map<unknown>) => void)[] = [];
    const live = new Set<string>();
    for (const n of b.nodes) {
      if (isGhostNode(n)) continue; // suggestions stay here until accepted
      live.add(n.id);
      const s = this.nodes.get(n.id);
      if (s?.ref === n) continue;
      if (s && s.ref.data === n.data && s.ref.position === n.position && s.ref.width === n.width && s.ref.height === n.height) { s.ref = n; continue; }
      const f = nodeFields(n);
      if (s && JSON.stringify(s.f) === JSON.stringify(f)) { s.ref = n; continue; }
      todo.push((ns) => {
        const m = ns.get(n.id);
        if (m) writeFields(m, s?.f ?? null, f); else ns.set(n.id, makeEntry(f, nextOrd(n)));
        this.nodes.set(n.id, { ref: n, f });
      });
    }
    for (const id of this.nodes.keys()) if (!live.has(id)) todo.push((ns) => { ns.delete(id); this.nodes.delete(id); });
    const liveE = new Set<string>();
    for (const e of b.edges) {
      // a link waits until both its ends are real
      if (isGhostEdge(e) || !live.has(e.source) || !live.has(e.target)) continue;
      liveE.add(e.id);
      const s = this.edges.get(e.id);
      if (s?.ref === e) continue;
      const f = edgeFields(e);
      if (s && JSON.stringify(s.f) === JSON.stringify(f)) { s.ref = e; continue; }
      todo.push((_ns, es) => {
        const m = es.get(e.id);
        if (m) writeFields(m, s?.f ?? null, f); else es.set(e.id, makeEntry(f, nextOrd()));
        this.edges.set(e.id, { ref: e, f });
      });
    }
    for (const id of this.edges.keys()) if (!liveE.has(id)) todo.push((_ns, es) => { es.delete(id); this.edges.delete(id); });
    if (b.name !== this.name) todo.push((_n, _e, meta) => { meta.set("name", b.name); this.name = b.name; });
    const lk = JSON.stringify(b.look);
    if (b.look && lk !== this.lookKey) todo.push((_n, _e, meta) => { meta.set("look", b.look); this.lookKey = lk; });
    if (!todo.length) return;
    if (!this.host.canEdit()) { this.revert(); this.host.onRefused(); return; }
    const ns = nodesOf(this.doc), es = edgesOf(this.doc), meta = metaOf(this.doc);
    this.doc.transact(() => { for (const t of todo) t(ns, es, meta); }, origin);
  }

  /** Put the board back to what the document says (a viewer's stray edit). */
  private revert() {
    const cur = this.host.get();
    const oldN = new Map(cur.nodes.map((n) => [n.id, n])), oldE = new Map(cur.edges.map((e) => [e.id, e]));
    const b = docToBoard(this.doc, this.id);
    const nodes = b.nodes.map((n) => toNode(n.id, nodeFields(n), oldN.get(n.id)) ?? n);
    const edges = b.edges.map((e) => toEdge(e.id, edgeFields(e), oldE.get(e.id)) ?? e);
    this.nodes = new Map(nodes.map((n) => [n.id, { ref: n, f: nodeFields(n) }]));
    this.edges = new Map(edges.map((e) => [e.id, { ref: e, f: edgeFields(e) }]));
    this.name = b.name;
    this.lookKey = JSON.stringify(b.look);
    this.put({ ...cur, name: b.name, nodes, edges, look: b.look });
    this.host.onLook(b.look!);
  }

  private put(b: Board) {
    this.applying = true;
    try { this.host.set(b); } finally { this.applying = false; }
  }

  /** The document changed under us (someone else, or an undo): merge just what changed into the board. */
  private pull(tx: Y.Transaction) {
    const cur = this.host.get();
    if (cur.id !== this.id) return;
    const ns = nodesOf(this.doc), es = edgesOf(this.doc), meta = metaOf(this.doc);
    const nIds = new Set<string>(), eIds = new Set<string>();
    let metaChanged = false;
    const keyIn = (type: Y.AbstractType<unknown>, root: Y.Map<Y.Map<unknown>>): string | null => {
      for (let t: Y.AbstractType<unknown> | null = type; t; ) {
        const item: Y.Item | null = (t as unknown as { _item: Y.Item | null })._item;
        if (!item) return null;
        const parent = item.parent as Y.AbstractType<unknown>;
        if (parent === (root as unknown)) return item.parentSub;
        t = parent;
      }
      return null;
    };
    for (const [type, keys] of tx.changed) {
      const t = type as unknown as Y.AbstractType<unknown>;
      if (t === (ns as unknown)) for (const k of keys) { if (k) nIds.add(k); }
      else if (t === (es as unknown)) for (const k of keys) { if (k) eIds.add(k); }
      else if (t === (meta as unknown)) metaChanged = true;
      else {
        const k = keyIn(t, ns);
        if (k) nIds.add(k);
        else { const e = keyIn(t, es); if (e) eIds.add(e); }
      }
    }
    if (!nIds.size && !eIds.size && !metaChanged) return;

    let nodes = cur.nodes, edges = cur.edges;
    if (nIds.size) {
      const out: AppNode[] = [];
      const has = new Set<string>();
      for (const n of cur.nodes) {
        has.add(n.id);
        if (!nIds.has(n.id)) { out.push(n); continue; }
        const m = ns.get(n.id);
        if (!m) { this.nodes.delete(n.id); if (isGhostNode(n)) out.push(n); continue; } // deleted there
        const nn = this.mergeNode(n, readFields(m));
        if (nn) out.push(nn);
      }
      const added = [...nIds].filter((id) => !has.has(id) && ns.has(id));
      if (added.length) {
        for (const id of added) {
          const f = readFields(ns.get(id)!);
          const n = toNode(id, f);
          if (!n) continue;
          this.nodes.set(id, { ref: n, f: nodeFields(n) });
          out.push(n);
        }
        // back in drawing order (undoing a delete puts things where they were)
        const ord = (id: string) => { const o = ns.get(id)?.get("ord"); return typeof o === "number" ? o : Infinity; };
        out.sort((a, b) => ord(a.id) - ord(b.id) || 0);
      }
      nodes = out;
    }
    const alive = new Set(nodes.map((n) => n.id));
    if (eIds.size || nIds.size) {
      const out: NoteEdge[] = [];
      const has = new Set<string>();
      for (const e of edges) {
        has.add(e.id);
        if (isGhostEdge(e)) { if (alive.has(e.source) && alive.has(e.target)) out.push(e); continue; }
        if (!alive.has(e.source) || !alive.has(e.target)) { this.edges.delete(e.id); continue; } // its card is gone (the link stays in the document, unseen, in case the card comes back)
        if (!eIds.has(e.id)) { out.push(e); continue; }
        const m = es.get(e.id);
        if (!m) { this.edges.delete(e.id); continue; }
        const f = readFields(m);
        const s = this.edges.get(e.id);
        const ne = toEdge(e.id, merged(s?.f, edgeFields(e), f), e);
        if (!ne) continue;
        const agreed = toEdge(e.id, f, e) ?? ne;
        this.edges.set(e.id, { ref: ne, f: edgeFields(agreed) });
        if (JSON.stringify(edgeFields(ne)) !== JSON.stringify(edgeFields(agreed))) this.edges.get(e.id)!.ref = agreed;
        out.push(ne);
      }
      // new links, and links whose card came back
      const want = nIds.size ? [...es.keys()] : [...eIds];
      for (const id of want) {
        if (has.has(id) && this.edges.has(id)) continue;
        const m = es.get(id);
        if (!m || out.some((e) => e.id === id)) continue;
        if (!eIds.has(id) && !nIds.has(String(m.get("s"))) && !nIds.has(String(m.get("t")))) continue;
        const e = toEdge(id, readFields(m));
        if (!e || !alive.has(e.source) || !alive.has(e.target)) continue;
        this.edges.set(id, { ref: e, f: edgeFields(e) });
        out.push(e);
      }
      edges = out;
    }
    let name = cur.name, look = cur.look;
    if (metaChanged) {
      const nm = String(meta.get("name") ?? "");
      if (nm !== this.name) { name = nm; this.name = nm; }
      const l = readLook(this.doc), k = JSON.stringify(l);
      if (k !== this.lookKey) { this.lookKey = k; look = l; }
    }
    this.put({ ...cur, name, look, nodes, edges });
    if (look !== cur.look && look) this.host.onLook(look);
  }

  /** local changes not written yet (a drag in progress) win over the incoming ones, field by field */
  private mergeNode(n: AppNode, f: Fields): AppNode | null {
    const s = this.nodes.get(n.id);
    const agreed = toNode(n.id, f, n);
    if (!agreed) return null;
    const af = nodeFields(agreed);
    const mine = s && s.ref !== n ? nodeFields(n) : null;
    const mf = mine && s ? merged(s.f, mine, af) : af;
    const out = JSON.stringify(mf) === JSON.stringify(af) ? agreed : toNode(n.id, mf, n);
    if (!out) return null;
    this.nodes.set(n.id, { ref: out === agreed ? out : agreed, f: af });
    return out;
  }

  // ---- undo ----
  /** One undo step for an action and its follow-up passes. */
  settle(ms: number) {
    this.flush();
    const until = Date.now() + ms;
    if (until <= this.settleUntil) return; // inside a longer one
    if (Date.now() >= this.settleUntil) this.undo.stopCapturing();
    this.undo.captureTimeout = 1e9;
    this.arm(until);
  }
  /** the action is over: its step closes after `ms` (its follow-up passes still belong to it) */
  settleEnd(ms: number) { this.flush(); if (Date.now() < this.settleUntil) this.arm(Date.now() + ms); }
  private arm(until: number) {
    this.settleUntil = until;
    clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => { this.flush(); this.endSettle(); }, Math.max(0, until - Date.now()));
  }
  private endSettle() {
    clearTimeout(this.settleTimer);
    this.settleUntil = 0;
    this.undo.captureTimeout = 400;
    this.undo.stopCapturing();
  }
  step(dir: -1 | 1) {
    this.flush();
    this.endSettle();
    if (dir < 0) this.undo.undo(); else this.undo.redo();
    this.undo.stopCapturing();
  }
  startAI() { this.flush(); this.aiUndo.clear(); }
  undoAI() { this.flush(); while (this.aiUndo.undoStack.length) if (!this.aiUndo.undo()) break; }
}

function merged(was: Fields | undefined, mine: Fields, theirs: Fields): Fields {
  if (!was) return theirs;
  const out: Fields = { ...theirs };
  for (const k of new Set([...Object.keys(was), ...Object.keys(mine)])) {
    if (JSON.stringify(was[k]) === JSON.stringify(mine[k])) continue;
    if (mine[k] === undefined) delete out[k]; else out[k] = mine[k];
  }
  return out;
}
