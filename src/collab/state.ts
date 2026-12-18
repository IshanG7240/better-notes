import { create } from "zustand";
import { api } from "../api";
import { useStore } from "../store";
import type { Invite, Target } from "../types";
import { keepJoin, takeJoin } from "./joinlink";
import { watchSettings } from "./settings";

/** Interface state for working together: the share dialog, invites, choosing a username. */
export const useCollab = create<{
  share: Target | { local: string } | null;
  invites: Invite[];
  /** an invite link someone opened */
  join: string | null;
  /** the board whose earlier versions are being looked at */
  history: string | null;
  /** the sidebar's field for an invite link */
  pasting: boolean;
  inbox: boolean;
  /** ask for a username, then do this */
  askName: null | { then?: () => void; first?: boolean };
  /** bumped when people, groups or names changed: lists read again */
  tick: number;
}>(() => ({ share: null, history: null, join: null, pasting: false, invites: [], inbox: false, askName: null, tick: 0 }));

export const signedIn = () => !!api.cloud?.me();
export const bump = () => useCollab.setState((s) => ({ tick: s.tick + 1 }));
export const tell = (e: unknown) => useStore.setState({ error: (e as Error)?.message || String(e) });

/** Boards, groups and invites as they are now. */
export async function refreshAll() {
  if (!signedIn()) return;
  await api.cloud!.refresh();
  await useStore.getState().refreshBoards();
  await useStore.getState().settleBoards();
  try { useCollab.setState({ invites: await api.cloud!.invites() }); } catch { /* offline: next time */ }
  bump();
}
/** A new account chooses its username right away (once; it can say "later"). */
function askName() {
  const me = api.cloud?.me();
  let asked = false;
  try { asked = !!api.prefs.all().usernameAsked; } catch { /* ask */ }
  if (me && !me.username && !api.cloud!.offline() && !asked) useCollab.setState({ askName: { first: true } });
}
/** Look for new invites and shared boards every 10 s and when the window gets focus. (What is on the open board arrives by itself.) */
export function startWatching(): () => void {
  if (!signedIn()) return () => {};
  let last = Date.now();
  const look = () => { if (document.visibilityState === "hidden" || Date.now() - last < 5000) return; last = Date.now(); void refreshAll(); };
  const pending = () => void import("../live/session").then((m) => m.syncPending());
  const copies = () => { if (document.visibilityState !== "hidden") void import("../live/session").then((m) => m.keepCopies()); };
  const t = setInterval(look, 10_000), k = setInterval(copies, 60_000), k1 = setTimeout(copies, 15_000);
  const link = () => { const j = keepJoin(); if (j) useCollab.setState({ join: j }); };
  window.addEventListener("hashchange", link);
  const j = takeJoin();
  if (j) useCollab.setState({ join: j });
  window.addEventListener("focus", look);
  window.addEventListener("online", pending);
  const first = setTimeout(() => { void refreshAll().then(askName); pending(); }, 1000);
  const unwatch = watchSettings();
  return () => { unwatch(); clearInterval(t); clearInterval(k); clearTimeout(k1); clearTimeout(first); window.removeEventListener("focus", look); window.removeEventListener("online", pending); window.removeEventListener("hashchange", link); };
}
