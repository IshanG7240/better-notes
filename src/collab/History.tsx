import { useEffect, useMemo, useState } from "react";
import * as Y from "yjs";
import { api } from "../api";
import { fullH } from "../heights";
import { live } from "../live/current";
import { docToBoard, edgeFields, isGhostEdge, isGhostNode, nodeFields, seedDoc, toEdge, toNode } from "../live/doc";
import { useLive } from "../live/state";
import { boxRect, cardW, estHeight } from "../layout";
import { settleUndo, useStore } from "../store";
import { FRAME_COLORS } from "../FrameNode";
import { isCard, isFrame, type AppNode, type Board, type BoardVersion } from "../types";
import { tell, useCollab } from "./state";

/** The open board keeps earlier versions: it syncs and this person may edit it. */
export const useHasHistory = () => {
  const id = useLive((s) => (s.role === "viewer" ? null : s.id));
  const here = useStore((s) => s.board.id);
  return !!api.cloud && id === here;
};
export const openHistory = () => useCollab.setState({ history: useStore.getState().board.id });

export function HistoryDialog() {
  const id = useCollab((s) => s.history);
  const here = useStore((s) => s.board.id);
  const can = useHasHistory();
  useEffect(() => { if (id && (id !== here || !can)) useCollab.setState({ history: null }); }, [id, here, can]);
  return id && id === here && can ? <History key={id} id={id} /> : null;
}

const when = (at: number) => {
  const d = new Date(at), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86400_000);
  const day = days === 0 ? "Today" : days === 1 ? "Yesterday" : d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return `${day}, ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
};
/** A stored version as a clean board (older formats too). */
const readVersion = (b: Board, id: string): Board => {
  const d = new Y.Doc();
  seedDoc(d, b, "version");
  return docToBoard(d, id);
};

/** What restoring `then` would do to the board as it is `now`. */
export function compare(now: Board, then: Board) {
  const real = now.nodes.filter((n) => !isGhostNode(n));
  const cur = new Map(real.map((n) => [n.id, n])), old = new Map(then.nodes.map((n) => [n.id, n]));
  const back = then.nodes.filter((n) => !cur.has(n.id));
  const gone = real.filter((n) => !old.has(n.id));
  const changed: AppNode[] = [];
  let moved = 0;
  for (const n of then.nodes) {
    const c = cur.get(n.id);
    if (!c) continue;
    const a = nodeFields(c), b = nodeFields(n);
    const differs = (keys: string[]) => keys.some((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
    if (differs(["title", "bullets", "d:kind"])) changed.push(n);
    else if (differs(["pos", "w", "h"])) moved++;
  }
  const lines = (list: Board["edges"]) => new Set(list.filter((e) => !isGhostEdge(e)).map((e) => JSON.stringify([e.id, edgeFields(e).s, edgeFields(e).t, edgeFields(e).label])));
  const x = lines(now.edges), y = lines(then.edges);
  const links = new Set([...x].filter((l) => !y.has(l)).concat([...y].filter((l) => !x.has(l))).map((l) => JSON.parse(l)[0])).size;
  return { back, gone, changed, moved, links };
}

/** Put the board back as it was. Others see it at once; Ctrl+Z takes it back. */
async function restore(id: string, v: Board, at: number) {
  if (live?.id !== id || !live.canEdit) return;
  const real = (b: Board): Board => ({ ...b, nodes: b.nodes.filter((n) => !isGhostNode(n)), edges: b.edges.filter((e) => !isGhostEdge(e)) });
  // keep what is there now as a version of its own (a database without that function yet: Ctrl+Z still works)
  await api.cloud!.history.keep({ ...real(useStore.getState().board), updatedAt: Date.now() }).catch((e) => console.warn("history:", (e as Error).message));
  if (live?.id !== id || !live.canEdit || useStore.getState().board.id !== id) return;
  settleUndo(1500); // one undo step of its own
  useStore.setState((s) => {
    const cur = new Map(s.board.nodes.map((n) => [n.id, n])), was = new Map(s.board.edges.map((e) => [e.id, e]));
    const nodes = v.nodes.map((n) => ({ ...(toNode(n.id, nodeFields(n), cur.get(n.id)) ?? n), selected: false }) as AppNode);
    const edges = v.edges.map((e) => toEdge(e.id, edgeFields(e), was.get(e.id)) ?? e);
    const have = new Set(nodes.map((n) => n.id));
    // the assistant's open suggestions stay
    nodes.push(...s.board.nodes.filter(isGhostNode).filter((n) => !have.has(n.id)));
    edges.push(...s.board.edges.filter(isGhostEdge));
    return { animating: true, fitTick: s.fitTick + 1, note: `Restored the board from ${when(at)}. Ctrl+Z takes it back.`, board: { ...s.board, nodes, edges } };
  });
  setTimeout(() => useStore.setState({ animating: false }), 600);
  useCollab.setState({ history: null });
}

function History({ id }: { id: string }) {
  const [list, setList] = useState<BoardVersion[] | null>(null);
  const [pick, setPick] = useState<BoardVersion | null>(null);
  const [seen, setSeen] = useState<{ key: number; board: Board } | null>(null);
  const [failed, setFailed] = useState("");
  const [busy, setBusy] = useState(false);
  const now = useStore((s) => s.board);
  const close = () => useCollab.setState({ history: null });
  useEffect(() => {
    api.cloud!.history.list(id).then((l) => { setList(l); setPick(l[0] ?? null); }, (e) => setFailed((e as Error).message));
  }, [id]);
  useEffect(() => {
    if (!pick) return;
    let on = true;
    setFailed("");
    api.cloud!.history.get(id, pick.key).then(
      (b) => { if (!on) return; if (b) setSeen({ key: pick.key, board: readVersion(b, id) }); else setFailed("That version isn't there any more."); },
      (e) => { if (on) setFailed((e as Error).message); },
    );
    return () => { on = false; };
  }, [id, pick]);
  const v = seen && seen.key === pick?.key ? seen.board : null;
  const diff = useMemo(() => (v ? compare(now, v) : null), [now, v]);
  const names = (l: AppNode[]) => l.slice(0, 6).map((n) => n.data.title || (isFrame(n) ? "Untitled frame" : "Untitled card")).join(", ") + (l.length > 6 ? ` and ${l.length - 6} more` : "");
  const same = diff && !diff.back.length && !diff.gone.length && !diff.changed.length && !diff.moved && !diff.links;
  const run = (go: () => Promise<unknown>) => async () => { setBusy(true); try { await go(); } catch (e) { tell(e); } finally { setBusy(false); } };
  return (
    <div className="overlay" onMouseDown={close}>
      <div className="modal history glass" tabIndex={-1} ref={(el) => { if (el && !el.contains(document.activeElement)) el.focus(); }} onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === "Escape") close(); e.stopPropagation(); }}>
        <h3>History of “{now.name || "Untitled"}”</h3>
        {list && !list.length && <p className="cb-sub">No earlier versions yet. They are kept as the board is edited.</p>}
        {!list && !failed && <p className="cb-sub">Loading…</p>}
        {failed && <p className="cb-msg bad">{failed}</p>}
        {!!list?.length && (
          <div className="hist">
            <div className="hist-list">
              {list.map((x) => <button key={x.key} className={x.key === pick?.key ? "on" : ""} onClick={() => setPick(x)}>{when(x.at)}</button>)}
            </div>
            <div className="hist-view">
              {v && diff ? (
                <>
                  <Preview v={v} back={new Set(diff.back.map((n) => n.id))} changed={new Set(diff.changed.map((n) => n.id))} />
                  <div className="hist-diff">
                    {same && <p>Same as the board now.</p>}
                    {!!diff.back.length && <p className="back"><b>Brings back:</b> {names(diff.back)}</p>}
                    {!!diff.changed.length && <p className="changed"><b>Changes the text of:</b> {names(diff.changed)}</p>}
                    {!!diff.gone.length && <p><b>Removes:</b> {names(diff.gone)}</p>}
                    {!!(diff.moved || diff.links) && <p>{[diff.moved ? `Moves or resizes ${diff.moved}` : "", diff.links ? `${diff.links} connection${diff.links > 1 ? "s" : ""} differ${diff.links > 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ")}</p>}
                  </div>
                </>
              ) : !failed && <p className="cb-sub">Loading…</p>}
            </div>
          </div>
        )}
        <div className="cb-foot">
          <button className="quiet" onClick={close}>Close</button>
          <span className="spacer" />
          {!!list?.length && (
            <>
              <button disabled={!v || busy} title="A new board with this version; this one stays as it is" onClick={run(async () => { close(); await useStore.getState().duplicateBoard(id, v!); })}>Open as a copy</button>
              <button className="primary" disabled={!v || busy || !!same} title="For everyone on this board" onClick={run(() => restore(id, v!, pick!.at))}>Restore</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** A small drawing of a version; what would come back or change is outlined. */
function Preview({ v, back, changed }: { v: Board; back: Set<string>; changed: Set<string> }) {
  if (!v.nodes.length) return <div className="hist-map empty">An empty board</div>;
  const boxes = new Map(v.nodes.map((n) => {
    const r = boxRect(n);
    return [n.id, isCard(n) ? { x: r.x, y: r.y, w: n.width ?? v.look?.cardW ?? cardW(n), h: fullH.get(n.id) ?? estHeight(n) } : r] as const;
  }));
  const all = [...boxes.values()];
  const x = Math.min(...all.map((r) => r.x)) - 40, y = Math.min(...all.map((r) => r.y)) - 40;
  const w = Math.max(...all.map((r) => r.x + r.w)) + 40 - x, h = Math.max(...all.map((r) => r.y + r.h)) + 40 - y;
  const fs = Math.max(20, Math.min(40, Math.max(w / 55, h / 32)));
  const mid = (id: string) => { const r = boxes.get(id)!; return [r.x + r.w / 2, r.y + r.h / 2]; };
  const mark = (id: string) => (back.has(id) ? " back" : changed.has(id) ? " changed" : "");
  const order = [...v.nodes].sort((a, b) => Number(isCard(a)) - Number(isCard(b)) || boxes.get(b.id)!.w * boxes.get(b.id)!.h - boxes.get(a.id)!.w * boxes.get(a.id)!.h);
  return (
    <svg className="hist-map" viewBox={`${x} ${y} ${w} ${h}`} preserveAspectRatio="xMidYMid meet">
      {order.filter(isFrame).map((n) => { const r = boxes.get(n.id)!; return (
        <g key={n.id} className={`f${mark(n.id)}`} style={{ ["--fc" as string]: FRAME_COLORS[n.data.color % FRAME_COLORS.length] }}>
          <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={18} />
          <text x={r.x + 20} y={r.y + 14 + fs} fontSize={fs}>{clip(n.data.title, r.w - 40, fs)}</text>
        </g>
      ); })}
      {v.edges.map((e) => { const [a, b] = mid(e.source), [c, d] = mid(e.target); return <line key={e.id} x1={a} y1={b} x2={c} y2={d} />; })}
      {order.filter(isCard).map((n) => { const r = boxes.get(n.id)!; return (
        <g key={n.id} className={`c${mark(n.id)}`}>
          <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={12} />
          <text x={r.x + 14} y={r.y + 8 + fs} fontSize={fs}>{clip(n.data.title || n.data.bullets.split("\n")[0], r.w - 28, fs)}</text>
        </g>
      ); })}
    </svg>
  );
}
const clip = (t: string, w: number, fs: number) => { const n = Math.max(1, Math.floor(w / (fs * 0.58))); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
