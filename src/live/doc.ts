import * as Y from "yjs";
import type { AppNode, Board, CardNodeT, FrameNodeT, Look, NoteEdge } from "../types";
import { diff } from "./text";

/**
 * A board as a Yjs document, shared by the app and the sync server (sync/). One place decides what is synced:
 *   meta   name, look (card width, text size, font), epoch (which life of the document this is), v (format)
 *   nodes  id -> { t, pos: [x, y], w, h, ord, d:<data field>..., title/bullets as Y.Text }
 *   edges  id -> { s, t, label, ord, d:<data field>... }
 * Left out on purpose: selection, dragging, measured sizes, focus, and AI suggestions (private until accepted).
 */
export const DOC_VERSION = 1;

/** data fields that never leave this device */
const LOCAL_DATA = new Set(["focus", "ghost", "proposal", "del", "st", "so", "to", "ay", "ax"]);
const TEXT = new Set(["title", "bullets"]);
const ARROW = { type: "arrowclosed", color: "#7b8494" };

type Map_ = Y.Map<unknown>;
export const metaOf = (d: Y.Doc) => d.getMap("meta") as Map_;
export const nodesOf = (d: Y.Doc) => d.getMap("nodes") as Y.Map<Map_>;
export const edgesOf = (d: Y.Doc) => d.getMap("edges") as Y.Map<Map_>;

const same = (a: unknown, b: unknown): boolean => a === b || (typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));
const num = (n: unknown, def = 0) => (typeof n === "number" && Number.isFinite(n) ? n : def);
const r1 = (n: number) => Math.round(n * 10) / 10;

/** everything about a node that is synced, flat: the unit that is compared and written */
export type Fields = Record<string, unknown>;

export function nodeFields(n: AppNode): Fields {
  const f: Fields = { t: n.type, pos: [r1(num(n.position?.x)), r1(num(n.position?.y))] };
  if (typeof n.width === "number") f.w = r1(n.width);
  if (n.type === "frame" && typeof n.height === "number") f.h = r1(n.height);
  for (const [k, v] of Object.entries(n.data ?? {})) {
    if (LOCAL_DATA.has(k) || v === undefined) continue;
    if (TEXT.has(k)) f[k] = String(v ?? "");
    else f["d:" + k] = v;
  }
  f.title ??= "";
  if (n.type === "card") f.bullets ??= "";
  return f;
}
export function edgeFields(e: NoteEdge): Fields {
  const f: Fields = { s: e.source, t: e.target, label: typeof e.label === "string" ? e.label : "" };
  for (const [k, v] of Object.entries(e.data ?? {})) if (!LOCAL_DATA.has(k) && v !== undefined) f["d:" + k] = v;
  if (!e.markerEnd) f.plain = true;
  return f;
}

export const isGhostNode = (n: AppNode) => !!n.data?.ghost;
export const isGhostEdge = (e: NoteEdge) => !!e.data?.ghost;

/** Write the fields that differ between `was` (what both sides last agreed on) and `now`. */
export function writeFields(m: Map_, was: Fields | null, now: Fields) {
  for (const k of new Set([...Object.keys(was ?? {}), ...Object.keys(now)])) {
    const a = was?.[k], b = now[k];
    if (was && same(a, b)) continue;
    if (TEXT.has(k)) {
      const t = m.get(k);
      if (t instanceof Y.Text) {
        const h = diff(t.toString(), String(b ?? ""));
        if (h) { if (h.del) t.delete(h.at, h.del); if (h.ins) t.insert(h.at, h.ins); }
      } else m.set(k, new Y.Text(String(b ?? "")));
    } else if (b === undefined) m.delete(k);
    else m.set(k, b);
  }
}

export function makeEntry(f: Fields, ord: number): Map_ {
  const m = new Y.Map<unknown>();
  for (const [k, v] of Object.entries(f)) if (v !== undefined) m.set(k, TEXT.has(k) ? new Y.Text(String(v)) : v);
  m.set("ord", ord);
  return m;
}

/** New things go on top (cards, links) or to the back (frames), in the order they were made. */
let lastOrd = 0;
export const nextOrd = (n?: { type?: string }) => {
  lastOrd = Math.max(lastOrd + 1, Date.now());
  return n?.type === "frame" ? -lastOrd : lastOrd;
};

const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));

export function readFields(m: Map_): Fields {
  const f: Fields = {};
  m.forEach((v, k) => { if (k !== "ord") f[k] = v instanceof Y.Text ? v.toString() : v; });
  return f;
}

/** Build a node from its fields, keeping what is private to this device (selection, measured size, suggestions) from `old`. */
export function toNode(id: string, f: Fields, old?: AppNode): AppNode | null {
  if (f.t !== "card" && f.t !== "frame") return null;
  const pos = Array.isArray(f.pos) ? f.pos : [0, 0];
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f)) if (k.startsWith("d:")) data[k.slice(2)] = v;
  data.title = str(f.title);
  if (f.t === "card") { data.bullets = str(f.bullets); data.kind ??= "idea"; } else data.color ??= 0;
  for (const k of LOCAL_DATA) {
    const v = (old?.data as Record<string, unknown> | undefined)?.[k];
    if (v !== undefined && k !== "ghost") data[k] = v;
  }
  const base: Record<string, unknown> = { ...(old ?? {}), id, type: f.t, position: { x: num(pos[0]), y: num(pos[1]) }, data };
  if (typeof f.w === "number") base.width = f.w; else delete base.width;
  if (f.t === "frame") {
    base.height = num(f.h, 300);
    base.zIndex = -1;
  } else if (old && old.type === "card" && old.data.bullets !== data.bullets) delete base.height;
  return base as AppNode as CardNodeT | FrameNodeT;
}

export function toEdge(id: string, f: Fields, old?: NoteEdge): NoteEdge | null {
  if (typeof f.s !== "string" || typeof f.t !== "string") return null;
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f)) if (k.startsWith("d:")) data[k.slice(2)] = v;
  if (old?.data?.del !== undefined) data.del = old.data.del;
  const e: Record<string, unknown> = { ...(old ?? {}), id, source: f.s, target: f.t, label: str(f.label) || undefined, data };
  if (f.plain) delete e.markerEnd; else e.markerEnd = old?.markerEnd ?? ARROW;
  if (e.className === "edge-ghost") delete e.className;
  return e as NoteEdge;
}

const byOrd = (m: Y.Map<Map_>) => [...m.entries()].sort(([ia, a], [ib, b]) => num(a.get("ord")) - num(b.get("ord")) || (ia < ib ? -1 : 1));

export function readLook(d: Y.Doc): Look {
  const l = (metaOf(d).get("look") ?? {}) as Partial<Look>;
  const font = l.font === "serif" || l.font === "mono" ? l.font : "sans";
  return { cardW: Math.max(200, Math.min(900, num(l.cardW, 480))), fs: Math.max(0.7, Math.min(1.8, num(l.fs, 1))), font };
}

/** The document as a plain board. Links whose card is gone are left out. */
export function docToBoard(d: Y.Doc, id: string): Board {
  const nodes: AppNode[] = [];
  for (const [nid, m] of byOrd(nodesOf(d))) {
    const n = m instanceof Y.Map ? toNode(nid, readFields(m)) : null;
    if (n) nodes.push(n);
  }
  const have = new Set(nodes.map((n) => n.id));
  const edges: NoteEdge[] = [];
  for (const [eid, m] of byOrd(edgesOf(d))) {
    const e = m instanceof Y.Map ? toEdge(eid, readFields(m)) : null;
    if (e && have.has(e.source) && have.has(e.target)) edges.push(e);
  }
  return { id, name: str(metaOf(d).get("name")), nodes, edges, look: readLook(d), updatedAt: Date.now() };
}

/** Fill an empty document from a plain board (the server does this once, the first time a board is opened live). */
export function seedDoc(d: Y.Doc, b: Partial<Board>, epoch: string) {
  d.transact(() => {
    const meta = metaOf(d);
    meta.set("v", DOC_VERSION);
    meta.set("epoch", epoch);
    meta.set("name", str(b.name));
    if (b.look) meta.set("look", b.look);
    const nodes = nodesOf(d), edges = edgesOf(d);
    const list = (Array.isArray(b.nodes) ? b.nodes : []).filter((n) => n && typeof n.id === "string" && (n.type === "card" || n.type === "frame") && n.data && !isGhostNode(n));
    // array order is drawing order: keep it, behind anything added later
    list.forEach((n, i) => nodes.set(n.id, makeEntry(nodeFields(n), i - list.length)));
    const have = new Set(list.map((n) => n.id));
    const es = (Array.isArray(b.edges) ? b.edges : []).filter((e) => e && typeof e.id === "string" && have.has(e.source) && have.has(e.target) && !isGhostEdge(e));
    es.forEach((e, i) => edges.set(e.id, makeEntry(edgeFields(e), i - es.length)));
  });
}

export const isSeeded = (d: Y.Doc) => metaOf(d).has("epoch");
