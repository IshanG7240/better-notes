import { createClient, type Session } from "@supabase/supabase-js";
import { keepJoin } from "../collab/joinlink";
import { forgetAll } from "../live/forget";
import { DEFAULT_SETTINGS, bucket, type Backend, type UsageData } from "./backend";
import { makeCloud, type CloudConfig } from "./cloud";
import { showLogin } from "./Login";

/** The web version with an account: boards through makeCloud; chats, settings and preferences in the account too. */
const report = (msg: string) => { import("../store").then(({ useStore }) => useStore.setState({ error: msg })).catch(() => console.error(msg)); };
/** Postgres / PostgREST errors are final; anything else (no network, timeouts) is worth retrying. */
const transient = (e: { code?: string }) => !/^(\d|PGRST)/.test(e.code ?? "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function connectCloud(cfg: CloudConfig, root: HTMLElement): Promise<Backend> {
  keepJoin();
  const sb = createClient(cfg.url, cfg.key, { auth: { flowType: "pkce", storageKey: "bn-auth", detectSessionInUrl: true, persistSession: true, autoRefreshToken: true } });
  let session: Session | null = (await sb.auth.getSession()).data.session;
  // back from a sign-in link or Google/GitHub: drop ?code=… from the address bar
  const q = new URLSearchParams(location.search);
  const urlError = q.get("error_description");
  if (q.has("code") || q.has("error")) history.replaceState(null, "", location.pathname);
  if (!session) session = await showLogin(sb, root, urlError);
  sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_OUT") location.reload(); });
  const uid = session.user.id;
  const signOut = async () => {
    localStorage.removeItem("bnweb:anthropicKey"); // a shared computer must not keep the next person on your key
    localStorage.removeItem(`bn.cloud:${uid}`);
    await forgetAll(uid);
    await sb.auth.signOut({ scope: "local" });
    location.reload();
  };
  const kit = makeCloud(sb, session.user, cfg, { signIn() {}, signOut });

  await kit.cloud.refresh();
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
  const dirty = { prefs: new Set<string>(), settings: new Set<string>(), usage: false };
  const saveProfile = () => {
    clearTimeout(profTimer);
    profWaiting = true;
    profTimer = setTimeout(async () => {
      profWaiting = false;
      profWriting++;
      const pre = Object.fromEntries([...dirty.prefs].map((k) => [k, profile.prefs[k]]));
      const set = Object.fromEntries([...dirty.settings].map((k) => [k, profile.settings[k as "model"]]));
      const usage = dirty.usage;
      dirty.prefs.clear(); dirty.settings.clear(); dirty.usage = false;
      const was = await sb.from("profiles").select("prefs,settings").maybeSingle();
      const error = was.error ?? (await sb.from("profiles").upsert({ user_id: uid, prefs: { ...was.data?.prefs, ...pre }, settings: { ...was.data?.settings, ...set }, ...(usage ? { usage: profile.usage } : {}) })).error;
      profWriting--;
      if (error) {
        Object.keys(pre).forEach((k) => dirty.prefs.add(k)); Object.keys(set).forEach((k) => dirty.settings.add(k)); dirty.usage ||= usage;
        if (transient(error)) saveProfile(); else report("Couldn't save your settings: " + error.message);
      }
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

  return {
    prefs: profile.prefs,
    setPref(k, v) { profile.prefs[k] = v; dirty.prefs.add(k); saveProfile(); },
    cloud: kit.cloud,
    boards: {
      list: kit.list,
      load: kit.load,
      async save(b) { await kit.cloud.create(b); return true; }, // new boards; from then on they sync live
      async remove(id) { await kit.cloud.remove(id); chats.delete(id); return true; },
      async setGroup() { return false; }, // (online boards move between real groups: cloud.move)
    },
    chats: {
      load: (id) => chats.get(id) ?? null,
      save(id, part, v) { chats.set(id, { ...chats.get(id), [part]: v }); saveChat(id); },
    },
    settings: {
      get: () => profile.settings,
      set(p) { Object.assign(profile.settings, p); Object.keys(p).forEach((k) => dirty.settings.add(k)); saveProfile(); },
    },
    usage: {
      get: () => profile.usage,
      set(d) { profile.usage = d; dirty.usage = true; saveProfile(); },
    },
    share: async (_name, html, boardId) => (boardId ? kit.share(html, boardId) : { ok: false, error: "Nothing to share." }),
    account: {
      email: kit.cloud.me()!.email,
      signOut,
      async deleteAccount() {
        await kit.deleteAccount();
        localStorage.removeItem("bnweb:anthropicKey");
        await forgetAll(uid);
        await sb.auth.signOut({ scope: "local" }).catch(() => {});
        localStorage.removeItem("bn-auth");
        location.reload();
      },
      shares: kit.shares,
      unshare: kit.unshare,
    },
    siblings: kit.siblings,
    busy: () => profWaiting || profWriting > 0 || chatTimers.size > 0,
  };
}
