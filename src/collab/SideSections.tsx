import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api } from "../api";
import { Icon } from "../icons";
import { leaving } from "../live/current";
import { useStore } from "../store";
import type { BoardMeta } from "../types";
import { useDismiss } from "../useDismiss";
import { colorOf, useShut } from "./boardlook";
import { joinToken } from "./joinlink";
import { refreshAll, signedIn, tell, useCollab } from "./state";

/** A part of the sidebar with its own colour; a click on its title folds it. */
export function Section({ id, kind, icon, title, count, finding, buttons, children }: { id: string; kind: string; icon: string; title: string; count: number; finding?: boolean; buttons?: ReactNode; children: ReactNode }) {
  const shut = useShut((s) => !!s.shut[id]) && !finding;
  const flip = useShut((s) => s.flip);
  return (
    <section className={`side-part ${kind}`}>
      <div className="side-sec" onClick={() => flip(id)}>
        <span className="sec-ic"><Icon name={icon} size={14} /><span className={`gch${shut ? " is-shut" : " open"}`}><Icon name="chevR" size={13} /></span></span><span className="gn">{title}</span>
        <span className="sec-b" onClick={(e) => e.stopPropagation()}>{buttons}</span>
        {count > 0 && <span className="gc">{count}</span>}
      </div>
      {!shut && children}
    </section>
  );
}

/** Sidebar: the account's boards, its groups, and what others shared. */
export function CloudSections({ row, hit, finding }: { row: (b: BoardMeta) => ReactNode; hit: (b: BoardMeta) => boolean; finding: boolean }) {
  const boards = useStore((s) => s.boards);
  const newBoard = useStore((s) => s.newBoard);
  useCollab((s) => s.tick);
  const [adding, setAdding] = useState<string | null>(null);
  const [pasting, setPasting] = useState<string | null>(null);
  const { shut, flip } = useShut();
  if (!signedIn()) return null;
  const online = boards.filter((b) => b.cloud && hit(b));
  const groups = [...api.cloud!.groups()].sort((a, b) => a.name.localeCompare(b.name)).filter((g) => !finding || online.some((b) => b.cloud!.groupId === g.id));
  const joinBy = (text: string) => {
    const t = joinToken(text);
    if (t) { setPasting(null); useCollab.setState({ join: t }); } else if (text.trim().length > 20) tell(new Error("That isn't an invite link of Better Notes."));
  };
  const inGroup = (b: BoardMeta) => !!b.cloud!.groupId && groups.some((g) => g.id === b.cloud!.groupId);
  const mine = online.filter((b) => b.cloud!.mine && !inGroup(b));
  const shared = online.filter((b) => !b.cloud!.mine && !inGroup(b));
  const make = (groupId?: string) => void newBoard({ cloud: true, groupId }).catch(tell);
  const addGroup = async (name: string) => {
    setAdding(null);
    if (!name.trim()) return;
    try { await api.cloud!.newGroup(name); await refreshAll(); } catch (e) { tell(e); }
  };
  return (
    <>
      {(!finding || mine.length > 0) && (
        <Section id="§mine" kind="mine" icon="cloud" title="My boards" count={mine.length} finding={finding} buttons={<button title="New online board" onClick={() => make()}><Icon name="plus" size={14} /></button>}>
          {mine.map(row)}
          {!mine.length && <div className="side-none">None yet</div>}
        </Section>
      )}
      {(!finding || groups.length > 0) && (
        <Section id="§groups" kind="groups" icon="folder" title="Groups" count={groups.length} finding={finding} buttons={<button title="New group: boards you share with the same people" onClick={() => { if (shut["§groups"]) flip("§groups"); setAdding(""); }}><Icon name="plus" size={14} /></button>}>
          {adding !== null && <div className="side-in"><input className="bn-edit" autoFocus placeholder="Group name" maxLength={40} value={adding} onChange={(e) => setAdding(e.target.value)} onBlur={() => setAdding(null)} onKeyDown={(e) => { if (e.key === "Enter") void addGroup(adding); if (e.key === "Escape") setAdding(null); e.stopPropagation(); }} /></div>}
          {groups.map((g) => {
            const list = online.filter((b) => b.cloud!.groupId === g.id);
            const closed = shut[g.id] && !finding;
            return (
              <div key={g.id} className="grp" style={{ ["--gc" as string]: colorOf(g.id) }}>
                <div className="grp-head" onClick={() => flip(g.id)}>
                  <span className={`gch${closed ? "" : " open"}`}><Icon name="chevR" size={13} /></span><span className="gf"><Icon name="folder" size={15} /></span><span className="gn">{g.name}</span>
                  <button title="People in this group" onClick={(e) => { e.stopPropagation(); useCollab.setState({ share: { group: g.id } }); }}><Icon name="people" size={14} /></button>
                  {g.role !== "viewer" && <button title="New board in this group" onClick={(e) => { e.stopPropagation(); make(g.id); }}><Icon name="plus" size={14} /></button>}
                  {g.people > 1 && <span className="gp" title={`${g.people} people`}><Icon name="people" size={13} />{g.people}</span>}
                  <span className="gc">{list.length}</span>
                </div>
                {!closed && list.map(row)}
              </div>
            );
          })}
          {!groups.length && adding === null && <div className="side-none">None yet</div>}
        </Section>
      )}
      {(!finding || shared.length > 0) && (
        <Section id="§shared" kind="shared" icon="people" title="Shared with me" count={shared.length} finding={finding} buttons={<button title="Open an invite link" onClick={() => { if (shut["§shared"]) flip("§shared"); setPasting(""); }}><Icon name="link" size={14} /></button>}>
          {pasting !== null && <div className="side-in"><input className="bn-edit" autoFocus placeholder="Paste an invite link" value={pasting} onChange={(e) => { setPasting(e.target.value); joinBy(e.target.value); }} onBlur={() => setPasting(null)} onKeyDown={(e) => { if (e.key === "Escape") setPasting(null); e.stopPropagation(); }} /></div>}
          {shared.map(row)}
          {!shared.length && pasting === null && <div className="side-none">Nothing yet</div>}
        </Section>
      )}
    </>
  );
}

/** Desktop, signed out: the way in. */
export function SignInRow() {
  if (!api.cloud || api.web || signedIn()) return null;
  return <div className="side-join"><button className="quiet" onClick={() => api.cloud!.signIn()}><Icon name="people" size={15} /> Sign in to work together</button></div>;
}

/** What a row of an online board offers: people, group, delete or leave. */
export function CloudRowButtons({ b }: { b: BoardMeta }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [to, setTo] = useState<{ id: string; name: string; people: number } | null>(null);
  const [armed, setArmed] = useState(false);
  useDismiss(!!menu, (t) => !!(t instanceof Element ? t : t.parentElement)?.closest(".grp-menu, .grp-btn"), () => { setMenu(null); setTo(null); });
  const c = b.cloud!, cloud = api.cloud!;
  const groups = cloud.groups();
  const direct = !c.mine && !groups.some((g) => g.id === c.groupId);
  const move = async (groupId: string | null) => {
    setMenu(null);
    setTo(null);
    try { await cloud.move(b.id, groupId); await refreshAll(); } catch (e) { tell(e); }
  };
  const arm = (go: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    if (armed) { setArmed(false); go(); } else { setArmed(true); setTimeout(() => setArmed(false), 2500); }
  };
  const leave = async () => {
    leaving.add(b.id);
    try {
      await cloud.removePerson(cloud.me()!.uid, { board: b.id });
      await refreshAll();
      await useStore.getState().leaveBoard(b.id);
      await (await import("../live/session")).forget(b.id);
    } catch (e) { tell(e); }
    leaving.delete(b.id);
  };
  return (
    <span className={`cb-row${armed || menu ? " on" : ""}`}>
      <button className="row-ic" title="Share" onClick={(e) => { e.stopPropagation(); useCollab.setState({ share: { board: b.id } }); }}><Icon name="people" size={14} /></button>
      {c.mine && <button className={`grp-btn row-ic${menu ? " on" : ""}`} title="Move to a group" onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setTo(null); setMenu(menu ? null : { x: r.right, y: r.bottom + 4 }); }}><Icon name="folder" size={14} /></button>}
      {(c.mine || direct) && (
        <button className={`row-ic${armed ? " armed" : ""}`} title={armed ? "Click again" : c.mine ? "Delete for everyone" : "Leave this board"} onClick={arm(() => void (c.mine ? useStore.getState().deleteBoard(b.id) : leave()))}>
          {armed ? <span className="sure">{c.mine ? (c.shared ? "Delete for all?" : "Delete?") : "Leave?"}</span> : <Icon name={c.mine ? "trash" : "x"} size={14} />}
        </button>
      )}
      {menu && createPortal(
        <div className="grp-menu glass" style={{ left: Math.max(8, menu.x - 200), top: Math.min(menu.y, window.innerHeight - 260) }} onClick={(e) => e.stopPropagation()}>
          <div className="grp-title">Group</div>
          {to ? (
            <div className="ask">Everyone in “{to.name}” ({to.people} people) will be able to open this board.
              <div><button className="on" onClick={() => move(to.id)}>Move it</button><button onClick={() => setTo(null)}>Cancel</button></div>
            </div>
          ) : (
            <>
              {groups.filter((g) => g.role !== "viewer").map((g) => <button key={g.id} className={c.groupId === g.id ? "on" : ""} onClick={() => (c.groupId === g.id ? setMenu(null) : g.people > 1 ? setTo(g) : void move(g.id))}><Icon name="folder" size={14} /><span>{g.name}</span>{c.groupId === g.id && <Icon name="check" size={14} />}</button>)}
              {!groups.length && <div className="side-none">No groups yet</div>}
              {c.groupId && <button className="mute" onClick={() => move(null)}><Icon name="x" size={14} /><span>Remove from group</span></button>}
            </>
          )}
        </div>,
        document.body,
      )}
    </span>
  );
}
