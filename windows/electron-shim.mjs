// The parts of the "electron" module that electron/main.mjs uses, on plain Node. windows/host.mjs loads main.mjs with
// `import "electron"` resolving to this file, so the desktop app's own code does the work: boards, settings, the
// assistant, Claude Code. The window is Microsoft Edge in app mode, and the page talks to us over windows/bridge.js.
import path from "node:path";
import os from "node:os";
import { EventEmitter } from "node:events";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");

/** host.mjs fills these in before main.mjs is imported */
export const host = { openWindow() {}, focusWindow() {}, broadcast() {}, ready: null, quit() {} };

// ---------- app ----------
const paths = {};
const events = new EventEmitter();
function documentsDir() {
  try {
    // (follows OneDrive and moved folders)
    const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Environment]::GetFolderPath('MyDocuments')"], { encoding: "utf8", windowsHide: true }).trim();
    if (out) return out;
  } catch { /* fall back */ }
  return path.join(os.homedir(), "Documents");
}
export const app = {
  isPackaged: false,
  name: "better-notes",
  setName(n) { this.name = n; },
  setPath(k, v) { paths[k] = v; },
  getPath(k) {
    if (paths[k]) return paths[k];
    if (k === "userData") return path.join(appData, this.name);
    if (k === "documents") return documentsDir();
    return os.homedir();
  },
  on(ev, cb) { events.on(ev, cb); return this; },
  emit(ev, ...a) { events.emit(ev, ...a); },
  whenReady: () => host.ready,
  quit: () => host.quit(),
};

// ---------- ipc ----------
export const handlers = new Map();
export const listeners = new EventEmitter();
export const ipcMain = {
  handle(ch, fn) { handlers.set(ch, fn); },
  on(ch, fn) { listeners.on(ch, fn); },
  once(ch, fn) { listeners.once(ch, fn); },
};

// ---------- window ----------
export const webContents = {
  send: (ch, ...args) => host.broadcast(ch, args),
  isDestroyed: () => false,
  on() {}, once() {}, setWindowOpenHandler() {}, getURL: () => "",
  getZoomLevel: () => 0, setZoomLevel() {}, // Edge zooms by itself (Ctrl +/-/0) and remembers it
};
let theWindow = null;
export class BrowserWindow {
  static fromWebContents() { return theWindow; }
  constructor() { theWindow = this; this.webContents = webContents; }
  loadFile() { host.openWindow(); }
  loadURL() { host.openWindow(); }
  on() {} close() {} restore() {}
  isDestroyed() { return false; }
  isMinimized() { return false; }
  focus() { host.focusWindow(); }
}

// ---------- Windows dialogs, links, secrets ----------
/** Runs Windows PowerShell; values travel in the environment or on stdin, never in the command line. */
function powershell(args, env = {}, input) {
  return new Promise((resolve, reject) => {
    const p = spawn("powershell.exe", ["-NoProfile", "-NoLogo", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...args], { env: { ...process.env, ...env }, windowsHide: true });
    let out = "", err = "";
    p.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    p.stderr.setEncoding("utf8").on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(err.trim().slice(-400) || `powershell exited with ${code}`))));
    p.stdin.on("error", () => {});
    p.stdin.end(input ?? "");
  });
}
const pick = (kind, o = {}) => powershell(["-STA", "-File", path.join(here, "dialog.ps1")], {
  BN_DIALOG: kind, BN_TITLE: o.title ?? "", BN_PATH: o.defaultPath ?? "",
  BN_FILTER: (o.filters ?? []).map((f) => `${f.name}|${f.extensions.map((x) => "*." + x).join(";")}`).join("|"),
}).then((p) => p || null);
export const dialog = {
  async showSaveDialog(_win, o) { const p = await pick("save", o); return { canceled: !p, filePath: p ?? undefined }; },
  async showOpenDialog(_win, o) {
    const p = await pick((o?.properties ?? []).includes("openDirectory") ? "folder" : "open", o);
    return { canceled: !p, filePaths: p ? [p] : [] };
  },
};
export const shell = {
  openExternal(url) {
    if (!/^(https?:|mailto:)/i.test(String(url))) return Promise.resolve();
    // (no command shell in between, so nothing in the address can be read as a command)
    spawn("rundll32.exe", ["url.dll,FileProtocolHandler", String(url)], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
    return Promise.resolve();
  },
  showItemInFolder(p) {
    spawn("explorer.exe", [`/select,"${p}"`], { detached: true, stdio: "ignore", windowsVerbatimArguments: true }).on("error", () => {}).unref();
  },
};

// Windows' own per-user encryption (DPAPI), which Electron's safeStorage also relies on there.
const DPAPI = (op) => `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${op}($b,$null,'CurrentUser'))`;
const known = new Map(); // ciphertext → text, so each secret is unlocked once
export const safeStorage = {
  isAsyncEncryptionAvailable: async () => true,
  isEncryptionAvailable: () => false,
  decryptString() { throw new Error("not available"); },
  async encryptStringAsync(text) {
    const enc = await powershell(["-Command", DPAPI("Protect")], {}, Buffer.from(text, "utf8").toString("base64"));
    known.set(enc, text);
    return Buffer.from(enc, "base64");
  },
  async decryptStringAsync(buf) {
    const enc = Buffer.from(buf).toString("base64");
    if (!known.has(enc)) known.set(enc, Buffer.from(await powershell(["-Command", DPAPI("Unprotect")], {}, enc), "base64").toString("utf8"));
    return { result: known.get(enc), shouldReEncrypt: false };
  },
};
