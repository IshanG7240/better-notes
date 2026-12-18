import { createClient, type Session } from "@supabase/supabase-js";
import { forgetAll } from "../live/forget";
import type { Api } from "../api";
import type { BoardMeta, Cloud } from "../types";
import { makeCloud, slim, type CloudConfig } from "./cloud";
import { overlayLogin } from "./Login";

/**
 * The desktop app with online boards: files on this computer as always, plus the account's boards when signed in.
 * Chats and AI keys stay on this computer; settings follow the account (collab/settings.ts). Starting up never waits for the network.
 */
export async function desktopApi(base: Api, cfg: CloudConfig): Promise<Api> {
  const auth = base.auth!;
  const storage = { getItem: (k: string) => auth.get(k), setItem: (k: string, v: string) => auth.set(k, v), removeItem: (k: string) => auth.remove(k) };
  const raw = await auth.get("bn-auth").catch(() => null);
  let user: Session["user"] | null = null;
  try { user = raw ? (JSON.parse(raw) as Session).user ?? null : null; } catch { /* not signed in */ }
  const sb = createClient(cfg.url, cfg.key, { auth: { flowType: "pkce", storageKey: "bn-auth", detectSessionInUrl: false, persistSession: true, autoRefreshToken: true, storage } });

  const settle = async () => {
    const [{ useStore, persistBoard }, { live }] = await Promise.all([import("../store"), import("../live/current")]);
    await persistBoard(useStore.getState().board).catch(() => {});
    await live?.drain(1500);
  };
  const signIn = () => overlayLogin(sb, auth, async () => { await settle(); location.reload(); });
  if (!user) {
    const none = async () => { throw new Error("Sign in first (Settings → Account)."); };
    const cloud: Cloud = {
      me: () => null, signIn, signOut: async () => {}, has: () => false, meta: () => undefined, groups: () => [], offline: () => false, refresh: async () => {},
      create: none, remove: none, move: none, newGroup: none, renameGroup: none, deleteGroup: none, people: none, waiting: none, invite: none,
      invites: async () => [], answer: none, cancelInvite: none, link: async () => undefined, setLink: none, peekLink: none, joinLink: none, setRole: none, removePerson: none, handOver: none, usernameFree: none, setUsername: none,
      sharedBoards: async () => [], settings: { load: none, save: none }, live: { url: cfg.sync, token: async () => null }, history: { list: none, get: none, keep: none },
    };
    return { ...base, cloud };
  }

  const uid = user.id;
  const out = async () => {
    await settle();
    await forgetAll(uid);
    localStorage.removeItem(`bn.cloud:${uid}`);
    await sb.auth.signOut({ scope: "local" }).catch(() => {});
    await auth.remove("bn-auth");
    location.reload();
  };
  const kit = makeCloud(sb, user, cfg, { signIn, signOut: out });
  const mine = (id: string) => kit.cloud.has(id);
  return {
    ...base,
    cloud: kit.cloud,
    account: {
      email: kit.cloud.me()!.email,
      signOut: out,
      async deleteAccount() {
        await kit.deleteAccount();
        await forgetAll(uid);
        await auth.remove("bn-auth");
        location.reload();
      },
      shares: kit.shares,
      unshare: kit.unshare,
    },
    // a link for an online board (when the app knows the website's address), a file for one on this computer
    share: { save: (name, html, boardId) => (boardId && mine(boardId) && cfg.site !== "/" ? kit.share(html, boardId) : base.share.save(name, html)) },
    boards: {
      async list(): Promise<BoardMeta[]> {
        const [a, b] = await Promise.all([base.boards.list(), kit.list()]);
        return [...a, ...b].sort((x, y) => y.updatedAt - x.updatedAt);
      },
      load: (id) => (mine(id) ? kit.load(id) : base.boards.load(id)),
      save: (b) => base.boards.save(b),
      remove: (id) => base.boards.remove(id),
      setGroup: (id, name) => base.boards.setGroup(id, name),
    },
    ai: {
      ...base.ai,
      async agent(req) {
        const r = req as { boardId?: string };
        if (!r.boardId || !mine(r.boardId)) return base.ai.agent(req);
        const s = await kit.siblings(r.boardId).catch(() => null);
        return base.ai.agent({ ...r, siblings: s?.boards.map(slim) ?? [], groupName: s?.name ?? "" });
      },
    },
  };
}
