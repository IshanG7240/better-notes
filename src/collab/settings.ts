import { api } from "../api";
import { onPref, readPref, takePref, useStore } from "../store";

/**
 * Settings follow the account. Each device remembers what the account last said; what differs here since then is sent,
 * what differs there is taken. Not synced: what belongs to a device (panel sizes, mouse speeds, the open view) and the
 * API key, which never leaves it.
 */
const PREFS = ["theme", "lineMode", "lineModeBack", "edgeStyle", "flowLines", "labelsOnFocus", "lineOpacity", "dimOpacity", "showMap", "cardDefault", "fontFamily", "fontScale", "importDetail", "agentMode"];
const SETTINGS = ["model", "effort", "budget"] as const;
const MARK = "fromApp"; // a desktop has sent its settings: from then on a new device takes the account's

type Vals = Record<string, unknown>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
let busy = false, again = false, last = 0;

async function local(): Promise<Vals> {
  const s = await api.settings.get();
  return Object.fromEntries([...PREFS.map((k) => [k, readPref(k)]), ...SETTINGS.map((k) => ["s." + k, s[k]])].filter(([, v]) => v !== undefined) as [string, unknown][]);
}

export async function syncSettings(): Promise<void> {
  const me = api.cloud?.me();
  if (!me || api.cloud!.offline()) return;
  if (busy) { again = true; return; }
  busy = true;
  last = Date.now();
  try {
    const key = `bn.settings:${me.uid}`;
    let base: Vals | null = null;
    try { base = JSON.parse(localStorage.getItem(key) ?? "null") as Vals | null; } catch { /* as if new here */ }
    const row = await api.cloud!.settings.load();
    const there: Vals = Object.fromEntries([...PREFS.map((k) => [k, row.prefs[k]]), ...SETTINGS.map((k) => ["s." + k, row.settings[k]])].filter(([, v]) => v !== undefined) as [string, unknown][]);
    const here = await local();
    const seed = !base && !api.web && !row.prefs[MARK]; // the first desktop: its settings are the account's
    const push: Vals = {}, pull: Vals = {};
    for (const k of new Set([...Object.keys(here), ...Object.keys(there)])) {
      if (same(here[k], there[k])) continue;
      const mine = here[k] !== undefined && (there[k] === undefined || seed || (!!base && !same(here[k], base[k])));
      if (mine) push[k] = here[k]; else pull[k] = there[k];
    }
    const split = (v: Vals) => ({
      prefs: Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith("s."))),
      settings: Object.fromEntries(Object.entries(v).filter(([k]) => k.startsWith("s.")).map(([k, x]) => [k.slice(2), x])),
    });
    if (seed || Object.keys(push).length) {
      const p = split(push);
      await api.cloud!.settings.save({ ...p.prefs, ...(api.web ? {} : { [MARK]: true }) }, p.settings);
    }
    const now = await local(); // (changed while we were asking: that change stays, and is sent next time)
    const got = split(Object.fromEntries(Object.entries(pull).filter(([k]) => same(now[k], here[k]))));
    for (const [k, v] of Object.entries(got.prefs)) takePref(k, v);
    if (Object.keys(got.settings).length) {
      await api.settings.set(got.settings);
      useStore.setState({ settings: await api.settings.get() });
    }
    localStorage.setItem(key, JSON.stringify({ ...there, ...push }));
  } catch (e) { console.warn("settings:", (e as Error).message); } finally {
    busy = false;
    if (again) { again = false; void syncSettings(); }
  }
}

/** Send changes soon after they are made; look for changes from other devices now and then, and on focus. */
export function watchSettings(): () => void {
  let t: ReturnType<typeof setTimeout> | undefined;
  const off = onPref(() => { clearTimeout(t); t = setTimeout(() => void syncSettings(), 1500); });
  const look = () => { if (document.visibilityState !== "hidden" && Date.now() - last > 5000) void syncSettings(); };
  const i = setInterval(look, 20_000), first = setTimeout(look, 2500);
  window.addEventListener("focus", look);
  return () => { off(); clearTimeout(t); clearTimeout(first); clearInterval(i); window.removeEventListener("focus", look); };
}
