import { memo, useEffect, useRef } from "react";
import { fullH } from "./heights";
import { Icon } from "./icons";
import { NodeResizeControl, useStore as useFlowStore, type NodeProps } from "@xyflow/react";
import { AllHandles } from "./Handles";
import { type CardNodeT } from "./types";
import { KindPicker } from "./KindPicker";
import { useStore } from "./store";
import { Notes, Title } from "./Editable";
import { MdLines, depthOf } from "./md";
import { guessHeight } from "./layout";
import { readOnly } from "./live/current";
import { matcher } from "./search";

/** note text size in px at 100% (matches .md in styles.css) */
const NOTE_PX = 15;
/** on-screen note text size (px) below which notes become placeholder lines, and above which they come back */
const HIDE_PX = 7.5;
const SHOW_PX = 9;

/**
 * Placeholder lines standing in for the notes when zoomed out: one bar per wrapped line, roughly where the text would
 * be, so a card keeps its look and shows how much is in it. Approximate (average character width), cheap to draw.
 */
const Greek = memo(function Greek({ text, width, textPx }: { text: string; width: number; textPx: number }) {
  const rows: { pad: number; h: boolean; bars: number[] }[] = [];
  let total = 0;
  for (const raw of text.split("\n")) {
    let t = raw.trim();
    if (!t || total >= 40) continue;
    const h = /^#{1,3}\s/.test(t);
    t = t.replace(/^(#{1,3}|[-*+]\s+\[[ xX]\]|[-*+]|\[[ xX]\]|\d+[.)]|>)\s*/, "");
    const pad = h ? 0 : 1.15 * (1 + Math.min(depthOf(raw), 4)); // em, as .md li
    const perLine = Math.max(8, (width - 30 - pad * textPx) / (0.5 * textPx)); // ~0.5em per character
    const n = Math.min(12, Math.max(1, Math.ceil(t.length / perLine)));
    const last = Math.min(1, Math.max(0.15, (t.length - (n - 1) * perLine) / perLine));
    rows.push({ pad, h, bars: Array.from({ length: n }, (_, i) => (i === n - 1 ? last : 1)) });
    total += n;
  }
  return (
    <div className="greek" aria-hidden>
      {rows.map((r, i) => (
        <div key={i} className={`g-row${r.h ? " h" : ""}`} style={{ paddingLeft: `${r.pad}em` }}>
          {r.bars.map((w, j) => <i key={j} style={{ width: `${Math.round(w * 100)}%` }} />)}
        </div>
      ))}
    </div>
  );
});

function CardNode({ id, data, selected, width }: NodeProps<CardNodeT>) {
  const update = useStore((s) => s.updateData);
  const accept = useStore((s) => s.acceptGhosts);
  const reject = useStore((s) => s.rejectGhosts);
  const openRewrite = useStore((s) => s.openRewrite);
  const bump = useStore((s) => s.bumpFont);
  const pin = useStore((s) => s.togglePin);
  const fold = useStore((s) => s.toggleFold);
  // match against this card's own data: no O(n) board scan per card on every store update
  const hit = useStore((s) => (s.searchQ.trim() ? (matcher(s.searchQ)({ type: "card", data } as CardNodeT) ? 1 : 2) : 0));
  const touched = useStore((s) => !!s.aiTouched[id]);
  // Zoomed-out view: notes turn into placeholder lines once they'd be too small to read on screen. Decided per card from
  // the real on-screen text size (zoom x app text size x this card's text size), so bigger-text cards stay readable
  // longer. Two thresholds (hide below HIDE_PX, show again above SHOW_PX) so hovering near one doesn't flicker.
  // Subscribe to the boolean, not the zoom value: otherwise every card re-renders on every zoom tick.
  const fontScale = useStore((s) => s.fontScale);
  const textPx = NOTE_PX * fontScale * (data.fs ?? 1);
  const wasCompact = useRef(false);
  const compact = useFlowStore((s) => textPx * s.transform[2] < (wasCompact.current ? SHOW_PX : HIDE_PX));
  wasCompact.current = compact;
  const foldable = !!data.bullets.trim() && !data.proposal;
  // (someone who can only view reads a folded card by selecting it)
  const folded = foldable && !!data.folded && !(selected && readOnly());
  const wasFolded = useRef(folded);
  if (wasFolded.current !== folded) { wasFolded.current = folded; fullH.delete(id); } // the remembered height is the other one's
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || compact) return;
    // not while the notes are being edited: the editor shows every blank line, so it can be far taller than the card.
    // Zooming out mid-edit would otherwise leave the card stuck at that height.
    const measure = () => { if (el.querySelector(".notes-edit")) fullH.delete(id); else fullH.set(id, el.offsetHeight); };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [id, compact]);

  return (
    <div ref={ref} className={`card kind-${data.kind}${selected ? " selected" : ""}${data.ghost ? " ghost" : ""}${data.pinned ? " pinned" : ""}${data.del ? " del" : ""}${data.proposal ? " prop" : ""}${compact ? " far" : ""}${foldable ? " foldable" : ""}${folded ? " folded" : ""}${touched ? " ai-touch" : ""}${hit === 1 ? " s-hit" : hit === 2 ? " s-dim" : ""}`} style={{ width: "100%", ["--cfs" as string]: data.fs ?? 1, minHeight: compact ? fullH.get(id) ?? guessHeight({ width, data }) : undefined }}>
      <NodeResizeControl position="right" resizeDirection="horizontal" minWidth={200} maxWidth={900} className="card-resize" />
      <AllHandles />
      {data.del && (
        <div className="del-bar nodrag">
          <span title={data.del}>🗑 Suggested removal{data.del !== "Suggested removal" ? ` — ${data.del}` : ""}</span>
          <button title="Remove this card" onClick={() => accept(id)}><Icon name="check" size={12} /> Remove</button>
          <button title="Keep it" onClick={() => reject(id)}><Icon name="x" size={12} /> Keep</button>
        </div>
      )}
      {data.ghost && (
        <div className="ghost-actions nodrag">
          <button title="Accept" onClick={() => accept(id)}><Icon name="check" size={13} /></button>
          <button title="Reject" onClick={() => reject(id)}><Icon name="x" size={13} /></button>
        </div>
      )}
      <div className="card-tools nodrag">
        <button title="Smaller text (all selected cards if several)" onClick={() => bump(id, -0.15)}>A−</button>
        <button title="Reset text size" className={data.fs ? "set" : ""} onClick={() => bump(id, "reset")}>{data.fs ? `${Math.round(data.fs * 100)}%` : "Aa"}</button>
        <button title="Bigger text (all selected cards if several)" onClick={() => bump(id, 0.15)}>A+</button>
        <button title={data.pinned ? "Unpin (layout tools may move it)" : "Pin: layout tools will not move this card"} className={data.pinned ? "set" : ""} onClick={() => pin(id)}>{data.pinned ? "Unpin" : "Pin"}</button>
        <button title="Rewrite with the assistant (this card, or all selected)" aria-label="Rewrite with the assistant" onClick={() => openRewrite(id)}><Icon name="rewrite" size={18} /></button>
      </div>
      {data.pinned && <span className="pin-badge" title="Pinned: layout tools leave this card where it is"><Icon name="pin" size={13} /></span>}
      {foldable && !readOnly() && (
        <button className="card-fold nodrag" title={data.folded ? "Show the notes" : "Hide the notes"} aria-label={data.folded ? "Show the notes" : "Hide the notes"} aria-expanded={!data.folded} onClick={() => fold(id)}><Icon name={data.folded ? "chevR" : "chev"} size={24} /></button>
      )}
      <KindPicker id={id} kind={data.kind} />
      {data.proposal ? (
        <div className="proposal">
          <div className="p-bar nodrag">
            <span>✎ Suggested rewrite</span>
            <button title="Accept" onClick={() => accept(id)}><Icon name="check" size={12} /> Accept</button>
            <button title="Reject" onClick={() => reject(id)}><Icon name="x" size={13} /></button>
          </div>
          <div className="p-title">{data.proposal.title || "Untitled"}</div>
          <MdLines value={data.proposal.bullets} />
          <details className="p-orig nodrag" onClick={(e) => e.stopPropagation()}>
            <summary>Original</summary>
            <div className="p-title dim">{data.title || "Untitled"}</div>
            <MdLines value={data.bullets} />
          </details>
        </div>
      ) : (
      <>
      <Title
        id={id}
        className={`title${compact ? " big" : ""}`}
        value={data.title}
        placeholder="Title"
        autoFocus={data.focus}
        onAutoFocused={() => update(id, { focus: false })}
        onChange={(v) => update(id, { title: v })}
      />
      {folded ? null : compact ? (
        data.bullets.trim() && <Greek text={data.bullets} width={width ?? 480} textPx={textPx} />
      ) : (
        <Notes id={id} value={data.bullets} onChange={(v) => update(id, { bullets: v })} />
      )}
      </>
      )}
    </div>
  );
}
export default memo(CardNode);
