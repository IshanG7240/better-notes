import { useEffect, useState } from "react";
import { api } from "../api";
import { useCollab, bump } from "./state";

const clean = (s: string) => s.toLowerCase().replace(/^@/, "").replace(/[^a-z0-9_]/g, "").slice(0, 20);

/** Choose or change the username others invite you by. */
export function UsernameForm({ label, onDone }: { label: string; onDone?: () => void }) {
  const me = api.cloud?.me();
  const [name, setName] = useState(me?.username ?? "");
  const [display, setDisplay] = useState(me?.name ?? "");
  const [free, setFree] = useState<null | boolean | "wait">(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const same = name === me?.username;
  useEffect(() => {
    if (name.length < 3 || same) { setFree(null); return; }
    setFree("wait");
    let on = true;
    const t = setTimeout(() => api.cloud!.usernameFree(name).then((f) => { if (on) setFree(f); }, () => { if (on) setFree(null); }), 450);
    return () => { on = false; clearTimeout(t); };
  }, [name, same]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg("");
    try {
      const why = await api.cloud!.setUsername(name, display);
      if (why) setMsg(why); else { bump(); setMsg("Saved."); onDone?.(); }
    } catch (err) { setMsg((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="un-form" onSubmit={save}>
      <label>Username
        <span className="un-at"><i>@</i><input autoFocus={!me?.username} value={name} spellCheck={false} autoCapitalize="off" autoComplete="off" placeholder="3–20 letters, digits or _" onChange={(e) => setName(clean(e.target.value))} /></span>
      </label>
      <label>Your name (what others see)
        <input value={display} maxLength={40} placeholder="Optional" onChange={(e) => setDisplay(e.target.value)} />
      </label>
      <div className="un-foot">
        <span className={`un-msg${free === false ? " bad" : ""}`}>{msg || (free === true ? `@${name} is free` : free === false ? `@${name} is taken` : free === "wait" ? "Checking…" : name && name.length < 3 ? "At least 3 characters" : "")}</span>
        <button className="primary" disabled={busy || name.length < 3 || free === false || (same && display === (me?.name ?? ""))}>{label}</button>
      </div>
    </form>
  );
}

/** Asked once after signing in, and when sharing without a username. */
export function UsernamePrompt() {
  const ask = useCollab((s) => s.askName);
  if (!ask) return null;
  const close = () => { try { api.prefs.set("usernameAsked", true); } catch { /* ignore */ } useCollab.setState({ askName: null }); };
  return (
    <div className="overlay" onMouseDown={close}>
      <div className="modal glass" onMouseDown={(e) => e.stopPropagation()}>
        <h3>{ask.first ? "Choose a username" : "First, choose a username"}</h3>
        <p className="cb-sub">Others invite you to their boards with it. You can change it later in Settings → Account.</p>
        <UsernameForm label="Use this username" onDone={() => { close(); ask.then?.(); }} />
        <button className="quiet" onClick={close}>Later</button>
      </div>
    </div>
  );
}
