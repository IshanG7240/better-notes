import { useState } from "react";
import { GUIDE_NAME } from "../guide";
import { onlineCopies, useStore } from "../store";
import { bump } from "./state";

/** Settings → Account (desktop): put online copies of the boards on this computer, all in one go. */
export function BringBoards() {
  const boards = useStore((s) => s.boards);
  const local = boards.filter((b) => !b.cloud);
  const copied = onlineCopies();
  const there = (id: string) => boards.some((b) => b.cloud && b.id === copied[id]);
  const [picked, setPicked] = useState(() => new Set(local.filter((b) => !there(b.id) && b.name !== GUIDE_NAME && !b.name.startsWith("Sample · ")).map((b) => b.id)));
  const [busy, setBusy] = useState(0); // boards done + 1
  const [msg, setMsg] = useState("");
  if (!local.length) return null;
  const ids = local.filter((b) => picked.has(b.id)).map((b) => b.id);
  const flip = (id: string) => setPicked((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  const go = async () => {
    setBusy(1);
    setMsg("");
    try {
      const { done, failed } = await useStore.getState().copyOnline(ids, (n) => setBusy(n + 1));
      setPicked((s) => new Set([...s].filter((id) => !onlineCopies()[id])));
      setMsg(`Copied ${done} board${done === 1 ? "" : "s"} to the cloud.` + (failed.length ? ` Not copied: ${failed.join("; ")}` : ""));
      bump();
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(0); }
  };
  return (
    <div className="set-row">
      <span className="nm">Copy all to cloud</span>
      <p className="hint">Copies this computer's boards to your account. Only you can open them until you invite someone, and the ones on this computer stay as they are. Spaces come along; assistant chats and older versions don't.</p>
      <ul className="acct-shares bring">
        {local.map((b) => (
          <li key={b.id}><label><input type="checkbox" checked={picked.has(b.id)} disabled={!!busy} onChange={() => flip(b.id)} /> <span>{b.name || "Untitled"}</span></label>{there(b.id) && <span className="hint">already in the cloud</span>}</li>
        ))}
      </ul>
      <div className="acct-btns"><button className="primary" disabled={!!busy || !ids.length} onClick={go}>{busy ? `Copying ${Math.min(busy, ids.length)} of ${ids.length}…` : `Copy ${ids.length} board${ids.length === 1 ? "" : "s"} to cloud`}</button></div>
      {msg && <p className="acct-msg">{msg}</p>}
    </div>
  );
}
