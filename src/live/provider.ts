import * as Y from "yjs";
import { DOC_VERSION, metaOf } from "./doc";
import { CLOSE, M, PROTOCOL, pack, packJson, readJson, readText, readU32, type Person, type Welcome } from "./proto";

export type Link = "connecting" | "live" | "offline" | "denied" | "gone" | "outdated" | "signin" | "full";
/** what the others are shown about someone: free-form, small */
export type Presence = Record<string, unknown>;

export interface ProviderOptions {
  url: string;
  board: string;
  /** a valid access token; `fresh`: the last one was refused */
  token(fresh?: boolean): Promise<string | null>;
  onLink(l: Link): void;
  onWelcome(w: Welcome): void;
  onRole(r: Welcome["role"]): void;
  onPeople(p: Person[]): void;
  onPresence(conn: number, p: Presence | null): void;
  /** edits made here that the server has not stored yet */
  onPending(pending: boolean): void;
  /** called before someone else's edits are applied: write down local ones first */
  beforeRemote(): void;
  /** this device's copy belongs to an earlier life of the board: start over with an empty one */
  onStale(): void;
  /** everything the server had has arrived */
  onSynced(): void;
}

const NET = Symbol("net");
/** origin of edits loaded from this device's cache (not new) */
export const CACHE = Symbol("cache");

/** One board's connection to the sync server: sends edits, receives them, reconnects, refreshes the token. */
export class Provider {
  private ws: WebSocket | null = null;
  private ready = false;
  private closed = false;
  private tries = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private out: Uint8Array[] = [];
  private outTimer: ReturnType<typeof setTimeout> | undefined;
  private outAt = 0;
  private unacked = 0;
  private offlineEdits = false;
  private pending = false;
  private sentToken = "";
  private tick: ReturnType<typeof setInterval> | undefined;
  private heard = 0;
  private canEdit = true;
  private conn = 0;
  private others = new Set<number>();
  private presence: Presence | null = null;
  private presenceTimer: ReturnType<typeof setTimeout> | undefined;
  private presenceAt = 0;
  private refused = 0;

  constructor(readonly doc: Y.Doc, private o: ProviderOptions) {
    doc.on("update", this.onUpdate);
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.hurry);
      document.addEventListener("visibilitychange", this.hurry);
    }
    this.tick = setInterval(() => this.beat(), 20_000);
    void this.connect();
  }
  destroy() {
    this.sendNow();
    this.closed = true;
    clearTimeout(this.timer); clearTimeout(this.outTimer); clearTimeout(this.presenceTimer); clearInterval(this.tick);
    this.doc.off("update", this.onUpdate);
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.hurry);
      document.removeEventListener("visibilitychange", this.hurry);
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onclose = ws.onmessage = ws.onerror = null; try { ws.close(1000); } catch { /* not open */ } }
  }
  /** edits from an earlier session that never reached the server are in the cache */
  markOfflineEdits() { this.offlineEdits = true; this.setPending(); }
  get hasPending() { return this.pending; }

  // ---------- connecting ----------
  private hurry = () => {
    if (this.closed || this.ws || (typeof document !== "undefined" && document.visibilityState === "hidden")) return;
    clearTimeout(this.timer);
    this.tries = 0;
    void this.connect();
  };
  private connecting = false;
  private async connect(fresh = false) {
    if (this.closed || this.ws || this.connecting) return;
    this.connecting = true;
    let token: string | null = null;
    try { token = await this.o.token(fresh); } catch { /* offline */ }
    this.connecting = false;
    if (this.closed || this.ws) return;
    if (!token) { this.o.onLink("offline"); return this.again(); }
    this.o.onLink("connecting");
    let ws: WebSocket;
    try { ws = new WebSocket(`${this.o.url.replace(/^http/, "ws").replace(/\/$/, "")}/board/${this.o.board}`, [PROTOCOL, token]); } catch { this.o.onLink("offline"); return this.again(); }
    this.ws = ws;
    this.sentToken = token;
    this.heard = Date.now();
    ws.binaryType = "arraybuffer";
    ws.onmessage = (e) => { if (this.ws === ws) { this.heard = Date.now(); if (e.data instanceof ArrayBuffer) this.receive(new Uint8Array(e.data)); } };
    ws.onclose = (e) => { if (this.ws === ws) this.dropped(e.code); };
    ws.onerror = () => { /* a close follows */ };
  }
  private dropped(code: number) {
    this.ws = null;
    this.ready = false;
    if (this.unacked || this.out.length) this.offlineEdits = true;
    this.unacked = 0;
    this.out = [];
    this.setPending();
    for (const c of this.others) this.o.onPresence(c, null);
    this.others.clear();
    this.o.onPeople([]);
    if (code === CLOSE.denied) return this.end("denied");
    if (code === CLOSE.gone) return this.end("gone");
    if (code === CLOSE.outdated) return this.end("outdated");
    if (code === CLOSE.tooBig) return this.end("full");
    if (code === CLOSE.auth) {
      if (++this.refused > 3) return this.end("signin");
      this.o.onLink("connecting");
      this.timer = setTimeout(() => void this.connect(true), 300 * this.refused);
      return;
    }
    this.o.onLink(this.tries ? "offline" : "connecting");
    this.again(code === CLOSE.tooFast ? 5000 : 0);
  }
  private end(l: Link) { this.closed = true; clearInterval(this.tick); this.o.onLink(l); }
  private again(min = 0) {
    clearTimeout(this.timer);
    const wait = Math.max(min, Math.min(30_000, 400 * 2 ** this.tries++)) * (0.7 + Math.random() * 0.6);
    this.timer = setTimeout(() => void this.connect(), wait);
  }
  /** keep the line alive, notice a dead one (laptop slept), hand over a fresh token before the old one ends */
  private async beat() {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (Date.now() - this.heard > 55_000) { try { ws.close(); } catch { /* ignore */ } this.dropped(1006); return; }
    try { ws.send("ping"); } catch { /* closing */ }
    try {
      const t = await this.o.token();
      if (t && t !== this.sentToken && this.ws === ws) { this.sentToken = t; this.send(pack(M.AUTH, t)); }
    } catch { /* offline */ }
  }
  private send(m: Uint8Array) { try { this.ws?.send(m as Uint8Array<ArrayBuffer>); } catch { /* closing: onclose follows */ } }

  // ---------- receiving ----------
  private receive(m: Uint8Array) {
    switch (m[0]) {
      case M.WELCOME: {
        const w = readJson<Welcome>(m);
        this.conn = w.conn;
        this.canEdit = w.role !== "viewer";
        if (w.v > DOC_VERSION) { this.drop(); return this.end("outdated"); }
        const mine = metaOf(this.doc).get("epoch");
        if (mine !== undefined && mine !== w.epoch) { this.drop(); this.closed = true; clearInterval(this.tick); return this.o.onStale(); }
        this.o.onWelcome(w);
        return;
      }
      case M.HAVE: {
        this.o.beforeRemote();
        this.out = [];
        this.send(pack(M.HAVE, Y.encodeStateVector(this.doc)));
        if (this.canEdit) {
          const missing = Y.encodeStateAsUpdate(this.doc, m.subarray(1));
          // an update always lists every deletion; only send it when there is something to say
          if (this.offlineEdits || Y.parseUpdateMeta(missing).to.size > 0) { this.unacked++; this.send(pack(M.UPDATE, missing)); }
        }
        this.offlineEdits = false;
        this.ready = true;
        this.setPending();
        return;
      }
      case M.UPDATE:
        this.o.beforeRemote();
        Y.applyUpdate(this.doc, m.subarray(1), NET);
        return;
      case M.SYNCED:
        this.tries = 0;
        this.refused = 0;
        this.o.onLink("live");
        this.o.onSynced();
        return;
      case M.ACK:
        this.unacked = Math.max(0, this.unacked - readU32(m));
        this.setPending();
        return;
      case M.ROLE: {
        const { role } = readJson<{ role: Welcome["role"] }>(m);
        this.canEdit = role !== "viewer";
        this.o.onRole(role);
        return;
      }
      case M.ROSTER: {
        const all = readJson<Person[]>(m).filter((p) => p.conn !== this.conn);
        const now = new Set(all.map((p) => p.conn));
        for (const c of this.others) if (!now.has(c)) this.o.onPresence(c, null);
        const fresh = [...now].some((c) => !this.others.has(c));
        this.others = now;
        this.o.onPeople(all);
        if (fresh && this.presence) this.sendPresence();
        return;
      }
      case M.PRESENCE:
        try { this.o.onPresence(readU32(m), JSON.parse(readText(m.subarray(4))) as Presence); } catch { /* not for us */ }
        return;
    }
  }
  private drop() {
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onclose = ws.onmessage = null; try { ws.close(1000); } catch { /* ignore */ } }
  }

  // ---------- sending ----------
  private onUpdate = (u: Uint8Array, origin: unknown) => {
    if (origin === NET || origin === CACHE) return;
    if (!this.ready) { this.offlineEdits = true; this.setPending(); return; }
    this.out.push(u);
    this.setPending();
    // the first edit goes out at once, the ones right behind it together (at most 25 messages a second)
    this.outTimer ??= setTimeout(() => this.sendNow(), Math.max(0, 40 - (Date.now() - this.outAt)));
  };
  sendNow() {
    clearTimeout(this.outTimer);
    this.outTimer = undefined;
    if (!this.out.length || !this.ready) return;
    const u = this.out.length === 1 ? this.out[0] : Y.mergeUpdates(this.out);
    this.out = [];
    this.outAt = Date.now();
    this.unacked++;
    this.send(pack(M.UPDATE, u));
  }
  private setPending() {
    const p = this.offlineEdits || this.unacked > 0 || this.out.length > 0;
    if (p === this.pending) return;
    this.pending = p;
    this.o.onPending(p);
  }

  /** Tell the others where you are. Only sent when someone is there, at most 10 times a second. */
  setPresence(p: Presence) {
    this.presence = p;
    if (!this.others.size) return;
    const wait = 100 - (Date.now() - this.presenceAt);
    if (wait <= 0) this.sendPresence();
    else this.presenceTimer ??= setTimeout(() => this.sendPresence(), wait);
  }
  private sendPresence() {
    clearTimeout(this.presenceTimer);
    this.presenceTimer = undefined;
    if (!this.presence || !this.ready || !this.others.size) return;
    this.presenceAt = Date.now();
    this.send(packJson(M.PRESENCE, this.presence));
  }
}
