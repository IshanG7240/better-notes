import { api } from "../api";
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import type { Board } from "../types";
import { download } from "./backend";

/** Settings → Account (web version): who is signed in, moving boards in and out, shared links, deleting the account. */
export function AccountTab() {
  const acct = api.account;
  const boards = useStore((s) => s.boards);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [shares, setShares] = useState<{ boardId: string; url: string }[] | null>(null);
  const [confirm, setConfirm] = useState("");
  const file = useRef<HTMLInputElement>(null);

  const loadShares = () => acct?.shares().then(setShares, (e) => setMsg(e.message));
  useEffect(() => { loadShares(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (label: string, fn: () => Promise<string | void>) => {
    setBusy(label);
    setMsg("");
    try { setMsg((await fn()) || ""); } catch (e) { setMsg((e as Error).message || String(e)); } finally { setBusy(""); }
  };

  const importFiles = (files: FileList | null) => run("import", async () => {
    if (!files?.length) return;
    const have = new Set(useStore.getState().boards.map((b) => b.id));
    let n = 0;
    const skipped: string[] = [];
    for (const f of Array.from(files)) {
      let parsed: unknown;
      try { parsed = JSON.parse(await f.text()); } catch { skipped.push(f.name); continue; }
      // a board file from the desktop app's boards folder, or a "Download all boards" file
      const list = (parsed && typeof parsed === "object" && Array.isArray((parsed as { boards?: unknown }).boards)) ? (parsed as { boards: unknown[] }).boards : [parsed];
      for (const raw of list) {
        const b = raw as Partial<Board>;
        if (!b || typeof b !== "object" || !Array.isArray(b.nodes) || !Array.isArray(b.edges)) { skipped.push(f.name); continue; }
        let id = typeof b.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(b.id) ? b.id : "";
        if (!id || have.has(id)) id = crypto.randomUUID().slice(0, 8);
        have.add(id);
        await api.boards.save({ ...b, id, name: String(b.name || f.name.replace(/\.json$/i, "")), updatedAt: Date.now() } as Board);
        n++;
      }
    }
    useStore.setState({ boards: await api.boards.list() });
    return `Imported ${n} board${n === 1 ? "" : "s"}.` + (skipped.length ? ` Skipped (not a board file): ${[...new Set(skipped)].join(", ")}.` : "");
  });

  const exportAll = () => run("export", async () => {
    const all = [];
    for (const m of useStore.getState().boards) {
      const b = await api.boards.load(m.id);
      if (b) all.push({ ...b, group: m.group });
    }
    download(`better-notes-${new Date().toLocaleDateString("en-CA")}.json`, JSON.stringify({ app: "better-notes", exportedAt: new Date().toISOString(), boards: all }, null, 1), "application/json");
    return `Downloaded ${all.length} board${all.length === 1 ? "" : "s"}.`;
  });

  const name = (id: string) => boards.find((b) => b.id === id)?.name || "(deleted board)";

  return (
    <>
      <h4>{acct ? "Account" : "Your boards"}</h4>
      {acct ? (
        <div className="set-row">
          <div className="top"><span className="nm">Signed in as {acct.email}</span></div>
          <div className="acct-btns"><button disabled={!!busy} onClick={() => run("out", acct.signOut)}>Sign out</button></div>
        </div>
      ) : (
        <p className="set-sub">Boards are kept in this browser only. Download them now and then so you have a copy.</p>
      )}
      <div className="set-row">
        <span className="nm">Move boards in and out</span>
        <div className="acct-btns">
          <button disabled={!!busy} onClick={() => file.current?.click()}>{busy === "import" ? "Importing…" : "Import boards…"}</button>
          <button disabled={!!busy} onClick={exportAll}>{busy === "export" ? "Preparing…" : "Download all boards"}</button>
        </div>
        <input ref={file} type="file" accept=".json,application/json" multiple hidden onChange={(e) => { importFiles(e.target.files); e.target.value = ""; }} />
        <p className="hint">From the desktop app: pick the files in its <code>boards</code> folder (Windows <code>%APPDATA%\better-notes\boards</code>, Linux <code>~/.config/better-notes/boards</code>, macOS <code>~/Library/Application Support/better-notes/boards</code>). A downloaded file imports here too.</p>
      </div>
      {acct && (
        <div className="set-row">
          <span className="nm">Shared links</span>
          {shares === null ? <p className="hint">Loading…</p> : shares.length === 0 ? <p className="hint">None. The Share button makes a read-only link to a board.</p> : (
            <ul className="acct-shares">
              {shares.map((s) => (
                <li key={s.boardId}>
                  <a href={s.url} target="_blank" rel="noreferrer">{name(s.boardId)}</a>
                  <button disabled={!!busy} onClick={() => run("unshare", async () => { await acct.unshare(s.boardId); await loadShares(); return "Link removed: it no longer opens."; })}>Stop sharing</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {acct && (
        <div className="set-row">
          <span className="nm">Delete account</span>
          <p className="hint">Deletes your account and every board, chat and shared link in it, for good. Download your boards first if you want to keep them. Type DELETE to confirm.</p>
          <div className="acct-btns">
            <input value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="DELETE" style={{ width: 120 }} />
            <button className="danger" disabled={confirm !== "DELETE" || !!busy} onClick={() => run("delete", acct.deleteAccount)}>Delete my account</button>
          </div>
        </div>
      )}
      {msg && <p className="acct-msg">{msg}</p>}
    </>
  );
}
