import { api } from "./api";
import { useRef, useState, type ReactNode } from "react";
import { useStore, rewriteTargets } from "./store";
import { useDismiss } from "./useDismiss";
import { isCard } from "./types";
import { openShare } from "./collab/Share";
import { openHistory, useHasHistory } from "./collab/History";
import { Icon } from "./icons";

type Hint = { what: string; keys: string };

function Btn({ icon, label, onClick, disabled, tip, on, hint }: { icon: string; label?: string; onClick: () => void; disabled?: boolean; tip?: string; on?: boolean; hint?: Hint }) {
  const b = (
    <button className={`tbtn${on ? " on" : ""}${label ? "" : " icon-only"}`} disabled={disabled} title={hint ? undefined : tip} onClick={onClick}>
      <Icon name={icon} />
      {label && <span>{label}</span>}
    </button>
  );
  if (!hint) return b;
  // a richer hover card than a plain tooltip: what it does, the shortcut
  return (
    <span className="hint-wrap">
      {b}
      <span className="hint glass" role="tooltip">
        <b>{label}</b>
        <span>{hint.what}</span>
        <kbd>{hint.keys}</kbd>
      </span>
    </span>
  );
}
const Sep = () => <span className="tsep" />;

function Pop({ icon, label, children }: { icon: string; label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, (t) => !!ref.current?.contains(t), () => setOpen(false));
  return (
    <div className="pop" ref={ref}>
      <button className={`tbtn${open ? " on" : ""}`} onClick={() => setOpen(!open)} title={label}>
        <Icon name={icon} />
        <span>{label}</span>
        <Icon name="chev" size={12} />
      </button>
      {open && <div className="pop-panel glass">{children}</div>}
    </div>
  );
}

function Seg<T extends string>({ value, opts, onChange }: { value: T; opts: [T, string, string?][]; onChange: (v: T) => void }) {
  return (
    <span className="seg mini">
      {opts.map(([v, l, t]) => (
        <button key={v} className={value === v ? "on" : ""} title={t} onClick={() => onChange(v)}>{l}</button>
      ))}
    </span>
  );
}

export default function Toolbar() {
  const hasHistory = useHasHistory();
  const st = useStore.getState();
  const view = useStore((s) => s.view);
  const busy = useStore((s) => s.busy);
  const nodes = useStore((s) => s.board.nodes);
  const selCards = nodes.filter((n) => n.selected && isCard(n));
  const selBoxes = nodes.filter((n) => n.selected).length;
  const rewritable = useStore((s) => rewriteTargets(s.board).length);
  const ghosts = useStore((s) => s.board.nodes.filter((n) => isCard(n) && (n.data.ghost || n.data.proposal || n.data.del)).length + s.board.edges.filter((e) => e.data?.ghost || e.data?.del).length);
  const canUndo = useStore((s) => s.canUndo);
  const canRedo = useStore((s) => s.canRedo);
  const askOpen = useStore((s) => s.askOpen);
  const lineMode = useStore((s) => s.lineMode);
  const edgeStyle = useStore((s) => s.edgeStyle);
  const labelsOnFocus = useStore((s) => s.labelsOnFocus);
  const flowLines = useStore((s) => s.flowLines);
  const showMap = useStore((s) => s.showMap);
  const [q, setQ] = useState("");
  const canvas = view === "canvas";
  const allPinned = selCards.length > 0 && selCards.every((n) => isCard(n) && n.data.pinned);
  const scope = selBoxes ? `${selBoxes} selected` : "the board";
  const ask = () => {
    if (!q.trim() || busy) return;
    st.ask(q.trim());
    setQ("");
  };

  return (
    <div className="toolbar">
      {canvas && (
        <>
          <span className="edit-tools tb-edit">
          <Btn icon="card" label="Card" tip="Add a card at the cursor (or press N)" onClick={() => st.addRootCard()} />
          <Btn icon="frame" label="Frame" tip="Add an empty frame at the cursor (or press F, or Alt+double-click the canvas)" onClick={() => st.addFrame({ x: 0, y: 0 })} />
          <Btn icon="group" label="Frame selection" tip="Put a frame around the selection · Ctrl+G" disabled={!selBoxes} onClick={() => st.groupSelection()} />
          <Sep />
          <Btn
            icon="spread"
            label="Space out"
            hint={{ what: "Evens out the gaps, keeps your layout.", keys: "Ctrl+E" }}
            onClick={() => st.organizeLayout("space")}
          />
          <Btn
            icon="organize"
            label="Line up"
            hint={{ what: "Even gaps, and connections read forwards.", keys: "Ctrl+L" }}
            onClick={() => st.organizeLayout()}
          />
          <Btn
            icon="compact"
            label="Pack"
            hint={{
              what: "Rearranges everything tightly, in reading order.",
              keys: "Ctrl+Shift+L",
            }}
            onClick={() => st.compactLayout()}
          />
          <Btn icon="pin" label={allPinned ? "Unpin" : "Pin"} tip="Keep in place when tidying up" disabled={!selCards.length} on={allPinned} onClick={() => st.togglePin()} />
          </span>
          <Btn icon="fit" label="Fit" tip="Fit everything on screen" onClick={() => useStore.setState((s) => ({ fitTick: s.fitTick + 1 }))} />
          <Sep />
          <Btn icon="undo" tip="Undo · Ctrl+Z" disabled={!canUndo} onClick={() => st.undo()} />
          <Btn icon="redo" tip="Redo · Ctrl+Y" disabled={!canRedo} onClick={() => st.redo()} />
          <Btn
            icon={lineMode === "off" ? "eyeoff" : "eye"}
            label={lineMode === "off" ? "Show connections" : "Hide connections"}
            tip={lineMode === "off" ? "Connections hidden — click to show · Ctrl+H" : "Hide all connections · Ctrl+H"}
            on={lineMode === "off"}
            onClick={() => st.toggleLines()}
          />
          <Pop icon="lines" label="View">
            <div className="pop-row"><span>Connections</span>
              <Seg value={lineMode} onChange={st.setLineMode} opts={[["all", "All", "Show every connection"], ["focus", "Focus", "Dim connections not touching the selected / hovered card"], ["selected", "Selected", "Only connections of the selected / hovered card"], ["off", "Off", "Hide all connections"]]} />
            </div>
            <div className="pop-row"><span>Line style</span>
              <Seg value={edgeStyle} onChange={st.setEdgeStyle} opts={[["curve", "Curved"], ["step", "Angled"], ["line", "Straight"]]} />
            </div>
            <div className="pop-row"><span>Card width{selCards.length ? " (selected)" : ""}</span>
              <span className="seg mini">
                {([["Narrow", 360], ["Normal", 480], ["Wide", 640], ["X-wide", 800]] as const).map(([l, w]) => (
                  <button key={l} onClick={() => st.setCardWidth(w)}>{l}</button>
                ))}
                <button title="Fit each card's width to its longest line (360–800 px)" onClick={() => st.autoFitWidth()}>Auto-fit</button>
              </span>
            </div>
            <label className="pop-check"><input type="checkbox" checked={flowLines} onChange={(e) => st.setFlowLines(e.target.checked)} /> Flowing connections (show which way they go)</label>
            <label className="pop-check"><input type="checkbox" checked={labelsOnFocus} onChange={(e) => st.setLabelsOnFocus(e.target.checked)} /> Show labels only for the focused card</label>
            <label className="pop-check"><input type="checkbox" checked={showMap} onChange={(e) => st.setShowMap(e.target.checked)} /> Show minimap</label>
          </Pop>
          <Sep />
        </>
      )}
      <div className="tb-right">
        <Btn icon="help" tip="Guide · ?" onClick={() => st.setModal("help")} />
        {hasHistory && <Btn icon="history" tip="History: earlier versions of this board" onClick={openHistory} />}
        <Btn icon={api.cloud ? "people" : "doc"} label="Share" tip={api.cloud ? "Share this board" : api.account ? "Copy a view-only link" : "Save as a web page"} onClick={() => openShare()} />
      {ghosts > 0 && (
        <div className="ghostbar">
          <span>{ghosts} assistant suggestion{ghosts > 1 ? "s" : ""}</span>
          <button className="primary" onClick={() => st.acceptGhosts()}>Accept all</button>
          <button onClick={() => st.rejectGhosts()}>Reject</button>
        </div>
      )}
      <Btn icon="sparkle" label="Assistant" tip="Assistant · Ctrl+J" on={askOpen} onClick={() => st.setAskOpen(!askOpen)} />
      <div className="tb-ask">
        <input
          value={q}
          disabled={!!busy}
          placeholder={`Ask about ${scope}…`}
          onFocus={() => st.setAskOpen(true)}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") ask();
            e.stopPropagation();
          }}
        />
        <button className="primary" disabled={!q.trim() || !!busy} onClick={ask}>Ask</button>
      </div>
      </div>
    </div>
  );
}
