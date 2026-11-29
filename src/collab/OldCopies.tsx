import { onlineCopyOf, putAway, useStore } from "../store";

/** Settings → Account (desktop): copies left here that differ from the board they became; everything else about them is out of sight */
export function OldCopies() {
  const boards = useStore((s) => s.boards);
  const old = boards.filter((b) => !b.cloud && onlineCopyOf(b.id, boards) && !putAway(b, boards));
  if (!old.length) return null;
  return (
    <div className="set-row">
      <span className="nm">Old copies on this computer</span>
      <ul className="acct-shares">{old.map((b) => <li key={b.id}><span>{b.name || "Untitled"}</span><button onClick={() => { useStore.getState().setModal(null); void useStore.getState().openBoard(b.id); }}>Open</button></li>)}</ul>
    </div>
  );
}
