import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useDismiss } from "../useDismiss";
import { useShallow } from "zustand/react/shallow";
import { ViewportPortal, useReactFlow, useStore as useFlow } from "@xyflow/react";
import { api } from "../api";
import { Icon } from "../icons";
import { live } from "../live/current";
import { presence } from "../live/session";
import { peerColor, peerName, useLive } from "../live/state";
import { onlineCopyOf, useStore } from "../store";
import { Avatar } from "./Share";
import { refreshAll, signedIn, tell, useCollab } from "./state";

const LINK: Record<string, [string, string]> = {
  connecting: ["Connecting…", "Edits are kept on this device and sent when the connection is back"],
  offline: ["Offline", "Edits are kept on this device and sent when the connection is back"],
  signin: ["Sign in again", "Your sign-in has ended; edits are kept on this device until you sign in again"],
  outdated: ["Update needed", "A newer version of Better Notes saved this board"],
  full: ["Board full", "This board is too big to sync"],
};

/** Top bar: who is here (click to follow) and whether edits are getting through. */
export function LiveBar() {
  const { id, role, link, pending, people, follow } = useLive(useShallow((s) => ({ id: s.id, role: s.role, link: s.link, pending: s.pending, people: s.people, follow: s.follow })));
  const here = useStore((s) => s.board.id);
  const boards = useStore((s) => s.boards);
  if (!id) {
    // a board on this computer: say so, or it looks like one that syncs
    if (api.web || !signedIn() || api.cloud!.has(here)) return null;
    const online = onlineCopyOf(here, boards);
    return (
      <div className="livebar">
        {online
          ? <button className="chip link warn" title="Changes made here stay on this computer. The cloud board is the one that syncs." onClick={() => void useStore.getState().openBoard(online)}>Backup · <b>Open cloud board</b></button>
          : <button className="chip link none" title="Only you, and only here. Click to copy it to the cloud." onClick={() => useCollab.setState({ share: { local: here } })}>This computer only</button>}
      </div>
    );
  }
  const seen = new Set<string>([api.cloud?.me()?.uid ?? ""]);
  const others = people.filter((p) => !seen.has(p.uid) && seen.add(p.uid));
  const bad = LINK[link];
  return (
    <div className="livebar">
      {role === "viewer" && <span className="chip" title="The owner of this board gave you view access">View only</span>}
      <span className={`chip link ${bad ? "off" : pending ? "busy" : "on"}`} title={bad ? bad[1] : pending ? "Sending your latest edits" : "Everything is synced"}>{bad ? bad[0] : "Live"}</span>
      {others.slice(0, 6).map((p) => (
        <button key={p.uid} className={`av-btn${follow === p.conn ? " on" : ""}`} style={{ ["--pc" as string]: peerColor(p) }} title={follow === p.conn ? `Following ${peerName(p)}: click to stop` : `${peerName(p)}: click to follow their view`} onClick={() => useLive.setState({ follow: follow === p.conn ? null : p.conn })}><Avatar p={p} size={26} /></button>
      ))}
      {others.length > 6 && <span className="chip">+{others.length - 6}</span>}
    </div>
  );
}

/** Top bar: invites waiting for an answer. */
export function InviteBell() {
  const { invites, inbox } = useCollab(useShallow((s) => ({ invites: s.invites, inbox: s.inbox })));
  const btn = useRef<HTMLButtonElement>(null);
  useDismiss(inbox, (t) => !!(t instanceof Element ? t : t.parentElement)?.closest(".bell-pop, .bell"), () => useCollab.setState({ inbox: false }));
  if (!signedIn() || (!invites.length && !inbox)) return null;
  const r = btn.current?.getBoundingClientRect();
  const answer = async (id: string, accept: boolean) => {
    try {
      const board = await api.cloud!.answer(id, accept);
      await refreshAll();
      if (!useCollab.getState().invites.length) useCollab.setState({ inbox: false });
      if (accept && board) await useStore.getState().openBoard(board);
    } catch (e) { tell(e); void refreshAll(); }
  };
  return (
    <div className="bell">
      <button ref={btn} className="ghostbtn iconbtn" title="Invites" onClick={() => useCollab.setState({ inbox: !inbox })}><Icon name="inbox" size={20} /><span className="badge">{invites.length}</span></button>
      {inbox && (
        createPortal(
          <div className="bell-pop glass" style={{ left: Math.max(8, Math.min((r?.right ?? 400) - 340, window.innerWidth - 348)), top: (r?.bottom ?? 50) + 8 }}>
            <div className="grp-title">Invites</div>
            {invites.map((i) => (
              <div key={i.id} className="inv">
                <p><b>{i.fromName || (i.from ? "@" + i.from : "Someone")}</b>{i.from && i.fromName ? ` (@${i.from})` : ""} invites you to the {i.kind === "group" ? "space" : "board"} <b>“{i.name}”</b>{i.kind === "group" ? ` (${i.boards} board${i.boards === 1 ? "" : "s"})` : ""}. You could {i.role === "editor" ? "edit" : "view"} it.</p>
                <div className="acct-btns"><button className="primary" onClick={() => answer(i.id, true)}>Accept</button><button onClick={() => answer(i.id, false)}>Decline</button></div>
              </div>
            ))}
            {!invites.length && <p className="cb-sub">Nothing waiting.</p>}
          </div>,
          document.body,
        )
      )}
    </div>
  );
}

/** On the canvas: the others' cursors, selections and who is editing what; and telling them about ours. */
export function Peers() {
  const id = useLive((s) => s.id);
  return id ? <PeersOn /> : null;
}
function PeersOn() {
  const { people, peers, follow } = useLive(useShallow((s) => ({ people: s.people, peers: s.peers, follow: s.follow })));
  const zoom = useFlow((s) => s.transform[2]);
  const rf = useReactFlow();
  const dom = useFlow((s) => s.domNode);

  // where I am
  useEffect(() => {
    if (!dom) return;
    let editing: string | null = null;
    const move = (e: PointerEvent) => { const p = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }); presence({ c: [Math.round(p.x), Math.round(p.y)] }); };
    const out = () => presence({ c: null });
    const focus = () => {
      const a = document.activeElement;
      const now = a instanceof HTMLElement && (a.isContentEditable || a.tagName === "TEXTAREA") ? a.closest<HTMLElement>(".react-flow__node")?.dataset.id ?? null : null;
      if (now !== editing) { editing = now; presence({ edit: now }); }
    };
    const later = () => setTimeout(focus, 0);
    dom.addEventListener("pointermove", move, true);
    dom.addEventListener("pointerleave", out);
    window.addEventListener("focusin", later);
    window.addEventListener("focusout", later);
    return () => { dom.removeEventListener("pointermove", move, true); dom.removeEventListener("pointerleave", out); window.removeEventListener("focusin", later); window.removeEventListener("focusout", later); };
  }, [dom, rf]);
  const view = useFlow((s) => `${Math.round(s.transform[0])},${Math.round(s.transform[1])},${s.transform[2]},${s.width},${s.height}`);
  useEffect(() => {
    const [x, y, z, w, h] = view.split(",").map(Number);
    if (w && h) presence({ vp: [Math.round((w / 2 - x) / z), Math.round((h / 2 - y) / z), Math.round(z * 1000) / 1000] });
  }, [view]);

  // following someone: until I move the view myself
  const vp = follow !== null ? peers[follow]?.vp : undefined;
  const key = vp?.join();
  useEffect(() => { if (vp) void rf.setCenter(vp[0], vp[1], { zoom: vp[2], duration: 150 }); }, [key, follow]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (follow === null || !dom) return;
    const stop = () => useLive.setState({ follow: null });
    dom.addEventListener("wheel", stop, { capture: true, passive: true });
    dom.addEventListener("pointerdown", stop, true);
    return () => { dom.removeEventListener("wheel", stop, true); dom.removeEventListener("pointerdown", stop, true); };
  }, [follow, dom]);

  // selections and "is editing": outlines drawn with a generated style sheet, so cards don't re-render for it
  const sheet = useRef<HTMLStyleElement>(null);
  const css = people.map((p) => {
    const v = peers[p.conn];
    if (!v) return "";
    const color = peerColor(p);
    const name = (p.username || "someone").replace(/[^a-z0-9_]/g, ""); // (goes into a style sheet)
    const sel = (Array.isArray(v.sel) ? v.sel : []).filter((x) => typeof x === "string").slice(0, 60).map((x) => `.react-flow__node[data-id="${CSS.escape(x)}"]`);
    const ed = typeof v.edit === "string" ? `.react-flow__node[data-id="${CSS.escape(v.edit)}"]` : "";
    return (sel.length ? `${sel.map((q) => `${q}>.card,${q}>.frame`).join()}{outline:2px solid ${color};outline-offset:2px}` : "")
      + (ed ? `${ed}>.card,${ed}>.frame{outline:2px solid ${color};outline-offset:2px}${ed}::after{content:"@${name} is editing";background:${color}}` : "");
  }).join("\n");
  useEffect(() => { if (sheet.current && sheet.current.textContent !== css) sheet.current.textContent = css; }, [css]);

  return (
    <>
      <style ref={sheet} />
      <ViewportPortal>
        {people.map((p) => {
          const c = peers[p.conn]?.c;
          if (!Array.isArray(c) || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) return null;
          return (
            <div key={p.conn} className="peer" style={{ transform: `translate(${c[0]}px,${c[1]}px) scale(${1 / zoom})` }}>
              <svg width="18" height="20" viewBox="0 0 18 20"><path d="M1.5 1.5l5 16 2.8-6.6 6.7-2.3z" fill={peerColor(p)} stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" /></svg>
              <span style={{ background: peerColor(p) }}>{peerName(p)}</span>
            </div>
          );
        })}
      </ViewportPortal>
    </>
  );
}

/** Where things others are dragging right now are: their board positions follow when they let go. */
export function usePeerDrag(): Record<string, [number, number]> | null {
  return useLive(useShallow((s) => {
    let out: Record<string, [number, number]> | null = null;
    for (const p of Object.values(s.peers)) if (p.drag && typeof p.drag === "object") for (const [id, xy] of Object.entries(p.drag)) if (Array.isArray(xy) && Number.isFinite(xy[0]) && Number.isFinite(xy[1])) (out ??= {})[id] = xy;
    return out;
  }));
}
export const holdDrag = (on: boolean) => live?.hold(on);
