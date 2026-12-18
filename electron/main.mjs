import { app, BrowserWindow, dialog, ipcMain, net, safeStorage, shell } from "electron";
import path from "node:path";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import os from "node:os";
import http from "node:http";
import { randomBytes } from "node:crypto";
import { runAgent } from "./agent.mjs";
import { runImport, runArrange, runCondense } from "./structure.mjs";
import { costOf } from "./pricing.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// the terminal's native module is loaded apart, so a system that blocks it still gets everything else
const pty = await import("@lydell/node-pty").then((m) => m.default ?? m, (e) => { console.warn("terminal unavailable:", e.message); return null; });
app.setName("better-notes");
if (process.env.BN_DATA) app.setPath("userData", process.env.BN_DATA); // dev/testing aid

const dataDir = () => app.getPath("userData");
const boardsDir = () => path.join(dataDir(), "boards");
/** Small JSON file with a debounced, atomic write and a synchronous flush for quit. */
function jsonFile(file, fallback) {
  let data = null;
  let timer = null;
  const load = () => {
    if (data === null) {
      try { data = JSON.parse(fsSync.readFileSync(file, "utf8")); } catch { data = fallback(); }
    }
    return data;
  };
  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (data === null) return;
    try {
      fsSync.mkdirSync(path.dirname(file), { recursive: true });
      fsSync.writeFileSync(file + ".tmp", JSON.stringify(data));
      fsSync.renameSync(file + ".tmp", file);
    } catch (err) { console.error("write failed", file, err.message); }
  };
  const touch = () => { if (!timer) timer = setTimeout(flush, 250); };
  return { load, flush, touch };
}
const flushers = new Set();
const prefsStore = () => (prefsStore.v ??= (() => { const j = jsonFile(path.join(dataDir(), "prefs.json"), () => ({})); flushers.add(j.flush); return j; })());
ipcMain.on("prefs:all", (e) => { e.returnValue = prefsStore().load(); });
ipcMain.on("prefs:set", (_e, k, v) => { prefsStore().load()[k] = v; prefsStore().touch(); });
const chatStores = new Map();
const chatStore = (id) => {
  const key = String(id).replace(/[^a-zA-Z0-9_-]/g, "");
  if (!chatStores.has(key)) {
    const j = jsonFile(path.join(dataDir(), "chats", key + ".json"), () => ({}));
    flushers.add(j.flush);
    chatStores.set(key, j);
  }
  return chatStores.get(key);
};
ipcMain.on("chats:load", (e, id) => { e.returnValue = fsSync.existsSync(path.join(dataDir(), "chats", String(id).replace(/[^a-zA-Z0-9_-]/g, "") + ".json")) || chatStores.has(String(id).replace(/[^a-zA-Z0-9_-]/g, "")) ? chatStore(id).load() : null; });
ipcMain.on("chats:save", (_e, id, part, value) => { const j = chatStore(id); j.load()[part] = value; j.touch(); });
app.on("before-quit", () => flushers.forEach((f) => f()));

const settingsFile = () => path.join(dataDir(), "settings.json");

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function readSettings() {
  const s = await readJson(settingsFile(), {});
  let apiKey = process.env.ANTHROPIC_API_KEY || "";
  if (s.keyEnc) {
    const enc = Buffer.from(s.keyEnc, "base64");
    try {
      const r = await safeStorage.decryptStringAsync(enc);
      apiKey = r.result;
      if (r.shouldReEncrypt) await storeKey(apiKey); // the OS key was rotated: save it under the new one
    } catch {
      // keys saved by older versions: fall back to the old (deprecated) call once, then re-save with the new one
      try { if (safeStorage.isEncryptionAvailable()) { apiKey = safeStorage.decryptString(enc); await storeKey(apiKey); } } catch {}
    }
  } else if (s.keyPlain) apiKey = s.keyPlain;
  return { apiKey, model: s.model || "claude-sonnet-5-5", effort: s.effort || "medium", budget: s.budget ?? 400 };
}

/** save the API key encrypted with the OS keychain (plain text only where no keychain is available) */
async function storeKey(key) {
  const cur = await readJson(settingsFile(), {});
  delete cur.keyEnc;
  delete cur.keyPlain;
  if (await safeStorage.isAsyncEncryptionAvailable().catch(() => false)) cur.keyEnc = (await safeStorage.encryptStringAsync(key)).toString("base64");
  else cur.keyPlain = key;
  await fs.mkdir(dataDir(), { recursive: true });
  await fs.writeFile(settingsFile(), JSON.stringify(cur, null, 2), { mode: 0o600 });
}

ipcMain.handle("settings:get", async () => {
  const s = await readSettings();
  return { hasKey: !!s.apiKey, model: s.model, effort: s.effort, budget: s.budget };
});

ipcMain.handle("settings:set", async (_e, patch) => {
  const cur = await readJson(settingsFile(), {});
  if (patch.model) cur.model = patch.model;
  if (patch.effort) cur.effort = patch.effort;
  if (typeof patch.budget === "number" && patch.budget >= 0) cur.budget = patch.budget;
  await fs.mkdir(dataDir(), { recursive: true });
  await fs.writeFile(settingsFile(), JSON.stringify(cur, null, 2), { mode: 0o600 });
  if (typeof patch.apiKey === "string" && patch.apiKey.trim()) await storeKey(patch.apiKey.trim());
  return true;
});

// ---- sign-in for online boards: the session, encrypted with the OS keychain like the API key, and the way back from the browser ----
const sessionFile = () => path.join(dataDir(), "session.json");
let sessionQueue = Promise.resolve(); // one change at a time: the sign-in library may write several keys at once
const withSession = (fn) => (sessionQueue = sessionQueue.then(async () => {
  const cur = await readJson(sessionFile(), {});
  fn && (await fn(cur));
  await fs.mkdir(dataDir(), { recursive: true });
  await fs.writeFile(sessionFile() + ".tmp", JSON.stringify(cur), { mode: 0o600 });
  await fs.rename(sessionFile() + ".tmp", sessionFile());
}).catch((err) => console.error("session file", err.message)));
ipcMain.handle("auth:get", async (_e, k) => {
  await sessionQueue;
  const v = (await readJson(sessionFile(), {}))[String(k)];
  if (!v) return null;
  if (v.plain !== undefined) return v.plain;
  try { return (await safeStorage.decryptStringAsync(Buffer.from(v.enc, "base64"))).result; } catch { return null; }
});
ipcMain.handle("auth:set", (_e, k, v) => withSession(async (cur) => {
  const can = await safeStorage.isAsyncEncryptionAvailable().catch(() => false);
  cur[String(k)] = can ? { enc: (await safeStorage.encryptStringAsync(String(v))).toString("base64") } : { plain: String(v) };
}));
ipcMain.handle("auth:remove", (_e, k) => withSession((cur) => { delete cur[String(k)]; }));
// The browser comes back to a one-time address on this computer (a custom link type isn't reliable for AppImage,
// portable or run-from-folder copies). It carries a code that only this app can use: the other half never leaves it.
let loopback = null;
ipcMain.handle("auth:listen", (e) => new Promise((resolve, reject) => {
  loopback?.close();
  const secret = randomBytes(16).toString("hex");
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname !== "/" + secret) { res.writeHead(404).end(); return; }
    const code = u.searchParams.get("code"), error = u.searchParams.get("error_description") || u.searchParams.get("error");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" });
    res.end(`<!doctype html><title>Better Notes</title><body style="font:17px system-ui;display:grid;place-items:center;height:90vh;margin:0"><p>${error ? "Sign-in didn't work. Go back to Better Notes to try again." : "You're signed in. You can close this tab and go back to Better Notes."}</p>`);
    if (!code && !error) return;
    if (!e.sender.isDestroyed()) e.sender.send("auth:code", code ? { code } : { error });
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win?.isMinimized()) win.restore();
    win?.focus();
    setTimeout(() => srv.close(), 500);
  });
  srv.on("error", reject);
  srv.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${srv.address().port}/${secret}`));
  setTimeout(() => srv.close(), 20 * 60 * 1000).unref();
  loopback = srv;
}));
ipcMain.handle("auth:open", (_e, url) => { if (/^https?:\/\//i.test(String(url))) return shell.openExternal(String(url)); });

// ---- usage / cost tracking ----
const usageFile = () => path.join(dataDir(), "usage.json");
const emptyBucket = () => ({ input: 0, output: 0, cost: 0, calls: 0 });
const session = emptyBucket();

const add = (b, u) => {
  b.input += u.input;
  b.output += u.output;
  b.cost += u.cost;
  b.calls += 1;
};

async function recordUsage(model, raw, budget) {
  const last = costOf(model, raw);
  const data = await readJson(usageFile(), { total: emptyBucket(), days: {} });
  const day = new Date().toLocaleDateString("en-CA");
  data.days[day] ??= emptyBucket();
  add(data.total, last);
  add(data.days[day], last);
  add(session, last);
  await fs.mkdir(dataDir(), { recursive: true });
  await fs.writeFile(usageFile(), JSON.stringify(data));
  return { last, session: { ...session }, today: data.days[day], total: data.total, budget };
}

async function usageSummary() {
  const data = await readJson(usageFile(), { total: emptyBucket(), days: {} });
  const day = new Date().toLocaleDateString("en-CA");
  const s = await readSettings();
  return { last: null, session: { ...session }, today: data.days[day] ?? emptyBucket(), total: data.total, budget: s.budget };
}
ipcMain.handle("usage:get", usageSummary);

const safeId = (id) => String(id).replace(/[^a-zA-Z0-9_-]/g, "");

/** Small index of board metadata so listing hundreds of boards does not parse every file. */
const indexFile = () => path.join(dataDir(), "index.json");
let boardIndex = null;
async function loadIndex() {
  await fs.mkdir(boardsDir(), { recursive: true });
  const ids = (await fs.readdir(boardsDir())).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
  if (!boardIndex) boardIndex = await readJson(indexFile(), {});
  const stale = ids.length !== Object.keys(boardIndex).length || ids.some((id) => !boardIndex[id]);
  if (stale) {
    // rebuild from the board files (first run, or something changed outside the app)
    const next = {};
    for (const id of ids) {
      const b = await readJson(path.join(boardsDir(), id + ".json"), null);
      if (b) next[b.id ?? id] = { name: b.name, updatedAt: b.updatedAt };
    }
    boardIndex = next;
    await writeIndex();
  }
  return boardIndex;
}
async function writeIndex() {
  try { await atomicWrite(indexFile(), JSON.stringify(boardIndex)); } catch (err) { console.error("index write failed", err.message); }
}
async function atomicWrite(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  await fs.writeFile(tmp, text);
  await fs.rename(tmp, file);
}
/** Keep older versions of each board (at most one per 10 minutes, newest 48 kept: about a day of work). */
async function backupBoard(id) {
  const file = path.join(boardsDir(), id + ".json");
  const dir = path.join(boardsDir(), ".history", id);
  try {
    const old = await fs.readFile(file, "utf8");
    await fs.mkdir(dir, { recursive: true });
    const names = (await fs.readdir(dir)).filter((n) => n.endsWith(".json")).sort();
    const lastT = names.length ? Number(names[names.length - 1].slice(0, -5)) : 0;
    if (Date.now() - lastT < 10 * 60 * 1000) return;
    await fs.writeFile(path.join(dir, Date.now() + ".json"), old);
    for (const n of names.slice(0, Math.max(0, names.length + 1 - 48))) await fs.rm(path.join(dir, n), { force: true });
  } catch { /* no previous version yet */ }
}

/** Board groups: {boardId: groupName}. A board is in at most one group; the assistant may look across boards of the same group only. */
const groupsFile = () => path.join(dataDir(), "groups.json");
let boardGroups = null;
const loadGroups = async () => (boardGroups ??= await readJson(groupsFile(), {}));
ipcMain.handle("boards:setGroup", async (_e, id, name) => {
  const g = await loadGroups();
  const n = String(name ?? "").trim().slice(0, 40);
  if (n) g[safeId(id)] = n; else delete g[safeId(id)];
  await atomicWrite(groupsFile(), JSON.stringify(g));
  return true;
});
ipcMain.handle("boards:list", async () => {
  const idx = await loadIndex();
  const g = await loadGroups();
  return Object.entries(idx).map(([id, m]) => ({ id, name: m.name, updatedAt: m.updatedAt, group: g[id] || undefined })).sort((a, b) => b.updatedAt - a.updatedAt);
});
ipcMain.handle("boards:load", (_e, id) => readJson(path.join(boardsDir(), safeId(id) + ".json"), null));
ipcMain.handle("boards:save", async (_e, board) => {
  const id = safeId(board.id);
  await loadIndex();
  await backupBoard(id);
  await atomicWrite(path.join(boardsDir(), id + ".json"), JSON.stringify(board));
  boardIndex[id] = { name: board.name, updatedAt: board.updatedAt };
  await writeIndex();
  return true;
});
ipcMain.handle("boards:remove", async (_e, id) => {
  await fs.rm(path.join(dataDir(), "chats", safeId(id) + ".json"), { force: true });
  chatStores.delete(safeId(id));
  await fs.rm(path.join(boardsDir(), safeId(id) + ".json"), { force: true });
  await fs.rm(path.join(boardsDir(), ".history", safeId(id)), { recursive: true, force: true });
  await loadIndex();
  delete boardIndex[safeId(id)];
  await writeIndex();
  const g = await loadGroups();
  if (g[safeId(id)]) { delete g[safeId(id)]; await atomicWrite(groupsFile(), JSON.stringify(g)); }
  return true;
});

ipcMain.handle("share:save", async (e, name, html) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const base = String(name || "board").replace(/[^\w\- ]+/g, "_").trim() || "board";
  if (process.env.BN_SHARE_TO) { await fs.writeFile(process.env.BN_SHARE_TO, String(html)); return { ok: true, path: process.env.BN_SHARE_TO }; }
  const r = await dialog.showSaveDialog(win, { title: "Save a snapshot", defaultPath: path.join(app.getPath("documents"), base + ".html"), filters: [{ name: "Web page", extensions: ["html"] }] });
  if (r.canceled || !r.filePath) return { ok: true, canceled: true };
  try {
    await fs.writeFile(r.filePath, String(html));
    shell.showItemInFolder(r.filePath);
    return { ok: true, path: r.filePath };
  } catch (err) {
    return { ok: false, error: "Could not save: " + (err?.message || err) };
  }
});

const wrap = (fn) => async (_e, req) => {
  try {
    const cfg = await readSettings();
    const r = await fn(req, cfg);
    return { ok: true, data: r.data, usage: await recordUsage(cfg.model, r.usage, cfg.budget) };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
};
let agentAbort = null;
ipcMain.handle("ai:agent", async (e, req) => {
  agentAbort?.abort();
  const ctl = (agentAbort = new AbortController());
  try {
    const cfg = await readSettings();
    const emit = (p) => { if (!e.sender.isDestroyed()) e.sender.send("ai:progress", p); };
    if (req.mode === "dump" || req.mode === "arrange" || req.mode === "condense") {
      const r = req.mode === "dump"
        ? await runImport({ text: req.text ?? "", detail: req.detail, boardTitles: (req.board?.nodes ?? []).map((n) => n.title) }, cfg, emit, ctl.signal)
        : req.mode === "condense" ? await runCondense(req.arrange, cfg, emit, ctl.signal)
        : await runArrange({ ...req.arrange, history: req.history ?? [] }, cfg, emit, ctl.signal);
      return { ok: true, data: r.data, usage: await recordUsage(cfg.model, r.usage, cfg.budget) };
    }
    // other boards in the same group (never all boards), slimmed down to cards + links
    // (for an online board the page has looked them up already)
    const g = await loadGroups();
    const gname = req.boardId && !req.siblings ? g[safeId(req.boardId)] : "";
    if (gname) {
      const sibs = [];
      for (const [id, n] of Object.entries(g)) {
        if (n !== gname || id === safeId(req.boardId)) continue;
        const b = await readJson(path.join(boardsDir(), id + ".json"), null);
        if (!b) continue;
        sibs.push({
          id, name: b.name || "Untitled",
          nodes: (b.nodes ?? []).filter((x) => x.type === "card" && !x.data?.ghost).map((x) => ({ id: x.id, title: x.data?.title ?? "", bullets: x.data?.bullets ?? "", kind: x.data?.kind ?? "idea" })),
          edges: (b.edges ?? []).filter((x) => !x.data?.ghost).map((x) => ({ from: x.source, to: x.target, label: typeof x.label === "string" ? x.label : "" })),
        });
      }
      req.siblings = sibs;
      req.groupName = gname;
    }
    const r = await runAgent(req, cfg, (p) => { if (!e.sender.isDestroyed()) e.sender.send("ai:progress", p); }, ctl.signal);
    return { ok: true, data: r.data, usage: await recordUsage(cfg.model, r.usage, cfg.budget) };
  } catch (err) {
    return { ok: false, error: ctl.signal.aborted ? "Stopped." : err?.message || String(err) };
  } finally {
    if (agentAbort === ctl) agentAbort = null;
  }
});
ipcMain.handle("ai:cancel", () => (agentAbort?.abort(), true));

// ---- finding the `claude` CLI on every platform ----
const isWin = process.platform === "win32";
/** Copy of the environment with ~/.local/bin (where Claude Code's native installer puts `claude`) on PATH. Windows env keys are case-insensitive ("Path"). */
function cliEnv() {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY; // make Claude Code use your own login (Pro plan), not the API key
  delete env.ELECTRON_RUN_AS_NODE;
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const extra = [path.join(os.homedir(), ".local", "bin")];
  if (isWin && env.APPDATA) extra.push(path.join(env.APPDATA, "npm"));
  env[key] = [...extra, env[key] ?? ""].join(path.delimiter);
  return env;
}
/** [command, leadingArgs] that start Claude Code without a shell (no quoting pitfalls). On Windows, npm installs a .cmd shim that can't be spawned directly, so run its script with node. */
function claudeCommand(env) {
  if (!isWin) return ["claude", []];
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const dirs = String(env[key] ?? "").split(path.delimiter).filter(Boolean);
  for (const d of dirs) if (fsSync.existsSync(path.join(d, "claude.exe"))) return [path.join(d, "claude.exe"), []];
  for (const d of dirs) {
    const cli = path.join(d, "node_modules", "@anthropic-ai", "claude-code", "cli.js");
    if (fsSync.existsSync(path.join(d, "claude.cmd")) && fsSync.existsSync(cli)) {
      const node = dirs.map((x) => path.join(x, "node.exe")).find((x) => fsSync.existsSync(x));
      if (node) return [node, [cli]];
    }
  }
  return ["claude.exe", []];
}
/** its own tmux server; a test copy of the app (BN_DATA) gets another, so it never touches the real one's sessions */
const TMUX = process.env.BN_DATA ? `better-notes-${Buffer.from(process.env.BN_DATA).toString("hex").slice(-24)}` : "better-notes";
let tmuxOk = null;
/** tmux keeps terminal sessions alive between board switches, and after the app closes. Where it isn't there (Windows, or not installed), `kept` does the first. */
function hasTmux(env) {
  if (tmuxOk === null) {
    if (isWin) tmuxOk = false;
    else try { execFileSync("tmux", ["-V"], { env, stdio: "ignore" }); tmuxOk = true; } catch { tmuxOk = false; }
  }
  return tmuxOk;
}

// ---- Claude Code chat: tmux session (detached, persistent) shown through a pty ----
const workspaceRoot = () => path.join(dataDir(), "workspaces");
const workspaceDir = (id) => path.join(workspaceRoot(), safeId(id));
const sessionName = (id) => "bn-" + safeId(id);
let term = null; // the terminal on screen
/** without tmux: each board's terminal, left running while the app is open, with what it printed lately */
const kept = new Map(); // board id → { proc, output, dir }
const KEEP_OUTPUT = 400_000;

/** take the terminal off screen: a kept one stays running, a tmux client just detaches */
function closePty() {
  if (term && ![...kept.values()].some((k) => k.proc === term)) {
    try {
      term.kill();
    } catch {}
  }
  term = null;
}
function endKept(id) {
  const k = kept.get(id);
  if (!k) return;
  kept.delete(id);
  if (term === k.proc) term = null;
  try {
    k.proc.kill();
  } catch {}
}

const CLAUDE_MD = `# Better Notes workspace

This folder holds the user's personal "Better Notes" thinking-canvas boards, one sub-folder per board.

- \`<boardId>/board.md\`  – that board as a nested outline (cards, bullets, links). Re-read it whenever the user refers to "the board", "my notes" or "this".
- \`<boardId>/board.json\` – the raw graph (nodes, edges, frames) if you need exact structure.

The session's system prompt says which board id is the current one. Files are snapshots refreshed automatically a moment after the user edits. Treat them as read-only context.
The user is brainstorming / planning / documenting. Be concise, concrete, and structured (bullets over paragraphs).
`;

ipcMain.handle("workspace:sync", async (_e, boardId, md, json) => {
  const dir = workspaceDir(boardId);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "board.md"), md);
  await fs.writeFile(path.join(dir, "board.json"), json);
  return true;
});

ipcMain.handle("chat:pickDir", async (e, start) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(win, { title: "Folder for Claude to work in", defaultPath: start || os.homedir(), properties: ["openDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle("chat:open", async (e, { boardId, cols, rows, dir: want }) => {
  closePty();
  // default: the notes workspace; otherwise any folder the user picked (a repo, say). The board files stay reachable via --add-dir.
  let custom = "";
  if (want) { try { if ((await fs.stat(want)).isDirectory()) custom = want; } catch { /* fall back to the workspace */ } }
  const dir = custom || workspaceRoot();
  await fs.mkdir(workspaceDir(boardId), { recursive: true });
  try {
    await fs.writeFile(path.join(dir, "CLAUDE.md"), CLAUDE_MD, { flag: "wx" });
  } catch {}
  const name = sessionName(boardId);
  const bd = workspaceDir(boardId);
  const sys = `The user is chatting from the Better Notes app. Their current board is in ${bd}/board.md (outline) and ${bd}/board.json (raw). Re-read board.md when they mention the board or their notes.${custom ? ` Your working folder is ${custom}; the user may want help with that project.` : ""} Be concise and structured.`.replace(/'/g, "");
  const env = { ...cliEnv(), TERM: "xterm-256color", COLORTERM: "truecolor" };
  const size = { name: "xterm-256color", cols: cols || 100, rows: rows || 30, cwd: dir, env };
  const show = (data) => !e.sender.isDestroyed() && e.sender.send("chat:data", data);
  const failed = (why) => {
    show(`\r\nCouldn't start Claude Code (${why}).\r\nInstall it from https://claude.com/claude-code and make sure \`claude\` works in a terminal.\r\n`);
    return false;
  };
  if (!pty) return failed("this system blocked the terminal component; the chat view still works");
  const id = safeId(boardId);
  const tmux = hasTmux(env);
  const old = kept.get(id);
  if (old && old.dir === dir) {
    // still running from before: put back what it showed; a change of size makes it redraw
    term = old.proc;
    show(old.output);
    try {
      term.resize(size.cols, size.rows + 1);
      term.resize(size.cols, size.rows);
    } catch {}
    return true;
  }
  endKept(id);
  let proc;
  try {
    if (tmux) {
      try {
        execFileSync("tmux", ["-L", TMUX, "has-session", "-t", name], { env, stdio: "ignore" });
      } catch {
        execFileSync(
          "tmux",
          ["-L", TMUX, "new-session", "-d", "-s", name, "-c", dir, "-x", String(cols || 100), "-y", String(rows || 30), `claude ${custom ? `--add-dir '${workspaceRoot()}' ` : ""}--append-system-prompt '${sys}'; exec "\${SHELL:-bash}"`],
          { env },
        );
        execFileSync("tmux", ["-L", TMUX, "set-option", "-t", name, "status", "off"], { env });
        execFileSync("tmux", ["-L", TMUX, "set-option", "-t", name, "mouse", "on"], { env });
      }
      proc = pty.spawn("tmux", ["-L", TMUX, "attach-session", "-t", name], size);
    } else {
      // no tmux (Windows, or not installed): run Claude Code straight in the pty
      const [cmd, pre] = claudeCommand(env);
      proc = pty.spawn(cmd, [...pre, ...(custom ? ["--add-dir", workspaceRoot()] : []), "--append-system-prompt", sys], size);
    }
  } catch (err) {
    return failed(err?.message || err);
  }
  term = proc;
  const mine = tmux ? null : { proc, dir, output: "" };
  if (mine) kept.set(id, mine);
  proc.onData((d) => {
    if (mine) mine.output = (mine.output + d).slice(-KEEP_OUTPUT);
    if (term === proc) show(d);
  });
  proc.onExit(() => {
    if (mine && kept.get(id) === mine) kept.delete(id);
    if (term !== proc) return; // off screen, or replaced on purpose (board switch, panel closed): not a lost session
    term = null;
    if (!e.sender.isDestroyed()) e.sender.send("chat:exit");
  });
  return true;
});
// ---- conversational mode: `claude -p` (stream-json), one process per message, session kept via --session-id/--resume ----
let chatProc = null;
ipcMain.handle("chatcli:send", async (e, { boardId, boardName, text, sessionId, resume, selection }) => {
  if (chatProc) return false;
  const dir = workspaceRoot();
  await fs.mkdir(workspaceDir(boardId), { recursive: true });
  try {
    await fs.writeFile(path.join(dir, "CLAUDE.md"), CLAUDE_MD, { flag: "wx" });
  } catch {}
  const sys =
    `You are the assistant inside the Better Notes app (a canvas of cards and connections). The user's current board is "${boardName}". ` +
    `Its contents are in ./${safeId(boardId)}/board.md (outline) and ./${safeId(boardId)}/board.json (raw). Read board.md whenever the question concerns the board. ` +
    (selection?.length ? `The user currently has these cards selected: ${selection.join("; ")}. ` : "") +
    `You can read files but cannot edit the board: propose changes as text. Be concise; use Markdown.`;
  const env = cliEnv(); // uses the user's own Claude login, not the API key
  const [cmd, pre] = claudeCommand(env);
  const args = [
    ...pre,
    "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
    resume ? "--resume" : "--session-id", sessionId,
    "--append-system-prompt", sys,
    "--allowedTools", "Read", "Glob", "Grep",
  ];
  const send = (ev) => !e.sender.isDestroyed() && e.sender.send("chatcli:event", ev);
  const proc = spawn(cmd, args, { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  chatProc = proc;
  proc.stdin.end(text);
  let buf = "";
  let streamed = false;
  let err = "";
  let finished = false;
  const handle = (line) => {
    let j;
    try {
      j = JSON.parse(line);
    } catch {
      return;
    }
    if (j.type === "stream_event") {
      const ev = j.event;
      if (ev?.type === "content_block_delta" && ev.delta?.type === "text_delta") {
        streamed = true;
        send({ kind: "delta", text: ev.delta.text });
      }
    } else if (j.type === "assistant") {
      for (const b of j.message?.content ?? []) {
        if (b.type === "tool_use") {
          const arg = b.input?.file_path ?? b.input?.pattern ?? b.input?.path ?? "";
          send({ kind: "tool", text: `${b.name} ${String(arg).split(/[\\/]/).slice(-2).join("/")}`.trim() });
        }
      }
    } else if (j.type === "result") {
      finished = true;
      if (j.is_error) send({ kind: "error", text: j.result || "Claude reported an error." });
      else send({ kind: "done", text: streamed ? "" : j.result || "" });
    }
  };
  proc.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      handle(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  });
  proc.stderr.on("data", (d) => (err += d));
  proc.on("error", (x) => {
    chatProc = null;
    send({ kind: "error", text: x.code === "ENOENT" ? "Couldn't find the `claude` command. Is Claude Code installed and on your PATH?" : String(x) });
  });
  proc.on("close", (code) => {
    if (chatProc === proc) chatProc = null;
    if (buf.trim()) handle(buf);
    if (!finished) send(code === 0 ? { kind: "done", text: "" } : { kind: "error", text: (err.trim() || `claude exited with code ${code}`).slice(-600) });
  });
  return true;
});
ipcMain.handle("chatcli:stop", () => {
  try {
    chatProc?.kill("SIGTERM");
  } catch {}
  return true;
});
ipcMain.on("chat:write", (_e, d) => term?.write(d));
ipcMain.on("chat:resize", (_e, c, r) => {
  try {
    term?.resize(Math.max(2, c), Math.max(2, r));
  } catch {}
});
ipcMain.handle("chat:close", () => (closePty(), true));
ipcMain.handle("chat:kill", (_e, boardId) => {
  endKept(safeId(boardId));
  closePty();
  if (isWin) return true;
  try {
    execFileSync("tmux", ["-L", TMUX, "kill-session", "-t", sessionName(boardId)], { stdio: "ignore" });
  } catch {}
  return true;
});
app.on("before-quit", () => {
  closePty(); // a tmux session keeps running
  [...kept.keys()].forEach(endKept);
});

function createWindow() {
  const win = new BrowserWindow({
    ...(process.env.BN_HIDDEN ? { show: false, paintWhenInitiallyHidden: true } : {}),
    width: Number(process.env.BN_SIZE?.split("x")[0]) || 1400,
    height: Number(process.env.BN_SIZE?.split("x")[1]) || 900,
    backgroundColor: "#0f1115",
    title: "Better Notes",
    icon: path.join(here, "..", "build", "icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      ...(process.env.BN_HIDDEN ? { backgroundThrottling: false } : {}),
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // save the open board before the window goes away (autosave is debounced, so the last edit could still be pending)
  let closing = false;
  win.on("close", (e) => {
    if (closing || win.webContents.isDestroyed()) return;
    e.preventDefault();
    closing = true;
    const done = () => { flushers.forEach((f) => f()); if (!win.isDestroyed()) win.close(); };
    ipcMain.once("app:flushed", done);
    win.webContents.send("app:flush");
    setTimeout(done, 2500); // never hang the close if the page doesn't answer
  });
  // Ctrl +/- /0 zoom the whole UI (remembered between launches)
  const wc = win.webContents;
  const setZoom = async (lvl) => {
    lvl = Math.max(-3, Math.min(4, lvl));
    wc.setZoomLevel(lvl);
    const cur = await readJson(settingsFile(), {});
    cur.zoom = lvl;
    await fs.mkdir(dataDir(), { recursive: true });
    await fs.writeFile(settingsFile(), JSON.stringify(cur, null, 2), { mode: 0o600 });
  };
  wc.on("before-input-event", (ev, input) => {
    if (input.type !== "keyDown" || !(input.control || input.meta) || input.alt) return;
    if (input.key === "=" || input.key === "+") (ev.preventDefault(), setZoom(wc.getZoomLevel() + 0.5));
    else if (input.key === "-" || input.key === "_") (ev.preventDefault(), setZoom(wc.getZoomLevel() - 0.5));
    else if (input.key === "0") (ev.preventDefault(), setZoom(0));
  });
  wc.on("did-finish-load", async () => wc.setZoomLevel((await readJson(settingsFile(), {})).zoom ?? 0));
  // links open in the browser, and only web and mail links: a shared board may hold anything
  const openLink = (url) => { if (/^(https?:|mailto:)/i.test(url)) shell.openExternal(url); };
  win.webContents.setWindowOpenHandler(({ url }) => {
    openLink(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (url.split("#")[0].split("?")[0] === wc.getURL().split("#")[0].split("?")[0]) return; // a reload
    e.preventDefault();
    openLink(url);
  });
  if (process.env.BN_SHOT) {
    // dev aid: run an optional script in the page, then save a screenshot and quit
    wc.on("console-message", (_e, _l, msg) => console.log("[renderer]", msg));
    wc.once("did-finish-load", async () => {
      await new Promise((r) => setTimeout(r, 2500));
      if (process.env.BN_INPUT) {
        // dev aid: trusted input events. Steps: {click:"css"|[x,y]}, {dbl:"css"}, {drag:[x1,y1,x2,y2]}, {type:"text"}, {key:"Enter"}, {wait:ms}, {js:"expr"}
        const steps = JSON.parse(await fs.readFile(process.env.BN_INPUT, "utf8"));
        const at = async (t) => (Array.isArray(t) ? t : await wc.executeJavaScript(`(()=>{const r=document.querySelector(${JSON.stringify(t)})?.getBoundingClientRect();return r?[Math.round(r.left+r.width/2),Math.round(r.top+r.height/2)]:null})()`));
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const press = async ([x, y], n = 1) => {
          wc.sendInputEvent({ type: "mouseMove", x, y });
          for (let i = 1; i <= n; i++) {
            wc.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: i });
            await sleep(30);
            wc.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: i });
            await sleep(60);
          }
        };
        for (const st of steps) {
          if (st.click) { const p = await at(st.click); console.log("[in] click", st.click, p); if (p) await press(p); }
          else if (st.move) { wc.sendInputEvent({ type: "mouseMove", x: st.move[0], y: st.move[1] }); }
          else if (st.dbl) { const p = await at(st.dbl); if (p) await press(p, 2); }
          else if (st.drag) {
            const [a, b, c, d] = st.drag;
            wc.sendInputEvent({ type: "mouseMove", x: a, y: b });
            wc.sendInputEvent({ type: "mouseDown", x: a, y: b, button: "left", clickCount: 1 });
            for (let i = 1; i <= 12; i++) { wc.sendInputEvent({ type: "mouseMove", x: a + ((c - a) * i) / 12, y: b + ((d - b) * i) / 12, button: "left", modifiers: ["leftButtonDown"] }); await sleep(16); }
            wc.sendInputEvent({ type: "mouseUp", x: c, y: d, button: "left", clickCount: 1 });
          } else if (st.hold) {
            // drag without releasing (test the in-between state); {"up":[x,y]} releases
            const [a, b, c, d] = st.hold;
            wc.sendInputEvent({ type: "mouseMove", x: a, y: b });
            wc.sendInputEvent({ type: "mouseDown", x: a, y: b, button: "left", clickCount: 1 });
            for (let i = 1; i <= 12; i++) { wc.sendInputEvent({ type: "mouseMove", x: a + ((c - a) * i) / 12, y: b + ((d - b) * i) / 12, button: "left", modifiers: ["leftButtonDown"] }); await sleep(16); }
          } else if (st.up) {
            wc.sendInputEvent({ type: "mouseUp", x: st.up[0], y: st.up[1], button: "left", clickCount: 1 });
          } else if (st.modMove) {
            const [a, b, c, d] = st.modMove;
            const m = st.mods ?? ["control"];
            wc.sendInputEvent({ type: "mouseMove", x: a, y: b, modifiers: m });
            for (let i = 1; i <= 10; i++) { wc.sendInputEvent({ type: "mouseMove", x: a + ((c - a) * i) / 10, y: b + ((d - b) * i) / 10, modifiers: m }); await sleep(12); }
          } else if (st.ctrlDrag) {
            const [a, b, c, d] = st.ctrlDrag;
            const m = st.mods ?? ["control"];
            wc.sendInputEvent({ type: "mouseMove", x: a, y: b, modifiers: m });
            wc.sendInputEvent({ type: "mouseDown", x: a, y: b, button: "left", clickCount: 1, modifiers: m });
            for (let i = 1; i <= 12; i++) { wc.sendInputEvent({ type: "mouseMove", x: a + ((c - a) * i) / 12, y: b + ((d - b) * i) / 12, button: "left", modifiers: ["leftButtonDown", ...m] }); await sleep(12); }
            wc.sendInputEvent({ type: "mouseUp", x: c, y: d, button: "left", clickCount: 1, modifiers: m });
          } else if (st.dragSel) {
            const p = await at(st.dragSel);
            if (p) {
              wc.sendInputEvent({ type: "mouseMove", x: p[0], y: p[1] });
              wc.sendInputEvent({ type: "mouseDown", x: p[0], y: p[1], button: "left", clickCount: 1 });
              for (let i = 1; i <= 10; i++) { wc.sendInputEvent({ type: "mouseMove", x: p[0] + (st.dx * i) / 10, y: p[1] + ((st.dy ?? 0) * i) / 10, button: "left", modifiers: ["leftButtonDown"] }); await sleep(16); }
              wc.sendInputEvent({ type: "mouseUp", x: p[0] + st.dx, y: p[1] + (st.dy ?? 0), button: "left", clickCount: 1 });
            }
          } else if (st.type) { for (const ch of st.type) { wc.sendInputEvent({ type: "char", keyCode: ch }); await sleep(15); } }
          else if (st.key) { wc.sendInputEvent({ type: "keyDown", keyCode: st.key }); wc.sendInputEvent({ type: "keyUp", keyCode: st.key }); }
          else if (st.js) console.log("[in] js", await wc.executeJavaScript(st.js));
          else if (st.wait) await sleep(st.wait);
          await sleep(120);
        }
      }
      if (process.env.BN_JS) {
        const code = await fs.readFile(process.env.BN_JS, "utf8");
        try {
          console.log("[js]", await wc.executeJavaScript(code));
        } catch (err) {
          console.log("[js error]", err.message);
        }
        if (process.env.BN_CLOSE) { win.close(); return; } // dev aid: exercise the close-and-save path
        await new Promise((r) => setTimeout(r, 1500));
      }
      const img = await wc.capturePage();
      await fs.writeFile(process.env.BN_SHOT, img.toPNG());
      app.quit();
    });
  }
  if (process.env.BN_LOADFILE) win.loadFile(process.env.BN_LOADFILE); // dev aid: render a standalone html (e.g. an exported share page)
  else if (process.env.VITE_DEV_URL) win.loadURL(process.env.VITE_DEV_URL);
  else win.loadFile(path.join(here, "..", "dist", "index.html"));
}

// ---------- newer releases ----------
const RELEASES = "https://github.com/IshanG7240/better-notes/releases/latest";
const NEWEST = "https://api.github.com/repos/IshanG7240/better-notes/releases/latest";
/** what the window is told: { version, ready } (ready: downloaded, a restart installs it) */
let update = null;
let updater = null;
function found(version, ready) {
  update = { version, ready };
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send("update:found", update);
}
const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.replace(/^v/, "").split("-")[0].split(".").map(Number));
  const i = [0, 1, 2].find((k) => x[k] !== y[k]);
  return i !== undefined && x[i] > y[i];
};
ipcMain.handle("update:get", () => update);
ipcMain.handle("update:install", () => {
  if (update?.ready && updater) updater.quitAndInstall(true, true); // no installer questions, and open again afterwards
  else shell.openExternal(RELEASES);
});

/** Where the system allows it unsigned (Windows installer, AppImage) a newer version downloads in the background and
 *  installs on restart or quit. Everywhere else (portable, .deb, macOS) the app only says that there is one. */
async function keepUpdated() {
  if (!app.isPackaged || process.env.BN_DATA) return;
  const installsItself = (process.platform === "win32" && !process.env.PORTABLE_EXECUTABLE_FILE) || process.env.APPIMAGE;
  try {
    let look;
    if (installsItself) {
      const { default: eu } = await import("electron-updater");
      updater = eu.autoUpdater;
      updater.on("error", (e) => console.warn("update:", e.message));
      updater.on("update-downloaded", (info) => found(info.version, true));
      look = () => updater.checkForUpdates();
    } else {
      look = async () => {
        const r = await net.fetch(NEWEST, { headers: { "User-Agent": "better-notes", Accept: "application/vnd.github+json" } });
        if (!r.ok) return;
        const tag = String((await r.json()).tag_name ?? "");
        if (/^v?\d+\.\d+\.\d+$/.test(tag) && newer(tag, app.getVersion())) found(tag.replace(/^v/, ""), false);
      };
    }
    const go = () => look().catch((e) => console.warn("update:", e.message));
    setTimeout(go, 20_000);
    setInterval(go, 6 * 3600_000);
  } catch (e) { console.warn("update:", e.message); }
}
app.whenReady().then(createWindow).then(keepUpdated);
app.on("window-all-closed", () => app.quit());
