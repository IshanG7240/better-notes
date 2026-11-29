import { useState } from "react";
import { api } from "../api";
import { Icon } from "../icons";
import { useDismiss } from "../useDismiss";

// (until a release has these file names, the release page)
const READY = false;
const at = (f: string) => `https://github.com/IshanG7240/better-notes/releases/latest${READY ? `/download/${f}` : ""}`;
const FILES: [os: string, label: string, file: string][] = [
  ["win", "Windows", "Better-Notes-Setup.exe"],
  ["mac", "Mac (Apple chip)", "Better-Notes-mac-arm64.dmg"],
  ["mac", "Mac (Intel)", "Better-Notes-mac-x64.dmg"],
  ["linux", "Linux (AppImage)", "Better-Notes-linux-x86_64.AppImage"],
  ["linux", "Linux (.deb)", "Better-Notes-linux-amd64.deb"],
];

/** The website: the desktop app for this computer first, the others below. */
export function GetApp({ className = "quiet" }: { className?: string }) {
  const [open, setOpen] = useState(false);
  useDismiss(open, (t) => !!(t instanceof Element ? t : t.parentElement)?.closest(".get-app"), () => setOpen(false));
  const ua = navigator.userAgent;
  if ((api && !api.web) || /Android|iPhone|iPad/.test(ua)) return null;
  const os = /Windows/.test(ua) ? "win" : /Mac/.test(ua) ? "mac" : "linux";
  const files = [...FILES].sort((a, b) => Number(b[0] === os) - Number(a[0] === os));
  return (
    <div className="get-app">
      {open && <div className="get-list">{files.map(([o, l, f]) => <a key={f} className={o === os ? "on" : ""} href={at(f)} onClick={() => setOpen(false)}>{l}</a>)}</div>}
      <button type="button" className={className} onClick={() => setOpen(!open)}><Icon name="laptop" size={15} /> Get the desktop app</button>
    </div>
  );
}
