import { api } from "../api";
import type { PostgrestError, SupabaseClient, User } from "@supabase/supabase-js";
import type { Board, BoardMeta, Cloud, GroupMeta, LinkInfo, Me, Role, Target } from "../types";

/**
 * Online boards and the people on them, for the web version and the desktop app alike. Lists, invites and permissions
 * go straight to the database, where row level security and the functions in supabase/migrations decide; a board's
 * content goes through the live sync server (src/live, sync/).
 */
export interface CloudConfig { url: string; key: string; sync: string; site: string }
/** what the app was built with; null: no cloud (everything stays on this computer) */
export function cloudConfig(): CloudConfig | null {
  const e = import.meta.env as Record<string, string | undefined>;
  const url = e.VITE_SUPABASE_URL, key = e.VITE_SUPABASE_ANON_KEY, sync = e.VITE_SYNC_URL;
  if (!url || !key) return null;
  if (!sync) { console.warn("VITE_SYNC_URL is not set: cloud boards are off."); return null; }
  return { url, key, sync: sync.replace(/\/$/, ""), site: (e.VITE_SITE_URL ?? "").replace(/\/?$/, "/") };
}

export interface CloudKit {
  cloud: Cloud;
  list(): Promise<BoardMeta[]>;
  load(id: string): Promise<Board | null>;
  /** other boards of the same group, for the assistant */
  siblings(id: string): Promise<{ name: string; boards: Board[] } | null>;
  share(html: string, boardId: string): Promise<{ ok: boolean; url?: string; error?: string }>;
  shares(): Promise<{ boardId: string; url: string }[]>;
  unshare(boardId: string): Promise<void>;
  deleteAccount(): Promise<void>;
  uid: string;
}

const transient = (e: PostgrestError) => !/^(\d|PGRST|P0)/.test(e.code ?? "");
/** (the database calls a space a group) */
const inWords = (m: string) => m.replace(/\bgroup\b/g, "space");
const readable = (e: { message: string; code?: string }) =>
  transient(e as PostgrestError) ? "Couldn't reach the server. Check your connection and try again." : inWords(e.message);
const timeout = <T>(p: PromiseLike<T>, ms: number) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("The server didn't answer.")), ms))]);

export function makeCloud(sb: SupabaseClient, user: Pick<User, "id" | "email" | "user_metadata">, cfg: CloudConfig, how: { signIn(): void; signOut(): Promise<void> }): CloudKit {
  const uid = user.id;
  const cacheKey = `bn.cloud:${uid}`;
  let cache: { boards: BoardMeta[]; groups: GroupMeta[]; me: Me } = {
    boards: [], groups: [],
    me: { uid, email: user.email ?? (user.user_metadata?.user_name as string) ?? "your account", username: "", name: String(user.user_metadata?.full_name ?? user.user_metadata?.name ?? ""), color: 0 },
  };
  try { cache = { ...cache, ...JSON.parse(localStorage.getItem(cacheKey) ?? "{}") }; } catch { /* first time */ }
  const keep = () => { try { localStorage.setItem(cacheKey, JSON.stringify(cache)); } catch { /* full */ } };
  let offline = false;

  const rpc = async <T,>(fn: string, args: Record<string, unknown> = {}): Promise<T> => {
    const { data, error } = await sb.rpc(fn, args);
    if (error) throw new Error(readable(error));
    return data as T;
  };
  async function refresh(): Promise<void> {
    type B = { id: string; name: string; updated_at: number; role: Role; group_id: string | null; group_name: string | null; owner_name: string | null; mine: boolean; shared: boolean };
    const [b, g, p] = await timeout(Promise.all([
      sb.rpc("my_boards"), sb.rpc("my_groups"), sb.from("people").select("username,display_name,color").eq("user_id", uid).maybeSingle(),
    ]), 7000);
    const err = b.error ?? g.error ?? p.error;
    if (err) throw new Error(readable(err));
    cache = {
      boards: (b.data as B[]).map((r) => ({
        id: r.id, name: r.name, updatedAt: r.updated_at, group: r.group_name ?? undefined,
        cloud: { role: r.role, groupId: r.group_id ?? undefined, mine: r.mine, owner: r.owner_name ?? undefined, shared: r.shared },
      })),
      groups: g.data as GroupMeta[],
      me: p.data ? { ...cache.me, username: p.data.username, name: p.data.display_name, color: p.data.color } : { ...cache.me, username: "" },
    };
    keep();
  }
  const token = async (fresh?: boolean): Promise<string | null> => {
    const r = fresh ? await sb.auth.refreshSession() : await sb.auth.getSession();
    return r.data.session?.access_token ?? null;
  };
  /** Tell the sync server that people or roles on these boards changed, so it acts at once (it would notice within the hour anyway). */
  async function tell(ids: string[]) {
    const t = await token().catch(() => null);
    if (!t) return;
    await Promise.all(ids.map((id) => fetch(`${cfg.sync}/board/${id}/refresh`, { method: "POST", headers: { authorization: `Bearer ${t}` } }).catch(() => {})));
  }
  const boardsOf = (t: Target) => ("board" in t ? [t.board] : cache.boards.filter((b) => b.cloud?.groupId === t.group).map((b) => b.id));
  const args = (t: Target) => ("board" in t ? { p_board: t.board, p_group: null } : { p_board: null, p_group: t.group });
  const meta = (id: string) => cache.boards.find((b) => b.id === id);

  async function removeBoard(id: string) {
    const t = await token();
    const r = t ? await fetch(`${cfg.sync}/board/${id}`, { method: "DELETE", headers: { authorization: `Bearer ${t}` } }).catch(() => null) : null;
    if (!r) throw new Error("Couldn't reach the server. Check your connection and try again.");
    if (!r.ok) throw new Error(r.status === 403 ? "Only the board's owner can delete it." : "Couldn't delete the board. Try again in a moment.");
    cache.boards = cache.boards.filter((b) => b.id !== id);
    keep();
    await sb.from("chats").delete().eq("board_id", id);
  }

  // (after a #, which browsers keep to themselves: the link never reaches a server log)
  const joinUrl = (token: string) => new URL(`#join=${token}`, cfg.site !== "/" ? cfg.site : location.origin + location.pathname).href;

  type P = { user_id: string; role: Role; via?: string; username: string | null; display_name: string | null; color: number | null };
  const cloud: Cloud = {
    me: () => cache.me,
    signIn: how.signIn,
    signOut: how.signOut,
    has: (id) => !!meta(id),
    meta,
    groups: () => cache.groups,
    offline: () => offline,
    async refresh() { try { await refresh(); offline = false; } catch (e) { offline = true; console.warn("online boards:", (e as Error).message); } },
    async create(b, groupId) {
      const row = { id: b.id, name: b.name ?? "", data: b, updated_at: Math.round(b.updatedAt), group_id: groupId ?? null };
      const { error } = await sb.from("boards").insert(row);
      if (error) throw new Error("Couldn't create the board: " + readable(error));
      const g = cache.groups.find((x) => x.id === groupId);
      cache.boards = [{ id: b.id, name: b.name, updatedAt: row.updated_at, group: g?.name, cloud: { role: "owner", groupId, mine: true, owner: cache.me.username, shared: (g?.people ?? 1) > 1 } }, ...cache.boards];
      keep();
    },
    remove: removeBoard,
    async move(id, groupId) { await rpc("move_board", { p_board: id, p_group: groupId }); await tell([id]); },
    async newGroup(name) {
      const { data, error } = await sb.from("groups").insert({ name: name.trim().slice(0, 40) }).select("id").single();
      if (error) throw new Error(readable(error));
      return data.id as string;
    },
    async renameGroup(id, name) { const { error } = await sb.from("groups").update({ name: name.trim().slice(0, 40) }).eq("id", id); if (error) throw new Error(readable(error)); },
    async deleteGroup(id) {
      const ids = boardsOf({ group: id });
      const { error } = await sb.from("groups").delete().eq("id", id);
      if (error) throw new Error(readable(error));
      await tell(ids);
    },
    async people(t) {
      const rows = "board" in t ? await rpc<P[]>("board_people", { p_board: t.board }) : await rpc<P[]>("group_people", { p_group: t.group });
      return rows.map((r) => ({ userId: r.user_id, role: r.role, via: r.via ?? "group", username: r.username ?? "", name: r.display_name ?? "", color: r.color ?? 0 }))
        .sort((a, b) => Number(b.role === "owner") - Number(a.role === "owner") || a.username.localeCompare(b.username));
    },
    async waiting(t) { return (await rpc<{ id: string; role: Role; username: string | null; display_name: string | null }[]>("waiting_invites", args(t))).map((r) => ({ id: r.id, role: r.role, username: r.username ?? "", name: r.display_name ?? "" })); },
    invite: async (username, role, t) => { const why = await rpc<string | null>("invite", { p_username: username, p_role: role, ...args(t) }); return why && inWords(why); },
    async invites() {
      return (await rpc<{ id: string; kind: "board" | "group"; name: string; role: Role; username: string | null; display_name: string | null; boards: number }[]>("my_invites"))
        .map((r) => ({ id: r.id, kind: r.kind, name: r.name, role: r.role, from: r.username ?? "", fromName: r.display_name ?? "", boards: r.boards }));
    },
    answer: (id, accept) => rpc<string | null>("answer_invite", { p_id: id, accept }),
    cancelInvite: (id) => rpc("cancel_invite", { p_id: id }),
    async link(t) {
      if (cfg.site === "/" && !api?.web) return undefined; // (this app doesn't know the website's address)
      const [r] = await rpc<{ token: string; role: "editor" | "viewer" }[]>("get_link", args(t));
      return r ? { url: joinUrl(r.token), role: r.role } : null;
    },
    async setLink(t, role) {
      const token = await rpc<string | null>("set_link", { p_role: role, ...args(t) });
      return token && role ? { url: joinUrl(token), role } : null;
    },
    async peekLink(token) {
      const [r] = await rpc<{ kind: "board" | "group"; id: string; name: string; role: Role; username: string | null; display_name: string | null; boards: number; mine: LinkInfo["mine"] }[]>("peek_link", { p_token: token });
      return r ? { kind: r.kind, id: r.id, name: r.name, role: r.role, from: r.username ?? "", fromName: r.display_name ?? "", boards: r.boards, mine: r.mine } : null;
    },
    joinLink: (token) => rpc<string | null>("join_link", { p_token: token }),
    async setRole(userId, role, t) { await rpc("set_role", { p_user: userId, p_role: role, ...args(t) }); await tell(boardsOf(t)); },
    async removePerson(userId, t) { await tell((await rpc<string[]>("remove_person", { p_user: userId, ...args(t) })) ?? []); },
    async handOver(userId, t) {
      if ("board" in t) await rpc("hand_over_board", { p_board: t.board, p_user: userId }); else await rpc("hand_over_group", { p_group: t.group, p_user: userId });
      await tell(boardsOf(t));
    },
    usernameFree: (name) => rpc<boolean>("username_free", { name }),
    async setUsername(name, display) {
      const r = await rpc<{ username: string | null; display_name: string; color: number } | null>("set_username", { name, display });
      if (!r?.username) return "That username is taken.";
      cache.me = { ...cache.me, username: r.username, name: r.display_name, color: r.color };
      keep();
      return null;
    },
    sharedBoards: () => rpc("my_shared_boards"),
    settings: {
      async load() {
        const { data, error } = await sb.from("profiles").select("prefs,settings").maybeSingle();
        if (error) throw new Error(readable(error));
        return { prefs: data?.prefs ?? {}, settings: data?.settings ?? {} };
      },
      async save(prefs, settings) {
        const was = await cloud.settings.load();
        const { error } = await sb.from("profiles").upsert({ user_id: uid, prefs: { ...was.prefs, ...prefs }, settings: { ...was.settings, ...settings } });
        if (error) throw new Error(readable(error));
      },
    },
    live: { url: cfg.sync, token },
    history: {
      async list(board) {
        const { data, error } = await sb.from("board_history").select("saved_at,at:data->updatedAt").eq("board_id", board).order("saved_at", { ascending: false }).limit(100);
        if (error) throw new Error(readable(error));
        return (data as unknown as { saved_at: number; at: number | null }[]).map((r) => ({ key: r.saved_at, at: typeof r.at === "number" ? r.at : r.saved_at }));
      },
      async get(board, key) {
        const { data, error } = await sb.from("board_history").select("data").eq("board_id", board).eq("saved_at", key).maybeSingle();
        if (error) throw new Error(readable(error));
        return (data?.data as Board | undefined) ?? null;
      },
      async keep(b) { await rpc("keep_version", { p_board: b.id, p_name: b.name ?? "", p_data: b }); },
    },
  };

  const shareUrl = (id: string) => new URL(`share.html?s=${encodeURIComponent(id)}`, cfg.site !== "/" ? cfg.site : location.href).href;
  return {
    cloud, uid,
    list: async () => cache.boards, // (kept up to date by cloud.refresh; never waits for the network)
    async load(id) {
      const { data, error } = await sb.from("boards").select("name,data").eq("id", id).maybeSingle();
      if (error) throw new Error(readable(error));
      return data ? ({ ...data.data, id, name: data.name } as Board) : null;
    },
    async siblings(id) {
      const gid = meta(id)?.cloud?.groupId;
      const ids = gid ? cache.boards.filter((b) => b.cloud?.groupId === gid && b.id !== id).map((b) => b.id).slice(0, 60) : [];
      if (!ids.length) return null;
      const { data } = await sb.from("boards").select("id,name,data").in("id", ids);
      return { name: meta(id)!.group ?? "", boards: (data ?? []).map((r) => ({ ...r.data, id: r.id, name: r.name }) as Board) };
    },
    async share(html, boardId) {
      const { data, error } = await sb.from("shares").upsert({ user_id: uid, board_id: boardId, html, updated_at: new Date().toISOString() }, { onConflict: "user_id,board_id" }).select("id").single();
      if (error) return { ok: false, error: "Couldn't make the snapshot: " + readable(error) };
      return { ok: true, url: shareUrl(data.id) };
    },
    async shares() {
      const { data, error } = await sb.from("shares").select("id,board_id");
      if (error) throw new Error(readable(error));
      return data.map((r) => ({ boardId: r.board_id, url: shareUrl(r.id) }));
    },
    async unshare(boardId) {
      const { error } = await sb.from("shares").delete().eq("board_id", boardId);
      if (error) throw new Error(readable(error));
    },
    async deleteAccount() {
      await refresh();
      // through the sync server, so people on them are disconnected and the live copies are wiped too
      for (const b of cache.boards.filter((x) => x.cloud?.mine)) await removeBoard(b.id);
      await rpc("delete_my_account");
      try { localStorage.removeItem(cacheKey); } catch { /* ignore */ }
    },
  };
}

/** The assistant's view of another board: its cards and links. */
export const slim = (b: Board) => ({
  id: b.id, name: b.name || "Untitled",
  nodes: (b.nodes ?? []).filter((x) => x.type === "card" && !x.data?.ghost).map((x) => ({ id: x.id, title: x.data?.title ?? "", bullets: (x.data as { bullets?: string }).bullets ?? "", kind: (x.data as { kind?: string }).kind ?? "idea" })),
  edges: (b.edges ?? []).filter((x) => !(x.data as { ghost?: boolean } | undefined)?.ghost).map((x) => ({ from: x.source, to: x.target, label: typeof x.label === "string" ? x.label : "" })),
});
