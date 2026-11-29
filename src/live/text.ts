/** Single-hunk text edits: what changed between two versions of a string, and how to combine two people's changes. */
export interface Hunk { at: number; del: number; ins: string }

const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** The smallest one-piece change that turns `a` into `b` (null when they are equal). Never splits a surrogate pair. */
export function diff(a: string, b: string): Hunk | null {
  if (a === b) return null;
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  if (p > 0 && ((p < a.length && isLow(a.charCodeAt(p))) || (p < b.length && isLow(b.charCodeAt(p))))) p--;
  let s = 0;
  while (s < max - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  if (s > 0 && isLow(a.charCodeAt(a.length - s))) s--;
  return { at: p, del: a.length - p - s, ins: b.slice(p, b.length - s) };
}

/** Where a position in the old text ends up after the change. `stick`: at an insertion point, stay before ("left") or go after it. */
export function shiftPos(pos: number, h: Hunk | null, stick: "left" | "right" = "left"): number {
  if (!h || pos < h.at) return pos;
  if (pos === h.at && h.del === 0) return stick === "left" ? pos : pos + h.ins.length;
  if (pos >= h.at + h.del) return pos + h.ins.length - h.del;
  return h.at + (stick === "left" ? 0 : h.ins.length);
}

/** Both changes, made to the same `base`: `theirs` with `mine` applied on top. */
export function merge3(base: string, mine: string, theirs: string): string {
  const m = diff(base, mine);
  if (!m) return theirs;
  const t = diff(base, theirs);
  if (!t) return mine;
  // the same spot: what they wrote stays, mine goes after it
  const from = shiftPos(m.at, t, "right");
  // what I removed, minus what they removed already
  let to = shiftPos(m.at + m.del, t, "left");
  if (m.at < t.at && m.at + m.del > t.at + t.del) {
    // they changed something inside what I removed: keep their text
    const start = m.at;
    return theirs.slice(0, start) + m.ins + t.ins + theirs.slice(m.at + m.del + t.ins.length - t.del);
  }
  if (to < from) to = from;
  return theirs.slice(0, from) + m.ins + theirs.slice(to);
}
