import { create } from "zustand";
import type { Role } from "../types";
import type { Person } from "./proto";
import type { Link, Presence } from "./provider";

export interface PeerView extends Presence {
  /** cursor, in board coordinates (null: not on the canvas) */
  c?: [number, number] | null;
  sel?: string[];
  /** the card or frame whose text is being edited */
  edit?: string | null;
  /** things being dragged right now, and where they are */
  drag?: Record<string, [number, number]>;
  /** middle of their view, and zoom */
  vp?: [number, number, number];
}
/** What the interface shows about the open online board and the people on it. */
export const useLive = create<{
  id: string | null;
  role: Role;
  link: Link;
  pending: boolean;
  people: Person[];
  peers: Record<number, PeerView>;
  follow: number | null;
}>(() => ({ id: null, role: "owner", link: "connecting", pending: false, people: [], peers: {}, follow: null }));

export const PEER_COLORS = ["#3b82f6", "#ef4444", "#10b981", "#f59e0b", "#8b5cf6", "#ec4899", "#14b8a6", "#f97316", "#6366f1", "#84cc16", "#06b6d4", "#d946ef"];
export const peerColor = (p: { color: number }) => PEER_COLORS[Math.abs(p.color | 0) % PEER_COLORS.length];
export const peerName = (p: { name: string; username: string }) => p.name || (p.username ? "@" + p.username : "Someone");
