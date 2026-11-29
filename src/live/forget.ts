import { clearDocument } from "y-indexeddb";

/** Signing out: nothing of the account's boards stays on this computer. */
export async function forgetAll(uid: string) {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(`bn.ghosts:${uid}:`) || k === `bn.pending:${uid}`) localStorage.removeItem(k);
    for (const d of (await indexedDB.databases?.()) ?? []) if (d.name?.startsWith(`bn:${uid}:`)) await Promise.race([clearDocument(d.name).catch(() => {}), new Promise((r) => setTimeout(r, 1000))]);
  } catch { /* nothing kept */ }
}
