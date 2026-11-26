import { createClient, type PostgrestError, type Session, type SupabaseClient } from "@supabase/supabase-js";
import type { Board, BoardMeta } from "../types";
import { DEFAULT_SETTINGS, bucket, type Backend, type UsageData } from "./backend";
import { showLogin } from "./Login";

/**
 * Boards, chats, settings and preferences kept in the user's Supabase account. The browser talks to the database
 * directly; row level security (supabase/migrations) makes sure each account only ever reaches its own rows.
 */

/** Tell the user something went wrong, through the app's own toast (the store loads after this module). */
const report = (msg: string) => { import("../store").then(({ useStore }) => useStore.setState({ error: msg })).catch(() => console.error(msg)); };
/** Postgres / PostgREST errors are final; anything else (no network, timeouts) is worth retrying. */
const transient = (e: PostgrestError) => !/^(\d|PGRST)/.test(e.code ?? "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function connectCloud(url: string, key: string, root: HTMLElement): Promise<Backend> {
  const sb = createClient(url, key, { auth: { flowType: "pkce", storageKey: "bn-auth", detectSessionInUrl: true, persistSession: true, autoRefreshToken: true } });
  let session: Session | null = (await sb.auth.getSession()).data.session;
  // back from a sign-in link or Google/GitHub: drop ?code=… from the address bar
  const q = new URLSearchParams(location.search);
  const urlError = q.get("error_description");
  if (q.has("code") || q.has("error")) history.replaceState(null, "", location.pathname);
  if (!session) session = await showLogin(sb, root, urlError);
  sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_OUT") location.reload(); });
  const uid = session.user.id;

  // (retried: right after signing in the first request can be refused with "JWT issued at future" when clocks differ slightly)
  const loadStart = async () => {
    const [prof, chatRows] = await Promise.all([
      sb.from("profiles").select("settings,prefs,usage").maybeSingle(),
      sb.from("chats").select("board_id,data"),
    ]);
    if (prof.error) throw new Error(prof.error.message);
    if (chatRows.error) throw new Error(chatRows.error.message);
    return [prof, chatRows] as const;
  };
  const [prof, chatRows] = await loadStart().catch(() => sleep(1500).then(loadStart)).catch(() => sleep(3000).then(loadStart));

  // ---- profile (settings, preferences, usage): one row, written a moment after the last change ----
  const profile = {
    settings: { ...DEFAULT_SETTINGS, ...(prof.data?.settings ?? {}) } as typeof DEFAULT_SETTINGS,
    prefs: (prof.data?.prefs ?? {}) as Record<string, unknown>,
    usage: { total: bucket(), days: {}, ...(prof.data?.usage ?? {}) } as UsageData,
  };
  let profTimer: ReturnType<typeof setTimeout> | undefined;
  let profWaiting = false;
  let profWriting = 0;
  const saveProfile = () => {
    clearTimeout(profTimer);
    profWaiting = true;
    profTimer = setTimeout(async () => {
      profWaiting = false;
      profWriting++;
      const { error } = await sb.from("profiles").upsert({ user_id: uid, ...profile });
      profWriting--;
      if (error) { if (transient(error)) saveProfile(); else report("Couldn't save your settings: " + error.message); }
    }, 800);
  };

  // ---- chats: all loaded up front (the app reads them synchronously), each written a moment after it changes ----
  const chats = new Map<string, Record<string, unknown>>((chatRows.data ?? []).map((r) => [r.board_id, r.data]));
  const chatTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const saveChat = (id: string) => {
    clearTimeout(chatTimers.get(id));
    const t = setTimeout(async () => {
      const { error } = await sb.from("chats").upsert({ user_id: uid, board_id: id, data: chats.get(id) ?? {} });
      if (chatTimers.get(id) === t) chatTimers.delete(id); // (a newer change may have queued another write meanwhile)
      if (error && transient(error)) saveChat(id);
    }, 1000);
    chatTimers.set(id, t);
  };

  // ---- boards: saves of one board run one after another; each carries the version it was based on ----
  const versions = new Map<string, number>(); // board id -> version this tab last loaded or wrote
  const stale = new Set<string>(); // changed elsewhere since we loaded it: stop writing until it is reloaded
  const latest = new Map<string, Board>(); // newest copy waiting to be written
  const running = new Map<string, Promise<void>>();

  async function write(b: Board): Promise<"ok" | "retry" | "stop"> {
    const row = { name: b.name ?? "", data: b, updated_at: Math.round(b.updatedAt) };
    const v = versions.get(b.id);
    if (v === undefined) {
      const { data, error } = await sb.from("boards").insert({ id: b.id, ...row }).select("version").single();
      if (!error) { versions.set(b.id, data.version); return "ok"; }
      if (error.code !== "23505") return transient(error) ? "retry" : (report("Couldn't save the board: " + error.message), "stop");
      // already there (made in another tab or device): fall through to the stale-copy handling below
    } else {
      const { data, error } = await sb.from("boards").update({ ...row, version: v + 1 }).eq("id", b.id).eq("version", v).select("version");
      if (error) return transient(error) ? "retry" : (report("Couldn't save the board: " + error.message), "stop");
      if (data.length) { versions.set(b.id, v + 1); return "ok"; }
    }
    stale.add(b.id);
    report(`"${b.name || "This board"}" was changed in another tab or on another device, so this copy is no longer being saved. Reload the page to get the latest version.`);
    return "stop";
  }
  async function pump(id: string) {
    let warned = false;
    while (latest.has(id)) {
      const b = latest.get(id)!;
      latest.delete(id);
      if (stale.has(id)) continue;
      const r = await write(b);
      if (r === "retry") {
        if (!warned) { warned = true; report("Couldn't reach the server. Your board will be saved when the connection is back; keep this tab open."); }
        if (!latest.has(id)) latest.set(id, b);
        await sleep(5000);
      }
    }
    running.delete(id);
  }

  const boards: Backend["boards"] = {
    async list(): Promise<BoardMeta[]> {
      const { data, error } = await sb.from("boards").select("id,name,grp,updated_at").order("updated_at", { ascending: false });
      if (error) throw new Error(error.message);
      return data.map((r) => ({ id: r.id, name: r.name, updatedAt: r.updated_at, group: r.grp || undefined }));
    },
    async load(id) {
      await running.get(id); // never read back a board while our own write of it is still on its way
      const { data, error } = await sb.from("boards").select("data,version").eq("id", id).maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) return null;
      versions.set(id, data.version);
      stale.delete(id);
      return { ...data.data, id } as Board;
    },
    async save(b) {
      latest.set(b.id, b);
      if (!running.has(b.id)) running.set(b.id, pump(b.id));
      await running.get(b.id);
      return !stale.has(b.id);
    },
    async remove(id) {
      latest.delete(id);
      await running.get(id);
      const [a, c] = await Promise.all([sb.from("boards").delete().eq("id", id), sb.from("chats").delete().eq("board_id", id)]);
      if (a.error || c.error) throw new Error((a.error ?? c.error)!.message);
      versions.delete(id);
      chats.delete(id);
      return true;
    },
    async setGroup(id, name) {
      const n = String(name ?? "").trim().slice(0, 40);
      const { error } = await sb.from("boards").update({ grp: n || null }).eq("id", id);
      if (error) throw new Error(error.message);
      return true;
    },
  };

  const shareUrl = (id: string) => new URL(`share.html?s=${encodeURIComponent(id)}`, location.href).href;

  return {
    prefs: profile.prefs,
    setPref(k, v) { profile.prefs[k] = v; saveProfile(); },
    boards,
    chats: {
      load: (id) => chats.get(id) ?? null,
      save(id, part, v) { chats.set(id, { ...chats.get(id), [part]: v }); saveChat(id); },
    },
    settings: {
      get: () => profile.settings,
      set(p) { Object.assign(profile.settings, p); saveProfile(); },
    },
    usage: {
      get: () => profile.usage,
      set(d) { profile.usage = d; saveProfile(); },
    },
    async share(_name, html, boardId) {
      if (!boardId) return { ok: false, error: "Nothing to share." };
      await running.get(boardId);
      const { data, error } = await sb.from("shares").upsert({ user_id: uid, board_id: boardId, html, updated_at: new Date().toISOString() }, { onConflict: "user_id,board_id" }).select("id").single();
      if (error) return { ok: false, error: "Couldn't share the board: " + error.message };
      return { ok: true, url: shareUrl(data.id) };
    },
    account: {
      email: session.user.email ?? session.user.user_metadata?.user_name ?? "your account",
      async signOut() {
        localStorage.removeItem("bnweb:anthropicKey"); // a shared computer must not keep the next person on your key
        await sb.auth.signOut();
        location.reload();
      },
      async deleteAccount() {
        const { error } = await sb.rpc("delete_my_account");
        if (error) throw new Error(error.message);
        localStorage.removeItem("bnweb:anthropicKey");
        await sb.auth.signOut().catch(() => {});
        localStorage.removeItem("bn-auth");
        location.reload();
      },
      async shares() {
        const { data, error } = await sb.from("shares").select("id,board_id");
        if (error) throw new Error(error.message);
        return data.map((r) => ({ boardId: r.board_id, url: shareUrl(r.id) }));
      },
      async unshare(boardId) {
        const { error } = await sb.from("shares").delete().eq("board_id", boardId);
        if (error) throw new Error(error.message);
      },
    },
    busy: () => running.size > 0 || profWaiting || profWriting > 0 || chatTimers.size > 0,
  };
}

export type { SupabaseClient };
