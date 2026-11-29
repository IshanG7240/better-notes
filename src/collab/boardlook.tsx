import { create } from "zustand";
import { PEER_COLORS } from "../live/state";

/** What tells boards apart in the sidebar: each has its own colour and letter; a group's boards share the group's colour. */
function hash(s: string) { let h = 7; for (const c of s) h = (h * 31 + c.codePointAt(0)!) >>> 0; return h; }
export const colorOf = (id: string) => PEER_COLORS[hash(id) % PEER_COLORS.length];

export function Tile({ name, color, online }: { name: string; color: string; online: boolean }) {
  const first = [...new Intl.Segmenter().segment(name.trim())].map((x) => x.segment).find((c) => /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(c));
  return <span className={`tile${online ? " online" : ""}`} style={{ ["--tc" as string]: color }}>{(first ?? "·").toUpperCase()}</span>;
}

/** "now", "5m", "3h", "2d", then the date */
export function ago(at: number): string {
  const m = (Date.now() - at) / 60_000;
  if (m < 1) return "now";
  if (m < 60) return `${Math.floor(m)}m`;
  if (m < 60 * 24) return `${Math.floor(m / 60)}h`;
  if (m < 60 * 24 * 7) return `${Math.floor(m / 1440)}d`;
  return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** which sections and groups are folded in, on this device */
const KEY = "bn.shutGroups";
export const useShut = create<{ shut: Record<string, boolean>; flip(k: string, dflt?: boolean): void }>((set, get) => ({
  shut: (() => { try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { return {}; } })(),
  flip(k, dflt = false) {
    const shut = { ...get().shut, [k]: !(get().shut[k] ?? dflt) };
    set({ shut });
    try { localStorage.setItem(KEY, JSON.stringify(shut)); } catch { /* ignore */ }
  },
}));
