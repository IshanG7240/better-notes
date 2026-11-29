import type { Look } from "../types";

/**
 * The live session of the open board, if it is an online one. The store talks to it through this small module (the
 * session itself imports the store).
 */
export interface LiveBoard {
  readonly id: string;
  readonly canEdit: boolean;
  /** write local edits into the shared document now */
  flush(origin?: object): void;
  hold(on: boolean): void;
  step(dir: -1 | 1): void;
  settle(ms: number): void;
  settleEnd(ms: number): void;
  startAI(): void;
  undoAI(): void;
  asAI<T>(fn: () => T): T;
  setLook(p: Partial<Look>): void;
  /** send what is pending; resolves once the server has it (or after a moment) */
  drain(ms: number): Promise<void>;
  close(): void;
}

export let live: LiveBoard | null = null;
export const setLive = (s: LiveBoard | null) => { live = s; };
export const isLive = (id?: string): boolean => !!live && (id === undefined || live.id === id);
/** this account may only look at the open board */
export const readOnly = () => !!live && !live.canEdit;

/** boards being deleted or left right here: their sessions end quietly */
export const leaving = new Set<string>();

let ai = 0;
/** Changes made inside belong to the assistant: its Undo takes back exactly these. */
export function asAI<T>(fn: () => T): T {
  if (!live) return fn();
  ai++;
  try { return live.asAI(fn); } finally { ai--; }
}
/** setTimeout that remembers whose change the follow-up belongs to */
export function later(fn: () => void, ms: number) {
  const wasAI = ai > 0, on = live;
  setTimeout(() => { if (on !== live) return; if (wasAI) asAI(fn); else fn(); }, ms);
}
