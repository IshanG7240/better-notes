import { memo, useEffect, useRef, useState } from "react";
import { WrapField } from "./Editable";
import { headH } from "./heights";
import { Icon } from "./icons";
import { NodeResizer, type NodeProps } from "@xyflow/react";
import { AllHandles } from "./Handles";
import { isCard, type FrameNodeT } from "./types";
import { readOnly } from "./live/current";
import { useStore } from "./store";

export const FRAME_COLORS = ["#7c9cff", "#5ad1a0", "#f5c451", "#ff8a65", "#c58bff", "#6ad4e8"];

function FrameNode({ id, data, selected, width }: NodeProps<FrameNodeT>) {
  const upd = useStore((s) => s.updateFrame);
  const bump = useStore((s) => s.bumpFont);
  const toggle = useStore((s) => s.toggleCollapse);
  const [editing, setEditing] = useState(false);
  // what a collapsed frame holds: its cards' names, in reading order (one string, so it only re-renders when they change)
  const inside = useStore((s) => (data.collapsed
    ? s.board.nodes.filter(isCard).filter((n) => data.members?.includes(n.id)).sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
        .map((n) => (n.data.title || n.data.bullets.trim().split("\n")[0] || "Untitled").replace(/\s+/g, " ")).join("\n")
    : ""));
  const names = inside ? inside.split("\n") : [];
  const count = names.length;
  const c = FRAME_COLORS[data.color % FRAME_COLORS.length];
  const head = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = head.current;
    if (!el || data.collapsed) return;
    const ro = new ResizeObserver(() => { headH.set(id, el.offsetHeight); useStore.getState().fitHead(id); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [id, data.collapsed]);
  return (
    <div className={`frame${data.collapsed ? " collapsed" : ""}${data.ghost ? " ghost" : ""}`} style={{ ["--fc" as string]: c, ["--cfs" as string]: data.fs ?? 1, ["--fw" as string]: width ?? 600, ["--len" as string]: Math.max(11, data.title.length) }}>
      <NodeResizer
        isVisible={!!selected && !data.collapsed && !readOnly()}
        minWidth={200}
        minHeight={120}
        lineClassName="frame-line"
        handleClassName="frame-handle"
        // your size sticks (fitting only grows it from now on); if it grew into its neighbours, they step aside
        onResizeEnd={() => { upd(id, { sized: true }); setTimeout(() => useStore.getState().makeRoom([id]), 0); }}
      />
      <AllHandles frame />
      <div className="frame-head" ref={head}>
        <button className="frame-chev nodrag" title={data.collapsed ? "Expand frame" : "Collapse frame into one block"} onClick={() => toggle(id)}><Icon name={data.collapsed ? "chevR" : "chev"} size={28} /></button>
        <button className="frame-dot nodrag" title="Change color" onClick={() => upd(id, { color: data.color + 1 })} />
        {editing || data.focus ? (
          <WrapField
            node={id}
            className="frame-title nodrag nopan"
            value={data.title}
            autoFocus
            placeholder="Frame name"
            onFocus={(e) => { e.target.select(); if (data.focus) upd(id, { focus: false }); setEditing(true); }}
            onText={(v) => upd(id, { title: v })}
            onBlur={() => setEditing(false)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); (e.target as HTMLElement).blur(); } e.stopPropagation(); }}
          />
        ) : (
          // a plain label: click selects the frame, drag moves it, double-click renames it
          <span className={`frame-title frame-label${data.title ? "" : " empty"}`} title="Click to select · drag to move · double-click to rename" onDoubleClick={(e) => { e.stopPropagation(); if (!readOnly()) setEditing(true); }}>
            {data.title || "Frame name"}
          </span>
        )}
        {data.collapsed && <span className="frame-count">{count} card{count === 1 ? "" : "s"}</span>}
        {selected && !data.collapsed && (
          <span className="frame-fs nodrag">
            <button onClick={() => bump(id, -0.15)} title="Smaller name">A−</button>
            <button onClick={() => bump(id, 0.15)} title="Bigger name">A+</button>
          </span>
        )}
      </div>
      {data.collapsed && count > 0 && (
        <ul className="frame-list">
          {names.slice(0, count > 4 ? 3 : 4).map((n, i) => <li key={i}>{n}</li>)}
          {count > 4 && <li className="more">+{count - 3} more</li>}
        </ul>
      )}
    </div>
  );
}
export default memo(FrameNode);
