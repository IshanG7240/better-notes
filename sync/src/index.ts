import { DurableObject } from "cloudflare:workers";
import * as Y from "yjs";
import { DOC_VERSION, docToBoard, seedDoc } from "../../src/live/doc";
import { CLOSE, M, PROTOCOL, pack, packJson, packU32, readText, type Person, type Welcome } from "../../src/live/proto";

/**
 * Live sync for Better Notes. One Durable Object per board keeps the live document, passes edits between the people on
 * it and writes a readable copy to the database a few seconds after changes.
 * It holds no keys: every question about access goes to the database with the connecting person's own token.
 */
export interface Env { BOARD: DurableObjectNamespace<BoardRoom>; SUPABASE_URL: string; SUPABASE_ANON_KEY: string }
type Role = Welcome["role"];
interface Access { uid: string; role: Role | null; username: string; name: string; color: number }
interface Att extends Person { role: Role; token: string; exp: number }

const MAX_MESSAGE = 4_000_000;
const MAX_DOC = 6_000_000; // the database takes boards up to 5 MB as JSON
const MAX_SOCKETS = 60;
const SAVE_AFTER = 10_000;
const CHUNK = 1_500_000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

// ---------- the database, as the person ----------
const headers = (env: Env, token: string) => ({ apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${token}`, "content-type": "application/json" });
async function rpc<T>(env: Env, token: string, fn: string, args: unknown): Promise<T> {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${fn}`, { method: "POST", headers: headers(env, token), body: JSON.stringify(args) });
  if (r.status === 401) throw new Denied();
  if (!r.ok) throw new Error(`${fn}: ${r.status} ${(await r.text()).slice(0, 300)}`);
  return (r.status === 204 ? null : await r.json()) as T;
}
class Denied extends Error {}
async function access(env: Env, token: string, board: string): Promise<Access> {
  const [a] = await rpc<{ user_id: string; role: Role | null; username: string | null; display_name: string | null; color: number | null }[]>(env, token, "board_access", { p_board: board });
  if (!a) throw new Denied();
  return { uid: a.user_id, role: a.role, username: a.username ?? "", name: a.display_name ?? "", color: a.color ?? 0 };
}
/** when the token ends (ms). Only read after the database accepted the token. */
function expiry(token: string): number {
  try { return JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).exp * 1000; } catch { return 0; }
}

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization", "access-control-allow-methods": "POST, DELETE", "access-control-max-age": "86400" };
/** a WebSocket that only says why not (a refused handshake would hide the reason from the page) */
function hangUp(code: number, why: string): Response {
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  server.close(code, why);
  return new Response(null, { status: 101, webSocket: client, headers: { "sec-websocket-protocol": PROTOCOL } });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const [, kind, id, action] = url.pathname.split("/");
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (kind !== "board" || !ID.test(id ?? "")) return new Response(url.pathname === "/" ? "Better Notes sync" : "Not found", { status: url.pathname === "/" ? 200 : 404 });
    const room = env.BOARD.get(env.BOARD.idFromName(id));
    try {
      if (req.headers.get("upgrade") === "websocket") {
        const [proto, token] = (req.headers.get("sec-websocket-protocol") ?? "").split(",").map((s) => s.trim());
        if (proto !== PROTOCOL) return hangUp(CLOSE.outdated, "update the app");
        if (!token) return hangUp(CLOSE.auth, "not signed in");
        const a = await access(env, token, id);
        if (!a.role) return hangUp(CLOSE.denied, "no access");
        const att: Att = { ...a, role: a.role, conn: 0, token, exp: expiry(token) };
        return await room.fetch("https://room/", { headers: { upgrade: "websocket", "x-board": id, "x-who": encodeURIComponent(JSON.stringify(att)) } });
      }
      const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /i, "");
      if (!token) return new Response("Not signed in", { status: 401, headers: CORS });
      if (req.method === "POST" && action === "refresh") {
        const a = await access(env, token, id);
        await room.refresh(id, token, a.uid, !!a.role);
        return new Response(null, { status: 204, headers: CORS });
      }
      if (req.method === "DELETE" && !action) {
        const ok = await room.remove(id, token);
        return new Response(null, { status: ok ? 204 : 403, headers: CORS });
      }
      return new Response("Not found", { status: 404, headers: CORS });
    } catch (e) {
      const ws = req.headers.get("upgrade") === "websocket";
      if (e instanceof Denied) return ws ? hangUp(CLOSE.auth, "sign in again") : new Response("Not signed in", { status: 401, headers: CORS });
      console.error(e);
      return ws ? hangUp(1013, "try again later") : new Response("Unavailable", { status: 503, headers: CORS });
    }
  },
} satisfies ExportedHandler<Env>;

export class BoardRoom extends DurableObject<Env> {
  private doc: Y.Doc | null = null;
  private loading: Promise<boolean> | null = null;
  /** updates passed on but not yet stored */
  private waiting: Uint8Array[] = [];
  private waitingTimer: ReturnType<typeof setTimeout> | null = null;
  /** per connection: updates received and not yet acknowledged (they are once stored), and a message allowance */
  private got = new Map<WebSocket, number>();
  private allowance = new Map<WebSocket, { n: number; at: number }>();
  private size = 0;
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.tables();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong")); // answered without waking the object
  }
  private tables() {
    this.sql.exec("create table if not exists meta (k text primary key, v text); create table if not exists updates (id integer primary key, data blob not null); create table if not exists snap (i integer primary key, data blob not null);");
  }
  private meta(k: string): string | null { return (this.sql.exec<{ v: string }>("select v from meta where k = ?", k).toArray()[0]?.v) ?? null; }
  private setMeta(k: string, v: string) { this.sql.exec("insert into meta (k, v) values (?, ?) on conflict (k) do update set v = excluded.v", k, v); }

  // ---------- the document ----------
  /** The live document; the first time a board is opened it is made from the database copy. False: the board is gone. */
  private async load(board: string, token: string): Promise<boolean> {
    if (this.doc) return true;
    this.loading ??= this.read(board, token).finally(() => { this.loading = null; });
    return this.loading;
  }
  private fromStorage(): boolean {
    if (this.doc) return true;
    if (!this.meta("epoch")) return false;
    const doc = new Y.Doc();
    const parts = this.sql.exec<{ data: ArrayBuffer }>("select data from snap order by i").toArray().map((r) => new Uint8Array(r.data));
    if (parts.length) Y.applyUpdate(doc, join(parts));
    for (const r of this.sql.exec<{ data: ArrayBuffer }>("select data from updates order by id")) Y.applyUpdate(doc, new Uint8Array(r.data));
    this.doc = doc;
    this.size = parts.reduce((n, p) => n + p.length, 0);
    return true;
  }
  private async read(board: string, token: string): Promise<boolean> {
    if (this.fromStorage()) return true;
    const r = await fetch(`${this.env.SUPABASE_URL}/rest/v1/boards?id=eq.${board}&select=name,data`, { headers: headers(this.env, token) });
    if (!r.ok) throw new Error(`load: ${r.status}`);
    const [row] = (await r.json()) as { name: string; data: Record<string, unknown> }[];
    if (!row) return false;
    if (this.fromStorage()) return true;
    const doc = new Y.Doc();
    const epoch = crypto.randomUUID();
    seedDoc(doc, { ...row.data, name: row.name }, epoch);
    this.doc = doc;
    this.compact();
    this.setMeta("epoch", epoch);
    this.setMeta("board", board);
    return true;
  }
  private compact() {
    const all = Y.encodeStateAsUpdate(this.doc!);
    this.size = all.length;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("delete from snap; delete from updates;");
      for (let i = 0; i * CHUNK < all.length; i++) this.sql.exec("insert into snap (i, data) values (?, ?)", i, all.slice(i * CHUNK, (i + 1) * CHUNK));
    });
  }
  private store() {
    if (this.waitingTimer) { clearTimeout(this.waitingTimer); this.waitingTimer = null; }
    if (this.waiting.length) {
      const u = this.waiting.length === 1 ? this.waiting[0] : Y.mergeUpdates(this.waiting);
      this.waiting = [];
      if (u.length > CHUNK) this.compact(); // (a row holds 2 MB)
      else {
        this.sql.exec("insert into updates (data) values (?)", u);
        this.size += u.length;
        if (this.sql.exec<{ n: number }>("select count(*) n from updates").one().n >= 300) this.compact();
      }
    }
    for (const [ws, n] of this.got) send(ws, packU32(M.ACK, n));
    this.got.clear();
  }

  // ---------- connections ----------
  private sockets(): WebSocket[] { return this.ctx.getWebSockets().filter((w) => w.readyState === WebSocket.OPEN); }
  private att(ws: WebSocket): Att { return ws.deserializeAttachment() as Att; }
  private roster(except?: WebSocket) {
    const list = this.sockets().filter((w) => w !== except).map((w) => { const { token: _t, exp: _e, ...p } = this.att(w); return p; });
    const m = packJson(M.ROSTER, list);
    for (const w of this.sockets()) if (w !== except) send(w, m);
  }

  async fetch(req: Request): Promise<Response> {
    const board = req.headers.get("x-board")!;
    const att = JSON.parse(decodeURIComponent(req.headers.get("x-who")!)) as Att;
    if (this.sockets().length >= MAX_SOCKETS) return hangUp(1013, "too many people here");
    if (!(await this.load(board, att.token))) return hangUp(CLOSE.gone, "gone");
    const [client, server] = Object.values(new WebSocketPair());
    att.conn = crypto.getRandomValues(new Uint32Array(1))[0];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(att);
    send(server, packJson(M.WELCOME, { conn: att.conn, role: att.role, epoch: this.meta("epoch")!, v: DOC_VERSION } satisfies Welcome));
    send(server, pack(M.HAVE, Y.encodeStateVector(this.doc!)));
    this.roster();
    await this.wake(this.meta("dirty") ? SAVE_AFTER : Infinity);
    return new Response(null, { status: 101, webSocket: client, headers: { "sec-websocket-protocol": PROTOCOL } });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw === "string") return;
    const m = new Uint8Array(raw);
    if (m.length > MAX_MESSAGE) return ws.close(CLOSE.tooBig, "too big");
    // 40 messages a second on average, bursts of 400
    const now = Date.now(), al = this.allowance.get(ws) ?? { n: 400, at: now };
    al.n = Math.min(400, al.n + ((now - al.at) / 1000) * 40) - 1;
    al.at = now;
    this.allowance.set(ws, al);
    if (al.n < 0) return ws.close(CLOSE.tooFast, "too fast");

    const att = this.att(ws);
    if (att.exp < now) return ws.close(CLOSE.auth, "sign in again");
    switch (m[0]) {
      case M.PRESENCE: {
        if (m.length > 20_000) return;
        const out = packU32(M.PRESENCE, att.conn, m.subarray(1));
        for (const w of this.sockets()) if (w !== ws) send(w, out);
        return;
      }
      case M.HAVE: {
        if (!this.fromStorage()) return ws.close(CLOSE.gone, "gone");
        try { send(ws, pack(M.UPDATE, Y.encodeStateAsUpdate(this.doc!, m.subarray(1)))); } catch { return ws.close(1003, "bad message"); }
        send(ws, pack(M.SYNCED));
        return;
      }
      case M.UPDATE: {
        this.got.set(ws, (this.got.get(ws) ?? 0) + 1);
        if (att.role !== "viewer") {
          if (!this.fromStorage()) return ws.close(CLOSE.gone, "gone");
          if (this.size + m.length > MAX_DOC) { this.store(); this.compact(); if (this.size + m.length > MAX_DOC) return ws.close(CLOSE.tooBig, "board too big"); }
          const u = m.slice(1);
          try { Y.applyUpdate(this.doc!, u); } catch { return ws.close(1003, "bad message"); }
          const out = pack(M.UPDATE, u);
          for (const w of this.sockets()) if (w !== ws) send(w, out);
          this.waiting.push(u);
          if (!this.meta("dirty")) { this.setMeta("dirty", "1"); await this.wake(SAVE_AFTER); }
        }
        this.waitingTimer ??= setTimeout(() => this.store(), 800);
        return;
      }
      case M.AUTH: {
        const token = readText(m);
        try {
          const a = await access(this.env, token, this.meta("board")!);
          if (a.uid !== att.uid) return ws.close(CLOSE.auth, "someone else");
          if (!a.role) return ws.close(CLOSE.denied, "no access");
          this.setRole(ws, { ...this.att(ws), ...a, role: a.role, token, exp: expiry(token) });
        } catch (e) {
          if (e instanceof Denied) return ws.close(CLOSE.auth, "sign in again");
          // database not reachable: the old token still counts until it ends
        }
        return;
      }
    }
  }
  private setRole(ws: WebSocket, att: Att) {
    const was = this.att(ws);
    ws.serializeAttachment(att);
    if (was.role !== att.role) send(ws, packJson(M.ROLE, { role: att.role }));
    if (was.role !== att.role || was.username !== att.username || was.name !== att.name) this.roster();
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* already closed */ }
    await this.left(ws);
  }
  async webSocketError(ws: WebSocket) { await this.left(ws); }
  private async left(ws: WebSocket) {
    this.store();
    this.got.delete(ws); this.allowance.delete(ws);
    this.roster(ws);
    const att = this.att(ws);
    const others = this.sockets().filter((w) => w !== ws);
    if (!others.some((w) => this.att(w).role !== "viewer") && this.meta("dirty") && att.role !== "viewer") await this.save(att.token);
    if (!others.length && this.doc) {
      if (this.sql.exec<{ n: number }>("select count(*) n from updates").one().n > 20) this.compact();
    }
  }

  // ---------- the readable copy in the database, and tokens that end ----------
  private async wake(after: number) {
    const ends = this.sockets().map((w) => this.att(w).exp + 5_000);
    const at = Math.max(Date.now() + 1000, Math.min(Date.now() + after, ...ends));
    if (!Number.isFinite(at)) return;
    const cur = await this.ctx.storage.getAlarm();
    if (cur === null || cur > at || cur < Date.now()) await this.ctx.storage.setAlarm(at);
  }
  async alarm() {
    this.store();
    const now = Date.now();
    for (const w of this.sockets()) if (this.att(w).exp < now) w.close(CLOSE.auth, "sign in again");
    if (this.meta("dirty")) {
      const can = this.sockets().map((w) => this.att(w)).filter((a) => a.role !== "viewer" && a.exp > now + 10_000).sort((a, b) => b.exp - a.exp)[0];
      if (can) await this.save(can.token);
      // nobody left who may write it: it stays marked and is written when an editor comes back
    }
    if (this.sockets().length) await this.wake(this.meta("dirty") ? SAVE_AFTER * 3 : Infinity);
  }
  private async save(token: string) {
    if (!this.fromStorage()) return;
    const board = this.meta("board")!;
    this.sql.exec("delete from meta where k = 'dirty'"); // (a change while this is on its way marks it again)
    try {
      const b = docToBoard(this.doc!, board);
      await rpc(this.env, token, "save_snapshot", { p_board: board, p_name: b.name, p_data: b });
    } catch (e) {
      if (this.meta("epoch")) this.setMeta("dirty", "1");
      console.error("snapshot", e);
    }
  }

  // ---------- people changed, board deleted (called by the app through the Worker) ----------
  async refresh(board: string, token: string, uid: string, has: boolean) {
    if (!this.sockets().length) return;
    this.store(); // what they did until now counts, and they are told so
    if (!has) { for (const w of this.sockets()) if (this.att(w).uid === uid) w.close(CLOSE.denied, "no access"); return; }
    const people = await rpc<{ user_id: string; role: Role }[]>(this.env, token, "board_people", { p_board: board });
    const roles = new Map(people.map((p) => [p.user_id, p.role]));
    for (const w of this.sockets()) {
      const att = this.att(w), role = roles.get(att.uid);
      if (!role) w.close(CLOSE.denied, "no access");
      else if (role !== att.role) this.setRole(w, { ...att, role });
    }
  }
  async remove(board: string, token: string): Promise<boolean> {
    const r = await fetch(`${this.env.SUPABASE_URL}/rest/v1/boards?id=eq.${board}&select=id`, { method: "DELETE", headers: { ...headers(this.env, token), prefer: "return=representation" } });
    if (!r.ok || !((await r.json()) as unknown[]).length) return false;
    for (const w of this.sockets()) w.close(CLOSE.gone, "deleted");
    if (this.waitingTimer) clearTimeout(this.waitingTimer);
    this.waiting = []; this.waitingTimer = null; this.doc = null; this.size = 0;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.tables();
    return true;
  }
}

function send(ws: WebSocket, m: Uint8Array) { try { ws.send(m); } catch { /* it is closing */ } }
function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
