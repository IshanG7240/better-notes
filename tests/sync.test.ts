import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import * as Y from "yjs";
import { Provider, type Link } from "../src/live/provider";
import { docToBoard, metaOf, nodesOf } from "../src/live/doc";
import type { Person, Welcome } from "../src/live/proto";

/** The sync server for real: `wrangler dev` (BN_TEST_SYNC) in front of a local database (see db.test.ts). */
const { BN_TEST_URL: url, BN_TEST_ANON: anon, BN_TEST_SERVICE: service, BN_TEST_SYNC: sync } = process.env;
const run = Math.random().toString(36).slice(2, 8);
const wait = async (fn: () => unknown, ms = 8000) => { for (const t = Date.now(); Date.now() - t < ms; ) { if (await fn()) return; await new Promise((r) => setTimeout(r, 40)); } throw new Error("timed out: " + fn); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!sync)("sync server", () => {
  let admin: SupabaseClient;
  const people: Record<string, { sb: SupabaseClient; id: string; token: string; name: string }> = {};
  const open: Client[] = [];
  const board = `s${run}`;
  const rpc = async (who: string, fn: string, args: Record<string, unknown>) => { const r = await people[who].sb.rpc(fn, args); if (r.error) throw new Error(r.error.message); return r.data; };
  const add = async (role: string, who: string, id = board) => { await rpc("owner", "invite", { p_username: people[who].name, p_role: role, p_board: id }); const [i] = await rpc(who, "my_invites", {}); await rpc(who, "answer_invite", { p_id: i.id, accept: true }); };
  const saved = async (id = board) => (await people.owner.sb.from("boards").select("data,name").eq("id", id).maybeSingle()).data;
  const newBoard = async (id: string) => { const { error } = await people.owner.sb.from("boards").insert({ id, name: "Live", updated_at: 1, data: { id, nodes: [{ id: "a", type: "card", position: { x: 1, y: 2 }, data: { title: "A", bullets: "", kind: "idea" } }], edges: [] } }); if (error) throw error; };
  const http = (method: string, path: string, token?: string) => fetch(sync + path, { method, headers: token ? { authorization: `Bearer ${token}` } : {} });

  class Client {
    link: Link = "connecting"; links: Link[] = []; synced = false; role = ""; epoch = ""; people: Person[] = []; seen = new Map<number, unknown>(); pending = false; stale = false;
    p: Provider;
    constructor(token: string | null, readonly doc = new Y.Doc(), id = board) {
      this.p = new Provider(doc, {
        url: sync!, board: id, token: async () => token,
        onLink: (l) => { this.link = l; this.links.push(l); }, onWelcome: (w: Welcome) => { this.role = w.role; this.epoch = w.epoch; }, onRole: (r) => { this.role = r; },
        onPeople: (p) => { this.people = p; }, onPresence: (c, v) => { if (v) this.seen.set(c, v); else this.seen.delete(c); }, onPending: (b) => { this.pending = b; },
        beforeRemote() {}, onStale: () => { this.stale = true; }, onSynced: () => { this.synced = true; },
      });
      open.push(this);
    }
    board() { return docToBoard(this.doc, board); }
    title(id = "a") { return this.board().nodes.find((n) => n.id === id)?.data.title; }
    setTitle(t: string, id = "a") { const x = nodesOf(this.doc).get(id)!.get("title") as Y.Text; this.doc.transact(() => { x.delete(0, x.length); x.insert(0, t); }); }
  }
  beforeAll(async () => {
    admin = createClient(url!, service!, { auth: { persistSession: false } });
    for (const name of ["owner", "ed", "view", "out"]) {
      const email = `${name}-${run}@example.com`, password = "correct horse " + run;
      const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
      if (error) throw error;
      const sb = createClient(url!, anon!, { auth: { persistSession: false, storageKey: email } });
      const s = await sb.auth.signInWithPassword({ email, password });
      people[name] = { sb, id: data.user.id, token: s.data.session!.access_token, name: `${name}_${run}` };
      await rpc(name, "set_username", { name: people[name].name, display: name });
    }
    await newBoard(board);
    await add("editor", "ed");
    await add("viewer", "view");
  });
  afterAll(async () => { for (const c of open) c.p.destroy(); for (const p of Object.values(people)) await admin.auth.admin.deleteUser(p.id); });

  test("no token, a made-up token and a stranger are refused", async () => {
    const none = new WebSocket(sync!.replace("http", "ws") + "/board/" + board, ["bn1"]);
    expect(await new Promise((r) => { none.onclose = (e) => r(e.code); })).toBe(4401);
    const bad = new Client("aaa.bbb.ccc");
    await wait(() => bad.link === "signin");
    const str = new Client(people.out.token);
    await wait(() => str.link === "denied");
    expect(str.board().nodes.length).toBe(0);
    const miss = new Client(people.owner.token, undefined, "nope" + run);
    await wait(() => miss.link === "denied");
    expect((await http("DELETE", "/board/" + board)).status).toBe(401);
    expect((await http("DELETE", "/board/" + board, people.ed.token)).status).toBe(403);
    expect((await http("POST", `/board/${board}/refresh`, "x.y.z")).status).toBe(401);
    expect((await http("GET", "/board/../x")).status).toBe(404);
  });

  test("two people open it first at the same moment: it is made once", async () => {
    const id = "seed" + run;
    await newBoard(id);
    await add("editor", "ed", id);
    const cs = [new Client(people.owner.token, undefined, id), new Client(people.ed.token, undefined, id), new Client(people.owner.token, undefined, id)];
    await wait(() => cs.every((c) => c.synced));
    expect(new Set(cs.map((c) => c.epoch)).size).toBe(1);
    for (const c of cs) { expect(c.board().nodes.length).toBe(1); expect(c.title()).toBe("A"); c.p.destroy(); }
  });

  test("edits, roles, presence, storing", async () => {
    const A = new Client(people.owner.token), B = new Client(people.ed.token), V = new Client(people.view.token);
    await wait(() => A.synced && B.synced && V.synced && A.people.length === 2);
    expect([A.role, B.role, V.role]).toEqual(["owner", "editor", "viewer"]);
    expect(A.people.map((p) => p.username).sort()).toEqual([people.ed.name, people.view.name].sort());
    A.setTitle("from A");
    await wait(() => B.title() === "from A" && V.title() === "from A");
    expect(A.pending).toBe(true);
    await wait(() => !A.pending);
    V.setTitle("viewer was here");
    await sleep(1500);
    expect(A.title()).toBe("from A");
    B.p.setPresence({ x: 1, y: 2 });
    await wait(() => A.seen.size === 1 && V.seen.size === 1);
    expect([...A.seen.values()][0]).toEqual({ x: 1, y: 2 });
    // a late joiner learns where people are
    const C = new Client(people.owner.token);
    await wait(() => C.synced && C.seen.size === 1);
    for (const c of [A, C]) c.p.destroy();
    await wait(() => B.people.length === 1);
    B.setTitle("from B");
    await wait(() => !B.pending);
    B.p.destroy(); V.p.destroy();
    await wait(async () => (await saved())?.data.nodes[0].data.title === "from B"); // written when the last editor leaves
  });

  test("written to the database while people are still there; the name too", async () => {
    const A = new Client(people.owner.token);
    await wait(() => A.synced);
    A.doc.transact(() => metaOf(A.doc).set("name", "Renamed"));
    await wait(async () => (await saved())?.name === "Renamed", 16000);
    A.p.destroy();
  }, 20000);

  test("offline edits merge afterwards", async () => {
    const A = new Client(people.owner.token), B = new Client(people.ed.token);
    await wait(() => A.synced && B.synced);
    const copy = A.doc;
    A.p.destroy();
    (nodesOf(copy).get("a")!.get("title") as Y.Text).insert(0, "offline ");
    copy.transact(() => nodesOf(copy).get("a")!.set("pos", [77, 88]));
    (nodesOf(B.doc).get("a")!.get("title") as Y.Text).insert(6, "!");
    await wait(() => !B.pending);
    const A2 = new Client(people.owner.token, copy);
    await wait(() => A2.synced && B.title() === A2.title() && String(B.title()).startsWith("offline"));
    expect(B.title()).toBe("offline from B!");
    expect(B.board().nodes[0].position).toEqual({ x: 77, y: 88 });
    // a deletion made offline arrives too
    A2.p.destroy();
    copy.transact(() => nodesOf(copy).delete("a"));
    const A3 = new Client(people.owner.token, copy);
    A3.p.markOfflineEdits();
    await wait(() => B.board().nodes.length === 0);
    A3.p.destroy(); B.p.destroy();
  });

  test("a role change and a removal act at once", async () => {
    const A = new Client(people.owner.token), B = new Client(people.ed.token), V = new Client(people.view.token);
    await wait(() => A.synced && B.synced && V.synced);
    await rpc("owner", "set_role", { p_user: people.view.id, p_role: "editor", p_board: board });
    expect((await http("POST", `/board/${board}/refresh`, people.owner.token)).status).toBe(204);
    await wait(() => V.role === "editor");
    await rpc("owner", "remove_person", { p_user: people.ed.id, p_board: board });
    await http("POST", `/board/${board}/refresh`, people.owner.token);
    await wait(() => B.link === "denied");
    // someone without a role can't disturb others
    await http("POST", `/board/${board}/refresh`, people.out.token);
    await sleep(300);
    expect(A.link).toBe("live");
    // leaving: only your own connection ends
    await rpc("view", "remove_person", { p_user: people.view.id, p_board: board });
    await http("POST", `/board/${board}/refresh`, people.view.token);
    await wait(() => V.link === "denied");
    expect(A.link).toBe("live");
    A.p.destroy();
  });

  test("a big document survives; nonsense is refused", async () => {
    const A = new Client(people.owner.token);
    await wait(() => A.synced);
    A.doc.transact(() => { for (let i = 0; i < 300; i++) { const m = new Y.Map<unknown>(); m.set("t", "card"); m.set("pos", [i, i]); m.set("title", new Y.Text("card " + i)); m.set("bullets", new Y.Text("x".repeat(6000))); nodesOf(A.doc).set("big" + i, m); } });
    await wait(() => !A.pending);
    for (let i = 0; i < 5; i++) { A.setTitle("again " + i, "big0"); await sleep(120); }
    await wait(() => !A.pending);
    A.p.destroy();
    const B = new Client(people.owner.token);
    await wait(() => B.synced);
    expect(B.board().nodes.length).toBe(300);
    expect(B.title("big0")).toBe("again 4");
    const raw = new WebSocket(sync!.replace("http", "ws") + "/board/" + board, ["bn1", people.owner.token]);
    raw.binaryType = "arraybuffer";
    await new Promise((r) => { raw.onopen = r; });
    raw.send(new Uint8Array([1, 250, 255, 9, 9, 9]));
    expect(await new Promise((r) => { raw.onclose = (e) => r(e.code); })).toBe(1003);
    expect(B.link).toBe("live");
    B.p.destroy();
  }, 20000);

  test("deleting the board disconnects everyone; a copy from before doesn't come back", async () => {
    const A = new Client(people.owner.token);
    await wait(() => A.synced);
    expect((await http("DELETE", "/board/" + board, people.owner.token)).status).toBe(204);
    await wait(() => A.link === "gone");
    expect(await saved()).toBeNull();
    await newBoard(board); // the same id again: another life
    const B = new Client(people.owner.token, A.doc);
    await wait(() => B.stale);
    const C = new Client(people.owner.token);
    await wait(() => C.synced);
    expect(C.board().nodes.length).toBe(1);
    C.p.destroy();
  });
});
