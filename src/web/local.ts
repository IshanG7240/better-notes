import type { Board, BoardMeta } from "../types";
import { DEFAULT_SETTINGS, bucket, download, safeId, type Backend, type UsageData } from "./backend";

/** Everything kept in this browser's localStorage: the web version when no cloud backend is configured (local dev, or a self-hosted copy). */
const P = "bnweb:";
const read = <T>(k: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(P + k);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
};
const write = (k: string, v: unknown) => {
  try {
    localStorage.setItem(P + k, JSON.stringify(v));
  } catch (err) {
    if (err instanceof DOMException && err.name === "QuotaExceededError") throw new Error("The browser's storage for this site is full. Delete some boards or use the desktop app.");
    throw err;
  }
};
type Index = Record<string, { name: string; updatedAt: number }>;

export function localBackend(): Backend {
  const prefs = read<Record<string, unknown>>("prefs", {});
  return {
    prefs,
    setPref(k, v) { prefs[k] = v; write("prefs", prefs); },
    boards: {
      async list(): Promise<BoardMeta[]> {
        const idx = read<Index>("index", {});
        const groups = read<Record<string, string>>("groups", {});
        return Object.entries(idx).map(([id, m]) => ({ id, name: m.name, updatedAt: m.updatedAt, group: groups[id] || undefined })).sort((a, b) => b.updatedAt - a.updatedAt);
      },
      async load(id) { return read<Board | null>(`board:${safeId(id)}`, null); },
      // synchronous up to the return on purpose: a save started from pagehide must land before the tab dies
      async save(b) {
        const id = safeId(b.id);
        write(`board:${id}`, b);
        const idx = read<Index>("index", {});
        idx[id] = { name: b.name, updatedAt: b.updatedAt };
        write("index", idx);
        return true;
      },
      async remove(id) {
        const k = safeId(id);
        localStorage.removeItem(`${P}board:${k}`);
        localStorage.removeItem(`${P}chat:${k}`);
        const idx = read<Index>("index", {});
        delete idx[k];
        write("index", idx);
        const groups = read<Record<string, string>>("groups", {});
        if (groups[k]) { delete groups[k]; write("groups", groups); }
        return true;
      },
      async setGroup(id, name) {
        const groups = read<Record<string, string>>("groups", {});
        const n = String(name ?? "").trim().slice(0, 40);
        if (n) groups[safeId(id)] = n; else delete groups[safeId(id)];
        write("groups", groups);
        return true;
      },
    },
    chats: {
      load: (id) => read(`chat:${id}`, null),
      save(id, part, v) { write(`chat:${id}`, { ...read<Record<string, unknown>>(`chat:${id}`, {}), [part]: v }); },
    },
    settings: {
      get: () => ({ ...DEFAULT_SETTINGS, ...read("settings", {}) }),
      set(p) { write("settings", { ...read("settings", {}), ...p }); },
    },
    usage: {
      get: () => read<UsageData>("usage", { total: bucket(), days: {} }),
      set: (d) => write("usage", d),
    },
    async share(name, html) {
      download(name + ".html", html, "text/html");
      return { ok: true };
    },
    busy: () => false,
  };
}
