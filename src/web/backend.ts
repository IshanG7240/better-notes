import type { Board, BoardMeta, Bucket, Cloud, UsageSummary } from "../types";
import { runAI } from "./ai";

/**
 * What the web version needs from a place to keep data: the browser (local.ts) or a Supabase account (cloud.ts).
 * makeApi() turns one into the same `window.api` the desktop app gets from electron/preload.cjs.
 */
export interface Backend {
  prefs: Record<string, unknown>;
  setPref(k: string, v: unknown): void;
  boards: {
    list(): Promise<BoardMeta[]>;
    load(id: string): Promise<Board | null>;
    save(b: Board): Promise<boolean>;
    remove(id: string): Promise<boolean>;
    setGroup(id: string, name: string): Promise<boolean>;
  };
  chats: { load(id: string): Record<string, unknown> | null; save(id: string, part: string, v: unknown): void };
  settings: { get(): { model: string; effort: string; budget: number }; set(p: Partial<{ model: string; effort: string; budget: number }>): void };
  usage: { get(): UsageData; set(d: UsageData): void };
  share(name: string, html: string, boardId?: string): Promise<{ ok: boolean; url?: string; error?: string }>;
  account?: NonNullable<Window["api"]["account"]>;
  cloud?: Cloud;
  /** other boards of the same online group, for the assistant */
  siblings?(id: string): Promise<{ name: string; boards: Board[] } | null>;
  /** something is still being written (the page warns before it is closed) */
  busy(): boolean;
}
export interface UsageData { total: Bucket; days: Record<string, Bucket> }

export const DEFAULT_SETTINGS = { model: "claude-sonnet-5-5", effort: "medium", budget: 400 };
export const bucket = (): Bucket => ({ input: 0, output: 0, cost: 0, calls: 0 });
export const safeId = (id: string) => String(id).replace(/[^a-zA-Z0-9_-]/g, "");

/** The Anthropic key never leaves this browser except to go to Anthropic: it is not part of any backend. */
const KEY = "bnweb:anthropicKey";
export const apiKey = () => { try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; } };

/** Download a file the browser way (no save dialog to call). */
export function download(name: string, text: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "download";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export function makeApi(be: Backend): Window["api"] {
  let flush: (() => void) | null = null;
  const runFlush = () => flush?.();
  // the tab is going away or into the background: write the pending board now (autosave waits 700 ms)
  window.addEventListener("pagehide", runFlush);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") runFlush(); });
  window.addEventListener("beforeunload", (e) => {
    runFlush();
    if (be.busy()) e.preventDefault(); // the browser asks "Leave site? Changes may not be saved"
  });

  const session = bucket();
  const progress: ((p: never) => void)[] = [];
  let abort: AbortController | null = null;
  const summary = (last: UsageSummary["last"] = null): UsageSummary => {
    const u = be.usage.get();
    return { last, session: { ...session }, today: u.days[new Date().toLocaleDateString("en-CA")] ?? bucket(), total: u.total, budget: be.settings.get().budget };
  };
  const noop = () => () => {};

  return {
    web: true,
    account: be.account,
    cloud: be.cloud,
    share: { save: (name, html, boardId) => be.share(name, html, boardId) },
    prefs: { all: () => be.prefs, set: (k, v) => be.setPref(k, v) },
    chats: { load: (id) => be.chats.load(safeId(id)), save: (id, part, v) => be.chats.save(safeId(id), part, v) },
    lifecycle: { onFlush(cb) { flush = cb; }, flushed() {} },
    boards: be.boards,
    settings: {
      async get() { return { hasKey: !!apiKey(), ...be.settings.get() }; },
      async set(p) {
        const { apiKey: key, ...rest } = p;
        if (typeof key === "string" && key.trim()) localStorage.setItem(KEY, key.trim());
        if (typeof rest.budget === "number" && !(rest.budget >= 0)) delete rest.budget;
        be.settings.set(rest);
        return true;
      },
    },
    usage: { get: async () => summary() },
    chatcli: { send: async () => false, stop: async () => true, onEvent: noop },
    chat: {
      open: async () => false, pickDir: async () => null, write() {}, resize() {},
      close: async () => true, kill: async () => true, onData: noop, onExit: noop,
    },
    workspace: { sync: async () => true },
    ai: {
      async agent(req) {
        abort?.abort();
        const ctl = (abort = new AbortController());
        try {
          const cfg = { apiKey: apiKey(), ...be.settings.get(), browser: true as const };
          const r = await runAI(req as Record<string, unknown>, cfg, be, (p) => progress.forEach((cb) => cb(p as never)), ctl.signal);
          return { ok: true, data: r.data, usage: record(r.last) } as Awaited<ReturnType<Window["api"]["ai"]["agent"]>>;
        } catch (err) {
          return { ok: false, error: ctl.signal.aborted ? "Stopped." : (err as Error)?.message || String(err) };
        } finally {
          if (abort === ctl) abort = null;
        }
      },
      cancel: async () => (abort?.abort(), true),
      onProgress(cb) { progress.push(cb as (p: never) => void); },
    },
  };

  function record(last: NonNullable<UsageSummary["last"]>): UsageSummary {
    const add = (b: Bucket) => { b.input += last.input; b.output += last.output; b.cost += last.cost; b.calls += 1; };
    const u = be.usage.get();
    const day = new Date().toLocaleDateString("en-CA");
    u.days[day] ??= bucket();
    add(u.total);
    add(u.days[day]);
    add(session);
    be.usage.set(u);
    return summary(last);
  }
}
