import { useEffect, useState } from "react";
import { api } from "./api";
import { Icon } from "./icons";
import { live } from "./live/current";
import { persistBoard, useStore } from "./store";
import type { AppUpdate } from "./types";

/** Desktop app: a newer release is out. Either it is downloaded and a restart installs it, or there is a download page. */
export function UpdateNotice() {
  const [update, setUpdate] = useState<AppUpdate | null>(null);
  const [later, setLater] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!api.update) return;
    const off = api.update.onFound(setUpdate);
    api.update.get().then((u) => u && setUpdate(u), () => {}); // found before this window was listening
    return off;
  }, []);
  if (!update || later === update.version) return null;
  const go = async () => {
    if (!update.ready) { setLater(update.version); return void api.update!.install(); }
    setBusy(true);
    try { // the last edit first: the app is about to close
      await persistBoard(useStore.getState().board);
      await live?.drain(1200);
    } catch (e) { console.warn("update:", (e as Error).message); }
    await api.update!.install();
    setTimeout(() => setBusy(false), 10_000); // still here: it didn't install, let them try again
  };
  return (
    <div className="update-note glass" role="alertdialog" aria-labelledby="update-title">
      <b id="update-title">New version available</b>
      <p>{update.ready ? `Better Notes ${update.version} is ready to install. It also installs when you close the app.` : `Better Notes ${update.version} is out. Download it to update.`}</p>
      <div className="un-btns">
        <button className="quiet" disabled={busy} onClick={() => setLater(update.version)}>Later</button>
        <button className="primary" disabled={busy} onClick={go}>{busy ? "Restarting…" : update.ready ? "Restart and update" : "Download"}</button>
      </div>
      <button className="quiet un-x" aria-label="Close" title="Later" disabled={busy} onClick={() => setLater(update.version)}><Icon name="x" size={13} /></button>
    </div>
  );
}
