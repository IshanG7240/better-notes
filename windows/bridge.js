// Stands in for Electron's preload machinery in the Edge window: electron/preload.cjs runs unchanged inside this, with
// `require("electron")` giving it an ipcRenderer that talks to windows/host.mjs over this computer's loopback address.
(() => {
  const base = document.currentScript.src.replace(/__bridge\.js.*$/, "");
  const on = new Map(); // channel → listeners
  const emit = (ch, args) => (on.get(ch) ?? []).slice().forEach((cb) => cb({}, ...args));
  let leaving = false;
  let unsaved = 0; // saves too big to be sure of finishing once the page goes away
  const SMALL = 60_000;
  const post = (body) => {
    const text = JSON.stringify(body);
    // keepalive lets a request outlive the page, but only for small bodies
    return fetch(base + "__ipc", { method: "POST", headers: { "content-type": "application/json" }, body: text, keepalive: leaving && new Blob([text]).size < SMALL });
  };
  let queue = Promise.resolve(); // one-way messages (terminal keystrokes among them) arrive in order
  const ipcRenderer = {
    async invoke(ch, ...args) {
      const big = ch === "boards:save" && new Blob([JSON.stringify(args)]).size >= SMALL - 200;
      if (big) unsaved++;
      try {
        const r = await (await post({ kind: "invoke", ch, args })).json();
        if (r.error) throw new Error(r.error);
        return r.result;
      } finally { if (big) unsaved--; }
    },
    send(ch, ...args) {
      const go = () => post({ kind: "send", ch, args }).catch(() => {});
      if (leaving) go(); else queue = queue.then(go);
    },
    sendSync(ch, ...args) {
      const x = new XMLHttpRequest();
      x.open("POST", base + "__ipc", false); // synchronous like Electron's, for what the app reads as it starts
      x.setRequestHeader("content-type", "application/json");
      x.send(JSON.stringify({ kind: "sync", ch, args }));
      return JSON.parse(x.responseText).result;
    },
    on(ch, cb) { if (!on.has(ch)) on.set(ch, []); on.get(ch).push(cb); },
    removeListener(ch, cb) { const l = on.get(ch); const i = l?.indexOf(cb) ?? -1; if (i >= 0) l.splice(i, 1); },
  };
  const contextBridge = { exposeInMainWorld: (name, value) => { window[name] = value; } };

  const events = new EventSource(base + "__events");
  events.onmessage = (e) => { const m = JSON.parse(e.data); emit(m.ch, m.args); };

  // Closing the window: ask the app to write the open board now (Electron's "app:flush").
  addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") emit("app:flush", []); });
  addEventListener("beforeunload", (e) => {
    leaving = true;
    emit("app:flush", []);
    if (unsaved) e.preventDefault(); // "Leave site?": a moment more and it is saved
    setTimeout(() => { leaving = false; }, 1000); // still here: the close was cancelled
  });

  // Tell the host the window really is going (a connection can also drop because the browser put the page to sleep).
  addEventListener("pagehide", () => { leaving = true; post({ kind: "send", ch: "window:bye", args: [] }).catch(() => {}); });

  // Web and mail links open in your own browser, not in a bare app window.
  const outside = (url) => /^(https?:|mailto:)/i.test(url) && !url.startsWith(location.origin + "/");
  const openOutside = (url) => post({ kind: "send", ch: "shell:open", args: [url] }).catch(() => {});
  addEventListener("click", (e) => {
    const a = e.target.closest?.("a[href]");
    if (!a || e.defaultPrevented || !outside(a.href)) return;
    e.preventDefault();
    openOutside(a.href);
  });
  const open = window.open.bind(window);
  window.open = (url, ...rest) => (url && outside(String(url)) ? (openOutside(String(url)), null) : open(url, ...rest));

  // (in a function of its own: preload.cjs declares the same names)
  ((require) => {
    /*__PRELOAD__*/
  })((name) => { if (name === "electron") return { contextBridge, ipcRenderer }; throw new Error("no module " + name); });
})();
