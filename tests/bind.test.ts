import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { AI, Binding, type Host } from "../src/live/bind";
import { docToBoard, edgeFields, nodeFields, seedDoc } from "../src/live/doc";
import { sampleBoard } from "../src/sample";
import { guideBoard } from "../src/guide";
import type { AppNode, Board, NoteEdge } from "../src/types";

const card = (id: string, x = 0, y = 0, title = id, bullets = ""): AppNode => ({ id, type: "card", position: { x, y }, data: { title, bullets, kind: "idea" } });
const edge = (id: string, source: string, target: string): NoteEdge => ({ id, source, target, markerEnd: { type: "arrowclosed" as never }, data: { ghost: false } });

/** one person: a board as the store holds it, a document, and a wire with updates still under way */
class Peer {
  doc = new Y.Doc();
  board!: Board;
  bind!: Binding;
  out: Uint8Array[] = [];
  edit = true;
  refused = 0;
  constructor(readonly name: string, seed: Uint8Array) {
    Y.applyUpdate(this.doc, seed);
    const host: Host = {
      get: () => this.board, set: (b) => { this.board = b; }, onLook() {}, onUndoState() {}, onRefused: () => { this.refused++; }, canEdit: () => this.edit,
    };
    this.bind = new Binding(this.doc, "b", host);
    this.board = this.bind.start();
    this.doc.on("update", (u: Uint8Array, origin: unknown) => { if (origin !== "net") this.out.push(u); });
  }
  change(fn: (b: Board) => Board, origin?: object) { this.board = fn(this.board); this.bind.flush(origin); }
  node(id: string) { return this.board.nodes.find((n) => n.id === id)!; }
  patch(id: string, p: Partial<AppNode> | ((n: AppNode) => Partial<AppNode>)) {
    this.change((b) => ({ ...b, nodes: b.nodes.map((n) => (n.id === id ? ({ ...n, ...(typeof p === "function" ? p(n) : p) } as AppNode) : n)) }));
  }
  data(id: string, d: Record<string, unknown>) { this.patch(id, (n) => ({ data: { ...n.data, ...d } }) as never); }
  take(u: Uint8Array) { this.bind.flush(); Y.applyUpdate(this.doc, u, "net"); }
}
const seed = (nodes: AppNode[], edges: NoteEdge[] = []) => { const d = new Y.Doc(); seedDoc(d, { name: "Board", nodes, edges }, "e1"); return Y.encodeStateAsUpdate(d); };
const deliver = (from: Peer, to: Peer[]) => { for (const u of from.out.splice(0)) for (const p of to) p.take(u); };
const sync = (...ps: Peer[]) => { for (let i = 0; i < 4; i++) for (const p of ps) deliver(p, ps.filter((q) => q !== p)); };
const shape = (b: Board) => ({
  name: b.name,
  nodes: Object.fromEntries(b.nodes.filter((n) => !n.data.ghost).map((n) => [n.id, nodeFields(n)])),
  edges: Object.fromEntries(b.edges.filter((e) => !e.data?.ghost).map((e) => [e.id, edgeFields(e)])),
});
const agree = (...ps: Peer[]) => {
  for (const p of ps) {
    expect(shape(p.board)).toEqual(shape(docToBoard(p.doc, "b")));
    expect(shape(p.board)).toEqual(shape(ps[0].board));
  }
};

test("a board survives the round trip", () => {
  for (const src of [sampleBoard(), guideBoard()]) {
    const d = new Y.Doc();
    seedDoc(d, { name: "X", ...src } as Board, "e");
    const b = docToBoard(d, "b");
    expect(b.nodes.map((n) => n.id)).toEqual(src.nodes.map((n) => n.id));
    expect(b.nodes.map(nodeFields)).toEqual(src.nodes.map(nodeFields));
    expect(b.edges.map(edgeFields)).toEqual(src.edges.map(edgeFields));
    expect(b.edges.every((e, i) => !!e.markerEnd === !!src.edges[i].markerEnd)).toBe(true);
  }
});

describe("two people", () => {
  const two = (nodes = [card("a"), card("b", 500)], edges: NoteEdge[] = []) => { const s = seed(nodes, edges); return [new Peer("A", s), new Peer("B", s)] as const; };

  test("different fields of one card both survive", () => {
    const [A, B] = two();
    A.patch("a", { position: { x: 99, y: 5 } });
    B.data("a", { title: "new title", kind: "risk" });
    sync(A, B); agree(A, B);
    expect(A.node("a").position).toEqual({ x: 99, y: 5 });
    expect(A.node("a").data.title).toBe("new title");
  });
  test("typing in the same notes merges", () => {
    const [A, B] = two([card("a", 0, 0, "t", "hello world")]);
    A.data("a", { bullets: "hello brave world" });
    B.data("a", { bullets: "hello world!" });
    sync(A, B); agree(A, B);
    expect((A.node("a").data as { bullets: string }).bullets).toBe("hello brave world!");
  });
  test("selection and measuring are private and cost nothing", () => {
    const [A, B] = two();
    A.patch("a", { selected: true, measured: { width: 480, height: 90 } } as never);
    expect(A.out.length).toBe(0);
    B.patch("a", { position: { x: 7, y: 7 } });
    sync(A, B);
    expect(A.node("a").selected).toBe(true);
    expect(A.node("a").measured).toBeTruthy();
    expect(B.node("a").selected).toBeFalsy();
    expect(A.node("a").position.x).toBe(7);
  });
  test("a card deleted while someone edits it, and its links", () => {
    const [A, B] = two([card("a"), card("b")], [edge("e", "a", "b")]);
    A.change((b) => ({ ...b, nodes: b.nodes.filter((n) => n.id !== "a"), edges: [] }));
    B.data("a", { title: "still typing" });
    sync(A, B); agree(A, B);
    expect(B.node("a")).toBeUndefined();
    expect(B.board.edges.length).toBe(0);
    A.bind.step(-1);
    sync(A, B); agree(A, B);
    expect(B.node("a")).toBeTruthy();
    expect(B.board.edges.length).toBe(1);
  });
  test("a link to a card someone else deleted is not shown", () => {
    const [A, B] = two();
    A.change((b) => ({ ...b, nodes: b.nodes.filter((n) => n.id !== "b") }));
    B.change((b) => ({ ...b, edges: [...b.edges, edge("n", "a", "b")] }));
    sync(A, B); agree(A, B);
    expect(A.board.edges.length).toBe(0);
    A.bind.step(-1);
    sync(A, B); agree(A, B);
    expect(A.board.edges.length).toBe(1);
  });
  test("undo takes back only my own changes", () => {
    const [A, B] = two();
    A.patch("a", { position: { x: 10, y: 0 } });
    sync(A, B);
    B.patch("b", { position: { x: 20, y: 0 } });
    B.data("a", { title: "from B" });
    sync(A, B);
    A.bind.step(-1);
    sync(A, B); agree(A, B);
    expect(A.node("a").position.x).toBe(0);
    expect(A.node("a").data.title).toBe("from B");
    expect(A.node("b").position.x).toBe(20);
    A.bind.step(1);
    sync(A, B); agree(A, B);
    expect(B.node("a").position.x).toBe(10);
  });
  test("undoing an assistant turn leaves my edits and theirs", () => {
    const [A, B] = two();
    A.bind.startAI();
    A.change((b) => ({ ...b, nodes: [...b.nodes, card("ai1")] }), AI);
    A.patch("a", { position: { x: 33, y: 0 } });
    A.change((b) => ({ ...b, nodes: [...b.nodes.map((n) => (n.id === "b" ? ({ ...n, data: { ...n.data, title: "AI title" } } as AppNode) : n)), card("ai2")] }), AI);
    sync(A, B);
    B.data("a", { title: "B was here" });
    sync(A, B);
    A.bind.undoAI();
    sync(A, B); agree(A, B);
    expect(A.board.nodes.map((n) => n.id)).toEqual(["a", "b"]);
    expect(A.node("b").data.title).toBe("b");
    expect(A.node("a").position.x).toBe(33);
    expect(A.node("a").data.title).toBe("B was here");
  });
  test("a drag stays here until dropped; what others change meanwhile comes through", () => {
    const [A, B] = two();
    A.bind.hold(true);
    A.patch("a", { position: { x: 50, y: 50 }, dragging: true } as never);
    expect(A.out.length).toBe(0);
    expect(A.bind.moving()).toEqual({ a: [50, 50] });
    B.data("a", { title: "renamed" });
    B.patch("a", { position: { x: -5, y: -5 } });
    sync(A, B);
    expect(A.node("a").position).toEqual({ x: 50, y: 50 });
    expect(A.node("a").data.title).toBe("renamed");
    A.patch("a", { position: { x: 60, y: 60 }, dragging: false } as never);
    A.bind.hold(false);
    sync(A, B); agree(A, B);
    expect(B.node("a").position).toEqual({ x: 60, y: 60 });
  });
  test("suggestions stay private until accepted", () => {
    const [A, B] = two();
    const g = { ...card("g"), data: { ...card("g").data, ghost: true } } as AppNode;
    A.change((b) => ({ ...b, nodes: [...b.nodes, g], edges: [...b.edges, { ...edge("ge", "a", "g"), data: { ghost: true } }] }));
    A.data("a", { proposal: { title: "p", bullets: "" } });
    expect(A.out.length).toBe(0);
    B.patch("a", { position: { x: 4, y: 4 } });
    sync(A, B);
    expect((A.node("a").data as { proposal?: unknown }).proposal).toBeTruthy();
    expect(A.node("g")).toBeTruthy();
    A.change((b) => ({ ...b, nodes: b.nodes.map((n) => (n.id === "g" ? ({ ...n, data: { ...n.data, ghost: false } } as AppNode) : n)), edges: b.edges.map((e) => ({ ...e, data: { ghost: false } })) }));
    sync(A, B); agree(A, B);
    expect(B.node("g")).toBeTruthy();
    expect(B.board.edges.length).toBe(1);
  });
  test("a viewer's edit is put back", () => {
    const [A, B] = two();
    B.edit = false;
    B.data("a", { title: "nope" });
    expect(B.refused).toBe(1);
    expect(B.node("a").data.title).toBe("a");
    B.change((b) => ({ ...b, nodes: [...b.nodes, card("x")], name: "hacked" }));
    expect(B.out.length).toBe(0);
    expect(B.board.name).toBe("Board");
    sync(A, B); agree(A, B);
  });
  test("the board's name and look are shared", () => {
    const [A, B] = two();
    A.change((b) => ({ ...b, name: "Plan", look: { cardW: 600, fs: 1.2, font: "serif" } }));
    sync(A, B); agree(A, B);
    expect(B.board.name).toBe("Plan");
    expect(B.board.look).toEqual({ cardW: 600, fs: 1.2, font: "serif" });
  });
});

test("random edits, out of step, offline and back: everyone ends up the same", () => {
  for (let run = 0; run < 120; run++) {
    let s = run * 7919 + 13;
    const rnd = (n: number) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s >> 8) % n; };
    const start = [card("a", 0, 0, "a", "one\ntwo"), card("b", 1), card("c", 2), { id: "f", type: "frame", position: { x: -9, y: -9 }, width: 400, height: 300, data: { title: "F", color: 1 } } as AppNode];
    const sd = seed(start, [edge("e1", "a", "b")]);
    const ps = [new Peer("A", sd), new Peer("B", sd), new Peer("C", sd)];
    // every update travels to each other peer separately, at its own pace
    const wires = ps.map(() => ps.map(() => [] as Uint8Array[]));
    const online = [true, true, true];
    let made = 0;
    for (let i = 0; i < 150; i++) {
      const k = rnd(3), P = ps[k];
      const ids = P.board.nodes.map((n) => n.id);
      const id = ids[rnd(Math.max(1, ids.length))];
      const op = rnd(14);
      if (op <= 1 && id) P.patch(id, { position: { x: rnd(1000), y: rnd(1000) } });
      else if (op <= 4 && id) {
        const d = P.node(id).data as { title: string; bullets?: string };
        const key = P.node(id).type === "card" && rnd(2) ? "bullets" : "title";
        const v = d[key] ?? "";
        const at = rnd(v.length + 1);
        P.data(id, { [key]: rnd(3) ? v.slice(0, at) + "xyz😀"[rnd(3)] + v.slice(at) : v.slice(0, at) + v.slice(at + 2) });
      } else if (op === 5) P.change((b) => ({ ...b, nodes: [...b.nodes, card(`n${made++}`, rnd(99), rnd(99))] }));
      else if (op === 6 && ids.length > 2) P.change((b) => ({ ...b, nodes: b.nodes.filter((n) => n.id !== id), edges: b.edges.filter((e) => e.source !== id && e.target !== id) }));
      else if (op === 7 && ids.length > 1) P.change((b) => ({ ...b, edges: [...b.edges, edge(`l${made++}`, ids[0], ids[ids.length - 1])] }));
      else if (op === 8) P.bind.step(-1);
      else if (op === 9) P.bind.step(1);
      else if (op === 10) P.bind.hold(!P.bind.held);
      else if (op === 11) online[k] = !online[k];
      else if (op === 12 && id) P.patch(id, { selected: !P.node(id).selected });
      else if (op === 13) P.change((b) => ({ ...b, name: "name" + rnd(9) }));
      ps.forEach((p, a) => { for (const u of p.out.splice(0)) ps.forEach((_q, b) => { if (a !== b) wires[a][b].push(u); }); });
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) if (a !== b && online[a] && online[b] && rnd(2)) for (const u of wires[a][b].splice(0, 1 + rnd(3))) ps[b].take(u);
    }
    for (const p of ps) p.bind.hold(false);
    for (let i = 0; i < 4; i++) {
      ps.forEach((p, a) => { for (const u of p.out.splice(0)) ps.forEach((_q, b) => { if (a !== b) wires[a][b].push(u); }); });
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) for (const u of wires[a][b].splice(0)) ps[b].take(u);
    }
    agree(...ps);
  }
}, 60_000);
