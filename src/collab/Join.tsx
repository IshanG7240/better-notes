import { useEffect, useState } from "react";
import { api } from "../api";
import { useStore } from "../store";
import type { LinkInfo } from "../types";
import { refreshAll, useCollab } from "./state";

/** Someone opened an invite link: says what it is and joins on a click. */
export function JoinDialog() {
  const token = useCollab((s) => s.join);
  return token ? <Join key={token} token={token} /> : null;
}
function Join({ token }: { token: string }) {
  const cloud = api.cloud!;
  useCollab((s) => s.tick); // (a username was just chosen)
  const [info, setInfo] = useState<LinkInfo | null | undefined>(undefined);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const close = () => useCollab.setState({ join: null });
  const open = async (i: LinkInfo) => {
    await refreshAll();
    close();
    if (i.kind === "board") await useStore.getState().openBoard(i.id);
    else {
      const first = useStore.getState().boards.find((b) => b.cloud?.groupId === i.id);
      if (first) await useStore.getState().openBoard(first.id);
      else useStore.setState({ note: `You're in the space “${i.name}” now. It's in the sidebar.` });
    }
  };
  useEffect(() => { cloud.peekLink(token).then((i) => { if (i?.mine) void open(i).catch((e) => setMsg((e as Error).message)); else setInfo(i); }, (e) => setMsg((e as Error).message)); }, [token]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = async () => {
    setBusy(true);
    setMsg("");
    try { if (await cloud.joinLink(token)) await open(info!); else setInfo(null); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  const who = info ? info.fromName || (info.from ? "@" + info.from : "Someone") : "";
  return (
    <div className="overlay" onMouseDown={close}>
      <div className="modal glass" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === "Escape") close(); e.stopPropagation(); }}>
        {info ? (
          <>
            <h3>Join “{info.name}”</h3>
            <p className="cb-sub"><b>{who}</b>{info.from && info.fromName ? ` (@${info.from})` : ""} shared this {info.kind === "group" ? "space" : "board"}{info.kind === "group" ? ` (${info.boards} board${info.boards === 1 ? "" : "s"})` : ""}. You could {info.role === "editor" ? "edit" : "view"} it, and the people in it would see your name.</p>
          </>
        ) : <h3>{info === null ? "This link no longer works" : "Opening the link…"}</h3>}
        {info === null && <p className="cb-sub">Its owner turned it off or deleted what it led to. Ask them for a new one.</p>}
        {msg && <p className="cb-msg bad">{msg}</p>}
        <div className="acct-btns">
          {info && <button className="primary" autoFocus disabled={busy} onClick={() => { if (cloud.me()!.username) void go(); else useCollab.setState({ askName: { then: () => void go() } }); }}>{busy ? "Joining…" : `Join as @${cloud.me()!.username || "…"}`}</button>}
          <button onClick={close}>{info ? "Not now" : "Close"}</button>
        </div>
      </div>
    </div>
  );
}
