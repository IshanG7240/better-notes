/** Invite links: …/#join=<token>. Opened before signing in, the token waits here until that is done. */
const KEY = "bn.join";
export const joinToken = (text: string): string | null => /(?:^|join=)\s*([0-9a-f]{32})\s*$/.exec(text)?.[1] ?? null;

/** The address bar holds a link: take it out of there and remember it. */
export function keepJoin(): string | null {
  const t = /^#join=([0-9a-f]{32})$/.exec(location.hash)?.[1];
  if (!t) return null;
  history.replaceState(null, "", location.pathname + location.search);
  try { localStorage.setItem(KEY, JSON.stringify({ t, at: Date.now() })); } catch { /* private window: it has to be opened again after signing in */ }
  return t;
}
/** one is waiting (kept for an hour) */
export function waitingJoin(): string | null {
  try {
    const w = JSON.parse(localStorage.getItem(KEY) ?? "null") as { t: string; at: number } | null;
    return w && Date.now() - w.at < 3_600_000 ? w.t : null;
  } catch { return null; }
}
export function takeJoin(): string | null {
  const t = waitingJoin();
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
  return t;
}
