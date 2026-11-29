import "./fonts";
import { IndexeddbPersistence, clearDocument } from "y-indexeddb";
import * as Y from "yjs";
import { api } from "../api";
import { prefLook, useStore } from "../store";
import { setCardDefault } from "../layout";
import type { AppNode, Board, Look, NoteEdge, Role } from "../types";
import { AI, Binding, LOCAL } from "./bind";
import { leaving, live, setLive, type LiveBoard } from "./current";
import { docToBoard, isGhostEdge, isGhostNode, isSeeded } from "./doc";
import { Provider, type Link } from "./provider";
import { useLive, type PeerView } from "./state";

const uid = () => api.cloud?.me()?.uid ?? "";
const dbName = (id: string) => `bn:${uid()}:${id}`;
const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* full */ } } };

// ---------- boards with edits the server hasn't got yet (made offline, or the app closed too early) ----------
const pendingKey = () => `bn.pending:${uid()}`;
const pendingIds = (): string[] => { try { return JSON.parse(store.get(pendingKey()) ?? "[]"); } catch { return []; } };
function markPending(id: string, on: boolean) {
  const all = new Set(pendingIds());
  if (all.has(id) === on) return;
  if (on) all.add(id); else all.delete(id);
  store.set(pendingKey(), all.size ? JSON.stringify([...all]) : null);
}

/** Forget this device's copy of a board. */
export async function forget(id: string) {
  markPending(id, false);
  store.set(`bn.ghosts:${uid()}:${id}`, null);
  await Promise.race([clearDocument(dbName(id)).catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
}
async function cached(id: string, doc: Y.Doc): Promise<IndexeddbPersistence | null> {
  try {
    const p = new IndexeddbPersistence(dbName(id), doc);
    const ok = await Promise.race([p.whenSynced.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 4000))]);
    if (ok) return p;
    void p.destroy();
  } catch { /* no IndexedDB (private window): no offline copy */ }
  return null;
}

// ---------- how the board looks ----------
/** Card width, font and text size of the open board, without touching this person's own preferences. */
export function applyLook(l: Look) {
  setCardDefault(l.cardW);
  document.documentElement.style.setProperty("--fs", String(l.fs));
  document.documentElement.dataset.font = l.font;
  useStore.setState({ cardDefault: l.cardW, fontScale: l.fs, fontFamily: l.font });
}

const NOTES: Partial<Record<Link, string>> = {
  denied: "You no longer have access to this board.",
  gone: "This board was deleted by its owner.",
};

class Session implements LiveBoard {
  readonly doc = new Y.Doc();
  binding!: Binding;
  provider!: Provider;
  private idb: IndexeddbPersistence | null = null;
  private role: Role;
  private link: Link = "connecting";
  private closed = false;
  private active = false;
  private origin: object = LOCAL;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stashTimer: ReturnType<typeof setTimeout> | undefined;
  private unsub: (() => void) | null = null;
  private presence: PeerView = {};
  private refusedAt = 0;
  private dropTimer: ReturnType<typeof setTimeout> | undefined;
  onFirst: ((ok: boolean) => void) | null = null;
  private onFresh: ((ok: boolean) => void) | null = null;

  constructor(readonly id: string) { this.role = api.cloud?.meta(id)?.cloud?.role ?? "viewer"; }
  get canEdit() { return this.role !== "viewer"; }

  /** Load this device's copy and connect. True once there is something to show. */
  async start(wait = 20_000): Promise<boolean> {
    this.idb = await cached(this.id, this.doc);
    if (this.closed) return false;
    const c = api.cloud!;
    const first = new Promise<boolean>((r) => { this.onFirst = r; });
    this.provider = new Provider(this.doc, {
      url: c.live.url, board: this.id, token: c.live.token,
      onLink: (l) => this.setLink(l),
      onWelcome: (w) => this.setRole(w.role),
      onRole: (r) => this.setRole(r),
      onPeople: (people) => { if (this.active) useLive.setState({ people }); },
      onPresence: (conn, p) => {
        if (!this.active) return;
        const peers = { ...useLive.getState().peers };
        if (p) peers[conn] = p as PeerView; else delete peers[conn];
        useLive.setState(p || useLive.getState().follow !== conn ? { peers } : { peers, follow: null });
      },
      onPending: (pending) => { markPending(this.id, pending); if (this.active) useLive.setState({ pending }); },
      beforeRemote: () => { if (this.active) this.flush(); },
      onStale: () => void this.restart(),
      onSynced: () => { this.onFirst?.(true); this.onFresh?.(true); },
    });
    if (pendingIds().includes(this.id)) this.provider.markOfflineEdits();
    if (isSeeded(this.doc)) return true;
    return Promise.race([first, new Promise<boolean>((r) => setTimeout(() => r(false), wait))]);
  }

  /** Connect and wait for what the server has (not only for this device's copy). */
  async startFresh(wait = 15_000): Promise<boolean> {
    const got = new Promise<boolean>((r) => setTimeout(() => r(false), wait));
    const on = new Promise<boolean>((r) => { this.onFresh = r; });
    await this.start(wait);
    return Promise.race([on, got]);
  }

  /** Make it the board on screen. */
  show(extra: { fitOnly?: string[] } = {}) {
    const st0 = useStore.getState();
    live?.flush();
    this.binding = new Binding(this.doc, this.id, {
      get: () => useStore.getState().board,
      set: (b) => useStore.setState({ board: b }),
      onLook: applyLook,
      onUndoState: (canUndo, canRedo) => { if (this.active) useStore.setState({ canUndo, canRedo }); },
      onRefused: () => {
        if (Date.now() - this.refusedAt < 4000) return;
        this.refusedAt = Date.now();
        useStore.setState({ note: "You can view this board but not change it. Ask its owner for edit access." });
      },
      canEdit: () => this.canEdit,
    });
    const old = live;
    const b = this.restoreGhosts(this.binding.start());
    this.active = true;
    setLive(this);
    old?.close();
    useLive.setState({ id: this.id, role: this.role, link: this.link, pending: this.provider.hasPending, people: [], peers: {}, follow: null });
    document.documentElement.dataset.cloud = "on";
    document.documentElement.dataset.role = this.role;
    applyLook(b.look!);
    useStore.setState({ board: b, fitTick: st0.fitTick + 1, canUndo: false, canRedo: false, askUndo: null, ...(extra.fitOnly ? { fitOnly: extra.fitOnly } : {}) });
    this.unsub = useStore.subscribe((s, prev) => {
      if (s.board === prev.board) return;
      if (s.board.id !== this.id) { this.close(); leave(); return; }
      this.timer ??= setTimeout(() => { this.timer = undefined; this.flush(); }, 16);
      this.stashTimer ??= setTimeout(() => { this.stashTimer = undefined; this.stash(); }, 600);
      if (s.board.nodes !== prev.board.nodes) this.showSelection();
    });
  }

  // ---------- LiveBoard ----------
  flush(origin: object = this.origin) {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.active || this.closed) return;
    this.binding.flush(origin);
    if (this.binding.held) this.setPresence({ drag: this.binding.moving() });
  }
  hold(on: boolean) {
    this.binding.hold(on);
    if (on) return;
    // (the positions travel a moment after this: keep showing the drag until they are there)
    clearTimeout(this.dropTimer);
    this.dropTimer = setTimeout(() => { if (!this.binding.held) this.setPresence({ drag: undefined }); }, 200);
  }
  step(dir: -1 | 1) {
    if (!this.canEdit) return;
    useStore.setState({ animating: true });
    this.binding.step(dir);
    setTimeout(() => useStore.setState({ animating: false }), 500);
  }
  settle(ms: number) { this.binding.settle(ms); }
  settleEnd(ms: number) { this.binding.settleEnd(ms); }
  startAI() { this.binding.startAI(); }
  undoAI() { this.binding.undoAI(); }
  asAI<T>(fn: () => T): T {
    this.flush(LOCAL);
    const was = this.origin;
    this.origin = AI;
    try { return fn(); } finally { this.flush(AI); this.origin = was; }
  }
  setLook(p: Partial<Look>) {
    if (!this.canEdit) return;
    const b = useStore.getState().board;
    const look = { ...b.look!, ...p };
    useStore.setState({ board: { ...b, look } });
    applyLook(look);
  }
  async drain(ms: number) {
    this.flush();
    this.provider.sendNow();
    for (const t = Date.now(); this.provider.hasPending && this.link === "live" && Date.now() - t < ms; ) await new Promise((r) => setTimeout(r, 50));
  }
  close() {
    if (this.closed) return;
    if (this.active) { this.binding.stop(); this.stash(); }
    this.closed = true;
    this.active = false;
    clearTimeout(this.timer); clearTimeout(this.stashTimer); clearTimeout(this.dropTimer);
    this.unsub?.();
    const { provider, idb } = this;
    provider?.sendNow();
    // edits just made: give them a moment to be acknowledged before hanging up (they are in the local copy anyway)
    const bye = () => { provider?.destroy(); void idb?.destroy(); };
    if (provider?.hasPending && this.link === "live") { const t = Date.now(); const i = setInterval(() => { if (!provider.hasPending || Date.now() - t > 3000) { clearInterval(i); bye(); } }, 100); }
    else bye();
    if (live === this) setLive(null);
  }

  setPresence(p: Partial<PeerView>) {
    this.presence = { ...this.presence, ...p };
    if (p.drag === undefined && "drag" in p) delete this.presence.drag;
    this.provider.setPresence(this.presence);
  }
  private shownSel = "";
  private showSelection() {
    const sel = useStore.getState().board.nodes.filter((n) => n.selected && !isGhostNode(n)).slice(0, 60).map((n) => n.id);
    const k = sel.join();
    if (k === this.shownSel) return;
    this.shownSel = k;
    this.setPresence({ sel });
  }

  // ---------- private parts ----------
  private setRole(r: Role) {
    this.role = r;
    if (!this.active) return;
    const was = useLive.getState().role;
    useLive.setState({ role: r });
    document.documentElement.dataset.role = r;
    if (was !== r && (was === "viewer") !== (r === "viewer")) useStore.setState({ note: r === "viewer" ? "The owner changed your access: you can now only view this board." : "You can now edit this board." });
  }
  private setLink(l: Link) {
    this.link = l;
    if (this.active) useLive.setState({ link: l });
    if (l === "denied" || l === "gone") void this.lost(l);
    if (l === "signin" && this.active) useStore.setState({ error: "Your sign-in has ended. Sign in again in Settings → Account; your edits are kept on this device until then." });
    if (l === "outdated" && this.active) useStore.setState({ error: "This board was saved by a newer version of Better Notes. Please update the app to keep editing it." });
    if (l === "full" && this.active) useStore.setState({ error: "This board is too big to sync. Delete or move some cards to another board." });
    if (l === "denied" || l === "gone" || l === "outdated" || l === "signin" || l === "full") this.onFirst?.(isSeeded(this.doc));
  }
  /** Access ended or the board was deleted. Edits that never reached the server are kept as a copy. */
  private async lost(why: Link) {
    const rescue = !leaving.has(this.id) && this.provider?.hasPending && isSeeded(this.doc);
    const copy = rescue ? docToBoard(this.doc, "") : null;
    const wasActive = this.active;
    this.close();
    await forget(this.id);
    let more = "";
    if (copy) more = await keepCopy(copy);
    await Promise.race([api.cloud?.refresh(), new Promise((r) => setTimeout(r, 2500))]);
    if (leaving.has(this.id)) return; // (whoever asked for it opens the next board)
    if (wasActive) {
      useStore.setState({ error: (NOTES[why] ?? "") + more });
      await useStore.getState().leaveBoard(this.id);
    } else if (more) useStore.setState({ note: (NOTES[why] ?? "") + more });
  }
  /** This device's copy is of an earlier life of the board. */
  private async restart() {
    const copy = this.provider.hasPending && isSeeded(this.doc) ? docToBoard(this.doc, "") : null;
    const wasActive = this.active;
    this.close();
    await forget(this.id);
    const more = copy ? await keepCopy(copy) : "";
    if (more) useStore.setState({ note: more.trim() });
    if (wasActive) await openLive(this.id); else this.onFirst?.(false);
  }

  private stash() {
    const b = useStore.getState().board;
    if (b.id !== this.id) return;
    const nodes = b.nodes.filter(isGhostNode), edges = b.edges.filter(isGhostEdge);
    const marks = b.nodes.flatMap((n) => { const d = n.data as { proposal?: unknown; del?: unknown }; return !isGhostNode(n) && (d.proposal || d.del) ? [[n.id, d.proposal, d.del]] : []; });
    const gone = b.edges.filter((e) => e.data?.del && !isGhostEdge(e)).map((e) => e.id);
    const any = nodes.length || edges.length || marks.length || gone.length;
    store.set(`bn.ghosts:${uid()}:${this.id}`, any ? JSON.stringify({ nodes, edges, marks, gone }) : null);
  }
  private restoreGhosts(b: Board): Board {
    try {
      const g = JSON.parse(store.get(`bn.ghosts:${uid()}:${this.id}`) ?? "null") as { nodes: AppNode[]; edges: NoteEdge[]; marks: [string, unknown, unknown][]; gone: string[] } | null;
      if (!g) return b;
      const marks = new Map(g.marks.map((m) => [m[0], m]));
      const nodes = [...b.nodes.map((n) => { const m = marks.get(n.id); return m ? ({ ...n, data: { ...n.data, ...(m[1] ? { proposal: m[1] } : {}), ...(m[2] ? { del: m[2] } : {}) } } as AppNode) : n; }), ...g.nodes.filter((n) => !b.nodes.some((x) => x.id === n.id))];
      const have = new Set(nodes.map((n) => n.id)), gone = new Set(g.gone);
      const edges = [...b.edges.map((e) => (gone.has(e.id) ? { ...e, data: { ...e.data, del: true } } : e)), ...g.edges.filter((e) => have.has(e.source) && have.has(e.target) && !b.edges.some((x) => x.id === e.id))];
      return { ...b, nodes, edges };
    } catch { return b; }
  }
}

/** Keep edits that can't be synced any more as a copy of one's own. Says what happened. */
async function keepCopy(b: Board): Promise<string> {
  const name = `${b.name || "Untitled"} (my copy)`;
  const copy: Board = { ...b, id: crypto.randomUUID().replace(/-/g, "").slice(0, 16), name, updatedAt: Date.now() };
  delete copy.look;
  try {
    if (api.web) {
      const { download } = await import("../web/backend");
      download(name + ".json", JSON.stringify(copy, null, 1), "application/json");
      return ` Your latest edits hadn't been synced, so a copy was downloaded as "${name}.json".`;
    }
    await api.boards.save(copy);
    return ` Your latest edits hadn't been synced, so they were kept on this computer as "${name}".`;
  } catch { return ""; }
}

function leave() {
  if (live) return; // another online board took over
  useLive.setState({ id: null, people: [], peers: {}, follow: null, pending: false });
  delete document.documentElement.dataset.cloud;
  delete document.documentElement.dataset.role;
  applyLook(prefLook());
}

let opening = 0;
/** Open an online board. False (with a message) when it can't be shown. */
export async function openLive(id: string, extra: { fitOnly?: string[] } = {}): Promise<boolean> {
  const mine = ++opening;
  if (live) await live.drain(300);
  const s = new Session(id);
  const ok = await s.start();
  if (mine !== opening) { s.close(); return false; } // another board was chosen meanwhile
  if (!ok) {
    s.close();
    if (!useStore.getState().error) useStore.setState({ error: "Couldn't open this board: the sync server can't be reached and there is no copy on this device yet." });
    return false;
  }
  s.show(extra);
  return true;
}
/** Another (local) board is being opened: an online board still loading must not pop up over it. */
export const cancelOpening = () => { opening++; };

export const presence = (p: Partial<PeerView>) => { (live as Session | null)?.setPresence(p); };

/** An online board as it is now (open or not); null when there is nothing to read here. */
export async function readBoard(id: string): Promise<Board | null> {
  if (live?.id === id) { live.flush(); return docToBoard((live as Session).doc, id); }
  const s = new Session(id);
  try {
    await s.startFresh(6000);
    return isSeeded(s.doc) ? docToBoard(s.doc, id) : null;
  } finally { s.close(); }
}

/** how many boards have edits only this device has */
export const unsynced = () => pendingIds().length;

/** Send edits made offline on other boards than the open one. */
export async function syncPending() {
  for (const id of pendingIds()) {
    if (live?.id === id || !api.cloud?.me()) continue;
    const s = new Session(id);
    await s.start(15_000);
    for (const t = Date.now(); s.provider?.hasPending && Date.now() - t < 20_000; ) await new Promise((r) => setTimeout(r, 200));
    s.close();
  }
}

/** Keep a copy of every board of the account on this device, one at a time, so each opens offline. */
let keeping = false, keptAt = 0;
export async function keepCopies() {
  if (keeping || !api.cloud?.me() || api.cloud.offline() || Date.now() - keptAt < 30 * 60_000) return;
  keeping = true;
  keptAt = Date.now();
  const key = `bn.kept:${uid()}`;
  let kept: Record<string, number> = {};
  try { kept = JSON.parse(store.get(key) ?? "{}"); } catch { /* from the start */ }
  try {
    for (const b of useStore.getState().boards) {
      if (!b.cloud || kept[b.id] === b.updatedAt || live?.id === b.id || api.cloud.offline()) continue;
      const s = new Session(b.id);
      let fresh = false;
      try { fresh = await s.startFresh(); } finally { s.close(); }
      if (fresh) { kept[b.id] = b.updatedAt; store.set(key, JSON.stringify(kept)); }
      await new Promise((r) => setTimeout(r, 400));
    }
  } finally { keeping = false; }
}
