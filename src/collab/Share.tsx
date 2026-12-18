import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { Icon } from "../icons";
import { peerColor, peerName } from "../live/state";
import { copyForAI, shareBoard } from "../share";
import { useStore } from "../store";
import type { JoinLink, PersonOn, Role, Target, WaitingInvite } from "../types";
import { refreshAll, signedIn, tell, useCollab } from "./state";

const ROLE: Record<string, string> = { owner: "Owner", editor: "Can edit", viewer: "Can view" };

export function Avatar({ p, size = 28 }: { p: { name: string; username: string; color: number }; size?: number }) {
  const n = peerName(p).replace(/^@/, "");
  return <span className="av" style={{ background: peerColor(p), width: size, height: size, fontSize: size * 0.42 }} title={peerName(p) + (p.username && p.name ? ` (@${p.username})` : "")}>{[...n][0]?.toUpperCase()}</span>;
}

/** Open the share dialog for the board on screen (the old "save a page" when the app has no cloud). */
export function openShare() {
  const id = useStore.getState().board.id;
  if (!api.cloud) return void shareBoard();
  useCollab.setState({ share: api.cloud.has(id) ? { board: id } : { local: id } });
}

export function ShareDialog() {
  const share = useCollab((s) => s.share);
  if (!share) return null;
  const close = () => useCollab.setState({ share: null });
  return (
    <div className="overlay" onMouseDown={close}>
      <div className="modal share-dlg glass" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === "Escape") close(); e.stopPropagation(); }}>
        {"local" in share ? <LocalShare id={share.local} close={close} /> : <People key={JSON.stringify(share)} t={share} close={close} />}
      </div>
    </div>
  );
}

function ShareRow({ icon, title, sub, on, children }: { icon: string; title: string; sub: string; on?: boolean; children: React.ReactNode }) {
  return (
    <div className="sh-row">
      <span className={`jl-ic${on ? " on" : ""}`}><Icon name={icon} size={16} /></span>
      <span className="ppl-n"><b>{title}</b><i>{sub}</i></span>
      {children}
    </div>
  );
}
function AIRow({ close }: { close: () => void }) {
  return (
    <ShareRow icon="sparkle" title="Copy for AI" sub="Text to paste into ChatGPT or Claude">
      <button onClick={() => { close(); void copyForAI(); }}>Copy</button>
    </ShareRow>
  );
}

function LocalShare({ id, close }: { id: string; close: () => void }) {
  const name = useStore((s) => (s.board.id === id ? s.board.name : s.boards.find((b) => b.id === id)?.name)) || "Untitled";
  const [busy, setBusy] = useState(false);
  return (
    <>
      <h3>Share “{name}”</h3>
      <p className="cb-sub">This board is only on this computer.</p>
      {signedIn() ? (
        <>
          <button className="primary" disabled={busy} onClick={async () => {
            setBusy(true);
            try { await useStore.getState().putOnline(id); const now = useStore.getState().board.id; if (api.cloud!.has(now)) useCollab.setState({ share: { board: now } }); else close(); } catch (e) { tell(e); } finally { setBusy(false); }
          }}><Icon name="cloud" size={16} /> {busy ? "Syncing…" : "Sync and share"}</button>
        </>
      ) : (
        <button className="primary" onClick={() => { close(); api.cloud!.signIn(); }}>Sign in to share</button>
      )}
      <div className="sh-sec">
        <ShareRow icon="doc" title="Snapshot" sub="A view-only web page">
          <button onClick={() => { close(); void shareBoard(); }}>Save</button>
        </ShareRow>
        <AIRow close={close} />
      </div>
      <div className="cb-foot"><span className="spacer" /><button onClick={close}>Close</button></div>
    </>
  );
}

function People({ t, close }: { t: Target; close: () => void }) {
  const cloud = api.cloud!;
  const isBoard = "board" in t;
  const tick = useCollab((s) => s.tick);
  const boards = useStore((s) => s.boards);
  const meta = isBoard ? boards.find((b) => b.id === t.board) : undefined;
  const group = isBoard ? undefined : cloud.groups().find((g) => g.id === t.group);
  const role: Role = (isBoard ? meta?.cloud?.role : group?.role) ?? "viewer";
  const owner = role === "owner";
  const here = useStore((s) => isBoard && s.board.id === t.board);
  const boardGroup = isBoard && meta?.cloud?.groupId ? cloud.groups().find((g) => g.id === meta.cloud!.groupId) : undefined;
  const name = (isBoard ? meta?.name : group?.name) || "Untitled";
  const me = cloud.me()!;
  const [people, setPeople] = useState<PersonOn[] | null>(null);
  const [waiting, setWaiting] = useState<WaitingInvite[]>([]);
  const [who, setWho] = useState("");
  const [as, setAs] = useState<"editor" | "viewer">("editor");
  const [msg, setMsg] = useState<{ t: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState<{ what: string; label: string; go: () => Promise<void> } | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [join, setJoin] = useState<JoinLink | null | undefined>(undefined);
  const [joinAs, setJoinAs] = useState<"editor" | "viewer">("editor");
  const [rename, setRename] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [p, w] = await Promise.all([cloud.people(t), owner ? cloud.waiting(t) : Promise.resolve([])]);
      setPeople(p);
      setWaiting(w);
      if (owner) { const j = await cloud.link(t).catch(() => undefined); setJoin(j); if (j) setJoinAs(j.role); }
    } catch (e) { setMsg({ t: (e as Error).message, bad: true }); }
  }, [JSON.stringify(t), owner]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load, tick]);
  useEffect(() => { if (isBoard) api.account?.shares().then((s) => setLink(s.find((x) => x.boardId === t.board)?.url ?? null), () => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setMsg(null);
    setSure(null);
    try { const m = await fn(); if (m) setMsg({ t: m }); } catch (e) { setMsg({ t: (e as Error).message, bad: true }); } finally { setBusy(false); }
  };
  const invite = (e: React.FormEvent) => {
    e.preventDefault();
    const go = () => void run(async () => {
      const why = await cloud.invite(who, as, t);
      if (why) throw new Error(why);
      const n = who.replace(/^@/, "").toLowerCase().trim();
      setWho("");
      await load();
      return `Invited @${n}. They'll see it in their app and can accept it there.`;
    });
    if (!me.username) useCollab.setState({ askName: { then: go } }); else go();
  };

  const copy = async (url: string) => ((await navigator.clipboard?.writeText(url).then(() => true, () => false)) ? "Link copied." : url);
  const makeLink = () => {
    const go = () => void run(async () => { const j = await cloud.setLink(t, joinAs); setJoin(j); return j ? copy(j.url) : ""; });
    if (!me.username) useCollab.setState({ askName: { then: go } }); else go();
  };

  return (
    <>
      <h3>{isBoard ? "Share" : "Space"} {rename === null ? <>“{name}”{!isBoard && owner && <button className="quiet mini" title="Rename" onClick={() => setRename(name)}><Icon name="rewrite" size={14} /></button>}</> : (
        <input className="rename" autoFocus value={rename} maxLength={40} onChange={(e) => setRename(e.target.value)} onBlur={() => setRename(null)} onKeyDown={(e) => {
          if (e.key === "Escape") { e.stopPropagation(); setRename(null); }
          if (e.key === "Enter" && rename.trim() && !isBoard) { const v = rename; setRename(null); void run(async () => { await cloud.renameGroup(t.group, v); await refreshAll(); }); }
        }} />
      )}</h3>
      {!isBoard && <p className="cb-sub">Everyone here can open every board in this space.</p>}
      {owner && (
        <form className="inv-row" onSubmit={invite}>
          <span className="un-at"><i>@</i><input autoFocus value={who} placeholder="username" spellCheck={false} autoCapitalize="off" onChange={(e) => setWho(e.target.value.replace(/^@/, ""))} /></span>
          <select value={as} onChange={(e) => setAs(e.target.value as "editor")}><option value="editor">Can edit</option><option value="viewer">Can view</option></select>
          <button className="primary" disabled={busy || who.trim().length < 3}>Invite</button>
        </form>
      )}
      <div className="ppl">
        {people === null && !msg && <p className="cb-sub">Loading…</p>}
        {people?.map((p) => {
          const self = p.userId === me.uid;
          const direct = !isBoard || p.via === "board";
          return (
            <div className="ppl-row" key={p.userId}>
              <Avatar p={p} />
              <span className="ppl-n"><b>{peerName(p)}{self ? " (you)" : ""}</b>{p.username && p.name && <i>@{p.username}</i>}{isBoard && p.via === "group" && boardGroup && <i>through “{boardGroup.name}”</i>}</span>
              {owner && !self && direct ? (
                <select value={p.role} disabled={busy} onChange={(e) => {
                  const v = e.target.value;
                  const n = peerName(p);
                  if (v === "remove") setSure({ what: `Remove ${n} from “${name}”?${join ? " The invite link stops working too." : ""}`, label: "Remove", go: async () => { await cloud.removePerson(p.userId, t); await load(); void refreshAll(); } });
                  else if (v === "hand") setSure({ what: `Make ${n} the owner? You'll stay as someone who can edit.`, label: "Hand over", go: async () => { await cloud.handOver(p.userId, t); await refreshAll(); await load(); } });
                  else void run(async () => { await cloud.setRole(p.userId, v as Role, t); await load(); });
                }}>
                  <option value="editor">Can edit</option><option value="viewer">Can view</option><option value="hand">Make owner…</option><option value="remove">Remove…</option>
                </select>
              ) : <span className="ppl-r">{ROLE[p.role]}</span>}
            </div>
          );
        })}
        {waiting.map((w) => (
          <div className="ppl-row wait" key={w.id}>
            <Avatar p={{ ...w, color: 0 }} />
            <span className="ppl-n"><b>@{w.username}</b><i>invited · {ROLE[w.role].toLowerCase()}</i></span>
            <button className="quiet" disabled={busy} onClick={() => run(async () => { await cloud.cancelInvite(w.id); await load(); })}>Cancel</button>
          </div>
        ))}
      </div>
      {sure && (
        <div className="cb-sure">
          <span>{sure.what}</span>
          <button className="danger" disabled={busy} onClick={() => run(async () => { await sure.go(); })}>{sure.label}</button>
          <button className="quiet" onClick={() => setSure(null)}>Cancel</button>
        </div>
      )}
      {((owner && join !== undefined) || (isBoard && (api.account || here))) && (
        <div className="sh-sec">
          {owner && join !== undefined && (
            <ShareRow icon="link" title="Invite link" sub={join ? "On: anyone with it can join" : "Anyone with it can join"} on={!!join}>
              <select aria-label="What people joining by link can do" value={joinAs} disabled={busy} onChange={(e) => { const v = e.target.value as "editor"; setJoinAs(v); if (join) void run(async () => { setJoin(await cloud.setLink(t, v)); }); }}><option value="editor">Can edit</option><option value="viewer">Can view</option></select>
              {join ? (
                <>
                  <button className="primary" disabled={busy} title={join.url} onClick={() => run(() => copy(join.url))}>Copy</button>
                  <button className="quiet sh-x" disabled={busy} title="Turn off: the link stops working; people who joined stay" aria-label="Turn off the invite link" onClick={() => run(async () => { await cloud.setLink(t, null); setJoin(null); return "The link no longer works. People who already joined stay."; })}><Icon name="trash" size={15} /></button>
                </>
              ) : <button className="primary" disabled={busy} onClick={makeLink}>Create</button>}
            </ShareRow>
          )}
          {isBoard && role !== "viewer" && api.account && (here || link) && (
            <ShareRow icon="eye" title="Snapshot" sub="View only, no sign-in" on={!!link}>
              {/* (the page is drawn from the board on screen) */}
              {here && <button disabled={busy} title={link ? "Update it to the board as it is now and copy its link" : "Make it and copy its link"} onClick={() => run(async () => { await shareBoard(); const s = await api.account!.shares(); setLink(s.find((x) => x.boardId === t.board)?.url ?? null); })}>{link ? "Update & copy" : "Create"}</button>}
              {link && <button className="quiet sh-x" disabled={busy} title="Remove: its link stops opening" aria-label="Remove the snapshot" onClick={() => run(async () => { await api.account!.unshare(t.board); setLink(null); return "Snapshot removed: its link no longer opens."; })}><Icon name="trash" size={15} /></button>}
            </ShareRow>
          )}
          {here && <AIRow close={close} />}
        </div>
      )}
      {msg && <p className={`cb-msg${msg.bad ? " bad" : ""}`}>{msg.t}</p>}
      <div className="cb-foot">
        {!owner && (isBoard ? people?.some((p) => p.userId === me.uid && p.via === "board") : true) && (
          <button className="danger" disabled={busy} onClick={() => setSure({ what: isBoard ? `Leave “${name}”? You'll need a new invite to come back.` : `Leave “${name}”? Boards you own leave the space with you.`, label: "Leave", go: async () => { await cloud.removePerson(me.uid, t); close(); const cur = useStore.getState().board.id; await refreshAll(); if (!cloud.has(cur) && isBoard && cur === t.board) await useStore.getState().leaveBoard(cur); } })}>Leave</button>
        )}
        {!isBoard && owner && <button className="danger" disabled={busy} onClick={() => setSure({ what: `Delete the space “${name}”? Its boards stay with their owners; people in the space lose access.`, label: "Delete space", go: async () => { await cloud.deleteGroup(t.group); close(); await refreshAll(); } })}>Delete space</button>}
        <span className="spacer" />
        <button onClick={close}>Done</button>
      </div>
    </>
  );
}
