// Better Notes on Windows PCs that block unsigned apps (Smart App Control stops Better-Notes-Setup.exe and
// electron.exe). The desktop app's own main process (electron/main.mjs) runs on Node, and its page runs in Microsoft
// Edge as an app window. Same boards and settings folder, same features, Claude Code panel included.
//
//   node windows/host.mjs            start, or bring the running window to the front
//   node windows/host.mjs --quit     stop it
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import * as nodeModule from "node:module";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const dist = path.join(root, "dist");
const state = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), process.env.BN_DATA ? "better-notes-windows-test" : "better-notes-windows");
const runningFile = path.join(state, "running.json");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".json": "application/json" };

const die = (msg) => {
  console.error(msg);
  try { fs.mkdirSync(state, { recursive: true }); fs.appendFileSync(path.join(state, "error.log"), `${new Date().toISOString()} ${msg}\n`); } catch { /* ignore */ }
  // started from a shortcut there is no console to read: say it in a window
  if (!process.stderr.isTTY && !process.env.BN_NO_WINDOW) {
    try { execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Add-Type -AssemblyName System.Windows.Forms; [void][Windows.Forms.MessageBox]::Show($env:BN_MSG,'Better Notes')"], { env: { ...process.env, BN_MSG: msg }, windowsHide: true }); } catch { /* ignore */ }
  }
  process.exit(1);
};

/** An already running copy takes the request (two would overwrite each other's saves). */
async function handOver(cmd) {
  try {
    const { port, token } = JSON.parse(fs.readFileSync(runningFile, "utf8"));
    const r = await fetch(`http://127.0.0.1:${port}/${token}/__${cmd}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch { return false; }
}

if (process.argv.includes("--quit")) { await handOver("quit"); process.exit(0); }
if (await handOver("focus")) process.exit(0);
if (process.platform !== "win32") die("windows/host.mjs is for Windows; use the desktop app elsewhere.");
if (typeof nodeModule.registerHooks !== "function") die("Better Notes needs Node.js 22.15 or newer: https://nodejs.org");
if (!fs.existsSync(path.join(dist, "index.html"))) die("The app isn't built yet. Run: npm run build");

const shimUrl = new URL("./electron-shim.mjs", import.meta.url).href;
nodeModule.registerHooks({ resolve: (spec, ctx, next) => (spec === "electron" ? { url: shimUrl, shortCircuit: true } : next(spec, ctx)) });
const shim = await import(shimUrl);

const token = randomBytes(24).toString("base64url");
const clients = new Set();
let origin = "";
let idle = null;
let quitting = false;
let saidBye = false; // the page announced it was closing (or reloading)

function quit() {
  if (quitting) return;
  quitting = true;
  try { shim.app.emit("before-quit"); } catch (e) { console.error(e); } // writes what is pending, ends terminals
  try { fs.rmSync(runningFile, { force: true }); } catch { /* ignore */ }
  setTimeout(() => process.exit(0), 300);
}
// the window is gone (no page connected for a while): so are we
const waitForPage = (ms) => { clearTimeout(idle); if (!process.env.BN_STAY) idle = setTimeout(() => { if (!clients.size) quit(); }, ms); };

function findBrowser() {
  const places = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  for (const [dir, exe] of [["Microsoft/Edge/Application", "msedge.exe"], ["Google/Chrome/Application", "chrome.exe"], ["BraveSoftware/Brave-Browser/Application", "brave.exe"]]) {
    for (const p of places) { const f = path.join(p, dir, exe); if (fs.existsSync(f)) return f; }
  }
  return null;
}
shim.host.openWindow = () => {
  const url = `${origin}/${token}/index.html`;
  if (process.env.BN_NO_WINDOW) { console.log(url); return; } // tests
  const browser = findBrowser();
  if (!browser) return die("Microsoft Edge, Chrome or Brave is needed to show the window.");
  spawn(browser, [`--app=${url}`, `--user-data-dir=${path.join(state, "window")}`, "--no-first-run", "--no-default-browser-check", "--window-size=1400,900"], { detached: true, stdio: "ignore" }).on("error", (e) => die(e.message)).unref();
};
shim.host.focusWindow = () => {
  spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[void](New-Object -ComObject WScript.Shell).AppActivate('Better Notes')"], { windowsHide: true, stdio: "ignore" }).on("error", () => {});
};
shim.host.broadcast = (ch, args) => { const data = `data: ${JSON.stringify({ ch, args })}\n\n`; for (const c of clients) c.write(data); };
shim.host.quit = quit;

// the page gets the web version's Content-Security-Policy, as the build wrote it
function pagePolicy() {
  try { return fs.readFileSync(path.join(dist, "_headers"), "utf8").match(/Content-Security-Policy: (.+)/)?.[1].trim() ?? null; } catch { return null; }
}
const csp = pagePolicy();

async function ipc({ kind, ch, args = [] }) {
  const event = { sender: shim.webContents, returnValue: undefined };
  if (kind === "invoke") {
    const fn = shim.handlers.get(ch);
    if (!fn) return { error: `nothing handles ${ch}` };
    try { return { result: (await fn(event, ...args)) ?? null }; } catch (e) { return { error: e?.message || String(e) }; }
  }
  if (ch === "window:bye") { saidBye = true; if (!clients.size) waitForPage(5000); return {}; }
  if (ch === "shell:open") { await shim.shell.openExternal(args[0]); return {}; }
  try { shim.listeners.emit(ch, event, ...args); } catch (e) { console.error(ch, e); }
  return { result: event.returnValue ?? null };
}

function onRequest(req, res) {
  const send = (code, type, body, extra = {}) => { res.writeHead(code, { "content-type": type, "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", ...extra }); res.end(body); };
  // only this computer, by its own address, and only with the secret path
  const u = new URL(req.url, "http://127.0.0.1");
  const prefix = `/${token}/`;
  if (req.headers.host !== new URL(origin).host || !u.pathname.startsWith(prefix)) return send(404, "text/plain", "not found");
  const rest = u.pathname.slice(prefix.length);

  if (req.method === "POST") {
    if (req.headers["content-type"] !== "application/json" || (req.headers.origin && req.headers.origin !== origin)) return send(403, "text/plain", "no");
    const chunks = [];
    let size = 0;
    req.on("data", (d) => { size += d.length; if (size > 64e6) req.destroy(); else chunks.push(d); });
    req.on("end", async () => {
      if (rest === "__quit") { send(200, "application/json", "{}"); return quit(); }
      if (rest === "__focus") {
        if (clients.size) shim.host.focusWindow(); else { shim.host.openWindow(); waitForPage(60_000); }
        return send(200, "application/json", "{}");
      }
      if (rest !== "__ipc") return send(404, "text/plain", "not found");
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return send(400, "text/plain", "bad request"); }
      send(200, "application/json", JSON.stringify(await ipc(body)));
    });
    return;
  }
  if (req.method !== "GET") return send(405, "text/plain", "no");

  if (rest === "__events") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    res.write("retry: 1000\n\n");
    clients.add(res);
    saidBye = false;
    clearTimeout(idle);
    // closed: leave soon. Only dropped (a sleeping page): stay, so that it can come back.
    req.on("close", () => { clients.delete(res); if (!clients.size) waitForPage(saidBye ? 5000 : 12 * 3600_000); });
    return;
  }
  if (rest === "__bridge.js") {
    const bridge = fs.readFileSync(path.join(here, "bridge.js"), "utf8");
    const preload = fs.readFileSync(path.join(root, "electron", "preload.cjs"), "utf8");
    return send(200, TYPES[".js"], bridge.replace("/*__PRELOAD__*/", () => preload));
  }
  let file;
  try { file = path.normalize(path.join(dist, decodeURIComponent(rest || "index.html"))); } catch { return send(400, "text/plain", "bad request"); }
  if (!file.startsWith(dist + path.sep)) return send(403, "text/plain", "no");
  fs.readFile(file, (err, data) => {
    if (err) return send(404, "text/plain", "not found");
    const type = TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
    if (path.basename(file) === "index.html") {
      const html = data.toString("utf8").replace("<head>", '<head>\n    <script src="__bridge.js"></script>');
      return send(200, type, html, csp ? { "content-security-policy": csp } : {});
    }
    send(200, type, data);
  });
}

// The same port every time where possible: what the page keeps (offline copies of online boards) belongs to it.
const server = http.createServer(onRequest);
const home = 45000 + (createHash("sha1").update(os.userInfo().username + (process.env.BN_DATA || "")).digest().readUInt16BE(0) % 4000);
for (let port = home, tries = 0; ; port++, tries++) {
  const ok = await new Promise((resolve) => {
    server.once("error", () => resolve(false));
    server.listen(tries < 25 ? port : 0, "127.0.0.1", () => resolve(true));
  });
  if (ok) break;
  if (tries >= 25) die("Couldn't open a local port.");
}
origin = `http://127.0.0.1:${server.address().port}`;
fs.mkdirSync(state, { recursive: true });
fs.writeFileSync(runningFile, JSON.stringify({ port: server.address().port, token, pid: process.pid }), { mode: 0o600 });
shim.host.ready = Promise.resolve();
process.on("SIGINT", quit);
process.on("SIGTERM", quit);
process.on("uncaughtException", (e) => console.error(e));
waitForPage(90_000);
try { await import("../electron/main.mjs"); } catch (e) { die(`Better Notes couldn't start: ${e?.message || e}`); }
